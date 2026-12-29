/** Keep production and shot transport behind one seam for the runner. */
export function createHarnessClient({ production, shot } = {}) {
  return {
    async production(method, params) {
      if (typeof production !== "function") throw new Error(`production client is not configured for ${method}`);
      return production(method, params);
    },
    async shot(method, params) {
      if (typeof shot !== "function") throw new Error(`shot client is not configured for ${method}`);
      return shot(method, params);
    },
    async approvePlan(params) {
      if (typeof production !== "function") throw new Error("production client is not configured for approve-plan");
      return production("approve-plan", params);
    },
  };
}
