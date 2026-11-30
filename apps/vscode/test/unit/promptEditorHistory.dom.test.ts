import { EditorView } from "@codemirror/view";
import { cleanup, render } from "@testing-library/svelte";
import { afterEach, expect, it, vi } from "vitest";

import PromptEditor from "$ui/features/composer/PromptEditor.svelte";

afterEach(cleanup);

it("keeps composer undo and redo from also reaching the webview host", () => {
  const view = render(PromptEditor, {
    sessionId: "session", value: "original", commands: [], placeholder: "Message Pi",
    sendOnEnter: false, currentStreamingBehavior: "followUp", onchange: vi.fn(), onsubmit: vi.fn(), onpasteimages: vi.fn(),
  });
  const input = view.getByRole("textbox", { name: "Message Pi" });
  const editor = EditorView.findFromDOM(input)!;
  editor.dispatch({ changes: { from: editor.state.doc.length, insert: " edit" }, userEvent: "input" });

  // VS Code forwards bubbling undo/redo to the host even when defaultPrevented is true.
  const forwarded: string[] = [];
  const hostKeydown = (event: KeyboardEvent) => forwarded.push(event.key);
  const press = (key: string) => input.dispatchEvent(new KeyboardEvent("keydown", {
    key, ctrlKey: true, bubbles: true, cancelable: true,
  }));
  window.addEventListener("keydown", hostKeydown);
  try {
    press("z");
    expect(editor.state.doc.toString()).toBe("original");
    press("z"); // Empty history must not fall through to the host's older native edits.
    expect(editor.state.doc.toString()).toBe("original");
    press("y");
    expect(editor.state.doc.toString()).toBe("original edit");
    press("y");
    expect(editor.state.doc.toString()).toBe("original edit");
    press("s");
    expect(forwarded).toEqual(["s"]);
  } finally {
    window.removeEventListener("keydown", hostKeydown);
  }
});
