import { resolveSpeechCredential, type ProviderResolutionInput } from "@frostime/provider-usage";
import type { VoiceInputConfiguration } from "../../shared/model/voiceInputModel.js";
import { SPEECH_ENDPOINTS, transcriptionUrl, type TranscriptionSettings, type VoiceAudio, type VoiceInputService } from "./voiceInput.js";

/** Standard audio API client. A managed deployment can supply its inference gateway. */
export class TranscriptionClient implements VoiceInputService {
  constructor(readonly settings: () => TranscriptionSettings, readonly credentials: () => ProviderResolutionInput = () => ({})) {}

  configuration(): VoiceInputConfiguration | undefined {
    const value = this.settings();
    return (value.provider && value.provider !== "custom" || value.endpoint) && value.model ? { maxRecordingSeconds: value.maxRecordingSeconds } : undefined;
  }

  async transcribe(audio: VoiceAudio, signal: AbortSignal): Promise<string> {
    const settings = this.settings();
    if (!this.configuration()) throw new Error("Configure Voice input's transcription API base URL and model in FrostPi settings first.");
    const provider = settings.provider ?? "custom";
    const endpoint = provider === "custom" ? settings.endpoint : SPEECH_ENDPOINTS[provider];
    let authorization: string | undefined;
    let secrets: readonly string[] = [];
    if (provider !== "custom") {
      const credential = await resolveSpeechCredential(provider, this.credentials());
      if (credential.status !== "ready") throw new Error(`Voice input (${provider}): ${credential.reason}. Configure this provider in Pi before retrying.`);
      authorization = credential.authorization;
      secrets = credential.secrets;
    }
    // Keep complete diagnostics while removing credentials, including an upstream echo.
    const safe = (text: string) => {
      for (const secret of [...secrets, authorization ?? ""].filter(Boolean).sort((a, b) => b.length - a.length)) text = text.split(secret).join("<redacted>");
      return text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, "Bearer <redacted>");
    };
    signal.throwIfAborted();
    const form = new FormData();
    form.set("model", settings.model);
    form.set("response_format", "json");
    if (settings.language) form.set("language", settings.language);
    const extension = audio.mimeType.includes("ogg") ? "ogg" : audio.mimeType.includes("webm") ? "webm" : "wav";
    form.set("file", new Blob([Buffer.from(audio.data, "base64")], { type: audio.mimeType }), `recording.${extension}`);
    let response: Response;
    try {
      response = await fetch(transcriptionUrl(endpoint), {
        method: "POST", body: form, signal, redirect: "error",
        headers: authorization ? { Authorization: authorization } : {},
      });
    } catch (error) {
      if (signal.aborted) throw error;
      const failure = error instanceof Error ? error : new Error(String(error));
      const cause = failure.cause instanceof Error ? failure.cause.message : "";
      throw new Error(`Voice transcription connection failed: ${safe(failure.message)}${cause ? ` (${safe(cause)})` : ""}. Check the configured service and network connection.`);
    }
    let body: string;
    try { body = await response.text(); }
    catch (error) {
      if (signal.aborted) throw error;
      const failure = error instanceof Error ? error : new Error(String(error));
      const cause = failure.cause instanceof Error ? failure.cause.message : "";
      throw new Error(`Voice transcription response was interrupted (HTTP ${response.status}): ${safe(failure.message)}${cause ? ` (${safe(cause)})` : ""}. Check the service connection and retry.`);
    }
    if (!response.ok) {
      const nextStep: Record<number, string> = {
        401: "Check the speech service or gateway authentication.",
        403: "Check access to the selected speech service and model.",
        408: "The service timed out. Retry or increase its timeout.",
        413: "Use a shorter recording or increase the service's upload limit.",
        415: `The service must accept ${audio.mimeType} recordings.`,
        422: "Check the model, supported audio format and duration against the service's diagnostic.",
        429: "Wait before retrying and check the service's usage limits.",
        504: "The service or gateway timed out. Retry or increase its timeout.",
      };
      throw new Error(`Voice transcription returned HTTP ${response.status}: ${safe(body || response.statusText)}. ${nextStep[response.status] ?? "Check the selected service and its diagnostic."}`);
    }
    let value: unknown;
    try { value = JSON.parse(body); }
    catch { throw new Error("The transcription service returned invalid JSON. Choose a service supporting /audio/transcriptions with a JSON text response."); }
    if (!value || typeof value !== "object" || !("text" in value) || typeof value.text !== "string") {
      throw new Error("The transcription service returned no JSON text field. Choose a speech-to-text service supporting /audio/transcriptions.");
    }
    if (!value.text.trim()) throw new Error("No speech was detected. Check the microphone and record again.");
    return value.text;
  }
}
