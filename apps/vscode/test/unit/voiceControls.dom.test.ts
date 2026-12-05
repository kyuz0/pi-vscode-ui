import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import VoiceInputButton from "$ui/features/voice/VoiceInputButton.svelte";
import VoiceWaveform from "$ui/features/voice/VoiceWaveform.svelte";
import { voiceDrafts, cancelVoiceInput } from "$ui/features/voice/voiceInputClient";
import { presentationStore, EMPTY_PRESENTATION } from "$ui/state/sessionViewStore.svelte";
import type { SessionViewModel } from "$shared/model/sessionViewModel";

vi.mock("$ui/features/voice/AudioCapture", () => ({ AudioCapture: class {
  start(): Promise<void> { return new Promise(() => undefined); }
  cancel(): void {}
} }));

beforeEach(() => {
  voiceDrafts.set({});
  presentationStore.set({ ...EMPTY_PRESENTATION, displayedSession: { id: "one" } as SessionViewModel, voiceInput: { maxRecordingSeconds: 30 } });
});
afterEach(() => { cancelVoiceInput("one"); cleanup(); vi.useRealTimers(); });

it("keeps keyboard focus in dictation controls and returns it to the mic after Cancel", async () => {
  const view = render(VoiceInputButton, { sessionId: "one", authority: "webview", disabled: false });
  const mic = view.getByRole("button", { name: "Voice input" }); mic.focus();
  await fireEvent.click(mic); await tick();
  expect(document.activeElement).toBe(view.getByRole("button", { name: "Cancel voice input" }));
  await fireEvent.click(view.getByRole("button", { name: "Cancel voice input" })); await tick();
  expect(document.activeElement).toBe(view.getByRole("button", { name: "Voice input" }));
});

it("does not steal focus from text entry when dictation finishes", async () => {
  const view = render(VoiceInputButton, { sessionId: "one", authority: "webview", disabled: false });
  await fireEvent.click(view.getByRole("button", { name: "Voice input" }));
  const input = document.createElement("input"); view.container.append(input); input.focus();
  cancelVoiceInput("one"); await tick();
  expect(document.activeElement).toBe(input);
});

it("shows actual microphone history, elapsed time and unavailability, then stops its timer", async () => {
  vi.useFakeTimers();
  const view = render(VoiceWaveform, { level: 0.5, limitSeconds: 600 });
  await vi.advanceTimersByTimeAsync(1100); await tick();
  expect(view.getByRole("timer").textContent).toBe("0:01 / 10:00");
  expect(view.getByRole("meter").getAttribute("aria-valuenow")).toBe("50");
  expect([...view.container.querySelectorAll("rect")].some(bar => Number(bar.getAttribute("height")) > 2)).toBe(true);
  await view.rerender({ level: 0 }); await vi.advanceTimersByTimeAsync(3200); await tick();
  expect([...view.container.querySelectorAll("rect")].every(bar => bar.getAttribute("height") === "2")).toBe(true);
  await view.rerender({ level: undefined });
  expect(view.getByRole("meter").getAttribute("aria-valuetext")).toBe("Audio level unavailable");
  cleanup(); expect(vi.getTimerCount()).toBe(0);
});
