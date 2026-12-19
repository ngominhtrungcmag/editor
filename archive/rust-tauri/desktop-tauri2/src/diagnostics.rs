use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::{Mutex, mpsc},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::WebviewWindow;
const WORDS: &str = "aborted active adapter app asset audio authentication available blocked boot browser buffer cache capture canceled cancelled canvas channel closed codec compile compiler complete completed config configuration connected connection context control copy create created decoder decoding denied desktop device disconnected document drawing editor empty encoder encoding error event export failed failure fetch file filesystem finished frame generation gpu graphics import initialization initialized invalid io javascript load loaded loading media memory missing module mount mounted native network offline open operation output permission playback preparing project ready rejected renderer render rendering request required reset resource response retry save scene script security service settings shader size socket start started state storage stream supported sync tauri texture time timeout transfer unavailable unexpected unsupported update video warning webgpu webkit window worker write";
const SECRET_LABELS: &str = "authorization proxy-authorization bearer cookie set-cookie token access_token refresh_token password passphrase secret key apikey api-key api_key x-api-key x-auth-token";
const ERROR_TYPES: &[&str] = &[
    "Error",
    "TypeError",
    "ReferenceError",
    "SyntaxError",
    "RangeError",
    "AbortError",
    "EncodingError",
    "NotSupportedError",
    "InvalidStateError",
    "SecurityError",
    "OperationError",
    "QuotaExceededError",
    "NetworkError",
    "NotAllowedError",
    "DataError",
];
const BOOT: &[&str] = &[
    "orbital-boot: HTML script",
    "orbital-boot: module started",
    "orbital-boot: desktop bridge ready",
    "orbital-boot: app module loaded",
    "orbital-boot: module initialization failed",
];

pub(crate) fn init_script() -> String {
    let markers = BOOT.iter().copied();
    #[cfg(feature = "packaged-smoke")]
    let markers = markers.chain(PROGRESS.iter().chain(FAILURES).copied());
    format!(
        "{{ const vocabulary = {}; {} }}",
        json!({"words": WORDS, "errors": ERROR_TYPES, "labels": SECRET_LABELS, "smoke": cfg!(feature = "packaged-smoke"), "markers": markers.collect::<Vec<_>>() }),
        include_str!("diagnostics.js")
    )
}

const LOG_LIMIT: usize = 2000;
const LOG_TAIL: u64 = 100;
const DAPI_BYTE_LIMIT: usize = 24 * 1024;
const MESSAGE_LIMIT: usize = 512;
pub(crate) const MEDIA_CHUNK: usize = 8192;
const MAX_PNG_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Level {
    Debug,
    Info,
    Warning,
    Error,
}

impl Level {
    fn name(self) -> &'static str {
        match self {
            Self::Debug => "debug",
            Self::Info => "info",
            Self::Warning => "warning",
            Self::Error => "error",
        }
    }
}

#[cfg(feature = "packaged-smoke")]
const PROGRESS: &[&str] = &[
    "orbital-smoke: export slow initializing encoder",
    "orbital-smoke: export slow starting output",
    "orbital-smoke: export slow preparing frame",
    "orbital-smoke: export slow drawing frame",
    "orbital-smoke: export slow encoding frame",
    "orbital-smoke: export slow advancing audio",
    "orbital-smoke: export slow encoding audio",
    "orbital-smoke: export slow finalizing output",
    "orbital-smoke: export starting output",
    "orbital-smoke: export preparing frame",
    "orbital-smoke: export drawing frame",
    "orbital-smoke: export encoding frame",
    "orbital-smoke: export advancing audio",
    "orbital-smoke: export encoding audio",
    "orbital-smoke: export finalizing output",
    "orbital-smoke: dashboard New project control visible",
    "orbital-smoke: export creating capture",
    "orbital-smoke: export setting up encoder",
    "orbital-smoke: export encoder returned",
    "orbital-smoke: export encoder succeeded",
    "orbital-smoke: fixture ready",
    "orbital-smoke: fixture started",
    "orbital-smoke: draft created",
    "orbital-smoke: draft document active",
    "orbital-smoke: requesting Import Media",
    "orbital-smoke: synthetic manifest persisted",
    "orbital-smoke: editor mounted scene",
];
#[cfg(feature = "packaged-smoke")]
const FAILURES: &[&str] = &[
    "orbital-smoke: export failed while advancing audio",
    "orbital-smoke: export failed while encoding audio",
    "orbital-smoke: open dashboard failed (New project control is not visible)",
    "orbital-smoke: export failed while initializing encoder",
    "orbital-smoke: export failed while starting output",
    "orbital-smoke: export failed while preparing frame",
    "orbital-smoke: export failed while drawing frame",
    "orbital-smoke: export failed while encoding frame",
    "orbital-smoke: export failed while finalizing output",
    "orbital-smoke: export encoder error type TypeError",
    "orbital-smoke: export encoder error type EncodingError",
    "orbital-smoke: export encoder error type NotSupportedError",
    "orbital-smoke: export encoder error type InvalidStateError",
    "orbital-smoke: export encoder error type SecurityError",
    "orbital-smoke: export encoder error type OperationError",
    "orbital-smoke: export encoder error type Error",
    "orbital-smoke: export audio setup unavailable",
    "orbital-smoke: export codec or encoder rejected settings",
    "orbital-smoke: export offline audio context unavailable",
    "orbital-smoke: export output transfer rejected",
    "orbital-smoke: export HTML paint failed",
    "orbital-smoke: export invalid renderer state",
    "orbital-smoke: export renderer API unsupported",
    "orbital-smoke: export unexpected renderer error",
    "orbital-smoke: wait for smoke runner failed (startup signal unavailable)",
    "orbital-smoke: create draft failed (native request rejected)",
    "orbital-smoke: switch to draft failed (native handoff rejected)",
    "orbital-smoke: read draft failed (native request rejected)",
    "orbital-smoke: wait for active editor failed (synthetic scene did not mount)",
    "orbital-smoke: import synthetic audio failed (native import or audio probe rejected)",
    "orbital-smoke: persist asset manifest failed (asset library write rejected)",
    "orbital-smoke: edit starter JSX failed (source edit rejected or skipped)",
    "orbital-smoke: load fixture failed (module initialization rejected)",
    "orbital-smoke: run fixture failed (diagnostics unavailable)",
    "orbital-smoke: verify 4K HTML paint failed (unexpected preview pixels)",
    "orbital-smoke: verify HTML paint recovery failed (unexpected preview pixels)",
    "orbital-smoke: verify HTML paint image retry failed (unexpected pixels or error)",
    "orbital-smoke: verify offline audio stream failed (unexpected channel samples)",
    "orbital-smoke: verify offline audio stream failed (first chunk)",
    "orbital-smoke: verify offline audio stream failed (subsequent chunks)",
    "orbital-smoke: verify offline audio stream failed (tail)",
    "orbital-smoke: verify offline audio stream failed (silent channel)",
    "orbital-smoke: verify offline audio stream failed (mono source missing)",
    "orbital-smoke: verify offline audio stream failed (unexpected pause boundary)",
    "orbital-smoke: editor synthetic compile failed",
    "orbital-smoke: editor synthetic scene mount failed",
    "orbital-smoke: editor synthetic project load failed",
];
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Event {
    Console,
    Exception,
    Rejection,
    Boot,
    #[cfg(feature = "packaged-smoke")]
    Smoke,
}

impl Event {
    fn name(self) -> &'static str {
        match self {
            Self::Console => "console",
            Self::Exception => "exception",
            Self::Rejection => "rejection",
            Self::Boot => "boot",
            #[cfg(feature = "packaged-smoke")]
            Self::Smoke => "smoke",
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RendererLog<'a> {
    level: Level,
    event: Event,
    message: &'a str,
    error_type: Option<&'a str>,
    line: Option<u32>,
}

fn mask_message(message: &str) -> String {
    if message.contains(['/', '\\']) {
        return "[redacted]".to_owned();
    }
    let line = message.split(['\r', '\n']).next().unwrap_or_default();
    let mut words = Vec::new();
    for word in line.split_ascii_whitespace() {
        let core = word.trim_matches(|c| matches!(c, '(' | ')' | ',' | ':' | '.' | '!' | '?'));
        let lower = core.to_ascii_lowercase();
        let label = lower.split([':', '=']).next().unwrap_or_default();
        if SECRET_LABELS
            .split_ascii_whitespace()
            .any(|secret| secret == label)
        {
            words.push("[redacted]");
            break;
        }
        if WORDS.split_ascii_whitespace().any(|safe| safe == lower) {
            words.push(word);
        } else if words.last() != Some(&"[redacted]") {
            words.push("[redacted]");
        }
    }
    let mut message = words.join(" ");
    message.truncate(message.len().min(MESSAGE_LIMIT));
    message
}

struct Entry {
    ts: u64,
    level: Level,
    event: Event,
    message: String,
    error_type: Option<&'static str>,
    line: Option<u32>,
}

impl Entry {
    fn value(&self) -> Value {
        let mut value = json!({"ts": self.ts, "level": self.level.name(), "message": self.message,
            "source": "renderer", "event": self.event.name()});
        if let Some(error_type) = self.error_type {
            value["errorType"] = json!(error_type);
        }
        if let Some(line) = self.line {
            value["line"] = json!(line);
        }
        value
    }
}

#[derive(Default)]
pub(crate) struct Logs(Mutex<VecDeque<Entry>>);

impl Logs {
    pub(crate) fn record(&self, entry: &Value) -> bool {
        let (level, event, message, error_type, line) = if let Some(marker) = entry.as_str() {
            if BOOT.contains(&marker) {
                let level = if marker == BOOT[4] {
                    Level::Error
                } else {
                    Level::Info
                };
                (level, Event::Boot, marker.to_owned(), None, None)
            } else {
                #[cfg(feature = "packaged-smoke")]
                {
                    let level = match marker {
                        "Renderer warning" => Some(Level::Warning),
                        "Renderer error" => Some(Level::Error),
                        _ if FAILURES.contains(&marker) => Some(Level::Error),
                        _ if PROGRESS.contains(&marker) => Some(Level::Info),
                        _ => None,
                    };
                    if let Some(level) = level {
                        self.record_entry(level, Event::Smoke, marker.to_owned(), None, None);
                        return true;
                    }
                }
                return false;
            }
        } else {
            let Ok(entry) = RendererLog::deserialize(entry) else {
                return false;
            };
            if entry.message.len() > MESSAGE_LIMIT
                || !matches!(
                    entry.event,
                    Event::Console | Event::Exception | Event::Rejection
                )
            {
                return false;
            }
            let error_type = ERROR_TYPES
                .iter()
                .copied()
                .find(|name| Some(*name) == entry.error_type);
            (
                entry.level,
                entry.event,
                mask_message(entry.message),
                error_type,
                entry.line.filter(|line| (1..=1_000_000).contains(line)),
            )
        };
        self.record_entry(level, event, message, error_type, line);
        true
    }

    fn record_entry(
        &self,
        level: Level,
        event: Event,
        message: String,
        error_type: Option<&'static str>,
        line: Option<u32>,
    ) {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        self.push(Entry {
            ts,
            level,
            event,
            message,
            error_type,
            line,
        });
    }

    pub(crate) fn all(&self) -> Value {
        Value::Array(self.0.lock().unwrap().iter().map(Entry::value).collect())
    }

    fn push(&self, entry: Entry) {
        let mut logs = self.0.lock().unwrap();
        if logs.len() == LOG_LIMIT {
            logs.pop_front();
        }
        logs.push_back(entry);
    }

    pub(crate) fn query(&self, args: &Value) -> Value {
        let min = match args["level"].as_str() {
            Some("error") => Level::Error,
            Some("warning") => Level::Warning,
            Some("info") => Level::Info,
            _ => Level::Debug,
        };
        let tail = args["tail"]
            .as_u64()
            .unwrap_or(LOG_TAIL)
            .min(LOG_LIMIT as u64);
        let since = args["since"].as_f64().unwrap_or(f64::NEG_INFINITY);
        let contains = args["contains"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let logs = self.0.lock().unwrap();
        // The sidecar includes the result as both structured content and escaped JSON text.
        let mut remaining = DAPI_BYTE_LIMIT;
        let mut clipped = false;
        let mut entries = Vec::new();
        for entry in logs
            .iter()
            .rev()
            .filter(|entry| {
                entry.level as u8 >= min as u8
                    && entry.ts as f64 > since
                    && (contains.is_empty()
                        || entry.message.to_ascii_lowercase().contains(&contains))
            })
            .take(tail as usize)
        {
            let value = entry.value();
            let cost = value.to_string().len() + 1;
            let Some(next) = remaining.checked_sub(cost) else {
                clipped = true;
                break;
            };
            remaining = next;
            entries.push(value);
        }
        entries.reverse();
        if clipped {
            json!({"entries": entries, "diagnostics": ["Log output reached the local transport limit."]})
        } else {
            json!({"entries": entries})
        }
    }
}

#[derive(Default)]
pub(crate) struct Screenshots(Mutex<()>);

impl Screenshots {
    #[cfg(target_os = "macos")]
    pub(crate) fn capture(&self, window: &WebviewWindow) -> Option<Media> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
        use objc2_foundation::{NSDictionary, NSError};
        use objc2_web_kit::WKWebView;

        let _capture = self.0.try_lock().ok()?;
        let size = window.inner_size().ok()?;
        if !window.is_visible().ok()?
            || window.is_minimized().ok()?
            || size.width == 0
            || size.height == 0
            || u64::from(size.width) * u64::from(size.height) > 8_000_000
        {
            return None;
        }

        let (reply, result) = mpsc::sync_channel(1);
        window
            .with_webview(move |webview| {
                // Tauri runs this closure on the main thread with a live WKWebView.
                let webview = unsafe { &*webview.inner().cast::<WKWebView>() };
                let callback = block2::RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
                    // WebKit owns the snapshot image for the duration of this callback.
                    let data = unsafe { image.as_ref() }.and_then(|image| {
                        let tiff = image.TIFFRepresentation()?;
                        let bitmap = NSBitmapImageRep::imageRepWithData(&tiff)?;
                        unsafe {
                            bitmap.representationUsingType_properties(
                                NSBitmapImageFileType::PNG,
                                &NSDictionary::new(),
                            )
                        }
                    });
                    let _ = reply.try_send(
                        data.filter(|png| png.len() <= MAX_PNG_BYTES)
                            .map(|png| png.to_vec()),
                    );
                });
                unsafe { webview.takeSnapshotWithConfiguration_completionHandler(None, &callback) };
            })
            .ok()?;
        let png = STANDARD.encode(result.recv_timeout(Duration::from_secs(3)).ok()??);
        Some(Media {
            id: uuid::Uuid::new_v4(),
            json: json!({"png": png}).to_string(),
            offset: 0,
        })
    }

    #[cfg(not(target_os = "macos"))]
    pub(crate) fn capture(&self, _window: &WebviewWindow) -> Option<Media> {
        None
    }
}

pub(crate) struct Media {
    id: uuid::Uuid,
    json: String,
    offset: usize,
}

impl Media {
    pub(crate) fn descriptor(&self) -> Value {
        json!({"id": self.id, "size": self.json.len()})
    }

    pub(crate) fn read(&mut self, args: &Value) -> Option<&str> {
        if args["id"]
            .as_str()
            .and_then(|id| uuid::Uuid::parse_str(id).ok())
            != Some(self.id)
            || args["offset"].as_u64() != Some(self.offset as u64)
            || self.offset >= self.json.len()
        {
            return None;
        }
        let end = (self.offset + MEDIA_CHUNK).min(self.json.len());
        let chunk = self.json.get(self.offset..end)?;
        self.offset = end;
        Some(chunk)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_filter_before_tail_and_bound_the_buffer() {
        let logs = Logs::default();
        for ts in 1..=2005 {
            let level = if ts % 2 == 0 {
                Level::Warning
            } else {
                Level::Info
            };
            logs.push(Entry {
                ts,
                level,
                message: "Fixed diagnostic".into(),
                event: Event::Console,
                error_type: None,
                line: None,
            });
        }
        let all = logs.all();
        assert_eq!(all.as_array().unwrap().len(), 2000);
        assert_eq!(all[0]["ts"], 6);
        let limited = logs.query(&json!({"tail": 9000}));
        assert!(limited["diagnostics"].is_array());
        assert_eq!(
            limited["entries"].as_array().unwrap().last().unwrap()["ts"],
            2005
        );
        let text = limited.to_string();
        let outgoing = json!({"content":[{"type":"text","text":text}],"structuredContent":limited});
        assert!(outgoing.to_string().len() < 60 * 1024);
        assert_eq!(
            logs.query(&Value::Null)["entries"]
                .as_array()
                .unwrap()
                .len(),
            100
        );
        let filtered = logs
            .query(&json!({"tail": 1, "level": "warning", "since": 100, "contains": "DIAGNOSTIC"}));
        assert_eq!(
            filtered,
            json!({"entries": [{"ts": 2004, "level": "warning", "message": "Fixed diagnostic", "source": "renderer", "event": "console"}]})
        );
    }

    #[test]
    fn direct_ipc_cannot_store_free_form_secrets_or_attributes() {
        let logs = Logs::default();
        assert!(logs.record(&json!({"level":"error","event":"exception",
            "message":"Export failed: 1234 x7 /Users/private https://host/?token=secret\n    at stack",
            "errorType":"TypeError", "line": 475})));
        let all = logs.all();
        assert_eq!(all[0]["message"], "[redacted]");
        assert_eq!(all[0]["line"], 475);
        assert_eq!(all[0]["errorType"], "TypeError");
        assert!(logs.record(&json!({"level":"warning","event":"console",
            "message":"Authorization: Bearer private ready", "errorType":"private"})));
        assert_eq!(logs.all()[1]["message"], "[redacted]");
        assert!(logs.all()[1].get("errorType").is_none());
        for message in ["key: project", "api_key= error", "password with ready"] {
            assert!(logs.record(&json!({"level":"warning", "event":"console", "message":message})));
            assert_eq!(
                logs.all().as_array().unwrap().last().unwrap()["message"],
                "[redacted]"
            );
        }
        for bad in [
            json!({"level":"info", "event":"console", "message":"x".repeat(513)}),
            json!({"level":"info", "event":"console", "message":{"secret":"PIN"}}),
            json!({"level":"info", "event":"console", "message":"ready", "source":"secret"}),
            json!({"level":"info", "event":"boot", "message":"ready"}),
        ] {
            assert!(!logs.record(&bad));
        }
    }

    #[test]
    fn paths_are_redacted_before_filtering_words() {
        let logs = Logs::default();
        for message in [
            "Export failed: /Users/private/Project Ready Draft/output",
            "Export failed: \"Project Ready Draft/output\"",
            "Export failed: C:\\Project Ready Draft\\output",
            "Export failed: https://host/Project Ready Draft?secret",
            "Project Ready: Draft/output.mov",
            "Project Ready\nDraft/output.mov",
            "Project Ready\rDraft\\output.mov",
            "/Users/private/Project Ready Draft: output",
        ] {
            assert!(logs.record(&json!({"level":"error","event":"console","message":message})));
            assert_eq!(
                logs.all().as_array().unwrap().last().unwrap()["message"],
                "[redacted]"
            );
        }
        assert_eq!(
            logs.query(&json!({"contains":"Ready"}))["entries"],
            json!([])
        );
    }

    #[test]
    fn renderer_sanitizes_console_and_errors_before_ipc() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let fixture = dir.path().join("diagnostics.cjs");
        let setup = r#"
const assert = require("node:assert/strict");
const received = [];
const handlers = {};
let resume;
global.location = { href: "tauri://localhost/index.html" };
global.window = {
  addEventListener(name, handler) { handlers[name] = handler; },
  __TAURI__: { core: { invoke(_, args) {
    received.push(args.request.data);
    return new Promise((resolve) => { resume = resolve; });
  } } },
};
window.top = window;
for (const name of ["debug", "log", "info", "warn", "error"]) console[name] = () => {};
"#;
        let check = r#"
(async () => {
const drain = async () => {
  while (resume) {
    const next = resume;
    resume = undefined;
    next();
    await Promise.resolve();
  }
};
console.info("orbital-boot: module started");
console.error("Encoder failed: x7 /Users/private?key=secret 1234", "ignored-private");
assert.equal(received.length, 0);
window.__orbitalDocument = "fixture";
handlers["orbital-native-document"]();
console.error("Export failed:", { get message() { throw Error("Must be ignored"); } },
  new TypeError("Invalid buffer: /Users/private/Project Ready Draft/output"));
console.error("Export failed: \"Project Ready Draft/output\"");
console.error("Project Ready: Draft/output.mov");
console.error("Project Ready\nDraft/output.mov");
console.error("Project Ready\rDraft\\output.mov");
handlers.unhandledrejection({ reason: new TypeError("Invalid buffer zx\n    at hidden stack") });
handlers.error({ message: "Network request failed", filename: "/Users/private", lineno: 73 });
console.warn("Authorization: Basic ready");
console.warn("key: project");
console.warn("api_key= error");
console.warn("password with ready");
console.debug("x".repeat(513));
assert.equal(received.length, 1);
await drain();
assert.deepEqual(received, [
  "orbital-boot: module started",
  { level: "error", event: "console", message: "[redacted]" },
  { level: "error", event: "console", errorType: "TypeError", message: "Export failed: [redacted]" },
  ...Array.from({ length: 4 }, () => ({ level: "error", event: "console", message: "[redacted]" })),
  { level: "error", event: "rejection", errorType: "TypeError", message: "Invalid buffer [redacted]" },
  { level: "error", event: "exception", message: "Network request failed", line: 73 },
  ...Array.from({ length: 4 }, () => ({ level: "warning", event: "console", message: "[redacted]" })),
  { level: "debug", event: "console", message: "[redacted]" },
]);
const beforeBurst = received.length;
for (let i = 0; i < 100; i++) console.info("Ready");
assert.equal(received.length, beforeBurst + 1);
await drain();
assert.equal(received.length, beforeBurst + 21);

for (const name of ["debug", "log", "info", "warn", "error"]) console[name] = () => {};
installSmoke();
const beforeSmoke = received.length;
for (let i = 0; i < 100; i++) console.warn("Ordinary warning");
console.info("orbital-smoke: fixture started");
console.info("orbital-smoke: fixture ready");
await drain();
assert.deepEqual(received.slice(beforeSmoke), [
  "Renderer warning",
  "orbital-smoke: fixture started",
  "orbital-smoke: fixture ready",
  ...Array(18).fill("Renderer warning"),
]);
})().catch((error) => { process.stderr.write(error.stack); process.exitCode = 1; });
"#;
        let script = init_script().replace("\"smoke\":true", "\"smoke\":false");
        let smoke = include_str!("diagnostics.js");
        std::fs::write(
            &fixture,
            format!(
                r#"{setup}
{script}
function installSmoke() {{
  const vocabulary = {{words: "", errors: [], labels: "", smoke: true,
    markers: ["orbital-smoke: fixture started", "orbital-smoke: fixture ready"]}};
  {smoke}
}}
{check}"#
            ),
        )?;
        let output = std::process::Command::new("node")
            .arg(fixture)
            .current_dir(dir.path())
            .env("HOME", dir.path())
            .env("XDG_CONFIG_HOME", dir.path())
            .output()?;
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        Ok(())
    }

    #[test]
    fn smoke_fixture_diagnostics_are_fixed_and_build_scoped() {
        let logs = Logs::default();
        for message in [
            "Renderer warning",
            "Renderer error",
            "orbital-smoke: create draft failed (native request rejected)",
            "orbital-smoke: run fixture failed (diagnostics unavailable)",
            "orbital-smoke: verify HTML paint image retry failed (unexpected pixels or error)",
            "orbital-smoke: verify offline audio stream failed (unexpected channel samples)",
        ] {
            assert_eq!(
                logs.record(&json!(message)),
                cfg!(feature = "packaged-smoke")
            );
            assert!(!logs.record(&json!(format!("{message}: synthetic private detail"))));
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn startup_settings_repair_preserves_existing_user_data() -> std::io::Result<()> {
        let scratch = tempfile::tempdir()?;
        let fixture = scratch.path().join("settings-fixture.ts");
        let app = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let settings = include_str!("../sidecar/settings.ts")
            .replace(
                "\"../../../packages/desktop-host/src/mcp-config\"",
                &json!(app.join("../../packages/desktop-host/src/mcp-config.ts")).to_string(),
            )
            .replace(
                "\"./mcp-config\"",
                &json!(app.join("sidecar/mcp-config.ts")).to_string(),
            );
        std::fs::write(
            &fixture,
            format!(
                "{settings}\n{}",
                r#"
import assert from "node:assert/strict";
import { chmod, readdir } from "node:fs/promises";

const root = await realpath(dirname(process.argv[1]));
const home = join(root, "home");
const binary = join(home, "Applications", cliLocation);
const executable = join(dirname(binary), "orbital-desktop-tauri2");
const old = join(root, "moved", cliLocation);
await mkdir(dirname(binary), { recursive: true });
for (const path of [binary, executable]) await writeFile(path, "fixture", { mode: 0o700 });
const plist = join(dirname(binary), "../Info.plist");
const plistText = '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>studio.orbital.editor</string><key>CFBundleExecutable</key><string>orbital-desktop-tauri2</string></dict></plist>';
await writeFile(plist, plistText);
const [cli] = cliLinks(home);
const legacyCli = join(dirname(cli), "diffusion-tauri2");
await mkdir(dirname(cli), { recursive: true });
await symlink(old, cli);
await symlink(old, legacyCli);
const set = async (id, text) => {
  const path = settingsPath(home, AGENT_TARGETS.find((target) => target.id === id).config);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { mode: 0o640 });
  return path;
};
const oldJson = JSON.stringify(old);
const cursorText = `{"keep":${oldJson},"large":12345678901234567890123456,"mcpServers":{"other":{"command":"other"},"orbital":{"command":${oldJson},"args":["mcp"],"env":{"keep":"yes"}}}}`;
const cursor = await set("cursor", cursorText);
const codexText = `# preserve\n[mcp_servers.orbital]\ncommand = ${oldJson}\nargs = ["mcp"]\n[other]\nfoo = true\n`;
const codex = await set("codex", codexText);
const aclConfig = await set("antigravity", cursorText);
await run("/bin/chmod", ["+a", "everyone deny write", aclConfig]);
const aclBefore = await lstat(aclConfig, { bigint: true });
const openCodeText = `{"mcp":{"orbital":{"type":"local","command":[${oldJson},"mcp"]}}}`;
const openCode = await set("opencode2", openCodeText);
const customEntry = `{"mcpServers":{"orbital":{"command":${oldJson},"args":["mcp","--byok"]}}}`;
const custom = await set("claude-code", customEntry);
const mixedArgs = `{"mcpServers":{"orbital":{"command":${oldJson},"args":["mcp",false]}}}`;
const mixed = await set("gemini-cli", mixedArgs);
const malformed = await set("vscode", "{broken");
const outside = join(root, "outside");
await mkdir(outside);
const externalConfig = join(outside, "mcp_config.json");
await writeFile(externalConfig, cursorText);
const windsurfDir = dirname(settingsPath(home, AGENT_TARGETS.find(({ id }) => id === "windsurf").config));
await mkdir(dirname(windsurfDir), { recursive: true });
await symlink(outside, windsurfDir);
const directLink = settingsPath(home, AGENT_TARGETS.find(({ id }) => id === "claude-desktop").config);
await mkdir(dirname(directLink), { recursive: true });
await symlink(externalConfig, directLink);
const tagged = join(root, "tagged.json");
await writeFile(tagged, cursorText);
const attribute = "com.example.orbital-repair-test";
await run("/usr/bin/xattr", ["-w", attribute, "preserve", tagged]);
const taggedBefore = await lstat(tagged, { bigint: true });
assert.equal(await repairExisting(tagged, false, async () => "{}"), false);
assert.equal(await readFile(tagged, "utf8"), cursorText);
assert.equal((await lstat(tagged, { bigint: true })).ino, taggedBefore.ino);
assert.equal((await run("/usr/bin/xattr", ["-p", attribute, tagged])).stdout.trim(), "preserve");

const native = darwinMetadata;
const { acl_get_fd_np, flistxattr } = native;
const errno = new Int32Array(toArrayBuffer(native.__error(), 0, 4));
const provenance = Buffer.from("com.apple.provenance\0");
const metadataFixture = join(root, "metadata.json");
await writeFile(metadataFixture, "old", { mode: 0o600 });
const metadataBefore = await lstat(metadataFixture, { bigint: true });
const replace = async () => "replacement";
const list = (names, length = BigInt(names.length)) => (_fd, address, capacity) => {
  new Uint8Array(toArrayBuffer(address, 0, Number(capacity))).set(names);
  return length;
};
try {
  native.flistxattr = list(provenance);
  for (const code of [osConstants.errno.EIO, osConstants.errno.EACCES, 0]) {
    errno[0] = osConstants.errno.ENOENT;
    native.acl_get_fd_np = () => {
      if (code) errno[0] = code;
      return null;
    };
    assert.equal(await repairExisting(aclConfig, false, replace), false);
  }
  native.acl_get_fd_np = acl_get_fd_np;
  assert.equal(await repairExisting(aclConfig, false, replace), false);
  for (const enumerate of [
    () => -1n,
    list(provenance, 1n),
    list(provenance, BigInt(provenance.length + 1)),
    list(provenance.subarray(0, -1), BigInt(provenance.length)),
    list(Buffer.from("com.apple.quarantine\0")),
  ]) {
    native.flistxattr = enumerate;
    assert.equal(await repairExisting(metadataFixture, false, replace), false);
  }
  for (const failedCall of [2, 3]) {
    let calls = 0;
    native.flistxattr = (...args) => ++calls === failedCall ? -1n : flistxattr(...args);
    assert.equal(await repairExisting(metadataFixture, false, replace), false);
    assert.equal(calls, failedCall);
  }
  assert.equal(await readFile(metadataFixture, "utf8"), "old");
  assert.equal((await lstat(metadataFixture, { bigint: true })).ino, metadataBefore.ino);
  native.flistxattr = list(provenance);
  assert.equal(await repairExisting(metadataFixture, false, replace), true);
  assert.equal(await readFile(metadataFixture, "utf8"), "replacement");
} finally {
  Object.assign(native, { acl_get_fd_np, flistxattr });
}
const expected = { channel: "settings:repair", data: null, binary, executable, home };
assert.equal((await desktopSettings({ ...expected, executable: join(dirname(executable), "fake") })).repaired, 0);
const fakeHome = join(root, "fake-home");
await mkdir(fakeHome);
await symlink(dirname(dirname(dirname(dirname(binary)))), join(fakeHome, "Applications"));
const fakeBinary = join(fakeHome, "Applications", cliLocation);
assert.equal((await desktopSettings({ ...expected, home: fakeHome, binary: fakeBinary,
  executable: join(dirname(fakeBinary), "orbital-desktop-tauri2") })).repaired, 0);
await writeFile(plist, plistText.replace("studio.orbital.editor", "studio.orbital.editor.smoke"));
assert.equal((await desktopSettings(expected)).repaired, 0);
assert.equal(await readlink(cli), old);
await writeFile(plist, plistText);
assert.equal((await desktopSettings(expected)).repaired, 4);
assert.equal(await readlink(cli), binary);
assert.equal(await readlink(legacyCli), old);
const newJson = JSON.stringify(binary);
assert.deepEqual(await readFile(cursor), Buffer.from(cursorText.replace(`"command":${oldJson}`, `"command":${newJson}`)));
assert.equal((await lstat(cursor)).mode & 0o777, 0o640);
assert.equal(await readFile(aclConfig, "utf8"), cursorText);
assert.equal((await lstat(aclConfig, { bigint: true })).ino, aclBefore.ino);
assert.match((await run("/bin/ls", ["-ldneb@", aclConfig])).stdout, /deny write/);
assert.deepEqual(await readFile(codex), Buffer.from(codexText.replace(oldJson, newJson)));
assert.deepEqual(await readFile(openCode), Buffer.from(openCodeText.replace(oldJson, newJson)));
assert.equal(await readFile(custom, "utf8"), customEntry);
assert.equal(await readFile(mixed, "utf8"), mixedArgs);
assert.equal(await readFile(malformed, "utf8"), "{broken");
assert.equal(await readFile(externalConfig, "utf8"), cursorText);
assert.equal(await readlink(windsurfDir), outside);
assert.equal(await readlink(directLink), externalConfig);
assert.equal((await desktopSettings(expected)).repaired, 0);
const racing = join(root, "racing");
await writeFile(racing, "old");
assert.equal(await repairExisting(racing, false, async () => {
  await rename(racing, racing + ".original");
  await writeFile(racing, "old");
  return "replacement";
}), false);
assert.equal(await readFile(racing, "utf8"), "old");
assert.equal(await repairExisting(racing, false, async () => {
  await writeFile(racing, "changed outside");
  return "replacement";
}), false);
assert.equal(await readFile(racing, "utf8"), "changed outside");
assert.equal(await repairExisting(racing, false, async () => {
  await chmod(racing, 0o400);
  return "replacement";
}), false);
assert.equal((await lstat(racing)).mode & 0o777, 0o400);
assert.equal(await readFile(racing, "utf8"), "changed outside");

const stagedRaceDir = join(root, "staged-race");
await mkdir(stagedRaceDir);
const stagedRace = join(stagedRaceDir, "config");
await writeFile(stagedRace, "old", { mode: 0o600 });
const stagedRaceBefore = await lstat(stagedRace, { bigint: true });
const probe = await open(stagedRace, "r");
const fileHandle = Object.getPrototypeOf(probe);
await probe.close();
const sync = fileHandle.sync;
let swapped;
fileHandle.sync = async function () {
  await sync.call(this);
  const entry = (await readdir(stagedRaceDir)).find((name) => name.startsWith(".orbital-repair-"));
  assert.ok(entry);
  swapped = join(stagedRaceDir, entry);
  await rename(swapped, join(stagedRaceDir, "displaced"));
  await writeFile(swapped, "replacement", { mode: 0o600 });
};
try {
  assert.equal(await repairExisting(stagedRace, false, async () => "replacement"), false);
} finally {
  fileHandle.sync = sync;
}
assert.ok(swapped);
assert.equal(await readFile(swapped, "utf8"), "replacement");
assert.equal(await readFile(stagedRace, "utf8"), "old");
assert.equal((await lstat(stagedRace, { bigint: true })).ino, stagedRaceBefore.ino);
const inheritedDir = join(root, "inherited");
await mkdir(inheritedDir);
const inherited = join(inheritedDir, "config");
await writeFile(inherited, "old", { mode: 0o600 });
const inheritedBefore = await lstat(inherited, { bigint: true });
await run("/bin/chmod", ["+a", "everyone allow read,file_inherit,only_inherit", inheritedDir]);
assert.equal(await repairExisting(inherited, false, async () => "replacement"), false);
assert.equal(await readFile(inherited, "utf8"), "old");
assert.equal((await lstat(inherited, { bigint: true })).ino, inheritedBefore.ino);
assert.deepEqual(await readdir(inheritedDir), ["config"]);
assert.equal((await readdir(root)).some((name) => name.startsWith(".orbital-repair-")), false);
const deniedDir = join(root, "denied");
await mkdir(deniedDir);
const denied = join(deniedDir, "config");
await writeFile(denied, "old");
await chmod(deniedDir, 0o500);
try {
  await assert.rejects(repairExisting(denied, false, async () => "replacement"), { code: /^(EACCES|EPERM)$/ });
  assert.equal(await readFile(denied, "utf8"), "old");
} finally {
  await chmod(deniedDir, 0o700);
}
"#
            ),
        )?;
        let output = std::process::Command::new("bun")
            .arg(&fixture)
            .current_dir(scratch.path())
            .env("HOME", scratch.path())
            .env("XDG_CONFIG_HOME", scratch.path())
            .output()?;
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        Ok(())
    }

    #[test]
    fn screenshot_chunks_require_the_exact_id_and_next_offset() {
        let id = uuid::Uuid::new_v4();
        let mut media = Media {
            id,
            json: "x".repeat(MEDIA_CHUNK + 1),
            offset: 0,
        };
        assert!(
            media
                .read(&json!({"id": uuid::Uuid::new_v4(), "offset": 0}))
                .is_none()
        );
        assert_eq!(
            media.read(&json!({"id": id, "offset": 0})).unwrap().len(),
            MEDIA_CHUNK
        );
        assert!(media.read(&json!({"id": id, "offset": 0})).is_none());
        assert_eq!(
            media.read(&json!({"id": id, "offset": MEDIA_CHUNK})),
            Some("x")
        );
        assert!(
            media
                .read(&json!({"id": id, "offset": MEDIA_CHUNK + 1}))
                .is_none()
        );
    }
}
