import type { HostMemento } from "../clientHost.js";
import type { ComposerTextCheckpoint } from "../../shared/model/composerDraftModel.js";

const STORAGE_KEY = "frostpi.composerText.v1";

interface DraftStorageOptions {
  canPersist(sessionId: string): boolean;
  retainSession(sessionId: string): PromiseLike<void>;
  reportError(error: unknown): void;
}

/** Text checkpoints do not change the ownership of live attachments or panel handoffs. */
export class ComposerTextDrafts {
  readonly #drafts = new Map<string, ComposerTextCheckpoint>();
  readonly #submissions = new Map<string, { requestId: string; text: string; clearedRevision: number }>();
  readonly #persistentSessions = new Set<string>();
  readonly #retentions = new Map<string, PromiseLike<void>>();
  #dirty = false;
  #saving: Promise<void> | undefined;
  #reportedSaveError = false;

  constructor(readonly storage: HostMemento, readonly options: DraftStorageOptions) {
    const saved = storage.get<{ version: number; drafts: unknown[] }>(STORAGE_KEY);
    if (saved?.version !== 1 || !Array.isArray(saved.drafts)) return;
    for (const value of saved.drafts) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      if (typeof row.sessionId !== "string" || typeof row.text !== "string"
        || !Number.isSafeInteger(row.revision) || (row.revision as number) < 0
        || (row.lastText !== undefined && typeof row.lastText !== "string")
        || (row.seedId !== undefined && typeof row.seedId !== "string")) continue;
      this.#drafts.set(row.sessionId, {
        revision: row.revision as number, text: row.text,
        ...(typeof row.lastText === "string" ? { lastText: row.lastText } : {}),
        ...(typeof row.seedId === "string" ? { seedId: row.seedId } : {}),
      });
      this.#persistentSessions.add(row.sessionId);
    }
  }

  get(sessionId: string): ComposerTextCheckpoint | null {
    const draft = this.#drafts.get(sessionId);
    return draft ? { ...draft } : null;
  }

  checkpoint(sessionId: string, incoming: Omit<ComposerTextCheckpoint, "lastText">): void {
    const previous = this.#drafts.get(sessionId);
    if (previous && incoming.revision <= previous.revision) return;
    const lastText = incoming.text.length === 0 && previous?.text.length ? previous.text : previous?.lastText;
    this.#drafts.set(sessionId, {
      ...incoming,
      ...(lastText !== undefined ? { lastText } : {}),
      ...(!incoming.seedId && previous?.seedId ? { seedId: previous.seedId } : {}),
    });
    if (!this.#persistentSessions.has(sessionId) && this.options.canPersist(sessionId) && (incoming.text.length || lastText?.length)) {
      // Retain synchronously before a selection change can discard a provisional chat;
      // its metadata must reach storage before the first text checkpoint.
      this.#retentions.set(sessionId, this.options.retainSession(sessionId));
      this.#persistentSessions.add(sessionId);
    }
    this.#changed();
  }

  beginSubmission(sessionId: string, requestId: string, submitted: { revision: number; text: string }): void {
    const current = this.#drafts.get(sessionId);
    if (current && submitted.revision < current.revision) {
      throw new Error("The prompt changed before sending. Review the current draft and send again.");
    }
    this.checkpoint(sessionId, submitted);
    const clearedRevision = submitted.revision + 1;
    this.#submissions.set(sessionId, { requestId, text: submitted.text, clearedRevision });
    this.checkpoint(sessionId, { revision: clearedRevision, text: "" });
  }

  resolveSubmission(sessionId: string, requestId: string, succeeded: boolean): ComposerTextCheckpoint | null {
    const submitted = this.#submissions.get(sessionId);
    if (!submitted || submitted.requestId !== requestId) return null;
    this.#submissions.delete(sessionId);
    const current = this.#drafts.get(sessionId);
    if (!succeeded && current?.revision === submitted.clearedRevision && current.text.length === 0) {
      this.checkpoint(sessionId, { revision: current.revision + 1, text: submitted.text });
      return this.get(sessionId);
    }
    return null;
  }

  release(sessionId: string): void {
    this.#drafts.delete(sessionId);
    this.#persistentSessions.delete(sessionId);
    this.#retentions.delete(sessionId);
    this.#submissions.delete(sessionId);
    this.#changed();
  }

  /** Coalesce edits behind an in-flight write; never let an older write finish last. */
  flush(): Promise<void> {
    if (this.#saving) return this.#saving;
    let failed = false;
    const save = async (): Promise<void> => {
      while (this.#dirty) {
        this.#dirty = false;
        for (const [id, retained] of this.#retentions) {
          try { await retained; }
          catch (error) {
            this.#persistentSessions.delete(id);
            this.#retentions.delete(id);
            throw error;
          }
          if (this.#retentions.get(id) === retained) this.#retentions.delete(id);
        }
        // Persistence is a saved admission decision. A shutting-down Registry no
        // longer lists live sessions; that must not erase their saved drafts.
        const drafts = [...this.#drafts].filter(([id]) => this.#persistentSessions.has(id))
          .map(([sessionId, draft]) => ({ sessionId, ...draft }));
        await this.storage.update(STORAGE_KEY, { version: 1, drafts });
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

  #changed(): void {
    this.#dirty = true;
    void this.flush();
  }
}
