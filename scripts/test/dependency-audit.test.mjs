import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { auditFindings, introducedFindings } from "../dependency-audit.mjs";

function report(version = "1.0.0", path = ".>example") {
  return {
    metadata: { totalDependencies: 1 },
    advisories: {
      1: { module_name: "example", github_advisory_id: "GHSA-example", severity: "low", title: "Example vulnerability", url: "https://github.com/advisories/GHSA-example", findings: [{ version, paths: [path] }] },
    },
  };
}
const clean = { metadata: { totalDependencies: 0 }, advisories: {} };

test("review preserves baseline findings and detects a newly vulnerable version or path", () => {
  assert.deepEqual(introducedFindings(report(), report()), []);
  assert.deepEqual(introducedFindings(report(), clean), []);
  assert.equal(introducedFindings(clean, report()).length, 1);
  assert.equal(introducedFindings(report(), report("1.0.1")).length, 1);
  assert.equal(introducedFindings(report(), report("1.0.0", "apps__desktop>example")).length, 1);
});

test("incomplete audit responses cannot pass as clean", () => {
  for (const invalid of [null, {}, { error: "registry unavailable" }, { advisories: {} }, { metadata: { totalDependencies: 0 }, advisories: [] }, { metadata: { totalDependencies: -1 }, advisories: {} }, { ...report(), advisories: { 1: {} } }]) {
    assert.throws(() => auditFindings(invalid), /Dependency audit/);
  }
  const missingPaths = report();
  missingPaths.advisories[1].findings[0].paths = [];
  assert.throws(() => auditFindings(missingPaths), /version or paths/);
});

test("the command preserves registry errors and rejects unreadable or inconsistent audit output", { skip: process.platform === "win32" }, () => {
  const directory = mkdtempSync(join(tmpdir(), "frostpi-audit-command-"));
  try {
    const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    for (const [output, status, expected] of [
      [JSON.stringify({ error: { code: "ECONNRESET", message: "registry connection reset" } }), 1, /ECONNRESET.*registry connection reset/],
      ["{broken", 1, /unreadable output \(exit 1\)/],
      [JSON.stringify(clean), 1, /inconsistent findings \(exit 1\)/],
      [JSON.stringify(clean), 0, /No newly vulnerable dependency paths/],
    ]) {
      writeFileSync(join(directory, "pnpm"), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(output)}); process.exitCode = ${status};\n`, { mode: 0o755 });
      const result = spawnSync(process.execPath, [fileURLToPath(new URL("../review-dependencies.mjs", import.meta.url)), revision, revision], {
        encoding: "utf8", env: { ...process.env, PATH: `${directory}${delimiter}${process.env.PATH}` },
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, status === 0 ? 0 : 1, result.stderr);
      assert.match(result.stdout + result.stderr, expected);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
