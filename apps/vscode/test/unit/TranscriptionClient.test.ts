import { afterEach, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { TranscriptionClient } from "@frostime/pi-client/host/voice/TranscriptionClient";

const servers: Server[] = [];
async function service(handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>): Promise<string> {
  const server = createServer((request, response) => {
    void Promise.resolve().then(() => handler(request, response)).catch(error => response.destroy(error instanceof Error ? error : new Error(String(error))));
  }); servers.push(server);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); })));
});
function client(endpoint: string): TranscriptionClient { return new TranscriptionClient(() => ({ endpoint, model: "synthetic-asr", language: "en", maxRecordingSeconds: 30 })); }
const audio = { data: Buffer.from("synthetic-audio").toString("base64"), mimeType: "audio/webm;codecs=opus" as const };

describe("standard transcription client", () => {
  it("preserves the API prefix, model, language and audio in multipart, without exposing provider credentials", async () => {
    let path = ""; let authorization: string | undefined; let contentType = ""; let received = "";
    const endpoint = await service(async (request, response) => {
      path = request.url!; authorization = request.headers.authorization; contentType = request.headers["content-type"]!;
      for await (const chunk of request) received += Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk);
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ text: "Spoken fixture" }));
    });
    expect(await client(endpoint + "/r/sample/v1").transcribe(audio, new AbortController().signal)).toBe("Spoken fixture");
    expect(path).toBe("/r/sample/v1/audio/transcriptions"); expect(authorization).toBeUndefined();
    expect(contentType).toContain("multipart/form-data; boundary=");
    for (const part of ['name="model"', "synthetic-asr", 'name="language"', "en", 'name="file"', "synthetic-audio"]) expect(received).toContain(part);
  });

  it.each([401, 403, 408, 413, 415, 422, 429, 503, 504])("preserves the upstream HTTP %s diagnostic", async status => {
    const endpoint = await service((_request, response) => { response.writeHead(status); response.end("Synthetic upload constraint"); });
    await expect(client(endpoint).transcribe(audio, new AbortController().signal)).rejects.toThrow(`HTTP ${status}: Synthetic upload constraint`);
  });

  it("preserves a connection reset before response headers", async () => {
    const endpoint = await service(request => { request.socket.destroy(); });
    await expect(client(endpoint).transcribe(audio, new AbortController().signal)).rejects.toThrow(/connection failed:.*(closed|socket|reset)/i);
  });

  it("distinguishes an interrupted response from invalid JSON", async () => {
    const endpoint = await service((request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"text":"partial');
      setImmediate(() => request.socket.destroy());
    });
    await expect(client(endpoint).transcribe(audio, new AbortController().signal)).rejects.toThrow(/response was interrupted \(HTTP 200\).*closed/i);
  });

  it("cancels an in-flight request and never forwards audio across a redirect", async () => {
    let reached!: () => void;
    const admitted = new Promise<void>(resolve => { reached = resolve; });
    const endpoint = await service(request => { request.resume(); reached(); });
    const controller = new AbortController();
    const pending = client(endpoint).transcribe(audio, controller.signal);
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await admitted; controller.abort(); await cancelled;
    let leaked = false;
    const target = await service((_request, response) => { leaked = true; response.end("{}"); });
    const redirect = await service((_request, response) => { response.writeHead(307, { location: target }); response.end(); });
    await expect(client(redirect).transcribe(audio, new AbortController().signal)).rejects.toThrow("connection failed");
    expect(leaked).toBe(false);
  });

  it.each(["{}", "not JSON", '{"text":""}'])("explains an unusable transcription reply: %s", async body => {
    const endpoint = await service((_request, response) => { response.end(body); });
    await expect(client(endpoint).transcribe(audio, new AbortController().signal)).rejects.toThrow(/no JSON text|invalid JSON|No speech/);
  });
});
