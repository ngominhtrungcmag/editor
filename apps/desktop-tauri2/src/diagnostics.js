(() => {
  if (window !== window.top || !/^(tauri:\/\/localhost|http:\/\/tauri\.localhost)\//.test(location.href)) return;
  const words = new Set(vocabulary.words.split(" "));
  const errors = new Set(vocabulary.errors);
  const labels = new Set(vocabulary.labels.split(" "));
  const markers = new Set(vocabulary.markers);
  const pending = [];
  let sending = false;
  function record(data, priority = false) {
    const entry = { data, document: window.__orbitalDocument };
    const ordinary = priority ? pending.findIndex((entry) => !markers.has(entry.data)) : -1;
    if (ordinary !== -1) {
      pending.splice(ordinary, 0, entry);
      if (pending.length > 20) pending.pop();
    } else if (pending.length < 20) {
      pending.push(entry);
    }
    void flush();
  }
  async function flush() {
    const documentToken = window.__orbitalDocument;
    const core = window.__TAURI__?.core;
    if (sending || !pending.length || !documentToken || !core) return;
    sending = true;
    try {
      const entry = pending.shift();
      if (entry.document && entry.document !== documentToken) return;
      const payload = {
        document: documentToken,
        request: { id: "renderer-log", channel: "diagnostics:log", data: entry.data },
      };
      const reply = await core.invoke("main_request", payload);
      if (reply?.error === "The desktop document is no longer active.") {
        // The token can reach JS just before the project worker publishes admission.
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (window.__orbitalDocument === documentToken) await core.invoke("main_request", payload);
      }
    } catch {
      // Diagnostics are best-effort.
    } finally {
      sending = false;
      void flush();
    }
  }
  function mask(value) {
    if (typeof value !== "string" || value.length > 512 || /[/\\]/.test(value)) return "[redacted]";
    const line = value.split(/[\r\n]/, 1)[0];
    const result = [];
    for (const token of line.split(/[\t\f\v ]+/)) {
      if (!token) continue;
      const word = token.replace(/^[(),:.!?]+|[(),:.!?]+$/g, "").toLowerCase();
      if (labels.has(word.split(/[:=]/, 1)[0])) {
        result.push("[redacted]");
        break;
      }
      if (words.has(word) && /^[a-z(),:.!?]+$/i.test(token)) result.push(token);
      else if (result.at(-1) !== "[redacted]") result.push("[redacted]");
    }
    return result.join(" ").slice(0, 512);
  }
  function diagnostic(level, event, value, line, args) {
    if (vocabulary.smoke) {
      if (level === "warning") record("Renderer warning");
      if (level === "error") record("Renderer error");
      return;
    }
    const data = { level, event, message: "" };
    if (Number.isSafeInteger(line) && line > 0 && line <= 1_000_000) data.line = line;
    try {
      const error = value instanceof Error ? value : args?.find((arg) => arg instanceof Error);
      if (error) {
        const name = error.name;
        if (errors.has(name)) data.errorType = name;
        const detail = mask(error.message);
        data.message = typeof value === "string" && value
          ? (mask(value) + " " + detail).slice(0, 512)
          : detail;
      } else {
        data.message = mask(value);
      }
    } catch {
      data.message = "[redacted]";
    }
    record(data);
  }
  window.addEventListener("orbital-native-document", flush);
  for (const [method, level] of [
    ["debug", "debug"], ["log", "info"], ["info", "info"], ["warn", "warning"], ["error", "error"],
  ]) {
    const original = console[method];
    console[method] = (...args) => {
      original.apply(console, args);
      if (markers.has(args[0])) record(args[0], vocabulary.smoke);
      else diagnostic(level, "console", args[0], undefined, args);
    };
  }
  window.addEventListener("error", (event) => diagnostic("error", "exception", event.error ?? event.message, event.lineno));
  window.addEventListener("unhandledrejection", (event) => diagnostic("error", "rejection", event.reason));
})();
