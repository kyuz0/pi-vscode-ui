import { VOICE_MIME_TYPES, type VoiceAudio } from "$shared/model/voiceInputModel";

/** Owns microphone tracks, final recorder events and late permission results together. */
export class AudioCapture {
  #stream: MediaStream | undefined;
  #recorder: MediaRecorder | undefined;
  #cancelled = false;
  #chunks: Blob[] = [];
  #audioContext: AudioContext | undefined;
  #animation: number | undefined;
  #limitTimer: ReturnType<typeof setInterval> | undefined;

  constructor(readonly maxRecordingSeconds: number, readonly completed: (audio: VoiceAudio) => void, readonly failed: (error: Error) => void, readonly level?: (value: number | undefined) => void) {}

  async start(): Promise<void> {
    try {
      if (!Number.isSafeInteger(this.maxRecordingSeconds) || this.maxRecordingSeconds < 1) throw new Error("Voice input: set Maximum recording seconds to a positive whole number in FrostPi settings.");
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone access requires HTTPS or a localhost browser address. Open FrostPi through a secure connection and try again.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (this.#cancelled) { stream.getTracks().forEach(track => track.stop()); return; }
      this.#stream = stream;
      const mimeType = VOICE_MIME_TYPES.filter(type => type.includes("webm") || type.includes("ogg")).find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error("This browser cannot record WebM or Ogg audio. Use a browser supporting Opus recording.");
      const recorder = new MediaRecorder(stream, { mimeType });
      this.#recorder = recorder;
      recorder.ondataavailable = event => { if (!this.#cancelled && event.data.size) this.#chunks.push(event.data); };
      recorder.onstop = () => { void this.#complete(mimeType); };
      recorder.onerror = () => this.#fail(new Error("The browser could not record audio. Check your microphone and try again."));
      recorder.start();
      const started = performance.now();
      this.#limitTimer = setInterval(() => {
        if (performance.now() - started >= this.maxRecordingSeconds * 1000) this.stop();
      }, 1000);
      this.#monitor(stream);
    } catch (error) { this.#fail(error instanceof Error ? error : new Error(String(error))); }
  }

  stop(): void {
    if (this.#recorder?.state === "recording") this.#recorder.stop();
    this.#release();
  }

  cancel(): void {
    this.#cancelled = true;
    this.stop();
    this.#chunks = [];
  }

  #monitor(stream: MediaStream): void {
    // Metering is optional: failure must not discard an otherwise usable recording.
    if (!this.level || typeof AudioContext === "undefined") return;
    try {
      const context = new AudioContext();
      this.#audioContext = context;
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const sample = () => {
        if (this.#audioContext !== context) return;
        if (context.state !== "running") {
          this.level?.(undefined);
          this.#animation = requestAnimationFrame(sample);
          return;
        }
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
        // Increase visual sensitivity for quiet microphones; this is volume, not speech recognition.
        this.level?.(Math.min(1, rms * 4));
        this.#animation = requestAnimationFrame(sample);
      };
      void context.resume().then(sample, () => this.#releaseMeter());
    } catch { this.#releaseMeter(); }
  }

  #releaseMeter(): void {
    if (this.#animation !== undefined) cancelAnimationFrame(this.#animation);
    this.#animation = undefined;
    const context = this.#audioContext;
    this.#audioContext = undefined;
    if (context) void context.close().catch(() => { /* Recording cleanup also owns the microphone tracks. */ });
    this.level?.(undefined);
  }

  #release(): void {
    if (this.#limitTimer !== undefined) clearInterval(this.#limitTimer);
    this.#limitTimer = undefined;
    this.#releaseMeter();
    this.#stream?.getTracks().forEach(track => track.stop()); this.#stream = undefined;
  }

  #fail(error: Error): void {
    if (this.#cancelled) return;
    this.cancel();
    this.failed(error);
  }

  async #complete(mimeType: VoiceAudio["mimeType"]): Promise<void> {
    this.#release();
    if (this.#cancelled) return;
    const blob = new Blob(this.#chunks, { type: mimeType }); this.#chunks = [];
    if (!blob.size) { this.#fail(new Error("The microphone returned an empty recording. Check your microphone and try again.")); return; }
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") resolve(reader.result.split(",")[1] ?? "");
          else reject(new Error("FrostPi could not encode the recorded audio. Record again."));
        };
        reader.onerror = () => reject(new Error("FrostPi could not read the recorded audio. Record again."));
        reader.readAsDataURL(blob);
      });
      if (!this.#cancelled) this.completed({ data, mimeType });
    } catch (error) { this.#fail(error instanceof Error ? error : new Error(String(error))); }
  }
}
