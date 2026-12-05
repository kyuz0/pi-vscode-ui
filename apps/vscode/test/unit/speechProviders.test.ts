import { afterEach, expect, it, vi } from "vitest";
import { TranscriptionClient } from "@frostime/pi-client/host/voice/TranscriptionClient";
import { discoverSpeechModels, speechModels } from "@frostime/pi-client/host/voice/speechCatalogue";
const audio = { data: Buffer.from("synthetic-audio").toString("base64"), mimeType: "audio/webm" as const };
afterEach(() => { vi.unstubAllGlobals(); });
it.each(["openrouter", "huggingface"] as const)("pins %s audio authentication to its official endpoint and redacts echoed keys", async provider => {
  const secret = "synthetic-secret-no-browser-access";
  let url = ""; let authenticated = false;
  vi.stubGlobal("fetch", vi.fn((value: URL, init: RequestInit) => {
    url = value.href; authenticated = new Headers(init.headers).get("authorization") === `Bearer ${secret}`;
    expect(init.redirect).toBe("error");
    return Promise.resolve(new Response(`upstream diagnostic ${secret}`, { status: 403 }));
  }));
  const client = new TranscriptionClient(() => ({ provider, endpoint: "https://untrusted.example", model: "fixture-asr", language: "", maxRecordingSeconds: 30 }), () => ({ environment: { HF_TOKEN: secret, OPENROUTER_API_KEY: secret } }));
  const error = await client.transcribe(audio, new AbortController().signal).catch((failure: unknown) => failure as Error);
  expect(authenticated).toBe(true);
  expect(url).toBe(provider === "openrouter" ? "https://openrouter.ai/api/v1/audio/transcriptions" : "https://router.huggingface.co/v1/audio/transcriptions");
  expect(error instanceof Error && error.message.includes(secret)).toBe(false);
  expect(error instanceof Error && error.message.includes("HTTP 403: upstream diagnostic <redacted>")).toBe(true);
});
it("never resolves or forwards Pi credentials to a custom or managed gateway", async () => {
  const credentials = vi.fn(() => { throw new Error("Custom must not read credentials"); });
  let authenticated = true;
  vi.stubGlobal("fetch", vi.fn((_url: URL, init: RequestInit) => { authenticated = new Headers(init.headers).has("authorization"); return Promise.resolve(new Response('{"text":"fixture words"}')); }));
  const client = new TranscriptionClient(() => ({ provider: "custom", endpoint: "http://127.0.0.1:19431/r/huggingface/v1", model: "fixture", language: "", maxRecordingSeconds: 30 }), credentials);
  expect(await client.transcribe(audio, new AbortController().signal)).toBe("fixture words");
  expect(authenticated).toBe(false); expect(credentials).not.toHaveBeenCalled();
});
it("keeps explicit speech models out of the chat catalogue and offers no guesses for unknown capability", () => {
  expect(speechModels({ data: [{ id: "bad-shape", architecture: { output_modalities: true } }, { id: "speech", capability: "audio_asr" }, { id: "chat", capabilities: { chat: true } }, { id: "unknown" }] }, "local")).toEqual(["speech"]);
  expect(speechModels({ data: [{ id: "chat", architecture: { output_modalities: ["text"] } }, { id: "asr", architecture: { output_modalities: ["transcription"] } }] }, "openrouter")).toEqual(["asr"]);
});
it("paginates public Hugging Face models without credentials and refuses a different pagination origin", async () => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn((url: URL, init: RequestInit) => {
    requests.push(url.href); expect(init.headers).toBeUndefined(); expect(init.redirect).toBe("error");
    return Promise.resolve(new Response(JSON.stringify([{ id: requests.length === 1 ? "one" : "two", inferenceProviderMapping: [{ task: "automatic-speech-recognition", status: "live" }] }]), { headers: requests.length === 1 ? { link: '<https://huggingface.co/api/models?cursor=next>; rel="next"' } : {} }));
  }));
  expect(await discoverSpeechModels("huggingface", "")).toEqual(["one", "two"]);
  expect(requests).toHaveLength(2);
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]", { headers: { link: '<https://different.example/api/models>; rel="next"' } }))));
  await expect(discoverSpeechModels("huggingface", "")).rejects.toThrow("unexpected pagination destination");
});

it("reports an unavailable Pi credential before sending audio", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  const client = new TranscriptionClient(() => ({ provider: "huggingface", endpoint: "", model: "fixture", language: "", maxRecordingSeconds: 30 }), () => ({ environment: {} }));
  await expect(client.transcribe(audio, new AbortController().signal)).rejects.toThrow("Configure this provider in Pi");
  expect(fetch).not.toHaveBeenCalled();
});
it.each(["connection", "interrupted"])("redacts credential echoes in a %s failure", async stage => {
  const secret = "synthetic-private-transport-key";
  vi.stubGlobal("fetch", vi.fn(() => {
    const error = new Error(`upstream echoed ${secret}`, { cause: new Error(`cause ${secret}`) });
    if (stage === "connection") return Promise.reject(error);
    const response = new Response("unused"); response.text = () => Promise.reject(error);
    return Promise.resolve(response);
  }));
  const client = new TranscriptionClient(() => ({ provider: "openrouter", endpoint: "", model: "fixture", language: "", maxRecordingSeconds: 30 }), () => ({ environment: { OPENROUTER_API_KEY: secret } }));
  const error = await client.transcribe(audio, new AbortController().signal).catch((failure: unknown) => failure as Error);
  expect(error instanceof Error && error.message.includes(secret)).toBe(false);
  expect(error instanceof Error && error.message.includes("<redacted>")).toBe(true);
});
