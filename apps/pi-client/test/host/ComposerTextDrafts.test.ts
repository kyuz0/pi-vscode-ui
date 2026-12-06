import { describe, expect, it, vi } from "vitest";
import { ComposerTextDrafts } from "../../src/host/bridge/ComposerTextDrafts.js";
import type { HostMemento } from "../../src/host/clientHost.js";

function fixture(initial?: unknown) {
  let saved: unknown = initial;
  const update = vi.fn((_key: string, value: unknown): Promise<void> => {
    saved = structuredClone(value);
    return Promise.resolve();
  });
  const storage: HostMemento = {
    get: <T>() => saved as T | undefined,
    update,
  };
  const options = {
    canPersist: vi.fn((id: string) => id !== "temporary"),
    retainSession: vi.fn((): Promise<void> => Promise.resolve()),
    reportError: vi.fn(),
  };
  return { storage, update, options, saved: () => saved, create: () => new ComposerTextDrafts(storage, options) };
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("per-chat text checkpoints", () => {
  const image = { id: "pixel", name: "pixel.png", mimeType: "image/png" as const, size: 68,
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7nkAAAAASUVORK5CYII=" };

  it("persists recovered images through text edits and respects explicit image removal after restart", async () => {
    const f = fixture();
    const drafts = f.create();
    drafts.checkpoint("one", { revision: 1, text: "recovered", images: [image] });
    drafts.checkpoint("one", { revision: 2, text: "new typing" });
    await drafts.flushConfirmed();
    const restored = f.create();
    expect(restored.get("one")).toMatchObject({ text: "new typing", images: [image] });
    restored.checkpoint("one", { revision: 3, text: "new typing", images: [] });
    restored.checkpoint("one", { revision: 4, text: "later typing" });
    await restored.flushConfirmed();
    expect(f.create().get("one")).toMatchObject({ text: "later typing", images: [] });
  });

  it("retains image-only drafts and restores all their bytes after a failed send", async () => {
    const f = fixture();
    const drafts = f.create();
    drafts.checkpoint("one", { revision: 1, text: "", images: [image] });
    await drafts.flushConfirmed();
    expect(f.options.retainSession).toHaveBeenCalledWith("one");
    expect(f.create().get("one")?.images).toEqual([image]);
    drafts.beginSubmission("one", "send", { revision: 1, text: "", images: [image] });
    drafts.resolveSubmission("one", "send", false);
    await drafts.flushConfirmed();
    expect(f.create().get("one")?.images).toEqual([image]);
  });

  it("does not confirm a durable handoff while storage is failing", async () => {
    const f = fixture();
    const write = f.update.getMockImplementation()!;
    f.update.mockRejectedValue(new Error("disk full"));
    const drafts = f.create();
    drafts.checkpoint("one", { revision: 1, text: "retain", images: [image] });
    await expect(drafts.flushConfirmed()).rejects.toThrow("Original messages remain recoverable in Pending");
    expect(drafts.get("one")?.images).toEqual([image]);
    expect(f.options.reportError).toHaveBeenCalled();
    f.update.mockImplementation(write);
    await expect(drafts.flushConfirmed()).resolves.toBeUndefined();
    expect(f.create().get("one")?.images).toEqual([image]);
  });

  it("retries session retention before it can confirm saving a recovered draft", async () => {
    const f = fixture();
    f.options.retainSession.mockRejectedValue(new Error("session metadata write failed"));
    const drafts = f.create();
    drafts.checkpoint("one", { revision: 1, text: "retain", images: [image] });
    await expect(drafts.flushConfirmed()).rejects.toThrow("Original messages remain recoverable in Pending");
    expect(f.update).not.toHaveBeenCalled();
    f.options.retainSession.mockResolvedValue();
    await drafts.flushConfirmed();
    expect(f.options.retainSession.mock.calls.length).toBeGreaterThan(1);
    expect(f.create().get("one")?.images).toEqual([image]);
  });

  it("retains submitted text and images through a host restart before runtime admission", async () => {
    const f = fixture();
    const drafts = f.create();
    drafts.beginSubmission("one", "send-before-startup", { revision: 1, text: "original submission", images: [image] });
    drafts.checkpoint("one", { revision: 3, text: "new typing" });
    await drafts.flushConfirmed();
    const before = f.saved() as { submissions: unknown[] };
    expect(before.submissions).toHaveLength(1);
    const admitted = gate();
    const received: unknown[] = [];
    const restored = new ComposerTextDrafts(f.storage, { ...f.options,
      recoverSubmission: async (sessionId, requestId, text, images) => {
        received.push({ sessionId, requestId, text, images });
        await admitted.promise;
      },
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(restored.get("one")?.text).toBe("new typing");
    expect(received[0]).toEqual({ sessionId: "one", requestId: "send-before-startup", text: "original submission", images: [image] });
    expect((f.saved() as { submissions: unknown[] }).submissions).toHaveLength(1);
    admitted.release();
    await restored.flushConfirmed();
    expect((f.saved() as { submissions: unknown[] }).submissions).toEqual([]);
  });

  it("preserves unreadable attachment storage while healthy draft updates still save", async () => {
    const broken = { sessionId: "broken", revision: 1, text: "retain", images: "unreadable" };
    const f = fixture({ version: 1, drafts: [broken] });
    const drafts = f.create();
    expect(f.options.reportError).toHaveBeenCalled();
    drafts.checkpoint("healthy", { revision: 1, text: "usable" });
    await drafts.flushConfirmed();
    const saved = f.saved() as { drafts: unknown[] };
    expect(saved.drafts).toContainEqual(broken);
    expect(saved.drafts).toContainEqual({ sessionId: "healthy", revision: 1, text: "usable" });
  });
  it("restores exact independent text in a fresh host, without saving attachment data", async () => {
    const f = fixture(); const drafts = f.create();
    drafts.checkpoint("one", { revision: 1, text: "  first\nUnicode: α 🦉\n", seedId: "seed" });
    drafts.checkpoint("two", { revision: 1, text: "second" });
    await drafts.flush();
    const restored = f.create();
    expect(restored.get("one")).toEqual({ revision: 1, text: "  first\nUnicode: α 🦉\n", seedId: "seed" });
    expect(restored.get("two")?.text).toBe("second");
    expect(JSON.stringify(f.saved())).not.toContain('"images"');
  });

  it("keeps Temporary text in memory without persisting its identity or text", async () => {
    const f = fixture(); const drafts = f.create();
    drafts.checkpoint("temporary", { revision: 1, text: "private temporary text" });
    await drafts.flush();
    expect(drafts.get("temporary")?.text).toBe("private temporary text");
    expect(f.create().get("temporary")).toBeNull();
    expect(f.options.retainSession).not.toHaveBeenCalled();
    expect(JSON.stringify(f.saved())).not.toContain("temporary");
  });

  it("waits for the first chat identity before writing text and coalesces in-flight edits", async () => {
    const f = fixture(); const retained = gate(); const write = gate();
    f.options.retainSession.mockReturnValue(retained.promise);
    const update = f.update;
    update.mockImplementationOnce(async () => { await write.promise; });
    const drafts = f.create();
    drafts.checkpoint("one", { revision: 1, text: "a" });
    expect(update).not.toHaveBeenCalled();
    retained.release();
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    drafts.checkpoint("one", { revision: 2, text: "ab" });
    drafts.checkpoint("one", { revision: 3, text: "abc" });
    write.release();
    await drafts.flush();
    expect(f.create().get("one")?.text).toBe("abc");
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("ignores stale checkpoints and preserves saved drafts while the host shuts down", async () => {
    const f = fixture(); const drafts = f.create();
    drafts.checkpoint("one", { revision: 3, text: "new" });
    drafts.checkpoint("one", { revision: 2, text: "old" });
    f.options.canPersist.mockReturnValue(false);
    await drafts.flush();
    expect(f.create().get("one")?.text).toBe("new");
  });

  it("retains one cleared draft for deliberate recovery and never restores a successful send automatically", async () => {
    const f = fixture(); const drafts = f.create();
    drafts.checkpoint("one", { revision: 1, text: "long prompt" });
    drafts.beginSubmission("one", "send", { revision: 1, text: "long prompt" });
    drafts.resolveSubmission("one", "send", true);
    await drafts.flush();
    expect(f.create().get("one")).toMatchObject({ text: "", lastText: "long prompt" });
  });

  it("recovers a failed send after view loss but preserves newer typing and rejects stale completion", async () => {
    const f = fixture(); const drafts = f.create();
    drafts.beginSubmission("one", "first", { revision: 1, text: "first prompt" });
    drafts.resolveSubmission("one", "unrelated", false);
    expect(drafts.get("one")?.text).toBe("");
    drafts.resolveSubmission("one", "first", false);
    expect(drafts.get("one")?.text).toBe("first prompt");
    drafts.beginSubmission("one", "second", { revision: 3, text: "second prompt" });
    drafts.checkpoint("one", { revision: 5, text: "new typing" });
    drafts.resolveSubmission("one", "second", false);
    await drafts.flush();
    expect(f.create().get("one")?.text).toBe("new typing");
  });

  it("removes a closed chat durably even while an older write is in flight", async () => {
    const f = fixture(); const pending = gate();
    f.update.mockImplementationOnce(async () => { await pending.promise; });
    const drafts = f.create();
    drafts.checkpoint("one", { revision: 1, text: "remove me" });
    await vi.waitFor(() => expect(f.update).toHaveBeenCalledTimes(1));
    drafts.release("one");
    pending.release();
    await drafts.flush();
    expect(f.create().get("one")).toBeNull();
  });

  it("reports storage failure once, keeps current text, and retries on the next edit", async () => {
    const f = fixture(); const drafts = f.create();
    const update = f.update;
    update.mockRejectedValueOnce(new Error("disk full"));
    drafts.checkpoint("one", { revision: 1, text: "keep this" });
    await drafts.flush();
    expect(f.options.reportError).toHaveBeenCalledTimes(1);
    expect(drafts.get("one")?.text).toBe("keep this");
    drafts.checkpoint("one", { revision: 2, text: "keep this too" });
    await drafts.flush();
    expect(f.create().get("one")?.text).toBe("keep this too");
  });
});
