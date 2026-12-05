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
