import { prependComposerDraftContent, type ComposerDraftContent, type ComposerDraftView, type ComposerTextCheckpoint } from "$shared/model/composerDraftModel";

import { postToHost } from "../../bridge/hostBridge";
import { get } from "svelte/store";
import { clientCapabilities } from "../../state/clientCapabilities.svelte";
import { getDraft, hasDraft, replaceDraftLocally, type DraftImage, type SessionDraft } from "./composerDraftStore.svelte";

export type DraftAuthority = "webview" | "host";

export function applyHostDraft(sessionId: string, draft: ComposerDraftView): void {
  const current = getDraft(sessionId);
  if (draft.revision < current.revision) return;
  replaceDraftLocally(sessionId, {
    ...current,
    revision: draft.revision,
    text: draft.text,
    images: draft.images.map((image) => ({
      ...image,
      dataUrl: `data:${image.mimeType};base64,${image.data}`,
    })),
  });
}

export function applyTextCheckpoint(sessionId: string, checkpoint: ComposerTextCheckpoint): void {
  const current = getDraft(sessionId);
  // A text-only checkpoint must never replace attachments or an equal/newer local edit.
  if (hasDraft(sessionId) && checkpoint.revision <= current.revision) return;
  const next = { ...current, ...checkpoint,
    images: checkpoint.images !== undefined ? checkpoint.images.map(localImage) : current.images };
  delete next.transientSeed;
  replaceDraftLocally(sessionId, next);
}

export function applyTextRestoration(sessionId: string, checkpoint: ComposerTextCheckpoint, clearedRevision: number, authority: DraftAuthority): void {
  const current = getDraft(sessionId);
  if (current.transientSeed) return;
  if (current.revision > checkpoint.revision) return;
  if ((current.revision === clearedRevision && !current.text.length && !current.images.length) || !hasDraft(sessionId)) {
    applyTextCheckpoint(sessionId, checkpoint);
  } else if (current.text !== checkpoint.text || current.images.length) {
    // A user edit can share the unseen restoration's revision. Keep it and
    // advance past that revision before checkpointing, rather than dropping it.
    replaceDraftLocally(sessionId, { ...current, revision: checkpoint.revision });
    updateDraft(sessionId, authority, draft => draft);
  }
}

export function updateDraft(
  sessionId: string,
  authority: DraftAuthority,
  update: (draft: SessionDraft) => Omit<SessionDraft, "revision"> | SessionDraft,
  options: { checkpointText?: boolean; seedId?: string } = {},
): SessionDraft {
  const current = getDraft(sessionId);
  const updated = update(current);
  const next = {
    ...current, ...updated, revision: current.revision + 1,
    ...(options.seedId ? { seedId: options.seedId } : {}),
    ...(updated.text.length === 0 && current.text.length ? { lastText: current.text } : {}),
  };
  if (options.checkpointText === false) next.transientSeed = true;
  else delete next.transientSeed;
  replaceDraftLocally(sessionId, next);
  if (authority === "host") postDraftMutation(sessionId, current, next);
  if (options.checkpointText !== false && get(clientCapabilities).persistentComposerText) postToHost({
    type: "checkpointComposerText", sessionId, revision: next.revision, text: next.text,
    ...(next.seedId ? { seedId: next.seedId } : {}),
    ...(current.images.length !== next.images.length || current.images.some((image, index) => image !== next.images[index])
      ? { images: next.images.map(({ id, name, mimeType, data, size }) => ({ id, name, mimeType, data, size })) } : {}),
  });
  return next;
}

export function setDraft(
  sessionId: string,
  authority: DraftAuthority,
  draft: ComposerDraftContent | SessionDraft,
  options: { checkpointText?: boolean; seedId?: string } = {},
): SessionDraft {
  return updateDraft(sessionId, authority, () => ({
    text: draft.text,
    images: draft.images.map((image) => localImage(image)),
  }), options);
}

export function clearDraft(sessionId: string, authority: DraftAuthority): SessionDraft {
  return updateDraft(sessionId, authority, () => ({ text: "", images: [] }));
}

/** Prepend Host-returned recovered content to the latest Webview draft; the caller applies it once. */
export function mergeRecoveredDraftContent(sessionId: string, recovered: ComposerDraftContent): SessionDraft {
  return updateDraft(sessionId, "webview", (current) => {
    const merged = prependComposerDraftContent({ text: current.text, images: current.images }, recovered);
    return { text: merged.text, images: merged.images.map((image) => localImage(image)) };
  });
}

export function clearDraftForSubmission(sessionId: string): number {
  const current = getDraft(sessionId);
  const clearedRevision = current.revision + 1;
  replaceDraftLocally(sessionId, {
    ...current, revision: clearedRevision, text: "", images: [],
    ...(current.text.length ? { lastText: current.text } : {}),
  });
  return clearedRevision;
}

export function insertDraftText(sessionId: string, authority: DraftAuthority, text: string): SessionDraft {
  return updateDraft(sessionId, authority, (draft) => {
    const separator = draft.text.trim().length ? "\n\n" : "";
    return { ...draft, text: `${draft.text}${separator}${text}` };
  });
}

export function prefixDraftText(sessionId: string, authority: DraftAuthority, text: string): SessionDraft {
  return updateDraft(sessionId, authority, (draft) => ({
    ...draft,
    text: `${text}\n\n${draft.text}`,
  }));
}

export function setDraftText(sessionId: string, authority: DraftAuthority, text: string): SessionDraft {
  return updateDraft(sessionId, authority, (draft) => ({ ...draft, text }));
}

export function draftForHost(sessionId: string): ComposerDraftView {
  const { revision, text, images } = getDraft(sessionId);
  return {
    revision,
    text,
    images: images.map(({ id, name, mimeType, data, size }) => ({ id, name, mimeType, data, size })),
  };
}

function postDraftMutation(sessionId: string, previous: SessionDraft, draft: SessionDraft): void {
  const previousImageIds = new Set(previous.images.map((image) => image.id));
  postToHost({
    type: "updateComposerDraft",
    sessionId,
    draft: {
      revision: draft.revision,
      text: draft.text,
      imageIds: draft.images.map((image) => image.id),
      addedImages: draft.images
        .filter((image) => !previousImageIds.has(image.id))
        .map(({ id, name, mimeType, data, size }) => ({ id, name, mimeType, data, size })),
    },
  });
}

function localImage(image: ComposerDraftContent["images"][number] | DraftImage): DraftImage {
  return "dataUrl" in image ? { ...image } : {
    ...image,
    dataUrl: `data:${image.mimeType};base64,${image.data}`,
  };
}
