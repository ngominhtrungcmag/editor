/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { isAbsolute } from "node:path";

const DEFAULT_BASE_URL = "http://127.0.0.1:3900";
const ENGINE_NAMES = ["tts", "asr", "llm", "diarisation"] as const;
const SENSITIVE_KEY = /(?:key|token|secret|password|credential|authorization|cookie|audio|bytes|base64|content)/i;

export type VoiceStudioEngineName = (typeof ENGINE_NAMES)[number];
export type VoiceStudioTransport = "streamable-http" | "stdio" | null;

export interface VoiceStudioProbe {
  ok: boolean;
  status: number | null;
  data?: unknown;
  error?: string;
}

export interface VoiceStudioDiscovery {
  available: boolean;
  baseUrl: string;
  health: VoiceStudioProbe;
  mcp: VoiceStudioProbe;
  speech: VoiceStudioProbe;
  engines: Record<VoiceStudioEngineName, VoiceStudioProbe>;
  capabilities: string[];
  device?: string;
  transport: VoiceStudioTransport;
  error?: string;
}

export interface ProbeVoiceStudioOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  transport?: Exclude<VoiceStudioTransport, null>;
}

function loopbackUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("VoiceStudio base URL is invalid");
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
    throw new Error("VoiceStudio must use the 127.0.0.1 HTTP endpoint");
  }
  return url;
}

function endpoint(base: URL, path: string): string {
  return new URL(path, base).toString();
}

function clean(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== "object") return typeof value === "string" && value.length > 512 ? `${value.slice(0, 512)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 32).map((item) => clean(item, depth + 1));
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) continue;
    result[key] = clean(item, depth + 1);
  }
  return result;
}

function summary(data: unknown): { data?: unknown; capabilities: string[]; device?: string } {
  const safe = clean(data);
  if (!safe || typeof safe !== "object" || Array.isArray(safe)) return { data: safe, capabilities: [] };
  const object = safe as Record<string, unknown>;
  const capabilities = [object.capabilities, object.features]
    .flatMap((value) => Array.isArray(value) ? value : [])
    .filter((value): value is string => typeof value === "string")
    .slice(0, 64);
  const device = typeof object.device === "string" ? object.device : typeof object.deviceName === "string" ? object.deviceName : undefined;
  return { data: safe, capabilities, device };
}

async function probe(url: string, fetchImpl: typeof globalThis.fetch, timeoutMs: number, signal?: AbortSignal): Promise<VoiceStudioProbe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetchImpl(url, { method: "GET", signal: controller.signal });
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      data = undefined;
    }
    return { ok: response.ok, status: response.status, ...(data === undefined ? {} : { data: summary(data).data }), ...(response.ok ? {} : { error: `HTTP ${response.status}` }) };
  } catch (error) {
    const message = error instanceof Error && error.name === "AbortError" ? "VoiceStudio probe timed out or was cancelled" : "VoiceStudio is unavailable";
    return { ok: false, status: null, error: message };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export function voiceStudioMcpBasePath(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.OMNIVOICE_MCP_BASE_PATH;
  if (!value) return null;
  if (!isAbsolute(value) || value.includes("\0") || value.includes("\n") || value.includes("\r")) {
    throw new Error("OMNIVOICE_MCP_BASE_PATH must be an absolute local path");
  }
  return value;
}

export async function probeVoiceStudio(options: ProbeVoiceStudioOptions = {}): Promise<VoiceStudioDiscovery> {
  const base = loopbackUrl(options.baseUrl ?? DEFAULT_BASE_URL);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 2_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("VoiceStudio probe timeout must be positive");

  const health = await probe(endpoint(base, "/health"), fetchImpl, timeoutMs, options.signal);
  const mcp = await probe(endpoint(base, "/mcp"), fetchImpl, timeoutMs, options.signal);
  const speech = await probe(endpoint(base, "/.well-known/voicestudio-speech"), fetchImpl, timeoutMs, options.signal);
  const engines = {} as Record<VoiceStudioEngineName, VoiceStudioProbe>;
  for (const name of ENGINE_NAMES) engines[name] = await probe(endpoint(base, `/engines/${name}`), fetchImpl, timeoutMs, options.signal);

  const summaries = [health, speech, ...Object.values(engines)].map((item) => item.data).map(summary);
  const capabilities = [...new Set(summaries.flatMap((item) => item.capabilities))];
  const device = summaries.find((item) => item.device)?.device;
  const httpReady = mcp.ok || mcp.status === 405;
  const available = health.ok && (httpReady || options.transport === "stdio");
  return {
    available,
    baseUrl: base.toString().replace(/\/$/, ""),
    health,
    mcp,
    speech,
    engines,
    capabilities,
    ...(device === undefined ? {} : { device }),
    transport: httpReady ? "streamable-http" : options.transport ?? null,
    ...(available ? {} : { error: "VoiceStudio health or MCP endpoint is unavailable" }),
  };
}

export { DEFAULT_BASE_URL, ENGINE_NAMES };
