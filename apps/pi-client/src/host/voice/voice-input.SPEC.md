# Host voice input

The optional `VoiceInputService` owns transcription destinations and
credentials. The browser receives availability and the recording duration,
sends transient audio through the existing session-authorized bridge, and
receives text or an actionable diagnostic. It cannot supply a destination,
provider, model or authorization header.

## Configuration and authentication

The VS Code adapter reads machine-level user values. Workspace overrides cannot
change the service, endpoint, model, language or recording duration.

- `custom` uses the configured HTTP(S) API base and attaches no Pi credential.
  This supports a local service or an independently operated inference gateway.
- `openrouter` and `huggingface` use fixed official HTTPS transcription URLs.
  Only the selected provider's Pi-owned credential is resolved on the host,
  through `provider-usage`. There is no additional store, SDK dependency or
  credential-command execution. Redirects are refused. Credential echoes are
  removed from HTTP, transport and interrupted-response diagnostics.

Requests use multipart `file`, `model`, `response_format=json` and optional
`language`. Successful responses require a non-empty JSON `text` string.
Failure preserves the status and underlying service diagnostic. Cancellation
uses the owning bridge request's signal. Retry is a new, explicit request with
the retained audio; the client does not silently repeat a potentially paid call.

## Discovery

Discovery reads one selected local port or a provider's public speech catalogue.
Hugging Face pagination stays on its public model API. These requests never use
Pi credentials. Only explicit speech capability is offered as a discovered
model; missing metadata leaves manual model entry available. No speech result
is registered as a Pi chat model and discovery does not start a Pi session.

The native configuration command collects the complete selection before saving.
Cancellation preserves existing settings. An unavailable catalogue preserves
manual setup; cancelling discovery ends the command.

The implementation has no Factory dependency. Factory may configure custom mode
with its existing credential companion; other deployments can use their own
service or the direct hosted modes.
