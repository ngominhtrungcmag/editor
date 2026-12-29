// SPDX-License-Identifier: MPL-2.0

// Supply a connected MCP SDK client and the isolated app's native approval driver separately.
export function createHarnessClient({ mcp, approvePlan }) {
  async function call(name, args) {
    const result = await mcp.callTool({ name, arguments: args });
    if (result.isError || !result.structuredContent) {
      throw new Error(result.content?.[0]?.text || `Missing structured result for ${name}`);
    }
    return result.structuredContent;
  }
  return {
    production: args => call("production", args),
    shot: args => call("shot", args),
    approvePlan,
  };
}

export async function planProject(client, dir, { intent, shots }) {
  await client.production({ operation: "create", dir, intent });
  await client.production({ operation: "plan", dir, shots });
  const answer = await client.approvePlan({ dir });
  if (answer?.approved !== true && answer?.state !== "SHOTS") throw new Error("Plan not approved");
  return answer.humanInterventions ?? null;
}

function decision(shot) {
  const state = shot.state ?? shot.status;
  if (state === "APPROVED" || state === "PASS") return true;
  if (state === "REVISION" || state === "FAIL") return false;
  if (state === undefined && typeof shot.approved === "boolean") return shot.approved;
  return null;
}

export async function inspectProject(client, dir, shots, onImages = async () => []) {
  const reviews = [];
  const renders = [];
  const briefs = [];
  for (const { id: shotId } of shots) {
    const start = performance.now();
    // The app refuses to render a shot left in REVISION or BLOCKED without a source change: its recorded gates are the verdict.
    const rendered = await client.shot({ operation: "render", dir, shotId }).catch(error => {
      if (/before rendering another revision|Shot is blocked/.test(error.message)) return null;
      throw error;
    });
    renders.push(performance.now() - start);
    const images = await onImages(rendered?.images ?? [], shotId);
    const result = await client.shot({ operation: rendered ? "review" : "get", dir, shotId });
    const gates = result.gates ?? result.shot?.gates ?? [];
    const shot = result.shots?.find(item => item.id === shotId) ?? result.shot ?? result;
    const approved = decision(shot);
    reviews.push({ shotId, approved, gates, images, state: shot.state ?? shot.status, usage: result.review?.usage ?? result.usage, review: result.review ?? null });
    if (approved !== true) briefs.push(await client.shot({ operation: "brief", dir, shotId }));
  }
  const status = await client.production({ operation: "status", dir });
  const gates = [...reviews.flatMap(review => review.gates.map(gate => ({ ...gate, shotId: review.shotId }))),
    ...(status.gates ?? []).filter(g => g.gate === "G6")];
  const continuity = gates.find(g => g.gate === "G6");
  const blank = gates.some(g => g.gate === "G2" && g.status === "NEEDS_HUMAN_REVIEW" &&
    g.defects?.some(d => d.id.startsWith("blank:")));
  const failed = reviews.some(review => review.approved === false) || continuity?.status === "FAIL" || blank;
  const incomplete = reviews.some(review => review.approved === null) ||
    (shots.some(shot => shot.continuity.length) && continuity?.status !== "PASS");
  const observed = failed ? false : incomplete ? null : true;
  const usage = reviews.map(review => review.usage);
  const tokens = usage.every(u => Number.isFinite(u?.inputTokens) && Number.isFinite(u?.outputTokens))
    ? usage.reduce((sum, u) => sum + u.inputTokens + u.outputTokens, 0) : null;
  return {
    observed, gates, briefs, reviews, tokens,
    renderTimeMs: renders.reduce((total, time) => total + time, 0),
    error: observed === null ? "No definitive shot or continuity verdict" : null,
  };
}
