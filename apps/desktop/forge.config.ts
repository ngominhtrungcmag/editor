/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { PublisherGithub } from '@electron-forge/publisher-github';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch } from 'node:os';
import { dirname, join } from 'node:path';

import type { ForgeConfig } from '@electron-forge/shared-types';
import type { MakerSquirrelConfig } from '@electron-forge/maker-squirrel';

const { version: packageVersion } = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'));
const channel = process.env.ORBITAL_CHANNEL === 'stable' ? 'stable' : 'beta';
const requestedVersion = process.env.ORBITAL_VERSION ?? packageVersion;
const version = channel === 'stable' ? requestedVersion.replace(/-.+$/, '')
  : requestedVersion.includes('-') ? requestedVersion : `${requestedVersion}-beta.0`;
const productName = channel === 'stable' ? 'Orbital Studio' : 'Orbital Studio Beta';
const bundleId = channel === 'stable' ? 'studio.diffusion.editor' : 'studio.diffusion.editor.beta';
const iconBase = channel === 'stable' ? './assets/icon' : './assets/icon-beta';
const iconResource = channel === 'stable' ? 'orbital-studio.icns' : 'orbital-studio-beta.icns';
const projectTypes = JSON.parse(readFileSync(join(__dirname, 'assets', 'project-types.json'), 'utf8'));
for (const docType of projectTypes.CFBundleDocumentTypes ?? []) {
  docType.CFBundleTypeIconFile = iconResource;
}
for (const uti of projectTypes.UTExportedTypeDeclarations ?? []) {
  uti.UTTypeIconFile = iconResource;
}


const sign = windowsSign();

const config: ForgeConfig = {
  packagerConfig: {
    name: productName,
    appBundleId: bundleId,
    appCategoryType: 'public.app-category.video',
    appVersion: version,
    icon: iconBase,
    win32metadata: {
      CompanyName: 'Orbital Studio',
      ProductName: productName,
      FileDescription: productName,
      'application-manifest': join(__dirname, 'assets', 'app.manifest'),
    },
    protocols: [{ name: productName, schemes: [channel === 'stable' ? 'diffusion' : 'diffusion-beta'] }],
    extendInfo: { CFBundleIconFile: iconResource, ...projectTypes },
    prune: false,
    ignore: (path) =>
      path !== '' &&
      path !== '/package.json' &&
      path !== '/dist' &&
      !path.startsWith('/dist/') &&
      path !== '/web' &&
      !path.startsWith('/web/'),
    // Staged by scripts/stage-{cli,runtime,docs}.mjs; end up at
    // Contents/Resources/{cli,runtime,docs}.
    // The Apple AI helper is built only on macOS (scripts/build-apple-ai.mjs).
    // The ASR helper is resolved from `process.resourcesPath/tools/asr` by the
    // main process, so preserve the tools parent and its dylib runtime folder.
    extraResource: ['./cli', './runtime', './docs', ...(process.platform === 'darwin' ? ['./dist/apple-ai'] : []), ...(existsSync('./dist/tools') ? ['./dist/tools'] : [])],
    osxSign: process.env.SKIP_SIGN ? undefined : {},
    osxNotarize:
      process.env.APPLE_ID && process.env.APPLE_PASSWORD && process.env.APPLE_TEAM_ID
        ? {
          appleId: process.env.APPLE_ID,
          appleIdPassword: process.env.APPLE_PASSWORD,
          teamId: process.env.APPLE_TEAM_ID,
        }
        : undefined,
    windowsSign: sign,
  },
  makers: [
    new MakerZIP({}, ['darwin']),
    new MakerSquirrel({
      name: channel === 'stable' ? 'OrbitalStudio' : 'OrbitalStudioBeta',
      authors: 'Orbital Studio',
      description: 'The professional video editor built for agents',
      exe: `${productName}.exe`,
      setupExe: `${productName.replaceAll(' ', '-')}-${process.arch}-Setup.exe`,
      setupIcon: channel === 'stable' ? './assets/icon.ico' : './assets/icon-beta.ico',
      loadingGif: './assets/install-spinner.gif',
      noMsi: true,
      windowsSign: sign,
    }),
    new MakerDMG({
      name: `${productName.replaceAll(' ', '-')}-${process.arch}`,
      icon: channel === 'stable' ? './assets/icon.icns' : './assets/icon-beta.icns',
      // Dark, on-brand window; @2x sibling is picked up automatically for retina.
      background: './assets/dmg-background.png',
      iconSize: 120,
      additionalDMGOptions: {
        'background-color': '#1c1c1c',
        window: { size: { width: 658, height: 498 } },
      },
      contents: (opts) => [
        { x: 188, y: 217, type: 'file', path: opts.appPath },
        { x: 470, y: 217, type: 'link', path: '/Applications' },
      ],
    }),
  ],
  publishers: [
    new PublisherGithub({
      repository: { owner: 'ngominhtrungcmag', name: 'editor' },
      draft: true,
    }),
  ],
  hooks: {
    // Electron derives the runtime channel from the manifest copied by Forge.
    readPackageJson: async (_config, manifest) => ({ ...manifest, version }),
    prePackage: async () => {
      if (process.platform === 'win32' && !process.env.SKIP_SIGN && !sign) {
        throw new Error(
          'Windows signing needs WINDOWS_SIGNTOOL_PATH, WINDOWS_SIGN_DLIB and WINDOWS_SIGN_METADATA; set SKIP_SIGN=1 for an unsigned build.',
        );
      }
    },
    preMake: async () => ensure7zip(),
  },
};



function windowsSign() {
  if (process.platform !== 'win32' || process.env.SKIP_SIGN) {
    return undefined;
  }

  const {
    WINDOWS_SIGNTOOL_PATH: signToolPath,
    WINDOWS_SIGN_DLIB: dlib,
    WINDOWS_SIGN_METADATA: metadata
  } = process.env;

  if (!signToolPath || !dlib || !metadata) {
    return undefined;
  }

  return {
    signToolPath,
    automaticallySelectCertificate: false,
    signWithParams: ['/dlib', dlib, '/dmdf', metadata],
    timestampServer: 'http://timestamp.acs.microsoft.com',
    hashes: ['sha256'],
  } as unknown as MakerSquirrelConfig;
}

function ensure7zip() {
  if (process.platform !== 'win32') return;
  const require = createRequire(__filename);
  const winstaller = require.resolve('electron-winstaller/package.json', {
    paths: [dirname(require.resolve('@electron-forge/maker-squirrel/package.json'))],
  });
  const vendor = join(dirname(winstaller), 'vendor');
  for (const ext of ['exe', 'dll']) {
    const target = join(vendor, `7z.${ext}`);
    if (!existsSync(target)) copyFileSync(join(vendor, `7z-${arch()}.${ext}`), target);
  }
}

export default config;
