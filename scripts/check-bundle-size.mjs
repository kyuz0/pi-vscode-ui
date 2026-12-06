import { statSync } from "node:fs";
import { resolve } from "node:path";

import { root } from "./lib.mjs";

const budgets = new Map([
  ["apps/vscode/dist/extension/extension.cjs", 1_220_000], // Durable prompt/attachment checkpoints and pending-delivery recovery
  ["apps/vscode/dist/webview/webview.js", 900_000], // Existing conversation UI plus dependency-free voice capture and waveform
  ["apps/vscode/dist/webview/webview.css", 174_000], // Transcript menus; Svelte scope hash lengths vary with the build path
]);
let failed = false;
for (const [relative, budget] of budgets) {
  const size = statSync(resolve(root, relative)).size;
  console.log(`${relative}: ${(size / 1024).toFixed(1)} KiB / ${(budget / 1024).toFixed(1)} KiB`);
  if (size > budget) failed = true;
}
if (failed) throw new Error("A production bundle exceeded its size budget.");
