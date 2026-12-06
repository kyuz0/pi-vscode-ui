import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientCapabilities } from "$ui/state/clientCapabilities.svelte";
import { VSCODE_CLIENT_UI_CAPABILITIES } from "$shared/model/clientUiCapabilities";

import type { WebviewToHostPayload } from "@frostime/pi-client/shared/bridge/webviewToHost";

const bridge = vi.hoisted(() => ({ postToHost: vi.fn<(message: WebviewToHostPayload) => void>() }));
vi.mock("$ui/bridge/hostBridge.js", () => bridge);

const { composerDrafts } = await import("$ui/features/composer/composerDraftStore.svelte.js");
const { applyHostDraft, applyTextCheckpoint, applyTextRestoration, prefixDraftText, updateDraft } = await import("$ui/features/composer/composerDraftSync.js");

function mutations() {
  return bridge.postToHost.mock.calls.map(([message]) => message).filter(message => message.type === "updateComposerDraft");
}

describe("Webview Composer draft synchronization", () => {
  beforeEach(() => {
    composerDrafts.set({});
    clientCapabilities.set(VSCODE_CLIENT_UI_CAPABILITIES);
    bridge.postToHost.mockClear();
  });

  afterEach(() => { clientCapabilities.set(VSCODE_CLIENT_UI_CAPABILITIES); });

  it("checkpoints image changes, omits their bytes on text edits, and restores their data URLs", () => {
    const image = { id: "image", name: "shot.png", mimeType: "image/png" as const, data: "AA==", size: 1 };
    updateDraft("session", "webview", (draft) => ({ ...draft, images: [{ ...image, dataUrl: "data:image/png;base64,AA==" }] }));
    expect(bridge.postToHost).toHaveBeenLastCalledWith({ type: "checkpointComposerText", sessionId: "session", revision: 1, text: "", images: [image] });
    updateDraft("session", "webview", (draft) => ({ ...draft, text: "new text" }));
    expect(bridge.postToHost).toHaveBeenLastCalledWith({ type: "checkpointComposerText", sessionId: "session", revision: 2, text: "new text" });
    composerDrafts.set({});
    applyTextCheckpoint("session", { revision: 2, text: "new text", images: [image] });
    expect(get(composerDrafts).session?.images).toEqual([{ ...image, dataUrl: "data:image/png;base64,AA==" }]);
    updateDraft("session", "webview", (draft) => ({ ...draft, images: [] }));
    expect(bridge.postToHost).toHaveBeenLastCalledWith({ type: "checkpointComposerText", sessionId: "session", revision: 3, text: "new text", images: [] });
  });

  it("keeps text local when a host does not support persisted prompt drafts", () => {
    clientCapabilities.set({ ...VSCODE_CLIENT_UI_CAPABILITIES, persistentComposerText: false });
    updateDraft("session", "webview", draft => ({ ...draft, text: "desktop-local draft" }));
    expect(get(composerDrafts).session?.text).toBe("desktop-local draft");
    expect(bridge.postToHost).not.toHaveBeenCalled();
  });

  it("checkpoints ordinary Sidebar text without handing live attachments to the Host", () => {
    updateDraft("session", "webview", (draft) => ({ ...draft, text: "local" }));

    expect(get(composerDrafts).session?.text).toBe("local");
    expect(bridge.postToHost).toHaveBeenCalledExactlyOnceWith({ type: "checkpointComposerText", sessionId: "session", revision: 1, text: "local" });
    expect(mutations()).toEqual([]);
  });

  it("posts externalized mutations immediately with a monotonically increasing revision", () => {
    updateDraft("session", "host", (draft) => ({ ...draft, text: "a" }));
    updateDraft("session", "host", (draft) => ({ ...draft, text: "ab" }));

    const revisions = mutations().map(message => message.draft.revision);
    expect(revisions).toEqual([1, 2]);
    expect(mutations()[1]).toMatchObject({
      type: "updateComposerDraft",
      sessionId: "session",
      draft: { text: "ab" },
    });
  });

  it("sends image bytes only when an attachment is added", () => {
    updateDraft("session", "host", (draft) => ({
      ...draft,
      images: [{ id: "image", name: "shot.png", mimeType: "image/png", data: "AA==", dataUrl: "data:image/png;base64,AA==", size: 1 }],
    }));
    updateDraft("session", "host", (draft) => ({ ...draft, text: "describe it" }));

    const [first, second] = mutations();
    expect(first?.type === "updateComposerDraft" && first.draft.addedImages).toHaveLength(1);
    expect(second?.type === "updateComposerDraft" && second.draft.addedImages).toEqual([]);
    expect(second?.type === "updateComposerDraft" && second.draft.imageIds).toEqual(["image"]);
  });

  it("prefixes generated context without changing existing text or attachments", () => {
    updateDraft("session", "host", () => ({
      text: "user instruction",
      images: [{ id: "image", name: "shot.png", mimeType: "image/png", data: "AA==", dataUrl: "data:image/png;base64,AA==", size: 1 }],
    }));
    bridge.postToHost.mockClear();

    const next = prefixDraftText("session", "host", "annotation block");

    expect(next.text).toBe("annotation block\n\nuser instruction");
    expect(next.images.map(({ id }) => id)).toEqual(["image"]);
    const posted = bridge.postToHost.mock.calls[0]?.[0];
    expect(posted?.type).toBe("updateComposerDraft");
    if (posted?.type !== "updateComposerDraft") throw new Error("Expected a Composer draft update");
    expect(posted.sessionId).toBe("session");
    expect(posted.draft.text).toBe("annotation block\n\nuser instruction");
    expect(posted.draft.imageIds).toEqual(["image"]);
    expect(posted.draft.addedImages).toEqual([]);
  });

  it("leaves the caret line after a prefixed block when the draft is empty", () => {
    expect(prefixDraftText("session", "webview", "annotation block").text).toBe("annotation block\n\n");
  });

  it("applies authoritative Host replacements without echoing them", () => {
    applyHostDraft("session", {
      revision: 7,
      text: "host draft",
      images: [{ id: "image", name: "shot.png", mimeType: "image/png", data: "AA==", size: 1 }],
    });

    expect(get(composerDrafts).session).toEqual({
      revision: 7,
      text: "host draft",
      images: [expect.objectContaining({ id: "image", dataUrl: "data:image/png;base64,AA==" })],
    });
    expect(bridge.postToHost).not.toHaveBeenCalled();

    applyHostDraft("session", { revision: 6, text: "stale", images: [] });
    expect(get(composerDrafts).session?.text).toBe("host draft");
  });

  it("hydrates a fresh chat from saved text without replacing equal-revision attachments or newer typing", () => {
    applyTextCheckpoint("session", { revision: 8, text: "saved", lastText: "previous", seedId: "seed" });
    expect(get(composerDrafts).session).toMatchObject({ text: "saved", lastText: "previous", seedId: "seed" });
    updateDraft("session", "webview", (draft) => ({ ...draft, images: [{
      id: "image", name: "shot.png", mimeType: "image/png", data: "AA==", dataUrl: "data:image/png;base64,AA==", size: 1,
    }] }));
    applyTextCheckpoint("session", { revision: 9, text: "stale equal value" });
    expect(get(composerDrafts).session?.text).toBe("saved");
    expect(get(composerDrafts).session?.images).toHaveLength(1);
    updateDraft("session", "webview", (draft) => ({ ...draft, text: "new typing" }));
    applyTextCheckpoint("session", { revision: 8, text: "old snapshot" });
    expect(get(composerDrafts).session?.text).toBe("new typing");
  });

  it("delivers a failed send after a replacement view has already mounted, then saves its next edit", () => {
    applyTextCheckpoint("session", { revision: 2, text: "", lastText: "submitted" });
    applyTextRestoration("session", { revision: 3, text: "submitted", lastText: "submitted" }, 2, "webview");
    expect(get(composerDrafts).session?.text).toBe("submitted");
    updateDraft("session", "webview", draft => ({ ...draft, text: "next edit" }));
    expect(bridge.postToHost).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 4, text: "next edit" }));
  });

  it("preserves and re-checkpoints typing that races an unseen failure restoration at the same revision", () => {
    applyTextCheckpoint("session", { revision: 2, text: "", lastText: "submitted" });
    updateDraft("session", "webview", draft => ({ ...draft, text: "new typing" }));
    applyTextRestoration("session", { revision: 3, text: "submitted" }, 2, "webview");
    expect(get(composerDrafts).session).toMatchObject({ revision: 4, text: "new typing" });
    expect(bridge.postToHost).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 4, text: "new typing" }));
  });
});
