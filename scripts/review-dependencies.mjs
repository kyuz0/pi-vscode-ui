import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditFindings, introducedFindings } from "./dependency-audit.mjs";

const revisions = process.argv.slice(2);
if (revisions.length !== 2 || !revisions.every((value) => /^[a-f0-9]{40}$/.test(value))) {
  throw new Error("Usage: node scripts/review-dependencies.mjs BASE_SHA HEAD_SHA (full commit SHAs)");
}

async function capture(command, args, options = {}) {
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  const stdout = [], stderr = [];
  child.stdout.on("data", (chunk) => stdout.push(chunk));
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  const status = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return { status, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") };
}

async function audit(revision) {
  const directory = mkdtempSync(join(tmpdir(), "frostpi-dependency-audit-"));
  try {
    const lock = await capture("git", ["show", `${revision}:pnpm-lock.yaml`]);
    if (lock.status !== 0) throw new Error(`Cannot read dependency lock at ${revision}: ${lock.stderr}`);
    writeFileSync(join(directory, "pnpm-lock.yaml"), lock.stdout);
    // Audit the entire lock, without installing packages or loading PR hooks,
    // audit exclusions, registry configuration or package-manager overrides.
    writeFileSync(join(directory, "package.json"), '{"name":"dependency-review","private":true}\n');
    writeFileSync(join(directory, "pnpm-workspace.yaml"), "packages: []\n");
    const result = await capture("pnpm", ["audit", "--json", "--audit-level", "info", "--ignore-registry-errors=false", "--registry=https://registry.npmjs.org"], {
      cwd: directory,
      env: { ...process.env, NPM_CONFIG_USERCONFIG: "/dev/null" },
    });
    let report;
    try { report = JSON.parse(result.stdout); }
    catch { throw new Error(`Dependency audit at ${revision} returned unreadable output (exit ${result.status}): ${result.stderr || result.stdout}`); }
    if (![0, 1].includes(result.status) || report.error) {
      throw new Error(`Dependency audit at ${revision} failed (exit ${result.status}): ${JSON.stringify(report.error ?? report)} ${result.stderr}`);
    }
    auditFindings(report);
    if ((result.status === 1) !== (Object.keys(report.advisories).length > 0)) {
      throw new Error(`Dependency audit at ${revision} returned inconsistent findings (exit ${result.status}).`);
    }
    console.log(`${revision}: scanned ${report.metadata.totalDependencies} locked dependencies; ${Object.keys(report.advisories).length} advisories.`);
    return report;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const base = await audit(revisions[0]);
const head = await audit(revisions[1]);
const introduced = introducedFindings(base, head);
for (const finding of introduced) {
  console.error(`${finding.severity}: ${finding.name}@${finding.version}: ${finding.title}\n${finding.path}\n${finding.url}`);
}
if (introduced.length) {
  throw new Error(`Dependency review found ${introduced.length} newly vulnerable dependency paths. Update the affected dependencies before merging.`);
}
console.log("No newly vulnerable dependency paths. Existing base advisories remain included in the scan counts above.");
