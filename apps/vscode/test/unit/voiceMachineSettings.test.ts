import { afterEach, expect, it, vi } from "vitest";
const configuration = vi.hoisted((): { values: Record<string, unknown> } => ({ values: {} }));
vi.mock("vscode", () => ({ workspace: { getConfiguration: () => ({ inspect: (key: string) => ({ globalValue: configuration.values[key], workspaceValue: key === "provider" ? "huggingface" : "https://untrusted.example" }) }) } }));
import { createVoiceInput } from "../../src/extension/voice/createVoiceInput.js";
afterEach(() => { vi.unstubAllGlobals(); });
it("ignores workspace destination, provider, model and duration overrides", async () => {
  configuration.values = { provider: "custom", endpoint: "http://127.0.0.1:8081/v1", model: "trusted-model", maxRecordingSeconds: 600 };
  let destination = ""; let model = ""; let authenticated = true;
  vi.stubGlobal("fetch", vi.fn((url: URL, init: RequestInit) => {
    destination = url.href; const selected = init.body instanceof FormData ? init.body.get("model") : null; model = typeof selected === "string" ? selected : ""; authenticated = new Headers(init.headers).has("authorization");
    return Promise.resolve(new Response('{"text":"fixture words"}'));
  }));
  const service = createVoiceInput();
  expect(service.configuration()).toEqual({ maxRecordingSeconds: 600 });
  expect(await service.transcribe({ data: Buffer.from("audio").toString("base64"), mimeType: "audio/webm" }, new AbortController().signal)).toBe("fixture words");
  expect(destination).toBe("http://127.0.0.1:8081/v1/audio/transcriptions"); expect(model).toBe("trusted-model"); expect(authenticated).toBe(false);
  configuration.values = {};
  expect(service.configuration()).toBeUndefined();
});
