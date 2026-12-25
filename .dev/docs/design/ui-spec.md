---
title: UI Design Specification
description: Cross-feature layout, stylesheet ownership, user-owned state, and motion red lines.
scope:
  - apps/pi-client/src/ui/**
  - apps/desktop/src/renderer/**
updated: 2026-12-10
---

# UI Design Specification

Governs only rules that span shared UI features across both products. Presentation/bridge authority belongs to `apps/pi-client/src/shared/bridge/webview-bridge.SPEC.md`; Desktop outer-shell rules belong to `apps/desktop/SPEC.md`; single-component constraints live in local `[SPEC]` comments.

## Layout & theming

- **280px width & theme floor:** Shared UI must remain usable down to 280px width and across VS Code light, dark, and high-contrast themes. Controls may wrap or relocate, never require horizontal scrolling.
- **Shared theme vocabulary:** Use semantic FrostPi variables mapped from `--vscode-*`, existing font settings, and Codicons. Do not rename theme vocabulary, duplicate shared styles per product, or rely on VS Code Workbench internals (unsupported API).

## Stylesheet ownership

- **Scoped by default:** Component-private chrome belongs in that Svelte component's scoped style; never append a single-feature rule to a global sheet merely because one exists.
- **Single global entry (`apps/pi-client/src/ui/styles/`):** Keep shared primitives/tokens, cross-tree shell selectors, generated Markdown styles, and `body`-mounted surfaces (such as CodeMirror tooltips) in `apps/pi-client/src/ui/styles/` consumed through one common entry by both products—never maintain parallel import lists.

- **Separate shared responsibilities:** `tokens.css` declares shared variables; `shell.css`, `primitives.css` and `conversation.css` own the cross-component rules for shell layout, reusable controls and transcript chrome. New private rules belong to the owning component rather than these sheets.
- **Host owns the Codicon map:** VS Code loads the built-in glyph subset from `apps/vscode/src/webview/webviewCodicons.css`; add a mapping from the pinned Codicon release when using a new `codicon-*` class there. Desktop keeps the full upstream map because user-defined labels can reference arbitrary `$(icon)` names.

## User-owned state & motion

## User-owned interaction state

Disclosure, form input and conversation scroll position belong to the user. Live content and scalar status updates must not reopen collapsed sections, discard unfinished input or reset those choices. On initial display, Session switch or a new turn, the conversation may follow output; once the user scrolls away, preserve the viewport and offer a jump-to-latest action. A stats refresh is not a new conversation item.

Keep the transcript scroller focusable by mouse without adding a Tab stop. Some VS Code webview hosts restore the last focused control before an editing command when the document body has focus; returning focus to Composer would clear the transcript selection. Hidden code-block and message actions must not intercept pointer events; hover or keyboard focus reveals them and restores pointer interaction.

An explicit annotation review may temporarily replace conversation/Composer, but remains presentation-local and produces an editable draft rather than another persisted conversation. Required extension input must remain reachable. Reviews may survive Session switches inside that document without being transferred between Sidebar and Session Tab presentations; the annotation and bridge SPECs own the details.

Collapsing or hiding an input panel does not cancel its Host-owned request. Keep the request bound to its Session and retain a visible route to required input. Do not auto-confirm it or answer through whichever Pi became foreground later.

Turn folding has two settings with one job each, in every phase of a turn. `collapseTurnTrace` folds tool calls, reasoning, interim replies and notices before a finished turn's final reply into one summary, because the model treats only its last reply as its answer; the summary at the top and a Reply line just above the final reply toggle it, so a reader at the end of a long turn need not scroll up. `collapseRunningTurnTrace` (the Focus View) folds each run of consecutive tool calls and reasoning into one row wherever the run shows: in a running turn, in a finished one, and inside an opened summary. Tool calls with images stay visible outside the summary and separate adjacent runs. Replies, notices and structural markers stay visible in order, and a lone step stays its own row; with the setting off, every step is its own row in all three places. A summary that holds nothing but one run shows its steps directly when opened, because a row inside it would only repeat the summary. A folded run names what it did, or what it is doing now, and shows activity while a step is in progress. Opening a run is the user's choice and holds while more steps arrive and when the turn ends. A collapsed reasoning row shows one plain-text line of its content, the newest while thinking and the first afterwards, and an opened one stays open when its run folds.

## Accessibility

Actions must be keyboard reachable, with visible focus and accessible names for icon-only controls. Status must not rely only on color. Expose transient status through appropriate live text, and keep blocking requests in a meaningful document order with reachable actions.

Maintain contrast across supported themes. An indefinite wait must always show activity feedback: do not remove a loading animation because the system requests reduced motion, which leaves the interface looking frozen. Prefer small, low-stimulation motion over animating large content regions, and keep navigation transitions brief.

Read the feature's code and local SPEC comments or adjacent feature SPEC for detailed interaction rules. A separate Markdown SPEC is not required when the constraint already lives beside the implementation. Do not duplicate those contracts or their CSS constants in this global guide.
- **Preserve user state across live updates:** Streaming content and scalar status refreshes must not reopen collapsed sections, discard unfinished input, or pull the viewport back once the user scrolls away (follow output only on initial display, Session switch, or a new turn).
- **Keep indefinite-wait activity under reduced motion:** Never remove loading indicators when `prefers-reduced-motion` is enabled—an indefinite wait without visible motion makes the interface look frozen.
