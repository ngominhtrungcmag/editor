# M8 desktop benchmark

The sections below preserve each phase's commands and observations as historical records. The final release results and review cleanup commands are at the end. Reusing a historical output path can overwrite raw evidence.

## Original two-shell benchmark

The benchmark used fresh macOS arm64 bundles. Tauri + CEF was locally signed and passed strict deep signature verification. Electron was packaged with Node 22.

| Metric | Tauri + CEF | Electron |
| --- | ---: | ---: |
| Bundle bytes (one bundle per shell) | 380,034,315 | 402,560,873 |
| Valid launch and idle samples | 2 of 3 | 3 of 3 |
| Matched editor edit/reload peak RSS | 0 samples | 0 samples |

| Trial | Tauri window (ms) | Tauri idle tree (KiB) | Electron window (ms) | Electron idle tree (KiB) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 2,455 | 702,208 | 1,953 | 552,112 |
| 2 | 533 (excluded) | 684,272 (excluded) | 654 | 513,328 |
| 3 | 394 | 1,133,648 | 654 | 511,744 |

Tauri trial 2 exposed a window and then failed at startup. The placeholder loaded and CEF logged a failed initial main-frame app navigation before the editor HTML or bridge ran. Trials 1 and 3 logged `app module loaded`. The failure log omitted Chromium's error code. Both trial 2 readings are excluded from the valid Tauri sample count.

The benchmark did not instrument renderer routes. It collected startup window and idle process measurements. It did not open a matched editor fixture or collect edit/reload peak RSS. Launch order alternated across fresh processes and disposable homes. OS file caches were uncontrolled. Window time runs from process launch to the first visible, non-minimized standard window reported by System Events. Idle RSS sums the root and descendant processes 30 seconds after window detection and can double-count shared pages. Bundle size sums unique regular-file inodes and excludes symlinks.

## December 15 packaged startup recheck

The worker staged current sources and isolated copied dependencies. The stock make attempt built the UI and both Bun executables, then hit the Tauri CLI FSEvents watch error inside the sandbox. The staged desktop suite passed 43 of 44 unit checks after correcting CMake and Ninja discovery. The remaining test hit a sandbox denial binding loopback. The worker could not obtain escalation for either command or System Events. The packaged compiler integration and native compiler contract suites passed 2 of 2 and 6 of 6.

Manager-6 built one 534.83 MiB stock app with `npm run make`. Local signing and independent strict deep verification passed, and `lipo -archs` confirmed arm64. The first isolated app launch logged module readiness after cancelling the stalled initial load and retrying. Three further stock launches logged module readiness after manual denial of the Keychain dialog. Accessibility denied automation, leaving zero valid stock window and interaction results. The GUI-session Cargo rerun passed 44 of 44 unit and 2 of 2 entry-point tests.

The first diagnostic GUI attempt failed in the JavaScript CoreGraphics bridge before collecting windows. A compiled CoreGraphics probe then enumerated on-screen layer-zero windows by the app PID. The next three trials used fresh disposable homes and Chromium's mock Keychain in the staged diagnostic package. All reached the app module on the original navigation. Diagnostic idle measurements, including the v4 interaction trials, followed a five-second wait after window and module readiness. The separate mock-stock trials used 30 seconds.

| Trial | Window (ms) | App module (ms) | Idle RSS (KiB) | Idle processes | JS sidecars |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 525 | 525 | 709,376 | 6 | 0 |
| 2 | 530 | 731 | 694,432 | 6 | 0 |
| 3 | 527 | 527 | 695,280 | 6 | 0 |

These diagnostic readings document the Keychain comparison. The matched two-shell edit/reload benchmark has zero new samples.

The stock build and test ran from the repository root in the active offline macOS GUI session.

```sh
cd apps/desktop-tauri/target/m8-resume-1215
app="source/apps/desktop-tauri/target/release/bundle/macos/Orbital Studio.app"
sh build-env.sh npm run make &&
  node source/scripts/tauri/sign-local.mjs "$app" &&
  codesign --verify --deep --strict "$app" &&
  python3 smoke.py "$app" --trials 1 --idle 5
sh build-env.sh cargo test --manifest-path apps/desktop-tauri/Cargo.toml
```

The diagnostic comparison followed the stock build and Cargo suite and used the staged mock. Launch logs and process measurements are in `smoke-diagnostic-mock-v2.jsonl` and the per-trial `app.log` paths it lists.

```sh
sh diagnostic-make.sh &&
  python3 smoke.py diagnostic.app --trials 3 --idle 5 --window-only --mock-keychain
```

The isolated uninstrumented comparison uses registry alpha.8, the mock Chromium secret store and a staged native executable that refuses default Keychain lookup. The script verifies the signed package and checks that the executable has no default-Keychain lookup import. Its disposable-home guard limits launches to the source stage.

```sh
sh mock-stock-make.sh &&
  python3 smoke.py mock-stock.app --trials 3 --idle 30 --window-only
```

All three uninstrumented mock trials passed. Window times were 2,262, 537 and 528 ms. Module times were 2,262, 742 and 528 ms. Each idle tree contained six processes and zero JS sidecars.

For a renderer-only interaction check without macOS Accessibility access, the separate diagnostic package opens the existing local-projects dashboard, activates New project and checks for the canvas on the project route and the native `Untitled` draft record. The first two interaction runs reached module readiness and zero idle JS but timed out during the action. The second identified the missing Local projects link on the default guest dashboard. The third clicked New project, confirmed the native draft and reached module readiness after navigation. Its initial title assertion used visible text, which omits the editor's input value. The revised harness uses the same staged home and native vault guards as the uninstrumented mock.

```sh
sh interaction-v2-make.sh v3 &&
  python3 smoke.py diagnostic-interaction.app --trials 3 --idle 5 --window-only --mock-keychain --cef-interaction
```

All three revised interaction trials passed. The renderer activated New project and confirmed the canvas on the project route. The runner checked the matching `Untitled` draft record in each disposable home.

| Trial | Window (ms) | App module (ms) | Idle RSS (KiB) | Idle processes | JS sidecars |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 2,275 | 2,275 | 690,928 | 6 | 0 |
| 2 | 564 | 564 | 695,600 | 6 | 0 |
| 3 | 303 | 511 | 694,000 | 6 | 0 |

Later M8 runs can reuse `build-env.sh` for the isolated toolchain, `smoke.py` for fresh per-trial homes and JSONL evidence, and `window-probe.c` for PID-only CoreGraphics visibility. The smoke runner captures process counts and RSS before editor interaction and terminates each launch group. The stage retains separate `stock.app`, `mock-stock.app` and diagnostic artifacts. The mock and diagnostic apps are intended for offline fixture runs. The production signed-app ACL and benchmark gates require their own verification.

## Original benchmark recipe

The original staging runner used fresh arm64 bundles in the staged `source/apps` paths and ran these build and verification commands from the staged source root. The renderer was configured with a synthetic public client key and a loopback endpoint.

```sh
(cd apps/desktop-tauri && node ../../node_modules/@tauri-apps/cli/tauri.js build --bundles app --no-sign --ci)
app="apps/desktop-tauri/target/release/bundle/macos/Orbital Studio.app"
node scripts/tauri/sign-local.mjs "$app"
codesign --verify --deep --strict "$app"
npm run package --workspace=@diffusionstudio/desktop -- --arch arm64
```

The original runner used `tauri.ready` and `electron.ready` marker files after build and verification. It ran `python3 measure.py --self-test` and `python3 measure.py /path/to/stage` in the offline macOS GUI session with System Events Automation and Accessibility. The runner emitted JSONL and printed the results directory. A failed renderer smoke yields a nonzero exit while retaining raw timings and logs. The script checks known real-home profile roots for metadata changes. This guard may miss writes to existing nested files.

```python
"""Cold app-window benchmark. Run from the active offline macOS GUI session."""

import json
import os
import platform
import plistlib
import pwd
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def command(*args, env=None):
    return subprocess.check_output(args, text=True, timeout=8, env=env).strip()


def unique_bytes(bundle):
    files = {}
    for item in bundle.rglob("*"):
        if not item.is_symlink() and item.is_file():
            info = item.stat()
            files[info.st_dev, info.st_ino] = info.st_size
    return sum(files.values())


def tree_rss(rows, pid):
    pids = {pid}
    while True:
        descendants = {child for child, parent, _ in rows if parent in pids}
        if descendants <= pids:
            return sum(rss for child, _, rss in rows if child in pids)
        pids.update(descendants)


def visible(pid):
    return command("osascript", "-e", f'''
tell application "System Events"
    set matchingProcesses to every application process whose unix id is {pid}
    if (count of matchingProcesses) is 0 then return false
    if visible of item 1 of matchingProcesses is false then return false
    repeat with candidate in windows of item 1 of matchingProcesses
        if value of attribute "AXSubrole" of candidate is "AXStandardWindow" and ¬
            value of attribute "AXMinimized" of candidate is false then return true
    end repeat
    return false
end tell
''') == "true"


def record(**result):
    print(json.dumps(result), flush=True)


def profile_metadata(home):
    metadata = {}
    for relative in (
        "Library/Application Support/Diffusion Studio",
        "Library/Application Support/studio.diffusion.orbital",
        "Library/Application Support/studio.diffusion.editor",
        "Library/Caches/studio.diffusion.orbital",
    ):
        path = home / relative
        try:
            info = path.lstat()
            metadata[relative] = (info.st_ino, info.st_mtime_ns, info.st_ctime_ns)
        except FileNotFoundError:
            metadata[relative] = None
    return metadata


def sample(shell, trial, executable, account, output):
    profile = output / f"{shell}-{trial}"
    profile.mkdir(mode=0o700)
    (profile / "Library/Application Support").mkdir(parents=True)
    (profile / "Library/Caches").mkdir()
    (profile / "tmp").mkdir()
    env = {
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "USER": account.pw_name, "LOGNAME": account.pw_name,
        "HOME": str(profile), "CFFIXED_USER_HOME": str(profile), "TMPDIR": str(profile / "tmp"),
    }
    native_home = command("osascript", "-l", "JavaScript", "-e",
                          "ObjC.import('Foundation'); ObjC.unwrap($.NSHomeDirectory())", env=env)
    if Path(native_home).resolve() != profile.resolve():
        raise RuntimeError(f"Foundation ignored the disposable home: {native_home}")
    expected_profile = profile / {
        "tauri": "Library/Caches/studio.diffusion.orbital/cef",
        "electron": "Library/Application Support/Diffusion Studio",
    }[shell]
    args = [executable]
    if shell == "electron":
        args.extend([f"--user-data-dir={expected_profile}", "--use-mock-keychain"])
    env["ORBITAL_CEF_STARTUP_TRACE"] = "1"
    log = profile / "app.log"
    with log.open("wb") as stream:
        started = time.monotonic()
        app = subprocess.Popen(args, cwd=profile, env=env, start_new_session=True,
                               stdin=subprocess.DEVNULL, stdout=stream, stderr=stream)
        try:
            while app.poll() is None and time.monotonic() - started < 45:
                if visible(app.pid):
                    window_ms = round((time.monotonic() - started) * 1000)
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError(f"No standard window within 45s (exit={app.poll()})")
            time.sleep(30)
            if app.poll() is not None or not visible(app.pid):
                raise RuntimeError("Window disappeared before the idle sample")
            rows = [tuple(map(int, row.split()))
                    for row in command("ps", "-axo", "pid=,ppid=,rss=").splitlines()]
            rss = tree_rss(rows, app.pid)
            if rss <= 0 or app.poll() is not None:
                raise RuntimeError("Process tree disappeared during idle sampling")
            if not expected_profile.is_dir() or not expected_profile.resolve().is_relative_to(profile):
                raise RuntimeError("Expected app profile was not created inside the sample home")
            record(shell=shell, trial=trial, window_ms=window_ms, idle_rss_kib=rss)
            if shell == "tauri":
                markers = log.read_text(errors="replace").splitlines()
                ready = ("orbital-boot: app module loaded" in markers
                         and "orbital-boot: module initialization failed" not in markers)
                record(shell=shell, trial=trial, smoke="renderer-module", passed=ready)
                return ready
            return True
        finally:
            try:
                os.killpg(app.pid, signal.SIGTERM)
                app.wait(timeout=5)
            except ProcessLookupError:
                app.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(app.pid, signal.SIGKILL)
                app.wait(timeout=5)
            # The leader can exit before helpers in the same process group.
            try:
                os.killpg(app.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


def main(stage):
    account = pwd.getpwuid(os.getuid())
    if (platform.system(), platform.machine()) != ("Darwin", "arm64"):
        raise RuntimeError("Run on macOS arm64")
    if Path("/dev/console").stat().st_uid != os.getuid():
        raise RuntimeError("Run in the active macOS GUI session")
    home = Path(account.pw_dir)
    command("osascript", "-e",
            'tell application "System Events" to count windows of (first application process whose frontmost is true)')
    output = Path(tempfile.mkdtemp(prefix="m8-results-", dir=stage))
    record(results_directory=str(output))
    source = stage / "source/apps"
    bundles = {
        "tauri": source / "desktop-tauri/target/release/bundle/macos/Orbital Studio.app",
        "electron": source / "desktop/out/Orbital Studio-darwin-arm64/Orbital Studio.app",
    }
    executables = {}
    for shell, bundle in bundles.items():
        try:
            if (stage / f"{shell}.ready").read_text().strip() != "ready":
                raise RuntimeError("Fresh build marker is missing")
            with (bundle / "Contents/Info.plist").open("rb") as stream:
                executable = bundle / "Contents/MacOS" / plistlib.load(stream)["CFBundleExecutable"]
            if command("lipo", "-archs", str(executable)) != "arm64":
                raise RuntimeError("Main executable must be arm64 only")
            record(shell=shell, bundle_bytes=unique_bytes(bundle))
            executables[shell] = executable
        except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
            record(shell=shell, phase="bundle", error=str(error))
    failed = len(executables) != len(bundles)
    for trial in range(1, 4):
        order = list(executables)
        if trial % 2 == 0:
            order.reverse()
        for shell in order:
            before = profile_metadata(home)
            try:
                if not sample(shell, trial, executables[shell], account, output):
                    failed = True
            except (OSError, RuntimeError, subprocess.SubprocessError) as error:
                record(shell=shell, trial=trial, phase="window/idle", error=str(error))
                failed = True
            finally:
                if profile_metadata(home) != before:
                    raise RuntimeError("Metadata changed at a known app location outside the sample home")
    return int(failed)


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        assert tree_rss([(3, 2, 7), (1, 0, 10), (2, 1, 5), (4, 0, 100)], 1) == 22
        assert tree_rss([(4, 0, 100)], 1) == 0
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "file").write_bytes(b"123")
            os.link(root / "file", root / "link")
            (root / "alias").symlink_to(root / "file")
            assert unique_bytes(root) == 3
            before = profile_metadata(root)
            existing = root / "Library/Application Support/Diffusion Studio"
            existing.mkdir(parents=True)
            after = profile_metadata(root)
            assert before != after
            assert after == profile_metadata(root)
    else:
        sys.exit(main(Path(sys.argv[1]).resolve()))
```

## M8 dashboard renderer verification

The dashboard phase measured the renderer in Chrome. It collected no packaged startup or edit/reload benchmark samples.

- `npm test -w @diffusionstudio/web -- src/lib/tauri-desktop.test.ts` passed 23/23. The final combined run, `npm test -w @diffusionstudio/web -- src/lib/tauri-desktop.test.ts src/components/dashboard/tauri-guest.test.ts`, passed 26/26 in two files. The three guest behavior tests cover recent ordering, search and Drafts filtering.
- `npm run build -w @diffusionstudio/web` and `npm exec -w @diffusionstudio/web -- vite build --mode tauri --base=./ --outDir ../../tauri-renderer --emptyOutDir` each passed in the private source copy with synthetic public client settings and loopback endpoints. Vite reported a chunk above 500 kB in both builds.
- `node apps/desktop-tauri/target/m8-resume-1215/dashboard.i0LJF8/render.mjs` hit sandbox `EPERM` before launch and the approval request failed. The manager ran the isolated mock bridge in headless Chrome. The first run hit a resolver error, and the next passed 21 assertions before detecting blocked Sentry telemetry. The final manager run passed 24/24 with 12 existing Sentry envelope attempts blocked, zero HTTP errors and zero uncaught renderer exceptions. Checks covered 320, 768, 1024 and 1440 px, keyboard search focus, loading and retry, project picker cancellation, create deduplication, recent opening, explicit MCP copy and restricted navigation. The Home and Settings PNGs in the stage precede the final contrast adjustment. The secondary button tokens yield 16.20:1 in light mode and 13.74:1 in dark mode at rest. Both builds passed after the adjustment. Native interaction and previously enabled BYOK startup were outside the Chrome fixture.
- `git diff --check` passed. Phase snapshots, logs and the compact patch are under `apps/desktop-tauri/target/m8-resume-1215/dashboard.i0LJF8`. Initial nested dependency copies failed where stage directories were missing. Copying only the dependencies for the three workspace apps resolved the staging error.

## M8 local flows verification

The flows phase staged its source under `apps/desktop-tauri/target/m8-resume-1215/flows/source` and collected functional smoke evidence. It collected zero two-shell benchmark samples.

| Command | Result |
| --- | --- |
| `node --test scripts/tauri/*.test.mjs` | Worker 11/12 with chat listener unavailable. Manager 12/12. |
| `bun test scripts/tauri/*.test.ts` | Worker 4/5 with Unix-socket bind denied. Manager 5/5. |
| `npm test -w @diffusionstudio/web -- src/dapi src/lib/tauri-desktop.test.ts src/components/dashboard/tauri-guest.test.ts` | 75/75 across 10 files. |
| `npm exec -w @diffusionstudio/web -- vite build --mode tauri --base=./ --outDir ../desktop-tauri/web --emptyOutDir` | Passed with the existing Vite chunk-size warning. |
| `cargo test --manifest-path apps/desktop-tauri/Cargo.toml` | First worker run lacked renderer output. Retry passed 45/46 unit tests, with loopback bind denied. |
| `cargo test --manifest-path apps/desktop-tauri/native-compile/Cargo.toml` | 6/6 native compiler contract tests. |
| `python3 smoke.py --self-test` | Passed the local fixture and PNG checks. |
| `git diff --check` | Passed. |

The flows commands ran from the repository root in the GUI-capable session.

```sh
phase=apps/desktop-tauri/target/m8-resume-1215/flows
sh "$phase/make-mock.sh"
python3 "$phase/smoke.py" --startup-only
python3 "$phase/smoke.py" --trials 1
```

The first smoke command requests three fresh-profile window/module runs with a five-second idle interval and a real dashboard-to-editor transition. The full run exercises native consent and the mock provider using Accessibility access for the GUI runner. The signed diagnostic package does not cover the production vault or its ACL. The earlier phase packages and raw records remain available.

Manager-6 ran `npm run make` through the stage wrapper for two mock arm64 packages. The build and strict deep signature checks passed for each, with zero native Keychain imports in the main executable. The first package measured 544,168 KiB of allocated disk space via `du -sk`. The first fixture reached a window and module readiness with zero idle sidecars. It timed out on the dashboard selector and the cleanup reporter failed to unpack process rows. Manager-6 confirmed no surviving processes.

The second package passed three fresh-profile startup and dashboard-to-editor trials. Each started a window, loaded the app module, presented an editor canvas, and reported zero JS sidecars after five seconds and zero surviving child processes. A separate trial passed mock chat streaming/cancellation, both installed CLI aliases through CEF and the TCP BYOK/log checks. It stopped when Accessibility denied native project consent. These results cover the mock package and leave production startup and the performance comparison open.

`python3 "$phase/smoke.py" --draft-only --trials 1` used the third strict-signed arm64 mock package. The two app launches both rendered a window and editor, with zero idle JS sidecars and zero surviving children. Desktop mock recovery retained one submission, its ID and its original destination. Reopening the destination and disabling the synthetic credential passed. The process returned failure for the MP4 export step because the shared blob AudioWorklet would not load in CEF.

`python3 "$phase/smoke.py" --simulated-consent --trials 1` used the fourth strict-signed arm64 mock package. The stage fixture supplies explicit decisions for canonical fixture paths and a synthetic fal credential. The production trust UI, CSP, vault and IPC policy are outside the fixture changes. The first build failed compiling the fixture borrow and the retry passed. The simulated run verified the canceled switch, persisted edit, A-to-B transition, Recent entries, stale reply rejection, CEF screenshot, native PNG import and offscreen PNG encode. It also exercised lazy chat and TCP denial again. Both app launches reported zero surviving child processes.

The same simulated command with the fifth strict-signed arm64 package recovered and imported one private mock fal result into B with its original ID. Polling from A left the job pending for B. The first recovery fixture runs exposed a JPEG/PNG mismatch and a PNG with an invalid IDAT CRC. The final run passed recovery, import and simulated revocation, then timed out after 35 seconds in the intentionally lost-response CLI probe. The owner-only journal retained one ambiguous intent with no provider reference or media. The mock recorded exactly two acceptances for two intentional submissions, with no replay observed before shutdown. Both app launches reported zero surviving children.

The phase cleanup removed the generated compiler and renderer output from the private source copy after both smoke processes exited. Signed mock bundles, staging inputs and logs remain available for follow-up.

## M8 MP4 worklet verification

The private `apps/desktop-tauri/target/m8-resume-1215/encode` stage clones the flows harness and uses current workspace sources with isolated dependencies and outputs. The phase ran zero GUI trials and collected no benchmark samples.

| Command | Result |
| --- | --- |
| `npm run check -w @diffusionstudio/encoder` | Passed. |
| `node --test packages/encoder/src/audio-worklet.test.mjs` | 2/2. Static registration and the standalone serialization both preserved the atomic frame budget, planar transfer and completion message. |
| `npm exec -w @diffusionstudio/web -- vite build --mode tauri --base=./ --outDir=../desktop-tauri/web --emptyOutDir` | Passed with the existing chunk-size warning. `verify-asset.py` found one static sink asset and confirmed the bundle's relative URL resolves under `http://tauri.localhost/assets/`. |
| `npm run build:desktop -w @diffusionstudio/web` | Passed with the existing chunk-size warning. The Electron file-origin path retains its worklet loader. |
| `esbuild scripts/benchmarks/oxide-renderer.js --bundle --platform=browser --format=esm --loader:.png=binary --define:OXIDE_WAVEFORM_WASM=false --outfile=../oxide-renderer.js` | Passed. This checks the standalone bundle path through compilation. |
| `python3 smoke.py --self-test` and `sh -n make-mock.sh` | Both passed. |
| `sh make-mock.sh` | The staged make built the renderer and two sidecar binaries. Tauri stopped at the macOS file watcher with `FSEventStreamStart returned false`. Automatic approval review rejected the outside-sandbox retry. |
| `git diff --check` | Passed. |

Historical GUI command for the encoder stage, after the earlier flows harness released its fixture port.

```sh
phase=apps/desktop-tauri/target/m8-resume-1215/encode
sh "$phase/make-mock.sh" &&
  python3 "$phase/smoke.py" --draft-only --trials 1
```

The wrapper checks the staged mock storage setting and synthetic profile-local vault source before packaging. It then checks strict deep signing, architecture and native vault imports. The smoke requires the verified executable fingerprint, uses fresh profiles and passes Chromium's mock keychain switch at launch. It records shared-buffer availability and the MP4 result, and stops the app and its children. This handoff preceded the successful MP4 media retry in the isolation phase.

Removed three generated renderer trees, temporary sidecar/CLI builds, the esbuild bundle and phase-local transient build files. Kept the staged build inputs for the GUI handoff, the emitted worklet sample, logs, baseline copies and `encode.patch`. Earlier phase outputs remain available.

## M8 release handoff

Manager-6 deferred the release comparison until the CEF isolation fix. The worker handoff recorded zero GUI trials and zero performance samples. The earlier `encode/draft-312.jsonl` run saw two app modules, two on-screen windows, two editors and zero idle JS sidecars. Shared buffers were unavailable in both launches. MP4 reported `Audio export requires shared buffers in an isolated renderer`, and reopening the original draft through Recent failed after mock restart identity and destination were confirmed. Both launches exited with zero surviving children.

The current-source `release/verify.sh worker` pass kept the runtime source intact. It recorded a passing Vite renderer build, desktop Rust 45/46 with `services::tests::loopback_checks_credentials_host_and_origin` denied at `services.rs:296:63`, native entry-point 2/2, native compiler 6/6, Vitest 104/104 across 14 files, encoder type checking and worklet 2/2, Node 11/12, and Bun 4/5. Node's `compiled chat host authorizes, streams, reconnects, cancels and shuts down` reported `Agent host unavailable` at `chat.test.mjs:37`. The listener restriction is the likely cause. Bun's `private socket keeps MCP sessions and carries only scoped BYOK requests to the host` hit Unix socket `EPERM` at `vault.test.ts:195`. The GUI script repeats these checks on the fresh snapshot and records each exit code and full log. [Runtime verification](m8-runtime.md#m8-release-verification-handoff)

These were the original handoff commands for the isolated release candidate. The manager subsequently ran the test and build steps individually because the process profile blocked the loopback preflight.

```sh
phase=apps/desktop-tauri/target/m8-resume-1215
sh "$phase/release/new-stage.sh" release-candidate &&
  sh "$phase/release-candidate/gui.sh"
```

The runner stages the current source files, cloned dependency inputs, public loopback renderer configuration, and the locally available Node 22.24.0 toolchain. It uses Electron Forge's arm64 package command with ad hoc sealing and strict deep verification. Tauri uses standard `npm run make` and the local signing helper after the stage-only Chromium mock setting and synthetic vault substitution. The Tauri signature, architecture, lack of linked native Keychain APIs in the main executable, and executable fingerprint are verified before launch. A per-process macOS sandbox preflight checks loopback access and direct IP egress denial. The worker sandbox rejected installation of that process profile. The active GUI session also denied loopback in the equivalent isolation smoke, so the final benchmark uses the fixture guard described below.

The benchmark alternates three trials per shell with clean profiles and identical copies of the fixture. It checks on-screen layer-zero CoreGraphics windows by app PID, records the window timestamp, checks Tauri module readiness, waits 30 seconds before taking one RSS snapshot of the process tree, and attempts a screenshot of the detected window. Bundle size sums unique file inodes. RSS can double-count shared pages. The fixture was cloned for both shells. The intended matched edit, save and reload measurement requires an accessible editor in both shells. The clean Electron renderer uses an authentication gate.

The worker copied the 1440 px Home and Settings PNGs from `dashboard.i0LJF8` to the requested `.squad/plans/m8-dashboard-*.png` paths and verified byte equality. These PNGs precede the dashboard's final contrast adjustment. The worker removed its generated Cargo and renderer outputs and transient caches. It kept the release scripts, dependency inputs, source snapshot, report baselines and raw logs. Prior phases remain available. The final section records the post-review cleanup commands.

## M8 CEF isolation verification

The private `apps/desktop-tauri/target/m8-resume-1215/isolation` phase preserves the previous encode run. Its baseline copies predate the header and evidence changes. The worker recorded zero packaged launches and zero performance samples.

| Command | Worker result |
| --- | --- |
| `sh prepare.sh` | Staged current files and isolated dependencies, and compiled the CoreGraphics probe. |
| `sh build-env.sh npm run check -w @diffusionstudio/encoder` | Passed. |
| `sh build-env.sh node --test packages/encoder/src/audio-worklet.test.mjs` | 2/2. |
| `sh build-env.sh npm run test -w @diffusionstudio/web -- src/components/dashboard/tauri-guest.test.ts src/lib/tauri-desktop.test.ts src/dapi/bridge.test.ts src/dapi/handlers/byok.test.ts src/projects/tauri-media-import.test.ts` | 51/51 across five files. |
| Vite `resolveConfig` for `mode: "tauri"` and comparison with `app.security.headers` | Both values matched. |
| `python3.12 verify-asset.py source/apps/desktop-tauri/web http://tauri.localhost/` | Found one emitted static sink and verified its same-origin URL. |
| `python3.12 smoke.py --self-test` | Passed WAV stage and MP4 reference decoding checks. |
| `sh make-mock.sh` | Renderer and two sidecar builds passed. Tauri stopped at the macOS file watcher with `FSEventStreamStart returned false`. |
| `python3.12 smoke.py --media-only --simulated-consent --trials 1` | Loopback preflight stopped at bind with `EPERM`. No trial started. |
| `git diff --check` | Passed. |

Automatic approval review rejected the outside-sandbox build and smoke retries. The GUI handoff from the repository root is recorded below. The wrapper checks the mock vault source, arm64 executable, deep signature and native vault imports. The smoke verifies the executable fingerprint and offline profile before launch.

```sh
p=apps/desktop-tauri/target/m8-resume-1215/isolation
sh "$p/make-mock.sh" > "$p/logs/make-gui.log" 2>&1 &&
  sh "$p/gui-smoke.sh"
```

The smoke writes per-run records under `logs/gui-smoke`. It checks both isolation response headers, actual CEF isolation and shared buffers, then runs three startup/editor trials. The media trial uses a loopback WAV with no CORS or CORP response header, verifies muted playback progress, and exports a project-local 440 Hz tone over a red scene. The checker decodes both MP4 tracks and checks audible samples and a red frame. That trial uses the existing staged path-scoped project approval. The separate Recent trial answers the real native trust prompt and verifies mock BYOK restart and credential disablement. The runs and outcomes follow below.

The GUI session built one arm64 bundle with the expected static worklet asset, strict deep signature verification and no native `SecKeychain` imports (`logs/make-gui3.log`). The initial startup, media and Recent commands each exited 1 at the offline preflight and produced zero launches. The child sandbox denied the IPv4 loopback connect with `EPERM`. The initial profile text is preserved in `baseline/offline.sb`. The retry uses `sh "$p/gui-smoke.sh" predicate` with a single rule denying non-local IP requests. Egress denial and fingerprint checks continue to gate launch.

The predicate retry denied loopback in all three modes before app launch. Manager-6 requested the guarded flows fixture for the functional smoke. `sh "$p/gui-smoke.sh" fixture-proxy` uses the prior phase's compiled dead Chromium proxy, loopback API configuration, disabled Chromium background networking, and mock provider/chat implementations. It checks that port 9 refuses connections and retains the signature, fingerprint and synthetic-vault gates. This run can verify app behavior under those fixture controls. This smoke collected zero release measurements. Kernel egress verification remains open.

The guarded run passed 3/3 startup trials with both headers, functional CEF isolation and shared buffers. The first media trial reproduced a cross-origin WAV play timeout before it could exercise MP4 export. The signed bundle was reused with an HTTP range-aware WAV fixture and independent playback and export checks. The Recent trial passed mock restart ID and destination and stopped at `Accessibility automation failed for Trust and Run`. All six app launches in the first guarded run left zero surviving processes.

The media retry command passed one trial and left zero surviving processes. The WAV player advanced 0.260556 s after an anonymous no-CORS request with `Range: bytes=0-`. The CEF DAPI export of the local scene produced H.264 video at 1440×1080 and AAC audio with 24,000 decoded samples, RMS 8,490, measured frequency 440 Hz, and RGB `222,31,31` at the decoded frame center. The 8,662-byte `cef-audio-video.mp4` is copied out of the disposable profile alongside `logs/cef-audio-video.sha256`. The raw fixture and decoder results are in `logs/media-range.jsonl`. This phase totals seven app launches with zero surviving children and zero benchmark samples.

```sh
env PYTHONDONTWRITEBYTECODE=1 /opt/homebrew/bin/python3.12 "$p/smoke.py" \
  --fixture-proxy --media-only --simulated-consent --trials 1
```

After the process check, `python3.12 cleanup.py --apply` removed the session's generated Cargo and renderer trees and transient build caches. The private stage retains the signed app, fixture guard, staged source and dependencies, report baselines, profiles, logs and copied MP4 for release handoff.

## Final M8 release benchmark

The manager ran the test and build commands below in sequence in the macOS arm64 GUI session. These are records of the current-source release run. Paths are relative to the repository root.

```sh
phase=apps/desktop-tauri/target/m8-resume-1215
sh "$phase/release-candidate/verify.sh" gui
sh "$phase/release-candidate/make-electron.sh"
sh "$phase/release-candidate/make-mock.sh"
env PYTHONDONTWRITEBYTECODE=1 /opt/homebrew/bin/python3.12 "$phase/release-measure-1215/prepare-electron.py"
env PYTHONDONTWRITEBYTECODE=1 /opt/homebrew/bin/python3.12 "$phase/release-measure-1215/measure.py"
```

The manager's `verify.sh gui` pass had eight successful commands and zero failing tests. It passed 46/46 desktop Rust unit and 2/2 entry-point checks, 6/6 native compiler contracts, 104/104 focused Vitest checks in 14 files, 2/2 worklet tests, 12/12 Node tests and 5/5 Bun tests. The Vite renderer build and encoder type check also passed. See `release-candidate/logs/gui/*.command` and `status.tsv`. [Suite outcomes and historical failures](m8-runtime.md#final-m8-release-verification)

The build commands succeeded in `release-candidate/logs/electron-manager.log` and `tauri-manager.log`. Electron Forge used Node 22.24.0 and packaged one arm64 app. Standard Tauri `npm run make` built one arm64 app from the stage-only mock-vault and fixture profile. The Tauri app passed static worklet URL, native vault symbol, executable fingerprint and strict deep signature checks. The Electron benchmark copied the original sealed bundle, removed only the explicit native updater invocation and `diffusion` URL protocol registration from the packaged main entry, then sealed and verified the copy. These two startup behaviors fall outside the Chromium proxy. The benchmark reports the original and diagnostic Electron bundle sizes separately.

| Bundle | Unique regular-file bytes |
| --- | ---: |
| Tauri mock signed | 556,445,884 |
| Electron original signed | 402,371,386 |
| Electron diagnostic copy signed | 402,370,979 |

The earlier process sandbox denied IPv4 loopback with `EPERM`. The final driver checks a real loopback round trip, refusal at the dead proxy `127.0.0.1:9`, synthetic loopback API and Supabase build markers, Tauri's compiled mock-only sidecar and vault guards, and both shells' signatures and executable hashes. The launch environment uses per-trial homes, Chromium mock keychains, disabled Chromium background networking and the dead proxy. This evidence covers those fixture controls. Kernel egress verification remains open.

The driver alternates Tauri/Electron, Electron/Tauri and Tauri/Electron. Each fresh profile receives an identical copy of the local project fixture. Window timing ends at the first on-screen layer-zero CoreGraphics window owned by the launched PID. Tauri's module marker is recorded independently. The 30-second idle interval begins after the window and any required module marker. Each idle sample sums process-tree RSS, which can double-count shared pages. Filesystem caches were uncontrolled.

The initial benchmark returned failure for all three Tauri window checks. Each app log contained `Staged app requires a disposable profile inside the source stage`, then the app exited with status 0 before showing a window. The initial driver had placed Tauri homes alongside the logs outside the source stage. Electron collected 3/3 window and idle samples and three sign-in screenshots in that attempt. All six launches reported zero remaining child processes. The initial results and logs remain in `release-measure-1215/gui-benchmark.jsonl` and `benchmark-tnmcv9z7/`. Those timings are excluded from the corrected alternating comparison.

The corrected driver creates a fresh private Tauri profile root beneath `release-candidate/source`, as required by the existing launch guard. Electron profiles remain under the private measurement run. Both shells keep raw logs and screenshots in the measurement stage. The driver self-test passed four checks. A positive packaged Electron patch check and two malformed or already-guarded inputs confirmed that the preparer refuses layouts without both expected startup blocks.

The corrected window-only run exited 0 with six window times, six idle snapshots, six PNGs and zero remaining processes. All three Tauri app modules loaded and the idle trees had zero JS sidecars. Each Tauri idle PNG showed a window frame with white content. Each Electron PNG showed sign-in. The three PNGs for each shell were byte-identical. These are retained observations of the window and process tree. The Tauri captures alone leave rendered UI at the idle timestamp unverified.

| Trial | Tauri window (ms) | Tauri module (ms) | Tauri idle (KiB) | Electron window (ms) | Electron idle (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 600 | 754 | 698,160 | 626 | 534,016 |
| 2 | 790 | 1,097 | 709,904 | 610 | 513,568 |
| 3 | 435 | 587 | 715,952 | 790 | 510,400 |

The window-only sequence is in `release-measure-1215/gui-benchmark-retry.jsonl` and `benchmark-z7_7vy61/`. In a separate 1/1 verification, the same signed Tauri bundle connected to the existing stage-only loopback controller, exposed a dashboard DOM with shared buffers and cross-origin isolation, created an Untitled native draft and reached the editor canvas. Both probe PNGs show their expected UI. The one app launch left zero surviving children. The command was `env PYTHONDONTWRITEBYTECODE=1 /opt/homebrew/bin/python3.12 "$phase/release-measure-1215/probe-tauri.py"`. Evidence is in `gui-tauri-probe.jsonl` and `benchmark-probe-7wbb_uaj/{dashboard,editor}.png` under the measurement stage.

### Final controller-backed run

Manager-6 reran `measure.py` with the existing fixture controller available. Each Tauri trial required the dashboard DOM, CEF origin, cross-origin isolation and shared buffers before starting its 30-second idle interval. The controller polled locally during the Tauri runs, so these values describe the diagnostic setup. Electron stayed on its clean-profile sign-in screen. The run exited 0 with six app-window times, six idle samples and six idle PNGs. The Tauri trials also produced three module markers and three dashboard-ready PNGs. All nine images were checked by visual inspection and SHA-256 matching. All six trials reported zero JS sidecars and zero surviving processes, with no forced child kill. The measured idle intervals were 30.061–30.084 seconds.

| Trial and launch order | Tauri window (ms) | Tauri module (ms) | Tauri idle tree (KiB) | Electron window (ms) | Electron idle tree (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1, Tauri then Electron | 608 | 758 | 705,728 | 824 | 511,440 |
| 2, Electron then Tauri | 797 | 948 | 706,736 | 605 | 518,320 |
| 3, Tauri then Electron | 423 | 579 | 704,336 | 609 | 514,288 |
| Median | 608 | 758 | 705,728 | 609 | 514,288 |

These are launch and 30-second idle measurements of the Tauri guest dashboard and Electron sign-in window. They do not establish comparative editor performance. The project fixture copies matched byte for byte across all six fresh profiles. Electron's authentication gate prevented opening the fixture in the allowed session. Matched edit/save/reload yielded 0/3 per shell. Peak RSS and the actual 100 ms cadence therefore have no values.

Final raw records are in `release-measure-1215/gui-benchmark-dashboard.jsonl`. The PID-window images and app logs are in `release-measure-1215/benchmark-sh8ccbz9/`. All three Tauri idle PNGs match the rendered dashboard image. The Electron idle PNGs show sign-in in both captured window states. The separate successful dashboard-to-editor probe and the two earlier benchmark attempts remain beside them. The verified 8,662-byte MP4 and its SHA-256 record are also copied into the measurement stage. The older `.squad/plans/m8-dashboard-{home,settings}.png` screenshots still match their pre-session baselines.

### Post-review cleanup

The private stages are retained for review. From the repository root, inspect both explicit generated-path lists before applying cleanup.

```sh
phase=apps/desktop-tauri/target/m8-resume-1215
/opt/homebrew/bin/python3.12 "$phase/release-measure-1215/cleanup.py"
/opt/homebrew/bin/python3.12 "$phase/release-candidate/cleanup.py"
```

After acceptance and the app/process checks, add `--apply` to those same commands from outside the stages. The measurement cleanup takes the benchmark lock, checks active process and open cwd/executable paths, and removes only the diagnostic Electron bundle and the identified disposable homes. The candidate cleanup checks stage-local process usage and removes only its allowlisted generated build and cache directories. Keep the stage baselines, scripts, JSONL, app logs, PNGs, MP4 and checksums for review. No worktree was created for this phase.

## M8 result review verification

The worker created the isolated `release-fix` snapshot using `sh "$phase/release/new-stage.sh" release-fix` and ran `sh "$p/verify.sh" worker`. It passed five of eight commands. Rust TCP and Bun Unix binds returned `EPERM`, and the Node chat endpoint was unavailable. The automatic approval review rejected the outside-sandbox retry. Manager-6 ran `sh "$p/verify-final.sh" gui-final` and passed all eight commands. Final counts were desktop Rust 49/49 and entry point 2/2, native compiler 6/6, Vitest 112/112 across 14 files, encoder worklet 2/2, Node 12/12 and Bun 5/5. The renderer build and encoder check passed. Raw results and both GUI runs remain in `release-fix/logs`. [Runtime changes and verification](m8-runtime.md#m8-result-review-fixes)

Manager-6 deferred packaging for the next UI change. This phase recorded zero packaged launches and zero performance samples. The prior packages, telemetry, benchmark results and open comparison gates are preserved. The following commands can run on a fresh staged snapshot in the offline GUI session once the UI changes land. The diagnostic package uses Chromium mock secret storage and the synthetic vault. The smoke verifies the offline preflight, package signature and executable fingerprint before launch.

```sh
phase=apps/desktop-tauri/target/m8-resume-1215
p="$phase/release-ui"
sh "$phase/release/new-stage.sh" release-ui
sh "$p/verify.sh" gui
sh "$p/make-mock.sh"
(
  cd "$p"
  PYTHONDONTWRITEBYTECODE=1 ${M8_PYTHON:-/opt/homebrew/bin/python3.12} smoke.py --trials 1
)
```

After both final suites exited, `python3 "$p/cleanup.py" --apply` removed the stage-local Cargo targets, Vite renderer output and transient npm, Bun and build directories. The source snapshot, cloned dependency inputs, baseline, patch and verification logs remain for handoff.

## M8 original dashboard fixture

In the private `dashboard-original.NGG0Q6` stage, Vite built two renderers with synthetic `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` and `VITE_API_URL`. From the staged `apps/web`, the commands were `../../node_modules/.bin/vite build --mode tauri --base ./ --outDir ../../../tauri-dist --emptyOutDir` and `../../node_modules/.bin/vite build --mode desktop --base ./ --outDir ../../../electron-dist`. The reference used the HEAD dashboard, app and dashboard components on the same staged dependencies. Both passed with the existing chunk-size warning. The focused suite passed 61/61 across five files and the separate web TypeScript check passed. The fixture script passed Node and shell syntax checks. The first build and checks failed on a missing staged `tsconfig.base.json` and passed on retry.

Run `sh apps/desktop-tauri/target/m8-resume-1215/dashboard-original.NGG0Q6/run-compare.sh` in the manager's GUI environment. The harness starts Chromium with disposable mock secret storage and serves both renderers locally. It loads identical project records and uses synthetic state for the Electron reference. It saves matched Home, All projects, Drafts and General PNGs plus layout boxes and exercises keyboard, project switches, BYOK, and deep-link cases. The app's original minimum-viewport guard is included. The earlier sandbox attempt hit loopback `EPERM` and the escalation request failed, yielding zero screenshots, native trials or performance samples.

For native smoke, use the existing accessible navigation labels `Home`, `All`, `Drafts`, `Settings` and `General`. Project cards expose `[data-slot="card-button"]` and their names, including `New project`. The file picker control remains `Open project...`, and the project search field is labeled `Search in projects`. Tauri's native title bar and Electron's sidebar vibrancy still require a packaged visual check.

The private baseline, patch, logs, harness and compressed fixture renderers remain for handoff. Expanded renderer outputs, cloned dependencies and the unused sandbox profile were removed. [Runtime changes and verification limits](m8-runtime.md#m8-original-dashboard-renderer)

## M8 dashboard comparison follow-up

The original manager GUI run and the syntax-fixed original-assets rerun both matched four layout probes. Run the pixel count from the repository root with the retained captures and Pillow.

```sh
phase=apps/desktop-tauri/target/m8-resume-1215
p="$phase/dashboard-compare.m9fy7tz3"
python3 "$p/compare-pixels.py" "$phase/dashboard-original.NGG0Q6"
```

| Original capture (1440 × 800) | Different RGB pixels | Bounds (left, top, right, bottom) |
| --- | ---: | --- |
| Home | 30,288 of 1,152,000 (2.6292%) | (12, 622, 264, 784) |
| All projects | 30,288 of 1,152,000 (2.6292%) | (12, 622, 264, 784) |
| Drafts | 30,288 of 1,152,000 (2.6292%) | (12, 622, 264, 784) |
| General | 0 of 1,152,000 | None |

The differences captured the missing agent card and the signed-out account row. The rebuilt Tauri fixture restores the card and row geometry and reuses the original compressed Electron reference. From the staged web directory, `../../node_modules/.bin/vite build --mode tauri --base ./ --outDir ../../../restored/tauri-dist --emptyOutDir` (with synthetic Supabase and API inputs) and `../../node_modules/.bin/tsc -p tsconfig.app.json --noEmit` passed. From the staged root, `npm run test -w @diffusionstudio/web -- src/lib/tauri-desktop.test.ts src/components/dashboard/tauri-guest.test.ts src/projects/edits.test.ts src/lib/byok.test.ts src/lib/api.test.ts` passed 61/61 tests in five files. `git diff --check` passed.

The syntax-fixed original-assets harness parsed 80 generated expressions and two modules. The worker’s `sh "$p/run-compare.sh"` reached the sandbox loopback bind and failed with `EPERM`; the escalation request failed. Manager-6 ran that command in GUI and passed checks 1–14 before the persisted BYOK assertion. `manager.log` preserves that run. The rebuilt fixture passed `node --check "$p/restored/compare.mjs"`, `sh -n "$p/restored/run-compare.sh"` and its dry run with 83 parsed expressions and two modules. GUI command for the rebuilt pair:

```sh
sh "$p/restored/run-compare.sh"
python3 "$p/compare-pixels.py" "$p/restored"
```

These are off-screen Chromium renderer comparisons with synthetic data. This phase collected zero packaged app launches and zero performance samples. [Runtime checks and the remaining credential gate](m8-runtime.md#dashboard-comparison-follow-up)

Manager-6 ran the rebuilt pair and saved `restored/manager.log` and eight new PNGs. The runner passed checks 1–15, including the new guarded card click. The persisted-BYOK assertion then stopped the remaining interaction checks. The pixel command above produced `restored/pixels.log`. Home, All projects and Drafts each changed 871 of 1,152,000 pixels (0.0756%), all within (25, 755, 120, 782), the honest signed-out avatar and text. General changed zero pixels. The Connect your agent card matched exactly in all three captures.
The expanded bundles, copied dependencies and temporary homes were removed after the run. Both renderer indexes were verified in the retained rebuilt fixture archive. Zero comparison scratch directories or Chrome profiles remained in the follow-up stage.

## M8 lazy provider status follow-up

The source snapshot and pre-edit files are under `apps/desktop-tauri/target/m8-resume-1215/dashboard-lazy.OgQevBvn`. From the staged source root, `npm run check -w @diffusionstudio/web` passed and `npm run test -w @diffusionstudio/web -- src/lib/tauri-desktop.test.ts src/components/dashboard/tauri-guest.test.ts src/projects/edits.test.ts src/lib/byok.test.ts src/lib/api.test.ts` passed all 63 tests in five files. From the staged web directory, `../../node_modules/.bin/vite build --mode tauri --base ./ --outDir ../../../restored/tauri-dist --emptyOutDir` passed with the synthetic offline build inputs. Repository `git diff --check` passed.

The fixture pairs the rebuilt Tauri renderer with the same retained Electron reference. The runner shares the synthetic projects, persisted BYOK and mock auth fixture with the prior comparison. Its preflight parsed 90 browser expressions and two modules. The manager GUI command from the repository root is:

```sh
p=apps/desktop-tauri/target/m8-resume-1215/dashboard-lazy.OgQevBvn
sh "$p/restored/run-compare.sh"
python3 "$p/compare-pixels.py" "$p/restored"
```

Manager-6 recorded exit 0 and 38 passing checks in `restored/manager.log`. Pixel comparison in `restored/pixels.log` found zero changed pixels in General. Home, All projects and Drafts each differed by 871 of 1,152,000 pixels (0.0756%), within the same signed-out avatar and text bounds as the earlier run. This comparison collected zero packaged launches and zero timing or RSS samples. Cleanup removed the expanded renderer bundles, staged dependencies and Vitest cache. The archive, source snapshot, logs and captures remain, with zero Chrome profiles or comparison scratch directories in the phase.

### Paid output and legacy recovery follow-up

The following commands ran in `flows-final.IMV0IkQj/source` with Node 26.15.0, except `git diff --check` ran in the worktree. The first Vitest run used the first two test paths and passed 40/40. The final run passed 70/70 across all five files. Both TypeScript checks passed on both runs. The diff check passed.

```sh
npm run test -w @diffusionstudio/web -- src/dapi/handlers/byok.test.ts src/lib/byok.test.ts src/projects/tauri-media-import.test.ts src/lib/tauri-desktop.test.ts src/dapi/bridge.test.ts
npm run check -w @diffusionstudio/web
npm run check -w @diffusionstudio/assets
git diff --check
```

This phase collected zero packaged launches, timing samples and RSS samples, with no Keychain operations. Packaged startup, native consent, Keychain verification and matched release benchmarks remain open. Cleanup removed the private test source copy and its staged dependencies and caches. The pre-edit snapshots, patch and logs remain in the phase directory.

### Scanned assets and busy recovery follow-up

The source and dependency copies for this verification ran in `flows-scanned.20sUdFLa/source` under the M8 staging directory with Node 26.15.0 and Bun 1.4.5. The worktree diff check ran from the repository root.

```sh
npm run test -w @diffusionstudio/web -- src/dapi/handlers/byok.test.ts src/lib/byok.test.ts src/projects/tauri-media-import.test.ts src/lib/tauri-desktop.test.ts src/dapi/bridge.test.ts
npm run check -w @diffusionstudio/web
npm run check -w @diffusionstudio/assets
bun test scripts/tauri/vault.test.ts
bun test scripts/tauri/vault.test.ts --test-name-pattern 'private policy|fal submission|reservation'
git diff --check
```

Vitest passed 70/70 across five files. Both typechecks and the diff check passed. The initial full vault file passed 2/4. The focused rerun passed 3/3 after the desktop and agent fixtures were given separate job IDs. The Unix socket case was filtered from the rerun after the initial sandbox bind returned `EPERM`. This phase collected zero packaged launches, timing samples, RSS samples and Keychain operations. Cleanup removed the private source, dependency and cache copies. The baselines, patch and logs remain.

### Initial BYOK job-list contention

The private stage `flows-list.FWNcaika` used a copy of current sources and isolated build outputs. Vitest passed 18/18 in one file, the web typecheck passed, and the native stdio fixture passed 1/1. The worktree diff check and reverse check against the pre-edit snapshots passed.

```sh
npm run test -w @diffusionstudio/web -- src/lib/byok.test.ts
npm run check -w @diffusionstudio/web
cargo test --locked --manifest-path apps/desktop-tauri/Cargo.toml private_stdio_enforces_paid_recovery_cloud_test_and_concurrent_cancel
git diff --check
```

All test and build sessions exited. The sandbox blocked the optional system process listing, and the escalation request failed. Cleanup removed the private source, dependencies, caches and generated binaries. The stage retains the baselines, patch and logs. This follow-up recorded zero packaged launches, timing samples, RSS samples and Keychain operations.

## December 15 release closeout

Manager-6 ran `sh verify.sh gui` and then `sh make-mock.sh` in `release-close`. All eight verification commands passed, including desktop Rust 51, native compiler 6, Vitest 127, Node 12, Bun 5 and worklet 2. The renderer build and encoder check passed. The mock `npm run make` build passed strict deep signature verification. The latest bundle had zero GUI launches and zero benchmark trials. [Runtime gates](m8-runtime.md#december-15-release-closeout)

The earlier controller-backed run recorded three alternating fresh-profile trials per shell. Median launch-to-window was 608 ms for Tauri and 609 ms for Electron. Median 30-second idle tree RSS was 705,728 KiB and 514,288 KiB, respectively. Tauri showed the guest dashboard and Electron showed sign-in. Matched editor edit/save/reload had 0/3 samples per shell, with peak RSS and sampling cadence still open. The separate offline dashboard comparison passed all 38 checks.

The ignored local handoff at `.squad/plans/m8-results-1215` preserves the dashboard and Electron reference PNGs, benchmark JSONL and captures, the verified isolation MP4 and decoder log, final test and signing logs, and compact patches. The handoff uses the original phase-relative paths for retained records. `SHA256SUMS` verifies the copies.

The session stage at `apps/desktop-tauri/target/m8-resume-1215` was ignored and contained zero tracked files. Manager-6 confirmed the stage was idle after the sandbox denied the worker's process check. Cleanup removed the full 94 GiB stage, including generated sources, profiles, bundles, binaries and caches. Earlier stage paths in this report describe where the runs happened. The handoff occupies 10 MiB on disk and contains 73 verified artifacts plus the checksum manifest.
