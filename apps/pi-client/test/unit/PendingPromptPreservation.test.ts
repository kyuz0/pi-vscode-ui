import { describe, expect, it } from "vitest";

import { ConversationProjection } from "../../src/core/conversation/ConversationProjection.js";
import { QueuedPromptRecovery } from "../../src/core/sessions/QueuedPromptRecovery.js";
import { SessionPersistence } from "../../src/host/sessions/SessionPersistence.js";
import type { HostMemento } from "../../src/host/clientHost.js";
import type { WebviewImageInput } from "../../src/shared/bridge/webviewToHost.js";

// Retention is a product invariant. Weakening it requires explicit user approval.
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1kAAAAASUVORK5CYII=";
const image = (id: string): WebviewImageInput => {
  // A valid synthetic PNG; distinct trailing bytes keep attachment payloads distinguishable.
  const bytes = Buffer.concat([Buffer.from(pixel, "base64"), Buffer.from(id)]);
  return { id, name: `${id}.png`, mimeType: "image/png", size: bytes.length, data: bytes.toString("base64") };
};

function storage(): HostMemento {
  const saved = new Map<string, unknown>();
  return {
    get: <T>(key: string) => saved.get(key) as T | undefined,
    update: <T>(key: string, value: T) => {
      saved.set(key, JSON.parse(JSON.stringify(value)) as unknown);
      return Promise.resolve();
    },
  };
}

describe("user-authored pending input retention", () => {
  it("keeps equal-text prompts, distinct images, image-only input and open edits across a host restart", async () => {
    const before = new ConversationProjection();
    before.enqueueSteer("same text", [image("red")], 1);
    before.enqueueSteer("same text", [image("blue")], 2);
    before.enqueueFollowUp("", [image("green")], 3, true);
    const editable = before.read().queuedFollowUps.map((prompt) => ({
      ...prompt, editing: true, editText: "An unfinished queued edit",
    }));
    before.replaceEditableFollowUps(editable);
    const originals = [...before.read().queuedSteers, ...before.read().queuedFollowUps];
    before.pauseQueuedPrompts();
    const paused = [...before.read().queuedFollowUps];
    expect(paused.map((prompt) => prompt.id)).toEqual(originals.map((prompt) => prompt.id));
    expect(paused.map((prompt) => prompt.images)).toEqual(originals.map((prompt) => prompt.images));
    expect(paused.every((prompt) => prompt.paused && prompt.editable)).toBe(true);

    const persistence = new SessionPersistence(storage());
    await persistence.save("chat", [{ id: "chat", title: "Chat", cwd: "/workspace", updatedAt: 1, pendingPrompts: paused }]);
    const record = persistence.load().sessions[0];
    expect(record?.pendingPrompts).toEqual(paused);
    const restored = new ConversationProjection();
    restored.restorePendingPrompts(record?.pendingPrompts ?? []);
    expect(restored.read().queuedFollowUps).toEqual(paused);
    expect(restored.read().queuedFollowUps[2]?.editText).toBe("An unfinished queued edit");
  });

  it("does not consume paused input when late native events arrive", () => {
    const projection = new ConversationProjection();
    projection.appendUserPrompt("active", [], 1);
    projection.applyEvent({ type: "agent_start" });
    projection.enqueueSteer("preserve me", [image("red")], 2);
    projection.pauseQueuedPrompts();
    const pending = structuredClone(projection.read().queuedFollowUps);
    projection.applyEvent({ type: "agent_start" });
    projection.applyEvent({ type: "message_start", message: { role: "user", content: "late native input", timestamp: 3 } });
    projection.applyEvent({ type: "agent_settled", aborted: true });
    expect(projection.read().queuedFollowUps).toEqual(pending);
  });

  it("freezes an admission before its first RPC write and resumes only explicitly", async () => {
    const projection = new ConversationProjection();
    const recovery = new QueuedPromptRecovery({
      api: {
        clearQueue: () => Promise.resolve({ steering: [], followUp: [] }),
        removeOmpQueuedMessage: () => Promise.resolve({ removed: false }),
      },
      runtime: "pi", conversation: projection, readAvailability: () => "ready",
      getAttachmentLimits: () => ({ maxImageBytes: 1024, maxImages: 12 }), onChange() {},
    });
    let written = false;
    const admission = recovery.admitQueuedPrompt(() => { written = true; return Promise.resolve(); });
    recovery.pauseAdmissions();
    await expect(admission).rejects.toThrow("Submission paused by Stop");
    await recovery.drainAdmissions();
    expect(written).toBe(false);
    recovery.resumeAdmissions();
    await recovery.admitQueuedPrompt(() => { written = true; return Promise.resolve(); });
    expect(written).toBe(true);
  });

  it("preserves a selected native steer until its actual user message is confirmed", () => {
    const projection = new ConversationProjection();
    projection.appendUserPrompt("active", [], 1);
    projection.applyEvent({ type: "agent_start" });
    projection.applyEvent({ type: "message_start", message: { role: "user", content: "active", timestamp: 1 } });
    projection.enqueueSteer("pending native input", [image("native")], 2);
    const original = projection.read().queuedSteers[0]!;
    projection.applyEvent({ type: "agent_settled" });
    projection.applyEvent({ type: "agent_start" });
    expect(projection.unconfirmedNativePrompts).toEqual([original]);
    projection.pauseQueuedPrompts();
    expect(projection.read().queuedFollowUps).toEqual([expect.objectContaining({
      id: original.id, text: original.text, images: original.images, editable: true, paused: true,
    })]);
  });

  it("keeps parked originals when an older Restore all clear reply arrives after Stop", async () => {
    const projection = new ConversationProjection();
    projection.enqueueSteer("pending", [], 1);
    projection.enqueueFollowUp("editable", [image("held")], 2, true);
    let release!: (value: { steering: string[]; followUp: string[] }) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const cleared = new Promise<{ steering: string[]; followUp: string[] }>((resolve) => { release = resolve; });
    const recovery = new QueuedPromptRecovery({
      api: { clearQueue: () => { entered(); return cleared; }, removeOmpQueuedMessage: () => Promise.resolve({ removed: false }) },
      runtime: "pi", conversation: projection, readAvailability: () => "ready",
      getAttachmentLimits: () => ({ maxImageBytes: 1024, maxImages: 12 }), onChange() {},
    });
    const restoring = recovery.recoverAll();
    const rejected = expect(restoring).rejects.toThrow("interrupted by Stop");
    await started;
    recovery.pauseAdmissions();
    projection.pauseQueuedPrompts();
    const parked = structuredClone(projection.read().queuedFollowUps);
    release({ steering: ["pending"], followUp: [] });
    await rejected;
    expect(projection.read().queuedFollowUps).toEqual(parked);
  });

  it("keeps unreadable pending storage intact while healthy chats remain usable", async () => {
    const saved = storage();
    const broken = { id: "broken", title: "Broken", cwd: "/workspace", updatedAt: 1,
      pendingPrompts: [{ id: "input", text: "retain these bytes", timestamp: 1, images: [{ dataUrl: "unreadable" }] }] };
    await saved.update("frostpi.sessions.v1", { version: 1, activeSessionId: "healthy", sessions: [broken,
      { id: "healthy", title: "Healthy", cwd: "/workspace", updatedAt: 2 }] });
    const persistence = new SessionPersistence(saved);
    const restored = persistence.load();
    expect(restored.sessions.map((record) => record.id)).toEqual(["healthy"]);
    expect(persistence.loadErrors.join("\n")).toContain("broken");
    await persistence.save("healthy", restored.sessions);
    const current = saved.get<{ sessions: unknown[] }>("frostpi.sessions.v1");
    expect(current?.sessions).toContainEqual(broken);
  });
});
