# S10-02 – Signing, Updater, and Upgrade Evidence

- **Date**: 2026-12-20
- **OS / Arch**: `darwin` / `arm64`
- **Package Version**: `@orbital/desktop@0.216.1-beta.5`

## 1. Signing & Notarization Audit

- **macOS (`apps/desktop/forge.config.ts`)**:
  - `osxSign` is enabled when `SKIP_SIGN` is unset.
  - `osxNotarize` is enabled when `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID` are provided.
- **Windows (`apps/desktop/forge.config.ts`)**:
  - `prePackage` hook fails closed unless `SKIP_SIGN=1` or all three Azure Trusted Signing / SignTool env vars (`WINDOWS_SIGNTOOL_PATH`, `WINDOWS_SIGN_DLIB`, `WINDOWS_SIGN_METADATA`) are present.
- **Packaged `.app` Signature Verification**:
  - Command: `codesign --verify --deep --strict --verbose=2 "apps/desktop/out/Orbital Studio-darwin-arm64/Orbital Studio.app"`
  - Observed output: `code has no resources but signature indicates they must be present` (expected for unsigned `SKIP_SIGN=1` local build).
  - **Status**: `HOLD` for production signing/notarization until Apple Developer ID & Windows signing certificates are provisioned in release CI.

## 2. Updater & Squirrel Audit

- **`apps/desktop/src/main.ts`**:
  - `handleSquirrelEvent()` runs at startup before creating windows or starting services, handling `--squirrel-install`, `--squirrel-updated`, `--squirrel-uninstall`, `--squirrel-obsolete`.
  - `update-electron-app` (`updateElectronApp`) is wired for auto-updates.
  - `app.setPath("userData", join(app.getPath("appData"), "Diffusion Studio"))` preserves existing user profiles across the `Diffusion Studio` -> `Orbital Studio` rebrand.
- **Updater / Squirrel Tests**:
  - `npm --prefix apps/desktop exec -- vitest run src/squirrel.test.ts src/upgrade-profile.test.ts` — **PASS** (`squirrel.test.ts`: `3/3` tests).
  - **Live GitHub Releases feed**: `HOLD` (`BLOCKED`) until a signed release artifact is published to GitHub Releases (clean-profile launch of `0.216.1-beta.5` queried `https://update.electronjs.org/ngominhtrungcmag/editor/darwin-arm64/0.216.1-beta.5` and returned `SQRLUpdaterErrorDomain` code `5` as expected without a published release).

## 3. Clean-Profile & Upgrade Tests

- **Clean profile & legacy profile upgrade (`apps/desktop/src/upgrade-profile.test.ts`)**: **PASS** (`2/2` tests).
  - Clean profile boot initializes `CredentialVault` and `OAuthTokenVault` with empty defaults and `authenticated: false`.
  - Upgrade from previous version's profile preserves `CredentialVault` v1 credentials and `allowLocalAgents` policy, `OAuthTokenVault` v1 encrypted session and token metadata, and project `package.json`, `assets.yml`, and `index.tsx` compatible with `buildProjectSyncPayload`.

## 4. Canonical Skills & Docs Staging Restoration

- Restored all 5 P0 skills into canonical `docs/skills/` (`orbital.md`, `orbital-compose.md`, `orbital-check.md`, `orbital-capture.md`, `orbital-render.md`) and updated `apps/cli/src/skills.test.ts` to validate `docs/skills/`.
- `npm --prefix apps/desktop run stage:docs` — exited `0` (staged all 5 `orbital*.md` skills into `apps/desktop/docs/skills/`).
- `npm run test --workspace=@orbital/cli` — **PASS** (`9` test files, `54/54` tests including `skills.test.ts` `5/5`).
- `npm run check --workspace=@orbital/desktop` — exited `0`.
