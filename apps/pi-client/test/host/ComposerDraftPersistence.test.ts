import { describe, expect, it } from "vitest";
import { ComposerTextDrafts } from "../../src/host/bridge/ComposerTextDrafts.js";
import { queuedRecoveryHost } from "../fixtures/queuedRecoveryHost.js";

function restored(host: Awaited<ReturnType<typeof queuedRecoveryHost>>["host"]) {
  return new ComposerTextDrafts(host.storage, {
    canPersist: () => true,
    retainSession: () => Promise.resolve(),
    reportError: error => { throw error; },
  });
}

describe("production draft persistence ownership", () => {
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
