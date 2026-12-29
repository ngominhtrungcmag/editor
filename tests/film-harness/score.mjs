export function scoreRun(rows) {
  const measured = rows.filter((row) => row.observed !== null);
  const count = measured.length;
  const pass = measured.filter((row) => row.observed === row.expected).length;
  const falseApprovals = measured.filter((row) => row.observed && !row.expected).length;
  const falseRejections = measured.filter((row) => !row.observed && row.expected).length;
  const sum = (key) => measured.some((row) => typeof row[key] === "number")
    ? measured.reduce((total, row) => total + (typeof row[key] === "number" ? row[key] : 0), 0)
    : null;
  return {
    fixtures: rows.length,
    measured: count,
    passRate: count ? pass / count : null,
    falseApprovals: count ? falseApprovals : null,
    falseRejections: count ? falseRejections : null,
    criticalDefectsDetected: count ? sum("criticalDefectsDetected") : null,
    repairSuccess: count && sum("repairSuccess") !== null ? sum("repairSuccess") / count : null,
    iterations: count ? sum("iterations") : null,
    tokens: count ? sum("tokens") : null,
    renderTimeMs: count ? sum("renderTimeMs") : null,
    totalTimeMs: count ? sum("totalTimeMs") : null,
    humanInterventions: count ? sum("humanInterventions") : null,
    continuityDefects: count ? sum("continuityDefects") : null,
    regressions: count ? sum("regressions") : null,
  };
}

export function agreement(labels, predictions) {
  if (!labels.length || labels.length !== predictions.length) return null;
  return labels.reduce((total, label, index) => total + (label === predictions[index] ? 1 : 0), 0) / labels.length;
}
