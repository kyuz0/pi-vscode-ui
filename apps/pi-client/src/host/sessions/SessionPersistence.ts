import type { HostMemento } from "../clientHost.js";
import { validateProjectedImageAttachments } from "../../core/attachments/normalizeImageAttachment.js";
import type { QueuedPromptView } from "../../shared/model/conversationModel.js";

import type { PersistedSessionRecord, PersistedSessionRegistry } from "./sessionTypes.js";

const STORAGE_KEY = "frostpi.sessions.v1";

export class SessionPersistence {
  readonly #state: HostMemento;
  readonly #unreadableRecords: unknown[] = [];
  readonly loadErrors: string[] = [];

  constructor(state: HostMemento) {
    this.#state = state;
  }

  load(): PersistedSessionRegistry {
    this.#unreadableRecords.length = 0;
    this.loadErrors.length = 0;
    const stored = this.#state.get<PersistedSessionRegistry>(STORAGE_KEY);
    if (!stored || stored.version !== 1 || !Array.isArray(stored.sessions)) {
      return { version: 1, activeSessionId: null, sessions: [] };
    }
    const sessions: PersistedSessionRecord[] = [];
    for (const record of stored.sessions) {
      if (!isRecord(record)) {
        this.#unreadableRecords.push(record);
        this.loadErrors.push("A saved session has unreadable metadata. Its stored data was preserved.");
        continue;
      }
      try {
        if (record.pendingPrompts !== undefined) validatePendingPrompts(record.pendingPrompts);
        sessions.push(record);
      } catch (error) {
        this.#unreadableRecords.push(record);
        this.loadErrors.push(`Could not restore pending input for session ${record.id}: ${error instanceof Error ? error.message : String(error)}. Its stored data was preserved; restore it from the host's saved state before removing that session.`);
      }
    }
    return {
      version: 1,
      activeSessionId: typeof stored.activeSessionId === "string" ? stored.activeSessionId : null,
      sessions,
    };
  }

  save(activeSessionId: string | null, sessions: PersistedSessionRecord[]): PromiseLike<void> {
    return this.#state.update(STORAGE_KEY, { version: 1, activeSessionId, sessions: [...sessions, ...this.#unreadableRecords] });
  }
}

function validatePendingPrompts(prompts: QueuedPromptView[]): void {
  if (!Array.isArray(prompts)) throw new Error("pendingPrompts must be an array");
  const ids = new Set<string>();
  for (const prompt of prompts) {
    if (!prompt || typeof prompt !== "object" || typeof prompt.id !== "string" || !prompt.id
      || typeof prompt.text !== "string" || !Number.isFinite(prompt.timestamp) || !Array.isArray(prompt.images)
      || (prompt.editText !== undefined && typeof prompt.editText !== "string")
      || (prompt.editing !== undefined && typeof prompt.editing !== "boolean")) throw new Error("A pending message has unreadable text, identity, timestamp or attachment metadata");
    if (ids.has(prompt.id)) throw new Error(`Duplicate pending message identity: ${prompt.id}`);
    ids.add(prompt.id);
    for (const image of prompt.images) {
      if (!image || typeof image.id !== "string" || typeof image.name !== "string"
        || typeof image.dataUrl !== "string" || typeof image.mimeType !== "string"
        || !Number.isFinite(image.size) || image.size < 0) throw new Error(`Unreadable attachment metadata in pending message ${prompt.id}`);
    }
    validateProjectedImageAttachments(prompt.images, Infinity, Infinity);
  }
}

function isRecord(value: unknown): value is PersistedSessionRecord {
  return (
    typeof value === "object" && value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    typeof (value as { title?: unknown }).title === "string" &&
    typeof (value as { cwd?: unknown }).cwd === "string" &&
    typeof (value as { updatedAt?: unknown }).updatedAt === "number"
  );
}
