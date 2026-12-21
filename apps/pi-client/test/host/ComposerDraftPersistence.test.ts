import { describe, expect, it, vi } from "vitest";
import { PiRpcApi, PiRpcCommandError } from "@frostime/pi-rpc";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ComposerTextDrafts } from "../../src/host/bridge/ComposerTextDrafts.js";
import { queuedRecoveryHost } from "../fixtures/queuedRecoveryHost.js";
import { SessionRegistry } from "../../src/host/SessionRegistry.js";
import { createComposerDraftCache } from "../../src/host/bridge/ComposerDraftCache.js";

function restored(host: Awaited<ReturnType<typeof queuedRecoveryHost>>["host"]) {
  return new ComposerTextDrafts(host.storage, {
    canPersist: () => true,
    retainSession: () => Promise.resolve(),
    reportError: error => { throw error; },
  });
}

describe("production draft persistence ownership", () => {
  const image = { id: "image", name: "pixel.png", mimeType: "image/png" as const, size: 68,
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7nkAAAAASUVORK5CYII=" };

  it("edits, moves and steers one local follow-up with its image, then drains the others in order", async () => {
    const fixture = await queuedRecoveryHost("pi", dir => ["--recovery-release", join(dir, "release")], true);
    const { registry, sessionId } = fixture;
    const sent = vi.spyOn(PiRpcApi.prototype, "prompt");
    const view = () => registry.sessionView(sessionId)!;
    try {
      await registry.sendPrompt(sessionId, "active", []);
      await registry.sendPrompt(sessionId, "last", [], "followUp");
      await registry.sendPrompt(sessionId, "draft", [image], "followUp");
      await registry.sendPrompt(sessionId, "next", [], "followUp");
      const [, draft, next] = view().queuedFollowUps;
      if (!draft || !next) throw new Error("Expected three queued messages");
      expect(sent).toHaveBeenCalledTimes(1);
      await registry.updateQueuedPrompt(sessionId, draft.id, { kind: "edit", text: "urgent" });
      await registry.updateQueuedPrompt(sessionId, draft.id, { kind: "steer" });
      await expect(registry.updateQueuedPrompt(sessionId, draft.id, { kind: "steer" })).rejects.toThrow(/left the queue/);
      expect(sent).toHaveBeenLastCalledWith("urgent", expect.objectContaining({
        streamingBehavior: "steer", images: [expect.objectContaining({ data: image.data })],
      }));
      await registry.updateQueuedPrompt(sessionId, next.id, { kind: "move", direction: "up" });
      await writeFile(join(fixture.directory, "release"), "1");
      await vi.waitFor(() => {
        expect(sent.mock.calls.map(([text]) => text)).toEqual(["active", "urgent", "next", "last"]);
        expect(view().isStreaming).toBe(false);
        expect(view().queuedFollowUps).toEqual([]);
        expect(view().queuedSteers).toEqual([]);
      }, { timeout: 5000 });
    } finally {
      sent.mockRestore();
      await fixture.dispose();
    }
  });

  it("keeps unsaved edits and images through Stop until an explicit send", async () => {
    const fixture = await queuedRecoveryHost("pi", () => [], true);
    const { registry, sessionId } = fixture;
    const sent = vi.spyOn(PiRpcApi.prototype, "prompt");
    try {
      await registry.sendPrompt(sessionId, "active", []);
      await registry.sendPrompt(sessionId, "original", [image], "followUp");
      const [pending] = registry.sessionView(sessionId)!.queuedFollowUps;
      if (!pending) throw new Error("Expected the queued image");
      await registry.updateQueuedPrompt(sessionId, pending.id, { kind: "editDraft", text: "revised" });
      await registry.abort(sessionId);
      expect(registry.sessionView(sessionId)?.queuedFollowUps).toMatchObject([{
        id: pending.id, paused: true, editText: "revised", images: pending.images,
      }]);
      await registry.updateQueuedPrompt(sessionId, pending.id, { kind: "edit", text: "revised" });
      expect(sent).toHaveBeenCalledTimes(1);
      await registry.updateQueuedPrompt(sessionId, pending.id, { kind: "steer" });
      expect(sent.mock.calls.map(([text]) => text)).toEqual(["active", "revised"]);
      expect(sent.mock.calls[1]?.[1]?.streamingBehavior).toBeUndefined();
    } finally {
      sent.mockRestore();
      await fixture.dispose();
    }
  });

  it("pauses the queue on delivery failure without retrying or losing attachments", async () => {
    const fixture = await queuedRecoveryHost("pi", dir => ["--recovery-release", join(dir, "release")], true);
    const { registry, sessionId } = fixture;
    const sent = vi.spyOn(PiRpcApi.prototype, "prompt");
    try {
      await registry.sendPrompt(sessionId, "active", []);
      await registry.sendPrompt(sessionId, "reject-manual", [image], "followUp");
      await registry.sendPrompt(sessionId, "later", [], "followUp");
      await writeFile(join(fixture.directory, "release"), "1");
      await vi.waitFor(() => expect(registry.sessionView(sessionId)?.queuedFollowUps).toMatchObject([
        { text: "reject-manual", images: [{ dataUrl: "data:image/png;base64," + image.data }], paused: true },
        { text: "later", paused: true },
      ]));
      expect(sent.mock.calls.map(([text]) => text)).toEqual(["active", "reject-manual"]);
    } finally {
      sent.mockRestore();
      await fixture.dispose();
    }
  });

  it("restores every original pending message in order when the receiving draft rejects recovery", async () => {
    const fixture = await queuedRecoveryHost();
    try {
      const surface = fixture.presentation();
      surface.send({ type: "ready" });
      await fixture.registry.sendPrompt(fixture.sessionId, "active", []);
      await fixture.registry.sendPrompt(fixture.sessionId, "first", [image], "followUp");
      await fixture.registry.sendPrompt(fixture.sessionId, "second", [{ ...image, id: "second-image" }], "followUp");
      await fixture.registry.abort(fixture.sessionId);
      const originals = structuredClone(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps ?? []);
      surface.send({ type: "restoreQueuedPrompts", sessionId: fixture.sessionId, requestId: "rejected-transfer", draftImageCount: 0 });
      await vi.waitFor(() => expect(surface.messages.some((message) => message.type === "restoreQueuedPromptsResult"
        && message.requestId === "rejected-transfer" && message.ok)).toBe(true));
      surface.send({ type: "acknowledgeQueuedPromptRecovery", sessionId: fixture.sessionId, requestId: "rejected-transfer", applied: false });
      await vi.waitFor(() => expect(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps).toHaveLength(2));
      const restored = fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps;
      expect(restored?.map((prompt) => ({ id: prompt.id, text: prompt.text, images: prompt.images })))
        .toEqual(originals.map((prompt) => ({ id: prompt.id, text: prompt.text, images: prompt.images })));
      expect(restored?.every((prompt) => prompt.paused)).toBe(true);
    } finally { await fixture.dispose(); }
  });

  it("keeps original pending input recoverable when saving the receiving draft fails", async () => {
    const fixture = await queuedRecoveryHost();
    const update = fixture.host.storage.update.bind(fixture.host.storage);
    try {
      const surface = fixture.presentation();
      surface.send({ type: "ready" });
      await fixture.registry.sendPrompt(fixture.sessionId, "active", []);
      await fixture.registry.sendPrompt(fixture.sessionId, "preserve original", [image], "followUp");
      await fixture.registry.abort(fixture.sessionId);
      const original = structuredClone(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps[0]);
      surface.send({ type: "restoreQueuedPrompts", sessionId: fixture.sessionId, requestId: "failed-save", draftImageCount: 0 });
      await vi.waitFor(() => expect(surface.messages.some((message) => message.type === "restoreQueuedPromptsResult"
        && message.requestId === "failed-save" && message.ok)).toBe(true));
      fixture.host.storage.update = (key, value) => key === "frostpi.composerText.v1"
        ? Promise.reject(new Error("Synthetic disk write failure")) : update(key, value);
      fixture.drafts.textDrafts!.checkpoint(fixture.sessionId, { revision: 1, text: "preserve original", images: [image] });
      surface.send({ type: "acknowledgeQueuedPromptRecovery", sessionId: fixture.sessionId, requestId: "failed-save", applied: true });
      await vi.waitFor(() => expect(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps).toEqual([
        expect.objectContaining({ id: original?.id, text: original?.text, images: original?.images, paused: true }),
      ]));
      expect(fixture.drafts.textDrafts!.get(fixture.sessionId)).toMatchObject({ text: "preserve original", images: [image] });
    } finally {
      fixture.host.storage.update = update;
      await fixture.dispose();
    }
  });

  it("does not resurrect an explicitly rejected prompt after its restored draft is removed", async () => {
    const fixture = await queuedRecoveryHost();
    try {
      const surface = fixture.presentation();
      surface.send({ type: "ready" });
      surface.send({ type: "sendPrompt", sessionId: fixture.sessionId, requestId: "rejected-main",
        text: "reject-manual", images: [image], draftRevision: 1, streamingBehavior: "followUp" });
      await vi.waitFor(() => expect(surface.messages.some((message) => message.type === "promptResult" && message.requestId === "rejected-main" && !message.ok)).toBe(true));
      const restored = fixture.drafts.textDrafts!.get(fixture.sessionId);
      expect(restored).toMatchObject({ text: "reject-manual", images: [image] });
      fixture.drafts.textDrafts!.checkpoint(fixture.sessionId, { revision: restored!.revision + 1, text: "", images: [] });
      await fixture.registry.stopSession(fixture.sessionId);
      expect(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps).toEqual([]);
    } finally { await fixture.dispose(); }
  });

  it.each(["rejected", "timeout"] as const)("distinguishes a %s manual-steering response before allowing another send", async (reason) => {
    const fixture = await queuedRecoveryHost();
    try {
      await fixture.registry.sendPrompt(fixture.sessionId, "active", []);
      vi.spyOn(PiRpcApi.prototype, "prompt").mockRejectedValueOnce(new PiRpcCommandError("Synthetic steering response", "prompt", reason));
      await fixture.registry.sendPrompt(fixture.sessionId, "manual input", [image], "steer");
      const next = fixture.registry.sendPrompt(fixture.sessionId, "new input", []);
      if (reason === "timeout") await expect(next).rejects.toThrow(/Restart|restart/);
      else await expect(next).resolves.toBeUndefined();
      expect(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps).toContainEqual(expect.objectContaining({ text: "manual input", images: [expect.objectContaining({ id: image.id, dataUrl: `data:image/png;base64,${image.data}` })], paused: true }));
    } finally {
      vi.restoreAllMocks();
      await fixture.dispose();
    }
  });

  it("reconciles a provisionally promoted native steer before allowing another send", async () => {
    const fixture = await queuedRecoveryHost("pi", (directory) => ["--recovery-promote-release", join(directory, "promote")]);
    try {
      await fixture.registry.sendPrompt(fixture.sessionId, "active", []);
      await fixture.registry.sendPrompt(fixture.sessionId, "not yet confirmed", [image], "steer");
      const original = fixture.registry.sessionView(fixture.sessionId)?.queuedSteers[0];
      const clear = vi.spyOn(PiRpcApi.prototype, "clearQueue");
      await writeFile(join(fixture.directory, "promote"), "1");
      await vi.waitFor(() => expect(fixture.registry.sessionView(fixture.sessionId)?.queuedSteers).toEqual([]));
      await fixture.registry.abort(fixture.sessionId);
      expect(clear).toHaveBeenCalledOnce();
      expect(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps).toEqual([expect.objectContaining({
        id: original?.id, text: "not yet confirmed", images: original?.images, paused: true,
      })]);
    } finally {
      vi.restoreAllMocks();
      await fixture.dispose();
    }
  });

  it("keeps native delivery blocked when a manual steer is rejected but another steer was accepted", async () => {
    const fixture = await queuedRecoveryHost();
    try {
      await fixture.registry.sendPrompt(fixture.sessionId, "active", []);
      await fixture.registry.sendPrompt(fixture.sessionId, "accepted native input", [image], "steer");
      await fixture.registry.sendPrompt(fixture.sessionId, "reject-manual", [], "steer");
      await expect(fixture.registry.sendPrompt(fixture.sessionId, "another request", [])).rejects.toThrow(/Restart|restart/);
      expect(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps.map((prompt) => prompt.text)).toEqual(["accepted native input", "reject-manual"]);
      await fixture.registry.abort(fixture.sessionId);
      expect(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps.map((prompt) => prompt.text)).toEqual(["accepted native input", "reject-manual"]);
    } finally { await fixture.dispose(); }
  });

  it("parks a submission interrupted during command lookup and preserves a concurrently typed draft", async () => {
    const fixture = await queuedRecoveryHost();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    try {
      await fixture.registry.sendPrompt(fixture.sessionId, "active", []);
      vi.spyOn(PiRpcApi.prototype, "getCommands").mockImplementation(async () => { entered(); await gate; return []; });
      const prompt = vi.spyOn(PiRpcApi.prototype, "prompt");
      const submission = fixture.registry.sendPrompt(fixture.sessionId, "/uncached-command preserve this", [image], undefined, "interrupted-lookup");
      await started;
      fixture.drafts.textDrafts!.checkpoint(fixture.sessionId, { revision: 1, text: "independent new typing" });
      await fixture.registry.abort(fixture.sessionId);
      release();
      await submission;
      expect(prompt).not.toHaveBeenCalled();
      expect(fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps).toEqual([expect.objectContaining({
        text: "/uncached-command preserve this", paused: true, sourceRequestId: "interrupted-lookup",
        images: [expect.objectContaining({ id: image.id, dataUrl: `data:image/png;base64,${image.data}` })],
      })]);
      expect(fixture.drafts.textDrafts!.get(fixture.sessionId)?.text).toBe("independent new typing");
    } finally {
      release();
      vi.restoreAllMocks();
      await fixture.dispose();
    }
  });

  it("restores an unadmitted submitted image as paused input without replacing newer typing or starting Pi", async () => {
    const fixture = await queuedRecoveryHost();
    let restored: SessionRegistry | undefined;
    let restoredDrafts: ReturnType<typeof createComposerDraftCache> | undefined;
    try {
      fixture.drafts.textDrafts!.beginSubmission(fixture.sessionId, "unadmitted", { revision: 1, text: "preserve this submission", images: [image] });
      fixture.drafts.textDrafts!.checkpoint(fixture.sessionId, { revision: 3, text: "new typing" });
      await fixture.drafts.textDrafts!.flushConfirmed();
      await fixture.registry.dispose();
      await fixture.drafts.dispose();
      const logger = { info() {}, error() {} };
      restored = new SessionRegistry(fixture.host, { logger });
      restoredDrafts = createComposerDraftCache(fixture.host, restored, logger);
      await restoredDrafts.textDrafts!.flushConfirmed();
      const session = restored.sessionView(fixture.sessionId);
      expect(session?.status).toBe("stopped");
      expect(session?.queuedFollowUps).toEqual([expect.objectContaining({
        text: "preserve this submission", sourceRequestId: "unadmitted", paused: true,
        images: [expect.objectContaining({ id: image.id, dataUrl: `data:image/png;base64,${image.data}` })],
      })]);
      expect(restoredDrafts.textDrafts!.get(fixture.sessionId)?.text).toBe("new typing");
      const checkpoint = fixture.host.storage.get<{ submissions: unknown[] }>("frostpi.composerText.v1");
      expect(checkpoint?.submissions).toEqual([]);
      const saved = fixture.host.storage.get<{ sessions: { id: string; pendingPrompts?: unknown[] }[] }>("frostpi.sessions.v1");
      expect(saved?.sessions.find((row) => row.id === fixture.sessionId)?.pendingPrompts).toHaveLength(1);
    } finally {
      await restored?.dispose();
      await restoredDrafts?.dispose();
      await fixture.dispose();
    }
  });

  it("reconciles a submitted receipt with its existing queued owner by request identity", async () => {
    const fixture = await queuedRecoveryHost();
    let restored: SessionRegistry | undefined;
    let restoredDrafts: ReturnType<typeof createComposerDraftCache> | undefined;
    try {
      await fixture.registry.sendPrompt(fixture.sessionId, "active", []);
      await fixture.registry.sendPrompt(fixture.sessionId, "already admitted", [image], "followUp", "same-request");
      const queuedId = fixture.registry.sessionView(fixture.sessionId)?.queuedFollowUps[0]?.id;
      fixture.drafts.textDrafts!.beginSubmission(fixture.sessionId, "same-request", { revision: 1, text: "already admitted", images: [image] });
      await fixture.drafts.textDrafts!.flushConfirmed();
      await fixture.registry.dispose();
      await fixture.drafts.dispose();
      const logger = { info() {}, error() {} };
      restored = new SessionRegistry(fixture.host, { logger });
      restoredDrafts = createComposerDraftCache(fixture.host, restored, logger);
      await restoredDrafts.textDrafts!.flushConfirmed();
      expect(restored.sessionView(fixture.sessionId)?.queuedFollowUps).toEqual([expect.objectContaining({ id: queuedId, sourceRequestId: "same-request", paused: true })]);
    } finally {
      await restored?.dispose();
      await restoredDrafts?.dispose();
      await fixture.dispose();
    }
  });
  it("keeps shutdown pending until the current and coalesced text writes finish", async () => {
    const fixture = await queuedRecoveryHost();
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    const update = fixture.host.storage.update.bind(fixture.host.storage);
    fixture.host.storage.update = (key, value) => {
      if (key !== "frostpi.composerText.v1") return update(key, value);
      started();
      return pending.then(() => update(key, value));
    };
    try {
      const drafts = fixture.drafts.textDrafts!;
      drafts.checkpoint(fixture.sessionId, { revision: 1, text: "first" });
      await entered;
      drafts.checkpoint(fixture.sessionId, { revision: 2, text: "last edit before closing" });
      let finished = false;
      const shutdown = fixture.drafts.dispose().then(() => { finished = true; });
      await Promise.resolve();
      expect(finished).toBe(false);
      release();
      await shutdown;
      expect(restored(fixture.host).get(fixture.sessionId)?.text).toBe("last edit before closing");
    } finally {
      release();
      await fixture.dispose();
    }
  });

  it("removes saved text when the owning Registry removes a chat", async () => {
    const fixture = await queuedRecoveryHost();
    try {
      fixture.drafts.textDrafts!.checkpoint(fixture.sessionId, { revision: 1, text: "remove with this chat" });
      await fixture.drafts.textDrafts!.flush();
      expect(restored(fixture.host).get(fixture.sessionId)?.text).toBe("remove with this chat");
      await fixture.registry.closeSession(fixture.sessionId);
      await fixture.drafts.textDrafts!.flush();
      expect(restored(fixture.host).get(fixture.sessionId)).toBeNull();
    } finally { await fixture.dispose(); }
  });
});
