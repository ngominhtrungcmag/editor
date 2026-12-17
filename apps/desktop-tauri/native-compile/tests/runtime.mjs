/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const dependencyRoots = [join(root, 'node_modules')];
const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
if (common.status === 0) dependencyRoots.push(join(dirname(common.stdout.trim()), 'node_modules'));
const dependencyRoot = dependencyRoots.find(path => existsSync(join(path, 'esbuild')));
assert.ok(dependencyRoot, 'Install repository development dependencies to run the trusted fixture.');
const { build } = createRequire(join(dependencyRoot, 'esbuild/package.json'))('esbuild');
const { code } = JSON.parse(readFileSync(0, 'utf8'));
const config = { absWorkingDir: root, bundle: true, write: false, nodePaths: [dependencyRoot], tsconfigRaw: '{}' };

const temporary = mkdtempSync(join(tmpdir(), 'orbital-compile-fixture-'));
try {
  const runner = await build({
    ...config,
    platform: 'node',
    packages: 'bundle',
    format: 'esm',
    conditions: ['browser'],
    entryPoints: [fileURLToPath(new URL('./evaluate-fixture.mjs', import.meta.url))],
  });
  const runnerPath = join(temporary, 'runtime.mjs');
  writeFileSync(runnerPath, runner.outputFiles[0].text);
  const { exercise } = await import(pathToFileURL(runnerPath));
  const expected = JSON.parse(readFileSync(new URL('./fixtures/legacy-expected.json', import.meta.url), 'utf8'));
  assert.deepEqual(await exercise(code), expected);
} finally {
  rmSync(temporary, { recursive: true });
}
