import type { ClientHost, HostEventEmitter } from "../clientHost.js";

import { prependComposerDraftContent, type ComposerDraftContent, type ComposerDraftView, type ComposerTextRestoration } from "../../shared/model/composerDraftModel.js";
import { ComposerTextDrafts } from "./ComposerTextDrafts.js";
import type { SessionRegistry } from "../SessionRegistry.js";
import type { RuntimeLogger } from "../../core/diagnostics/RuntimeLogger.js";

export function createComposerDraftCache(host: ClientHost, registry: SessionRegistry, logger: RuntimeLogger): ComposerDraftCache {
  return new ComposerDraftCache(host, new ComposerTextDrafts(host.storage, {
    canPersist: (id) => registry.hasSession(id) && registry.sessionView(id)?.isEphemeral === false,
    retainSession: (id) => registry.retainComposerDraft(id),
    recoverSubmission: (id, requestId, text, images) => registry.recoverUnconfirmedSubmission(id, requestId, text, images),
    reportError: (error) => {
      logger.error("Could not save prompt draft", error);
      const cause = error instanceof Error ? error.message : String(error);
      host.window.showError(`Could not save your prompt draft: ${cause}. Copy the text before closing this editor.`);
    },
  }), registry);
}

interface FailedSubmission {
  requestId: string;
  draft: ComposerDraftContent;
  clearedRevision: number;
}

export class ComposerDraftCache {
  readonly #drafts = new Map<string, ComposerDraftView>();
  readonly #failedSubmissions = new Map<string, FailedSubmission>();
  readonly #pendingRecoveries = new Map<string, Set<symbol>>();
  readonly #changeEmitter: HostEventEmitter<{ sessionId: string; draft: ComposerDraftView }>;
  readonly #ownershipChangeEmitter: HostEventEmitter<string>;
  readonly #textRestoreEmitter: HostEventEmitter<ComposerTextRestoration>;
  readonly #sessionSubscription: { dispose(): void } | undefined;

  readonly onDidChange: HostEventEmitter<{ sessionId: string; draft: ComposerDraftView }>["event"];
  readonly onDidOwnershipChange: HostEventEmitter<string>["event"];
  readonly onDidRestoreText: HostEventEmitter<ComposerTextRestoration>["event"];

  constructor(host: ClientHost, readonly textDrafts?: ComposerTextDrafts, registry?: SessionRegistry) {
    this.#changeEmitter = host.createEventEmitter<{ sessionId: string; draft: ComposerDraftView }>();
    this.#ownershipChangeEmitter = host.createEventEmitter<string>();
    this.onDidChange = this.#changeEmitter.event;
    this.onDidOwnershipChange = this.#ownershipChangeEmitter.event;
    this.#textRestoreEmitter = host.createEventEmitter();
    this.onDidRestoreText = this.#textRestoreEmitter.event;
    if (registry) {
      let known = new Set(registry.snapshot().sessions.map(session => session.id));
      this.#sessionSubscription = registry.onDidChange(() => {
        const current = new Set(registry.snapshot().sessions.map(session => session.id));
        for (const id of known) if (!current.has(id)) this.release(id);
        known = current;
      });
    }
  }

  resolveTextSubmission(sessionId: string, requestId: string, succeeded: boolean, options: { notify: boolean }): void {
    const restored = this.textDrafts?.resolveSubmission(sessionId, requestId, succeeded);
    if (restored && options.notify) {
      this.#textRestoreEmitter.fire({ sessionId, checkpoint: restored, clearedRevision: restored.revision - 1 });
    }
  }

  get(sessionId: string): ComposerDraftView {
    return cloneDraft(this.#drafts.get(sessionId) ?? { revision: 0, text: "", images: [] });
  }

  getIfPresent(sessionId: string): ComposerDraftView | null {
    const draft = this.#drafts.get(sessionId);
    return draft ? cloneDraft(draft) : null;
  }

  hasPendingSubmission(sessionId: string): boolean {
    return this.#failedSubmissions.has(sessionId);
  }

  hasPendingRecovery(sessionId: string): boolean {
    return this.#pendingRecoveries.has(sessionId);
  }

  /** Keep an already Host-owned draft authoritative even if its tab closes while awaiting RPC. */
  beginRecovery(sessionId: string): () => void {
    const token = Symbol();
    const pending = this.#pendingRecoveries.get(sessionId) ?? new Set<symbol>();
    const first = pending.size === 0;
    pending.add(token);
    this.#pendingRecoveries.set(sessionId, pending);
    if (first) this.#ownershipChangeEmitter.fire(sessionId);
    return () => {
      const current = this.#pendingRecoveries.get(sessionId);
      if (!current?.delete(token) || current.size > 0) return;
      this.#pendingRecoveries.delete(sessionId);
      this.#ownershipChangeEmitter.fire(sessionId);
    };
  }

  prependContent(sessionId: string, recovered: ComposerDraftContent): void {
    const current = this.get(sessionId);
    this.#set(sessionId, { ...prependComposerDraftContent(current, recovered), revision: current.revision + 1 });
  }

  beginHandoff(sessionId: string, draft: ComposerDraftView): () => void {
    if (new Set(draft.images.map((image) => image.id)).size !== draft.images.length) {
      throw new Error("Composer draft image ids must be unique.");
    }
    const previous = this.#drafts.get(sessionId);
    this.#drafts.set(sessionId, cloneDraft(draft));
    return () => {
      if (previous) this.#drafts.set(sessionId, previous);
      else this.#drafts.delete(sessionId);
    };
  }

  applyMutation(
    sessionId: string,
    mutation: {
      revision: number;
      text: string;
      imageIds: readonly string[];
      addedImages: ComposerDraftContent["images"];
    },
  ): boolean {
    const current = this.#drafts.get(sessionId);
    if (current && mutation.revision <= current.revision) return false;
    if (new Set(mutation.imageIds).size !== mutation.imageIds.length) throw new Error("Composer draft image ids must be unique.");
    const available = new Map(current?.images.map((image) => [image.id, image]) ?? []);
    for (const image of mutation.addedImages) available.set(image.id, image);
    const images = mutation.imageIds.map((id) => available.get(id));
    if (images.some((image) => !image)) throw new Error("Composer draft referenced image data that is not cached by the Host.");
    this.#set(sessionId, {
      revision: mutation.revision,
      text: mutation.text,
      images: images as ComposerDraftContent["images"],
    }, false, { checkpointText: false });
    return true;
  }

  replaceText(sessionId: string, text: string): ComposerDraftView {
    const current = this.get(sessionId);
    const next = { ...current, revision: current.revision + 1, text };
    this.#set(sessionId, next);
    return next;
  }

  insertText(sessionId: string, text: string): ComposerDraftView {
    const current = this.get(sessionId);
    const separator = current.text.trim().length ? "\n\n" : "";
    return this.replaceText(sessionId, `${current.text}${separator}${text}`);
  }

  beginSubmission(sessionId: string, requestId: string, submitted: ComposerDraftView): ComposerDraftContent {
    const current = this.#drafts.get(sessionId);
    if (current && submitted.revision < current.revision) {
      throw new Error("The Composer changed before this submission reached the Host. Review the current draft and send again.");
    }
    this.#drafts.set(sessionId, cloneDraft(submitted));
    const accepted = this.get(sessionId);
    const cleared = { revision: accepted.revision + 1, text: "", images: [] };
    this.#failedSubmissions.set(sessionId, {
      requestId,
      draft: { text: accepted.text, images: accepted.images },
      clearedRevision: cleared.revision,
    });
    this.#set(sessionId, cleared, false);
    return { text: accepted.text, images: accepted.images };
  }

  resolveSubmission(sessionId: string, requestId: string, succeeded: boolean): void {
    const failed = this.#failedSubmissions.get(sessionId);
    if (!failed || failed.requestId !== requestId) return;
    this.#failedSubmissions.delete(sessionId);
    if (!succeeded) {
      const current = this.#drafts.get(sessionId);
      if (current && current.revision === failed.clearedRevision && !current.text && !current.images.length) {
        this.#set(sessionId, { revision: current.revision + 1, ...failed.draft });
      }
    }
    this.#ownershipChangeEmitter.fire(sessionId);
  }

  release(sessionId: string): void {
    this.textDrafts?.release(sessionId);
    this.#drafts.delete(sessionId);
    this.#failedSubmissions.delete(sessionId);
    this.#pendingRecoveries.delete(sessionId);
  }

  async dispose(): Promise<void> {
    this.#sessionSubscription?.dispose();
    this.#drafts.clear();
    this.#failedSubmissions.clear();
    this.#pendingRecoveries.clear();
    this.#changeEmitter.dispose();
    this.#ownershipChangeEmitter.dispose();
    this.#textRestoreEmitter.dispose();
    await this.textDrafts?.flush();
  }

  #set(sessionId: string, draft: ComposerDraftView, notify = true, options: { checkpointText?: boolean } = {}): void {
    const copy = cloneDraft(draft);
    this.#drafts.set(sessionId, copy);
    if (options.checkpointText !== false) this.textDrafts?.checkpoint(sessionId, { revision: copy.revision, text: copy.text, images: copy.images });
    if (notify) this.#changeEmitter.fire({ sessionId, draft: cloneDraft(copy) });
  }
}

function cloneDraft(draft: ComposerDraftView): ComposerDraftView {
  return { revision: draft.revision, text: draft.text, images: draft.images.map((image) => ({ ...image })) };
}
