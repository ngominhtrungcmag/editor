/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssetLibrary } from "@diffusionstudio/assets";
import { getLibrary } from "@diffusionstudio/runtime";
import { DapiError } from "@diffusionstudio/dapi";
import { requireSignIn } from "../lib/remote";
import { byokImport, byokTarget } from "./byok";
import { generate, job } from "./generate";

import type { ByokImportRequest } from "@diffusionstudio/dapi";
import type { Manifest, ProjectFS } from "@diffusionstudio/assets";
import type { ToolContext } from "../handler";
import type { EditorSession } from "../session";

const { tauri, importFile } = vi.hoisted(() => ({ tauri: vi.fn(() => false), importFile: vi.fn() }));
vi.mock("@/lib/tauri-desktop", () => ({ isTauriDesktop: tauri }));
vi.mock("@/projects/fs", () => ({ tauriImportFor: () => importFile }));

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
const PAID_ID = "04d28321-4fd2-4fb1-a173-c01ecb306bc0";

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
    folders: vi.fn(() => new Set<string>()),
    file: vi.fn(async () => new File([new Uint8Array([1])], "image.png")),
    get: vi.fn((path: string) => records.find((record) => record.path === path || record.id === path)),
    registerPaidFile: vi.fn(async (path: string, metadata: { job: string }, checkProject: () => void) => {
      checkProject();
      const source = `assets/${path}`;
      const asset = records.find((record) => record.source === source) ?? { id: source, path, source };
      if (!records.includes(asset)) records.push(asset);
      return Object.assign(asset, metadata);
    }),
    store: vi.fn(async (_blob: Blob, { folder, name }: { folder: string; name: string }) => {
      const path = folder ? `${folder}/${name}` : name;
      const record: Stored = { id: path, path, source: `assets/${path}` };
      records.push(record);
      return record;
    }),
    update: vi.fn((asset: Stored, patch: Partial<Stored>) => {
      if (!records.includes(asset)) records.push(asset);
      return Object.assign(asset, patch);
    }),
    relink: vi.fn(),
    flush: vi.fn(async (_strict: boolean) => {}),
    whenLoaded: vi.fn(async () => {}),
    fs: { write: vi.fn() },
  };
}

let library: ReturnType<typeof fakeLibrary>;

beforeEach(() => {
  vi.clearAllMocks();
  importFile.mockReset();
  tauri.mockReturnValue(false);
  library = fakeLibrary();
  vi.mocked(getLibrary).mockReturnValue(library as never);
});

afterEach(() => { vi.unstubAllGlobals(); });

/** Keeps actual project-relative sources and manifest records across library instances. */
function paidProject() {
  let manifest: Manifest | undefined;
  const files = new Map<string, File>();
  const fs: ProjectFS = {
    readManifest: async () => structuredClone(manifest),
    writeManifest: async (value) => { manifest = structuredClone(value); },
    stat: async (source) => {
      const file = files.get(source);
      return file ? { size: file.size, mtime: file.lastModified } : null;
    },
    list: async (dir) => dir === "assets" ? [...files.values()].map((file) => ({
      name: file.name, kind: "file", size: file.size, mtime: file.lastModified,
    })) : [],
    file: async (source) => {
      const file = files.get(source);
      if (!file) throw new Error("Missing fixture file.");
      return file;
    },
    write: vi.fn(async () => { throw new Error("Unexpected renderer write."); }),
    remove: vi.fn(async () => { throw new Error("Unexpected renderer removal."); }),
  };
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1, close() {} }));
  tauri.mockReturnValue(true);
  importFile.mockImplementation(async (file: File, register: (source: string) => Promise<unknown>) => {
    const source = `assets/${file.name}`;
    const existing = files.get(source);
    if (existing) {
      const actual = new Uint8Array(await existing.arrayBuffer());
      const expected = new Uint8Array(await file.arrayBuffer());
      if (actual.length !== expected.length || actual.some((byte, i) => byte !== expected[i])) {
        throw new Error("The paid output destination is occupied by a different file.");
      }
    } else {
      files.set(source, file);
    }
    return register(source);
  });
  const reopen = async () => {
    const instance = new AssetLibrary(fs);
    vi.mocked(getLibrary).mockReturnValue(instance);
    await instance.load();
    return instance;
  };
  return { files, fs, reopen };
}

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

function paid(count = 1): ByokImportRequest {
  return {
    ...request(A, null, count),
    jobId: `byok:${PAID_ID}`,
    projectId: "original",
    provider: "fal",
    files: Array.from({ length: count }, (_, i) => ({
      filename: "image.png", mediaType: "image/png", bytes: new Uint8Array([i + 1]),
    })),
  };
}

describe("byokTarget", () => {
  it.each([".preview.png", "renders/hero.png", "/tmp/file.png", ""])("refuses explicit Tauri output %j", async (output) => {
    tauri.mockReturnValue(true);
    await expect(byokTarget({ output }, ctxWith(sessionAt(A)))).rejects.toMatchObject({ code: "invalid-input" });
    await expect(byokTarget({}, ctxWith(sessionAt(A)))).resolves.toMatchObject({ path: null });
  });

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

  it("uses the native import and flushes the existing project manifest on Tauri", async () => {
    tauri.mockReturnValue(true);
    const name = `image-${PAID_ID}.png`;
    importFile.mockImplementationOnce((file: File, register: (source: string) => Promise<unknown>, destination) => {
      expect(file.name).toBe(name);
      expect(destination).toEqual({ projectDir: A, projectId: "original", jobId: PAID_ID, index: 0, count: 1 });
      return register(`assets/${name}`);
    });
    const ctx = ctxWith(sessionAt(A));
    const expected = [{ filename: "image.png", path: `${A}/assets/${name}`, src: name }];
    await expect(byokImport(paid(), ctx)).resolves.toEqual(expected);
    await expect(byokImport(paid(), ctx)).resolves.toEqual(expected);
    expect(importFile).toHaveBeenCalledOnce();
    expect(library.store).not.toHaveBeenCalled();
    expect(library.flush).toHaveBeenCalledWith(true);
  });

  it("registers identical paid files separately across interruption, concurrent replay and reload", async () => {
    const { files, fs, reopen } = paidProject();
    const bytes = new Uint8Array([1]);
    const ordinary = new File([bytes], "ordinary.png", { type: "image/png" });
    files.set("assets/ordinary.png", ordinary);
    const copy = new File([bytes], "copy.png", { type: "image/png" });
    files.set("assets/copy.png", copy);
    const initial = await reopen();
    const ordinaryAsset = initial.bySource("assets/ordinary.png")!;
    expect(initial.list()).toHaveLength(1);
    expect(await initial.resolve("assets/copy.png")).toBe(ordinaryAsset);
    await initial.flush(true);

    const ctx = ctxWith(sessionAt(A));
    const request = paid(2);
    request.files[1]!.bytes = bytes;
    const names = [`image-${PAID_ID}-1.png`, `image-${PAID_ID}-2.png`];
    const read = vi.spyOn(fs, "file").mockRejectedValueOnce(new Error("registration interrupted"));
    await expect(byokImport(request, ctx)).rejects.toThrow("registration interrupted");
    read.mockRestore();
    expect(initial.list()).toHaveLength(1);
    expect(files.has(`assets/${names[0]}`)).toBe(true);
    expect(files.has(`assets/${names[1]}`)).toBe(false);

    const recovering = await reopen();
    expect(recovering.list()).toHaveLength(1);
    const [first, second] = await Promise.all([byokImport(request, ctx), byokImport(request, ctx)]);
    expect(first).toEqual(names.map((name) => ({ filename: "image.png", path: `${A}/assets/${name}`, src: name })));
    expect(second).toEqual(first);
    expect(recovering.list()).toHaveLength(3);
    const ids = names.map((name) => recovering.get(name)!.id);
    expect(new Set([...ids, ordinaryAsset.id]).size).toBe(3);

    // A filesystem mtime change forces a re-probe without changing the bytes.
    const source = `assets/${names[0]}`;
    const committed = files.get(source)!;
    files.set(source, new File([committed], committed.name, { type: committed.type, lastModified: committed.lastModified + 1 }));
    const reloaded = await reopen();
    importFile.mockClear();
    await expect(byokImport(request, ctx)).resolves.toEqual(first);
    expect(importFile).not.toHaveBeenCalled();
    for (const [index, name] of names.entries()) {
      const asset = await reloaded.resolve(name);
      expect(asset).toMatchObject({ id: ids[index], source: `assets/${name}`, job: request.jobId });
      expect(new Uint8Array(await (await reloaded.file(asset)).arrayBuffer())).toEqual(bytes);
    }
    expect(reloaded.get(ordinaryAsset.id)?.path).toBe("ordinary.png");
    expect(reloaded.get(ordinaryAsset.id)?.job).toBeUndefined();
    expect(files.get("assets/ordinary.png")).toBe(ordinary);
    expect(fs.write).not.toHaveBeenCalled();
  });

  it("rejects legacy named targets, wrong extensions and occupied logical paths", async () => {
    tauri.mockReturnValue(true);
    const ctx = ctxWith(sessionAt(A));
    for (const path of [".preview.png", "renders/hero.png"]) {
      await expect(byokImport({ ...paid(), path }, ctx)).rejects.toMatchObject({ code: "unsupported" });
    }
    const wrong = paid();
    wrong.files[0]!.filename = "image.webp";
    await expect(byokImport(wrong, ctx)).rejects.toMatchObject({ code: "unsupported" });
    const existing = { id: "other", path: `image-${PAID_ID}.png`, source: "assets/other.png", job: JOB };
    library.records.push(existing);
    await expect(byokImport(paid(), ctx)).rejects.toMatchObject({ code: "unsupported" });
    expect(importFile).not.toHaveBeenCalled();
    expect(library.records).toEqual([existing]);
  });

  it("refuses an unrelated asset that claims the path while the committed file is read", async () => {
    const { files, fs, reopen } = paidProject();
    const ctx = ctxWith(sessionAt(A));
    const name = `image-${PAID_ID}.png`;
    files.set("assets/other.png", new File([new Uint8Array([1])], "other.png", { type: "image/png" }));
    const actual = await reopen();
    const other = actual.get("other.png")!;
    const read = fs.file;
    vi.spyOn(fs, "file").mockImplementationOnce(async (source) => {
      actual.rename(other, name);
      return read(source);
    });
    await expect(byokImport(paid(), ctx)).rejects.toMatchObject({ code: "unsupported" });
    expect(actual.list()).toEqual([other]);
    expect(other).toMatchObject({ path: name, source: "assets/other.png" });
    expect(other.job).toBeUndefined();
    await actual.flush(true);
  });

  it("claims an untagged file discovered on restart only after the native replay verifies it", async () => {
    const { files, reopen } = paidProject();
    const ctx = ctxWith(sessionAt(A));
    const name = `image-${PAID_ID}.png`;
    const source = `assets/${name}`;
    const committed = new File([new Uint8Array([1])], name, { type: "image/png" });
    files.set(source, committed);
    const actual = await reopen();
    const existing = actual.get(name)!;
    const different = paid();
    different.files[0]!.bytes = new Uint8Array([2]);
    await expect(byokImport(different, ctx)).rejects.toMatchObject({ code: "unsupported" });
    expect(existing.job).toBeUndefined();
    expect(files.get(source)).toBe(committed);
    await expect(byokImport(paid(), ctx)).resolves.toMatchObject([{ src: name }]);
    expect(actual.list()).toEqual([existing]);
    expect(existing.job).toBe(`byok:${PAID_ID}`);
    expect(existing.byok).toBeDefined();

    await actual.flush(true);
    const lastModified = committed.lastModified + 1000;
    files.set(source, new File([committed], name, { type: committed.type, lastModified }));
    const reopened = await reopen();
    expect(reopened.get(name)).toMatchObject({
      id: existing.id, job: existing.job, byok: existing.byok, stat: { mtime: lastModified },
    });
    await expect(byokImport(paid(), ctx)).resolves.toMatchObject([{ src: name }]);
    expect(reopened.list()).toHaveLength(1);
    await reopened.flush(true);
  });

  it("checks the project again after reading a paid file before registering it", async () => {
    const { fs, reopen } = paidProject();
    const actual = await reopen();
    const ctx = ctxWith(sessionAt(A));
    const session = vi.spyOn(ctx, "session");
    const read = fs.file;
    vi.spyOn(fs, "file").mockImplementationOnce(async (source) => {
      session.mockReturnValue(sessionAt(A, "replacement"));
      return read(source);
    });
    await expect(byokImport(paid(), ctx)).rejects.toMatchObject({ code: "no-project" });
    expect(actual.list()).toEqual([]);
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
