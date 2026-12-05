import * as vscode from "vscode";
import { discoverSpeechModels, type SpeechSource } from "@frostime/pi-client/host/voice/speechCatalogue";
import { SPEECH_ENDPOINTS, transcriptionUrl } from "@frostime/pi-client/host/voice/voiceInput";

/** Native command; discovery does not start a Pi session or write chat models. */
export async function configureVoiceInput(): Promise<void> {
  const choice = await vscode.window.showQuickPick([
    { label: "Local speech server", source: "local" as const },
    { label: "OpenRouter", source: "openrouter" as const },
    { label: "Hugging Face", source: "huggingface" as const },
    { label: "Manual endpoint", source: "custom" as const },
    { label: "Turn off voice input", source: "off" as const },
  ], { title: "Voice input: speech service", placeHolder: "Hosted services use the credentials saved in Pi." });
  if (!choice) return;
  const config = vscode.workspace.getConfiguration("frostpi.voiceInput");
  if (choice.source === "off") {
    await config.update("model", "", vscode.ConfigurationTarget.Global);
    return;
  }
  const source: SpeechSource = choice.source;
  let endpoint: string;
  if (source === "local") {
    const port = await vscode.window.showInputBox({ title: "Local speech server port", value: "8081", validateInput: (value) => /^\d+$/u.test(value) && Number(value) >= 1 && Number(value) <= 65535 ? undefined : "Enter a TCP port from 1 to 65535." });
    if (!port) return;
    endpoint = `http://127.0.0.1:${Number(port)}/v1`;
  } else if (source === "custom") {
    const value = await vscode.window.showInputBox({ title: "Transcription API base URL", prompt: "For example http://localhost:8081/v1. No saved Pi key is attached.", validateInput: (text) => { try { transcriptionUrl(text); return undefined; } catch (error) { return (error as Error).message; } } });
    if (!value) return;
    endpoint = value.trim();
  } else endpoint = SPEECH_ENDPOINTS[source];
  let models: string[] | undefined = [];
  if (source !== "custom") {
    try { models = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Finding speech models", cancellable: true }, async (_progress, token) => {
      const controller = new AbortController();
      const subscription = token.onCancellationRequested(() => controller.abort());
      if (token.isCancellationRequested) controller.abort();
      try { return await discoverSpeechModels(source, endpoint, controller.signal); }
      catch (error) { if (controller.signal.aborted) return undefined; throw error; }
      finally { subscription.dispose(); }
    }); } catch (error) { await vscode.window.showWarningMessage(`Speech model discovery: ${(error as Error).message}`); }
  }
  if (!models) return;
  const picked = models.length ? await vscode.window.showQuickPick([...models, "Enter model ID…"], { title: "Voice input: speech model" }) : "Enter model ID…";
  if (!picked) return;
  const model = picked === "Enter model ID…" ? await vscode.window.showInputBox({ title: "Speech-to-text model ID", prompt: "Use the model ID advertised by your speech service." }) : picked;
  if (!model?.trim()) return;
  await config.update("endpoint", endpoint, vscode.ConfigurationTarget.Global);
  await config.update("model", model.trim(), vscode.ConfigurationTarget.Global);
  await config.update("provider", source === "local" ? "custom" : source, vscode.ConfigurationTarget.Global);
  await vscode.window.showInformationMessage(`Voice input configured with ${model.trim()}. Your recordings are sent to the selected speech service.`);
}
