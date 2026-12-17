use crate::{
    LocalServices, auth, compiler,
    projects::{MEDIA_FOLDER, Project, Snapshot, millis},
    scoped_fs::{Folder, Result, UnsupportedExchange, is_import, mark_import},
    startup::{Document, Load},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use rustix::fs::FileType;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        mpsc::{self, SyncSender},
    },
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, Manager, Theme, WebviewWindow,
    ipc::{Invoke, InvokeBody, InvokeResolver},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const FALLBACK: &str = "This desktop operation requires npm run dev:desktop:electron.";
const CHUNK_SIZE: usize = 1024 * 1024;
const MAX_CHUNK_BASE64: usize = CHUNK_SIZE.div_ceil(3) * 4;
const MAX_IMPORT_SIZE: u64 = 2 * 1024 * 1024 * 1024;
const MAX_IMPORTS: usize = 4;
const MEDIA_TRASH: &str = ".orbital-trash";
const PAID_IMPORT_CONFLICT: &str = "The paid output destination is occupied by a different file.";
type Window = WebviewWindow;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    document: Option<uuid::Uuid>,
    request: Request,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    channel: String,
    data: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Dir {
    dir: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PickSave {
    dir: PathBuf,
    name: String,
    #[serde(rename = "startIn")]
    _start_in: Option<PathBuf>,
    action: SaveAction,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum SaveAction {
    Save,
    Move,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    dir: PathBuf,
    target: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    dir: PathBuf,
    edits: Vec<PropertyEdit>,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum PropertyEdit {
    Set {
        source: String,
        props: serde_json::Map<String, Value>,
        text: Option<String>,
    },
    Insert {
        source: String,
        parent: String,
        tag: String,
        props: serde_json::Map<String, Value>,
        before: Option<String>,
        text: Option<String>,
    },
    Move {
        source: String,
        parent: String,
        before: Option<String>,
    },
    Remove {
        source: String,
    },
    Unroll {
        source: String,
        iterations: Vec<BTreeMap<String, IterationElement>>,
    },
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct IterationElement {
    props: serde_json::Map<String, Value>,
    text: Option<String>,
    pending: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    dir: PathBuf,
    config: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    dir: PathBuf,
    manifest: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    dir: PathBuf,
    #[serde(rename = "displayName")]
    display_name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Media {
    dir: PathBuf,
    source: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MediaRemove {
    dir: PathBuf,
    path: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TransferRequest {
    selector: String,
    absolute_path: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TransferChunk {
    id: uuid::Uuid,
}

struct Transfer {
    id: uuid::Uuid,
    file: File,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportOpen {
    name: String,
    size: u64,
    paid: Option<PaidImport>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PaidImport {
    project_dir: PathBuf,
    project_id: String,
    job_id: uuid::Uuid,
    index: u8,
    count: u8,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PaidTransfer {
    project_dir: PathBuf,
    project_id: String,
    job_id: uuid::Uuid,
    files: Vec<PaidFile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PaidFile {
    name: String,
    size: u64,
    digest: String,
}

impl PaidTransfer {
    fn authorize(&self, paid: &PaidImport, name: &str, size: u64) -> Result<[u8; 32]> {
        let file = self.files.get(usize::from(paid.index))
            .filter(|file| file.name == name && file.size == size)
            .ok_or("Invalid paid media output.")?;
        if paid.project_dir != self.project_dir || paid.project_id != self.project_id
            || paid.job_id != self.job_id || usize::from(paid.count) != self.files.len()
        {
            return Err("The paid media output is outside its authorized destination.".into());
        }
        STANDARD.decode(&file.digest)?.try_into().map_err(|_| "Invalid paid media digest.".into())
    }
}

impl PaidImport {
    fn check(&self, name: &str, extension: &str, size: u64, project: &Project) -> Result<()> {
        if self.project_dir != project.path
            || project.info()?["id"] != self.project_id
            || self.job_id.get_version() != Some(uuid::Version::Random)
            || self.count > 32
            || self.index >= self.count
            || size > 24 * 1024 * 1024
            || !matches!(extension, "jpg" | "png" | "webp" | "mp4")
        {
            return Err("Invalid paid media destination.".into());
        }
        let suffix = if self.count == 1 {
            String::new()
        } else {
            format!("-{}", self.index + 1)
        };
        if name != format!("image-{}{suffix}.{extension}", self.job_id) {
            return Err("Invalid paid media filename.".into());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportChunk {
    id: uuid::Uuid,
    base64: String,
}

struct MediaImport {
    folder: Folder,
    staged: Option<PathBuf>,
    name: PathBuf,
    file: File,
    size: u64,
    received: u64,
    digest: Option<[u8; 32]>,
}

fn digest_matches(file: &File, size: u64, expected: [u8; 32]) -> Result<bool> {
    let mut sha = Sha256::new();
    let count = std::io::copy(&mut file.take(size + 1), &mut sha)?;
    Ok(count == size && <[u8; 32]>::from(sha.finalize()) == expected)
}

impl Drop for MediaImport {
    fn drop(&mut self) {
        if let Some(staged) = &self.staged {
            let _ = self.folder.unlink_file(staged, &self.file);
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ColorMode {
    mode: Mode,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Light,
    Dark,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Compose {
    transform: [f64; 9],
}

enum Work {
    Request(Window, Envelope, InvokeResolver),
    Loaded(Window, tauri::Url),
    Changed(uuid::Uuid, PathBuf, Vec<PathBuf>),
    DapiCall(
        uuid::Uuid,
        Option<uuid::Uuid>,
        Option<PathBuf>,
        String,
        Value,
        tokio::sync::oneshot::Sender<Result<Value>>,
    ),
    DapiScope(tokio::sync::oneshot::Sender<(Option<uuid::Uuid>, Option<PathBuf>)>),
    #[cfg(target_os = "macos")]
    ByokContext(tokio::sync::oneshot::Sender<(Option<uuid::Uuid>, Value)>),
    #[cfg(target_os = "macos")]
    ActiveDocument(uuid::Uuid, tokio::sync::oneshot::Sender<bool>),
    DapiCancel(uuid::Uuid),
    DapiInvalidate,
    Stop,
}

type DapiPending = BTreeMap<
    uuid::Uuid,
    (
        uuid::Uuid,
        tokio::sync::oneshot::Sender<Result<Value>>,
        Option<PathBuf>,
        Option<PathBuf>,
    ),
>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DapiReply {
    id: uuid::Uuid,
    ok: bool,
    data: Option<Value>,
    error: Option<DapiReplyError>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DapiReplyError {
    message: String,
    code: Option<String>,
}

struct CancelDapi<'a>(&'a SyncSender<Work>, uuid::Uuid);

impl Drop for CancelDapi<'_> {
    fn drop(&mut self) {
        let _ = self.0.try_send(Work::DapiCancel(self.1));
    }
}

fn cancel_dapi(window: &Window, id: uuid::Uuid) {
    let _ = window.emit_to(
        "main",
        "main:event",
        json!({
            "channel": "dapi:cancel", "data": { "id": id }
        }),
    );
}

type Closing = Arc<Mutex<Option<SyncSender<bool>>>>;

pub struct Host {
    queue: SyncSender<Work>,
    closing: Closing,
    navigation: Arc<Navigation>,
    dapi_generation: Arc<Mutex<Option<uuid::Uuid>>>,
}

#[derive(Default)]
struct Navigation {
    load: Mutex<Option<(tauri::Url, bool, SyncSender<bool>)>>,
    acknowledgement: Mutex<Option<(uuid::Uuid, SyncSender<()>)>>,
}

impl Navigation {
    fn acknowledge(&self, token: Option<uuid::Uuid>) -> bool {
        let mut pending = self.acknowledgement.lock().unwrap();
        if !pending
            .as_ref()
            .is_some_and(|(expected, _)| Some(*expected) == token)
        {
            return false;
        }
        pending
            .take()
            .is_some_and(|(_, ready)| ready.try_send(()).is_ok())
    }

    fn handoff(&self, document: &Document, window: &Window, url: &tauri::Url) -> Result<()> {
        let (send, ready) = mpsc::sync_channel(1);
        *self.acknowledgement.lock().unwrap() = Some((document.token(), send));
        let delivered = document.deliver(window, url, true);
        let acknowledged = delivered.is_ok() && ready.recv_timeout(Duration::from_secs(3)).is_ok();
        *self.acknowledgement.lock().unwrap() = None;
        delivered?;
        if !acknowledged {
            return Err("The new project document did not acknowledge the handoff.".into());
        }
        Ok(())
    }
}

impl Host {
    pub fn start(app: AppHandle, data: PathBuf) -> std::io::Result<Self> {
        let (send, work) = mpsc::sync_channel(32);
        let events = send.clone();
        let closing = Closing::default();
        let close_ready = closing.clone();
        let navigation = Arc::new(Navigation::default());
        let worker_navigation = navigation.clone();
        let dapi_generation = Arc::new(Mutex::new(None));
        let worker_generation = dapi_generation.clone();
        std::thread::Builder::new()
            .name("orbital-project".into())
            .spawn(move || {
                let mut state = Session {
                    data,
                    project: None,
                    save: None,
                    watch: None,
                    transfer: None,
                    imports: BTreeMap::new(),
                    closing: close_ready,
                };
                let mut document = Document::default();
                let mut candidate = None;
                let mut dapi = DapiPending::new();
                let mut paid_transfer: Option<(uuid::Uuid, PaidTransfer)> = None;
                for job in work {
                    match job {
                        Work::Request(
                            window,
                            Envelope {
                                document: token,
                                request,
                            },
                            reply,
                        ) => {
                            #[cfg(target_os = "macos")]
                            if document.admits(token) && crate::vault::is_byok_request(&request.channel) {
                                let dir = state.data.clone();
                                let generation = *worker_generation.lock().unwrap();
                                let project = byok_project(state.project.as_ref());
                                tauri::async_runtime::spawn(async move {
                                    let result = crate::vault::byok_request(window, request.channel, request.data, dir, generation, project, token).await;
                                    let answer = match result {
                                        Ok(result) if result["error"]["code"].is_string() => json!({
                                            "id": request.id, "ok": false,
                                            "error": result["error"]["message"].as_str().unwrap_or("The BYOK request failed."),
                                            "code": result["error"]["code"],
                                        }),
                                        Ok(result) => reply_value(request.id, Ok(result["data"].clone())),
                                        Err(error) => reply_value(request.id, Err(error.into())),
                                    };
                                    reply.resolve(answer);
                                });
                                continue;
                            }
                            let response = if !document.admits(token) {
                                Err("The desktop document is no longer active.".into())
                            } else if request.channel == "dapi:ready" && request.data.is_null() {
                                *worker_generation.lock().unwrap() = Some(document.token());
                                Ok(Value::Null)
                            } else if request.channel == "dapi:open" {
                                (|| -> Result<Value> {
                                    let (id, dir): (uuid::Uuid, PathBuf) = parse(request.data)?;
                                    let generation = *worker_generation.lock().unwrap();
                                    let sender = take_dapi_open(&mut dapi, generation, state.project.as_ref().map(|p| p.path.as_path()), id, &dir)?;
                                    let result = (|| -> std::result::Result<Value, &'static str> {
                                        state.switch_ready().map_err(|_| "Finish pending project work before switching.")?;
                                        if !trust(&window, &dir, false) {
                                            return Err("Project access was declined.");
                                        }
                                        if sender.is_closed() || *worker_generation.lock().unwrap() != generation {
                                            return Err("The DAPI project request expired.");
                                        }
                                        let project = Project::open(dir).map_err(|_| "Could not open an existing Orbital project in that folder.")?;
                                        let info = checked_info(&project).map_err(|_| "The requested project could not be verified.")?;
                                        if sender.is_closed() || *worker_generation.lock().unwrap() != generation {
                                            return Err("The DAPI project request expired.");
                                        }
                                        *worker_generation.lock().unwrap() = None;
                                        for (id, _) in std::mem::take(&mut dapi) {
                                            cancel_dapi(&window, id);
                                        }
                                        let dir = project.path.clone();
                                        candidate = Some(project);
                                        if state.request(
                                            &window, &events, &worker_navigation, &mut document,
                                            &mut candidate, "projects:switch", json!({ "dir": dir }), None,
                                        ).is_err() {
                                            *worker_generation.lock().unwrap() = generation;
                                            return Err("Could not switch project documents.");
                                        }
                                        Ok(json!({"id": info["id"], "name": info["displayName"], "dir": info["dir"]}))
                                    })();
                                    let result = match result {
                                        Ok(data) => json!({"ok": true, "data": data}),
                                        Err(message) => json!({"ok": false, "error": {"message": message}}),
                                    };
                                    let _ = sender.send(Ok(result));
                                    Ok(Value::Null)
                                })()
                            } else if request.channel == "dapi:reply" {
                                if *worker_generation.lock().unwrap() == token {
                                    complete_dapi(&mut dapi, document.token(), state.project.as_ref().map(|p| p.path.as_path()), request.data)
                                } else {
                                    Err("The DAPI document is no longer active.".into())
                                }
                            } else {
                                let switching = request.channel == "projects:switch";
                                let ready = if switching {
                                    let ready = worker_generation.lock().unwrap().take();
                                    for (id, _) in std::mem::take(&mut dapi) {
                                        cancel_dapi(&window, id);
                                    }
                                    ready
                                } else {
                                    None
                                };
                                // Only the in-flight native BYOK delivery can reserve a deterministic filename.
                                let paid = paid_transfer.as_ref().and_then(|(id, transfer)| {
                                    dapi.get(id).filter(|(generation, reply, _, _)| {
                                        Some(*generation) == token && !reply.is_closed()
                                    }).map(|_| transfer)
                                });
                                let response = state.request(
                                    &window,
                                    &events,
                                    &worker_navigation,
                                    &mut document,
                                    &mut candidate,
                                    &request.channel,
                                    request.data,
                                    paid,
                                );
                                if ready == Some(document.token()) && response.is_err() {
                                    *worker_generation.lock().unwrap() = ready;
                                }
                                response
                            };
                            reply.resolve(reply_value(request.id, response));
                        }
                        Work::Loaded(window, url) => {
                            *worker_generation.lock().unwrap() = None;
                            dapi.clear();
                            document.refresh(&window, &url);
                        }
                        Work::DapiScope(reply) => {
                            let generation = *worker_generation.lock().unwrap();
                            let _ = reply.send((generation, state.project.as_ref().map(|project| project.path.clone())));
                        }
                        #[cfg(target_os = "macos")]
                        Work::ByokContext(reply) => {
                            let generation = *worker_generation.lock().unwrap();
                            let _ = reply.send((generation, byok_project(state.project.as_ref())));
                        }
                        #[cfg(target_os = "macos")]
                        Work::ActiveDocument(token, reply) => {
                            let _ = reply.send(document.admits(Some(token)));
                        }
                        Work::DapiCall(id, generation, project, tool, mut args, response) => {
                            if generation != Some(document.token())
                                || *worker_generation.lock().unwrap() != generation
                                || project.as_deref() != state.project.as_ref().map(|p| p.path.as_path())
                                || response.is_closed() {
                                continue;
                            }
                            let Some(window) = app.get_webview_window("main") else {
                                continue;
                            };
                            dapi.retain(|_, (_, response, _, _)| !response.is_closed());
                            if dapi.len() >= 8 {
                                let _ = response.send(Err("The editor is busy.".into()));
                                continue;
                            }
                            if tool == "byok:import-finish" {
                                paid_transfer = args.as_object_mut().and_then(|args| args.remove("paid"))
                                    .and_then(|paid| parse(paid).ok()).map(|paid| (id, paid));
                            }
                            if window.emit_to("main", "main:event", json!({
                                "channel": "dapi:call", "document": document.token(), "data": { "id": id, "tool": tool, "args": args }
                            })).is_ok() {
                                let target = (tool == "open").then(|| args["dir"].as_str().map(PathBuf::from)).flatten();
                                dapi.insert(id, (document.token(), response, target, project));
                            }
                        }
                        Work::DapiCancel(id) => {
                            if dapi.remove(&id).is_some()
                                && let Some(window) = app.get_webview_window("main")
                            {
                                cancel_dapi(&window, id);
                            }
                        }
                        Work::DapiInvalidate => dapi.clear(),
                        Work::Changed(watch, dir, paths) => state.changed(&app, watch, &dir, paths),
                        Work::Stop => break,
                    }
                }
            })?;
        Ok(Self {
            queue: send,
            closing,
            navigation,
            dapi_generation,
        })
    }

    pub(crate) fn invalidate_dapi(&self) {
        *self.dapi_generation.lock().unwrap() = None;
        let _ = self.queue.try_send(Work::DapiInvalidate);
    }

    pub(crate) fn dapi_generation(&self) -> Option<uuid::Uuid> {
        *self.dapi_generation.lock().unwrap()
    }

    #[cfg(target_os = "macos")]
    pub(crate) async fn byok_context(&self) -> Result<(Option<uuid::Uuid>, Value)> {
        let (reply, result) = tokio::sync::oneshot::channel();
        self.queue
            .try_send(Work::ByokContext(reply))
            .map_err(|_| "The project queue is unavailable.")?;
        Ok(tokio::time::timeout(Duration::from_secs(3), result).await??)
    }

    #[cfg(target_os = "macos")]
    pub(crate) async fn active_document(&self, token: uuid::Uuid) -> bool {
        let (reply, result) = tokio::sync::oneshot::channel();
        self.queue.try_send(Work::ActiveDocument(token, reply)).is_ok()
            && matches!(tokio::time::timeout(Duration::from_secs(3), result).await, Ok(Ok(true)))
    }

    pub(crate) async fn dapi_scope(&self) -> Result<(Option<uuid::Uuid>, Option<PathBuf>)> {
        let (reply, result) = tokio::sync::oneshot::channel();
        self.queue.try_send(Work::DapiScope(reply)).map_err(|_| "The project queue is unavailable.")?;
        Ok(tokio::time::timeout(Duration::from_secs(3), result).await??)
    }

    pub(crate) async fn call_dapi(
        &self,
        generation: Option<uuid::Uuid>,
        project: Option<PathBuf>,
        tool: String,
        args: Value,
    ) -> Result<Value> {
        let id = uuid::Uuid::new_v4();
        let (reply, ready) = tokio::sync::oneshot::channel();
        self.queue
            .try_send(Work::DapiCall(id, generation, project, tool, args, reply))
            .map_err(|_| "The desktop project queue is busy or closed.")?;
        let _cancel = CancelDapi(&self.queue, id);
        tokio::time::timeout(Duration::from_secs(30), ready)
            .await
            .map_err(|_| "The editor did not reply in time.")?
            .map_err(|_| "The editor document changed before replying.")?
    }

    pub fn loaded(&self, window: Window, url: tauri::Url) {
        let _ = self.queue.try_send(Work::Loaded(window, url));
    }

    pub fn navigation(&self, url: &tauri::Url, load: Load) -> bool {
        let mut pending = self.navigation.load.lock().unwrap();
        let Some((_, committed, ready)) = pending.as_mut().filter(|(expected, _, _)| {
            expected[..url::Position::AfterQuery] == url[..url::Position::AfterQuery]
        }) else {
            return false;
        };
        match load {
            Load::Committed => *committed = true,
            Load::Finished if *committed => {
                let _ = ready.try_send(true);
            }
            Load::Failed => {
                let _ = ready.try_send(false);
            }
            Load::Finished => {}
        }
        true
    }

    pub fn stop(&self) {
        let _ = self.queue.try_send(Work::Stop);
    }
    pub fn request_close(&self, window: Window) {
        let (sender, ready) = mpsc::sync_channel(1);
        {
            let mut pending = self.closing.lock().unwrap();
            if pending.is_some() {
                return;
            }
            *pending = Some(sender);
        }
        let emitted = window
            .emit_to(
                "main",
                "main:event",
                json!({
                    "channel": "window:close-requested", "data": null
                }),
            )
            .is_ok();
        let closing = self.closing.clone();
        std::thread::spawn(move || {
            let close = (emitted && ready.recv_timeout(Duration::from_secs(20)) == Ok(true))
                || confirm(
                    &window,
                    "Quit with unsaved edits?",
                    "Orbital could not confirm that all edits were saved. Quit anyway?".into(),
                    "Quit Anyway",
                );
            *closing.lock().unwrap() = None;
            if close {
                window.app_handle().exit(0);
            }
        });
    }
}

fn take_dapi_open(
    pending: &mut DapiPending,
    generation: Option<uuid::Uuid>,
    project: Option<&Path>,
    id: uuid::Uuid,
    dir: &Path,
) -> Result<tokio::sync::oneshot::Sender<Result<Value>>> {
    if dir.is_absolute()
        && pending.get(&id).is_some_and(|(token, sender, target, origin)| {
            Some(*token) == generation && !sender.is_closed() && target.as_deref() == Some(dir) && origin.as_deref() == project
        })
    {
        return Ok(pending.remove(&id).unwrap().1);
    }
    Err("The DAPI project request is no longer valid.".into())
}

fn complete_dapi(dapi: &mut DapiPending, document: uuid::Uuid, project: Option<&Path>, data: Value) -> Result<Value> {
    if serde_json::to_vec(&data)?.len() > 48 * 1024 {
        return Err("The DAPI reply exceeds the frame limit.".into());
    }
    let reply: DapiReply = parse(data)?;
    if !dapi.get(&reply.id).is_some_and(|(token, _, _, origin)| *token == document && origin.as_deref() == project) {
        return Err("The DAPI call is no longer pending.".into());
    }
    let result = match (reply.ok, reply.data, reply.error) {
        (true, data, None) => json!({"ok": true, "data": data}),
        (false, None, Some(error)) if error.message.len() <= 1024 => {
            json!({"ok": false, "error": {"code": error.code, "message": error.message}})
        }
        _ => return Err("Invalid DAPI reply.".into()),
    };
    if let Some((_, response, _, _)) = dapi.remove(&reply.id) {
        let _ = response.send(Ok(result));
    }
    Ok(Value::Null)
}

fn cli_binary() -> Result<PathBuf> {
    Ok(tauri::utils::platform::external_bin_dir()?.join("orbital-cli"))
}

fn supported_media_extension(extension: &str) -> bool {
    matches!(
        extension,
        "mp4"
            | "mov"
            | "m4v"
            | "webm"
            | "mkv"
            | "avi"
            | "mpeg"
            | "mpg"
            | "ts"
            | "m2ts"
            | "mp3"
            | "wav"
            | "ogg"
            | "oga"
            | "ogv"
            | "opus"
            | "m4a"
            | "aac"
            | "flac"
            | "aif"
            | "aiff"
            | "png"
            | "apng"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "bmp"
            | "tiff"
            | "tif"
            | "heic"
            | "heif"
            | "ico"
            | "srt"
            | "vtt"
            | "json"
            | "mask"
    )
}

fn parse<T: serde::de::DeserializeOwned>(data: Value) -> Result<T> {
    serde_json::from_value(data).map_err(|_| "Invalid desktop request payload.".into())
}

#[cfg(target_os = "macos")]
fn byok_project(project: Option<&Project>) -> Value {
    project
        .and_then(|project| project.byok_identity().ok())
        .unwrap_or(Value::Null)
}

fn reply_value(id: String, result: Result<Value>) -> Value {
    match result {
        Ok(data) => json!({ "id": id, "ok": true, "data": data }),
        Err(error) => json!({ "id": id, "ok": false, "error": error.to_string() }),
    }
}

// Enqueue before yielding back to Tauri, keeping renderer writes and saves in arrival order.
pub fn main_request(invoke: Invoke) -> bool {
    if invoke.message.command() != "main_request" {
        return false;
    }
    let webview = invoke.message.webview_ref();
    let Some(window) = webview
        .app_handle()
        .get_webview_window("main")
        .filter(|_| webview.label() == "main")
    else {
        invoke
            .resolver
            .reject("Only the local main webview may call main_request.");
        return true;
    };
    let payload = invoke.message.payload();
    if let InvokeBody::Json(body) = payload
        && let Some(request) = body.get("request")
        && request.get("channel").and_then(Value::as_str) == Some("file:import-chunk")
        && request["data"]["base64"]
            .as_str()
            .is_some_and(|value| value.len() > MAX_CHUNK_BASE64)
    {
        invoke.resolver.resolve(reply_value(
            request["id"]
                .as_str()
                .filter(|id| id.len() <= 128)
                .unwrap_or_default()
                .into(),
            Err("Media import chunk exceeds 1 MiB.".into()),
        ));
        return true;
    }
    let envelope = match payload {
        InvokeBody::Json(value) => parse::<Envelope>(value.clone()),
        _ => Err("Invalid desktop request envelope.".into()),
    };
    let envelope = match envelope {
        Ok(envelope) => envelope,
        Err(error) => {
            invoke.resolver.reject(error.to_string());
            return true;
        }
    };
    let request = &envelope.request;
    if request.id.is_empty() || request.id.len() > 128 || request.channel.len() > 80 {
        invoke.resolver.resolve(reply_value(
            request.id.clone(),
            Err("Invalid desktop request envelope.".into()),
        ));
        return true;
    }
    let host = window.state::<Host>();
    // The project worker is waiting for this receipt and cannot service its queue.
    if request.channel == "window:document-ready" {
        let response = if request.data.is_null() && host.navigation.acknowledge(envelope.document) {
            Ok(Value::Null)
        } else {
            Err("The desktop document handoff is no longer pending.".into())
        };
        invoke
            .resolver
            .resolve(reply_value(request.id.clone(), response));
        return true;
    }
    let queue = host.queue.clone();
    if let Err(
        mpsc::TrySendError::Full(Work::Request(_, envelope, reply))
        | mpsc::TrySendError::Disconnected(Work::Request(_, envelope, reply)),
    ) = queue.try_send(Work::Request(window, envelope, invoke.resolver))
    {
        reply.resolve(reply_value(
            envelope.request.id,
            Err("The desktop project queue is busy or closed.".into()),
        ));
    }
    true
}

struct Session {
    data: PathBuf,
    project: Option<Project>,
    save: Option<(PathBuf, Folder)>,
    watch: Option<(uuid::Uuid, RecommendedWatcher)>,
    transfer: Option<Transfer>,
    imports: BTreeMap<uuid::Uuid, MediaImport>,
    closing: Closing,
}

impl Session {
    fn get_project(&mut self, dir: &Path) -> Result<Value> {
        if self
            .project
            .as_ref()
            .is_some_and(|project| project.path == dir)
        {
            return self.active(dir)?.info();
        }
        Ok(Value::Null)
    }

    fn active(&mut self, dir: &Path) -> Result<&mut Project> {
        let project = self
            .project
            .as_mut()
            .ok_or("Open a project through the native picker first.")?;
        project.authorize(dir)?;
        Ok(project)
    }

    fn switch_ready(&self) -> Result<()> {
        if !self.imports.is_empty() {
            return Err("Finish or cancel media imports before switching projects.".into());
        }
        if self
            .project
            .as_ref()
            .is_some_and(|project| project.write_failed)
        {
            return Err("A project write failed. Reload before switching projects.".into());
        }
        Ok(())
    }

    fn replace_project(&mut self, project: Project) {
        self.project = Some(project);
        self.save = None;
        self.watch = None;
        self.transfer = None;
    }

    fn request(
        &mut self,
        window: &Window,
        events: &SyncSender<Work>,
        navigation: &Navigation,
        document: &mut Document,
        candidate: &mut Option<Project>,
        channel: &str,
        data: Value,
        paid: Option<&PaidTransfer>,
    ) -> Result<Value> {
        match channel {
            "projects:create" | "projects:pick-folder" | "projects:open-recent" => {
                *candidate = None;
                self.switch_ready()?;
                let project = match channel {
                    "projects:create" => {
                        parse::<()>(data)?;
                        let draft = Project::create(&self.data)?;
                        checked_info(&draft)?;
                        draft
                    }
                    "projects:open-recent" => {
                        let Dir { dir } = parse(data)?;
                        let project = match Project::open_draft(&self.data, &dir)? {
                            Some(draft) => draft,
                            None => Project::open(dir)?,
                        };
                        approve_project(project, |path| trust(window, path, false))?
                    }
                    _ => {
                        parse::<()>(data)?;
                        let Some(path) = window
                            .dialog()
                            .file()
                            .set_parent(window)
                            .set_title("Open Orbital project")
                            .blocking_pick_folder()
                        else {
                            return Ok(Value::Null);
                        };
                        let project = Project::open(path.into_path()?)?;
                        approve_project(project, |path| trust(window, path, false))?
                    }
                };
                let info = project.info()?;
                *candidate = Some(project);
                Ok(info)
            }
            "projects:switch-cancel" => {
                parse::<()>(data)?;
                *candidate = None;
                Ok(Value::Null)
            }
            "projects:switch" => {
                let Dir { dir } = parse(data)?;
                let project = candidate.take().ok_or("Choose a project first.")?;
                self.switch_ready()?;
                project.authorize(&dir)?;
                let info = checked_info(&project)?;
                let id = info["id"].as_str().ok_or("Invalid project ID.")?;
                let (next, url) = Document::for_project(id)?;
                let previous_url = window.url()?;
                let (send, ready) = mpsc::sync_channel(1);
                *navigation.load.lock().unwrap() = Some((url.clone(), false, send));
                let started = window.navigate(url.clone());
                let loaded =
                    started.is_ok() && ready.recv_timeout(Duration::from_secs(15)) == Ok(true);
                *navigation.load.lock().unwrap() = None;
                started?;
                let handoff = if loaded {
                    checked_info(&project).and_then(|_| navigation.handoff(&next, window, &url))
                } else {
                    Err("Could not load the new project document.".into())
                };
                if let Err(error) = handoff {
                    let message = match window.navigate(previous_url) {
                        Ok(()) => error.to_string(),
                        Err(_) => {
                            format!("{error}\n\nCould not return to the previous project view.")
                        }
                    };
                    window
                        .dialog()
                        .message(message)
                        .title("Could not switch projects")
                        .parent(window)
                        .kind(MessageDialogKind::Error)
                        .show(|_| {});
                    return Err(error);
                }
                self.replace_project(project);
                *document = next;
                Ok(Value::Null)
            }
            "file:import-open" => self.import_open(parse(data)?, paid, |project| {
                confirm(
                    window,
                    "Import media?",
                    format!(
                        "Copy the selected media into this project?\n\n{}",
                        project.path.display()
                    ),
                    "Import Media",
                )
            }),
            _ => self.dispatch(window, events, channel, data),
        }
    }

    fn dispatch(
        &mut self,
        window: &Window,
        events: &SyncSender<Work>,
        channel: &str,
        data: Value,
    ) -> Result<Value> {
        match channel {
            #[cfg(target_os = "macos")]
            "ai-source:get" | "ai-source:set" => {
                crate::vault::ai_source(&self.data, channel, &data).map_err(Into::into)
            }
            #[cfg(target_os = "macos")]
            "byok:agent-status" if data.is_null() => Ok(
                json!({"supported": true, "listening": window.state::<crate::vault::PrivateAgent>().listen(window, &self.data)}),
            ),
            #[cfg(target_os = "macos")]
            "credentials:status"
            | "credentials:save"
            | "credentials:remove"
            | "credentials:enable"
            | "credentials:agent-access" => {
                crate::vault::dispatch(window, channel, &data).map_err(Into::into)
            }
            "agent-chat:endpoint" => {
                parse::<()>(data)?;
                #[cfg(unix)]
                return window
                    .state::<crate::sidecar::Supervisor>()
                    .chat_endpoint(
                        window
                            .app_handle()
                            .path()
                            .app_local_data_dir()?
                            .join("agent-chat"),
                    )
                    .map_err(|_| "The local agent host is unavailable.".into());
                #[cfg(not(unix))]
                Ok(Value::Null)
            }
            "mcp:tauri-config" => {
                let args = match data {
                    Value::Null => vec!["mcp"],
                    data if data == json!({"byok": true}) => {
                        #[cfg(target_os = "macos")]
                        if window
                            .state::<crate::vault::PrivateAgent>()
                            .listen(window, &self.data)
                        {
                            return Ok(
                                json!({"mcpServers": {"diffusion": {"command": cli_binary()?, "args": ["mcp", "--byok"]}}}),
                            );
                        }
                        return Err(
                            "Select BYOK in AI Providers to start the private MCP socket.".into(),
                        );
                    }
                    _ => return Err("Invalid MCP configuration request.".into()),
                };
                let binary = cli_binary()?;
                if !binary.is_file() || window.try_state::<LocalServices>().is_none() {
                    return Err("Local MCP is unavailable.".into());
                }
                Ok(json!({"mcpServers": {"diffusion": {"command": binary, "args": args}}}))
            }
            "mcp:status" if data.is_null() => Ok(json!({"url": "", "agents": []})),
            "mcp:status" | "mcp:apply" | "cli:status" | "cli:install" | "cli:uninstall" => {
                if channel == "mcp:status" && data != json!({"interactive": true}) {
                    return Err("Invalid MCP status request.".into());
                }
                if !matches!(channel, "mcp:status" | "mcp:apply") {
                    parse::<()>(data.clone())?;
                }
                #[cfg(unix)]
                return window
                    .state::<crate::sidecar::Supervisor>()
                    .call(
                        "desktop.settings",
                        json!({
                            "channel": channel, "data": data, "binary": cli_binary()?,
                            "home": window.app_handle().path().home_dir()?,
                        }),
                        Duration::from_secs(5),
                        &[],
                    )
                    .map_err(|_| "Local MCP and CLI settings are unavailable.".into());
                #[cfg(not(unix))]
                Err("Local MCP and CLI settings are unavailable.".into())
            }
            "auth:get-pending-callback" | "auth:tauri-begin" => {
                parse::<()>(data)?;
                if channel == "auth:get-pending-callback" {
                    Ok(json!(window.state::<auth::Callback>().take()))
                } else {
                    let redirect = window.state::<auth::Callback>().begin()?;
                    Ok(json!({ "redirectTo": redirect.as_str() }))
                }
            }
            "projects:current" => {
                parse::<()>(data)?;
                self.project.as_ref().map_or(Ok(Value::Null), |project| {
                    project.authorize(&project.path)?;
                    project.info()
                })
            }
            "projects:get" | "projects:resolve" => {
                let Dir { dir } = parse(data)?;
                self.get_project(&dir)
            }
            "projects:init" => {
                let Dir { dir } = parse(data)?;
                self.active(&dir)?.info()
            }
            "projects:pick-save" => {
                let PickSave {
                    dir, name, action, ..
                } = parse(data)?;
                let project = self.active(&dir)?;
                if action != SaveAction::Save {
                    return Err(FALLBACK.into());
                }
                if project.write_failed {
                    return Err("A project write failed. Reload before saving a copy.".into());
                }
                self.save = None;
                if name.len() > 240
                    || crate::scoped_fs::checked_relative(Path::new(&name)).is_err()
                    || name.contains('/')
                    || name.chars().any(char::is_control)
                {
                    return Err("Choose a valid project folder name.".into());
                }
                let Some(file) = window
                    .dialog()
                    .file()
                    .set_parent(window)
                    .set_title("Save a new Orbital project folder")
                    .set_file_name(name)
                    .blocking_save_file()
                else {
                    return Ok(Value::Null);
                };
                let target = file.into_path()?;
                let leaf = target
                    .file_name()
                    .ok_or("Choose a name for the new project.")?;
                let parent = Folder::open(
                    target
                        .parent()
                        .ok_or("Choose a parent folder for the new project.")?,
                )?;
                if target.starts_with(&dir) || parent.metadata(Path::new(leaf))?.is_some() {
                    return Err("Choose a new folder outside the current project.".into());
                }
                self.save = Some((target.clone(), parent));
                Ok(json!(target))
            }
            "projects:save" => {
                let Save { dir, target } = parse(data)?;
                if !self.imports.is_empty() {
                    return Err("Finish or cancel media imports before saving a copy.".into());
                }
                let (authorized, parent) = self
                    .save
                    .take()
                    .ok_or("Choose the destination with the native save picker first.")?;
                if authorized != target {
                    return Err("Save destination does not match the native picker.".into());
                }
                let saved = self.active(&dir)?.save_as(&target, &parent)?;
                let info = saved.info()?;
                self.project = Some(saved);
                self.watch = None;
                self.transfer = None;
                Ok(info)
            }
            "projects:compile" => {
                let Dir { dir } = parse(data)?;
                let project = self.active(&dir)?;
                let result = compile(project, |path| trust(window, path, true));
                Ok(result
                    .unwrap_or_else(|error| json!({ "ok": false, "error": error.to_string() })))
            }
            "projects:write" => {
                // A malformed edit directed at the active project also blocks an immediate save.
                let requested_dir = data.get("dir").and_then(Value::as_str).map(PathBuf::from);
                let result = self.write(window, data);
                if result.is_err()
                    && let Some(project) = &mut self.project
                    && requested_dir.as_ref() == Some(&project.path)
                {
                    project.write_failed = true;
                }
                result
            }
            "projects:manifest-read" => {
                let Dir { dir } = parse(data)?;
                self.active(&dir)?.refresh_manifest()
            }
            "projects:config-read" => {
                let Dir { dir } = parse(data)?;
                Ok(self.active(&dir)?.approved.record()?["diffusion"].clone())
            }
            "projects:config-write" | "projects:rename" | "projects:manifest-write" => {
                let requested_dir = data.get("dir").and_then(Value::as_str).map(PathBuf::from);
                let result = self.write_metadata(window, channel, data);
                if result.is_err()
                    && let Some(project) = &mut self.project
                    && requested_dir.as_ref() == Some(&project.path)
                {
                    project.write_failed = true;
                }
                result
            }
            "projects:watch" => {
                let Dir { dir } = parse(data)?;
                self.active(&dir)?;
                let queue = events.clone();
                let watched = dir.clone();
                let watch_id = uuid::Uuid::new_v4();
                let mut watch =
                    notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                        if let Ok(event) = event
                            && (event.kind.is_modify()
                                || event.kind.is_create()
                                || event.kind.is_remove())
                        {
                            let _ = queue.try_send(Work::Changed(
                                watch_id,
                                watched.clone(),
                                event.paths,
                            ));
                        }
                    })?;
                watch.watch(&dir, RecursiveMode::Recursive)?;
                self.watch = Some((watch_id, watch));
                Ok(Value::Null)
            }
            "projects:unwatch" => {
                let Dir { dir } = parse(data)?;
                if self
                    .project
                    .as_ref()
                    .is_some_and(|project| project.path == dir)
                {
                    self.watch = None;
                }
                Ok(Value::Null)
            }
            "projects:fs-list" | "projects:fs-stat" | "projects:fs-real-path" => {
                self.media(channel, parse(data)?)
            }
            "projects:fs-remove" => self.remove_media(parse(data)?, |path| {
                confirm(
                    window,
                    "Move imported media to project trash?",
                    format!(
                        "Move this file to the project's hidden {MEDIA_TRASH} folder?\n\n{}",
                        path.display()
                    ),
                    "Move to Trash",
                )
            }),
            "file:transfer" => self.transfer(parse(data)?),
            "file:transfer-next" => self.transfer_next(parse(data)?),
            "file:transfer-cancel" => {
                let TransferChunk { id } = parse(data)?;
                self.cancel_transfer(id);
                Ok(Value::Null)
            }
            "file:import-chunk" => self.import_chunk(parse(data)?),
            "file:import-close" => {
                let TransferChunk { id } = parse(data)?;
                self.import_close(id)
            }
            "file:import-abort" => {
                let TransferChunk { id } = parse(data)?;
                self.import_abort(id)
            }

            "window:close-ready" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct CloseReady {
                    ok: bool,
                }
                let CloseReady { ok } = parse(data)?;
                let saved = self
                    .project
                    .as_ref()
                    .is_none_or(|project| !project.write_failed);
                if let Some(pending) = self.closing.lock().unwrap().as_ref() {
                    let _ = pending.try_send(ok && saved && self.imports.is_empty());
                }
                Ok(Value::Null)
            }
            "window:show" => {
                parse::<()>(data)?;
                window.show()?;
                Ok(Value::Null)
            }
            "window:is-fullscreen" => {
                parse::<()>(data)?;
                Ok(json!(window.is_fullscreen()?))
            }
            "window:set-color-mode" => {
                let ColorMode { mode } = parse(data)?;
                window.set_theme(Some(match mode {
                    Mode::Light => Theme::Light,
                    Mode::Dark => Theme::Dark,
                }))?;
                Ok(Value::Null)
            }
            "checkout:get-pending-callback" => {
                parse::<()>(data)?;
                Ok(Value::Null)
            }
            #[cfg(not(target_os = "macos"))]
            "ai-source:get" => {
                parse::<()>(data)?;
                Ok(json!("cloud"))
            }
            "math:compose" => {
                let Compose { transform } = parse(data)?;
                let matrix = orbital_math::compose(transform);
                if matrix.iter().any(|number| !number.is_finite()) {
                    return Err("Transform exceeds the supported numeric range.".into());
                }
                Ok(json!(matrix))
            }
            _ => Err(FALLBACK.into()),
        }
    }

    fn write(&mut self, window: &Window, data: Value) -> Result<Value> {
        let Edit { dir, edits } = parse(data)?;
        let project = self.active(&dir)?;
        if edits.is_empty() {
            return Ok(json!({ "skipped": [] }));
        }
        let edits = serde_json::to_value(edits)?;
        if edits.as_array().is_some_and(|edits| edits.len() > 128)
            || edits.to_string().len() > 512 * 1024
        {
            return Err("Project edit is too large.".into());
        }
        project.check_clean()?;
        let output = compiler::run(&project.approved, Some(edits))?;
        if !output.skipped.is_empty() {
            return Err(format!(
                "Some edits could not be applied: {}",
                output.skipped.join(", ")
            )
            .into());
        }
        if !output.files.is_empty() {
            confirm_write(window, project, "Apply the requested JSX changes?")?;
            if let Err(error) = project.write_sources(&output.files) {
                return Err(recover_exchange(window, project, error, || {
                    output
                        .files
                        .into_iter()
                        .map(|(file, text)| (file, text.into_bytes()))
                        .collect()
                }));
            }
        }
        Ok(json!({ "skipped": output.skipped, "ids": output.ids, "unrolled": output.unrolled }))
    }

    fn write_metadata(&mut self, window: &Window, channel: &str, data: Value) -> Result<Value> {
        match channel {
            "projects:manifest-write" => {
                let Manifest { dir, manifest } = parse(data)?;
                let project = self.active(&dir)?;
                if !manifest.is_object() || manifest.to_string().len() > 256 * 1024 {
                    return Err("Invalid project asset manifest.".into());
                }
                confirm_write(window, project, "Update the project asset manifest?")?;
                let bytes = yaml::to_string(&manifest)?.into_bytes();
                write_document(window, project, "assets.yml", bytes)?;
                Ok(Value::Null)
            }
            "projects:config-write" => {
                let Config { dir, config } = parse(data)?;
                let project = self.active(&dir)?;
                if !config.is_object() && !config.is_null() || config.to_string().len() > 256 * 1024
                {
                    return Err("Invalid project configuration.".into());
                }
                let mut record = project.approved.record()?;
                record
                    .as_object_mut()
                    .ok_or("Invalid project package.")?
                    .insert("diffusion".into(), config);
                confirm_write(window, project, "Update the project configuration?")?;
                let bytes = serde_json::to_vec_pretty(&record)?;
                write_document(window, project, "package.json", bytes)?;
                Ok(Value::Null)
            }
            "projects:rename" => {
                let Rename { dir, display_name } = parse(data)?;
                let display_name = display_name.trim();
                if display_name.is_empty()
                    || display_name.len() > 240
                    || display_name.chars().any(char::is_control)
                {
                    return Err("Invalid project display name.".into());
                }
                let project = self.active(&dir)?;
                let mut record = project.approved.record()?;
                record
                    .as_object_mut()
                    .ok_or("Invalid project package.")?
                    .insert("displayName".into(), json!(display_name));
                confirm_write(window, project, "Rename the project?")?;
                let bytes = serde_json::to_vec_pretty(&record)?;
                write_document(window, project, "package.json", bytes)?;
                project.info()
            }
            _ => Err(FALLBACK.into()),
        }
    }

    fn media(&mut self, channel: &str, Media { dir, source }: Media) -> Result<Value> {
        let project = self.active(&dir)?;
        let path = project.media_path(&source)?;
        let stat = match project.root.metadata(path) {
            Ok(stat) => stat,
            Err(error)
                if error.downcast_ref::<rustix::io::Errno>() == Some(&rustix::io::Errno::NOENT) =>
            {
                None
            }
            Err(error) => return Err(error),
        };
        let Some(stat) = stat else {
            return Ok(if channel == "projects:fs-list" {
                json!([])
            } else {
                Value::Null
            });
        };
        let directory = FileType::from_raw_mode(stat.st_mode) == FileType::Directory;
        if !directory
            && (FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
                || stat.st_nlink != 1)
        {
            return Err(
                "Media must be a regular file or directory inside the active project.".into(),
            );
        }
        if channel == "projects:fs-list" {
            if !directory {
                return Ok(json!([]));
            }
            let folder = project.root.child(path)?;
            let mut entries = Vec::new();
            for name in folder.names()? {
                if name.starts_with('.') || project.media_path(&path.join(&name)).is_err() {
                    continue;
                }
                let Some(stat) = folder.metadata(Path::new(&name))? else {
                    continue;
                };
                let kind = match FileType::from_raw_mode(stat.st_mode) {
                    FileType::Directory => "directory",
                    FileType::RegularFile if stat.st_nlink == 1 => "file",
                    _ => continue,
                };
                entries.push(json!({ "name": name, "kind": kind, "size": stat.st_size, "mtime": millis(&stat) }));
            }
            return Ok(json!(entries));
        }
        if channel == "projects:fs-real-path" {
            return Ok(json!(dir.join(path)));
        }
        Ok(json!({ "size": stat.st_size, "mtime": millis(&stat) }))
    }

    fn remove_media(
        &mut self,
        MediaRemove { dir, path }: MediaRemove,
        approve: impl FnOnce(&Path) -> bool,
    ) -> Result<Value> {
        let project = self.active(&dir)?;
        let relative = project.media_path(&path)?;
        if relative.parent() != Some(Path::new(MEDIA_FOLDER)) {
            return Err(
                "Only imported files in the active project's assets folder can be moved to trash."
                    .into(),
            );
        }
        let name = Path::new(relative.file_name().unwrap());
        let (id, extension) = name
            .to_str()
            .and_then(|name| name.split_once('.'))
            .ok_or("Only imported media can be moved to trash.")?;
        if !uuid::Uuid::parse_str(id)
            .is_ok_and(|uuid| uuid.get_version_num() == 4 && uuid.to_string() == id)
            || extension == "ts"
            || !supported_media_extension(extension)
        {
            return Err("Only imported media can be moved to trash.".into());
        }
        let assets = project.root.child(Path::new(MEDIA_FOLDER))?;
        let file = assets
            .open_file(name)?
            .ok_or("Imported media no longer exists.")?;
        if !is_import(&file, name)? {
            return Err("Only imported media can be moved to trash.".into());
        }
        let baseline = rustix::fs::fstat(&file)?;
        if !approve(&dir.join(relative)) {
            return Err("Moving media to trash was declined.".into());
        }
        project.authorize(&dir)?;
        if !assets.same_directory(&project.root.child(Path::new(MEDIA_FOLDER))?)? {
            return Err("Project media folder changed during confirmation.".into());
        }
        assets.check_media(name, &baseline)?;
        if !is_import(&file, name)? {
            return Err("Imported media changed during confirmation.".into());
        }
        let trash = project.root.private_child(Path::new(MEDIA_TRASH))?;
        assets
            .move_media(name, &trash, &baseline)
            .map_err(|error| {
                format!(
                    "Could not move media to project trash ({}): {error}",
                    dir.join(MEDIA_TRASH).display()
                )
            })?;
        Ok(Value::Null)
    }

    fn transfer(&mut self, request: TransferRequest) -> Result<Value> {
        if request.selector != "#__electron-file-import-input__"
            || !request.absolute_path.is_absolute()
        {
            return Err("Invalid project file transfer.".into());
        }
        let project = self.project.as_ref().ok_or("Open a project first.")?;
        project.authorize(&project.path)?;
        let path = project.media_path(&request.absolute_path)?;
        let file = project
            .root
            .open_file(path)?
            .ok_or("Project media file is missing.")?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Invalid media file name.")?;
        let id = uuid::Uuid::new_v4();
        let mtime = millis(&rustix::fs::fstat(&file)?);
        self.transfer = Some(Transfer { id, file });
        Ok(json!({ "id": id, "name": name, "mtime": mtime }))
    }

    fn transfer_next(&mut self, request: TransferChunk) -> Result<Value> {
        let Some(transfer) = self
            .transfer
            .as_mut()
            .filter(|transfer| transfer.id == request.id)
        else {
            return Err("Unknown project file transfer.".into());
        };
        let mut bytes = Vec::with_capacity(CHUNK_SIZE);
        let read = (&mut transfer.file)
            .take(CHUNK_SIZE as u64)
            .read_to_end(&mut bytes);
        if read.is_err() || bytes.is_empty() {
            self.transfer = None;
        }
        read?;
        Ok(json!({ "base64": STANDARD.encode(&bytes), "done": bytes.is_empty() }))
    }

    fn import_open(
        &mut self,
        request: ImportOpen,
        transfer: Option<&PaidTransfer>,
        approve: impl FnOnce(&Project) -> bool,
    ) -> Result<Value> {
        let ImportOpen { name, size, paid } = request;
        if size == 0 || size > MAX_IMPORT_SIZE || self.imports.len() >= MAX_IMPORTS {
            return Err("Media import exceeds the file size or open import limit.".into());
        }
        if name.len() > 255
            || name.starts_with('.')
            || name.contains(['/', '\\', ':'])
            || name.chars().any(char::is_control)
        {
            return Err("Invalid media filename.".into());
        }
        let extension = Path::new(&name)
            .extension()
            .and_then(|ext| ext.to_str())
            .ok_or("Media filenames must have a supported extension.")?
            .to_ascii_lowercase();
        if !supported_media_extension(&extension) {
            return Err("Media filename has an unsupported extension.".into());
        }
        // .ts is executable project source in this host.
        let extension = if extension == "ts" {
            "m2ts"
        } else {
            &extension
        };
        let project = self.project.as_ref().ok_or("Open a project first.")?;
        project.authorize(&project.path)?;
        let digest = if let Some(paid) = &paid {
            paid.check(&name, extension, size, project)?;
            let transfer = transfer.ok_or("The paid media delivery is no longer active.")?;
            Some(transfer.authorize(paid, &name, size)?)
        } else {
            None
        };
        if !approve(project) {
            return Err("Media import was declined.".into());
        }
        project.authorize(&project.path)?;
        let media = Path::new(MEDIA_FOLDER);
        let folder = if project.root.metadata(media)?.is_some() {
            project.root.child(media)?
        } else {
            project.root.make_child(media)?
        };
        let id = uuid::Uuid::new_v4();
        let staged = PathBuf::from(format!(".orbital-import-{id}"));
        let name = if paid.is_some() {
            PathBuf::from(name)
        } else {
            PathBuf::from(format!("{id}.{extension}"))
        };
        let file = folder.create_file(&staged)?;
        self.imports.insert(
            id,
            MediaImport {
                folder,
                staged: Some(staged),
                name,
                file,
                size,
                received: 0,
                digest,
            },
        );
        Ok(json!({ "id": id }))
    }

    fn import_chunk(&mut self, request: ImportChunk) -> Result<Value> {
        let ImportChunk { id, base64 } = request;
        let mut import = self.imports.remove(&id).ok_or("Unknown media import.")?;
        if base64.is_empty() || base64.len() > MAX_CHUNK_BASE64 {
            return Err("Invalid media import chunk size.".into());
        }
        let bytes = STANDARD.decode(base64)?;
        let next = import.received + bytes.len() as u64;
        if bytes.len() > CHUNK_SIZE || next > import.size {
            return Err("Media import chunk exceeds the remaining size or 1 MiB.".into());
        }
        self.check_import(&import)?;
        import.file.write_all(&bytes)?;
        import.received = next;
        self.imports.insert(id, import);
        Ok(Value::Null)
    }

    fn import_close(&mut self, id: uuid::Uuid) -> Result<Value> {
        let mut import = self.imports.remove(&id).ok_or("Unknown media import.")?;
        if import.received != import.size {
            return Err("Media import did not reach its declared size.".into());
        }
        let project = self.check_import(&import)?;
        let path = project.path.join(MEDIA_FOLDER).join(&import.name);
        let staged = import.staged.as_deref().unwrap();
        if let Some(digest) = import.digest {
            let proposed = import.folder.open_file(staged)?.ok_or("Missing staged paid output.")?;
            import.folder.check_file(staged, &proposed, import.size)?;
            if !digest_matches(&proposed, import.size, digest)? {
                return Err("The media bytes do not match the authorized paid output.".into());
            }
            if import.folder.metadata(&import.name)?.is_some() {
                let existing = import.folder.open_file(&import.name)
                    .map_err(|_| PAID_IMPORT_CONFLICT)?.ok_or(PAID_IMPORT_CONFLICT)?;
                if !is_import(&existing, &import.name)? || !digest_matches(&existing, import.size, digest)? {
                    return Err(PAID_IMPORT_CONFLICT.into());
                }
                import.folder.check_file(&import.name, &existing, import.size)?;
                import.folder.sync()?;
                return Ok(json!({ "path": path }));
            }
        }
        mark_import(&import.file, &import.name)?;
        import.file.sync_all()?;
        if let Err(error) = import.folder.rename(staged, &import.name, false) {
            if import.digest.is_some() && import.folder.metadata(&import.name)?.is_some() {
                return Err(PAID_IMPORT_CONFLICT.into());
            }
            return Err(error);
        }
        import.staged = None;
        import
            .folder
            .check_file(&import.name, &import.file, import.size)?;
        if import.digest.is_some() {
            import.folder.sync()?;
        }
        Ok(json!({ "path": path }))
    }

    fn check_import(&self, import: &MediaImport) -> Result<&Project> {
        let project = self.project.as_ref().ok_or("Open a project first.")?;
        project.authorize(&project.path)?;
        if !import
            .folder
            .same_directory(&project.root.child(Path::new(MEDIA_FOLDER))?)?
        {
            return Err("Project media folder changed during import.".into());
        }
        import.folder.check_file(
            import.staged.as_deref().unwrap(),
            &import.file,
            import.received,
        )?;
        Ok(project)
    }

    fn import_abort(&mut self, id: uuid::Uuid) -> Result<Value> {
        if let Some(mut import) = self.imports.remove(&id) {
            import
                .folder
                .unlink_file(import.staged.as_deref().unwrap(), &import.file)?;
            import.staged = None;
        }
        Ok(Value::Null)
    }

    fn cancel_transfer(&mut self, id: uuid::Uuid) {
        if self
            .transfer
            .as_ref()
            .is_some_and(|transfer| transfer.id == id)
        {
            self.transfer = None;
        }
    }

    fn changed(&self, app: &AppHandle, watch: uuid::Uuid, dir: &Path, paths: Vec<PathBuf>) {
        if !self.watch.as_ref().is_some_and(|(id, _)| *id == watch) {
            return;
        }
        let Some(project) = self.project.as_ref().filter(|project| project.path == dir) else {
            return;
        };
        if self.watch.is_none() {
            return;
        }
        for path in paths {
            let Some(relative) = path.strip_prefix(dir).ok().and_then(Path::to_str) else {
                continue;
            };
            if relative.split('/').any(|part| {
                part.starts_with(".orbital-") || part == "node_modules" || part == "cache"
            }) {
                continue;
            }
            if let Some(baseline) = project.approved.bytes(relative)
                && matches!(project.root.read(Path::new(relative), baseline.len()), Ok(Some(bytes)) if bytes == baseline)
            {
                continue;
            }
            let _ = app.emit_to(
                "main",
                "main:event",
                json!({
                    "channel": "projects:changed", "data": { "dir": dir, "path": relative }
                }),
            );
        }
    }
}

fn write_document(
    window: &Window,
    project: &mut Project,
    path: &str,
    bytes: Vec<u8>,
) -> Result<()> {
    project.write_document(path, &bytes).map_err(|error| {
        recover_exchange(window, project, error, || {
            BTreeMap::from([(path.to_owned(), bytes)])
        })
    })
}

fn recover_exchange(
    window: &Window,
    project: &Project,
    error: Box<dyn std::error::Error + Send + Sync>,
    proposed: impl FnOnce() -> BTreeMap<String, Vec<u8>>,
) -> Box<dyn std::error::Error + Send + Sync> {
    let Some(unsupported) = error.downcast_ref::<UnsupportedExchange>() else {
        return error;
    };
    let changes = proposed();
    let mut preserved = project.path.join(&unsupported.0);
    if changes.len() > 1 {
        let name = format!(".orbital-recovery-{}.json", uuid::Uuid::new_v4());
        let sources: BTreeMap<_, _> = changes
            .iter()
            .map(|(name, content)| (name, String::from_utf8_lossy(content)))
            .collect();
        if let Ok(bytes) = serde_json::to_vec_pretty(&sources)
            && project.root.create(Path::new(&name), &bytes).is_ok()
        {
            preserved = project.path.join(name);
        }
    }
    let saved = (|| -> Result<Option<PathBuf>> {
        if !confirm(
            window,
            "Save a recovery copy?",
            format!(
                "This filesystem cannot update the existing project atomically. The proposed changes are preserved in {}. Save a new project folder with these changes?",
                preserved.display()
            ),
            "Save As",
        ) {
            return Ok(None);
        }
        let Some(destination) = window
            .dialog()
            .file()
            .set_parent(window)
            .set_title("Save a new Orbital recovery project")
            .set_file_name("Orbital Recovery")
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let target = destination.into_path()?;
        let parent = Folder::open(
            target
                .parent()
                .ok_or("Choose a parent folder for the new project.")?,
        )?;
        project.recover_copy(&target, &parent, changes)?;
        Ok(Some(target))
    })();
    match saved {
        Ok(Some(target)) => format!("The proposed changes were saved to {}. Restart Orbital and open that copy to continue.", target.display()).into(),
        Ok(None) => format!("The original file could not be changed atomically. Proposed edits are preserved in {}.", preserved.display()).into(),
        Err(error) => format!("Could not save the recovery project. Proposed edits are preserved in {}: {error}", preserved.display()).into(),
    }
}

fn checked_info(project: &Project) -> Result<Value> {
    project.authorize(&project.path)?;
    project.check_clean()?;
    project.info()
}

fn approve_project(project: Project, approve: impl FnOnce(&Path) -> bool) -> Result<Project> {
    if !approve(&project.path) {
        return Err("Project access was declined.".into());
    }
    checked_info(&project)?;
    Ok(project)
}

fn compile(project: &mut Project, approve: impl FnOnce(&Path) -> bool) -> Result<Value> {
    let snapshot = Snapshot::read(&project.root)?;
    if project.approved != snapshot {
        if project.draft {
            return Err("Draft source changed outside the editor. Restart and open it through the native picker to review it.".into());
        }
        if project.denied.as_ref() == Some(&snapshot) || !approve(&project.path) {
            project.denied = Some(snapshot);
            return Err("Running the changed project source was declined.".into());
        }
    }
    let code = compiler::run(&snapshot, None)?
        .code
        .ok_or("Compiler returned no code.")?;
    project.approved = snapshot;
    project.denied = None;
    project.write_failed = false;
    Ok(json!({ "ok": true, "code": code }))
}

pub(crate) fn confirm(window: &Window, title: &str, text: String, proceed: &str) -> bool {
    window
        .dialog()
        .message(text)
        .title(title)
        .parent(window)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            proceed.into(),
            "Cancel".into(),
        ))
        .blocking_show()
}

fn trust(window: &Window, path: &Path, changed: bool) -> bool {
    let title = if changed {
        "Run changed project code?"
    } else {
        "Trust this project?"
    };
    confirm(
        window,
        title,
        format!(
            "{}\n\nOnly continue if you trust this project and its source files. Its JavaScript will run inside the editor with this project's access for this session.",
            path.display()
        ),
        "Trust and Run",
    )
}

fn confirm_write(window: &Window, project: &Project, action: &str) -> Result<()> {
    if !project.draft
        && !confirm(
            window,
            "Write project files?",
            format!("{action}\n\n{}", project.path.display()),
            "Write Changes",
        )
    {
        return Err("Writing the project was declined.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passive_lookup_and_rejected_candidate_leave_the_active_project_usable() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let dir = state.project.as_ref().unwrap().path.clone();
        let candidate = Project::create(&root)?;
        let target = candidate.path.clone();
        assert_eq!(state.get_project(&target)?, Value::Null);
        assert!(approve_project(candidate, |_| false).is_err());

        let candidate = Project::open_draft(&root, &target)?.unwrap();
        let source = target.join("index.tsx");
        let changed =
            candidate.approved.sources["index.tsx"].replace("duration={5}", "duration={8}");
        assert!(
            approve_project(candidate, |_| {
                std::fs::write(&source, &changed).unwrap();
                true
            })
            .is_err()
        );
        assert_eq!(state.active(&dir)?.path, dir);
        assert_eq!(state.get_project(&target)?, Value::Null);

        let candidate = Project::open_draft(&root, &target)?.unwrap();
        assert!(approve_project(candidate, |_| true)?.draft);
        Ok(())
    }

    #[test]
    fn create_compile_edit_save_and_reopen_twice() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?;
        let mut draft = Project::create(&path)?;
        let starter = compile(&mut draft, |_| panic!("a trusted draft prompted"))?;
        assert!(
            starter["code"]
                .as_str()
                .unwrap()
                .contains("index.tsx:stage")
        );
        let edits =
            json!([{"kind":"set","source":"index.tsx:stage","props":{"background":"#fa8033"}}]);
        let output = compiler::run(&draft.approved, Some(edits))?;
        assert!(output.skipped.is_empty());
        draft.write_sources(&output.files)?;

        let target = path.join("saved");
        let parent = Folder::open(&path)?;
        draft.write_failed = true;
        assert!(draft.save_as(&target, &parent).is_err());
        assert!(!target.exists());
        draft.write_failed = false;
        let saved = draft.save_as(&target, &parent)?;
        assert!(saved.authorize(&draft.path).is_err());
        assert!(draft.save_as(&target, &parent).is_err());
        assert_eq!(saved.info()?["id"], draft.info()?["id"]);

        for color in ["#fa8033", "#446699"] {
            let mut reopened = Project::open(target.clone())?;
            let result = compile(&mut reopened, |_| {
                panic!("fresh approved snapshot prompted twice")
            })?;
            assert!(result["code"].as_str().unwrap().contains(color));
            let edits =
                json!([{"kind":"set","source":"index.tsx:stage","props":{"background":"#446699"}}]);
            let output = compiler::run(&reopened.approved, Some(edits))?;
            reopened.write_sources(&output.files)?;
        }
        Ok(())
    }

    #[test]
    fn draft_can_insert_an_allowlisted_scene_and_reopen_the_updated_source() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let mut draft = Project::create(&scratch.path().canonicalize()?)?;
        let original = compile(&mut draft, |_| panic!("draft prompted"))?;
        assert!(
            original["code"]
                .as_str()
                .unwrap()
                .contains("index.tsx:scene")
        );

        let edit = json!([{
            "kind": "insert", "source": "pending:test", "parent": "index.tsx:stage",
            "tag": "scene", "props": { "duration": 9 }
        }]);
        let output = compiler::run(&draft.approved, Some(edit))?;
        assert!(output.skipped.is_empty());
        assert!(output.ids.unwrap()["pending:test"].is_string());
        draft.write_sources(&output.files)?;
        assert!(draft.approved.sources["index.tsx"].contains("duration={9}"));

        let invalid = json!([{
            "kind": "insert", "source": "pending:unsafe", "parent": "index.tsx:scene",
            "tag": "html", "props": {}
        }]);
        assert!(compiler::run(&draft.approved, Some(invalid)).is_err());
        Ok(())
    }

    #[test]
    fn recovery_copy_includes_proposed_bytes_and_preserves_original() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let project_path = root.join("external");
        std::fs::create_dir(&project_path)?;
        let entry = project_path.join("index.tsx");
        let original = b"export default () => <stage background=\"#000000\" />;";
        let proposed = b"export default () => <stage background=\"#888888\" />;";
        std::fs::write(&entry, original)?;
        let mut project = Project::open(project_path.clone())?;
        project.write_failed = true;
        let recovery_name = ".orbital-recovery-test";
        project.root.create(Path::new(recovery_name), proposed)?;
        let parent = Folder::open(&root)?;
        let changed = BTreeMap::from([("index.tsx".to_owned(), proposed.to_vec())]);
        assert!(project.save_as(&root.join("plain"), &parent).is_err());
        assert!(
            project
                .recover_copy(&project_path, &parent, changed.clone())
                .is_err()
        );
        assert_eq!(std::fs::read(&entry)?, original);
        assert_eq!(std::fs::read(project_path.join(recovery_name))?, proposed);

        let destination = root.join("recovery-copy");
        let copy = project.recover_copy(&destination, &parent, changed)?;
        assert_eq!(copy.approved.sources["index.tsx"].as_bytes(), proposed);
        assert_eq!(std::fs::read(destination.join("index.tsx"))?, proposed);
        assert_eq!(std::fs::read(&entry)?, original);
        Ok(())
    }

    #[test]
    fn reload_checks_import_bytes_and_compiles_the_bytes_the_prompt_approved() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        let import = dir.join("color.ts");
        std::fs::write(
            dir.join("index.tsx"),
            "import background from './color'; export default () => <stage background={background} />;",
        )?;
        std::fs::write(&import, "export default 'original';")?;
        let mut project = Project::open(dir)?;
        std::fs::write(&import, "export default 'denied';")?;
        assert!(compile(&mut project, |_| false).is_err());
        assert!(compile(&mut project, |_| panic!("already denied")).is_err());
        assert!(project.approved.sources["color.ts"].contains("original"));
        std::fs::write(&import, "export default 'approved';")?;
        let result = compile(&mut project, |_| {
            std::fs::write(&import, "export default 'racing';").unwrap();
            true
        })?;
        let code = result["code"].as_str().unwrap();
        assert!(code.contains("approved") && !code.contains("racing"));
        assert!(project.check_clean().is_err());
        Ok(())
    }

    #[test]
    fn compiler_rejects_outside_imports_and_draft_code_edits() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?;
        let mut draft = Project::create(&path)?;
        let edits = json!([{"kind":"set","source":"index.tsx:stage","props":{"background} onload":{"call":"arbitrary"}}}]);
        assert!(compiler::run(&draft.approved, Some(edits)).is_err());
        draft.approved.sources.insert(
            "index.tsx".into(),
            "import '../outside'; export default () => null;".into(),
        );
        assert!(compiler::run(&draft.approved, None).is_err());
        draft.approved.sources.insert(
            "index.tsx".into(),
            "const name = '../outside'; export default () => import(name);".into(),
        );
        assert!(compiler::run(&draft.approved, None).is_err());
        Ok(())
    }

    #[test]
    fn timeline_batch_moves_and_removes_positional_children_then_reopens() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let project_path = root.join("original");
        std::fs::create_dir(&project_path)?;
        std::fs::write(
            project_path.join("index.tsx"),
            r#"export default () => <stage id="stage">
                <scene id="a"><text>Drop</text><text>Move</text><text>Keep</text><text>Drop too</text></scene>
                <scene id="b"><text>Anchor</text></scene>
            </stage>;"#,
        )?;
        std::fs::write(
            project_path.join("other.tsx"),
            r#"export default () => <scene id="a" />;"#,
        )?;
        let mut project = Project::open(project_path)?;
        for invalid in [
            json!([{"kind":"remove","source":"index.tsx:stage"}]),
            json!([{"kind":"move","source":"index.tsx:3","parent":"other.tsx:a"}]),
        ] {
            assert!(compiler::run(&project.approved, Some(invalid)).is_err());
        }
        let edit: Edit = parse(json!({"dir": project.path, "edits": [
            {"kind":"remove","source":"index.tsx:2"},
            {"kind":"move","source":"index.tsx:3","parent":"index.tsx:b","before":"index.tsx:7"},
            {"kind":"set","source":"index.tsx:4","props":{"fill":"red"}},
            {"kind":"remove","source":"index.tsx:5"},
        ]}))?;
        let output = compiler::run(&project.approved, Some(serde_json::to_value(edit.edits)?))?;
        assert!(output.skipped.is_empty(), "{:?}", output.skipped);
        let ids = output.ids.unwrap();
        assert!(
            ids["index.tsx:7"].is_string(),
            "untouched Anchor must keep a stable address"
        );
        project.write_sources(&output.files)?;
        let target = root.join("copy");
        project.save_as(&target, &Folder::open(&root)?)?;
        let mut reopened = Project::open(target)?;
        let source = &reopened.approved.sources["index.tsx"];
        assert!(!source.contains("Drop"));
        assert!(source.contains(r#"fill="red">Keep"#));
        assert!(source.find(r#"<scene id="b">"#) < source.find(">Move</text>"));
        assert!(source.find(">Move</text>") < source.find(">Anchor</text>"));
        let result = compile(&mut reopened, |_| panic!("saved sources changed"))?;
        assert!(
            result["code"]
                .as_str()
                .unwrap()
                .contains(ids["index.tsx:7"].as_str().unwrap())
        );
        Ok(())
    }

    #[test]
    fn loop_remove_keeps_other_iterations_addressable_across_writes() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        let entry = dir.join("index.tsx");
        let original = r#"import { For } from "solid-js";
export default () => <stage id="stage"><scene id="scene">
    <For each={["One", "Two", "Three"]}>{(label) => <text fill={label}>{label}</text>}</For>
    <text>Unaffected</text>
</scene></stage>;"#;
        std::fs::write(&entry, original)?;
        let mut project = Project::open(dir.clone())?;
        let unroll = json!({
            "kind":"unroll", "source":"index.tsx:3", "iterations":[
                {"index.tsx:3":{"props":{"fill":"red"},"text":"One"}},
                {"index.tsx:3":{"props":{"fill":"blue"},"text":"Two","pending":"pending#2"}},
                {"index.tsx:3":{"props":{"fill":"green"},"text":"Three","pending":"pending#3"}}
            ]
        });
        let mut duplicate = unroll.clone();
        duplicate["iterations"][2]["index.tsx:3"]["pending"] = json!("pending#2");
        let mut wrong_body = unroll.clone();
        wrong_body["iterations"][0] = json!({"index.tsx:4":{"props":{}}});
        let mut unsafe_props = unroll.clone();
        unsafe_props["iterations"][1]["index.tsx:3"]["props"] =
            json!({"fill":{"__proto__":{"malicious":true}}});
        let mut unbounded = unroll.clone();
        unbounded["iterations"] = json!(vec![unroll["iterations"][0].clone(); 65]);
        let mut missing_prop = unroll.clone();
        missing_prop["iterations"][0]["index.tsx:3"]["props"] = json!({});
        for invalid in [duplicate, wrong_body, unsafe_props, unbounded, missing_prop] {
            assert!(compiler::run(&project.approved, Some(json!([invalid]))).is_err());
            assert_eq!(std::fs::read_to_string(&entry)?, original);
        }
        assert!(
            parse::<Edit>(json!({"dir": dir, "edits": [{
                "kind":"unroll", "source":"index.tsx:3",
                "iterations":[{"index.tsx:3":{"props":[],"pending": 1}}]
            }]}))
            .is_err()
        );

        let first = compiler::run(
            &project.approved,
            Some(json!([
                unroll, {"kind":"remove","source":"index.tsx:3"}
            ])),
        )?;
        assert!(first.skipped.is_empty(), "{:?}", first.skipped);
        assert!(!first.files["index.tsx"].contains("One"));
        assert!(first.files["index.tsx"].contains(">Two<"));

        let edit: Edit = parse(json!({"dir": dir, "edits": [
            unroll,
            {"kind":"remove","source":"pending#2"},
            {"kind":"set","source":"pending#3","props":{"fill":"purple"}}
        ]}))?;
        let output = compiler::run(&project.approved, Some(serde_json::to_value(edit.edits)?))?;
        assert!(output.skipped.is_empty(), "{:?}", output.skipped);
        assert_eq!(output.unrolled.unwrap(), ["index.tsx:3"]);
        let ids = output.ids.unwrap();
        assert!(ids["index.tsx:4"].is_string());
        project.write_sources(&output.files)?;

        let output = compiler::run(
            &project.approved,
            Some(json!([
                {"kind":"set","source":ids["pending#3"],"props":{"fill":"orange"}}
            ])),
        )?;
        assert!(output.skipped.is_empty());
        assert!(project.approved.sources["index.tsx"].contains(r#"fill="purple">Three"#));
        project.write_sources(&output.files)?;
        let mut reopened = Project::open(dir)?;
        let source = &reopened.approved.sources["index.tsx"];
        assert!(!source.contains("<For"));
        assert!(!source.contains("Two"));
        assert!(source.contains(r#"fill="red">One"#));
        assert!(source.contains(r#"fill="orange">Three"#));
        assert!(source.contains("Unaffected"));
        assert_eq!(
            compile(&mut reopened, |_| panic!("snapshot changed"))?["ok"],
            true
        );
        Ok(())
    }

    #[test]
    fn media_removal_checks_provenance_and_moves_to_private_trash_without_clobbering() -> Result<()>
    {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let id = open_import(&mut state, "clip.mp4", 4)?;
        state.import_chunk(ImportChunk {
            id,
            base64: STANDARD.encode(b"clip"),
        })?;
        let original = PathBuf::from(state.import_close(id)?["path"].as_str().unwrap());
        let dir = root.join("copy");
        state
            .project
            .as_ref()
            .unwrap()
            .save_as(&dir, &Folder::open(&root)?)?;
        state.project = Some(Project::open(dir.clone())?);
        let name = original.file_name().unwrap();
        let relative = Path::new(MEDIA_FOLDER).join(name);
        let media = dir.join(&relative);
        let trash = dir.join(MEDIA_TRASH);
        let request = || MediaRemove {
            dir: dir.clone(),
            path: relative.clone(),
        };
        assert!(state.remove_media(request(), |_| false).is_err());
        assert!(!trash.exists());
        assert_eq!(std::fs::read(&media)?, b"clip");

        let fake = Path::new(MEDIA_FOLDER).join(format!("{}.mp4", uuid::Uuid::new_v4()));
        std::fs::write(dir.join(&fake), b"user file")?;
        let link = Path::new(MEDIA_FOLDER).join(format!("{}.mp4", uuid::Uuid::new_v4()));
        std::os::unix::fs::symlink(&original, dir.join(&link))?;
        for path in [
            original.clone(),
            fake.clone(),
            link,
            "assets/../index.tsx".into(),
            "assets".into(),
        ] {
            assert!(
                state
                    .remove_media(
                        MediaRemove {
                            dir: dir.clone(),
                            path
                        },
                        |_| panic!("unauthorized prompt")
                    )
                    .is_err()
            );
        }
        assert!(
            state
                .remove_media(
                    MediaRemove {
                        dir: root.clone(),
                        path: relative.clone()
                    },
                    |_| panic!("wrong project prompt")
                )
                .is_err()
        );
        let held = media.with_extension("hold");
        assert!(
            state
                .remove_media(request(), |_| {
                    std::fs::rename(&media, &held).unwrap();
                    std::fs::write(&media, b"replacement").unwrap();
                    true
                })
                .is_err()
        );
        assert_eq!(std::fs::read(&media)?, b"replacement");
        assert_eq!(std::fs::read(&held)?, b"clip");
        assert!(!trash.exists());
        std::fs::rename(&held, &media)?;

        std::os::unix::fs::symlink(&root, &trash)?;
        assert!(state.remove_media(request(), |_| true).is_err());
        assert!(!root.join(name).exists());
        std::fs::remove_file(&trash)?;
        let project = state.project.as_ref().unwrap();
        let folder = project.root.make_child(Path::new(MEDIA_TRASH))?;
        folder.create(Path::new(name), b"existing trash")?;
        assert!(state.remove_media(request(), |_| true).is_err());
        assert_eq!(std::fs::read(&media)?, b"clip");
        assert_eq!(std::fs::read(trash.join(name))?, b"existing trash");
        std::fs::rename(trash.join(name), trash.join("existing"))?;

        assert_eq!(
            state.remove_media(parse(json!({"dir":dir,"path":media}))?, |path| path
                == media)?,
            Value::Null
        );
        assert_eq!(std::fs::read(trash.join(name))?, b"clip");
        assert_eq!(std::fs::read(&original)?, b"clip");
        state.project = Some(Project::open(dir.clone())?);
        let remaining = state.media(
            "projects:fs-list",
            Media {
                dir,
                source: MEDIA_FOLDER.into(),
            },
        )?;
        assert!(
            !remaining
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["name"] == name.to_str().unwrap())
        );
        assert!(!media.exists());
        Ok(())
    }

    #[test]
    fn media_import_commits_large_files_and_save_as_reopens_relative_media() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let dir = state.project.as_ref().unwrap().path.clone();
        let size = (16 * CHUNK_SIZE + 17) as u64;
        let id = open_import(&mut state, "camera.MP4", size)?;
        assert_eq!(
            state.media(
                "projects:fs-list",
                Media {
                    dir: dir.clone(),
                    source: MEDIA_FOLDER.into()
                }
            )?,
            json!([])
        );
        let full = STANDARD.encode(vec![42; CHUNK_SIZE]);
        for _ in 0..16 {
            state.import_chunk(ImportChunk {
                id,
                base64: full.clone(),
            })?;
        }
        state.import_chunk(ImportChunk {
            id,
            base64: STANDARD.encode([7; 17]),
        })?;
        let reply = state.import_close(id)?;
        let path: PathBuf = serde_json::from_value(reply["path"].clone())?;
        assert_eq!(path.parent().unwrap(), dir.join(MEDIA_FOLDER));
        assert_eq!(path.extension().unwrap(), "mp4");
        assert_ne!(path.file_name().unwrap(), "camera.MP4");
        assert_eq!(
            state.media(
                "projects:fs-list",
                Media {
                    dir: dir.clone(),
                    source: path.clone()
                }
            )?,
            json!([])
        );
        assert!(
            state.media(
                "projects:fs-stat",
                Media {
                    dir: dir.clone(),
                    source: MEDIA_FOLDER.into()
                }
            )?["mtime"]
                .is_number()
        );
        let relative = path.strip_prefix(&dir)?.to_path_buf();
        let manifest = json!({"assets": [{"source": relative}]});
        let project = state.active(&dir)?;
        project.write_document("assets.yml", yaml::to_string(&manifest)?.as_bytes())?;
        let target = root.join("saved");
        project.save_as(&target, &Folder::open(&root)?)?;
        drop(state);
        let mut reopened = Project::open(target.clone())?;
        assert_eq!(reopened.refresh_manifest()?, manifest);
        let copy = target.join(reopened.media_path(&relative)?);
        let mut file = File::open(copy)?;
        use std::io::{Seek, SeekFrom};
        assert_eq!(file.metadata()?.len(), size);
        file.seek(SeekFrom::End(-18))?;
        let mut tail = [0; 18];
        file.read_exact(&mut tail)?;
        assert_eq!(tail[0], 42);
        assert_eq!(tail[1..], [7; 17]);
        Ok(())
    }

    #[test]
    fn media_import_denies_and_cleans_partial_files_without_overwriting() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let dir = state.project.as_ref().unwrap().path.clone();
        let folder = dir.join(MEDIA_FOLDER);
        assert_eq!(
            state.media(
                "projects:fs-list",
                Media {
                    dir: dir.clone(),
                    source: "assets/missing".into()
                }
            )?,
            json!([])
        );
        assert!(
            state
                .import_open(
                    ImportOpen {
                        name: "clip.mov".into(),
                        size: 2,
                        paid: None,
                    },
                    None,
                    |_| false
                )
                .is_err()
        );
        assert!(!folder.exists());
        for (name, size) in [
            ("../escape.mp4", 1),
            ("clip.js", 1),
            ("clip.mp4", 0),
            ("clip.mp4", MAX_IMPORT_SIZE + 1),
        ] {
            assert!(
                state
                    .import_open(
                        ImportOpen {
                            name: name.into(),
                            size,
                            paid: None,
                        },
                        None,
                        |_| panic!("invalid import prompted")
                    )
                    .is_err()
            );
        }
        std::os::unix::fs::symlink(&root, &folder)?;
        assert!(open_import(&mut state, "clip.mp4", 1).is_err());
        std::fs::remove_file(&folder)?;

        let id = open_import(&mut state, "clip.mov", 2)?;
        state.import_chunk(ImportChunk {
            id,
            base64: STANDARD.encode(b"a"),
        })?;
        state.import_abort(id)?;
        assert!(state.import_close(id).is_err());
        let id = open_import(&mut state, "clip.mov", 2)?;
        assert!(state.import_close(id).is_err());
        let id = open_import(&mut state, "clip.mov", 1)?;
        assert!(
            state
                .import_chunk(ImportChunk {
                    id,
                    base64: STANDARD.encode(b"ab")
                })
                .is_err()
        );
        let id = open_import(&mut state, "clip.mov", CHUNK_SIZE as u64 + 1)?;
        assert!(
            state
                .import_chunk(ImportChunk {
                    id,
                    base64: STANDARD.encode(vec![0; CHUNK_SIZE + 1])
                })
                .is_err()
        );
        assert_eq!(std::fs::read_dir(&folder)?.count(), 0);

        let id = open_import(&mut state, "clip.mov", 1)?;
        state.import_chunk(ImportChunk {
            id,
            base64: STANDARD.encode(b"a"),
        })?;
        let collision = folder.join(&state.imports[&id].name);
        std::fs::write(&collision, b"existing")?;
        assert!(state.import_close(id).is_err());
        assert_eq!(std::fs::read(&collision)?, b"existing");
        assert_eq!(std::fs::read_dir(&folder)?.count(), 1);

        let id = open_import(&mut state, "clip.mov", 1)?;
        state.import_chunk(ImportChunk {
            id,
            base64: STANDARD.encode(b"a"),
        })?;
        let previous = dir.join("renamed-assets");
        std::fs::rename(&folder, &previous)?;
        std::os::unix::fs::symlink(&root, &folder)?;
        assert!(state.import_close(id).is_err());
        assert_eq!(std::fs::read_dir(&previous)?.count(), 1);
        Ok(())
    }

    #[test]
    fn paid_import_replays_after_reopen_and_does_not_overwrite_collisions() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let project = state.project.as_ref().unwrap();
        let dir = project.path.clone();
        let pid = project.info()?["id"].as_str().unwrap().to_owned();
        let job = uuid::Uuid::new_v4();
        let name = format!("image-{job}-2.png");
        let request = |name: &str, index| ImportOpen {
            name: name.into(),
            size: 3,
            paid: Some(PaidImport {
                project_dir: dir.clone(),
                project_id: pid.clone(),
                job_id: job,
                index,
                count: 2,
            }),
        };
        for invalid in [request(".preview.png", 1), request(&name, 0), request(&name, 2),
            request(&format!("image-{job}-2.mov"), 1)] {
            assert!(state.import_open(invalid, None, |_| panic!("invalid paid import prompted")).is_err());
        }
        assert!(state.import_open(request(&name, 1), None, |_| panic!("unauthorized paid import prompted")).is_err());
        let upload = |state: &mut Session, bytes: &[u8], expected: &[u8]| -> Result<uuid::Uuid> {
            let transfer = PaidTransfer {
                project_dir: dir.clone(), project_id: pid.clone(), job_id: job,
                files: vec![
                    PaidFile { name: format!("image-{job}-1.png"), size: 3, digest: STANDARD.encode(Sha256::digest(expected)) },
                    PaidFile { name: name.clone(), size: 3, digest: STANDARD.encode(Sha256::digest(expected)) },
                ],
            };
            let opened = state.import_open(request(&name, 1), Some(&transfer), |_| true)?;
            let id = serde_json::from_value(opened["id"].clone())?;
            state.import_chunk(ImportChunk { id, base64: STANDARD.encode(bytes) })?;
            Ok(id)
        };
        let wrong_bytes = upload(&mut state, b"two", b"one")?;
        assert!(state.import_close(wrong_bytes).is_err());
        let first = upload(&mut state, b"one", b"one")?;
        let concurrent = upload(&mut state, b"one", b"one")?;
        let committed = state.import_close(first)?;
        assert_eq!(state.import_close(concurrent)?, committed);
        let path = dir.join(MEDIA_FOLDER).join(&name);
        assert_eq!(committed["path"], json!(path));

        drop(state);
        let mut state = draft_session(&root)?;
        state.project = Project::open_draft(&root, &dir)?;
        let replay = upload(&mut state, b"one", b"one")?;
        assert_eq!(state.import_close(replay)?, committed);
        let different = upload(&mut state, b"two", b"two")?;
        assert_eq!(state.import_close(different).unwrap_err().to_string(), PAID_IMPORT_CONFLICT);
        assert_eq!(std::fs::read(&path)?, b"one");
        assert_eq!(std::fs::read_dir(path.parent().unwrap())?.count(), 1);

        std::fs::remove_file(&path)?;
        std::fs::write(&path, b"one")?; // Matching bytes without the native import marker.
        let unmarked = upload(&mut state, b"one", b"one")?;
        assert_eq!(state.import_close(unmarked).unwrap_err().to_string(), PAID_IMPORT_CONFLICT);
        assert_eq!(std::fs::read(&path)?, b"one");
        assert_eq!(std::fs::read_dir(path.parent().unwrap())?.count(), 1);
        Ok(())
    }

    fn draft_session(root: &Path) -> Result<Session> {
        Ok(Session {
            data: root.to_path_buf(),
            project: Some(Project::create(root)?),
            save: None,
            watch: None,
            transfer: None,
            imports: BTreeMap::new(),
            closing: Closing::default(),
        })
    }

    fn open_import(state: &mut Session, name: &str, size: u64) -> Result<uuid::Uuid> {
        let reply = state.import_open(
            ImportOpen {
                name: name.into(),
                size,
                paid: None,
            },
            None,
            |_| true,
        )?;
        Ok(serde_json::from_value(reply["id"].clone())?)
    }

    #[test]
    fn switch_rejects_failed_writes_and_imports_and_clears_old_handles() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let a = state.project.as_ref().unwrap().path.clone();
        let b = Project::create(&root)?;
        let target = b.path.clone();
        state.active(&a)?.write_failed = true;
        assert!(state.switch_ready().is_err());
        state.active(&a)?.write_failed = false;
        let import = open_import(&mut state, "clip.mov", 1)?;
        assert!(state.switch_ready().is_err());
        state.import_abort(import)?;
        state.switch_ready()?;

        let media = a.join("media.bin");
        std::fs::write(&media, b"before switch")?;
        let transfer = state.transfer(TransferRequest {
            selector: "#__electron-file-import-input__".into(),
            absolute_path: media,
        })?;
        let id = serde_json::from_value(transfer["id"].clone())?;
        state.save = Some((root.join("save"), Folder::open(&root)?));
        state.replace_project(b);

        assert!(state.active(&a).is_err());
        assert_eq!(state.active(&target)?.path, target);
        assert!(state.transfer_next(TransferChunk { id }).is_err());
        assert!(state.save.is_none());
        assert_eq!(
            reply_value("request-1".into(), Err(FALLBACK.into())),
            json!({ "id": "request-1", "ok": false, "error": FALLBACK })
        );
        Ok(())
    }
    #[test]
    fn media_transfer_reads_a_large_file_in_scoped_chunks() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?;
        let draft = Project::create(&path)?;
        let media = draft.path.join("media.bin");
        let bytes = vec![0xab; 17 * 1024 * 1024 + 7];
        std::fs::write(&media, &bytes)?;
        let mut state = Session {
            data: path.clone(),
            project: Some(draft),
            save: None,
            watch: None,
            transfer: None,
            imports: BTreeMap::new(),
            closing: Closing::default(),
        };
        let selector = "#__electron-file-import-input__".to_owned();
        assert!(
            state
                .transfer(TransferRequest {
                    selector: selector.clone(),
                    absolute_path: path.join("outside.bin")
                })
                .is_err()
        );
        let reply = state.transfer(TransferRequest {
            selector,
            absolute_path: media,
        })?;
        assert_eq!(reply["name"], "media.bin");
        let id = uuid::Uuid::parse_str(reply["id"].as_str().unwrap())?;
        let mut offset = 0;
        loop {
            let chunk = state.transfer_next(TransferChunk { id })?;
            if chunk["done"] == true {
                break;
            }
            let bytes_read = STANDARD.decode(chunk["base64"].as_str().unwrap())?;
            assert!(bytes_read.len() <= 1024 * 1024);
            assert_eq!(bytes_read, bytes[offset..offset + bytes_read.len()]);
            offset += bytes_read.len();
        }
        assert_eq!(offset, bytes.len());
        assert!(state.transfer_next(TransferChunk { id }).is_err());
        let reply = state.transfer(TransferRequest {
            selector: "#__electron-file-import-input__".into(),
            absolute_path: state.project.as_ref().unwrap().path.join("media.bin"),
        })?;
        let id = uuid::Uuid::parse_str(reply["id"].as_str().unwrap())?;
        state.cancel_transfer(uuid::Uuid::new_v4());
        assert!(state.transfer.is_some());
        state.cancel_transfer(id);
        assert!(state.transfer_next(TransferChunk { id }).is_err());
        Ok(())
    }
}

#[cfg(test)]
mod handoff_tests {
    use super::*;

    #[test]
    fn only_the_pending_document_can_acknowledge_once() {
        let navigation = Navigation::default();
        let previous = Document::default();
        let (next, _) = Document::for_project("next").unwrap();
        let (send, ready) = mpsc::sync_channel(1);
        *navigation.acknowledgement.lock().unwrap() = Some((next.token(), send));

        assert!(!navigation.acknowledge(Some(previous.token())));
        assert!(!navigation.acknowledge(None));
        assert_eq!(ready.try_recv(), Err(mpsc::TryRecvError::Empty));
        assert!(navigation.acknowledge(Some(next.token())));
        assert_eq!(ready.try_recv(), Ok(()));
        assert!(!navigation.acknowledge(Some(next.token())));
    }
}

#[cfg(test)]
mod dapi_tests {
    use super::*;

    #[test]
    fn dapi_open_consumes_only_the_pending_target_in_the_active_document() -> Result<()> {
        let a = Document::default().token();
        let b = Document::default().token();
        let id = uuid::Uuid::new_v4();
        let path = PathBuf::from("/project");
        let (sender, _reply) = tokio::sync::oneshot::channel();
        let mut pending = DapiPending::from([(id, (a, sender, Some(path.clone()), None))]);
        assert!(take_dapi_open(&mut pending, Some(b), None, id, &path).is_err());
        assert!(take_dapi_open(&mut pending, Some(a), None, id, Path::new("/different")).is_err());
        take_dapi_open(&mut pending, Some(a), None, id, &path)?;
        assert!(take_dapi_open(&mut pending, Some(a), None, id, &path).is_err());
        Ok(())
    }

    #[test]
    fn late_project_a_reply_cannot_complete_project_b_call() -> Result<()> {
        let a = Document::default().token();
        let b = Document::default().token();
        let id_a = uuid::Uuid::new_v4();
        let id_b = uuid::Uuid::new_v4();
        let (reply_a, mut result_a) = tokio::sync::oneshot::channel();
        let (reply_b, mut result_b) = tokio::sync::oneshot::channel();
        let mut pending = DapiPending::from([(id_a, (a, reply_a, None, None))]);
        pending.clear();
        assert!(matches!(
            result_a.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        ));
        let project_b = PathBuf::from("/project-b");
        pending.insert(id_b, (b, reply_b, None, Some(project_b.clone())));

        assert!(
            complete_dapi(
                &mut pending,
                b,
                Some(&project_b),
                json!({"id": id_a, "ok": true, "data": "A"})
            )
            .is_err()
        );
        assert!(
            complete_dapi(
                &mut pending,
                a,
                Some(&project_b),
                json!({"id": id_b, "ok": true, "data": "A"})
            )
            .is_err()
        );
        assert!(complete_dapi(
            &mut pending, b, Some(Path::new("/project-a")),
            json!({"id": id_b, "ok": true, "data": "A"}),
        ).is_err());
        complete_dapi(
            &mut pending,
            b,
            Some(&project_b),
            json!({"id": id_b, "ok": true, "data": "B"}),
        )?;
        assert_eq!(result_b.try_recv()??, json!({"ok": true, "data": "B"}));
        Ok(())
    }
}
