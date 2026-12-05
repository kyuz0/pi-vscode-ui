import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { SessionViewModel } from "$shared/model/sessionViewModel";
import type { WebviewToHostPayload } from "$shared/bridge/webviewToHost";

vi.mock("$ui/features/voice/AudioCapture", () => ({ AudioCapture: class {
  cancelled = false;
  constructor(readonly maxRecordingSeconds: number, readonly completed: (audio: { data: string; mimeType: string }) => void) {}
  start(): Promise<void> { return Promise.resolve(); }
  stop(): void { if (!this.cancelled) this.completed({ data: "ZmFrZQ==", mimeType: "audio/webm" }); }
  cancel(): void { this.cancelled = true; }
} }));

const bridge = vi.hoisted(() => ({ postToHost: vi.fn<(message: WebviewToHostPayload) => void>() }));
vi.mock("$ui/bridge/hostBridge", () => bridge);
vi.mock("$ui/bridge/hostBridge.js", () => bridge);
const { presentationStore, EMPTY_PRESENTATION } = await import("$ui/state/sessionViewStore.svelte");
const { composerDrafts, getDraft } = await import("$ui/features/composer/composerDraftStore.svelte");
const { updateDraft } = await import("$ui/features/composer/composerDraftSync");
const { voiceDrafts, startVoiceInput, cancelVoiceInput, stopVoiceInput, deliverVoiceInput, insertVoiceInput, retryVoiceInput } = await import("$ui/features/voice/voiceInputClient");

function display(id: string, authority: "host" | "webview" = "webview"): void {
  presentationStore.set({ ...EMPTY_PRESENTATION, displayedSession: { id } as SessionViewModel, composerDraftAuthority: authority, voiceInput: { maxRecordingSeconds: 30 } });
}
async function reply(id = "one", text = "dictated words"): Promise<void> {
  await Promise.resolve();
  stopVoiceInput(id);
  const request = get(voiceDrafts)[id];
  if (!request) throw new Error("Fixture has no active dictation");
  deliverVoiceInput({ type: "voiceInputResult", sessionId: id, requestId: request.requestId, revision: request.revision, text });
}

beforeEach(() => { composerDrafts.set({}); voiceDrafts.set({}); display("one"); bridge.postToHost.mockClear(); });

describe("dictation draft delivery", () => {
  it("cancels microphone startup on a chat switch and never uploads its late audio", async () => {
    startVoiceInput("one", "webview"); display("two"); await Promise.resolve();
    expect(get(voiceDrafts).one).toBeUndefined();
    stopVoiceInput("one");
    expect(bridge.postToHost.mock.calls.some(([message]) => message.type === "requestVoiceInput")).toBe(false);
  });

  it.each(["host", "webview"] as const)("preserves text, attachments and autosave under %s ownership, without sending", async authority => {
    display("one", authority);
    updateDraft("one", authority, () => ({ text: "Existing", images: [{ id: "image", name: "image.png", mimeType: "image/png", data: "AA==", dataUrl: "data:image/png;base64,AA==", size: 1 }] }));
    startVoiceInput("one", authority); await reply();
    expect(getDraft("one").text).toBe("Existing\n\ndictated words");
    expect(getDraft("one").images).toHaveLength(1);
    expect(bridge.postToHost.mock.calls.some(([message]) => message.type === "checkpointComposerText" && message.text.includes("dictated words"))).toBe(true);
    expect(bridge.postToHost.mock.calls.some(([message]) => message.type === "sendPrompt")).toBe(false);
  });

  it("keeps a failed recording for explicit retry and ignores the old reply", async () => {
    updateDraft("one", "webview", () => ({ text: "Existing", images: [] }));
    startVoiceInput("one", "webview"); await Promise.resolve(); stopVoiceInput("one");
    const first = get(voiceDrafts).one!;
    deliverVoiceInput({ type: "voiceInputResult", sessionId: "one", requestId: first.requestId, revision: first.revision, error: "HTTP 503: service restarting" });
    expect(get(voiceDrafts).one).toMatchObject({ state: "failed", audio: first.audio });
    expect(getDraft("one").text).toBe("Existing");
    const sentBeforeRetry = bridge.postToHost.mock.calls.filter(([message]) => message.type === "requestVoiceInput").length;
    expect(sentBeforeRetry).toBe(1);
    retryVoiceInput("one"); const retry = get(voiceDrafts).one!;
    expect(retry.requestId).not.toBe(first.requestId);
    expect(bridge.postToHost).toHaveBeenCalledWith({ type: "requestVoiceInput", sessionId: "one", requestId: retry.requestId, revision: first.revision, audio: first.audio });
    deliverVoiceInput({ type: "voiceInputResult", sessionId: "one", requestId: first.requestId, revision: first.revision, text: "obsolete" });
    expect(getDraft("one").text).toBe("Existing");
    deliverVoiceInput({ type: "voiceInputResult", sessionId: "one", requestId: retry.requestId, revision: retry.revision, text: "Recovered words" });
    expect(getDraft("one").text).toBe("Existing\n\nRecovered words");
    expect(get(voiceDrafts).one).toBeUndefined();
    expect(bridge.postToHost.mock.calls.some(([message]) => message.type === "sendPrompt")).toBe(false);
  });

  it("retains a transcript for explicit insertion after typing, including an edit back to the original text", async () => {
    startVoiceInput("one", "webview");
    updateDraft("one", "webview", current => ({ ...current, text: "edited" }));
    updateDraft("one", "webview", current => ({ ...current, text: "" }));
    await reply(); expect(getDraft("one").text).toBe("");
    expect(get(voiceDrafts).one?.state).toBe("ready");
    insertVoiceInput("one", "webview"); expect(getDraft("one").text).toBe("dictated words");
  });

  it("does not append after switching away and back, or into another chat", async () => {
    startVoiceInput("one", "webview"); await Promise.resolve(); stopVoiceInput("one"); display("two"); await reply();
    expect(getDraft("two").text).toBe("");
    insertVoiceInput("one", "webview"); expect(getDraft("one").text).toBe("");
    display("one"); expect(getDraft("one").text).toBe("");
    insertVoiceInput("one", "webview"); expect(getDraft("one").text).toBe("dictated words");
  });

  it("keeps panel handoff ownership authoritative and ignores a cancelled or superseded reply", async () => {
    startVoiceInput("one", "webview"); const old = get(voiceDrafts).one!;
    await Promise.resolve(); stopVoiceInput("one"); display("one", "host"); await reply(); expect(getDraft("one").text).toBe("");
    insertVoiceInput("one", "host"); expect(getDraft("one").text).toBe("dictated words");
    startVoiceInput("one", "host"); cancelVoiceInput("one");
    deliverVoiceInput({ type: "voiceInputResult", requestId: old.requestId, revision: old.revision, sessionId: "one", text: "stale" });
    expect(getDraft("one").text).toBe("dictated words");
  });
});
