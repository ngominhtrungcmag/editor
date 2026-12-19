/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Compiles the on-device Apple AI helper (packages/desktop-host/native/apple-ai/main.swift) into a
// universal dist/apple-ai. macOS-only; elsewhere the app reports Apple AI as
// unsupported. Deployment target 14: newer APIs are gated with #available.

import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') process.exit(0);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
mkdirSync(dist, { recursive: true });

const slices = ['arm64', 'x86_64'].map((arch) => {
  const out = join(dist, `apple-ai-${arch}`);
  execFileSync(
    'swiftc',
    [join(root, '../../packages/desktop-host/native/apple-ai/main.swift'), '-o', out, '-O', '-swift-version', '5', '-target', `${arch}-apple-macos14.0`],
    { stdio: 'inherit' },
  );
  return out;
});
execFileSync('lipo', ['-create', ...slices, '-output', join(dist, 'apple-ai')], { stdio: 'inherit' });
for (const slice of slices) rmSync(slice);
