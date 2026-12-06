import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EditorView } from "@codemirror/view";

import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WebviewToHostMessage } from "$shared/bridge/webviewToHost";
import ClientApp from "$ui/ClientApp.svelte";
import { applyHostMessage } from "$ui/bridge/applyHostMessage";
import { connectHostBridge, onHostMessage, postToHost } from "$ui/bridge/hostBridge";
import { composerDrafts, getDraft } from "$ui/features/composer/composerDraftStore.svelte";
import { setDraft } from "$ui/features/composer/composerDraftSync";
import type { LocalComposerCommands } from "$ui/features/composer/frostPiCommands";
import { queuedPromptRecoveryRequests } from "$ui/features/composer/queuedPromptRecoveryStore.svelte";
import { EMPTY_PRESENTATION, presentationStore, toastStore } from "$ui/state/sessionViewStore.svelte";
import { queuedRecoveryHost } from "../../../pi-client/test/fixtures/queuedRecoveryHost.js";
import { ComposerTextDrafts } from "../../../pi-client/src/host/bridge/ComposerTextDrafts.js";

const png = {
  id: "new-image", name: "pixel.png", mimeType: "image/png" as const,
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7nkAAAAASUVORK5CYII=", size: 68,
};
const localCommands: LocalComposerCommands = { completions: (commands) => commands, handle: () => undefined };
const noUsage = { listProviders: () => Promise.resolve([]), queryUsage: () => Promise.resolve([]) };
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, writable: true, value: () => undefined });

const fixtures: Awaited<ReturnType<typeof queuedRecoveryHost>>[] = [];
let disconnect: (() => void) | undefined;
let unsubscribe: (() => void) | undefined;
beforeEach(() => {
  composerDrafts.set({});
  queuedPromptRecoveryRequests.set({});
  presentationStore.set(EMPTY_PRESENTATION);
  toastStore.set([]);
});
afterEach(async () => {
  cleanup();
  unsubscribe?.();
  disconnect?.();
  unsubscribe = undefined;
  disconnect = undefined;
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.dispose()));
});

describe("Restore all across shared UI, Host, Runtime and actual child transport", () => {
  it("saves the first edit after a successful send at the same revision as the composer", async () => {
    const fixture = await queuedRecoveryHost();
    fixtures.push(fixture);
    const surface = fixture.presentation();
    disconnect = connectHostBridge(surface.transport);
    unsubscribe = onHostMessage(applyHostMessage);
    const view = render(ClientApp, { props: { localComposerCommands: localCommands, providerUsageSource: noUsage } });
    postToHost({ type: "ready" });
    await view.findByRole("textbox", { name: "Message Pi" });
    setDraft(fixture.sessionId, "webview", { text: "active", images: [] });
    await fireEvent.click(view.getByRole("button", { name: "Send to Pi" }));
    await waitFor(() => expect(fixture.registry.sessionView(fixture.sessionId)?.isStreaming).toBe(true));
    const input = view.getByRole("textbox", { name: "Message Pi" });
    const editor = EditorView.findFromDOM(input)!;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: "first new edit" } });
    await waitFor(() => expect(fixture.drafts.textDrafts!.get(fixture.sessionId)).toMatchObject({
      text: "first new edit", revision: getDraft(fixture.sessionId).revision,
    }));
    await fixture.drafts.textDrafts!.flushConfirmed();
    expect(fixture.host.storage.get<{ drafts: { text: string }[] }>("frostpi.composerText.v1")?.drafts)
      .toContainEqual(expect.objectContaining({ text: "first new edit" }));
    const restored = new ComposerTextDrafts(fixture.host.storage, {
      canPersist: () => true, retainSession: () => Promise.resolve(), reportError: error => { throw error; },
    });
    expect(restored.get(fixture.sessionId)?.text).toBe("first new edit");
  });

  it("delivers a failed Sidebar send to its replacement view and persists the first subsequent edit", async () => {
    const fixture = await queuedRecoveryHost("pi");
    fixtures.push(fixture);
    let rejectSend!: (error: Error) => void;
    const rejected = new Promise<void>((_resolve, reject) => { rejectSend = reject; });
    const sending = vi.spyOn(fixture.registry, "sendPrompt").mockReturnValueOnce(rejected);
    const mount = () => {
      const surface = fixture.presentation();
      disconnect = connectHostBridge(surface.transport);
      unsubscribe = onHostMessage(applyHostMessage);
      const view = render(ClientApp, { props: { localComposerCommands: localCommands, providerUsageSource: noUsage } });
      postToHost({ type: "ready" });
      return { view, close: () => {
        view.unmount(); unsubscribe?.(); disconnect?.(); surface.close();
        unsubscribe = undefined; disconnect = undefined;
      } };
    };
    try {
      const original = mount();
      await original.view.findByRole("textbox", { name: "Message Pi" });
      setDraft(fixture.sessionId, "webview", { text: "recover after reopening", images: [] });
      await fireEvent.click(original.view.getByRole("button", { name: "Send to Pi" }));
      await waitFor(() => expect(sending).toHaveBeenCalledTimes(1));
      const cleared = fixture.drafts.textDrafts!.get(fixture.sessionId)!;
      expect(cleared.text).toBe("");
      expect(cleared.lastText).toBe("recover after reopening");
      original.close();
      composerDrafts.set({});
      const replacement = mount();
      await replacement.view.findByRole("textbox", { name: "Message Pi" });
      await waitFor(() => expect(getDraft(fixture.sessionId)).toMatchObject({ revision: cleared.revision, text: "" }));
      rejectSend(new Error("controlled send failure"));
      await waitFor(() => expect(replacement.view.getByRole("textbox", { name: "Message Pi" }).textContent).toContain("recover after reopening"));
      const editor = EditorView.findFromDOM(replacement.view.getByRole("textbox", { name: "Message Pi" }))!;
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: "first edit after recovery" } });
      await waitFor(() => expect(fixture.drafts.textDrafts?.get(fixture.sessionId)?.text).toBe("first edit after recovery"));
      replacement.close();
      composerDrafts.set({});
      const reopened = mount();
      await waitFor(() => expect(reopened.view.getByRole("textbox", { name: "Message Pi" }).textContent).toContain("first edit after recovery"));
      expect(fixture.errors).toEqual([]);
    } finally { sending.mockRestore(); }
  });

  it.each(["pi", "oh-my-pi"] as const)("%s click recovers both queues into the latest draft without stopping or sending", async (runtime) => {
    const fixture = await queuedRecoveryHost(runtime, (dir) => ["--recovery-clear-release", join(dir, "clear")]);
    fixtures.push(fixture);
    const { registry, sessionId } = fixture;
    await registry.sendPrompt(sessionId, "active", []);
    await registry.sendPrompt(sessionId, "steer from child", [], "steer");
    await registry.sendPrompt(sessionId, "queue from child", runtime === "oh-my-pi" ? [png] : [], "followUp");
    const surface = fixture.presentation();
    const sent: WebviewToHostMessage[] = [];
    disconnect = connectHostBridge({
      ...surface.transport,
      postMessage: (message) => { sent.push(message); surface.transport.postMessage(message); },
    });
    unsubscribe = onHostMessage(applyHostMessage);
    setDraft(sessionId, "webview", { text: "existing draft", images: [] });
    const view = render(ClientApp, { props: { localComposerCommands: localCommands, providerUsageSource: noUsage } });
    postToHost({ type: "ready" });
    const restore = await view.findByRole("button", { name: "Restore all" });
    await fireEvent.click(restore);
    await waitFor(() => expect(registry.sessionView(sessionId)?.queuedPromptRecovery.state).toBe("recovering"));

    await writeFile(join(fixture.directory, "clear"), "1");
    await waitFor(() => expect(getDraft(sessionId).text).toBe("steer from child\n\nqueue from child\n\nexisting draft"));
    await waitFor(() => expect(view.queryByRole("button", { name: "Restore all" })).toBeNull());
    expect(registry.sessionView(sessionId)?.isStreaming).toBe(true);
    expect(sent.some((message) => message.type === "sendPrompt")).toBe(false);
    if (runtime === "oh-my-pi") {
      expect(getDraft(sessionId).images).toEqual([expect.objectContaining({ data: png.data, mimeType: png.mimeType })]);
    }
    expect(fixture.errors).toEqual([]);
  });
});
