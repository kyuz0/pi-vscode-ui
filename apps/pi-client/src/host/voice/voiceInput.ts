import type { VoiceAudio, VoiceInputConfiguration } from "../../shared/model/voiceInputModel.js";
export type { VoiceAudio } from "../../shared/model/voiceInputModel.js";

/** Optional host-owned transcription. Audio destinations and configuration stay on the host. */
export interface VoiceInputService {
  configuration(): VoiceInputConfiguration | undefined;
  transcribe(audio: VoiceAudio, signal: AbortSignal): Promise<string>;
}

export interface TranscriptionSettings extends VoiceInputConfiguration {
  provider?: "custom" | "openrouter" | "huggingface";
  endpoint: string;
  model: string;
  language: string;
}

export function transcriptionUrl(endpoint: string): URL {
  let url: URL;
  try { url = new URL(endpoint); }
  catch { throw new Error("Voice input: enter an HTTP or HTTPS transcription API base URL."); }
  if (!(["http:", "https:"].includes(url.protocol)) || url.username || url.password || url.search || url.hash) {
    throw new Error("Voice input: use an HTTP or HTTPS API base URL without credentials, a query or a fragment.");
  }
  url.pathname = `${url.pathname.replace(/\/$/, "")}/audio/transcriptions`;
  return url;
}

export const SPEECH_ENDPOINTS = {
  openrouter: "https://openrouter.ai/api/v1", huggingface: "https://router.huggingface.co/v1",
} as const;
