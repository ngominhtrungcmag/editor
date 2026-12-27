/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The store behind the `notes` tool: one SQLite file per app profile, written
// by this process only. Notes are keyed by repository, so agents in separate
// worktrees share them; file hashes are taken in the caller's own worktree, so
// a branch that differs sees the note as stale.

import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DapiError } from "@orbital/dapi";

import type { ToolArgs, ToolResult } from "@orbital/dapi";

type Note = ToolResult<"notes">["notes"][number];
type Row = { key: string; text: string; files: string; updated: number };

/** The checkout around `dir` and the repository it belongs to; both are `dir` outside git. */
export function repository(dir: string): { top: string; root: string } {
  let start: string;
  try {
    start = realpathSync(dir);
    if (!statSync(start).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new DapiError("not-found", `No folder at ${dir}`);
  }
  for (let top = start; ; top = dirname(top)) {
    const git = join(top, ".git");
    if (existsSync(git)) {
      if (statSync(git).isDirectory()) return { top, root: top };
      const target = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, "utf8"))?.[1]?.trim();
      const main = target && /^(.*)[/\\]\.git[/\\]worktrees[/\\][^/\\]+$/.exec(resolve(top, target))?.[1];
      return { top, root: main && existsSync(main) ? realpathSync(main) : top };
    }
    if (dirname(top) === top) return { top: start, root: start };
  }
}

async function hash(path: string): Promise<string | null> {
  const digest = createHash("sha256");
  try {
    for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer);
  } catch {
    return null;
  }
  return digest.digest("hex");
}

export class NoteStore {
  private readonly file: string;
  private db: DatabaseSync | null = null;

  constructor(file: string) {
    this.file = file;
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    mkdirSync(dirname(this.file), { recursive: true });
    const db = new DatabaseSync(this.file);
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS notes USING fts5(root UNINDEXED, key, text, files UNINDEXED, updated UNINDEXED, tokenize = 'unicode61 remove_diacritics 2')");
    return (this.db = db);
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }

  async run(args: ToolArgs<"notes">): Promise<ToolResult<"notes">> {
    const { top, root } = repository(args.dir);
    if (args.operation === "find") return { notes: await this.find(top, root, args.query, args.limit) };
    if (args.operation === "save") return { notes: [await this.save(top, root, args.dir, args.key!, args.text!, args.files ?? [])] };
    if (!this.delete(root, args.key!)) throw new DapiError("not-found", `No note named "${args.key}"`);
    return { notes: [] };
  }

  private delete(root: string, key: string): boolean {
    return Number(this.open().prepare("DELETE FROM notes WHERE root = ? AND key = ?").run(root, key).changes) > 0;
  }

  private async save(top: string, root: string, dir: string, key: string, text: string, files: string[]): Promise<Note> {
    const hashes: Record<string, string> = {};
    for (const file of files) {
      const path = resolve(dir, file);
      const digest = await hash(path);
      if (!digest) throw new DapiError("not-found", `No file at ${path}`);
      hashes[relative(top, realpathSync(path))] = digest;
    }
    const updated = Date.now();
    const db = this.open();
    // No await between BEGIN and COMMIT: calls share this connection.
    db.exec("BEGIN");
    try {
      this.delete(root, key);
      db.prepare("INSERT INTO notes (root, key, text, files, updated) VALUES (?, ?, ?, ?, ?)").run(root, key, text, JSON.stringify(hashes), updated);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { key, files: Object.keys(hashes), stale: [], updatedAt: new Date(updated).toISOString() };
  }

  private async find(top: string, root: string, query: string | undefined, limit: number | undefined): Promise<Note[]> {
    // Quoted, so nothing typed is read as FTS syntax; the last letters may be missing.
    const words = query?.normalize("NFC").match(/[\p{L}\p{N}]+/gu)?.map((word) => `"${word}"*`).join(" OR ");
    if (query !== undefined && !words) return [];
    const rows = (words
      ? this.open().prepare("SELECT key, text, files, updated FROM notes WHERE notes MATCH ? AND root = ? ORDER BY rank LIMIT ?").all(words, root, limit ?? 5)
      : this.open().prepare("SELECT key, text, files, updated FROM notes WHERE root = ? ORDER BY updated DESC LIMIT ?").all(root, limit ?? 50)) as Row[];
    return Promise.all(rows.map(async (row) => {
      const hashes = JSON.parse(row.files) as Record<string, string>;
      const files = Object.keys(hashes);
      const now = await Promise.all(files.map((file) => hash(join(top, file))));
      return {
        key: row.key,
        ...(words ? { text: row.text } : {}),
        files,
        stale: files.filter((file, index) => now[index] !== hashes[file]),
        updatedAt: new Date(row.updated).toISOString(),
      };
    }));
  }
}
