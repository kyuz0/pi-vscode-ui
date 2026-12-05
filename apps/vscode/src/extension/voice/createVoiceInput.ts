import { frostPiSettingDefinitions } from "@frostime/pi-client/shared/configuration/frostPiSettingDefinitions.generated";
import { homedir } from "node:os";
import { resolvePiAgentDirectory } from "@frostime/pi-client/core/_shared/pi-settings/loadPiSettings";
import * as vscode from "vscode";
import { TranscriptionClient } from "@frostime/pi-client/host/voice/TranscriptionClient";

export function createVoiceInput(): TranscriptionClient {
  return new TranscriptionClient(() => {
    const config = vscode.workspace.getConfiguration("frostpi.voiceInput");
    // Audio destinations are user choices, never instructions from a repository.
    const value = (key: string) => config.inspect<string>(key)?.globalValue?.trim() ?? "";
    const number = (key: "maxRecordingSeconds") => config.inspect<number>(key)?.globalValue ?? frostPiSettingDefinitions[`frostpi.voiceInput.${key}`].default;
    const provider = value("provider");
    return { provider: provider === "openrouter" || provider === "huggingface" ? provider : "custom", maxRecordingSeconds: number("maxRecordingSeconds"), endpoint: value("endpoint"), model: value("model"), language: value("language") };
  }, () => {
    const environment = { ...process.env };
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || homedir();
    return { environment, agentDirectory: resolvePiAgentDirectory(cwd, environment) };
  });
}
