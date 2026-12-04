export function auditFindings(report) {
  if (!report || typeof report.advisories !== "object" || !report.advisories ||
      Array.isArray(report.advisories) || !report.metadata ||
      !Number.isInteger(report.metadata.totalDependencies) || report.metadata.totalDependencies < 0) {
    throw new Error("Dependency audit did not return a complete advisory report.");
  }
  const findings = new Map();
  for (const advisory of Object.values(report.advisories)) {
    const { module_name: name, github_advisory_id: id, severity, title, url } = advisory;
    if (![name, id, severity, title, url].every((value) => typeof value === "string" && value) ||
        !Array.isArray(advisory.findings) || !advisory.findings.length) {
      throw new Error("Dependency audit returned an incomplete advisory.");
    }
    for (const finding of advisory.findings) {
      if (typeof finding.version !== "string" || !Array.isArray(finding.paths) || !finding.paths.length) {
        throw new Error(`Dependency audit omitted the version or paths for ${id}.`);
      }
      for (const path of finding.paths) {
        if (typeof path !== "string" || !path) throw new Error(`Dependency audit returned an invalid path for ${id}.`);
        const key = JSON.stringify([id, name, finding.version, path]);
        findings.set(key, { id, name, version: finding.version, path, severity, title, url });
      }
    }
  }
  return findings;
}

export function introducedFindings(base, head) {
  const previous = auditFindings(base);
  return [...auditFindings(head)].filter(([key]) => !previous.has(key)).map(([, finding]) => finding);
}
