import { describe, expect, it, vi } from "vitest";
import { probeVoiceStudio, voiceStudioMcpBasePath } from "./discovery";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("VoiceStudio discovery", () => {
  it("probes health, MCP, speech metadata and all engines without exposing sensitive fields", async () => {
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/health")) return response({ status: "ready", device: "MPS", token: "secret" });
      if (url.endsWith("/mcp")) return response({ transport: "streamable-http" });
      if (url.includes("voicestudio-speech")) return response({ capabilities: ["transcribe", "generate_speech"] });
      return response({ capabilities: [url.split("/").pop()!], apiKey: "hidden" });
    });
    const result = await probeVoiceStudio({ fetch: fetchMock, timeoutMs: 100 });
    expect(result.available).toBe(true);
    expect(result.transport).toBe("streamable-http");
    expect(result.device).toBe("MPS");
    expect(result.capabilities).toEqual(expect.arrayContaining(["transcribe", "generate_speech", "tts", "asr", "llm", "diarisation"]));
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(JSON.stringify(result)).not.toContain("hidden");
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it("reports unavailable and supports a stdio environment when HTTP MCP is absent", async () => {
    const fetchMock: typeof fetch = vi.fn(async (input) => String(input).endsWith("/health") ? response({ ready: true }) : response({}, 503));
    const result = await probeVoiceStudio({ fetch: fetchMock, transport: "stdio", timeoutMs: 100 });
    expect(result.available).toBe(true);
    expect(result.transport).toBe("stdio");
    expect(result.mcp.ok).toBe(false);
    expect(result.error).toBeUndefined();
  });

  it("handles timeout and rejects non-loopback endpoints", async () => {
    const fetchMock: typeof fetch = vi.fn((_url, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    const result = await probeVoiceStudio({ fetch: fetchMock, timeoutMs: 1 });
    expect(result.available).toBe(false);
    expect(result.health.error).toMatch(/timed out|cancelled/);
    await expect(probeVoiceStudio({ baseUrl: "http://localhost:3900", fetch: fetchMock })).rejects.toThrow(/127\.0\.0\.1/);
  });

  it("accepts only an absolute local MCP media path", () => {
    expect(voiceStudioMcpBasePath({ OMNIVOICE_MCP_BASE_PATH: "/tmp/voicestudio" })).toBe("/tmp/voicestudio");
    expect(voiceStudioMcpBasePath({})).toBeNull();
    expect(() => voiceStudioMcpBasePath({ OMNIVOICE_MCP_BASE_PATH: "relative/path" })).toThrow(/absolute/);
  });
});
