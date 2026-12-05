import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";

vi.mock("$ui/bridge/hostBridge", () => ({ postToHost: vi.fn() }));

import { applyComposerSeed } from "$ui/features/composer/composerSeedClient.js";
import { composerDrafts } from "$ui/features/composer/composerDraftStore.svelte.js";
import { applyTextCheckpoint, updateDraft } from "$ui/features/composer/composerDraftSync.js";

describe("host-validated Composer seed", () => {
  it("applies each host-validated Composer seed once", () => {
    composerDrafts.set({ original: { revision: 1, text: "Unsent original", images: [] } });
    const session = {
      id: "fork-session",
      composerSeed: {
        id: "seed-1",
        text: "Retry this",
        images: [{ id: "image", name: "shot.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==", size: 1 }],
      },
    } as never;

    expect(applyComposerSeed(session, "webview")).toBe(true);
    expect(get(composerDrafts).original?.text).toBe("Unsent original");
    expect(get(composerDrafts)["fork-session"]).toEqual({
      revision: 1,
      seedId: "seed-1",
      transientSeed: true,
      text: "Retry this",
      images: [{
        id: "image",
        name: "shot.png",
        mimeType: "image/png",
        data: "AA==",
        dataUrl: "data:image/png;base64,AA==",
        size: 1,
      }],
    });

    updateDraft("fork-session", "webview", (draft) => ({ ...draft, text: "Edited" }));
    expect(applyComposerSeed(session, "webview")).toBe(false);
    expect(get(composerDrafts)["fork-session"]?.text).toBe("Edited");
  });

  it("does not replay an old seed over restored typing after a fresh webview, but applies a new seed", () => {
    composerDrafts.set({});
    applyTextCheckpoint("fork-session", { revision: 12, text: "newer user draft", seedId: "old-seed" });
    const session = { id: "fork-session", composerSeed: { id: "old-seed", text: "old seed", images: [] } } as never;
    expect(applyComposerSeed(session, "webview")).toBe(false);
    expect(get(composerDrafts)["fork-session"]?.text).toBe("newer user draft");
    expect(applyComposerSeed({ id: "fork-session", composerSeed: { id: "new-seed", text: "new selection", images: [] } } as never, "webview")).toBe(true);
    expect(get(composerDrafts)["fork-session"]?.text).toBe("new selection");
  });
});
