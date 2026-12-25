import { describe, expect, it, vi } from "vitest";

import type { WorkspaceFileSearch } from "../../src/host/file-search/WorkspaceFileSearch.js";
import { BRIDGE_VERSION } from "../../src/shared/bridge/bridgeVersion.js";


const { WebviewActionDispatcher } = await import("../../src/host/bridge/WebviewActionDispatcher.js");

function fakeHost(editor: Record<string, unknown> = {}, window: Record<string, unknown> = {}) {
  return { editor, window, exportDiagnostics: undefined, systemToast: undefined } as never;
}

describe("Session Tab Host authorization", () => {
  function setup(editorTabs = true, host = fakeHost()) {
    const registry = {
      hasSession: vi.fn(() => true),
      toolImage: vi.fn<(sessionId: string, toolCallId: string, imageId: string) => { dataUrl: string } | undefined>(),
      sessionView: vi.fn(() => ({ cwd: "C:/workspace", attachmentLimits: { maxImageBytes: 1024 } })),
      createSession: vi.fn(),
      activateSession: vi.fn(),
      closeSession: vi.fn(),
      stopSession: vi.fn(),
      deleteSession: vi.fn(),
      startIfStopped: vi.fn().mockResolvedValue(undefined),
      rename: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn(),
      sendPrompt: vi.fn().mockResolvedValue(undefined),
      finishQueuedPromptRecovery: vi.fn(),
      forkMessage: vi.fn().mockResolvedValue({ cancelled: false, forkSessionId: "fork" }),
    };
    const logger = { error: vi.fn(), info: vi.fn() };
    const openPanel = vi.fn().mockResolvedValue(undefined);
    const createSessionPanel = vi.fn().mockResolvedValue("created");
    const openComposerEditor = vi.fn().mockResolvedValue("opened");
    const drafts = {
      textDrafts: { checkpoint: vi.fn(), beginSubmission: vi.fn(), flushConfirmed: vi.fn().mockResolvedValue(undefined) },
      applyMutation: vi.fn(),
      beginSubmission: vi.fn(),
      resolveSubmission: vi.fn(),
      resolveTextSubmission: vi.fn(),
      hasPendingSubmission: vi.fn(() => false),
      hasPendingRecovery: vi.fn(() => false),
    };
    const dispatcher = new WebviewActionDispatcher({
      registry: registry as never,
      getProxyCredentials: () => Promise.resolve(undefined),
      logger: logger,
      drafts: drafts as never,
      openPanel,
      revealPanel: vi.fn(),
      openComposerEditor,
      ...(editorTabs ? { createSessionPanel } : {}),
      host,
    });
    const posted: unknown[] = [];
    const connection = {
      surface: { kind: "panel" as const, sessionId: "source" },
      sessionId: "source",
      fileSearch: {} as never,
      beginProviderUsageRequest: vi.fn(() => new AbortController().signal),
      cancelProviderUsageRequest: vi.fn(),
      finishProviderUsageRequest: vi.fn(() => true),
      post: (message: unknown) => posted.push(message),
      insertPromptText: vi.fn(),
      deliverQueuedPromptRecovery: vi.fn(),
    };
    const sidebarConnection = {
      ...connection,
      surface: { kind: "sidebar" as const },
      sessionId: "source",
    };
    return { dispatcher, registry, drafts, logger, openPanel, createSessionPanel, openComposerEditor, posted, connection, sidebarConnection };
  }

  it.each(["checkpointComposerText", "acknowledgeQueuedPromptRecovery"] as const)("keeps %s bound to its original chat across panel and sidebar delivery", async (type) => {
    const { dispatcher, registry, drafts, connection, sidebarConnection } = setup();
    const message = type === "checkpointComposerText"
      ? { type, bridgeVersion: BRIDGE_VERSION, sessionId: "source", revision: 4, text: "retained typing" }
      : { type, bridgeVersion: BRIDGE_VERSION, sessionId: "source", requestId: "recovery", applied: true };
    await dispatcher.dispatch(message, connection);
    await dispatcher.dispatch(message, { ...sidebarConnection, sessionId: "another" });
    if (type === "checkpointComposerText") {
      expect(drafts.textDrafts.checkpoint).toHaveBeenCalledTimes(2);
      expect(drafts.textDrafts.checkpoint).toHaveBeenLastCalledWith("source", { revision: 4, text: "retained typing" });
    } else {
      expect(drafts.textDrafts.flushConfirmed).toHaveBeenCalledTimes(2);
      expect(registry.finishQueuedPromptRecovery).toHaveBeenCalledTimes(2);
      expect(registry.finishQueuedPromptRecovery).toHaveBeenLastCalledWith("source", "recovery", true);
    }
    await expect(dispatcher.dispatch({ ...message, sessionId: "other" }, connection)).rejects.toThrow("does not target");
    registry.hasSession.mockReturnValue(false);
    await expect(dispatcher.dispatch(message, sidebarConnection)).rejects.toThrow("no longer exists");
  });

  it("returns a request-scoped voice failure when the displayed Session changed before upload dispatch", async () => {
    const { dispatcher, connection, posted } = setup();
    await dispatcher.dispatch({ type: "requestVoiceInput", sessionId: "previous", requestId: "voice", revision: 4,
      audio: { data: "ZmFrZQ==", mimeType: "audio/webm" }, bridgeVersion: BRIDGE_VERSION }, {
      ...connection, beginVoiceInputRequest: () => new AbortController().signal,
      finishVoiceInputRequest: () => true,
    });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: "voiceInputResult", requestId: "voice", sessionId: "previous" });
    expect((posted[0] as { error: string }).error).toContain("does not target");
  });

  it("lets a Session Tab rename only the Session it is pinned to", async () => {
    const { dispatcher, registry, connection, sidebarConnection } = setup();

    await dispatcher.dispatch({ type: "renameSession", bridgeVersion: BRIDGE_VERSION, sessionId: "source", name: "Parser work" } as never, connection);
    expect(registry.rename).toHaveBeenCalledWith("source", "Parser work");

    await expect(dispatcher.dispatch({ type: "renameSession", bridgeVersion: BRIDGE_VERSION, sessionId: "other", name: "Hijack" } as never, connection))
      .rejects.toThrow("does not target the Session displayed by this surface");
    expect(registry.rename).toHaveBeenCalledOnce();

    // The sidebar still manages every listed Session.
    await dispatcher.dispatch({ type: "renameSession", bridgeVersion: BRIDGE_VERSION, sessionId: "other", name: "Listed" } as never, sidebarConnection);
    expect(registry.rename).toHaveBeenLastCalledWith("other", "Listed");
  });

  it("creates a Session Tab beside the asking tab, or in the active group for the sidebar", async () => {
    const { dispatcher, registry, createSessionPanel, connection, sidebarConnection } = setup();

    await dispatcher.dispatch({ type: "createSessionPanel", bridgeVersion: BRIDGE_VERSION } as never, connection);
    expect(createSessionPanel).toHaveBeenLastCalledWith("source", false);

    await dispatcher.dispatch({ type: "createSessionPanel", bridgeVersion: BRIDGE_VERSION } as never, sidebarConnection);
    expect(createSessionPanel).toHaveBeenLastCalledWith(null, false);

    // A Temporary Session takes the same placement; only its persistence differs.
    await dispatcher.dispatch({ type: "createSessionPanel", bridgeVersion: BRIDGE_VERSION, ephemeral: true } as never, connection);
    expect(createSessionPanel).toHaveBeenLastCalledWith("source", true);
    await dispatcher.dispatch({ type: "createSessionPanel", bridgeVersion: BRIDGE_VERSION, ephemeral: true } as never, sidebarConnection);
    expect(createSessionPanel).toHaveBeenLastCalledWith(null, true);
    // Placement and creation belong to the product; the shared path creates nothing itself.
    expect(registry.createSession).not.toHaveBeenCalled();
  });

  it("refuses Session Tab creation on a host without editor tabs before creating anything", async () => {
    const { dispatcher, registry, sidebarConnection } = setup(false);
    await expect(dispatcher.dispatch({ type: "createSessionPanel", bridgeVersion: BRIDGE_VERSION } as never, sidebarConnection))
      .rejects.toThrow('"createSessionPanel" is not supported in this host.');
    expect(registry.createSession).not.toHaveBeenCalled();
  });

  it("rejects sidebar management actions from a pinned panel", async () => {
    const { dispatcher, registry, connection } = setup();
    await expect(dispatcher.dispatch({ type: "createSession", bridgeVersion: "3.0" } as never, connection)).rejects.toThrow(
      "available only from the FrostPi sidebar",
    );
    expect(registry.createSession).not.toHaveBeenCalled();
  });

  it("allows sidebar collection management to target listed non-active Sessions", async () => {
    const { dispatcher, registry, sidebarConnection } = setup();
    await dispatcher.dispatch({ type: "activateSession", bridgeVersion: "3.0", sessionId: "other" } as never, sidebarConnection);
    await dispatcher.dispatch({ type: "closeSession", bridgeVersion: "3.0", sessionId: "other" } as never, sidebarConnection);
    await dispatcher.dispatch({ type: "stopSession", bridgeVersion: "3.0", sessionId: "other" } as never, sidebarConnection);
    await dispatcher.dispatch({ type: "deleteSession", bridgeVersion: "3.0", sessionId: "other" } as never, sidebarConnection);

    expect(registry.activateSession).toHaveBeenCalledWith("other");
    expect(registry.closeSession).toHaveBeenCalledWith("other");
    expect(registry.stopSession).toHaveBeenCalledWith("other");
    expect(registry.deleteSession).toHaveBeenCalledWith("other");
  });

  it("returns just the requested recorded image or an inline failure to its originating connection", async () => {
    const { dispatcher, registry, connection, posted } = setup();
    const dataUrl = "data:image/png;base64,AQID";
    registry.toolImage.mockReturnValueOnce({ dataUrl });
    const request = {
      type: "loadToolImage" as const, bridgeVersion: BRIDGE_VERSION, requestId: "image-1",
      sessionId: "source", toolCallId: "read-1", imageId: "selected",
    };
    await dispatcher.dispatch(request, connection);
    expect(registry.toolImage).toHaveBeenCalledWith("source", "read-1", "selected");
    await dispatcher.dispatch({ ...request, requestId: "image-2", imageId: "removed" }, connection);
    expect(registry.toolImage).toHaveBeenLastCalledWith("source", "read-1", "removed");
    expect(posted).toEqual([
      { type: "toolImageResult", requestId: "image-1", sessionId: "source", result: { ok: true, dataUrl } },
      { type: "toolImageResult", requestId: "image-2", sessionId: "source", result: { ok: false, error: expect.stringMatching(/no longer available/i) as string } },
    ]);
  });

  it("settles tool image requests for a different or closed Session without looking up any bytes", async () => {
    const { dispatcher, registry, sidebarConnection, connection, posted } = setup();
    const request = {
      type: "loadToolImage" as const, bridgeVersion: BRIDGE_VERSION, requestId: "stale-panel",
      sessionId: "other", toolCallId: "read-1", imageId: "selected",
    };
    await dispatcher.dispatch(request, connection);
    await dispatcher.dispatch({ ...request, requestId: "stale-sidebar" }, sidebarConnection);
    registry.hasSession.mockReturnValue(false);
    await dispatcher.dispatch({ ...request, sessionId: "source", requestId: "closed" }, connection);
    expect(registry.toolImage).not.toHaveBeenCalled();
    expect(posted).toEqual([
      { type: "toolImageResult", sessionId: "other", requestId: "stale-panel", result: { ok: false, error: expect.any(String) as string } },
      { type: "toolImageResult", sessionId: "other", requestId: "stale-sidebar", result: { ok: false, error: expect.any(String) as string } },
      { type: "toolImageResult", sessionId: "source", requestId: "closed", result: { ok: false, error: expect.any(String) as string } },
    ]);
  });

  it.each([
    { source: "./diagram.png" },
    { source: "https://example.com/chart.png", remote: true as const },
  ])("denies legacy Markdown image loading requests", async (image) => {
    const { dispatcher, posted, connection, registry } = setup();
    await dispatcher.dispatch({
      type: "loadMarkdownImage",
      bridgeVersion: "3.1",
      requestId: "image-1",
      sessionId: "source",
      ...image,
    } as never, connection);

    expect(posted).toEqual([{
      type: "markdownImageResult",
      requestId: "image-1",
      sessionId: "source",
      result: { ok: false, reason: "invalidSource" },
    }]);
    expect(registry.sessionView).not.toHaveBeenCalled();
  });

  it("sends one validated destination to the host while an opening is pending and permits retry", async () => {
    const openTranscriptUrl = vi.fn();
    const { dispatcher, connection } = setup(true, fakeHost({ openTranscriptUrl }));
    const url = "https://example.com/docs?mode=guide#intro";
    const message = { type: "openTranscriptLink", bridgeVersion: BRIDGE_VERSION, url } as const;
    let rejectOpening!: (reason: Error) => void;
    openTranscriptUrl.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectOpening = reject; }));
    const pending = dispatcher.dispatch(message, connection);
    await dispatcher.dispatch(message, connection);
    expect(openTranscriptUrl).toHaveBeenCalledExactlyOnceWith(url);
    rejectOpening(new Error("Browser unavailable"));
    await expect(pending).rejects.toThrow("Browser unavailable");
    await dispatcher.dispatch(message, connection);
    expect(openTranscriptUrl).toHaveBeenCalledTimes(2);
  });

  it.each(["mailto:user@example.com", "https://user@example.com/docs", "https://example.com/\npath"])(
    "rejects an unsupported transcript URL before invoking the host: %j", async (url) => {
      const openTranscriptUrl = vi.fn();
      const { dispatcher, connection } = setup(true, fakeHost({ openTranscriptUrl }));
      await expect(dispatcher.dispatch({ type: "openTranscriptLink", bridgeVersion: BRIDGE_VERSION, url }, connection))
        .rejects.toThrow("Only HTTP(S)");
      expect(openTranscriptUrl).not.toHaveBeenCalled();
    },
  );

  it("returns a correlated inline failure when the displayed Session changes before an image read", async () => {
    const { dispatcher, posted, connection } = setup();
    await dispatcher.dispatch({
      type: "loadMarkdownImage",
      bridgeVersion: "3.1",
      requestId: "image-stale",
      sessionId: "previous-session",
      source: "image.png",
    } as never, connection);

    expect(posted).toEqual([{
      type: "markdownImageResult",
      requestId: "image-stale",
      sessionId: "previous-session",
      result: { ok: false, reason: "invalidSource" },
    }]);
  });

  it("transfers the displayed Sidebar draft when opening a panel", async () => {
    const { dispatcher, openPanel, sidebarConnection } = setup();
    const draft = { revision: 3, text: "handoff", images: [] };

    await dispatcher.dispatch({
      type: "openSessionPanel",
      bridgeVersion: "3.0",
      sessionId: "source",
      draft,
    } as never, sidebarConnection);

    expect(openPanel).toHaveBeenCalledWith("source", draft);
  });

  it("opens any listed Session in a tab from the sidebar, also one it does not display", async () => {
    const { dispatcher, openPanel, registry, sidebarConnection } = setup();
    await dispatcher.dispatch({ type: "openSessionPanel", bridgeVersion: "3.0", sessionId: "other" } as never, sidebarConnection);
    expect(openPanel).toHaveBeenCalledWith("other");
    expect(registry.startIfStopped).toHaveBeenCalledWith("other");

    vi.mocked(registry.hasSession).mockReturnValueOnce(false);
    await expect(dispatcher.dispatch({ type: "openSessionPanel", bridgeVersion: "3.0", sessionId: "gone" } as never, sidebarConnection))
      .rejects.toThrow("no longer exists");
  });

  it("keeps ordinary Sidebar drafts out of the Host cache", async () => {
    const { dispatcher, registry, drafts, posted, sidebarConnection } = setup();
    await expect(dispatcher.dispatch({
      type: "updateComposerDraft",
      bridgeVersion: "3.0",
      sessionId: "source",
      draft: { revision: 1, text: "local", imageIds: [], addedImages: [] },
    } as never, sidebarConnection)).rejects.toThrow("Only an externalized Composer");

    await dispatcher.dispatch({
      type: "sendPrompt",
      bridgeVersion: "3.0",
      requestId: "prompt",
      sessionId: "source",
      text: "local",
      images: [],
      draftRevision: 1,
      streamingBehavior: "followUp",
    } as never, sidebarConnection);

    expect(drafts.applyMutation).not.toHaveBeenCalled();
    expect(drafts.beginSubmission).not.toHaveBeenCalled();
    expect(drafts.resolveSubmission).not.toHaveBeenCalled();
    expect(registry.sendPrompt).toHaveBeenCalledWith("source", "local", [], "followUp", "prompt");
    expect(posted).toContainEqual(expect.objectContaining({ type: "promptResult", ok: true }));
  });

  it("keeps sidebar conversation actions scoped to the displayed Session", async () => {
    const { dispatcher, registry, sidebarConnection } = setup();
    await expect(dispatcher.dispatch({
      type: "abort",
      bridgeVersion: "3.0",
      sessionId: "other",
    } as never, sidebarConnection)).rejects.toThrow("does not target the Session displayed");
    expect(registry.abort).not.toHaveBeenCalled();
  });

  it("keeps panel actions pinned and rejects collection management", async () => {
    const { dispatcher, registry, connection } = setup();
    await expect(dispatcher.dispatch({
      type: "abort",
      bridgeVersion: "3.0",
      sessionId: "other",
    } as never, connection)).rejects.toThrow("does not target the Session displayed");
    await expect(dispatcher.dispatch({
      type: "closeSession",
      bridgeVersion: "3.0",
      sessionId: "other",
    } as never, connection)).rejects.toThrow("available only from the FrostPi sidebar");
    // A Session Tab stops or deletes its Session through the native commands, which confirm natively.
    for (const type of ["stopSession", "deleteSession"]) {
      await expect(dispatcher.dispatch({ type, bridgeVersion: "3.0", sessionId: "source" } as never, connection))
        .rejects.toThrow("available only from the FrostPi sidebar");
    }
    expect(registry.abort).not.toHaveBeenCalled();
    expect(registry.closeSession).not.toHaveBeenCalled();
    expect(registry.stopSession).not.toHaveBeenCalled();
    expect(registry.deleteSession).not.toHaveBeenCalled();
  });

  it("returns Composer editor contention to the originating panel", async () => {
    const { dispatcher, openComposerEditor, posted, connection } = setup();
    openComposerEditor.mockResolvedValueOnce("already-open");

    await dispatcher.dispatch({
      type: "openComposerEditor",
      bridgeVersion: "3.0",
      sessionId: "source",
      text: "draft",
    } as never, connection);

    expect(posted).toMatchObject([{ type: "toast", level: "info" }]);
  });

  it("preserves sidebar selection policy for panel Fork and opens the distinct result tab", async () => {
    const { dispatcher, registry, openPanel, posted, connection } = setup();
    await dispatcher.dispatch({
      type: "forkMessage",
      bridgeVersion: "3.0",
      requestId: "request",
      sessionId: "source",
      entryId: "entry",
    } as never, connection);

    expect(registry.forkMessage).toHaveBeenCalledWith("source", "entry", "preserve-sidebar-selection");
    expect(openPanel).toHaveBeenCalledWith("fork");
    expect(posted).toContainEqual(expect.objectContaining({ type: "forkResult", ok: true, forkSessionId: "fork" }));
  });

  it("reports logical Fork success when opening the result panel fails", async () => {
    const { dispatcher, registry, logger, openPanel, posted, connection } = setup();
    openPanel.mockRejectedValueOnce(new Error("panel failed"));

    await dispatcher.dispatch({
      type: "forkMessage",
      bridgeVersion: "3.0",
      requestId: "request",
      sessionId: "source",
      entryId: "entry",
    } as never, connection);

    expect(registry.forkMessage).toHaveBeenCalledOnce();
    expect(posted).toContainEqual(expect.objectContaining({ type: "forkResult", ok: true, forkSessionId: "fork" }));
    expect(posted).not.toContainEqual(expect.objectContaining({ type: "forkResult", ok: false }));
    const toast = posted.find((value): value is { type: "toast"; level: "error"; message: string } =>
      typeof value === "object" && value !== null && "type" in value && value.type === "toast");
    expect(toast?.level).toBe("error");
    expect(toast?.message).toContain("Fork result");
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error.mock.calls[0]?.[0]).toContain("fork");
    expect(logger.error.mock.calls[0]?.[1]).toBeInstanceOf(Error);
  });
});

describe("unsupported host editor actions", () => {
  function setup() {
    const registry = { hasSession: vi.fn(() => true) };
    const posted: unknown[] = [];
    const connection = {
      surface: { kind: "sidebar" as const },
      sessionId: null,
      fileSearch: {} as never,
      beginProviderUsageRequest: vi.fn(() => new AbortController().signal),
      cancelProviderUsageRequest: vi.fn(),
      finishProviderUsageRequest: vi.fn(() => true),
      post: (message: unknown) => posted.push(message),
      insertPromptText: vi.fn(),
      deliverQueuedPromptRecovery: vi.fn(),
    };
    const dispatcher = new WebviewActionDispatcher({
      host: fakeHost(),
      registry: registry as never,
      getProxyCredentials: () => Promise.resolve(undefined),
      logger: { error: vi.fn(), info: vi.fn() },
      drafts: {
        applyMutation: vi.fn(),
        beginSubmission: vi.fn(),
        resolveSubmission: vi.fn(),
      resolveTextSubmission: vi.fn(),
        hasPendingSubmission: vi.fn(() => false),
        hasPendingRecovery: vi.fn(() => false),
      } as never,
      openPanel: vi.fn(),
      revealPanel: vi.fn(),
      openComposerEditor: vi.fn().mockResolvedValue("opened"),
    });
    return { dispatcher, connection, posted };
  }

  it("fails explicitly when the host cannot copy text", async () => {
    const { dispatcher, connection, posted } = setup();
    await expect(dispatcher.dispatch({
      type: "copyText",
      bridgeVersion: "3.0",
      text: "hello",
    } as never, connection)).rejects.toThrow("\"copyText\" is not supported in this host.");
    expect(posted).toEqual([]);
  });

  it("fails explicitly when the host cannot open folders or settings", async () => {
    const { dispatcher, connection } = setup();
    await expect(dispatcher.dispatch({ type: "openFolder", bridgeVersion: "3.0" } as never, connection))
      .rejects.toThrow("openFolder");
    await expect(dispatcher.dispatch({ type: "openSettings", bridgeVersion: "3.0" } as never, connection))
      .rejects.toThrow("openSettings");
  });

  it("still works when the host provides the editor capability its actions need", async () => {
    const { connection, posted } = setup();
    const dispatcherWithClipboard = new WebviewActionDispatcher({
      host: fakeHost({ writeClipboard: vi.fn().mockResolvedValue(undefined) }),
      registry: { hasSession: vi.fn(() => true) } as never,
      getProxyCredentials: () => Promise.resolve(undefined),
      logger: { error: vi.fn(), info: vi.fn() },
      drafts: {
        applyMutation: vi.fn(),
        beginSubmission: vi.fn(),
        resolveSubmission: vi.fn(),
      resolveTextSubmission: vi.fn(),
        hasPendingSubmission: vi.fn(() => false),
      } as never,
      openPanel: vi.fn(),
      revealPanel: vi.fn(),
      openComposerEditor: vi.fn().mockResolvedValue("opened"),
    });
    await dispatcherWithClipboard.dispatch({ type: "copyText", bridgeVersion: "3.0", text: "hi" } as never, connection);
    expect(posted).toContainEqual(expect.objectContaining({ type: "toast", level: "info" }));
  });
});

describe("workspace file search dispatch", () => {
  it("reads the listing setting of the displayed Session's working directory with every search", async () => {
    const indexCacheByDirectory: Record<string, boolean> = { "/large": true, "/small": false };
    const host = {
      editor: {},
      configuration: {
        getConfiguration: (section: string, scope?: string) => ({
          get: <T>(key: string, fallback: T): T => (
            section === "frostpi" && key === "composer.fileMentions.indexCache" && scope !== undefined && scope in indexCacheByDirectory
              ? indexCacheByDirectory[scope] as T
              : fallback
          ),
        }),
      },
    };
    let cwd = "/large";
    const search = vi.fn<WorkspaceFileSearch["search"]>(() => Promise.resolve([]));
    const dispatcher = new WebviewActionDispatcher({
      host: host as never,
      registry: { hasSession: () => true, sessionView: () => ({ cwd, conversationItems: [] }) } as never,
      getProxyCredentials: () => Promise.resolve(undefined),
      logger: { error: vi.fn(), info: vi.fn() },
      drafts: {} as never,
      openPanel: vi.fn(),
      revealPanel: vi.fn(),
      openComposerEditor: vi.fn(),
    });
    // One Connection, as the sidebar is: its Sessions and their settings change under it.
    const connection = {
      surface: { kind: "sidebar" as const },
      sessionId: "session",
      fileSearch: { search } as never,
      post: vi.fn(),
    };
    const searchOnce = () => dispatcher.dispatch(
      { type: "searchWorkspaceFiles", bridgeVersion: BRIDGE_VERSION, requestId: "request", sessionId: "session", query: "a", limit: 5 } as never,
      connection as never,
    );

    await searchOnce();
    cwd = "/small";
    await searchOnce();
    cwd = "/unconfigured";
    await searchOnce();
    indexCacheByDirectory["/small"] = true;
    cwd = "/small";
    await searchOnce();

    expect(search.mock.calls.map(([directory, , , , options]) => [directory, options.useIndexCache])).toEqual([
      ["/large", true],
      ["/small", false],
      ["/unconfigured", false],
      ["/small", true],
    ]);
  });
});

describe("session context inspection dispatch", () => {
  it("returns correlated snapshots for authorized sessions and settles unauthorized or failed requests", async () => {
    const inspectContext = vi.fn().mockResolvedValue({
      capturedAt: 1,
      systemPrompt: "Prompt",
      systemPromptAvailable: true,
      promptOrigin: "effective",
      tools: [],
      toolsAvailable: true,
      skills: [],
    });
    const dispatcher = new WebviewActionDispatcher({
      host: { editor: {} } as never,
      registry: { hasSession: () => true, inspectContext } as never,
      getProxyCredentials: () => Promise.resolve(undefined),
      logger: { error: vi.fn(), info: vi.fn() },
      drafts: {} as never,
      openPanel: vi.fn(),
      revealPanel: vi.fn(),
      openComposerEditor: vi.fn(),
    });
    const posted: unknown[] = [];
    const panelConnection = {
      surface: { kind: "panel" as const, sessionId: "session-a" },
      sessionId: "session-a",
      post: (message: unknown) => posted.push(message),
    };

    await dispatcher.dispatch(
      { type: "inspectSessionContext", bridgeVersion: BRIDGE_VERSION, requestId: "req-ok", sessionId: "session-a" } as never,
      panelConnection as never,
    );
    expect(inspectContext).toHaveBeenCalledWith("session-a");
    expect(posted.at(-1)).toMatchObject({
      type: "sessionContextResult",
      requestId: "req-ok",
      sessionId: "session-a",
      result: { ok: true, snapshot: { systemPrompt: "Prompt" } },
    });

    await dispatcher.dispatch(
      { type: "inspectSessionContext", bridgeVersion: BRIDGE_VERSION, requestId: "req-cross", sessionId: "session-b" } as never,
      panelConnection as never,
    );
    expect(inspectContext).toHaveBeenCalledTimes(1);
    expect(posted.at(-1)).toMatchObject({
      type: "sessionContextResult",
      requestId: "req-cross",
      sessionId: "session-b",
      result: { ok: false },
    });

    inspectContext.mockRejectedValueOnce(new Error("Start or restart this session"));
    await dispatcher.dispatch(
      { type: "inspectSessionContext", bridgeVersion: BRIDGE_VERSION, requestId: "req-err", sessionId: "session-a" } as never,
      panelConnection as never,
    );
    expect(posted.at(-1)).toMatchObject({
      type: "sessionContextResult",
      requestId: "req-err",
      sessionId: "session-a",
      result: { ok: false, error: "Start or restart this session" },
    });
  });
});
