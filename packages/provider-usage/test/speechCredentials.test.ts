import { afterEach, describe, expect, it } from "vitest";
import { resolveSpeechCredential } from "../src/configuration.js";
import { listProviders } from "../src/listProviders.js";
import { createTemporaryAgentDir, bearerEquals } from "./support.js";
const directories: ReturnType<typeof createTemporaryAgentDir>[] = [];
afterEach(() => { directories.splice(0).forEach(dir => dir.dispose()); });
function fixture() { const dir = createTemporaryAgentDir(); directories.push(dir); return dir; }
describe("selected speech credential", () => {
  it.each(["huggingface", "openrouter"] as const)("resolves %s from Pi-owned files without adding a quota provider", async provider => {
    const dir = fixture(); const secret = "synthetic-private-speech-key";
    dir.writeAuthJson(JSON.stringify({ [provider]: { type: "api_key", key: secret } }));
    const input = { agentDirectory: dir.root, environment: {} };
    const result = await resolveSpeechCredential(provider, input);
    expect(result.status).toBe("ready");
    expect(result.status === "ready" && bearerEquals(result.authorization, secret)).toBe(true);
    expect((await listProviders(input, { includeUnconfigured: true })).some(item => item.providerId === "huggingface")).toBe(false);
  });
  it.each(["huggingface", "openrouter"] as const)("never substitutes an ambient %s key for malformed, command or different-origin configuration", async provider => {
    const dir = fixture();
    const input = { agentDirectory: dir.root, environment: { HF_TOKEN: "synthetic-ambient", OPENROUTER_API_KEY: "synthetic-ambient" } };
    for (const auth of ["{bad", JSON.stringify({ [provider]: { type: "api_key", key: "!must-never-run" } })]) {
      dir.writeAuthJson(auth);
      expect((await resolveSpeechCredential(provider, input)).status).toBe("unavailable");
    }
    dir.writeAuthJson(JSON.stringify({ [provider]: { type: "api_key", key: "synthetic-explicit" } }));
    dir.writeModelsJson(JSON.stringify({ providers: { [provider]: { baseUrl: "https://different.example/v1" } } }));
    expect((await resolveSpeechCredential(provider, input)).status).toBe("unavailable");
  });
});
