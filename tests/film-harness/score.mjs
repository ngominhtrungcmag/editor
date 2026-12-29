// SPDX-License-Identifier: MPL-2.0

export function matchesDefect(truth, gates) {
  return gates.some(gate => {
    if (gate.gate !== truth.gate || gate.status !== (truth.status ?? "FAIL")) return false;
    if (gate.shotId && gate.shotId !== truth.shot) return false;
    return gate.defects?.some(defect => {
      if (truth.defect) return defect.id?.startsWith(truth.defect);
      if (truth.check) return defect.id === `check:${truth.check}` || defect.requirementId === truth.check;
      const id = truth.continuity ?? truth.requirement;
      return [id, `shot:${id}`, `continuity:${id}`].includes(defect.requirementId);
    });
  });
}

export function scoreRun(rows) {
  const measured = rows.filter(row => typeof row.observed === "boolean");
  const count = measured.length;
  const passed = measured.filter(row => row.observed === row.expected && row.matched !== false).length;
  const values = key => rows.map(row => row[key]).filter(Number.isFinite);
  function sum(key) {
    const numbers = values(key);
    return numbers.length ? numbers.reduce((total, value) => total + value, 0) : null;
  }
  const repairs = values("repairSuccess");
  return {
    rows: rows.length,
    measuredRows: count,
    errors: rows.length - count,
    passRate: count ? passed / count : null,
    falseApprovals: count ? measured.filter(row => row.observed && !row.expected).length : null,
    falseRejections: count ? measured.filter(row => !row.observed && row.expected).length : null,
    criticalDefectsDetected: sum("criticalDefectsDetected"),
    repairSuccess: repairs.length ? sum("repairSuccess") / repairs.length : null,
    iterations: sum("iterations"),
    tokens: sum("tokens"),
    renderTimeMs: sum("renderTimeMs"),
    totalTimeMs: sum("totalTimeMs"),
    humanInterventions: sum("humanInterventions"),
    continuityDefects: sum("continuityDefects"),
    regressions: sum("regressions"),
  };
}

export function agreement(labels, rows) {
  let pairs = 0;
  let matches = 0;
  for (const label of labels) {
    if (typeof label.approved !== "boolean") throw new Error("Labels need a boolean approved value");
    const row = rows.find(item => item.fixture === label.fixture && item.variant === label.variant);
    if (typeof row?.observed !== "boolean") continue;
    pairs++;
    if (row.observed === label.approved) matches++;
  }
  return { pairs, rate: pairs ? matches / pairs : null };
}

export function report(rows, arm, labels) {
  const metrics = scoreRun(rows);
  const byFixture = Object.fromEntries(Object.entries(Object.groupBy(rows, row => row.fixture))
    .map(([fixture, group]) => [fixture, scoreRun(group)]));
  const columns = Object.keys(metrics);
  const table = [
    ["Fixture", ...columns],
    ["---", ...columns.map(() => "---:")],
    ...Object.entries({ ...byFixture, Total: metrics }).map(([name, values]) => [name, ...columns.map(key => {
      const value = values[key];
      return value === null ? "null" : Number(value.toFixed(3));
    })]),
  ];
  const markdown = table.map(cells => `| ${cells.join(" | ")} |`).join("\n");
  const exitCode = metrics.errors || !metrics.rows ? 2 : metrics.passRate === 1 ? 0 : 1;
  return { arm, metrics, byFixture, rows, markdown, calibration: agreement(labels, rows), exitCode };
}
