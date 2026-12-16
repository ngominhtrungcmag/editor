# Orbital Studio Tauri 2

The macOS Tauri 2 host builds with Wry and the system WKWebView. From the repository root, with the monorepo dependencies, Bun, Rust and the macOS command-line tools installed:

```sh
cargo install tauri-cli --version 2.13.0 --locked
npm run dev:desktop:tauri2
npm run build:desktop:tauri2
npm run make:tauri2
```

The launcher calls the Cargo Tauri CLI and builds a local frontend and two Bun sidecars. The app bundle is written under `apps/desktop-tauri2/target/release/bundle/macos/` with a local ad hoc signature. Tauri 2 has its own application data, credential service, MCP discovery file and private BYOK socket. The installed CLI aliases are `diffusion-tauri2` and `dapi-tauri2`. Agent configurations register the server as `diffusion-tauri2`. Its callback scheme is `orbital-tauri2`. OAuth remains gated pending deployment of the Tauri 2 redirect and PKCE initiation.

```sh
node --test scripts/tauri2/launch.test.mjs scripts/tauri2/offline-audio.test.mjs
cargo test --locked --manifest-path apps/desktop-tauri2/Cargo.toml
bun test scripts/tauri2/chat-memory.test.ts scripts/tauri2/vault.test.ts
```

Run the first frontend build before running Cargo tests in a fresh checkout. Loopback and BYOK socket tests need permission to bind local sockets.

The Tauri 2 frontend rasterizes HTML paint through WKWebView's SVG foreign-object rendering. Transient image failures are retried in preview and on the next export. Remote images must be readable by WebKit under the app's existing browser policies. A cross-origin image can display normally and still require CORS permission for canvas export. If the image server does not allow CORS, import the image as a project asset.

Tauri 2 prepares audio on the scene frame clock before encoding video. It reads PCM from the completed Web Audio render and submits bounded chunks alongside video, so the WebM muxer can write during export. The audio pass allocates a full-length PCM mix before video encoding begins.

### MCP media limits

MCP export allows up to 180 seconds for the renderer and 195 seconds for the full request, including the private media handoff. Other renderer tools retain a 30-second renderer deadline and a 35-second request deadline. MCP export and preview media are limited to 4 MiB per request and use a private temporary output folder. Use the editor’s export controls when the output exceeds the MCP transfer limit.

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
