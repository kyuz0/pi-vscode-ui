<script lang="ts">
  import type { QueuedPromptAction } from "$shared/bridge/webviewToHost";
  import type { QueuedPromptView } from "$shared/model/conversationModel";

  let { prompt, index, count, streaming, controlsDisabled, update }: {
    prompt: QueuedPromptView;
    index: number;
    count: number;
    streaming: boolean;
    controlsDisabled: boolean;
    update: (action: QueuedPromptAction) => void;
  } = $props();

  function focusEdit(field: HTMLTextAreaElement, text: string): void {
    // Delayed Host echoes must not replace newer typing in an open editor.
    field.value = text;
    field.focus();
  }
</script>

{#if prompt.editing}
  <form class="pending-edit" onsubmit={(event) => {
    event.preventDefault();
    update({ kind: "edit", text: event.currentTarget.querySelector("textarea")!.value });
  }}>
    <textarea name="message" maxlength="100000" aria-label="Edit queued message" rows="2" use:focusEdit={prompt.editText ?? prompt.text}
      oninput={(event) => {
        update({ kind: "editDraft", text: event.currentTarget.value });
      }}
      onkeydown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          update({ kind: "cancelEdit" });
        }
      }}></textarea>
    <div class="pending-actions">
      <button type="button" onclick={() => update({ kind: "cancelEdit" })}>Cancel</button>
      <button type="submit" class="queue-primary"
        disabled={controlsDisabled || (!prompt.images.length && !(prompt.editText ?? prompt.text).trim())}>Save</button>
    </div>
  </form>
{:else}
  <div class="pending-actions">
    <button type="button" class="queue-primary" disabled={controlsDisabled}
      aria-label={streaming ? "Steer" : "Send now"}
      title={streaming ? "Steer the current run" : "Send this message now"}
      onclick={() => update({ kind: "steer" })}>
      {streaming ? "Steer" : "Send now"}
    </button>
    <button type="button" aria-label="Edit queued message" title="Edit queued message" disabled={controlsDisabled}
      onclick={() => update({ kind: "startEdit" })}>
      <span class="codicon codicon-edit" aria-hidden="true"></span>
    </button>
    {#if count > 1}
    <button type="button" aria-label="Move up" title="Move up" disabled={controlsDisabled || index === 0}
      onclick={() => update({ kind: "move", direction: "up" })}>
      <span class="codicon codicon-arrow-up" aria-hidden="true"></span>
    </button>
    <button type="button" aria-label="Move down" title="Move down" disabled={controlsDisabled || index === count - 1}
      onclick={() => update({ kind: "move", direction: "down" })}>
      <span class="codicon codicon-arrow-down" aria-hidden="true"></span>
    </button>
    {/if}
    <button type="button" aria-label="Remove queued message" title="Remove queued message" disabled={controlsDisabled}
      onclick={() => update({ kind: "remove" })}>
      <span class="codicon codicon-trash" aria-hidden="true"></span>
    </button>
  </div>
{/if}

<style>
.pending-actions button:focus-visible { outline: 1px solid var(--frost-link); outline-offset: -1px; }
.pending-actions { flex: none; flex-wrap: wrap; max-width: 100%; margin-left: auto; display: flex; justify-content: flex-end; gap: 1px; }
.pending-edit { width: 100%; display: grid; gap: 2px; padding: 3px 0; }
.pending-edit > textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 37px;
  resize: vertical;
  padding: 3px 5px;
  border: 1px solid var(--frost-border-soft);
  border-radius: 4px;
  background: var(--frost-bg);
  color: var(--frost-text);
  font: inherit;
}
.pending-actions button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  min-height: 26px;
  min-width: 26px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  color: var(--frost-muted);
  font: inherit;
}
.pending-actions button:hover:not(:disabled) { background: var(--frost-hover); color: var(--frost-text); }
.pending-actions button:disabled { opacity: .4; cursor: default; }
.pending-actions .queue-primary { color: var(--frost-link); padding: 0 8px; font-weight: 600; }
</style>
