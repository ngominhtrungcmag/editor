import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { treePids, treeRss, uniqueBundleBytes } from "./m8-benchmark.mjs";

test("bundle bytes count each inode once and ignore symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "m8-benchmark-"));
  mkdirSync(join(root, "nested"));
  writeFileSync(join(root, "nested", "a"), "1234");
  linkSync(join(root, "nested", "a"), join(root, "hard-link"));
  symlinkSync(join(root, "nested", "a"), join(root, "symlink"));
  writeFileSync(join(root, "b"), "12");
  assert.equal(uniqueBundleBytes(root), 6);
});

test("process tree and RSS include descendants only", () => {
  const rows = [
    { pid: 10, ppid: 1, rssKiB: 100 },
    { pid: 11, ppid: 10, rssKiB: 20 },
    { pid: 12, ppid: 11, rssKiB: 3 },
    { pid: 99, ppid: 1, rssKiB: 500 },
  ];
  assert.deepEqual([...treePids(rows, 10)].sort((a, b) => a - b), [10, 11, 12]);
  assert.equal(treeRss(rows, 10), 123);
});
