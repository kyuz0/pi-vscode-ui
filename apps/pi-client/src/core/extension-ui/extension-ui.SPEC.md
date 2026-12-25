---
title: Pi Extension UI Contract
description: Blocking response authority, private Question trust boundary, and unsupported custom TUI red lines.
scope:
  - apps/pi-client/src/core/extension-ui/**
  - apps/pi-client/src/core/question-tool/**
  - apps/pi-client/src/shared/question-tool/**
  - apps/pi-client/src/ui/features/extension-ui/**
  - apps/pi-client/src/ui/features/question-tool/**
updated: 2026-12-10
---

# Pi Extension UI Contract

## Blocking methods

- **Single-response ownership (`ExtensionUiCoordinator`):** Pending `select`, `confirm`, `input`, and `editor` cards belong strictly to the emitting Session and are keyed by RPC request id. Cards cannot migrate between Sessions, produce at most one `extension_ui_response`, cannot be answered after removal, and are never auto-confirmed.
- **Timeout vs termination asymmetry:** When Pi supplies a timeout, Pi owns the default resolution—FrostPi removes the expired card and sends **no** late cancellation or value. Stopping, closing, or aborting a Session must explicitly send `{ cancelled: true }` for each pending blocking request before terminating the child. See the deferred RPIV exception below.

Long titles use the standard disclosure. Expanding a title keeps the current response and never answers the request.

When a select uniquely matches a running `ask_user_question` call, its choices use separate, start-aligned rows with a label and description. A recommendation written at the end of the first option's label appears as a tag. Selecting any row returns the original RPC value.

## Private Question trust boundary

- **Strict promotion gate (`QuestionToolExtensionBridge`):** An `input` request is promoted to Question UI **only** after versioned marker, per-runtime random token, request-file path/identity, byte limit, and schema all validate. Any other `input` stays a standard card.
- **Single pending owner:** Question requests share `ExtensionUiCoordinator`'s pending lifecycle and cancel/abort/stop/close path; do not introduce a second pending-response owner, response file, watcher, or polling loop. A Pi restart cancels pending requests and recreates the per-runtime temporary directory.

A Webview remount restores Host-owned pending requests but not unsubmitted drafts. A Pi process restart cancels pending requests and creates a new token and temporary directory. Configuration changes never interrupt a running process; session state exposes when restart is required.

## Deferred RPIV questionnaires

**Answer when ready** remains available after stopping a turn. RPIV saves the
question in the active Pi session and reopens it on restart. The host accepts
the deferred marker only with the matching extension status event and replaces
the old dialog with the fresh RPC request. The status applies to one dialog
and expires on abort. On close the host drops that deferred dialog without
sending a cancellation that would discard the saved question.

Keep the RPIV wire format in `matchQuestionSelect.ts` and the rich choices in
`QuestionChoices.svelte`. Unmatched options remain plain RPC strings. Both
paths send the original option back to Pi. Long prompts and the read-only
session context inspector use the upstream implementations.

## Session-local output & unsupported TUI

- **Originating-session binding:** Non-blocking output (`set_editor_text`, statuses, widgets, notices) binds to the emitting Session, never whichever Session is foreground. Notices are live projection only, never persisted conversation entries.
- **No custom TUI emulation:** Never emulate arbitrary custom TUI components, custom headers/footers/editors, raw terminal input listeners, or theme APIs; ignore unknown structured methods instead of rendering arbitrary JSON so extensions cannot execute presentation code in the Webview.

## Fire-and-forget methods

- `notify` appends a sanitized notice, including its severity, to the emitting session's conversation timeline. During an active turn it appears where first observed among turn activities; while idle it remains a session-level timeline item. Notices remain in the live projection but are not persisted across session rehydration or process restart.
- `setStatus` upserts/deletes keyed status text.
- `setWidget` upserts/deletes keyed line widgets above or below the composer.
- The `subagent-async` widget displays pi-subagents' version 1 status snapshot as worker names and states. Nested workers appear beneath their parent. Empty snapshots clear the widget, and unsupported snapshots show a short status message.
- `setTitle` changes the owning session title.
- `set_editor_text` updates the active session composer; for an inactive session, the host retains the latest text until that session becomes active.

## Background worker transcripts

The pi-subagents status widget projects worker names, states, and elapsed times.
An inspectable background worker can open a read-only transcript in the parent
session. FrostPi requests recent recorded activity through the registered
`subagents-inspect-rpc` command. The host accepts only run and child identifiers
from the current session’s status widget and correlates each reply. Transcript
text is displayed literally. The viewer refreshes while the worker runs and
leaves approval requests in the parent chat.

**Stop workers…** opens Pi’s stop picker for the current session when the
subagent package exposes it. Pi confirms the selected worker or group before
stopping it. **Stop turn** interrupts the parent’s current turn and leaves
detached background workers available in the list.

## Unsupported UI

Arbitrary custom TUI components, custom headers/footers/editors, raw terminal input listeners, and theme APIs are not emulated. Unknown structured methods are ignored rather than rendered from arbitrary JSON. This boundary prevents FrostPi from becoming a terminal UI runtime or executing extension-provided presentation code in the Webview.

The `psf-scheduled-tasks` widget projects a version 1 JSON snapshot of the emitting session into an expandable, read-only task list when the session has tasks. Names, IDs, timing and state are text. Pi owns scheduling and mutations.
