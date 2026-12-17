# P2 local macOS verification · 17 December 2026

The refreshed disposable snapshot is based on `536b411e070deb049fa416814e8cce23ca9bcdf1` and includes the host ESM fix and all six combined-review fixes. Its source manifest SHA-256 is `2280bc887dafee2dc9016b5e86bd360c58332071f8ab7375096d670ba1b0933e`. The manager ran the unfiltered matrix with offline build caches, a separate home and a private temporary directory. Both whitespace checks also passed in the workspace.

## Acceptance matrix

| Plan command | Refreshed outcome |
| --- | --- |
| `git diff --check && git diff --cached --check` | Both passed. |
| `npm exec --workspace=@diffusionstudio/web -- tsc -b` | Passed. |
| Tauri mode Vite build with `scripts/tauri2/vite.config.ts` | Passed. |
| `cargo test --locked --manifest-path apps/desktop-tauri2/Cargo.toml` | 173 host, 19 migration and 2 compiler tests passed. Two host tests ignored. |
| `cargo check --release --features custom-protocol --manifest-path apps/desktop-tauri2/Cargo.toml` | Passed. |
| `node --test scripts/tauri2/*.test.mjs` | 34 passed, 2 skipped. |
| `bun test scripts/tauri2/*.test.ts` | 25 passed. |
| Web and agent-chat Vitest suites | 318 web and 68 agent-chat tests passed. |
| `node scripts/tauri2/launch.mjs smoke` | Original packaged smoke build passed. Isolated GUI runtime is tracked below. |

The refreshed matrix exited zero for every command. The worker profile had denied IPv4 and Unix socket binds on the previous snapshot. The manager ran the refreshed matrix in a session that allowed the local fixture sockets. [Matrix exit codes](p2dec/matrix-status.tsv)

## Release fixture and preflight

The final short-profile preflight passed on macOS 27.4 build 26D5036g, Mac17,9 with 24 GiB RAM and 15 CPUs, on AC power with no reported thermal warning. Build tools included Node 26.15.0, Rust/Cargo 1.100.1 and Bun 1.4.5. Electron packaging used Node 24 and an offline Electron 43.1.1 arm64 ZIP after Node 26 Forge stopped before emitting a bundle. System WebKit was 22626.2.3.11.1.

| Fixture | Version | Unique regular-file bytes | Main executable SHA-256 |
| --- | --- | ---: | --- |
| Tauri 2 release | 0.1.0 | 215,106,813 | `0e62b69c9657991d033d8277613b198c943faf003b4b91486db91313f949daee` |
| Electron arm64 release | 0.216.1-beta.1 | 381,756,427 | `b6f5e0d08bf478cbf7bc0ea4149e331f1567ae4bd4767717103aff7a02daf2ff` |
| Tauri 2 packaged smoke | 0.1.0 | 215,256,585 | `0bf00ff5e26f8480bc343fad1d85fe016ea6fe6adb4db2c2cc51ffa5183ef1db` |

The bundles use distinct identifiers, arm64 executables, strict ad hoc signatures and no URL registration. The Tauri executables had no Keychain imports. The fixture disables telemetry and updates, substitutes mock vaults, points the renderer at loopback endpoints, and uses a named persistent WebKit store in the comparison arm. Tauri fixture plist minimum is 10.13 and Electron's is 12.0. S19's minimum-OS, distribution signing and clean-machine gate remain pending. The worker driver passed four self-checks for process attribution, CPU parsing and percentile selection. [Source manifest](p2dec/source.sha256.gz) · [Fixture source changes](p2dec/fixture-source.diff) · [Harness and runbook](p2dec/fixture-harness.tar.gz)

## Packaged smoke and paired trials

The first GUI attempts stopped at the Node ESM import and screen-lock gates. Two later attempts reached the dashboard and timed out opening the draft under the deep stage paths. The first release comparison also stopped after its Tauri MCP open error. The refreshed driver gives each run a genuine private directory under `/private/tmp/p2d.*`, confirms descriptor-relative traversal and compiler socketpair connectivity, and canonicalizes Foundation path spellings before verifying private storage. It records consent action status and validates WebKit PID hints against process names.

Refreshed smoke `run-ww67lyvi` exited zero. The owned window driver confirmed Import Media, Trust and Run, and screenshot consent. The editor created a project, saved the edit, reopened it, imported audio, and verified offline capture, exported MP4 pixels, and realtime screenshot pixels. The native window hid and reopened, then the process quit cleanly. [Preflight and result](p2dec/smoke.jsonl) · [Smoke trace](p2dec/smoke.log)

The initial pair reached the full Tauri editor workload and failed in Electron. Chromium's helper sandbox returned `EPERM` under the outer Seatbelt profile. The Electron-only run reproduced it. The approved synthetic comparison then added `--no-sandbox` to Electron inside the mandatory outer policy, which kept non-loopback networking and other user profiles inaccessible. Chromium's singleton socket directory was also unavailable, so the disposable Electron fixture uses an exclusive marker in its verified fresh HOME. The runner checks for other Orbital processes and serializes launches with a stage lock. The revised Electron probe passed open, edit, save and reload, with no owned survivors. These changes affect the diagnostic bundle and limit comparisons with normal Electron sandboxing and startup. [Chromium macOS sandbox implementation](https://chromium.googlesource.com/chromium/src/+/HEAD/sandbox/mac/README.md) · [First pair](p2dec/first-pair.jsonl.gz) · [Second pair](p2dec/second-pair.jsonl.gz) · [Electron sandbox failure](p2dec/electron-probe.jsonl) · [Singleton failure](p2dec/electron-no-inner-sandbox.jsonl) · [Passing Electron probe](p2dec/electron-isolated-probe.jsonl.gz)

The MCP-based comparison was stopped twice when Tauri acknowledged the open without mounting the editor. No measurements from those attempts enter the draft comparison. The revised workflow opens a new draft through the same dashboard control on both arms after 30 seconds of idle observation. Electron uses Tauri's exact starter JSX in the disposable fixture. Both arms compile the mounted editor document, save a stage background edit through the production write path, reload the renderer and recompile. The runner verifies the changed bytes in the only draft under the private profile. [First timed attempt](p2dec/benchmark-first-attempt.jsonl.gz) · [Second timed attempt](p2dec/benchmark-second-attempt.jsonl.gz)

Run `run-b2sr7i6e` passed the matched fixture pair, three warmup pairs, and ten measured pairs in alternating order. All 28 trials passed on their first attempt and each ended with zero owned survivors. Each cell reports minimum / median / nearest-rank p95. With ten measurements, p95 equals the maximum. [Sanitized raw per-process samples and aggregates](p2dec/benchmark.jsonl.gz)

| Metric | Tauri 2 | Electron |
| --- | ---: | ---: |
| Cold process to visible window, ms | 206.82 / 218.97 / 507.36 | 421.15 / 560.49 / 1,178.39 |
| Cold process to dashboard, ms | 469.88 / 492.31 / 941.28 | 599.38 / 820.20 / 1,592.43 |
| Draft open, edit, save and reload, ms | 211.34 / 314.98 / 522.74 | 530.93 / 631.19 / 1,069.86 |
| Total wall including idle observation, ms | 30,690.97 / 30,899.69 / 31,313.29 | 31,205.40 / 31,501.85 / 32,527.31 |
| Idle process-tree RSS, MiB | 146.31 / 310.03 / 313.85 | 227.64 / 602.86 / 638.59 |
| Peak sampled process-tree RSS, MiB | 297.06 / 369.02 / 374.59 | 652.61 / 752.19 / 760.19 |
| CPU seconds | 1.30 / 1.42 / 1.91 | 2.29 / 2.43 / 3.62 |

The runner samples the process tree about every 100 ms. Summed RSS can count shared pages more than once, and short-lived helper peaks can escape the sampler. CPU totals sum the highest observed cumulative CPU times per process. GPU device memory and filesystem-cache state were unavailable. The Electron fixture logged an expected denial for its unused BYOK socket and kept the editor workflow operational. The check script independently verified trial order, process cleanup, summed RSS, per-trial peaks and both aggregate rows in the sanitized archive. These results apply to the synthetic draft and the measured macOS arm64 host. M8.02's CEF benchmark remains separate. [M8 CEF evidence](m8-bench.md)


## Post-benchmark host verification

The timed release bundles predate this follow-up. MCP cutover and rollback now exchange the staged and live agent configuration atomically on macOS. If a writer wins the race before the exchange, the command reports a conflict and retains that writer's version in a named, mode-0700 sibling directory. The live path contains the staged version, so the agent's changes must be merged before retrying. The operation compares the displaced file's identity, bytes and metadata, with the change time excluded because Darwin updates it during the exchange. A writer that keeps a descriptor to the old inode and writes after the displaced file has been checked is outside this verification. Flat OpenCode registrations migrate in place and roll back to their original form. Ambiguous registrations containing both forms are rejected.

The Bun cutover suite passed in a fresh copy with an isolated HOME, CFFIXED_USER_HOME, TMPDIR and empty CARGO_HOME. The race regression used a rename during migration and an in-place write during rollback, both immediately before the atomic exchange. The existing startup repair fixture from the Rust diagnostics test also passed when run directly in Bun. The full acceptance matrix and paired performance benchmark above describe the earlier measured snapshot.

Manager-5 ran the separate hidden updater fixture in the authorized macOS GUI session. The command exited zero. Cargo built with `--offline --locked` from a fresh CARGO_HOME populated only with crates.io index and archive caches. The fixture passed its native preflight and used a private home, profile and temporary directory, a separate bundle identifier and launch socket, a restrictive renderer CSP, loopback HTTP, a generated Ed25519 key and an ad hoc executable signature. The compile-time fixture disables the production service paths and skips the production vault. The test application had no real profile data or protocol registration. The driver sent the reopen request to the fixture's private socket and performed Accessibility actions only against the owned PID.

The complete signed payload was staged while the app was hidden. The driver observed no visible fixture window or receipt during the following three seconds. Reopen produced the version 999.0.0 prompt. Pressing Install wrote the receipt `verified fixture update`, and the app exited normally after the driver requested quit. The fixture's temporary build and runtime root was removed. Updates stayed disabled for the benchmark and packaged smoke.

Save the archived driver as a temporary Swift file, then run from the workspace in the authorized GUI session with Accessibility access.

```sh
node scripts/tauri2/updater-fixture.mjs --hidden --driver /absolute/path/to/updater-hidden.swift
```

<details>
<summary>Archived PID-scoped Swift driver</summary>

```swift
import AppKit
import ApplicationServices
import CryptoKit
import Darwin

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let args = CommandLine.arguments
guard args.count == 5, let pid = Int32(args[1]), pid > 1,
      args[3].hasPrefix("/private/tmp/orbital-updater-"),
      args[2] == args[3] + "/target/debug/orbital-desktop-tauri2",
      let payloadSize = Int(args[4]), payloadSize > 0,
      AXIsProcessTrusted() else { fail("Fixture arguments and Accessibility access are required.") }
let executable = args[2]
let root = args[3]
let fm = FileManager.default
let ax = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(ax, 1)

func ownedApp() -> NSRunningApplication? {
    guard let app = NSRunningApplication(processIdentifier: pid),
          app.executableURL?.path == executable, !app.isTerminated else { return nil }
    return app
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func visibleWindow() -> Bool {
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID)
        as? [[String: Any]] else { fail("WindowServer observation is unavailable.") }
    return windows.contains {
        ($0[kCGWindowOwnerPID as String] as? Int32) == pid &&
        ($0[kCGWindowLayer as String] as? Int) == 0
    }
}

func wait(_ message: String, for seconds: TimeInterval, until condition: () -> Bool) {
    let deadline = ProcessInfo.processInfo.systemUptime + seconds
    repeat {
        if condition() { return }
        Thread.sleep(forTimeInterval: 0.1)
    } while ProcessInfo.processInfo.systemUptime < deadline
    fail(message)
}

func reopen() {
    guard ownedApp() != nil else { fail("Fixture PID no longer owns the expected executable.") }
    let id = "studio.diffusion.orbital.tauri2.updater-fixture"
    let key = SHA256.hash(data: Data(id.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    let path = root + "/tmp/" + key + ".s"
    var address = sockaddr_un()
    let bytes = Array(path.utf8) + [0]
    guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { fail("Fixture socket path is too long.") }
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { buffer in
        buffer.copyBytes(from: bytes)
    }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { fail("Could not create fixture socket.") }
    defer { close(fd) }
    var timeout = timeval(tv_sec: 3, tv_usec: 0)
    for option in [SO_RCVTIMEO, SO_SNDTIMEO] {
        guard setsockopt(fd, SOL_SOCKET, option, &timeout, socklen_t(MemoryLayout<timeval>.size)) == 0
        else { fail("Could not bound fixture socket I/O.") }
    }
    let connected = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    let request = Data(#"{"hidden":false,"url":null}"#.utf8)
    var ack: UInt8 = 0
    guard connected == 0,
          request.withUnsafeBytes({ write(fd, $0.baseAddress, $0.count) }) == request.count,
          shutdown(fd, SHUT_WR) == 0, read(fd, &ack, 1) == 1, ack == 1
    else { fail("The owned fixture did not acknowledge reopen.") }
}

wait("Fixture never registered its expected executable.", for: 10) { ownedApp() != nil }
let staging = root + "/updates"
let receipt = staging + "/fixture-install.receipt"
func requireHidden() {
    guard ownedApp() != nil, !visibleWindow(), !fm.fileExists(atPath: receipt)
    else { fail("The fixture showed a window or installed before reopen.") }
}
wait("The signed payload was never staged while hidden.", for: 15) {
    requireHidden()
    let files = (try? fm.contentsOfDirectory(atPath: staging)) ?? []
    return files.contains { name in
        let attributes = try? fm.attributesOfItem(atPath: staging + "/" + name)
        return (attributes?[.size] as? Int) == payloadSize
    }
}
let hiddenUntil = ProcessInfo.processInfo.systemUptime + 3
repeat {
    requireHidden()
    Thread.sleep(forTimeInterval: 0.05)
} while ProcessInfo.processInfo.systemUptime < hiddenUntil
print("Signed payload staged while hidden. No visible fixture window or receipt during the observation.")
reopen()

func descendants(_ elements: [AXUIElement], depth: Int) -> [AXUIElement] {
    guard depth > 0 else { return elements }
    return elements.flatMap { element in
        [element] + descendants(attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [],
                                depth: depth - 1)
    }
}

wait("The reopened fixture did not show the signed update prompt.", for: 12) {
    guard ownedApp() != nil, visibleWindow(),
          let windows = attribute(ax, kAXWindowsAttribute) as? [AXUIElement] else { return false }
    let elements = descendants(windows, depth: 7)
    let message = "Version 999.0.0 is ready to install."
    guard elements.contains(where: {
        (attribute($0, kAXValueAttribute) as? String) == message ||
        (attribute($0, kAXTitleAttribute) as? String) == message
    }), let install = elements.first(where: {
        (attribute($0, kAXRoleAttribute) as? String) == kAXButtonRole &&
        (attribute($0, kAXTitleAttribute) as? String) == "Install"
    }) else { return false }
    var owner: pid_t = 0
    guard AXUIElementGetPid(install, &owner) == .success, owner == pid,
          AXUIElementPerformAction(install, kAXPressAction as CFString) == .success
    else { fail("Could not press Install on the owned fixture.") }
    return true
}
wait("Install did not create the signed-update receipt.", for: 10) {
    (try? String(contentsOfFile: receipt, encoding: .utf8)) == "verified fixture update\n"
}
guard let app = ownedApp(), app.terminate() else { fail("Could not quit the owned fixture.") }
print("Reopen showed the signed update prompt. AX Install wrote the fixture receipt and normal quit was requested.")
```

</details>

## Cleanup

After verifying the archive and confirming that no process had the stage or profiles open, the manager approved removal of the disposable stage and its ten short runtime profiles. Those paths were removed. The original workspace and existing worktrees were retained.
