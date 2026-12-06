import type { ComposerDraftContent } from "./composerDraftModel.js";

export interface QueuedPromptRecoveryView {
  state: "unavailable" | "ready" | "recovering";
  reason?: "session-unavailable" | "compacting" | "images-not-supported" | "image-limit" | "stopping";
}

export const UNAVAILABLE_QUEUED_PROMPT_RECOVERY: QueuedPromptRecoveryView = {
  state: "unavailable",
  reason: "session-unavailable",
};

export type QueuedPromptRecoveryWarning =
  | "delivery-uncertain"
  | "not-removed"
  | "images-dropped"
  | "host-size-limit"
  | "request-failed";

export interface QueuedPromptRecoveryOutcome {
  /** Confirmation of removal, not a promise that every attachment was returned. */
  certainty: "best-effort" | "confirmed";
  content: ComposerDraftContent;
  recoveredCount: number;
  /** Not confirmed removed, including unattempted/unknown results; does not imply delivery. */
  notRemovedCount: number;
  warnings: QueuedPromptRecoveryWarning[];
}

/** A concurrent edit must not turn a recovery into silent attachment loss. */
export function fitRecoveryImagesToDraft(
  outcome: QueuedPromptRecoveryOutcome,
  draftImageCount: number,
  maxImages: number,
): QueuedPromptRecoveryOutcome {
  if (!outcome.content.images.length || outcome.content.images.length + draftImageCount <= maxImages) return outcome;
  throw new Error("The draft changed and no longer has room for these images. Pending messages are preserved; make room or send them individually.");
}
