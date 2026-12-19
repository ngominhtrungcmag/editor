# Orbital Studio Tauri 2

The macOS Tauri 2 host builds with Wry and the system WKWebView. From the repository root, with the monorepo dependencies, Rust and the macOS command-line tools installed:

```sh
cargo install tauri-cli --version 2.13.0 --locked
npm run dev:desktop:tauri2
npm run build:desktop:tauri2
npm run make:tauri2
```

The launcher calls the Cargo Tauri CLI and builds a local frontend and two sidecars with the verified Bun 1.4.5 compiler for the architecture running Node. The first build can fetch Bun from the official release. To prewarm the private cache, run `node scripts/tauri2/pinned-bun.mjs` online. Reuse the same absolute `XDG_CACHE_HOME` if set, or the default `~/Library/Caches`, and set `ORBITAL_TAURI2_BUN_OFFLINE=1` for offline builds. Use a cache path on the macOS startup data volume (the same volume as `/private`) with directories protected from modification by other users. The path must be free of symlink components and colons, which separate `PATH` entries. The launcher verifies the cached executable by SHA-256 and fails if the cache entry is invalid or missing offline.

The bundle targets macOS 14.0. Local ad hoc packaging and GUI smoke were verified on arm64 macOS 27.4. Runtime checks on macOS 14 and Intel, Developer ID signing, notarization, stapling and clean-machine Gatekeeper verification remain pending. [S19 verification](../../docs/rust-migration/evidence/s19-bun.md)

The launcher writes and ad hoc signs `apps/desktop-tauri2/target/release/bundle/macos/Orbital Studio Tauri 2.app`. The `studio.orbital.editor` bundle ID selects its application data and MCP discovery file. The CLI command and agent configuration key are both `orbital`. The private BYOK socket uses its own directory. The callback scheme remains `orbital-tauri2`, and OAuth remains gated pending deployment of the Tauri 2 redirect and PKCE initiation. See the migration and installation gates in the [Orbital transition plan](../../docs/orbital-transition.md).

```sh
node --test scripts/tauri2/launch.test.mjs scripts/tauri2/offline-audio.test.mjs
( pinned_bun="$(node scripts/tauri2/pinned-bun.mjs)" &&
  PATH="${pinned_bun%/*}:$PATH" cargo test --locked --manifest-path apps/desktop-tauri2/Cargo.toml )
node scripts/tauri2/pinned-bun.mjs -- test scripts/tauri2/chat-memory.test.ts scripts/tauri2/vault.test.ts
```

Run the first frontend build before running Cargo tests in a fresh checkout. The Cargo command puts the verified Bun first on `PATH` for diagnostics that invoke `bun` directly. Loopback and BYOK socket tests need permission to bind local sockets.

The Tauri 2 frontend rasterizes HTML paint through WKWebView's SVG foreign-object rendering. Transient image failures are retried in preview and on the next export. Remote images must be readable by WebKit under the app's existing browser policies. A cross-origin image can display normally and still require CORS permission for canvas export. If the image server does not allow CORS, import the image as a project asset.

Tauri 2 prepares audio on the scene frame clock before encoding video. It reads PCM from the completed Web Audio render and submits bounded chunks alongside video, so the WebM muxer can write during export. The audio pass allocates a full-length PCM mix before video encoding begins.

### MCP media limits

MCP export allows up to 180 seconds for the renderer and 195 seconds for the full request, including the private media handoff. Other renderer tools retain a 30-second renderer deadline and a 35-second request deadline. MCP export and preview media are limited to 4 MiB per request and use a private temporary output folder. Use the editor’s export controls when the output exceeds the MCP transfer limit.

### Electron MCP rollback

With both apps closed, run the cutover executable with `--electron-migration rollback <absolute Tauri profile path>`. It restores journaled MCP registrations before retaining the migrated profile under the `.rollback` suffix. If an agent registration was customized after migration, the command identifies the agent and leaves the profile in place. Restore that agent’s original Electron registration or its exact migrated entry before retrying.

### Signed updater fixture

Run `node scripts/tauri2/updater-fixture.mjs --check` to build the fixture and check its isolation without opening a window. Omit `--check` to open the app and select **Install** in the native update dialog. With `--hidden`, use **Open Orbital Studio** from the tray to resume the deferred prompt. Quit the fixture to verify its receipt and remove its private build and profile. The fixture uses an ephemeral signing key, a loopback-only server, an ad hoc binary and a receipt-only installer.

### Packaged smoke test

Run from the repository root in a macOS desktop session with Node 22.18 or newer and `ffmpeg` on `PATH`.

```sh
node scripts/tauri2/launch.mjs smoke
node scripts/tauri2/smoke.mjs
```

The launcher packages the test fixture under `apps/desktop-tauri2/target/smoke/` with its own application and Keychain identifiers, private BYOK socket namespace, and an ephemeral WKWebView data store. The runner creates a private temporary home, opens the bundle, and confirms the dashboard’s New project control is visible and can open the editor. In the **Orbital Studio Tauri 2 Smoke** window, choose **Import Media**, **Trust and Run**, and **Share Screenshot** as prompted, then close the window when the terminal asks. The runner verifies the native JSX edit, the reopened project and imported audio, both HTML paint colors in the offline capture, the decoded MP4 and the realtime window screenshot, the synthetic tone in the MP4 audio track, and a zero-status app exit. It removes the isolated project and media files on exit. The fixture checks 4K rasterization, recovery after an oversized request, image retry after a synthetic readback failure, and stereo PCM with a mono source mixed into both channels. One color block is drawn entirely by a CSS pseudo-element.

To check the ordinary packaged app's boot and clean close, use a disposable macOS login or VM and run:

```sh
npm run make:tauri2
node scripts/tauri2/smoke.mjs --boot-only
```
