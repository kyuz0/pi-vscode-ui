/** Read-only discovery. Speech results never enter Pi's chat model configuration. */
export type SpeechSource = "local" | "openrouter" | "huggingface" | "custom";

export function speechModels(data: unknown, source: SpeechSource): string[] {
  const rows = source === "huggingface" ? data : (data as { data?: unknown })?.data;
  if (!Array.isArray(rows)) throw new Error("The speech service returned no model list. Enter a model ID manually.");
  return [...new Set(rows.flatMap((row: unknown) => {
    if (!row || typeof row !== "object") return [];
    const model = row as { id?: unknown; capability?: string; capabilities?: { audio_asr?: boolean; transcription?: boolean }; architecture?: { output_modalities?: string[] }; inferenceProviderMapping?: { task?: string; status?: string }[] };
    if (typeof model.id !== "string" || !model.id.trim()) return [];
    const outputs = model.architecture?.output_modalities;
    const transcription = Array.isArray(outputs) && outputs.includes("transcription");
    const mapping = model.inferenceProviderMapping;
    const supported = source === "huggingface"
      ? Array.isArray(mapping) && mapping.some((item) => item && item.task === "automatic-speech-recognition" && item.status === "live")
      : source === "openrouter" ? transcription
      : model.capability === "audio_asr" || model.capabilities?.audio_asr === true || model.capabilities?.transcription === true || transcription;
    return supported ? [model.id] : [];
  }))].sort();
}

export async function discoverSpeechModels(source: SpeechSource, endpoint: string, signal?: AbortSignal): Promise<string[]> {
  let next: URL | undefined = new URL(source === "huggingface"
    ? "https://huggingface.co/api/models?pipeline_tag=automatic-speech-recognition&inference=warm&expand[]=inferenceProviderMapping&limit=100"
    : source === "openrouter" ? "https://openrouter.ai/api/v1/models?output_modalities=transcription"
    : `${endpoint.replace(/\/$/, "")}/models`);
  const models = new Set<string>();
  const visited = new Set<string>();
  while (next) {
    if (visited.has(next.href)) throw new Error("The speech catalogue repeated a pagination link. Enter a model ID manually or retry.");
    visited.add(next.href);
    const response: Response = await fetch(next, { redirect: "error", ...(signal ? { signal } : {}) });
    if (!response.ok) throw new Error(`Speech model discovery returned HTTP ${response.status}: ${await response.text()}. Enter a model ID manually or retry.`);
    for (const id of speechModels(await response.json(), source)) models.add(id);
    const link: string | undefined = source === "huggingface" ? response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/u)?.[1] : undefined;
    next = link ? new URL(link) : undefined;
    if (next && (next.origin !== "https://huggingface.co" || next.pathname !== "/api/models")) throw new Error("The speech catalogue returned an unexpected pagination destination. Enter a model ID manually.");
  }
  return [...models].sort();
}
