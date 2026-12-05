import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioCapture } from "$ui/features/voice/AudioCapture";

class RecorderFixture {
  static instances: RecorderFixture[] = [];
  static isTypeSupported(type: string): boolean { return type.includes("webm"); }
  state = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { RecorderFixture.instances.push(this); }
  start(): void { this.state = "recording"; }
  stop(): void { this.state = "inactive"; }
  finish(): void { this.ondataavailable?.({ data: new Blob(["synthetic audio"]) }); this.onstop?.(); }
}
class ReaderFixture {
  static instances: ReaderFixture[] = [];
  result = "data:audio/webm;base64,c3ludGhldGlj";
  onload: (() => void) | null = null;
  constructor() { ReaderFixture.instances.push(this); }
  readAsDataURL(): void { /* Completion is gated by each test. */ }
}

beforeEach(() => {
  RecorderFixture.instances = []; ReaderFixture.instances = [];
  vi.stubGlobal("MediaRecorder", RecorderFixture); vi.stubGlobal("FileReader", ReaderFixture);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

function microphone(): { stream: MediaStream; stop: ReturnType<typeof vi.fn> } {
  const stop = vi.fn();
  return { stream: { getTracks: () => [{ stop }] } as unknown as MediaStream, stop };
}
function permission(getUserMedia: () => Promise<MediaStream>): void {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
}

describe("browser microphone ownership", () => {
  it("stops tracks granted after cancellation without starting a recorder", async () => {
    const input = microphone(); let grant!: (stream: MediaStream) => void;
    permission(() => new Promise(resolve => { grant = resolve; }));
    const completed = vi.fn(), failed = vi.fn(); const capture = new AudioCapture(30, completed, failed);
    const starting = capture.start(); capture.cancel(); grant(input.stream); await starting;
    expect(input.stop).toHaveBeenCalledOnce(); expect(RecorderFixture.instances).toHaveLength(0);
    expect(completed).not.toHaveBeenCalled(); expect(failed).not.toHaveBeenCalled();
  });

  it("releases the microphone on Stop and waits for the final data before encoding", async () => {
    const input = microphone(); permission(() => Promise.resolve(input.stream));
    const completed = vi.fn(); const capture = new AudioCapture(30, completed, vi.fn()); await capture.start();
    capture.stop(); expect(input.stop).toHaveBeenCalledOnce(); expect(completed).not.toHaveBeenCalled();
    RecorderFixture.instances[0]!.finish(); expect(completed).not.toHaveBeenCalled();
    ReaderFixture.instances[0]!.onload?.(); await Promise.resolve();
    expect(completed).toHaveBeenCalledExactlyOnceWith({ data: "c3ludGhldGlj", mimeType: "audio/webm" });
  });

  it("discards late final-data and encoding callbacks after cancellation", async () => {
    const input = microphone(); permission(() => Promise.resolve(input.stream));
    const completed = vi.fn(); const capture = new AudioCapture(30, completed, vi.fn()); await capture.start();
    capture.stop(); RecorderFixture.instances[0]!.finish(); capture.cancel();
    ReaderFixture.instances[0]!.onload?.(); await Promise.resolve(); expect(completed).not.toHaveBeenCalled();
    expect(input.stop).toHaveBeenCalledOnce();
  });

  it("reports real microphone levels and releases the meter on Stop", async () => {
    const input = microphone(); permission(() => Promise.resolve(input.stream));
    let nextFrame: FrameRequestCallback | undefined;
    const cancelledFrame = vi.fn();
    vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => { nextFrame = callback; return 7; }));
    vi.stubGlobal("cancelAnimationFrame", cancelledFrame);
    let amplitude = 0;
    let contextState = "running";
    const close = vi.fn(() => Promise.resolve());
    const connect = vi.fn();
    class ContextFixture {
      get state(): string { return contextState; }
      resume(): Promise<void> { return Promise.resolve(); }
      close = close;
      createMediaStreamSource(): { connect: typeof connect } { return { connect }; }
      createAnalyser(): { fftSize: number; getFloatTimeDomainData: (values: Float32Array) => void } {
        return { fftSize: 256, getFloatTimeDomainData: values => values.fill(amplitude) };
      }
    }
    vi.stubGlobal("AudioContext", ContextFixture);
    const level = vi.fn();
    const capture = new AudioCapture(30, vi.fn(), vi.fn(), level);
    await capture.start(); await Promise.resolve();
    expect(level).toHaveBeenLastCalledWith(0);
    amplitude = 0.125; nextFrame?.(0);
    expect(level).toHaveBeenLastCalledWith(0.5);
    contextState = "suspended"; nextFrame?.(0);
    expect(level).toHaveBeenLastCalledWith(undefined);
    contextState = "running";
    amplitude = 0; nextFrame?.(0);
    expect(level).toHaveBeenLastCalledWith(0);
    const lateFrame = nextFrame;
    capture.stop();
    expect(input.stop).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
    expect(cancelledFrame).toHaveBeenCalledWith(7);
    expect(level).toHaveBeenLastCalledWith(undefined);
    level.mockClear(); lateFrame?.(0); expect(level).not.toHaveBeenCalled();
  });

  it("keeps recording when audio metering is unavailable", async () => {
    const input = microphone(); permission(() => Promise.resolve(input.stream));
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("Audio metering unavailable"); } });
    const failed = vi.fn(), level = vi.fn();
    const capture = new AudioCapture(30, vi.fn(), failed, level); await capture.start();
    expect(RecorderFixture.instances[0]!.state).toBe("recording");
    expect(failed).not.toHaveBeenCalled(); expect(level).toHaveBeenLastCalledWith(undefined);
    capture.cancel(); expect(input.stop).toHaveBeenCalledOnce();
  });

  it("finishes at the configured duration and transcribes the captured audio", async () => {
    vi.useFakeTimers();
    const input = microphone(); permission(() => Promise.resolve(input.stream));
    const completed = vi.fn(), failed = vi.fn();
    const capture = new AudioCapture(2, completed, failed); await capture.start();
    await vi.advanceTimersByTimeAsync(1999);
    expect(RecorderFixture.instances[0]!.state).toBe("recording");
    await vi.advanceTimersByTimeAsync(1);
    expect(RecorderFixture.instances[0]!.state).toBe("inactive");
    expect(input.stop).toHaveBeenCalledOnce();
    RecorderFixture.instances[0]!.finish(); ReaderFixture.instances[0]!.onload?.(); await Promise.resolve();
    expect(completed).toHaveBeenCalledExactlyOnceWith({ data: "c3ludGhldGlj", mimeType: "audio/webm" });
    expect(failed).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, -1, 1.5, Number.NaN])("rejects an invalid recording limit before opening the microphone: %s", async limit => {
    const requested = vi.fn(); permission(requested);
    const failed = vi.fn(); const capture = new AudioCapture(limit, vi.fn(), failed); await capture.start();
    expect(requested).not.toHaveBeenCalled();
    expect(failed.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    expect((failed.mock.calls[0]?.[0] as Error).message).toContain("positive whole number");
  });

  it("reports recording failure once and releases its microphone", async () => {
    const input = microphone(); permission(() => Promise.resolve(input.stream));
    const completed = vi.fn(), failed = vi.fn(); const capture = new AudioCapture(30, completed, failed); await capture.start();
    RecorderFixture.instances[0]!.onerror?.(); RecorderFixture.instances[0]!.onerror?.();
    RecorderFixture.instances[0]!.finish(); expect(input.stop).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledOnce(); expect(completed).not.toHaveBeenCalled();
  });
});
