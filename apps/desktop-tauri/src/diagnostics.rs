use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::WebviewWindow;
use tauri_runtime_cef::{
    ConsoleMessage, ConsoleMessageLevel, DevToolsProtocol, WebviewCefExt,
    allocate_devtools_message_id,
};

const LOG_LIMIT: usize = 100;
pub(crate) const MEDIA_CHUNK: usize = 8192;
const MAX_PNG_BASE64: usize = (4_usize * 1024 * 1024).div_ceil(3) * 4;

#[derive(Clone, Copy)]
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

#[derive(Clone, Copy)]
struct Entry {
    ts: u64,
    level: Level,
    message: &'static str,
}

#[derive(Default)]
pub(crate) struct Logs(Mutex<VecDeque<Entry>>);

impl Logs {
    pub(crate) fn record(&self, entry: &ConsoleMessage) {
        let level = match entry.level {
            ConsoleMessageLevel::Verbose => Level::Debug,
            ConsoleMessageLevel::Warning => Level::Warning,
            ConsoleMessageLevel::Error | ConsoleMessageLevel::Fatal => Level::Error,
            _ => Level::Info,
        };
        // Renderer strings and source URLs can contain credentials or project
        // data. Only fixed messages cross the local MCP boundary.
        let message = match entry.message.as_str() {
            "orbital-boot: HTML script" => "orbital-boot: HTML script",
            "orbital-boot: module started" => "orbital-boot: module started",
            "orbital-boot: desktop bridge ready" => "orbital-boot: desktop bridge ready",
            "orbital-boot: app module loaded" => "orbital-boot: app module loaded",
            "orbital-boot: module initialization failed" => {
                "orbital-boot: module initialization failed"
            }
            _ if entry.source.starts_with("http://tauri.localhost/") => match level {
                Level::Warning => "Renderer warning",
                Level::Error => "Renderer error",
                _ => return,
            },
            _ => return,
        };
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        self.push(Entry { ts, level, message });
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
            .unwrap_or(LOG_LIMIT as u64)
            .min(LOG_LIMIT as u64);
        let since = args["since"].as_f64().unwrap_or(f64::NEG_INFINITY);
        let contains = args["contains"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let logs = self.0.lock().unwrap();
        let mut entries: Vec<_> = logs.iter().rev()
            .filter(|entry| entry.level as u8 >= min as u8 && entry.ts as f64 > since
                && entry.message.to_ascii_lowercase().contains(&contains))
            .take(tail as usize)
            .map(|entry| json!({"ts": entry.ts, "level": entry.level.name(), "message": entry.message, "source": ""}))
            .collect();
        entries.reverse();
        json!({"entries": entries})
    }
}

type Capture = (i32, mpsc::SyncSender<Vec<u8>>);

#[derive(Clone, Default)]
pub(crate) struct Screenshots(Arc<Mutex<Option<Capture>>>);

impl Screenshots {
    pub(crate) fn observe(&self, window: &WebviewWindow) -> tauri::Result<()> {
        let state = self.clone();
        window.on_dev_tools_protocol(move |protocol| {
            let DevToolsProtocol::MethodResult {
                message_id,
                success,
                result,
            } = protocol
            else {
                return;
            };
            let mut pending = state.0.lock().unwrap();
            if pending.as_ref().is_some_and(|(id, _)| *id == message_id) {
                let (_, reply) = pending.take().unwrap();
                if success && result.len() <= MAX_PNG_BASE64 + 64 {
                    let _ = reply.try_send(result);
                }
            }
        })
    }

    pub(crate) fn capture(&self, window: &WebviewWindow) -> Option<Media> {
        let size = window.inner_size().ok()?;
        if !window.is_visible().ok()?
            || window.is_minimized().ok()?
            || size.width == 0
            || size.height == 0
            || u64::from(size.width) * u64::from(size.height) > 8_000_000
        {
            return None;
        }
        let id = allocate_devtools_message_id().ok()?;
        let (reply, result) = mpsc::sync_channel(1);
        {
            let mut pending = self.0.lock().unwrap();
            if pending.is_some() {
                return None;
            }
            *pending = Some((id, reply));
        }
        // This is a fixed host request on the main CEF browser. No caller
        // controls the protocol method, viewport, or destination.
        let request = json!({
            "id": id, "method": "Page.captureScreenshot",
            "params": {"format": "png", "fromSurface": true, "captureBeyondViewport": false},
        });
        let bytes = window
            .send_dev_tools_message(request.to_string().as_bytes())
            .ok()
            .and_then(|()| result.recv_timeout(Duration::from_secs(3)).ok());
        self.0.lock().unwrap().take();
        let bytes = bytes?;
        let png = serde_json::from_slice::<Value>(&bytes).ok()?;
        let png = png["data"].as_str()?;
        if png.is_empty() || png.len() > MAX_PNG_BASE64 {
            return None;
        }
        Some(Media {
            id: uuid::Uuid::new_v4(),
            json: json!({"png": png}).to_string(),
            offset: 0,
        })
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
        for ts in 1..=105 {
            let level = if ts % 2 == 0 {
                Level::Warning
            } else {
                Level::Info
            };
            logs.push(Entry {
                ts,
                level,
                message: "Fixed diagnostic",
            });
        }
        let all = logs.query(&json!({"tail": 1000}));
        assert_eq!(all["entries"].as_array().unwrap().len(), 100);
        assert_eq!(all["entries"][0]["ts"], 6);
        let filtered = logs
            .query(&json!({"tail": 1, "level": "warning", "since": 100, "contains": "DIAGNOSTIC"}));
        assert_eq!(
            filtered,
            json!({"entries": [{"ts": 104, "level": "warning", "message": "Fixed diagnostic", "source": ""}]})
        );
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
