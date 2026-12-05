<script lang="ts">
  let { level, limitSeconds }: { level: number | undefined; limitSeconds: number } = $props();
  // Thirty-two columns show the most recent 3.2 seconds, sampled every 100 ms.
  let samples = $state<number[]>(Array.from({ length: 32 }, () => 0));
  let seconds = $state(0);
  $effect(() => {
    const started = performance.now();
    const timer = setInterval(() => {
      samples = [...samples.slice(1), level ?? 0];
      seconds = Math.floor((performance.now() - started) / 1000);
    }, 100);
    return () => clearInterval(timer);
  });
</script>

<span class="waveform" role="meter" aria-label="Microphone audio level" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round((level ?? 0) * 100)} aria-valuetext={level === undefined ? "Audio level unavailable" : undefined} title={level === undefined ? "Recording; audio level unavailable" : "Recording microphone audio"}>
  <svg viewBox="0 0 128 20" preserveAspectRatio="none" aria-hidden="true">
    {#each samples as sample, index (index)}
      <rect x={index * 4} y={10 - Math.max(2, sample * 18) / 2} width="2" height={Math.max(2, sample * 18)} rx="1" />
    {/each}
  </svg>
</span>
<span class="duration" role="timer" aria-label="Recording duration" title="Elapsed time / recording limit">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} / {Math.floor(limitSeconds / 60)}:{String(limitSeconds % 60).padStart(2, "0")}</span>
<span class="announcement" role="status">Recording audio</span>

<style>
  .waveform { flex: 1; min-width: 0; height: 20px; color: var(--frost-text); }
  svg { display: block; width: 100%; height: 100%; fill: currentColor; }
  .duration { color: var(--frost-muted); font-size: var(--font-size-ui); font-variant-numeric: tabular-nums; }
  .announcement { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
