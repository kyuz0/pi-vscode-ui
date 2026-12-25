<script lang="ts">
  import type { PendingStandardExtensionUiView } from "$shared/model/extensionUiModel";

  let { request, submitValue }: {
    request: PendingStandardExtensionUiView;
    submitValue: (value: string) => void;
  } = $props();

  const question = $derived(request.questionSelect);
  const options = $derived(request.options ?? []);
  const listedOptions = $derived(question ? options.slice(0, -1) : options);
  const custom = $derived(question ? options.at(-1) : undefined);
  const hasChoices = $derived(Boolean(question));
</script>

<div class="extension-select-options" class:choice-list={hasChoices} role="group" aria-label="Choices">
  {#each listedOptions as option, index (index)}
    {@const choice = question?.choices[index]}
    <button type="button"
      aria-labelledby={choice ? `extension-ui-label-${request.id}-${index}` : undefined}
      aria-describedby={choice?.description ? `extension-ui-choice-${request.id}-${index}` : undefined}
      onclick={() => submitValue(option)}>
      {#if choice}
        <span class="choice-copy">
          <span class="choice-heading" id={`extension-ui-label-${request.id}-${index}`}>
            <strong>{choice.label}</strong>
            {#if choice.recommended}<span class="choice-recommendation">Recommended</span>{/if}
          </span>
          {#if choice.description}
            <span class="choice-description" id={`extension-ui-choice-${request.id}-${index}`}>{choice.description}</span>
          {/if}
        </span>
        <span class="choice-number" aria-hidden="true">{index + 1}</span>
      {:else}
        <span class="opaque-choice">{option}</span>
      {/if}
    </button>
  {/each}
</div>
{#if custom !== undefined}
  <div class="extension-select-options choice-list custom-answer">
    <button type="button" onclick={() => submitValue(custom)}>
      {question?.customLabel}
      <span class="codicon codicon-edit" aria-hidden="true"></span>
    </button>
  </div>
{/if}

<style>
.extension-select-options button {
  padding: 4px 9px;
  border: 1px solid var(--frost-border);
  border-radius: 5px;
  background: var(--frost-secondary-bg);
  cursor: pointer;
  font-size: var(--font-size-detail);
  max-width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}
.extension-select-options button:hover { background: var(--frost-secondary-hover); }
.extension-select-options button:focus-visible { outline: 1px solid var(--frost-focus); outline-offset: -2px; }
.extension-select-options { flex: 0 0 auto; display: flex; flex-wrap: wrap; gap: 6px; max-height: min(17vh, 150px); overflow-y: auto; margin-top: 9px; }
.extension-select-options.choice-list {
  display: grid;
  flex: 1 1 auto;
  min-height: 48px;
  max-height: min(38vh, 340px);
  align-content: start;
}
.choice-list > button {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  text-align: start;
  color: var(--frost-text);
  font-size: var(--font-size-ui);
  line-height: 1.4;
}
.choice-list.custom-answer { flex: 0 0 auto; min-height: 0; margin-top: 6px; }
.custom-answer > button { background: transparent; color: var(--frost-muted); }
.custom-answer > button:hover { background: var(--frost-secondary-hover); }
.choice-copy { min-width: 0; }
.choice-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 6px; }
.choice-heading strong { font-weight: 600; white-space: pre-wrap; }
.choice-description { display: block; margin-top: 3px; color: var(--frost-muted); font-size: var(--font-size-compact); white-space: pre-wrap; }
.opaque-choice { white-space: pre-wrap; }
.choice-number { flex: none; color: var(--frost-muted); font-size: var(--font-size-detail); }
.choice-recommendation {
  padding: 0 5px;
  border: 1px solid color-mix(in srgb, var(--frost-link) 55%, var(--frost-border));
  border-radius: 4px;
  background: color-mix(in srgb, var(--frost-link) 12%, var(--frost-secondary-bg));
  color: var(--frost-link);
  font-size: var(--font-size-detail);
  font-weight: 600;
}
</style>
