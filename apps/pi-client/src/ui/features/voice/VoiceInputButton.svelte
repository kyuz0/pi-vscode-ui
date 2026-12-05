<script lang="ts">
  import { tick } from "svelte";
  import type { DraftAuthority } from "../composer/composerDraftSync";
  import { presentationStore, showToast } from "../../state/sessionViewStore.svelte";
  import { voiceDrafts, startVoiceInput, cancelVoiceInput, stopVoiceInput, insertVoiceInput, retryVoiceInput } from "./voiceInputClient";
  import VoiceWaveform from "./VoiceWaveform.svelte";
  let { sessionId, authority, disabled }: { sessionId: string; authority: DraftAuthority; disabled: boolean } = $props();
  const draft = $derived($voiceDrafts[sessionId]);
  let controls: HTMLDivElement | undefined = $state();
  $effect.pre(() => {
    draft?.state;
    const focused = document.activeElement;
    if (!controls?.contains(focused)) return;
    void tick().then(() => {
      if (!controls?.isConnected || focused?.isConnected || document.activeElement !== document.body) return;
      controls.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    });
  });
</script>

{#if $presentationStore.voiceInput || draft}
<div class="voice-controls" class:active={Boolean(draft)} bind:this={controls}>
{#if draft}
    {#if draft.state === "recording"}
      <VoiceWaveform level={draft.audioLevel} limitSeconds={draft.maxRecordingSeconds} />
    {:else if draft.state !== "ready" && draft.state !== "failed"}
      <span class="voice-status" role="status"><span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>{draft.state === "starting" ? "Microphone…" : "Transcribing…"}</span>
    {/if}
    {#if draft.state === "failed"}
      <button class="voice-insert" aria-label="Retry transcription" title="Retry the captured recording" {disabled} onclick={() => retryVoiceInput(sessionId)}>Retry transcription</button>
      <button class="icon-button" aria-label="Show transcription error" title="Show transcription error" onclick={() => showToast("error", draft?.error ?? "Voice transcription returned no result.")}><span class="codicon codicon-info"></span></button>
    {/if}
    {#if draft.state === "ready"}
      <button class="voice-insert" title="Insert transcript into this chat" aria-label="Insert transcript into this chat" {disabled} onclick={() => insertVoiceInput(sessionId, authority)}>Insert transcript</button>
    {/if}
    <button class="icon-button" aria-label={draft.state === "ready" ? "Discard transcript" : draft.state === "failed" ? "Discard recording" : "Cancel voice input"} title={draft.state === "ready" ? "Discard transcript" : draft.state === "failed" ? "Discard recording" : "Cancel voice input"} onclick={() => cancelVoiceInput(sessionId)}><span class="codicon codicon-close"></span></button>
    {#if draft.state === "recording"}
      <button class="icon-button" aria-label="Stop recording and transcribe" title="Stop recording and transcribe" onclick={() => stopVoiceInput(sessionId)}><span class="codicon codicon-check"></span></button>
    {/if}
{:else}
  <button class="icon-button" title="Voice input" aria-label="Voice input" {disabled} onclick={() => startVoiceInput(sessionId, authority)}><span class="codicon codicon-mic"></span></button>
{/if}
</div>
{/if}

<style>
  .voice-controls { min-width: 0; display: flex; align-items: center; gap: 6px; }
  .voice-controls.active { flex: 1; }
  .voice-status { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; color: var(--frost-muted); font-size: var(--font-size-ui); }
  .voice-insert { margin-right: auto; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 4px; padding: 4px 8px; cursor: pointer; }
</style>
