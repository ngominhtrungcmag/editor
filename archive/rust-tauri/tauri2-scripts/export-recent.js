// Run in the Electron renderer before closing it. Change "recent" to "mcp"
// at the end to export the selected agents as a separate handoff.
(async (kind) => {
  if (!window.desktop || window.__TAURI__) throw new Error("Open the Electron desktop app.");
  let data;
  if (kind === "mcp") {
    const id = crypto.randomUUID();
    data = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        off();
        reject(new Error("Could not read the Electron MCP status."));
      }, 5000);
      const off = window.desktop.on("main:response", (reply) => {
        if (reply?.id !== id) return;
        clearTimeout(timeout);
        off();
        if (!reply.ok || !Array.isArray(reply.data?.agents)) {
          reject(new Error("Could not read the Electron MCP status."));
          return;
        }
        resolve(reply.data.agents.filter((agent) => agent.connected).map((agent) => agent.id));
      });
      window.desktop.send("main:request", { id, channel: "mcp:status", data: undefined });
    });
  } else {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("diffusion-studio-idb");
      request.onupgradeneeded = () => request.transaction.abort();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("Could not open the Electron Recent database."));
    });
    try {
      const entries = await new Promise((resolve, reject) => {
        const request = db.transaction("projects").objectStore("projects").getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error("Could not read the Electron Recent list."));
      });
      data = entries.filter((item) => !item.draft).map(({ dir, id, recordedAt, lastOpenedAt }) =>
        ({ dir, id, recordedAt, lastOpenedAt }));
    } finally {
      db.close();
    }
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  const link = document.createElement("a");
  link.download = kind === "mcp" ? "agent-mcp.json" : "recent-projects.json";
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
})("recent");
