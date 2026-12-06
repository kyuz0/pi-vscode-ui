import type { QueuedPromptView } from "../../shared/model/conversationModel.js";

export interface PersistedSessionRecord {
  id: string;
  title: string;
  cwd: string;
  sessionFile?: string;
  /** False only when the runtime has not yet saved a user or assistant message. */
  hasSavedConversation?: boolean;
  ephemeral?: boolean;
  hasComposerDraft?: boolean;
  /** Checkpoint of Runtime-owned pending input, restored paused after process/host restart. */
  pendingPrompts?: QueuedPromptView[];
  updatedAt: number;
}

export interface PersistedSessionRegistry {
  version: 1;
  activeSessionId: string | null;
  sessions: PersistedSessionRecord[];
}
