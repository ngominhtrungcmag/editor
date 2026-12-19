# M5.00 Phase 2 Tauri 2 export capability

**Historical system preflight HOLD.** The planned MCP export driver uses Tauri 2’s local service, which binds an ephemeral IPv4 loopback listener before it can serve export requests. Both checks failed with `EPERM`. The second check used Python’s direct socket API to isolate the failure to `bind(2)` before `listen(2)`. The runbook §6.4 stop applied. [Raw preflight](preflight.txt) · [Production service](../../../../apps/desktop-tauri2/src/services.rs#L117)

The preflight ran at `beb7a2d` on macOS 27.4 (`26D5036g`), arm64, with Node 26.15.0, macOS SDK 27.3 and FFmpeg 9.1. Tracked app and package inputs were clean at intake. The installed release bundle was located but its provenance and runtime capabilities were unverified. The checks used ephemeral ports, closed their socket handles on exit, and made no outbound connections. No app, sidecar or benchmark was launched. No temporary files, fixtures or build outputs were created.

At that checkpoint, WebCodecs encode/decode, AVC/AAC MP4 file output, and production HTML fallback pixels and their negative control were unverified. The seven required workloads had no fixture manifests, independent decoded media, or cold and warm measurements. [Phase 2 gates](../../PLAN.md#m5--native-headless-rendering-và-encoding)

## Resume after the manager socket controls

Both manager loopback controls passed at `beb7a2d`. The worker controls in [preflight.txt](preflight.txt) are historical. The capability harness goes straight to the packaged UI workflow in the desktop session. It drives the same save picker, positioned writes, and Rust commit used by normal exports. MCP uses a separate in-memory transfer path.

The probe has two copied synthetic projects with a fixed one-second work area at 1280×720 and 30 fps. Both decode blue-to-green VP9 footage and mix a 440 Hz WAV tone. The treatment adds a magenta HTML-only region over the scene fill. The control omits that layer and must decode to the dark scene fill in the same region. The harness records TSX and asset SHA-256, app identity and executable hashes, checkout and dirty state, decoded frame timestamps, pixel counts, AAC packet and decoded endpoints, and tone checks. A successful gate requires AVC/AAC MP4, 30 decoded frames, both expected regions in the first and last frames, a decoded 440 Hz tone, and A/V endpoints within one frame. Bundle hashes identify the binary used. A checkout SHA alone cannot establish its build provenance. [Capability harness](../../../../scripts/benchmarks/m500-tauri-capability.py)

### Replay in an authorized desktop session

Use a clean macOS arm64 GUI account without real projects, credentials, or existing Orbital launch state, with all external network links disconnected and loopback available. The script adds a loopback-only Seatbelt policy to the copied app process and uses a temporary home. Keep the desktop disconnected for the lifetime of the AppKit and WebKit helpers. Do not sign in or open agent features. Run from the repository root with Python 3.12 and the local FFmpeg/ffprobe installation with `libvpx-vp9` available.

```sh
set -o pipefail
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
/opt/homebrew/bin/python3.12 scripts/benchmarks/m500-tauri-capability.py --self-test
report="$(mktemp docs/rust-migration/evidence/m500-tauri/capability.XXXXXX)"
/opt/homebrew/bin/python3.12 scripts/benchmarks/m500-tauri-capability.py \
  --run 'apps/desktop-tauri2/target/release/bundle/macos/Orbital Studio Tauri 2.app' \
  --isolated-offline-desktop \
  | tee "$report"
```

For each printed arm, choose **Open project…** on the fixture dashboard, use `Cmd+Shift+G` to enter only the printed synthetic directory, and choose **Trust and Run**. Select the scene and open **Export Video**. Confirm MP4, H.264, 720p, 30 fps, and AAC enabled at 48 kHz. In the save dialog use `Cmd+Shift+G` to enter the printed `output` directory and enter the printed filename. Open the second project from the dashboard when its prompt appears. The harness reads the committed files and exits after the two checks. If the UI refuses to open or save, record the arm, action, and visible error, then press `Ctrl+C`. The launcher stops its process group and removes its temporary copies and exact native launch paths on exit. Keep the text report and end the isolated GUI session to release any GUI-service-owned WebKit helpers. Preserve the first error and root-cause evidence before deciding whether a minimal second round is warranted.

The manager's current account already contains native launch state. Preserve it and use the separate desktop for this stock-bundle replay. The launcher derives its lock directory from Darwin `confstr` and its lock and socket names from the embedded Tauri identifier. `HOME`, `CFFIXED_USER_HOME`, and `TMPDIR` do not override that directory, and editing the copied plist cannot replace the embedded identifier. A same-account diagnostic route would require a fresh disposable build with a unique embedded ID, an asserted private application data path, and isolated WebKit and credential handling. The archived P2 fixture used those controls with a source build. The current stock bundle cannot provide them through launch arguments. [Native launch code](../../../../apps/desktop-tauri2/src/main.rs#L141) · [Archived isolation fixture](../p2dec-verification.md#release-fixture-and-preflight).

### Worker verification and disposition

**HOLD.** The local oracle self-test passed with synthetic VP9/AAC MP4, including swapped-arm rejection and AVC codec rejection. The locally available Tauri app passed strict signature verification and reports bundle version `0.1.0`. Its correspondence to this checkout has yet to be established. The managed worker has no authorized GUI launch path for this isolated run, so the production WKWebView capability probe awaits desktop replay. No timed trials were run. A successful two-arm replay would permit baseline work once the measured bundle's provenance is established. It would leave the seven-case coverage, stage timing and attributable WebKit RSS gates to the baseline campaign. [Worker evidence](worker-verification.txt)

### 2026-12-17 HOLD

The manager's checkout was dirty at `beb7a2d`. The account's Darwin user temp directory already contained `orbital`, and the desktop hosts share a Keychain service. The production GUI remained untested. No baseline was collected and no native export spike was started.

The GUI probe and offline self-test share a validator for `studio.orbital.editor` and `orbital-desktop-tauri2`. The self-test covers rejection of the prior Tauri ID, the Electron ID and an incorrect executable. The manager owns the raw self-test evidence for this revision.
