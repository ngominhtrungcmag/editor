//! Runs the bundled on-device tools using private input and output files.
use crate::{bridge::Host, vault};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

const MAX_IMAGE: usize = 50 * 1024 * 1024;
const MAX_AUDIO: usize = 128 * 1024 * 1024;
const MAX_OUTPUT: usize = 64 * 1024 * 1024;
const MAX_REPORT: usize = 1024 * 1024;
#[derive(Default)]
struct Tasks {
    active: Option<(Uuid, Uuid)>,
    early_cancel: VecDeque<(Uuid, Uuid)>,
}

static TASKS: Mutex<Tasks> = Mutex::new(Tasks {
    active: None,
    early_cancel: VecDeque::new(),
});
static CANCELED: AtomicBool = AtomicBool::new(false);
static PROBE: Mutex<Option<(Instant, Value)>> = Mutex::new(None);

pub(crate) fn enabled(directory: &Path) -> bool {
    File::open(directory.join("apple-ai-enabled"))
        .and_then(|file| bounded(file, 1))
        .is_ok_and(|bytes| bytes == b"1")
}

pub(crate) fn set_enabled(directory: &Path, enabled: bool) -> Result<Value, &'static str> {
    let save = || -> std::io::Result<()> {
        fs::create_dir_all(directory)?;
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        file.write_all(if enabled { b"1" } else { b"0" })?;
        file.persist(directory.join("apple-ai-enabled"))?;
        Ok(())
    };
    save().map_err(|_| "Could not save the Apple AI setting.")?;
    Ok(Value::Null)
}

pub(crate) fn is_request(channel: &str) -> bool {
    matches!(
        channel,
        "apple-ai:status" | "apple-ai:run" | "apple-ai:cancel"
    )
}

fn helper() -> Option<PathBuf> {
    tauri::utils::platform::external_bin_dir()
        .ok()
        .map(|dir| dir.join("orbital-apple-ai"))
        .filter(|path| path.is_file())
}

fn bounded(reader: impl Read, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(std::io::Error::other("Apple AI output exceeded its limit."));
    }
    Ok(bytes)
}

fn process(
    helper: &Path,
    args: &[&str],
    timeout: Duration,
    canceled: impl Fn() -> bool,
) -> Result<Value, String> {
    if canceled() {
        return Err("The Apple AI request was canceled.".into());
    }
    let mut child = Command::new(helper)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Could not start the Apple AI helper.")?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let stdout = thread::spawn(move || bounded(stdout, MAX_REPORT));
    let stderr = thread::spawn(move || bounded(stderr, MAX_REPORT));
    let deadline = Instant::now() + timeout;
    let exit = loop {
        if canceled() || Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            break Err(if canceled() {
                "The Apple AI request was canceled."
            } else {
                "The Apple AI helper timed out."
            });
        }
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("The Apple AI helper stopped unexpectedly.");
            }
        }
    };
    let stdout = stdout.join().ok().and_then(Result::ok);
    let stderr = stderr.join().ok().and_then(Result::ok);
    let exit = exit?;
    let stdout = stdout.ok_or("Apple AI output exceeded its limit.")?;
    let stderr = stderr.ok_or("Apple AI output exceeded its limit.")?;
    if !exit.success() {
        let error = serde_json::from_slice::<Value>(&stderr).ok();
        // Swift uses localized framework errors internally. Do not expose paths or media metadata.
        let message = error
            .as_ref()
            .and_then(|data| data["error"].as_str())
            .unwrap_or_default();
        return Err(if message.starts_with("No installed voice") {
            "No installed voice matches the requested language."
        } else if message.contains("transcription model") || message.contains("upscaling model") {
            "The Apple model required for this input is not installed."
        } else if message.contains("does not support") {
            "The requested language or scale is unavailable."
        } else {
            "The Apple AI helper could not process the input."
        }
        .into());
    }
    serde_json::from_slice(&stdout)
        .map_err(|_| "The Apple AI helper returned an invalid response.".into())
}

fn status() -> Value {
    let probe = || {
        let helper = helper().ok_or("The bundled Apple AI helper is missing.")?;
        let mut status = process(&helper, &["status"], Duration::from_secs(15), || false)
            .map_err(|_| "The bundled Apple AI helper could not report its status.")?;
        if !status["macos"].is_string()
            || ["speech", "removeBackground", "transcribe", "upscale"]
                .iter()
                .any(|tool| !status[*tool].is_boolean())
        {
            return Err("The bundled Apple AI helper returned an invalid status.");
        }
        status["supported"] = json!(true);
        Ok::<_, &str>(status)
    };
    let mut cached = PROBE.lock().unwrap();
    if let Some((_, status)) = cached
        .as_ref()
        .filter(|(at, _)| at.elapsed() < Duration::from_secs(30))
    {
        return status.clone();
    }
    match probe() {
        Ok(status) => {
            *cached = Some((Instant::now(), status.clone()));
            status
        }
        Err(reason) => json!({"supported": false, "speech": false, "removeBackground": false,
            "transcribe": false, "upscale": false, "upscaleFactors": [], "macos": null, "reason": reason}),
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "tool",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Tool {
    Speak {
        text: String,
        language: String,
    },
    RemoveBackground {
        bytes: String,
        media_type: String,
    },
    Transcribe {
        bytes: String,
        media_type: String,
        locale: Option<String>,
    },
    Upscale {
        bytes: String,
        media_type: String,
        scale: u8,
    },
}

impl Tool {
    fn capability(&self) -> &'static str {
        match self {
            Self::Speak { .. } => "speech",
            Self::RemoveBackground { .. } => "removeBackground",
            Self::Transcribe { .. } => "transcribe",
            Self::Upscale { .. } => "upscale",
        }
    }
}

fn language_valid(language: &str) -> bool {
    let mut parts = language.split('-');
    language.len() <= 40
        && parts.next().is_some_and(|base| {
            (2..=3).contains(&base.len()) && base.bytes().all(|c| c.is_ascii_alphabetic())
        })
        && parts.all(|part| {
            (2..=8).contains(&part.len()) && part.bytes().all(|c| c.is_ascii_alphanumeric())
        })
}

fn write_media(
    dir: &Path,
    bytes: &str,
    media_type: &str,
    audio: bool,
) -> Result<PathBuf, &'static str> {
    let ext = match (audio, media_type) {
        (false, "image/png") => "png",
        (false, "image/jpeg") => "jpg",
        (false, "image/webp") => "webp",
        (false, "image/heic") => "heic",
        (false, "image/tiff") => "tiff",
        (true, "audio/wav" | "audio/x-wav") => "wav",
        (true, "audio/mpeg") => "mp3",
        (true, "audio/mp4" | "audio/x-m4a") => "m4a",
        (true, "audio/aac") => "aac",
        (true, "audio/flac") => "flac",
        (true, "audio/aiff") => "aiff",
        (true, "audio/x-caf") => "caf",
        _ => return Err("Apple AI does not support this media type."),
    };
    let limit = if audio { MAX_AUDIO } else { MAX_IMAGE };
    if bytes.is_empty() || bytes.len() > limit.div_ceil(3) * 4 {
        return Err("The media exceeds the Apple AI input limit.");
    }
    let path = dir.join(format!("input.{ext}"));
    let decoded = STANDARD.decode(bytes).map_err(|_| "Invalid media bytes.")?;
    if decoded.is_empty() || decoded.len() > limit {
        return Err("Invalid media size.");
    }
    fs::write(&path, decoded).map_err(|_| "Could not prepare the Apple AI input.")?;
    Ok(path)
}

fn run(tool: Tool, canceled: impl Fn() -> bool) -> Result<Value, String> {
    if canceled() {
        return Err("The Apple AI request was canceled.".into());
    }
    let available = status();
    if available[tool.capability()] != true {
        return Err(available["reasons"][tool.capability()]
            .as_str()
            .or(available["reason"].as_str())
            .unwrap_or("This Apple AI tool is unavailable.")
            .into());
    }
    let helper = helper().ok_or("The bundled Apple AI helper is missing.")?;
    let dir = tempfile::Builder::new()
        .prefix("orbital-apple-ai-")
        .tempdir()
        .map_err(|_| "Could not prepare the Apple AI task.")?;
    let (input, output, timeout, command, flags, input_flag) = match tool {
        Tool::Speak { text, language } => {
            if text.trim().is_empty() || text.len() > 40_000 || !language_valid(&language) {
                return Err("Enter text and a valid speech language.".into());
            }
            let input = dir.path().join("input.txt");
            fs::write(&input, text).map_err(|_| "Could not prepare the speech text.")?;
            (
                input,
                "output.wav",
                120,
                "speak",
                vec!["--language".into(), language],
                "--text-file",
            )
        }
        Tool::RemoveBackground { bytes, media_type } => (
            write_media(dir.path(), &bytes, &media_type, false)?,
            "output.png",
            60,
            "remove-background",
            vec![],
            "--in",
        ),
        Tool::Transcribe {
            bytes,
            media_type,
            locale,
        } => {
            if locale
                .as_deref()
                .is_some_and(|locale| !language_valid(locale))
            {
                return Err("Invalid transcription language.".into());
            }
            let flags = locale
                .map(|locale| vec!["--locale".into(), locale])
                .unwrap_or_default();
            (
                write_media(dir.path(), &bytes, &media_type, true)?,
                "output.json",
                600,
                "transcribe",
                flags,
                "--in",
            )
        }
        Tool::Upscale {
            bytes,
            media_type,
            scale,
        } => {
            if !available["upscaleFactors"]
                .as_array()
                .is_some_and(|factors| factors.contains(&json!(scale)))
            {
                return Err("The requested Apple upscaling factor is unavailable.".into());
            }
            (
                write_media(dir.path(), &bytes, &media_type, false)?,
                "output.png",
                180,
                "upscale",
                vec!["--scale".into(), scale.to_string()],
                "--in",
            )
        }
    };
    let output = dir.path().join(output);
    let mut args = vec![
        command,
        input_flag,
        input.to_str().ok_or("Invalid temporary path.")?,
        "--out",
        output.to_str().ok_or("Invalid temporary path.")?,
    ];
    args.extend(flags.iter().map(String::as_str));
    process(&helper, &args, Duration::from_secs(timeout), &canceled)?;
    if canceled() {
        return Err("The Apple AI request was canceled.".into());
    }
    let file = File::open(&output).map_err(|_| "The Apple AI tool did not produce an output.")?;
    if command == "transcribe" {
        let bytes =
            bounded(file, MAX_REPORT).map_err(|_| "The transcript exceeds its size limit.")?;
        let transcript: Value =
            serde_json::from_slice(&bytes).map_err(|_| "Invalid transcript.")?;
        if !transcript["segments"].as_array().is_some_and(|segments| segments.iter().all(|segment| {
            matches!((segment["start"].as_f64(), segment["end"].as_f64()), (Some(start), Some(end)) if start >= 0.0 && end >= start)
                && segment["text"].is_string()
        })) { return Err("Invalid transcript timestamps.".into()); }
        Ok(transcript)
    } else {
        let bytes =
            bounded(file, MAX_OUTPUT).map_err(|_| "The Apple AI result exceeds its size limit.")?;
        let valid = if command == "speak" {
            bytes.len() >= 44 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE"
        } else {
            bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        };
        if !valid {
            return Err("The Apple AI tool returned invalid media.".into());
        }
        Ok(json!({"bytes": STANDARD.encode(bytes)}))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Task {
    id: Uuid,
    tool: Tool,
}

struct ActiveTask;

impl Drop for ActiveTask {
    fn drop(&mut self) {
        TASKS.lock().unwrap().active = None;
    }
}

pub(crate) async fn request(
    window: WebviewWindow,
    directory: PathBuf,
    document: Uuid,
    channel: String,
    data: Value,
) -> Result<Value, String> {
    let state = window.state::<Host>();
    if channel == "apple-ai:status" && data.is_null() {
        let mut status = tauri::async_runtime::spawn_blocking(status)
            .await
            .map_err(|_| "Could not read Apple AI status.")?;
        status["enabled"] = json!(enabled(&directory));
        return Ok(status);
    }
    if channel == "apple-ai:cancel" {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Cancel {
            id: Uuid,
        }
        let Cancel { id } =
            serde_json::from_value(data).map_err(|_| "Invalid Apple AI cancellation.")?;
        let mut tasks = TASKS.lock().unwrap();
        let key = (document, id);
        if tasks.active == Some(key) {
            CANCELED.store(true, Ordering::Release);
        } else {
            if tasks.early_cancel.len() >= 32 {
                tasks.early_cancel.pop_front();
            }
            tasks.early_cancel.push_back(key);
        }
        return Ok(Value::Null);
    }
    if channel != "apple-ai:run" || !vault::source_enabled(&directory) || !enabled(&directory) {
        return Err("Enable Apple AI and select BYOK in Settings.".into());
    }
    let Task { id, tool } =
        serde_json::from_value(data).map_err(|_| "Invalid Apple AI request.")?;
    let task = {
        let mut tasks = TASKS.lock().unwrap();
        let key = (document, id);
        if let Some(index) = tasks.early_cancel.iter().position(|entry| *entry == key) {
            tasks.early_cancel.remove(index);
            return Err("The Apple AI request was canceled.".into());
        }
        if tasks.active.is_some() {
            return Err("An Apple AI tool is already running.".into());
        }
        CANCELED.store(false, Ordering::Release);
        tasks.active = Some(key);
        ActiveTask
    };
    let context = state
        .byok_context()
        .await
        .map_err(|_| "The destination project is unavailable.")?;
    if context.0 != Some(document) || context.1.is_null() {
        return Err("Open a project before running Apple AI.".into());
    }
    let worker_window = window.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _task = task;
        let state = worker_window.state::<Host>();
        run(tool, || {
            CANCELED.load(Ordering::Acquire) || state.dapi_generation() != Some(document)
        })
    })
    .await
    .map_err(|_| "The Apple AI task stopped unexpectedly.")??;
    if state.byok_context().await.ok().as_ref() != Some(&context)
        || !state.active_document(document).await
    {
        return Err("The destination project changed.".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_media_and_bounds_reports() {
        let dir = tempfile::tempdir().unwrap();
        assert!(write_media(dir.path(), "YQ==", "../../png", false).is_err());
        assert!(write_media(dir.path(), "invalid==", "image/png", false).is_err());
        assert_eq!(bounded(&b"ok"[..], 2).unwrap(), b"ok");
        assert!(bounded(&b"overflow"[..], 2).is_err());
        assert!(language_valid("en-US"));
        assert!(!language_valid("../en-US"));
    }

    #[test]
    fn reads_a_successful_report_and_persists_the_local_opt_in() {
        let result = process(
            Path::new("/usr/bin/printf"),
            &[r#"{"ok":true}"#],
            Duration::from_secs(2),
            || false,
        )
        .unwrap();
        assert_eq!(result, json!({"ok": true}));
        let dir = tempfile::tempdir().unwrap();
        assert!(!enabled(dir.path()));
        set_enabled(dir.path(), true).unwrap();
        assert!(enabled(dir.path()));
        fs::write(dir.path().join("apple-ai-enabled"), b"10").unwrap();
        assert!(!enabled(dir.path()));
        set_enabled(dir.path(), false).unwrap();
        assert!(!enabled(dir.path()));
    }

    #[test]
    fn rejects_oversized_helper_streams() {
        for fd in ["1", "2"] {
            let script = format!(
                "/usr/bin/head -c {} /dev/zero >&{fd}; printf '{{}}'",
                MAX_REPORT + 1
            );
            let error = process(
                Path::new("/bin/sh"),
                &["-c", &script],
                Duration::from_secs(2),
                || false,
            )
            .unwrap_err();
            assert_eq!(error, "Apple AI output exceeded its limit.");
        }
    }

    #[test]
    fn times_out_and_cancels_helpers() {
        let error = process(
            Path::new("/bin/sleep"),
            &["5"],
            Duration::from_millis(5),
            || false,
        )
        .unwrap_err();
        assert!(error.contains("timed out"));
        let error = process(
            Path::new("/bin/sleep"),
            &["5"],
            Duration::from_secs(1),
            || true,
        )
        .unwrap_err();
        assert!(error.contains("canceled"));
    }
}
