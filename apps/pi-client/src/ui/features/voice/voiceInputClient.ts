import { get, writable } from "svelte/store";
import { AudioCapture } from "./AudioCapture";
import type { VoiceAudio } from "$shared/model/voiceInputModel";
import type { HostToWebviewPayload } from "$shared/bridge/hostToWebview";
import { postToHost } from "../../bridge/hostBridge";
import { presentationStore, showToast } from "../../state/sessionViewStore.svelte";
import { getDraft } from "../composer/composerDraftStore.svelte";
import { insertDraftText, type DraftAuthority } from "../composer/composerDraftSync";
import { createId } from "../../utils/createId";

interface VoiceDraft {
  maxRecordingSeconds: number; requestId: string; sessionId: string; revision: number; authority: DraftAuthority;
  state: "starting" | "recording" | "transcribing" | "ready" | "failed"; canInsertAutomatically: boolean; text?: string; audio?: VoiceAudio; error?: string; audioLevel?: number | undefined;
}

const captures = new Map<string, AudioCapture>();

export const voiceDrafts = writable<Record<string, VoiceDraft>>({});

// A switch away and back must not make an old result appear current again.
presentationStore.subscribe(presentation => {
  for (const draft of Object.values(get(voiceDrafts))) {
    if (presentation.displayedSession?.id === draft.sessionId && presentation.composerDraftAuthority === draft.authority) continue;
    if (draft.state === "starting" || draft.state === "recording") cancelVoiceInput(draft.sessionId);
    else voiceDrafts.update(current => ({ ...current, [draft.sessionId]: { ...draft, canInsertAutomatically: false } }));
  }
});

export function cancelVoiceInput(sessionId: string): void {
  const draft = get(voiceDrafts)[sessionId];
  if (!draft) return;
  captures.get(draft.requestId)?.cancel();
  captures.delete(draft.requestId);
  if (draft.state === "transcribing") postToHost({ type: "cancelVoiceInput", requestId: draft.requestId });
  voiceDrafts.update(current => { const next = { ...current }; delete next[sessionId]; return next; });
}

export function startVoiceInput(sessionId: string, authority: DraftAuthority): void {
  for (const draft of Object.values(get(voiceDrafts))) if (draft.state !== "ready" && draft.state !== "failed") cancelVoiceInput(draft.sessionId);
  const configuration = get(presentationStore).voiceInput;
  if (!configuration) return;
  const requestId = createId("dictation");
  const revision = getDraft(sessionId).revision;
  voiceDrafts.update(current => ({ ...current, [sessionId]: {
    maxRecordingSeconds: configuration.maxRecordingSeconds, requestId, sessionId, revision, authority, state: "starting", canInsertAutomatically: true,
  } }));
  const capture = new AudioCapture(configuration.maxRecordingSeconds, audio => {
    captures.delete(requestId);
    if (get(voiceDrafts)[sessionId]?.requestId !== requestId) return;
    voiceDrafts.update(current => ({ ...current, [sessionId]: { ...current[sessionId]!, audio, state: "transcribing" } }));
    postToHost({ type: "requestVoiceInput", sessionId, requestId, revision, audio });
  }, error => {
    if (get(voiceDrafts)[sessionId]?.requestId !== requestId) return;
    cancelVoiceInput(sessionId);
    showToast("error", error.name === "NotAllowedError"
      ? "Microphone access is blocked. Allow the microphone in your browser’s site settings. An embedded editor also needs microphone access from its parent page."
      : error.message);
  }, value => {
    const audioLevel = value === undefined ? undefined : Math.round(value * 100) / 100;
    voiceDrafts.update(current => {
      const active = current[sessionId];
      return active?.requestId === requestId && active.audioLevel !== audioLevel
        ? { ...current, [sessionId]: { ...active, audioLevel } } : current;
    });
  });
  captures.set(requestId, capture);
  void capture.start().then(() => voiceDrafts.update(current => {
    const active = current[sessionId];
    return active?.requestId === requestId && active.state === "starting"
      ? { ...current, [sessionId]: { ...active, state: "recording" } } : current;
  }));
}

export function stopVoiceInput(sessionId: string): void {
  const draft = get(voiceDrafts)[sessionId];
  if (draft?.state === "recording") captures.get(draft.requestId)?.stop();
}

if (typeof window !== "undefined") window.addEventListener("pagehide", () => {
  for (const draft of Object.values(get(voiceDrafts))) cancelVoiceInput(draft.sessionId);
});

export function deliverVoiceInput(message: Extract<HostToWebviewPayload, { type: "voiceInputResult" }>): void {
  applyVoiceInput(message);
  // A successful insertion checkpoints its text before releasing the Host result.
  postToHost({ type: "acknowledgeVoiceInput", requestId: message.requestId });
}

function applyVoiceInput(message: Extract<HostToWebviewPayload, { type: "voiceInputResult" }>): void {
  const draft = get(voiceDrafts)[message.sessionId];
  if (!draft || draft.state !== "transcribing" || draft.requestId !== message.requestId || draft.revision !== message.revision) return;
  if (message.cancelled) { cancelVoiceInput(draft.sessionId); return; }
  if (message.error || typeof message.text !== "string") {
    const error = message.error ?? "Voice transcription returned no text. Try again.";
    voiceDrafts.update(current => ({ ...current, [draft.sessionId]: { ...draft, state: "failed", error } }));
    showToast("error", error);
    return;
  }
  const presentation = get(presentationStore);
  const text = message.text;
  voiceDrafts.update(current => {
    const ready = { ...draft, state: "ready" as const, text };
    delete ready.audio; delete ready.error;
    return { ...current, [draft.sessionId]: ready };
  });
  if (draft.canInsertAutomatically && presentation.displayedSession?.id === draft.sessionId &&
    presentation.composerDraftAuthority === draft.authority && getDraft(draft.sessionId).revision === draft.revision) {
    insertVoiceInput(draft.sessionId, draft.authority);
  }
}

export function retryVoiceInput(sessionId: string): void {
  const draft = get(voiceDrafts)[sessionId];
  if (draft?.state !== "failed" || !draft.audio || get(presentationStore).displayedSession?.id !== sessionId) return;
  const requestId = createId("dictation");
  voiceDrafts.update(current => ({ ...current, [sessionId]: { ...draft, requestId, state: "transcribing" } }));
  postToHost({ type: "requestVoiceInput", sessionId, requestId, revision: draft.revision, audio: draft.audio });
}

export function insertVoiceInput(sessionId: string, authority: DraftAuthority): void {
  const draft = get(voiceDrafts)[sessionId];
  const presentation = get(presentationStore);
  if (draft?.state !== "ready" || !draft.text || presentation.displayedSession?.id !== sessionId ||
    presentation.composerDraftAuthority !== authority) return;
  // Match sendPrompt's supported text size; do not lose either piece of text.
  if (getDraft(sessionId).text.length + draft.text.length + 2 > 2_000_000) {
    showToast("error", "The transcript and current draft exceed FrostPi's 2,000,000-character prompt limit. Shorten the draft before inserting."); return;
  }
  insertDraftText(sessionId, authority, draft.text);
  cancelVoiceInput(sessionId);
}
