# AGENTS.md

FrostPi is a GUI for Pi (`pi-coding-agent`). It uses Pi's native RPC mode for conversation, tool output and session interaction; Pi remains responsible for agent execution, model requests and conversation files.

The project has two parts: a VS Code extension as the primary product, and a Desktop App maintained alongside it. Both use the application implementation in `apps/pi-client`. VS Code is the reference environment; Desktop adapts the required host services and adds its own outer UI. VS Code-only development must not require understanding, building or running Desktop.

## Start from the task

- Before implementing or preparing a contribution PR, read [CONTRIBUTING.md](CONTRIBUTING.md) for scope, ownership/code quality, impact and release-file rules; use [contribution-preflight](.agents/skills/contribution-preflight/SKILL.md) during implementation and before handoff.
- Find a feature's source and contract in [`.dev/docs/feature-map.md`](.dev/docs/feature-map.md).
- Use [`.dev/docs/index.md`](.dev/docs/index.md) for architecture, development, testing, UI and release guidance. Read the relevant topic and nearest module SPEC, not the entire documentation tree.
- Use [dual-maintenance](.agents/skills/dual-maintenance/SKILL.md) to choose source ownership, Desktop adaptation and focused verification.
- When writing or pruning documentation, use [write-module-spec](.agents/skills/write-module-spec/SKILL.md) to admit and place durable contracts, or [write-dev-doc](.agents/skills/write-dev-doc/SKILL.md) for cross-module engineering guidance.

## Tooling traps

- Run the affected package’s lint check after editing tests or fixtures and before longer test runs; see `.dev/docs/testing.md`. Keep the existing lint rules enabled.
- Install workspace dependencies from the repository root, not inside an app. Packages own local scripts; root scripts orchestrate them. See [development](.dev/docs/development.md).
- FrostPi setting definitions/defaults come from `apps/vscode/package.json`. After changing them, run `node apps/pi-client/scripts/generate-setting-defaults.mjs` and include the generated files; builds reject stale output. Native VS Code settings have a separate source.
- For readme, maintain `README.md` (GitHub repo), `README.zh-CN.md` (Chinese GitHub repo) and `apps/vscode/README.md` (VS Code Marketplace) in sync.
- For maintainer release work, change product versions only with `pnpm version:set <version>`; follow [release](.dev/docs/release.md) for packaging and publication.

## Hard boundaries

- HARD GATE — preserve user work and follow explicit user intent. Stopping or cancelling work, process failure, restart, navigation and retries must never silently discard user-authored prompts, queued or steering messages, unsaved edits or attachments. Keep interrupted and uncertain submissions recoverable; do not automatically resend uncertain input. Only an explicit user action naming the content to remove authorizes deletion. Tests must assert preservation through these boundaries, including in-flight submissions and concurrent edits. Weakening this contract, removing its regression coverage or bypassing its required checks requires the repository owner's specific approval; a general request to fix, merge or release is insufficient.
- HARD GATE — FrostPi product features must work independently of AI Sandbox Factory or any deployment manager. FrostPi owns the feature runtime and normal configuration. Deployment managers may configure supported settings or public interfaces, but must not supply a required recorder, broker, authentication service or other feature runtime. Keep deployment adapters separate, reuse existing module owners and keep integration points small; do not introduce a general extension framework for one feature. Verify the supported feature in standalone FrostPi without a deployment manager before claiming it works.
- Shared client runtime code (`apps/pi-client/src/core` and `src/host`) must not import VS Code, Electron or product entries. Host services go through the finite `src/host/clientHost.ts` interface so both products can consume the same application.
- `src/shared` contains serializable contracts and pure helpers, not Node/core/host runtime code. `src/ui` is browser-only: no Node, native host APIs or client backend imports. UI consumes projected models, never raw Pi events. Desktop renderer authority stays behind the finite application bridge.
- One `SessionRuntime` owns one Pi child. Do not globally serialize agent turns, intercept Pi file writes or inject `@file` contents; Pi owns execution and conversation persistence.
- Never break behaviors or user-authored extensions that work in Pi's native TUI. For runtime, queueing, command, or RPC changes, run [pi-parity-check](.agents/skills/pi-parity-check/SKILL.md): native parity justifies higher complexity; non-native additions must preserve native behavior and stay simple, or default to rejection. (Pure GUI ergonomics are exempt.)
- Proxy changes apply to new or explicitly restarted Pi processes. Never silently interrupt a running turn to apply them.
- Do not put prompts, responses, image bytes, credentials or unredacted proxy URLs in logs or diagnostics. Pi owns provider credentials; FrostPi must not introduce another provider credential store.

Keep durable documentation and the affected module contract current with the change. Put module-specific rules beside their code and cross-module guidance in `.dev/docs/`; do not grow local procedures back into this root file.
