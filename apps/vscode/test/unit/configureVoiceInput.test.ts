import { afterEach, beforeEach, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({
  pick: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  input: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(),
  update: vi.fn<(...args: unknown[]) => Promise<void>>(),
  discover: vi.fn<(...args: unknown[]) => Promise<string[]>>(),
  warning: vi.fn<(...args: unknown[]) => Promise<void>>(),
  cancelled: false,
}));
vi.mock("vscode", () => ({
  ConfigurationTarget: { Global: "global" }, ProgressLocation: { Notification: "notification" },
  workspace: { getConfiguration: () => ({ update: native.update }) },
  window: {
    showQuickPick: native.pick, showInputBox: native.input, showWarningMessage: native.warning,
    showInformationMessage: () => Promise.resolve(),
    withProgress: (_options: unknown, callback: (_progress: unknown, token: unknown) => Promise<unknown>) => callback({}, { isCancellationRequested: native.cancelled, onCancellationRequested: () => ({ dispose() {} }) }),
  },
}));
vi.mock("@frostime/pi-client/host/voice/speechCatalogue", () => ({ discoverSpeechModels: native.discover }));
import { configureVoiceInput } from "../../src/extension/voice/configureVoiceInput.js";
beforeEach(() => { vi.resetAllMocks(); native.cancelled = false; native.update.mockResolvedValue(); });
afterEach(() => { vi.unstubAllGlobals(); });
it("discovers a local port and saves one selected speech model in machine settings", async () => {
  native.pick.mockResolvedValueOnce({ source: "local" }).mockResolvedValueOnce("speech-two");
  native.input.mockResolvedValueOnce("8081"); native.discover.mockResolvedValueOnce(["speech-one", "speech-two"]);
  await configureVoiceInput();
  expect(native.discover).toHaveBeenCalledWith("local", "http://127.0.0.1:8081/v1", expect.any(AbortSignal));
  expect(native.update.mock.calls).toEqual([["endpoint", "http://127.0.0.1:8081/v1", "global"], ["model", "speech-two", "global"], ["provider", "custom", "global"]]);
});
it("offers a manual model after a catalogue error and never writes settings on cancellation", async () => {
  native.pick.mockResolvedValueOnce({ source: "huggingface" });
  native.discover.mockRejectedValueOnce(new Error("HTTP 503: catalogue restarting"));
  native.input.mockResolvedValueOnce(undefined);
  await configureVoiceInput();
  expect(native.warning).toHaveBeenCalledWith(expect.stringContaining("HTTP 503"));
  expect(native.update).not.toHaveBeenCalled();
});
it("cancelling discovery ends setup rather than opening another model prompt", async () => {
  native.pick.mockResolvedValueOnce({ source: "openrouter" }); native.cancelled = true;
  native.discover.mockImplementation((_source, _endpoint, value) => { const signal = value as AbortSignal; signal.throwIfAborted(); return Promise.resolve([]); });
  await configureVoiceInput();
  expect(native.input).not.toHaveBeenCalled(); expect(native.warning).not.toHaveBeenCalled(); expect(native.update).not.toHaveBeenCalled();
});
it("manual endpoints skip discovery and remain credential-free", async () => {
  native.pick.mockResolvedValueOnce({ source: "custom" });
  native.input.mockResolvedValueOnce("https://speech.example/api/v1").mockResolvedValueOnce("manual-asr");
  await configureVoiceInput();
  expect(native.discover).not.toHaveBeenCalled();
  expect(native.update.mock.calls).toEqual([["endpoint", "https://speech.example/api/v1", "global"], ["model", "manual-asr", "global"], ["provider", "custom", "global"]]);
});

it("selecting a hosted model writes its service rather than changing chat configuration", async () => {
  native.pick.mockResolvedValueOnce({ source: "openrouter" }).mockResolvedValueOnce("fixture-asr");
  native.discover.mockResolvedValueOnce(["fixture-asr"]);
  await configureVoiceInput();
  expect(native.update.mock.calls).toEqual([["endpoint", "https://openrouter.ai/api/v1", "global"], ["model", "fixture-asr", "global"], ["provider", "openrouter", "global"]]);
});
