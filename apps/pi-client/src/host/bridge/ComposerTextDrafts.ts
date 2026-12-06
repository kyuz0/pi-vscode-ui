import type { HostMemento } from "../clientHost.js";
import type { ComposerDraftImageView, ComposerTextCheckpoint } from "../../shared/model/composerDraftModel.js";
import { normalizeImageAttachments } from "../../core/attachments/normalizeImageAttachment.js";

const STORAGE_KEY = "frostpi.composerText.v1";

interface DraftStorageOptions {
  canPersist(sessionId: string): boolean;
  retainSession(sessionId: string): PromiseLike<void>;
  reportError(error: unknown): void;
  recoverSubmission?(sessionId: string, requestId: string, text: string, images: ComposerDraftImageView[]): PromiseLike<void>;
}

interface SubmittedDraft {
  sessionId: string;
  requestId: string;
  text: string;
  images: ComposerDraftImageView[];
  clearedRevision: number;
}

/** Draft checkpoints do not change live presentation or panel-handoff ownership. */
export class ComposerTextDrafts {
  readonly #drafts = new Map<string, ComposerTextCheckpoint>();
  readonly #submissions = new Map<string, SubmittedDraft>();
  readonly #restoringSubmissions = new Set<Promise<void>>();
  readonly #unreadableSubmissions: unknown[] = [];
  readonly #persistentSessions = new Set<string>();
  readonly #retentions = new Map<string, PromiseLike<void>>();
  readonly #failedRetentions = new Set<string>();
  readonly #unreadableDrafts: unknown[] = [];
  #dirty = false;
  #saving: Promise<void> | undefined;
  #reportedSaveError = false;

  constructor(readonly storage: HostMemento, readonly options: DraftStorageOptions) {
    const saved = storage.get<{ version: number; drafts: unknown[]; submissions?: unknown[] }>(STORAGE_KEY);
    if (saved?.version !== 1 || !Array.isArray(saved.drafts)) return;
    for (const value of saved.drafts) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      if (typeof row.sessionId !== "string" || typeof row.text !== "string"
        || !Number.isSafeInteger(row.revision) || (row.revision as number) < 0
        || (row.lastText !== undefined && typeof row.lastText !== "string")
        || (row.seedId !== undefined && typeof row.seedId !== "string")) continue;
      const images = row.images as ComposerDraftImageView[] | undefined;
      if (images !== undefined) {
        try {
          if (!Array.isArray(images)) throw new Error("images must be an array");
          normalizeImageAttachments(images, Infinity);
        } catch (error) {
          this.#unreadableDrafts.push(value);
          this.options.reportError(new Error(`Could not restore prompt attachments for session ${row.sessionId}: ${error instanceof Error ? error.message : String(error)}. Saved data was preserved.`));
          continue;
        }
      }
      this.#drafts.set(row.sessionId, {
        revision: row.revision as number, text: row.text,
        ...(typeof row.lastText === "string" ? { lastText: row.lastText } : {}),
        ...(typeof row.seedId === "string" ? { seedId: row.seedId } : {}),
        ...(images !== undefined ? { images: structuredClone(images) } : {}),
      });
      this.#persistentSessions.add(row.sessionId);
    }
    const savedSubmissions = saved.submissions === undefined ? [] : Array.isArray(saved.submissions) ? saved.submissions : [saved.submissions];
    for (const value of savedSubmissions) {
      try {
        if (typeof value !== "object" || value === null) throw new Error("submission must be an object");
        const row = value as Record<string, unknown>;
        if (typeof row.sessionId !== "string" || typeof row.requestId !== "string" || typeof row.text !== "string"
          || !Number.isSafeInteger(row.clearedRevision) || !Array.isArray(row.images)) throw new Error("submission identity, revision or content is unreadable");
        const receipt = structuredClone(row) as unknown as SubmittedDraft;
        normalizeImageAttachments(receipt.images, Infinity);
        this.#persistentSessions.add(receipt.sessionId);
        this.#submissions.set(receipt.requestId, receipt);
        this.#recoverSubmission(receipt);
      } catch (error) {
        this.#unreadableSubmissions.push(value);
        this.options.reportError(new Error(`Could not restore a submitted prompt: ${error instanceof Error ? error.message : String(error)}. Saved data was preserved.`));
      }
    }
  }

  get(sessionId: string): ComposerTextCheckpoint | null {
    const draft = this.#drafts.get(sessionId);
    return draft ? structuredClone(draft) : null;
  }

  checkpoint(sessionId: string, incoming: Omit<ComposerTextCheckpoint, "lastText">): void {
    const previous = this.#drafts.get(sessionId);
    if (previous && incoming.revision <= previous.revision) return;
    const lastText = incoming.text.length === 0 && previous?.text.length ? previous.text : previous?.lastText;
    const images = incoming.images ?? previous?.images;
    if (incoming.images !== undefined) normalizeImageAttachments(incoming.images, Infinity);
    this.#drafts.set(sessionId, {
      ...incoming,
      ...(lastText !== undefined ? { lastText } : {}),
      ...(!incoming.seedId && previous?.seedId ? { seedId: previous.seedId } : {}),
      ...(images !== undefined ? { images: structuredClone(images) } : {}),
    });
    if (!this.#persistentSessions.has(sessionId) && this.options.canPersist(sessionId) && (incoming.text.length || lastText?.length || images?.length)) {
      // Retain synchronously before a selection change can discard a provisional chat;
      // its metadata must reach storage before the first text checkpoint.
      this.#retentions.set(sessionId, this.options.retainSession(sessionId));
      this.#persistentSessions.add(sessionId);
    }
    this.#changed();
  }

  beginSubmission(sessionId: string, requestId: string, submitted: { revision: number; text: string; images?: ComposerDraftImageView[] }): void {
    const current = this.#drafts.get(sessionId);
    if (current && submitted.revision < current.revision) {
      throw new Error("The prompt changed before sending. Review the current draft and send again.");
    }
    this.checkpoint(sessionId, submitted);
    const clearedRevision = submitted.revision + 1;
    this.#submissions.set(requestId, { sessionId, requestId, text: submitted.text, images: structuredClone(submitted.images ?? current?.images ?? []), clearedRevision });
    this.checkpoint(sessionId, { revision: clearedRevision, text: "", images: [] });
  }

  resolveSubmission(sessionId: string, requestId: string, succeeded: boolean): ComposerTextCheckpoint | null {
    const submitted = this.#submissions.get(requestId);
    if (!submitted || submitted.sessionId !== sessionId) return null;
    const current = this.#drafts.get(sessionId);
    if (!succeeded && current?.revision === submitted.clearedRevision && current.text.length === 0) {
      this.#submissions.delete(requestId);
      this.checkpoint(sessionId, { revision: current.revision + 1, text: submitted.text, images: submitted.images });
      return this.get(sessionId);
    }
    if (succeeded) {
      this.#submissions.delete(requestId);
      this.#changed();
    } else this.#recoverSubmission(submitted);
    return null;
  }

  release(sessionId: string): void {
    for (let index = this.#unreadableDrafts.length - 1; index >= 0; index--) {
      const row = this.#unreadableDrafts[index];
      if (typeof row === "object" && row !== null && "sessionId" in row && row.sessionId === sessionId) this.#unreadableDrafts.splice(index, 1);
    }
    this.#drafts.delete(sessionId);
    this.#persistentSessions.delete(sessionId);
    this.#retentions.delete(sessionId);
    this.#failedRetentions.delete(sessionId);
    for (const [id, submission] of this.#submissions) if (submission.sessionId === sessionId) this.#submissions.delete(id);
    this.#changed();
  }

  /** Coalesce edits behind an in-flight write; never let an older write finish last. */
  flush(): Promise<void> {
    if (this.#saving) return this.#saving;
    let failed = false;
    const save = async (): Promise<void> => {
      await Promise.all([...this.#restoringSubmissions]);
      while (this.#dirty) {
        this.#dirty = false;
        await Promise.all([...this.#restoringSubmissions]);
        for (const [id, retained] of this.#retentions) {
          let pending = retained;
          if (this.#failedRetentions.delete(id)) {
            pending = this.options.retainSession(id);
            this.#retentions.set(id, pending);
          }
          try { await pending; }
          catch (error) {
            this.#failedRetentions.add(id);
            throw error;
          }
          if (this.#retentions.get(id) === pending) this.#retentions.delete(id);
        }
        // Persistence is a saved admission decision. A shutting-down Registry no
        // longer lists live sessions; that must not erase their saved drafts.
        const drafts = [...this.#drafts].filter(([id]) => this.#persistentSessions.has(id))
          .map(([sessionId, draft]) => ({ sessionId, ...draft }));
        const submissions = [...this.#submissions.values()].filter((receipt) => this.#persistentSessions.has(receipt.sessionId));
        await this.storage.update(STORAGE_KEY, { version: 1, drafts: [...drafts, ...this.#unreadableDrafts], submissions: [...submissions, ...this.#unreadableSubmissions] });
        this.#reportedSaveError = false;
      }
    };
    this.#saving = save().catch((error: unknown) => {
      failed = true;
      this.#dirty = true;
      if (!this.#reportedSaveError) this.options.reportError(error);
      this.#reportedSaveError = true;
    }).finally(() => {
      this.#saving = undefined;
      if (this.#dirty && !failed) return this.flush();
    });
    return this.#saving;
  }

  async flushConfirmed(): Promise<void> {
    await this.flush();
    if (this.#dirty) throw new Error("Could not save the recovered draft. Original messages remain recoverable in Pending; keep this editor open and retry after fixing the storage error.");
  }

  #recoverSubmission(receipt: SubmittedDraft): void {
    const recover = this.options.recoverSubmission?.bind(this.options);
    if (!recover) return;
    const restoring = Promise.resolve().then(() => recover(receipt.sessionId, receipt.requestId, receipt.text, receipt.images)).then(() => {
      if (this.#submissions.get(receipt.requestId) === receipt) this.#submissions.delete(receipt.requestId);
      this.#dirty = true;
    }).catch((error: unknown) => {
      this.options.reportError(new Error(`Could not restore submitted input for session ${receipt.sessionId}: ${error instanceof Error ? error.message : String(error)}. Its saved text and attachments were preserved.`));
    }).finally(() => {
      this.#restoringSubmissions.delete(restoring);
      this.#changed();
    });
    this.#restoringSubmissions.add(restoring);
  }

  #changed(): void {
    this.#dirty = true;
    void this.flush();
  }
}
