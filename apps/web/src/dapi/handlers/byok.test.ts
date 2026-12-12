/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLibrary } from "@diffusionstudio/runtime";
import { DapiError } from "@diffusionstudio/dapi";
import { requireSignIn } from "../lib/remote";
import { byokImport, byokTarget } from "./byok";
import { generate, job } from "./generate";

import type { ByokImportRequest } from "@diffusionstudio/dapi";
import type { ToolContext } from "../handler";
import type { EditorSession } from "../session";

vi.mock("@diffusionstudio/runtime", () => ({ getLibrary: vi.fn(), getAssetFile: vi.fn() }));
vi.mock("../lib/remote", () => ({
  requireSignIn: vi.fn(async () => {
    throw new Error("signed out");
  }),
  apiError: (error: unknown) => error,
}));
// Cloud and local-model dependencies of generate.ts, none of them needed for the BYOK refusals.
vi.mock("@/lib/api", () => ({ api: {} }));
vi.mock("@/lib/uploads", () => ({ uploadFile: vi.fn() }));
vi.mock("@/engine/scene-audio", () => ({ encodeSceneAudio: vi.fn(), hasAudio: vi.fn() }));
vi.mock("../lib/assets", () => ({ resolveAsset: vi.fn() }));
vi.mock("../lib/audio", () => ({ audioFile: vi.fn() }));
vi.mock("../lib/scene", () => ({ requireScene: vi.fn() }));
vi.mock("../local/jobs", () => ({ localJob: vi.fn(), startLocalJob: vi.fn() }));

const A = "/projects/a";
const B = "/projects/b";
const JOB = "byok:job-1";

const sessionAt = (dir: string, id = "original") => ({ project: { dir: () => dir, id: () => id }, world: {} }) as unknown as EditorSession;
const ctxWith = (session: EditorSession | null) =>
  ({
    session: () => session,
    requireSession: () => {
      if (!session) throw new DapiError("no-project", "No project open.");
      return session;
    },
    signal: new AbortController().signal,
    app: {},
  }) as unknown as ToolContext;

type Stored = { id: string; path: string; source: string; job?: string };

// A library that keeps records in the order they were stored, and lists them newest first, as the app's does.
function fakeLibrary() {
  const records: Stored[] = [];
  return {
    records,
    list: vi.fn(() => [...records].reverse()),
    get: vi.fn((path: string) => records.find((record) => record.path === path)),
    store: vi.fn(async (_blob: Blob, { folder, name }: { folder: string; name: string }) => {
      const path = folder ? `${folder}/${name}` : name;
      const record: Stored = { id: path, path, source: `assets/${path}` };
      records.push(record);
      return record;
    }),
    update: vi.fn((asset: Stored, patch: Partial<Stored>) => Object.assign(asset, patch)),
    relink: vi.fn(),
    flush: vi.fn(async (_strict: boolean) => {}),
    whenLoaded: vi.fn(async () => {}),
    fs: { write: vi.fn() },
  };
}

let library: ReturnType<typeof fakeLibrary>;

beforeEach(() => {
  vi.clearAllMocks();
  library = fakeLibrary();
  vi.mocked(getLibrary).mockReturnValue(library as never);
});

function request(projectDir: string, path: string | null, count = 1): ByokImportRequest {
  return {
    jobId: JOB,
    projectDir,
    path,
    provider: "google",
    model: "gemini-3.8-flash-tts",
    input: { model: "gemini-3.8-flash-tts", prompt: "hello" },
    files: Array.from({ length: count }, (_, i) => ({ filename: count > 1 ? `image-${i}.png` : "speech.wav", mediaType: "audio/wav", bytes: new Uint8Array([i + 1]) })),
  };
}

describe("byokTarget", () => {
  it.each(["../x", "a//b", "./../x", "b/../x", "a\\b", "./"])("rejects %j before any provider call", async (output) => {
    await expect(byokTarget({ output }, ctxWith(sessionAt(A)))).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("returns the library target with the open project's dir", async () => {
    await expect(byokTarget({ output: "b-roll/fox.png" }, ctxWith(sessionAt(A)))).resolves.toEqual({ kind: "library", projectDir: A, path: "b-roll/fox.png" });
    await expect(byokTarget({ output: "./fox.png" }, ctxWith(sessionAt(A)))).resolves.toEqual({ kind: "library", projectDir: A, path: "fox.png" });
    await expect(byokTarget({}, ctxWith(sessionAt(A)))).resolves.toEqual({ kind: "library", projectDir: A, path: null });
  });

  it("returns a disk target for an absolute output, even with no project open", async () => {
    await expect(byokTarget({ output: "/tmp/voice.wav" }, ctxWith(null))).resolves.toEqual({ kind: "disk", path: "/tmp/voice.wav" });
  });

  it("refuses a library output when no project is open", async () => {
    await expect(byokTarget({ output: "fox.png" }, ctxWith(null))).rejects.toMatchObject({ code: "no-project" });
  });
});

describe("byokImport", () => {
  it("checks the project id and treats a failed manifest write as a retryable import", async () => {
    const recovered = { ...request(A, null), projectId: "original" };
    await expect(byokImport(recovered, ctxWith(sessionAt(A, "replacement")))).rejects.toMatchObject({ code: "no-project" });
    expect(library.store).not.toHaveBeenCalled();

    library.flush.mockRejectedValueOnce(new Error("write failed"));
    await expect(byokImport(recovered, ctxWith(sessionAt(A)))).rejects.toThrow("write failed");
    await expect(byokImport(recovered, ctxWith(sessionAt(A)))).resolves.toHaveLength(1);
    expect(library.flush).toHaveBeenLastCalledWith(true);
    expect(library.store).toHaveBeenCalledOnce();
    expect(library.records[0]?.path).toBe("image-job-1.wav");
  });

  it.each([
    ["no project open", null],
    ["another project open", sessionAt(B)],
  ])("throws no-project with %s and stores nothing", async (_label, session) => {
    await expect(byokImport(request(A, null), ctxWith(session))).rejects.toMatchObject({ code: "no-project" });
    expect(library.store).not.toHaveBeenCalled();
    expect(library.update).not.toHaveBeenCalled();
    expect(library.records).toEqual([]);
  });

  it("stores the files named as generatedPath names them, tagged with the job", async () => {
    const imported = await byokImport(request(A, "b-roll/fox.png", 2), ctxWith(sessionAt(A)));
    expect(library.store.mock.calls.map(([, options]) => options)).toEqual([
      { folder: "b-roll", name: "fox-1.png" },
      { folder: "b-roll", name: "fox-2.png" },
    ]);
    expect(library.records.every((record) => record.job === JOB)).toBe(true);
    // The request is kept on the asset, for rerun and reuse.
    expect(library.records.every((record) => (record as { byok?: unknown }).byok !== undefined)).toBe(true);
    expect(imported).toEqual([
      { filename: "image-0.png", path: `${A}/assets/b-roll/fox-1.png`, src: "b-roll/fox-1.png" },
      { filename: "image-1.png", path: `${A}/assets/b-roll/fox-2.png`, src: "b-roll/fox-2.png" },
    ]);
  });

  it("names a file after the model's own name when the output path is null", async () => {
    await byokImport(request(A, null), ctxWith(sessionAt(A)));
    expect(library.store.mock.calls[0]![1]).toEqual({ folder: "", name: "speech.wav" });
  });

  it("is idempotent on retry: a second call stores nothing new and returns the same files", async () => {
    const first = await byokImport(request(A, "b-roll/fox.png", 2), ctxWith(sessionAt(A)));
    const second = await byokImport(request(A, "b-roll/fox.png", 2), ctxWith(sessionAt(A)));
    expect(library.store).toHaveBeenCalledTimes(2);
    expect(library.records).toHaveLength(2);
    expect(second).toEqual(first);
  });
});

describe("BYOK refused before sign-in", () => {
  it("generate throws unsupported for a provider, without asking for sign-in", async () => {
    await expect(generate({ model: "gemini-3.8-flash-tts", prompt: "x", provider: "google" } as never, ctxWith(sessionAt(A)))).rejects.toMatchObject({ code: "unsupported" });
    expect(requireSignIn).not.toHaveBeenCalled();
  });

  it("job throws not-found for a byok: id, without asking for sign-in", async () => {
    await expect(job({ id: "byok:00000000-0000-4000-8000-000000000000", cancel: true } as never, ctxWith(sessionAt(A)))).rejects.toMatchObject({ code: "not-found" });
    expect(requireSignIn).not.toHaveBeenCalled();
  });

  it("control: a Cloud generate does ask for sign-in, so the mock is wired", async () => {
    await expect(generate({ model: "gemini-3.8-flash-tts", prompt: "x" } as never, ctxWith(sessionAt(A)))).rejects.toThrow("signed out");
    expect(requireSignIn).toHaveBeenCalledTimes(1);
  });
});
