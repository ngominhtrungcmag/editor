use crate::{
    LocalServices, analytics, auth, compiler,
    projects::{MEDIA_FOLDER, Project, RecentMatch, Snapshot, millis},
    scoped_fs::{Folder, Result, UnsupportedExchange, checked_relative, is_import, mark_import},
    startup::Document,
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
        Arc, Condvar, Mutex,
        mpsc::{self, SyncSender},
    },
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, Manager, Theme, WebviewWindow,
    ipc::{Invoke, InvokeBody, InvokeResolver},
};
use tauri_plugin_dialog::MessageDialogResult;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[cfg(target_os = "macos")]
#[path = "clipboard.rs"]
mod clipboard;
#[cfg(target_os = "macos")]
#[path = "export_save.rs"]
mod export_save;
#[cfg(target_os = "macos")]
#[path = "finder_drop.rs"]
mod finder_drop;

const FALLBACK: &str = "This desktop operation requires npm run dev:desktop:electron.";
const CHUNK_SIZE: usize = 1024 * 1024;
const MAX_CHUNK_BASE64: usize = CHUNK_SIZE.div_ceil(3) * 4;
const MAX_IMPORT_SIZE: u64 = 2 * 1024 * 1024 * 1024;
const MAX_IMPORTS: usize = 4;
const MEDIA_TRASH: &str = ".orbital-trash";
const PAID_IMPORT_CONFLICT: &str = "The paid output destination is occupied by a different file.";
pub(crate) fn dapi_timeout(tool: &str) -> Duration {
    Duration::from_secs(match tool {
        "export" | "transcribe" | "listen" => 180,
        _ => 30,
    })
}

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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectSwitch {
    dir: PathBuf,
    chat_handoff: Option<uuid::Uuid>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RecentProject {
    dir: PathBuf,
    id: String,
    legacy_identity: Option<String>,
}

impl RecentProject {
    fn matches(&self, project: &Project) -> Result<RecentMatch> {
        project.recent_match(&self.dir, &self.id, self.legacy_identity.as_deref())
    }

    fn locate(
        &self,
        project: &mut Project,
        confirm_legacy: impl FnOnce(&Path, &Path) -> bool,
    ) -> Result<bool> {
        match self.matches(project)? {
            RecentMatch::Different => {
                return Err("The selected folder holds a different project.".into());
            }
            RecentMatch::UnverifiableLegacy if !confirm_legacy(&self.dir, &project.path) => {
                return Ok(false);
            }
            _ => {}
        }
        project.recent_from = Some(self.dir.clone());
        Ok(true)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MissingProject {
    dir: PathBuf,
    display_name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PickSave {
    dir: PathBuf,
    name: String,
    #[serde(rename = "startIn")]
    start_in: Option<PathBuf>,
    action: SaveAction,
}

impl PickSave {
    fn starting_directory(&self) -> Option<&Path> {
        self.start_in.as_deref().filter(|path| path.is_absolute())
    }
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

struct Destination {
    dir: PathBuf,
    target: PathBuf,
    parent: Folder,
    action: SaveAction,
    recovery_name: Option<String>,
}

#[cfg(target_os = "macos")]
fn macos_save_picker_path(target: PathBuf) -> Result<PathBuf> {
    use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};

    let Some(suffix) = target.as_os_str().as_bytes().strip_prefix(b"/tmp/") else {
        return Ok(target);
    };
    let suffix = Path::new(std::ffi::OsStr::from_bytes(suffix));
    crate::scoped_fs::checked_relative(suffix)?;
    // AppKit can return the root-owned macOS alias. Leave every other component to Folder::open.
    let alias = std::fs::symlink_metadata("/tmp")?;
    if alias.uid() != 0
        || !alias.is_symlink()
        || std::fs::read_link("/tmp")?.as_os_str().as_bytes() != b"private/tmp"
    {
        return Err("The macOS temporary directory alias is invalid.".into());
    }
    Ok(Path::new("/private/tmp").join(suffix))
}

impl Destination {
    fn open_parent(dir: &Path, target: &Path) -> Result<Folder> {
        let leaf = target
            .file_name()
            .ok_or("Choose a name for the new project.")?;
        let parent = Folder::open(
            target
                .parent()
                .ok_or("Choose a parent folder for the new project.")?,
        )?;
        if target.starts_with(dir) || parent.metadata(Path::new(leaf))?.is_some() {
            return Err("Choose a new folder outside the current project.".into());
        }
        Ok(parent)
    }

    fn take(grant: &mut Option<Self>, request: &Save, moving: bool) -> Result<Self> {
        let destination = grant
            .take()
            .ok_or("Choose the destination with the native save picker first.")?;
        if destination.dir != request.dir
            || destination.target != request.target
            || (destination.action == SaveAction::Move) != moving
        {
            return Err("Project operation does not match the native picker.".into());
        }
        Ok(destination)
    }

    fn move_project(&self, project: &mut Project, paid_work_pending: bool) -> Result<Project> {
        if paid_work_pending {
            return Err(
                "Finish the pending paid jobs and imports before moving this project.".into(),
            );
        }
        let result = project.move_to(&self.target, &self.parent, self.recovery_name.as_deref());
        if result.is_err() && project.check_clean().is_err() {
            project.write_failed = true;
        }
        result
    }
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
    original: rustix::fs::Stat,
    remaining: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportOpen {
    name: String,
    size: u64,
    paid: Option<PaidImport>,
}

type ImportReuse<'a> = dyn FnMut(&Folder, &str) -> Result<Option<PathBuf>> + 'a;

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
        let file = self
            .files
            .get(usize::from(paid.index))
            .filter(|file| file.name == name && file.size == size)
            .ok_or("Invalid paid media output.")?;
        if paid.project_dir != self.project_dir
            || paid.project_id != self.project_id
            || paid.job_id != self.job_id
            || usize::from(paid.count) != self.files.len()
        {
            return Err("The paid media output is outside its authorized destination.".into());
        }
        STANDARD
            .decode(&file.digest)?
            .try_into()
            .map_err(|_| "Invalid paid media digest.".into())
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
            || !matches!(extension, "jpg" | "png" | "webp" | "mp4" | "wav" | "mp3")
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssetWriteOpen {
    dir: PathBuf,
    path: PathBuf,
    size: u64,
}

struct AssetWrite {
    parent: PathBuf,
    baseline: Option<(File, rustix::fs::Stat)>,
    stage: MediaImport,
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

impl MediaImport {
    fn decode_chunk(&self, base64: String) -> Result<Vec<u8>> {
        if base64.is_empty() || base64.len() > MAX_CHUNK_BASE64 {
            return Err("Invalid media import chunk size.".into());
        }
        let bytes = STANDARD.decode(base64)?;
        let next = self.received + bytes.len() as u64;
        if bytes.len() > CHUNK_SIZE || next > self.size {
            return Err("Media import chunk exceeds the remaining size or 1 MiB.".into());
        }
        Ok(bytes)
    }

    fn append_chunk(&mut self, bytes: &[u8]) -> Result<()> {
        self.file.write_all(bytes)?;
        self.received += bytes.len() as u64;
        Ok(())
    }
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

#[cfg(all(test, unix))]
type QueueTest<T> = Box<dyn FnOnce(&T, &mut Option<Project>) + Send>;

struct QueuedRequest {
    window: Window,
    envelope: Envelope,
    clear_generation: Option<u64>,
    reply: InvokeResolver,
}

enum Work {
    Request(Box<QueuedRequest>),
    WakeLoad,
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
    ByokAssets(
        Option<uuid::Uuid>,
        Value,
        tokio::sync::oneshot::Sender<Option<Folder>>,
    ),
    #[cfg(target_os = "macos")]
    ActiveDocument(uuid::Uuid, tokio::sync::oneshot::Sender<bool>),
    DapiCancel(uuid::Uuid),
    DapiInvalidate,
    #[cfg(all(test, target_os = "macos"))]
    FinderQueueTest(QueueTest<finder_drop::Drops>),
    #[cfg(all(test, unix))]
    ChatHistoryQueueTest(QueueTest<Closing>),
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

struct CancelDapi<'a>(&'a WorkQueue, uuid::Uuid);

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

const CLOSE_RESPONSE_TIMEOUT: Duration = Duration::from_secs(20);

enum CloseDeadline {
    Preparing,
    Waiting(Instant),
    Paused,
}

struct CloseAttempt {
    id: uuid::Uuid,
    deadline: CloseDeadline,
    answered: Option<bool>,
}

impl CloseAttempt {
    fn awaiting(&self, id: uuid::Uuid, now: Instant) -> bool {
        self.id == id
            && self.answered.is_none()
            && matches!(self.deadline, CloseDeadline::Waiting(end) if now < end)
    }

    #[cfg(any(target_os = "macos", test))]
    fn progress(&mut self, id: uuid::Uuid, now: Instant) {
        if self.awaiting(id, now) {
            self.deadline = CloseDeadline::Waiting(now + CLOSE_RESPONSE_TIMEOUT);
        }
    }

    fn answer(&mut self, id: uuid::Uuid, ready: bool, now: Instant) -> bool {
        if !self.awaiting(id, now) {
            return false;
        }
        self.answered = Some(ready);
        true
    }

    fn finish(pending: &mut Option<Self>, id: uuid::Uuid) -> Option<Option<bool>> {
        let answer = pending
            .as_ref()
            .filter(|attempt| attempt.id == id)?
            .answered;
        if answer != Some(true) {
            *pending = None;
        }
        Some(answer)
    }
}

#[derive(Default)]
struct CloseState {
    attempt: Option<CloseAttempt>,
    project_write_consent: bool,
    #[cfg(unix)]
    clearing_chat_history: bool,
    #[cfg(unix)]
    stopped: bool,
}

impl CloseState {
    fn arm(&mut self, id: uuid::Uuid, now: Instant) {
        if let Some(attempt) = &mut self.attempt
            && attempt.id == id
            && matches!(attempt.deadline, CloseDeadline::Preparing)
        {
            attempt.deadline = if self.project_write_consent {
                CloseDeadline::Paused
            } else {
                CloseDeadline::Waiting(now + CLOSE_RESPONSE_TIMEOUT)
            };
        }
    }

    fn begin_consent(&mut self, now: Instant) {
        self.project_write_consent = true;
        if let Some(attempt) = &mut self.attempt
            && attempt.awaiting(attempt.id, now)
        {
            attempt.deadline = CloseDeadline::Paused;
        }
    }

    fn end_consent(&mut self, now: Instant) {
        self.project_write_consent = false;
        if let Some(attempt) = &mut self.attempt
            && matches!(attempt.deadline, CloseDeadline::Paused)
        {
            attempt.deadline = CloseDeadline::Waiting(now + CLOSE_RESPONSE_TIMEOUT);
        }
    }
}

#[derive(Default)]
struct CloseControl {
    state: Mutex<CloseState>,
    changed: Condvar,
}

type Closing = Arc<CloseControl>;

// Only the serial project worker opens project write confirmations.
struct ProjectWriteConsent<'a>(&'a CloseControl);

impl<'a> ProjectWriteConsent<'a> {
    fn begin(closing: &'a CloseControl) -> Self {
        closing.state.lock().unwrap().begin_consent(Instant::now());
        Self(closing)
    }
}

impl Drop for ProjectWriteConsent<'_> {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().end_consent(Instant::now());
        self.0.changed.notify_one();
    }
}

#[cfg(unix)]
struct ChatHistoryClear(Closing);

#[cfg(unix)]
impl ChatHistoryClear {
    fn spawn(
        closing: &Closing,
        run: impl FnOnce(&Self) -> Result<Value> + Send + 'static,
    ) -> Result<tauri::async_runtime::JoinHandle<Result<Value>>> {
        let mut state = closing.state.lock().unwrap();
        if state.stopped || state.attempt.is_some() {
            return Err("The desktop is closing.".into());
        }
        if state.clearing_chat_history {
            return Err("A chat history clear is already in progress.".into());
        }
        state.clearing_chat_history = true;
        let clear = Self(closing.clone());
        Ok(tauri::async_runtime::spawn_blocking(move || run(&clear)))
    }

    #[cfg(test)]
    fn check_running(&self) -> Result<()> {
        if self.0.state.lock().unwrap().stopped {
            return Err("The desktop is closing.".into());
        }
        Ok(())
    }
}

#[cfg(unix)]
impl Drop for ChatHistoryClear {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().clearing_chat_history = false;
        self.0.changed.notify_all();
    }
}

#[cfg(target_os = "macos")]
#[derive(Clone, Default)]
struct Activity(Arc<(Mutex<(usize, bool)>, std::sync::Condvar)>);

#[cfg(target_os = "macos")]
impl Activity {
    fn busy(&self) -> bool {
        let (active, _) = &*self.0;
        active.lock().unwrap().0 != 0
    }

    fn reserve(&self, closing: &Closing, exclusive: bool) -> Result<()> {
        let closing = closing.state.lock().unwrap();
        let (active, _) = &*self.0;
        let mut active = active.lock().unwrap();
        if closing.attempt.is_some() || active.1 || (exclusive && active.0 != 0) {
            return Err("Wait for the active desktop work to finish.".into());
        }
        active.0 += 1;
        active.1 = exclusive;
        Ok(())
    }

    fn enter(&self, closing: &Closing, app: &AppHandle, exclusive: bool) -> Result<ActiveWork> {
        self.reserve(closing, exclusive)?;
        crate::window_ui::refresh_busy(app, true);
        Ok(ActiveWork(self.clone(), app.clone()))
    }

    fn release(&self) {
        let (active, changed) = &*self.0;
        let mut active = active.lock().unwrap();
        active.0 -= 1;
        active.1 = false;
        changed.notify_all();
    }

    fn drain(&self) {
        let (active, changed) = &*self.0;
        drop(
            changed
                .wait_while(active.lock().unwrap(), |active| active.0 != 0)
                .unwrap(),
        );
    }
}

#[cfg(target_os = "macos")]
pub(crate) struct ActiveWork(Activity, AppHandle);

#[cfg(target_os = "macos")]
impl Drop for ActiveWork {
    fn drop(&mut self) {
        self.0.release();
        crate::window_ui::refresh_busy(&self.1, false);
    }
}

struct PageLoads<T>(Mutex<Option<T>>);

impl<T> PageLoads<T> {
    fn publish(&self, queue: &WorkQueue, load: T) {
        *self.0.lock().unwrap() = Some(load);
        // A full queue already has work that will wake the receiver.
        let _ = queue.try_send(Work::WakeLoad);
    }

    fn take(&self) -> Option<T> {
        self.0.lock().unwrap().take()
    }
}

pub struct Host {
    #[cfg(target_os = "macos")]
    drops: Arc<finder_drop::Drops>,
    #[cfg(target_os = "macos")]
    exports: export_save::Cleanup,
    queue: WorkQueue,
    closing: Closing,
    #[cfg(target_os = "macos")]
    activity: Activity,
    navigation: Arc<Navigation>,
    page_loads: Arc<PageLoads<(u64, Window, tauri::Url)>>,
    dapi_generation: Arc<Mutex<Option<uuid::Uuid>>>,
}

#[derive(Clone)]
struct WorkQueue {
    sender: SyncSender<Work>,
    #[cfg(target_os = "macos")]
    update: Option<Arc<UpdateWork>>,
}

impl WorkQueue {
    fn bounded(capacity: usize, track_updates: bool) -> (Self, mpsc::Receiver<Work>) {
        let (sender, receiver) = mpsc::sync_channel(capacity);
        #[cfg(not(target_os = "macos"))]
        let _ = track_updates;
        (
            Self {
                sender,
                #[cfg(target_os = "macos")]
                update: track_updates.then(|| Arc::new(UpdateWork::default())),
            },
            receiver,
        )
    }

    fn try_send(&self, job: Work) -> std::result::Result<(), Box<mpsc::TrySendError<Work>>> {
        #[cfg(target_os = "macos")]
        if let Some(update) = &self.update {
            // Admission and install share this lock. Count accepted work until it finishes.
            let mut pending = update.pending.lock().unwrap();
            self.sender.try_send(job)?;
            *pending += 1;
            return Ok(());
        }
        self.sender.try_send(job).map_err(Box::new)
    }
}

#[cfg(target_os = "macos")]
#[derive(Default)]
struct UpdateWork {
    pending: Mutex<usize>,
    writes_pending: std::sync::atomic::AtomicBool,
}

#[cfg(target_os = "macos")]
impl UpdateWork {
    fn try_idle(&self) -> Option<std::sync::MutexGuard<'_, usize>> {
        self.pending
            .try_lock()
            .ok()
            .filter(|pending| **pending == 0)
    }

    fn finished(&self) {
        *self.pending.lock().unwrap() -= 1;
    }
}

#[cfg(target_os = "macos")]
struct UpdateJob<'a> {
    work: &'a UpdateWork,
    app: Option<&'a AppHandle>,
}

#[cfg(target_os = "macos")]
impl Drop for UpdateJob<'_> {
    fn drop(&mut self) {
        self.work.finished();
        if let Some(app) = self.app {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || crate::updater::host::refresh(&handle));
        }
    }
}

#[derive(Default)]
struct Navigation {
    admission: Mutex<DocumentAdmission>,
    load: Mutex<Option<(tauri::Url, SyncSender<u64>)>>,
    acknowledgement: Mutex<Option<(uuid::Uuid, SyncSender<()>)>>,
}

#[derive(Default)]
struct DocumentAdmission {
    generation: u64,
    clear_generation: u64,
    token: Option<uuid::Uuid>,
    stopped: bool,
}

impl DocumentAdmission {
    fn invalidate(&mut self) -> u64 {
        self.generation += 1;
        self.token = None;
        self.generation
    }

    fn cancel_chat_history(&mut self) {
        self.clear_generation += 1;
    }

    fn publish(&mut self, generation: u64, token: uuid::Uuid) {
        if !self.stopped && self.generation == generation {
            self.token = Some(token);
        }
    }

    #[cfg(unix)]
    fn check_chat_history(&self, token: uuid::Uuid, generation: u64) -> Result<()> {
        if self.clear_generation != generation || !self.admits(Some(token)) {
            return Err("The desktop document is no longer active.".into());
        }
        Ok(())
    }

    #[cfg(unix)]
    fn send_chat_history(
        &self,
        token: uuid::Uuid,
        generation: u64,
        send: &mut dyn FnMut() -> std::io::Result<usize>,
    ) -> Option<std::io::Result<usize>> {
        self.check_chat_history(token, generation)
            .is_ok()
            .then(send)
    }

    fn admits(&self, token: Option<uuid::Uuid>) -> bool {
        token.is_some() && self.token == token
    }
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
        Self::start_worker(Some(app), data)
    }

    fn start_worker(app: Option<AppHandle>, data: PathBuf) -> std::io::Result<Self> {
        let analytics = analytics::Consent::start(data.clone());
        let (send, work) = WorkQueue::bounded(32, cfg!(feature = "updater-fixture"));
        let events = send.clone();
        let closing = Closing::default();
        let close_ready = closing.clone();
        #[cfg(target_os = "macos")]
        let activity = Activity::default();
        #[cfg(target_os = "macos")]
        let worker_activity = activity.clone();
        let navigation = Arc::new(Navigation::default());
        let worker_navigation = navigation.clone();
        let page_loads = Arc::new(PageLoads(Mutex::new(None)));
        let worker_loads = page_loads.clone();
        let dapi_generation = Arc::new(Mutex::new(None));
        let worker_generation = dapi_generation.clone();
        #[cfg(target_os = "macos")]
        let drops = Arc::new(finder_drop::Drops::default());
        #[cfg(target_os = "macos")]
        let worker_drops = drops.clone();
        #[cfg(target_os = "macos")]
        let exports = export_save::Exports::default();
        #[cfg(target_os = "macos")]
        let export_cleanup = exports.cleanup();
        #[cfg(target_os = "macos")]
        let worker_update = send.update.clone();
        std::thread::Builder::new()
            .name("orbital-project".into())
            .spawn(move || {
                let mut state = Session {
                    data,
                    analytics,
                    project: None,
                    save: None,
                    watch: None,
                    transfer: None,
                    imports: BTreeMap::new(),
                    asset_writes: BTreeMap::new(),
                    #[cfg(target_os = "macos")]
                    exports,
                    closing: close_ready,
                    #[cfg(target_os = "macos")]
                    activity: worker_activity,
                };
                let mut document = Document::default();
                let mut candidate = None;
                let mut dapi = DapiPending::new();
                let mut paid_transfer: Option<(uuid::Uuid, PaidTransfer)> = None;
                for job in work {
                    #[cfg(target_os = "macos")]
                    let update = worker_update.as_deref().map(|work| UpdateJob { work, app: app.as_ref() });
                    if let Some((generation, window, url)) = worker_loads.take() {
                        *worker_generation.lock().unwrap() = None;
                        dapi.clear();
                        state.asset_writes.clear();
                        #[cfg(target_os = "macos")]
                        state.exports.reset();
                        let previous = document.token();
                        document.refresh(&window, &url);
                        if document.token() != previous {
                            worker_navigation.admission.lock().unwrap().publish(generation, document.token());
                        }
                        #[cfg(target_os = "macos")]
                        worker_drops.set_scope(&document, state.project.as_ref());
                    }
                    match job {
                        Work::Request(job) => {
                            let QueuedRequest {
                                window,
                                envelope: Envelope { document: token, request },
                                clear_generation: _clear_generation,
                                reply,
                            } = *job;
                            let admitted = document.admits(token)
                                && worker_navigation.admission.lock().unwrap().admits(token);
                            #[cfg(target_os = "macos")]
                            if let Some(token) = token.filter(|_| admitted)
                                && crate::apple_ai::is_request(&request.channel)
                            {
                                let work = if request.channel == "apple-ai:run" {
                                    match state.activity.enter(&state.closing, window.app_handle(), false) {
                                        Ok(work) => Some(work),
                                        Err(error) => {
                                            reply.resolve(reply_value(request.id, Err(error)));
                                            continue;
                                        }
                                    }
                                } else { None };
                                let dir = state.data.clone();
                                tauri::async_runtime::spawn(async move {
                                    let _work = work;
                                    let result = crate::apple_ai::request(window, dir, token, request.channel, request.data).await;
                                    reply.resolve(reply_value(request.id, result.map_err(Into::into)));
                                });
                                continue;
                            }
                            #[cfg(target_os = "macos")]
                            if admitted && crate::vault::is_byok_request(&request.channel) {
                                let work = {
                                    match state.activity.enter(&state.closing, window.app_handle(), false) {
                                        Ok(work) => Some(work),
                                        Err(error) => {
                                            reply.resolve(reply_value(request.id, Err(error)));
                                            continue;
                                        }
                                    }
                                };
                                let dir = state.data.clone();
                                let generation = *worker_generation.lock().unwrap();
                                let project = byok_project(state.project.as_ref());
                                tauri::async_runtime::spawn(async move {
                                    let _work = work;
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
                            #[cfg(target_os = "macos")]
                            if admitted && request.channel.starts_with("finder-drop:") {
                                let Request { id, channel, data } = request;
                                let pending = (|| {
                                    let destination = finder_drop::Destination::new(&document, state.project.as_ref(), state.data.clone())?;
                                    let work = state.activity.enter(&state.closing, window.app_handle(), false)?;
                                    let drops = worker_drops.clone();
                                    worker_drops.spawn(move || {
                                        let _work = work;
                                        destination.run(&drops, &window, &channel, data)
                                    })
                                })();
                                match pending {
                                    Ok(pending) => {
                                        tauri::async_runtime::spawn(async move {
                                            let result = pending.await.unwrap_or_else(|_| Err("The Finder drop worker stopped.".into()));
                                            reply.resolve(reply_value(id, result));
                                        });
                                    }
                                    Err(error) => reply.resolve(reply_value(id, Err(error))),
                                }
                                continue;
                            }
                            #[cfg(unix)]
                            if let (Some(token), Some(generation)) = (token.filter(|_| admitted), _clear_generation)
                            {
                                let Request { id, data, .. } = request;
                                let pending = parse(data).and_then(|recent| {
                                    worker_navigation.admission.lock().unwrap().check_chat_history(token, generation)?;
                                    let dir = state.data.clone();
                                    let navigation = worker_navigation.clone();
                                    ChatHistoryClear::spawn(&state.closing, move |_| {
                                        clear_chat_history(&navigation.admission, token, generation, &window, &dir, recent)
                                    })
                                });
                                match pending {
                                    Ok(pending) => {
                                        tauri::async_runtime::spawn(async move {
                                            let result = pending.await.unwrap_or_else(|_| Err("The chat history worker stopped.".into()));
                                            reply.resolve(reply_value(id, result));
                                        });
                                    }
                                    Err(error) => reply.resolve(reply_value(id, Err(error))),
                                }
                                continue;
                            }
                            let response = if !admitted {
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
                                        #[cfg(target_os = "macos")]
                                        worker_drops.cancel();
                                        for (id, _) in std::mem::take(&mut dapi) {
                                            cancel_dapi(&window, id);
                                        }
                                        let dir = project.path.clone();
                                        candidate = Some(project);
                                        if state.request(
                                            RequestContext { window: &window, events: &events, navigation: &worker_navigation }, &mut document,
                                            &mut candidate, "projects:switch", json!({ "dir": dir }), None,
                                        ).is_err() {
                                            *worker_generation.lock().unwrap() = generation;
                                            return Err("Could not switch project documents.");
                                        }
                                        #[cfg(target_os = "macos")]
                                        worker_drops.set_scope(&document, state.project.as_ref());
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
                                    #[cfg(target_os = "macos")]
                                    worker_drops.cancel();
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
                                    RequestContext { window: &window, events: &events, navigation: &worker_navigation },
                                    &mut document,
                                    &mut candidate,
                                    &request.channel,
                                    request.data,
                                    paid,
                                );
                                #[cfg(target_os = "macos")]
                                if switching && response.is_ok() {
                                    worker_drops.set_scope(&document, state.project.as_ref());
                                } else if matches!(request.channel.as_str(), "projects:save" | "projects:move") {
                                    worker_drops.update_project(&document, state.project.as_ref());
                                }
                                if ready == Some(document.token()) && response.is_err() {
                                    *worker_generation.lock().unwrap() = ready;
                                }
                                response
                            };
                            reply.resolve(reply_value(request.id, response));
                        }
                        Work::WakeLoad => {}
                        Work::DapiScope(reply) => {
                            let generation = *worker_generation.lock().unwrap();
                            let _ = reply.send((generation, state.project.as_ref().map(|project| project.path.clone())));
                        }
                        #[cfg(target_os = "macos")]
                        Work::ByokAssets(generation, identity, reply) => {
                            let active = generation.is_some() && *worker_generation.lock().unwrap() == generation;
                            let assets = state.project.as_ref().filter(|project| active && byok_project(Some(project)) == identity)
                                .and_then(|project| project.root.child(Path::new(MEDIA_FOLDER)).ok());
                            let _ = reply.send(assets);
                        }
                        #[cfg(target_os = "macos")]
                        Work::ByokContext(reply) => {
                            let generation = *worker_generation.lock().unwrap();
                            let _ = reply.send((generation, byok_project(state.project.as_ref())));
                        }
                        #[cfg(target_os = "macos")]
                        Work::ActiveDocument(token, reply) => {
                            let _ = reply.send(worker_navigation.admission.lock().unwrap().admits(Some(token)));
                        }
                        Work::DapiCall(id, generation, project, tool, mut args, response) => {
                            if generation != Some(document.token())
                                || *worker_generation.lock().unwrap() != generation
                                || project.as_deref() != state.project.as_ref().map(|p| p.path.as_path())
                                || response.is_closed() {
                                continue;
                            }
                            let Some(window) = app.as_ref().and_then(|app| app.get_webview_window("main")) else {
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
                                && let Some(window) = app.as_ref().and_then(|app| app.get_webview_window("main"))
                            {
                                cancel_dapi(&window, id);
                            }
                        }
                        Work::DapiInvalidate => dapi.clear(),
                        Work::Changed(watch, dir, paths) => {
                            if let Some(app) = &app {
                                state.changed(app, watch, &dir, paths);
                            }
                        }
                        #[cfg(all(test, target_os = "macos"))]
                        Work::FinderQueueTest(run) => run(&worker_drops, &mut state.project),
                        #[cfg(all(test, unix))]
                        Work::ChatHistoryQueueTest(run) => run(&state.closing, &mut state.project),
                        Work::Stop => break,
                    }
                    #[cfg(target_os = "macos")]
                    if let Some(update) = &update {
                        update.work.writes_pending.store(
                            !state.imports.is_empty() || !state.asset_writes.is_empty() || state.project.as_ref().is_some_and(|project| project.write_failed),
                            std::sync::atomic::Ordering::Relaxed,
                        );
                    }
                }
            })?;
        Ok(Self {
            #[cfg(target_os = "macos")]
            drops,
            #[cfg(target_os = "macos")]
            exports: export_cleanup,
            queue: send,
            closing,
            #[cfg(target_os = "macos")]
            activity,
            navigation,
            page_loads,
            dapi_generation,
        })
    }

    pub(crate) fn invalidate_dapi(&self) {
        #[cfg(target_os = "macos")]
        self.drops.invalidate();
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
    pub(crate) async fn byok_assets(
        &self,
        generation: Option<uuid::Uuid>,
        project: Value,
    ) -> Option<Folder> {
        let (reply, result) = tokio::sync::oneshot::channel();
        self.queue
            .try_send(Work::ByokAssets(generation, project, reply))
            .ok()?;
        tokio::time::timeout(Duration::from_secs(3), result)
            .await
            .ok()?
            .ok()?
    }

    #[cfg(target_os = "macos")]
    pub(crate) async fn active_document(&self, token: uuid::Uuid) -> bool {
        let (reply, result) = tokio::sync::oneshot::channel();
        self.queue
            .try_send(Work::ActiveDocument(token, reply))
            .is_ok()
            && matches!(
                tokio::time::timeout(Duration::from_secs(3), result).await,
                Ok(Ok(true))
            )
    }

    pub(crate) async fn dapi_scope(&self) -> Result<(Option<uuid::Uuid>, Option<PathBuf>)> {
        let (reply, result) = tokio::sync::oneshot::channel();
        self.queue
            .try_send(Work::DapiScope(reply))
            .map_err(|_| "The project queue is unavailable.")?;
        Ok(tokio::time::timeout(Duration::from_secs(3), result).await??)
    }

    pub(crate) async fn call_dapi(
        &self,
        generation: Option<uuid::Uuid>,
        project: Option<PathBuf>,
        tool: String,
        args: Value,
    ) -> Result<Value> {
        let deadline = dapi_timeout(&tool);
        let id = uuid::Uuid::new_v4();
        let (reply, ready) = tokio::sync::oneshot::channel();
        self.queue
            .try_send(Work::DapiCall(id, generation, project, tool, args, reply))
            .map_err(|_| "The desktop project queue is busy or closed.")?;
        let _cancel = CancelDapi(&self.queue, id);
        tokio::time::timeout(deadline, ready)
            .await
            .map_err(|_| "The editor did not reply in time.")?
            .map_err(|_| "The editor document changed before replying.")?
    }

    pub fn navigation_allowed(&self) {
        self.navigation
            .admission
            .lock()
            .unwrap()
            .cancel_chat_history();
    }

    pub fn loading(&self) {
        self.navigation.admission.lock().unwrap().invalidate();
        self.invalidate_dapi();
    }

    pub fn loaded(&self, window: Window, url: tauri::Url) {
        let generation = self.navigation.admission.lock().unwrap().invalidate();
        let pending = self.navigation.load.lock().unwrap();
        if let Some((_, ready)) = pending.as_ref().filter(|(expected, _)| {
            expected[..url::Position::AfterQuery] == url[..url::Position::AfterQuery]
        }) {
            self.page_loads.take();
            let _ = ready.try_send(generation);
            return;
        }
        drop(pending);
        #[cfg(target_os = "macos")]
        self.drops.listen(&window);
        self.page_loads
            .publish(&self.queue, (generation, window, url));
    }

    pub fn stop(&self) {
        {
            let mut admission = self.navigation.admission.lock().unwrap();
            admission.invalidate();
            admission.stopped = true;
        }
        #[cfg(unix)]
        {
            self.closing.state.lock().unwrap().stopped = true;
            self.closing.changed.notify_all();
        }
        #[cfg(target_os = "macos")]
        self.exports.shutdown();
        let _ = self.queue.try_send(Work::Stop);
    }
    #[cfg(target_os = "macos")]
    pub(crate) fn begin_ai(&self, app: &AppHandle) -> Result<ActiveWork> {
        self.activity.enter(&self.closing, app, false)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn ai_busy(&self) -> bool {
        self.activity.busy()
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn exporting(&self) -> bool {
        self.exports.busy()
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn update_writes_pending(&self) -> bool {
        let state = self.closing.state.lock().unwrap();
        state.stopped
            || state.attempt.is_some()
            || state.clearing_chat_history
            || self.queue.update.as_ref().is_some_and(|update| {
                update
                    .writes_pending
                    .load(std::sync::atomic::Ordering::Relaxed)
            })
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn try_update_idle(&self) -> Option<std::sync::MutexGuard<'_, usize>> {
        self.queue.update.as_ref()?.try_idle()
    }

    pub fn request_close(&self, window: Window) {
        let id = {
            let mut state = self.closing.state.lock().unwrap();
            if state.attempt.is_some() {
                return;
            }
            let id = uuid::Uuid::new_v4();
            state.attempt = Some(CloseAttempt {
                id,
                deadline: CloseDeadline::Preparing,
                answered: None,
            });
            id
        };
        let closing = self.closing.clone();
        #[cfg(target_os = "macos")]
        let activity = self.activity.clone();
        std::thread::spawn(move || {
            #[cfg(unix)]
            {
                // Keep the quit deadline unarmed while the clear awaits consent or persistence.
                let state = closing
                    .changed
                    .wait_while(closing.state.lock().unwrap(), |state| {
                        state.clearing_chat_history && !state.stopped
                    })
                    .unwrap();
                if state.stopped {
                    return;
                }
            }
            #[cfg(target_os = "macos")]
            let durable = {
                activity.drain();
                window
                    .app_handle()
                    .path()
                    .app_local_data_dir()
                    .is_ok_and(|data| crate::vault::flush_paid_checkpoints(&window, &data))
            };
            #[cfg(not(target_os = "macos"))]
            let durable = true;
            if durable {
                closing.state.lock().unwrap().arm(id, Instant::now());
                if emit_close_request(&window, id).is_ok() {
                    let mut state = closing.state.lock().unwrap();
                    while let Some(attempt) = state
                        .attempt
                        .as_ref()
                        .filter(|attempt| attempt.id == id && attempt.answered.is_none())
                    {
                        state = match attempt.deadline {
                            CloseDeadline::Waiting(end) => {
                                let remaining = end.saturating_duration_since(Instant::now());
                                if remaining.is_zero() {
                                    break;
                                }
                                closing.changed.wait_timeout(state, remaining).unwrap().0
                            }
                            CloseDeadline::Paused => closing.changed.wait(state).unwrap(),
                            CloseDeadline::Preparing => break,
                        };
                    }
                }
            }
            // Read the accepted answer under the same lock as export shutdown.
            let Some(answer) = CloseAttempt::finish(&mut closing.state.lock().unwrap().attempt, id)
            else {
                return;
            };

            #[cfg(target_os = "macos")]
            if answer != Some(true) {
                let _ = crate::window_ui::show(&window);
                window.dialog()
                    .message(if !durable {
                        "A paid job could not be saved for restart. Orbital is still open. Try Quit again after the checkpoint can be written."
                    } else if answer == Some(false) {
                        "Finish pending work and resolve any save errors before quitting."
                    } else {
                        "The editor did not respond. Orbital is still open. Try Quit again when the editor responds."
                    })
                    .title("Orbital could not quit")
                    .parent(&window)
                    .kind(MessageDialogKind::Warning)
                    .show(|_| {});
            }
            #[cfg(target_os = "macos")]
            let close = answer == Some(true);
            #[cfg(not(target_os = "macos"))]
            let close = answer == Some(true)
                || confirm(
                    &window,
                    "Quit with unsaved edits?",
                    "Orbital could not confirm that all edits were saved. Quit anyway?".into(),
                    "Quit Anyway",
                );
            if close {
                window.app_handle().exit(0);
            }
        });
    }
}

fn emit_close_request(window: &Window, id: uuid::Uuid) -> tauri::Result<()> {
    window.emit_to(
        "main",
        "main:event",
        json!({
            "channel": "window:close-requested", "data": { "id": id }
        }),
    )
}

fn take_dapi_open(
    pending: &mut DapiPending,
    generation: Option<uuid::Uuid>,
    project: Option<&Path>,
    id: uuid::Uuid,
    dir: &Path,
) -> Result<tokio::sync::oneshot::Sender<Result<Value>>> {
    if dir.is_absolute()
        && pending
            .get(&id)
            .is_some_and(|(token, sender, target, origin)| {
                Some(*token) == generation
                    && !sender.is_closed()
                    && target.as_deref() == Some(dir)
                    && origin.as_deref() == project
            })
    {
        return Ok(pending.remove(&id).unwrap().1);
    }
    Err("The DAPI project request is no longer valid.".into())
}

fn complete_dapi(
    dapi: &mut DapiPending,
    document: uuid::Uuid,
    project: Option<&Path>,
    data: Value,
) -> Result<Value> {
    if serde_json::to_vec(&data)?.len() > 48 * 1024 {
        return Err("The DAPI reply exceeds the frame limit.".into());
    }
    let reply: DapiReply = parse(data)?;
    if !dapi
        .get(&reply.id)
        .is_some_and(|(token, _, _, origin)| *token == document && origin.as_deref() == project)
    {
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

#[cfg(all(
    target_os = "macos",
    not(debug_assertions),
    not(feature = "packaged-smoke"),
    feature = "custom-protocol"
))]
pub(crate) fn repair_settings(app: &AppHandle) {
    if app.config().identifier != "studio.orbital.editor" {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let repair = || -> Result<()> {
            let executable = tauri::utils::platform::current_exe()?;
            let home = app.path().home_dir()?;
            let binary = cli_binary()?;
            let relative = Path::new("Orbital Studio Tauri 2.app/Contents/MacOS/orbital-cli");
            if executable != binary.with_file_name("orbital-desktop-tauri2")
                || (binary != Path::new("/Applications").join(relative)
                    && binary != home.join("Applications").join(relative))
            {
                return Ok(());
            }
            let bin_dir = binary
                .parent()
                .ok_or("The bundled CLI directory is unavailable.")?;
            let supervisor = crate::sidecar::Supervisor::new(bin_dir.to_path_buf());
            let result = supervisor.call(
                "desktop.settings",
                json!({"channel": "settings:repair", "data": null, "binary": binary, "executable": executable, "home": home}),
                Duration::from_secs(5),
                &[],
            );
            supervisor.shutdown();
            let result = result.map_err(|_| "The local settings sidecar is unavailable.")?;
            if result["failures"].as_u64().unwrap_or_default() != 0 {
                eprintln!("Some existing Orbital CLI or MCP registrations could not be repaired.");
            }
            Ok(())
        };
        if repair().is_err() {
            eprintln!("Orbital CLI and MCP startup repair is unavailable.");
        }
    });
}

fn is_asset_cache_entry(path: &Path) -> bool {
    if checked_relative(path).is_err() || path.components().count() != 3 {
        return false;
    }
    let mut parts = path.iter();
    if parts.next().and_then(|part| part.to_str()) != Some("cache") {
        return false;
    }
    let extension = match parts.next().and_then(|part| part.to_str()) {
        Some("thumbnails") => "webp",
        Some("peaks" | "waveforms") => "u8",
        _ => return false,
    };
    let name = Path::new(parts.next().unwrap());
    name.to_str().is_some_and(|name| {
        !name.starts_with('.') && !name.contains(':') && !name.chars().any(char::is_control)
    }) && name.extension().is_some_and(|value| value == extension)
}

fn readable_project_file<'a>(project: &Project, input: &'a Path) -> Result<&'a Path> {
    let relative = input.strip_prefix(&project.path).unwrap_or(input);
    if is_asset_cache_entry(relative) {
        return Ok(relative);
    }
    project.media_path(input)
}

fn is_reserved_paid_asset(path: &Path) -> bool {
    // Exact paid output names are published only by the digest-verified import.
    path.parent() == Some(Path::new(MEDIA_FOLDER))
        && path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .is_some_and(|stem| {
                let stem = stem.to_ascii_lowercase();
                stem.strip_prefix("image-").is_some_and(|suffix| {
                    uuid::Uuid::try_parse(suffix.get(..36).unwrap_or_default()).is_ok()
                })
            })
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
fn external_url(data: Value) -> Result<tauri::Url> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct OpenExternal {
        url: String,
    }
    let OpenExternal { url } = parse(data)?;
    const INVALID: &str = "Expected an absolute HTTP(S) URL without credentials.";
    // Check the authority before URL parsing can normalize disallowed input.
    let (_, rest) = url.split_once("://").ok_or(INVALID)?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty()
        || authority.contains('@')
        || url.contains('\\')
        || url.chars().any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(INVALID.into());
    }
    let url = tauri::Url::parse(&url).map_err(|_| INVALID)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(INVALID.into());
    }
    Ok(url)
}

#[cfg(target_os = "macos")]
fn mac_open(option: &str, target: &std::ffi::OsStr, error: &'static str) -> Result<Value> {
    use std::process::{Command, Stdio};

    let status = Command::new("/usr/bin/open")
        .arg(option)
        .arg(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| error)?;
    if !status.success() {
        return Err(error.into());
    }
    Ok(Value::Null)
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

fn diagnostic_reply(
    navigation: &Navigation,
    logs: &crate::diagnostics::Logs,
    envelope: &Envelope,
) -> Option<Value> {
    let request = &envelope.request;
    if request.channel != "diagnostics:log" {
        return None;
    }
    let admission = navigation.admission.lock().unwrap();
    let result = if !admission.admits(envelope.document) {
        Err("The desktop document is no longer active.".into())
    } else if logs.record(&request.data) {
        Ok(Value::Null)
    } else {
        Err("Invalid renderer diagnostic.".into())
    };
    Some(reply_value(request.id.clone(), result))
}

// Enqueue before yielding back to Tauri, keeping renderer writes and saves in arrival order.
pub fn main_request(invoke: Invoke) -> bool {
    if invoke.message.command() != "main_request" {
        return false;
    }
    let webview = invoke.message.webview_ref();
    let Some(window) = webview.app_handle().get_webview_window("main").filter(|_| {
        webview.label() == "main" && webview.url().is_ok_and(|url| crate::app_origin(&url))
    }) else {
        invoke
            .resolver
            .reject("Only the local main webview may call main_request.");
        return true;
    };
    let payload = invoke.message.payload();
    if let InvokeBody::Json(body) = payload
        && let Some(request) = body.get("request")
        && matches!(
            request.get("channel").and_then(Value::as_str),
            Some("file:import-chunk" | "file:write-chunk")
        )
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
            Err("File chunk exceeds 1 MiB.".into()),
        ));
        return true;
    }
    #[cfg(target_os = "macos")]
    if let InvokeBody::Json(body) = payload
        && let Some(request) = body.get("request")
        && let Some(channel) = request["channel"].as_str()
        && ((channel.starts_with("export:")
            && !export_save::valid_payload(channel, &request["data"]))
            || (matches!(channel, "clipboard:has-files" | "clipboard:import")
                && !request["data"].is_null()))
    {
        invoke.resolver.resolve(reply_value(
            request["id"]
                .as_str()
                .filter(|id| id.len() <= 128)
                .unwrap_or_default()
                .into(),
            Err("Invalid native export or clipboard payload.".into()),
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
    if cfg!(feature = "updater-fixture")
        && !matches!(
            request.channel.as_str(),
            "window:document-ready" | "window:set-busy"
        )
    {
        invoke
            .resolver
            .reject("Unavailable in the updater fixture.");
        return true;
    }
    if request.id.is_empty() || request.id.len() > 128 || request.channel.len() > 80 {
        invoke.resolver.resolve(reply_value(
            request.id.clone(),
            Err("Invalid desktop request envelope.".into()),
        ));
        return true;
    }
    let host = window.state::<Host>();
    if let Some(reply) = diagnostic_reply(&host.navigation, &window.state(), &envelope) {
        invoke.resolver.resolve(reply);
        return true;
    }
    // Retire the ticket immediately so the copy can stop between writes.
    #[cfg(target_os = "macos")]
    if request.channel == "finder-drop:cancel" {
        let response = host
            .drops
            .cancel_ticket(envelope.document, request.data.clone());
        invoke
            .resolver
            .resolve(reply_value(request.id.clone(), response));
        return true;
    }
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
    let clear_generation = (request.channel == "projects:clear-chat-history")
        .then(|| host.navigation.admission.lock().unwrap().clear_generation);
    let queue = host.queue.clone();
    if let Err(error) = queue.try_send(Work::Request(Box::new(QueuedRequest {
        window,
        envelope,
        clear_generation,
        reply: invoke.resolver,
    }))) && let mpsc::TrySendError::Full(Work::Request(job))
    | mpsc::TrySendError::Disconnected(Work::Request(job)) = *error
    {
        let QueuedRequest {
            envelope, reply, ..
        } = *job;
        reply.resolve(reply_value(
            envelope.request.id,
            Err("The desktop project queue is busy or closed.".into()),
        ));
    }
    true
}

struct RequestContext<'a> {
    window: &'a Window,
    events: &'a WorkQueue,
    navigation: &'a Navigation,
}

struct Session {
    #[cfg(target_os = "macos")]
    exports: export_save::Exports,
    data: PathBuf,
    analytics: analytics::Consent,
    project: Option<Project>,
    save: Option<Destination>,
    watch: Option<(uuid::Uuid, RecommendedWatcher)>,
    transfer: Option<Transfer>,
    imports: BTreeMap<uuid::Uuid, MediaImport>,
    asset_writes: BTreeMap<uuid::Uuid, AssetWrite>,
    closing: Closing,
    #[cfg(target_os = "macos")]
    activity: Activity,
}

impl Session {
    fn open_recent(&self, dir: &Path) -> Result<Project> {
        match Project::open_draft(&self.data, dir)? {
            Some(draft) => Ok(draft),
            None => Project::open(dir.to_path_buf()),
        }
    }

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
        #[cfg(target_os = "macos")]
        if self.exports.busy() {
            return Err("Finish or cancel the export before switching projects.".into());
        }
        if !self.asset_writes.is_empty() {
            return Err("Finish or cancel asset writes before switching projects.".into());
        }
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
        #[cfg(target_os = "macos")]
        self.exports.reset();
        self.project = Some(project);
        self.save = None;
        self.watch = None;
        self.transfer = None;
    }

    fn request(
        &mut self,
        RequestContext {
            window,
            events,
            navigation,
        }: RequestContext<'_>,
        document: &mut Document,
        candidate: &mut Option<Project>,
        channel: &str,
        data: Value,
        paid: Option<&PaidTransfer>,
    ) -> Result<Value> {
        match channel {
            #[cfg(target_os = "macos")]
            "export:pick" | "export:write" | "export:commit" | "export:abort" => {
                self.exports.request(window, channel, data)
            }
            #[cfg(target_os = "macos")]
            "clipboard:has-files" | "clipboard:import" => {
                self.clipboard_request(window, channel, data)
            }
            "projects:create"
            | "projects:pick-folder"
            | "projects:open-recent"
            | "projects:locate" => {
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
                        let recent: RecentProject = parse(data)?;
                        let project = match self.open_recent(&recent.dir) {
                            Ok(project) => project,
                            Err(error)
                                if error.downcast_ref::<rustix::io::Errno>()
                                    == Some(&rustix::io::Errno::NOENT)
                                    || error.downcast_ref::<std::io::Error>().is_some_and(
                                        |error| error.kind() == std::io::ErrorKind::NotFound,
                                    ) =>
                            {
                                return Ok(Value::Null);
                            }
                            Err(error) => return Err(error),
                        };
                        if recent.matches(&project)? != RecentMatch::Verified {
                            return Ok(Value::Null);
                        }
                        approve_project(project, |path| trust(window, path, false))?
                    }
                    _ => {
                        let recent = if channel == "projects:locate" {
                            Some(parse::<RecentProject>(data)?)
                        } else {
                            parse::<()>(data)?;
                            None
                        };
                        let Some(path) = window
                            .dialog()
                            .file()
                            .set_parent(window)
                            .set_title(if recent.is_some() {
                                "Locate Orbital project"
                            } else {
                                "Open Orbital project"
                            })
                            .blocking_pick_folder()
                        else {
                            return Ok(Value::Null);
                        };
                        let mut project = self.open_recent(&path.into_path()?)?;
                        if let Some(recent) = recent.as_ref()
                            && !recent.locate(&mut project, |previous, selected| {
                                confirm(
                                    window,
                                    "Link this project folder?",
                                    format!(
                                        "Orbital could not verify the identity of this older project. Confirm that the selected folder is the same project.\n\nPrevious folder\n{}\n\nSelected folder\n{}",
                                        previous.display(),
                                        selected.display(),
                                    ),
                                    "Link Folder",
                                )
                            })? {
                                return Ok(Value::Null);
                        }
                        #[cfg(target_os = "macos")]
                        if let Some(recent) = recent.as_ref()
                            && recent.dir != project.path
                            && !recent.id.is_empty()
                        {
                            let _work =
                                self.activity
                                    .enter(&self.closing, window.app_handle(), true)?;
                            let jobs = crate::vault::pending_paid_jobs(
                                window,
                                &self.data,
                                &json!({"dir": recent.dir, "id": recent.id}),
                            )?;
                            if !jobs.is_empty() {
                                let relocation = crate::vault::Relocation::prepare(
                                    &recent.dir,
                                    &recent.id,
                                    &project,
                                    jobs,
                                )?;
                                if !confirm(
                                    window,
                                    "Recover paid results in this folder?",
                                    format!("Confirm this is the folder you want to receive paid results saved for {}.

Selected folder
{}", recent.dir.display(), project.path.display()),
                                    "Recover Results",
                                ) {
                                    return Ok(Value::Null);
                                }
                                project.paid_relocation = Some(relocation);
                            }
                        }
                        approve_project(project, |path| trust(window, path, false))?
                    }
                };
                let info = project.info()?;
                *candidate = Some(project);
                Ok(info)
            }
            "projects:duplicate" | "projects:duplicate-open" => {
                let recent: RecentProject = parse(data)?;
                self.switch_ready()?;
                let opening = channel == "projects:duplicate-open";
                if opening {
                    *candidate = None;
                }
                let active = self
                    .project
                    .as_ref()
                    .is_some_and(|project| project.path == recent.dir);
                let copy = if opening || active {
                    self.active(&recent.dir)?.duplicate()?
                } else {
                    let source = self.open_recent(&recent.dir)?;
                    if recent.matches(&source)? != RecentMatch::Verified {
                        return Err("The folder holds a different project. Locate the original before duplicating.".into());
                    }
                    if !confirm(
                        window,
                        "Duplicate project?",
                        format!(
                            "Create a copy of the project at\n\n{}",
                            recent.dir.display()
                        ),
                        "Duplicate",
                    ) {
                        return Ok(Value::Null);
                    }
                    source.duplicate()?
                };
                let info = copy.info()?;
                if opening {
                    *candidate = Some(copy);
                }
                Ok(info)
            }
            "projects:init" => {
                let Dir { dir } = parse(data)?;
                if !dir.as_os_str().is_empty() {
                    return self.active(&dir)?.info();
                }
                *candidate = None;
                self.switch_ready()?;
                let Some(path) = window
                    .dialog()
                    .file()
                    .set_parent(window)
                    .set_title("Open Orbital project")
                    .blocking_pick_folder()
                else {
                    return Ok(Value::Null);
                };
                let path = path.into_path()?;
                let project = if let Some(draft) = Project::open_draft(&self.data, &path)? {
                    if !crate::projects::confirm_cloud_location(&path)?
                        || !trust(window, &path, false)
                    {
                        return Ok(Value::Null);
                    }
                    Some(draft)
                } else {
                    Project::init_selected(
                        path,
                        crate::projects::confirm_cloud_location,
                        |path| trust(window, path, false),
                        |path| {
                            let _consent = ProjectWriteConsent::begin(&self.closing);
                            confirm(
                                window,
                                "Initialize this project folder?",
                                format!(
                                    "Orbital will create the missing project files in this folder. Existing files will be kept.\n\n{}",
                                    path.display()
                                ),
                                "Create Project Files",
                            )
                        },
                    )?
                };
                let Some(project) = project else {
                    return Ok(Value::Null);
                };
                let info = checked_info(&project)?;
                *candidate = Some(project);
                Ok(info)
            }
            "projects:find-moved" => {
                *candidate = None;
                self.switch_ready()?;
                let recent: RecentProject = parse(data)?;
                let cancelled = "Opening the moved project was cancelled.";
                let Some(found) = Project::find_moved(&recent.dir, &recent.id, |parent| {
                    confirm(
                        window,
                        "Search nearby folders?",
                        format!(
                            "Orbital will look for a matching project ID in the visible folders directly inside this folder.\n\n{}",
                            parent.display()
                        ),
                        "Search Folders",
                    )
                }) else {
                    return Ok(Value::Null);
                };
                #[cfg(target_os = "macos")]
                {
                    let _work = self
                        .activity
                        .enter(&self.closing, window.app_handle(), true)?;
                    if !crate::vault::pending_paid_jobs(
                        window,
                        &self.data,
                        &json!({"dir": recent.dir, "id": recent.id}),
                    )?
                    .is_empty()
                    {
                        // The manual Locate path asks where to recover paid results.
                        return Ok(Value::Null);
                    }
                }
                if !confirm(
                    window,
                    "Open the moved project?",
                    format!(
                        "Orbital found a matching project ID.\n\nPrevious folder\n{}\n\nFound folder\n{}",
                        recent.dir.display(),
                        found.path.display()
                    ),
                    "Open Project",
                ) || !crate::projects::confirm_cloud_location(&found.path)?
                    || !trust(window, &found.path, false)
                {
                    return Err(cancelled.into());
                }
                let Ok(mut project) = found.open(&recent.dir, &recent.id) else {
                    return Ok(Value::Null);
                };
                if recent.matches(&project)? != RecentMatch::Verified {
                    return Ok(Value::Null);
                }
                project.recent_from = Some(recent.dir);
                let info = checked_info(&project)?;
                *candidate = Some(project);
                Ok(info)
            }
            "projects:switch-cancel" => {
                parse::<()>(data)?;
                *candidate = None;
                Ok(Value::Null)
            }
            "projects:switch" => {
                let ProjectSwitch { dir, chat_handoff } = parse(data)?;
                let project = candidate.take().ok_or("Choose a project first.")?;
                #[cfg(target_os = "macos")]
                let mut project = project;
                self.switch_ready()?;
                #[cfg(target_os = "macos")]
                let _relocating = project
                    .paid_relocation
                    .as_ref()
                    .map(|_| {
                        self.activity
                            .enter(&self.closing, window.app_handle(), true)
                    })
                    .transpose()?;
                project.authorize(&dir)?;
                let info = checked_info(&project)?;
                let id = info["id"].as_str().ok_or("Invalid project ID.")?;
                let (next, mut url) = Document::for_project(id)?;
                if let Some(handoff) = chat_handoff {
                    url.set_fragment(Some(&format!("/projects/{id}?chatHandoff={handoff}")));
                }
                let previous_url = window.url()?;
                let (send, ready) = mpsc::sync_channel(1);
                *navigation.load.lock().unwrap() = Some((url.clone(), send));
                navigation.admission.lock().unwrap().invalidate();
                let started = window.navigate(url.clone());
                let loaded = if started.is_ok() {
                    ready.recv_timeout(Duration::from_secs(15)).ok()
                } else {
                    None
                };
                *navigation.load.lock().unwrap() = None;
                started?;
                let handoff = if loaded.is_some() {
                    checked_info(&project).and_then(|_| navigation.handoff(&next, window, &url))
                } else {
                    Err("Could not load the new project document.".into())
                };
                #[cfg(target_os = "macos")]
                let handoff = handoff.and_then(|()| {
                    if let Some(relocation) = project.paid_relocation.take() {
                        relocation.commit(&self.data, &project)?;
                    }
                    Ok(())
                });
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
                #[cfg(target_os = "macos")]
                crate::window_ui::set_project(window.app_handle(), None);
                *document = next;
                if let Some(generation) = loaded {
                    navigation
                        .admission
                        .lock()
                        .unwrap()
                        .publish(generation, document.token());
                }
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
        events: &WorkQueue,
        channel: &str,
        data: Value,
    ) -> Result<Value> {
        match channel {
            "analytics:consent-get" => match data {
                Value::Null => Ok(json!(self.analytics.enabled())),
                _ => Err("Invalid analytics consent request.".into()),
            },
            "analytics:consent-set" => {
                let enabled = data.as_bool().ok_or("Invalid analytics consent.")?;
                self.analytics
                    .set(enabled)
                    .map_err(|_| "Could not save analytics consent.")?;
                Ok(json!(enabled))
            }
            #[cfg(target_os = "macos")]
            "ai-source:get" | "ai-source:set" => {
                crate::vault::ai_source(&self.data, channel, &data).map_err(Into::into)
            }
            #[cfg(feature = "packaged-smoke")]
            "diagnostics:smoke-started" if data.is_null() => {
                Ok(json!(self.data.join(".smoke-start").is_file()))
            }
            "logs:get" if data.is_null() => Ok(window.state::<crate::diagnostics::Logs>().all()),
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
                crate::vault::dispatch(window, &self.data, channel, &data).map_err(Into::into)
            }
            "agent-chat:endpoint" => {
                parse::<()>(data)?;
                #[cfg(unix)]
                {
                    window
                        .state::<crate::sidecar::Supervisor>()
                        .chat_endpoint(chat_data_dir(window)?, chat_cli())
                        .map_err(|_| "The local agent host is unavailable.".into())
                }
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
                                json!({"mcpServers": {(crate::identity::MCP_NAME): {"command": cli_binary()?, "args": ["mcp", "--byok"]}}}),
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
                Ok(
                    json!({"mcpServers": {(crate::identity::MCP_NAME): {"command": binary, "args": args}}}),
                )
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
            #[cfg(all(target_os = "macos", feature = "electron-cutover"))]
            "migration:recent" | "migration:recent-ack" | "migration:mcp-agents" => {
                parse::<()>(data)?;
                let unavailable = |_| "Could not access the offline migration handoff.";
                match channel {
                    "migration:recent" => Ok(json!(
                        crate::migration::recent_projects(&self.data).map_err(unavailable)?
                    )),
                    "migration:mcp-agents" => Ok(json!(
                        crate::migration::mcp_agents(&self.data).map_err(unavailable)?
                    )),
                    _ => {
                        crate::migration::acknowledge_recent_projects(&self.data)
                            .map_err(unavailable)?;
                        Ok(Value::Null)
                    }
                }
            }
            #[cfg(all(target_os = "macos", feature = "electron-cutover"))]
            "migration:mcp-apply" => {
                parse::<()>(data)?;
                let agents = crate::migration::mcp_agents(&self.data)
                    .map_err(|_| "Could not access the offline migration handoff.")?
                    .filter(|agents| !agents.is_empty())
                    .ok_or("No Electron MCP handoff is available.")?;
                if !confirm(
                    window,
                    "Migrate Electron MCP connections?",
                    "Matching Electron registrations will be updated to use this app.".into(),
                    "Migrate",
                ) {
                    return Ok(Value::Null);
                }
                window.state::<crate::sidecar::Supervisor>().call(
                    "desktop.settings",
                    json!({
                        "channel": "mcp:migrate-electron", "data": agents, "binary": cli_binary()?,
                        "profile": &self.data,
                        "home": window.app_handle().path().home_dir()?,
                    }),
                    Duration::from_secs(5), &[],
                ).map_err(|_| "Could not migrate Electron MCP connections.".into())
            }
            "projects:current" => {
                parse::<()>(data)?;
                self.project.as_ref().map_or(Ok(Value::Null), |project| {
                    project.authorize(&project.path)?;
                    project.info()
                })
            }
            "projects:recent-from" => {
                let Dir { dir } = parse(data)?;
                Ok(json!(self.active(&dir)?.recent_from))
            }
            "projects:relink-complete" => {
                let Dir { dir } = parse(data)?;
                self.active(&dir)?.recent_from = None;
                Ok(Value::Null)
            }
            "projects:ask-missing" => {
                let MissingProject { dir, display_name } = parse(data)?;
                let choice = window
                    .dialog()
                    .message(format!(
                        "Could not find {display_name} at its recorded location.\n\n{}",
                        dir.display()
                    ))
                    .title("Locate project?")
                    .parent(window)
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::YesNoCancelCustom(
                        "Locate…".into(),
                        "Remove from List".into(),
                        "Cancel".into(),
                    ))
                    .blocking_show_with_result();
                Ok(json!(match choice {
                    MessageDialogResult::Yes => "locate",
                    MessageDialogResult::No => "remove",
                    MessageDialogResult::Custom(label) if label == "Locate…" => "locate",
                    MessageDialogResult::Custom(label) if label == "Remove from List" => "remove",
                    _ => "cancel",
                }))
            }
            "projects:get" | "projects:resolve" => {
                let Dir { dir } = parse(data)?;
                self.get_project(&dir)
            }
            "projects:pick-save" => {
                let request: PickSave = parse(data)?;
                let PickSave {
                    dir, name, action, ..
                } = &request;
                self.save = None;
                self.switch_ready()?;
                let project = self.active(dir)?;
                if *action == SaveAction::Move && project.draft {
                    return Err("Save the draft before moving it.".into());
                }
                if name.len() > 240
                    || crate::scoped_fs::checked_relative(Path::new(name)).is_err()
                    || name.contains('/')
                    || name.chars().any(char::is_control)
                {
                    return Err("Choose a valid project folder name.".into());
                }
                let mut picker = window
                    .dialog()
                    .file()
                    .set_parent(window)
                    .set_title(if *action == SaveAction::Move {
                        "Move Orbital project"
                    } else {
                        "Save a new Orbital project folder"
                    })
                    .set_file_name(name);
                if let Some(start) = request.starting_directory() {
                    picker = picker.set_directory(start);
                }
                let Some(file) = picker.blocking_save_file() else {
                    return Ok(Value::Null);
                };
                let PickSave { dir, action, .. } = request;
                let target = file.into_path()?;
                #[cfg(target_os = "macos")]
                let target = if action == SaveAction::Save {
                    macos_save_picker_path(target)?
                } else {
                    target
                };
                let parent = Destination::open_parent(&dir, &target)?;
                let project = self.active(&dir)?;
                let recovery_name = if action == SaveAction::Move
                    && !project.root.same_volume(&parent)?
                {
                    let name = format!(".orbital-move-{}", uuid::Uuid::new_v4());
                    if !confirm(
                        window,
                        "Move project across volumes?",
                        format!(
                            "Orbital will copy the project to {} and keep the original at {}. Both copies will use disk space.",
                            target.display(),
                            dir.with_file_name(&name).display(),
                        ),
                        "Move and Keep Original",
                    ) {
                        return Ok(Value::Null);
                    }
                    Some(name)
                } else {
                    None
                };
                self.save = Some(Destination {
                    dir,
                    target: target.clone(),
                    parent,
                    action,
                    recovery_name,
                });
                Ok(json!(target))
            }
            "projects:save" | "projects:move" => {
                let request: Save = parse(data)?;
                self.switch_ready()?;
                let moving = channel == "projects:move";
                let destination = Destination::take(&mut self.save, &request, moving)?;
                let Save { dir, target } = request;
                #[cfg(target_os = "macos")]
                let (_move_work, paid_work_pending) = if moving {
                    let work = self
                        .activity
                        .enter(&self.closing, window.app_handle(), true)?;
                    let project = self.active(&dir)?.byok_identity()?;
                    let pending =
                        !crate::vault::pending_paid_jobs(window, &self.data, &project)?.is_empty();
                    (Some(work), pending)
                } else {
                    (None, false)
                };
                #[cfg(not(target_os = "macos"))]
                let paid_work_pending = false;
                let project = self.active(&dir)?;
                let saved = if moving {
                    destination.move_project(project, paid_work_pending)?
                } else {
                    project.save_as(&target, &destination.parent)?
                };
                let info = saved.info()?;
                self.project = Some(saved);
                self.watch = None;
                #[cfg(target_os = "macos")]
                crate::window_ui::set_project(window.app_handle(), None);
                self.transfer = None;
                if let Some(recovery) = destination.recovery_name {
                    window.dialog()
                        .message(format!("The project was moved to {}.\n\nThe original is preserved for recovery at {}.", target.display(), dir.with_file_name(recovery).display()))
                        .title("Project moved across volumes")
                        .parent(window)
                        .show(|_| {});
                }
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
                #[cfg(target_os = "macos")]
                crate::window_ui::set_project(window.app_handle(), Some(&dir));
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
                    #[cfg(target_os = "macos")]
                    crate::window_ui::set_project(window.app_handle(), None);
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
            "file:write-open" => self.asset_write_open(parse(data)?),
            "file:write-chunk" => self.asset_write_chunk(parse(data)?),
            "file:write-close" => self.asset_write_close(parse::<TransferChunk>(data)?.id),
            "file:write-abort" => self.asset_write_abort(parse::<TransferChunk>(data)?.id),
            "file:import-chunk" => self.import_chunk(parse(data)?),
            "file:import-close" => {
                let TransferChunk { id } = parse(data)?;
                self.import_close(id)
            }
            "file:import-abort" => {
                let TransferChunk { id } = parse(data)?;
                self.import_abort(id)
            }

            #[cfg(target_os = "macos")]
            "app:open-external" => {
                let url = external_url(data)?;
                mac_open("-u", url.as_str().as_ref(), "Could not open the link.")
            }
            #[cfg(target_os = "macos")]
            "app:show-in-folder" => {
                let path = self.reveal_path(data, |path| {
                    confirm_finder_reveal(|buttons| {
                        window
                            .dialog()
                            .message(path.display().to_string())
                            .title("Show project folder in Finder?")
                            .parent(window)
                            .kind(MessageDialogKind::Warning)
                            .buttons(buttons)
                            .blocking_show_with_result()
                    })
                })?;
                mac_open("-R", path.as_os_str(), "Could not show the item in Finder.")
            }
            #[cfg(target_os = "macos")]
            "app:editors-list" => {
                parse::<()>(data)?;
                Ok(crate::editors::installed())
            }
            #[cfg(target_os = "macos")]
            "app:open-in-editor" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct OpenEditor {
                    id: crate::editors::Editor,
                    dir: PathBuf,
                }
                let OpenEditor { id, dir } = parse(data)?;
                let dir = self.shell_path(dir, false, |dir| {
                    confirm(
                        window,
                        "Open project in an external editor?",
                        dir.display().to_string(),
                        "Open",
                    )
                })?;
                id.open(&dir)
            }
            "window:set-busy" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Busy {
                    busy: bool,
                }
                let Busy { busy } = parse(data)?;
                #[cfg(target_os = "macos")]
                crate::window_ui::set_busy(window.app_handle(), busy)?;
                #[cfg(not(target_os = "macos"))]
                let _ = busy;
                Ok(Value::Null)
            }
            #[cfg(target_os = "macos")]
            "window:ui-ready" => {
                parse::<()>(data)?;
                let state = self.closing.state.lock().unwrap();
                let id = state
                    .attempt
                    .as_ref()
                    .filter(|attempt| attempt.awaiting(attempt.id, Instant::now()))
                    .map(|attempt| attempt.id);
                drop(state);
                if let Some(id) = id {
                    emit_close_request(window, id)?;
                }
                Ok(Value::Null)
            }
            #[cfg(target_os = "macos")]
            "window:close-progress" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Progress {
                    id: uuid::Uuid,
                }
                let Progress { id } = parse(data)?;
                if let Some(attempt) = self.closing.state.lock().unwrap().attempt.as_mut() {
                    attempt.progress(id, Instant::now());
                }
                Ok(Value::Null)
            }
            "window:close-ready" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct CloseReady {
                    id: uuid::Uuid,
                    ok: bool,
                }
                let CloseReady { id, ok } = parse(data)?;
                let saved = self
                    .project
                    .as_ref()
                    .is_none_or(|project| !project.write_failed);
                if let Some(attempt) = self.closing.state.lock().unwrap().attempt.as_mut() {
                    let ready =
                        ok && saved && self.imports.is_empty() && self.asset_writes.is_empty();
                    #[cfg(target_os = "macos")]
                    let ready = ready && !self.exports.busy() && !self.activity.busy();
                    if attempt.answer(id, ready, Instant::now()) {
                        #[cfg(target_os = "macos")]
                        if ready {
                            // The exit thread takes the same close lock before it can exit.
                            self.exports.cleanup().shutdown();
                        }
                        self.closing.changed.notify_one();
                    }
                }
                Ok(Value::Null)
            }
            "window:show" => {
                parse::<()>(data)?;
                #[cfg(target_os = "macos")]
                crate::window_ui::show(window)?;
                #[cfg(not(target_os = "macos"))]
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
            "checkout:get-pending-callback" | "checkout:tauri-begin" => {
                parse::<()>(data)?;
                let callback = &window.state::<auth::Checkout>().0;
                if channel == "checkout:get-pending-callback" {
                    Ok(json!(callback.take()))
                } else {
                    Ok(json!({ "redirectTo": callback.begin()?.as_str() }))
                }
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

    #[cfg(target_os = "macos")]
    fn reveal_path(&self, data: Value, approve: impl FnOnce(&Path) -> bool) -> Result<PathBuf> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Reveal {
            path: PathBuf,
        }
        let Reveal { path } = parse(data)?;
        self.shell_path(path, true, approve)
    }

    #[cfg(target_os = "macos")]
    fn shell_path(
        &self,
        path: PathBuf,
        allow_media: bool,
        approve: impl FnOnce(&Path) -> bool,
    ) -> Result<PathBuf> {
        let relative = path
            .to_str()
            .and_then(|path| path.strip_prefix('/'))
            .ok_or("Expected an absolute native path.")?;
        crate::scoped_fs::checked_relative(Path::new(relative))?;
        let exact_path = || {
            path.canonicalize()
                .is_ok_and(|resolved| resolved.as_os_str() == path.as_os_str())
        };

        if let Some(project) = self
            .project
            .as_ref()
            .filter(|project| path.starts_with(&project.path))
        {
            if path != project.path {
                if !allow_media {
                    return Err("Choose the project folder to open it in another editor.".into());
                }
                let relative = project.media_path(&path)?;
                let stat = project
                    .root
                    .metadata(relative)?
                    .ok_or("The item to show in Finder does not exist.")?;
                let kind = FileType::from_raw_mode(stat.st_mode);
                if kind != FileType::Directory
                    && (kind != FileType::RegularFile || stat.st_nlink != 1)
                {
                    return Err("Only project files and folders can be shown in Finder.".into());
                }
            }
            if !exact_path() {
                return Err("The path must name the exact project file or folder.".into());
            }
            project.authorize(&project.path)?;
        } else {
            const INVALID: &str = "The path must name an existing project folder.";
            if !exact_path() {
                return Err(INVALID.into());
            }
            let project = match Project::open_draft(&self.data, &path).map_err(|_| INVALID)? {
                Some(draft) => draft,
                None => Project::open(path.clone()).map_err(|_| INVALID)?,
            };
            project.authorize(&path)?;
            if !approve(&path) {
                let error = if allow_media {
                    "Showing the project folder in Finder was declined."
                } else {
                    "Opening the project in another editor was declined."
                };
                return Err(error.into());
            }
            project.authorize(&path)?;
        }
        Ok(path)
    }

    fn write(&mut self, window: &Window, data: Value) -> Result<Value> {
        let Edit { dir, edits } = parse(data)?;
        let closing = self.closing.clone();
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
            confirm_write(
                window,
                project,
                "Apply the requested JSX changes?",
                &closing,
            )?;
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
        let closing = self.closing.clone();
        match channel {
            "projects:manifest-write" => {
                let Manifest { dir, manifest } = parse(data)?;
                let project = self.active(&dir)?;
                if !manifest.is_object() || manifest.to_string().len() > 256 * 1024 {
                    return Err("Invalid project asset manifest.".into());
                }
                confirm_write(
                    window,
                    project,
                    "Update the project asset manifest?",
                    &closing,
                )?;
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
                confirm_write(
                    window,
                    project,
                    "Update the project configuration?",
                    &closing,
                )?;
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
                confirm_write(window, project, "Rename the project?", &closing)?;
                let bytes = serde_json::to_vec_pretty(&record)?;
                write_document(window, project, "package.json", bytes)?;
                project.info()
            }
            _ => Err(FALLBACK.into()),
        }
    }

    fn media(&mut self, channel: &str, Media { dir, source }: Media) -> Result<Value> {
        let project = self.active(&dir)?;
        let path = if channel == "projects:fs-stat" {
            readable_project_file(project, &source)?
        } else {
            project.media_path(&source)?
        };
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
        let extension = name
            .extension()
            .and_then(|extension| extension.to_str())
            .ok_or("Only imported media can be moved to trash.")?
            .to_ascii_lowercase();
        if extension == "ts" || !supported_media_extension(&extension) {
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
        let path = readable_project_file(project, &request.absolute_path)?;
        let file = project
            .root
            .open_file(path)?
            .ok_or("Project media file is missing.")?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Invalid media file name.")?;
        let id = uuid::Uuid::new_v4();
        let original = rustix::fs::fstat(&file)?;
        let mtime = millis(&original);
        let remaining = u64::try_from(original.st_size)?;
        self.transfer = Some(Transfer {
            id,
            file,
            original,
            remaining,
        });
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
        let read = (|| -> Result<()> {
            let count = (&mut transfer.file)
                .take(CHUNK_SIZE as u64)
                .read_to_end(&mut bytes)? as u64;
            let current = rustix::fs::fstat(&transfer.file)?;
            let original = &transfer.original;
            if current.st_size != original.st_size
                || current.st_mtime != original.st_mtime
                || current.st_mtime_nsec != original.st_mtime_nsec
                || count != transfer.remaining.min(CHUNK_SIZE as u64)
            {
                return Err(
                    "Project media changed while it was being read. Retry the read.".into(),
                );
            }
            transfer.remaining -= count;
            Ok(())
        })();
        if read.is_err() || bytes.is_empty() {
            self.transfer = None;
        }
        read?;
        Ok(json!({ "base64": STANDARD.encode(&bytes), "done": bytes.is_empty() }))
    }

    fn asset_write_open(&mut self, request: AssetWriteOpen) -> Result<Value> {
        let AssetWriteOpen { dir, path, size } = request;
        if size > MAX_IMPORT_SIZE || self.asset_writes.len() >= MAX_IMPORTS {
            return Err("Asset write exceeds the file size or open write limit.".into());
        }
        let project = self.active(&dir)?;
        checked_relative(&path)?;
        if !is_asset_cache_entry(&path) {
            project.media_path(&path)?;
            let extension = path
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            if !path.starts_with(MEDIA_FOLDER)
                || path.components().count() < 2
                || extension == "ts"
                || !supported_media_extension(&extension)
                || path
                    .file_name()
                    .is_some_and(|name| name.eq_ignore_ascii_case("package.json"))
                || is_reserved_paid_asset(&path)
            {
                return Err("Write destination is outside the project asset scope.".into());
            }
        }
        if path.as_os_str().as_encoded_bytes().contains(&b':')
            || path
                .to_str()
                .is_none_or(|text| text.chars().any(char::is_control))
        {
            return Err("Invalid asset write path.".into());
        }
        let parent = path.parent().unwrap().to_path_buf();
        let mut parts = parent.iter();
        let first = Path::new(parts.next().unwrap());
        let mut folder = if project.root.metadata(first)?.is_some() {
            project.root.child(first)?
        } else {
            project.root.make_child(first)?
        };
        for part in parts {
            let part = Path::new(part);
            folder = if folder.metadata(part)?.is_some() {
                folder.child(part)?
            } else {
                folder.make_child(part)?
            };
        }
        let name = PathBuf::from(path.file_name().unwrap());
        let baseline = folder
            .open_file(&name)?
            .map(|file| {
                let stat = rustix::fs::fstat(&file)?;
                folder.check_media(&name, &stat)?;
                Result::Ok((file, stat))
            })
            .transpose()?;
        let id = uuid::Uuid::new_v4();
        let staged = PathBuf::from(format!(".orbital-recovery-{id}"));
        let file = folder.create_file(&staged)?;
        self.asset_writes.insert(
            id,
            AssetWrite {
                parent,
                baseline,
                stage: MediaImport {
                    folder,
                    staged: Some(staged),
                    name,
                    file,
                    size,
                    received: 0,
                    digest: None,
                },
            },
        );
        Ok(json!({ "id": id }))
    }

    fn asset_write_chunk(&mut self, ImportChunk { id, base64 }: ImportChunk) -> Result<Value> {
        let mut write = self
            .asset_writes
            .remove(&id)
            .ok_or("Unknown asset write.")?;
        self.check_asset_write(&write)?;
        let bytes = write.stage.decode_chunk(base64)?;
        write.stage.append_chunk(&bytes)?;
        self.asset_writes.insert(id, write);
        Ok(Value::Null)
    }

    fn asset_write_close(&mut self, id: uuid::Uuid) -> Result<Value> {
        let mut write = self
            .asset_writes
            .remove(&id)
            .ok_or("Unknown asset write.")?;
        if write.stage.received != write.stage.size {
            return Err("Asset write did not reach its declared size.".into());
        }
        self.check_asset_write(&write)?;
        let stage = &mut write.stage;
        if write.parent == Path::new(MEDIA_FOLDER) {
            let mark = match &write.baseline {
                Some((file, _)) => is_import(file, &stage.name)?,
                None => true,
            };
            if mark {
                mark_import(&stage.file, &stage.name)?;
            }
        }
        stage.file.sync_all()?;
        let staged = stage.staged.as_deref().unwrap();
        if let Some((file, baseline)) = &write.baseline {
            stage.folder.check_media(&stage.name, baseline)?;
            stage.folder.rename(staged, &stage.name, true)?;
            // Preserve a concurrent replacement if another process won the race before exchange.
            let cleanup = stage
                .folder
                .check_media(staged, baseline)
                .and_then(|()| stage.folder.unlink_file(staged, file));
            if let Err(error) = cleanup {
                return Err(format!(
                    "{error} The displaced file is preserved at {}.",
                    write.parent.join(staged).display()
                )
                .into());
            }
        } else {
            stage.folder.rename(staged, &stage.name, false)?;
        }
        stage.staged = None;
        stage
            .folder
            .check_file(&stage.name, &stage.file, stage.size)?;
        Ok(Value::Null)
    }

    fn asset_write_abort(&mut self, id: uuid::Uuid) -> Result<Value> {
        if let Some(mut write) = self.asset_writes.remove(&id) {
            let stage = &mut write.stage;
            stage
                .folder
                .unlink_file(stage.staged.as_deref().unwrap(), &stage.file)?;
            stage.staged = None;
        }
        Ok(Value::Null)
    }

    fn check_asset_write(&self, write: &AssetWrite) -> Result<()> {
        let project = self.project.as_ref().ok_or("Open a project first.")?;
        project.authorize(&project.path)?;
        let stage = &write.stage;
        if !stage
            .folder
            .same_directory(&project.root.child(&write.parent)?)?
        {
            return Err("Project asset folder changed during write.".into());
        }
        stage.folder.check_file(
            stage.staged.as_deref().unwrap(),
            &stage.file,
            stage.received,
        )
    }

    fn import_open(
        &mut self,
        request: ImportOpen,
        transfer: Option<&PaidTransfer>,
        approve: impl FnOnce(&Project) -> bool,
    ) -> Result<Value> {
        self.import_open_with_reuse(request, transfer, approve, None)
    }

    fn import_open_with_reuse(
        &mut self,
        request: ImportOpen,
        transfer: Option<&PaidTransfer>,
        approve: impl FnOnce(&Project) -> bool,
        reuse: Option<&mut ImportReuse<'_>>,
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
        if paid.is_none()
            && let Some(reuse) = reuse
        {
            let existing = reuse(&folder, extension)?;
            project.authorize(&project.path)?;
            if !folder.same_directory(&project.root.child(media)?)? {
                return Err("Project media folder changed during import.".into());
            }
            if let Some(name) = existing {
                return Ok(json!({ "path": project.path.join(media).join(name) }));
            }
        }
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
        let bytes = import.decode_chunk(base64)?;
        self.check_import(&import)?;
        import.append_chunk(&bytes)?;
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
            let proposed = import
                .folder
                .open_file(staged)?
                .ok_or("Missing staged paid output.")?;
            import.folder.check_file(staged, &proposed, import.size)?;
            if !digest_matches(&proposed, import.size, digest)? {
                return Err("The media bytes do not match the authorized paid output.".into());
            }
            if import.folder.metadata(&import.name)?.is_some() {
                let existing = import
                    .folder
                    .open_file(&import.name)
                    .map_err(|_| PAID_IMPORT_CONFLICT)?
                    .ok_or(PAID_IMPORT_CONFLICT)?;
                if !is_import(&existing, &import.name)?
                    || !digest_matches(&existing, import.size, digest)?
                {
                    return Err(PAID_IMPORT_CONFLICT.into());
                }
                import
                    .folder
                    .check_file(&import.name, &existing, import.size)?;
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

#[cfg(unix)]
fn chat_data_dir(window: &Window) -> Result<PathBuf> {
    Ok(window
        .app_handle()
        .path()
        .app_local_data_dir()?
        .join("agent-chat"))
}

#[cfg(unix)]
fn chat_cli() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    if crate::services::Services::cli_discovery_ready() {
        return cli_binary().ok().filter(|binary| binary.is_file());
    }
    None
}

#[cfg(unix)]
fn clear_chat_history(
    admission: &Mutex<DocumentAdmission>,
    token: uuid::Uuid,
    generation: u64,
    window: &Window,
    data: &Path,
    recent: RecentProject,
) -> Result<Value> {
    let current_document = || {
        admission
            .lock()
            .unwrap()
            .check_chat_history(token, generation)
    };
    let Some(project_id) =
        confirmed_chat_history_target(data, &recent, current_document, |path| {
            let proceed = "Clear Chat History";
            let response = window
                .dialog()
                .message(format!(
                    "Permanently remove chat history for the project at\n\n{path:?}"
                ))
                .title("Clear chat history?")
                .parent(window)
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    proceed.into(),
                    "Cancel".into(),
                ))
                .blocking_show_with_result();
            Ok(matches!(response, MessageDialogResult::Custom(label) if label == proceed))
        })?
    else {
        return Ok(Value::Null);
    };
    window
        .state::<crate::sidecar::Supervisor>()
        .clear_chat_history(chat_data_dir(window)?, chat_cli(), &project_id, &|send| {
            admission
                .lock()
                .unwrap()
                .send_chat_history(token, generation, send)
        })
        .map_err(|_| {
            "Could not clear project chat history. Try again to verify what remains.".into()
        })
}

#[cfg(unix)]
fn confirmed_chat_history_target(
    data: &Path,
    recent: &RecentProject,
    current_document: impl Fn() -> Result<()>,
    approve: impl FnOnce(&Path) -> Result<bool>,
) -> Result<Option<String>> {
    let open = || -> Result<Project> {
        let project = match Project::open_draft(data, &recent.dir)? {
            Some(draft) => draft,
            None => Project::open_silent(recent.dir.clone())?,
        };
        project.authorize(&recent.dir)?;
        if recent.id.trim().is_empty()
            || project.info()?["id"].as_str() != Some(recent.id.as_str())
            || recent.matches(&project)? != RecentMatch::Verified
        {
            return Err("The folder no longer matches this project.".into());
        }
        Ok(project)
    };
    let project = open()?;
    current_document()?;
    if !approve(&project.path)? {
        return Ok(None);
    }
    let current = open()?;
    if !project.root.same_directory(&current.root)? {
        return Err("The project folder changed during confirmation.".into());
    }
    current_document()?;
    Ok(Some(recent.id.clone()))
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

#[cfg(target_os = "macos")]
fn confirm_finder_reveal(
    show_dialog: impl FnOnce(MessageDialogButtons) -> MessageDialogResult,
) -> bool {
    const SHOW: &str = "Show in Finder";
    // The dialog plugin maps generic cancellation to the second custom label.
    let result = show_dialog(MessageDialogButtons::OkCancelCustom(
        SHOW.into(),
        "Cancel".into(),
    ));
    matches!(result, MessageDialogResult::Custom(label) if label == SHOW)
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

fn confirm_write(
    window: &Window,
    project: &Project,
    action: &str,
    closing: &CloseControl,
) -> Result<()> {
    if project.draft {
        return Ok(());
    }
    let text = format!("{action}\n\n{}", project.path.display());
    let _consent = ProjectWriteConsent::begin(closing);
    if !confirm(window, "Write project files?", text, "Write Changes") {
        return Err("Writing the project was declined.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn save_picker_accepts_only_the_system_tmp_alias() -> Result<()> {
        let scratch = tempfile::tempdir_in("/private/tmp")?;
        let root = scratch.path();
        let original = root.join("Original");
        std::fs::create_dir(&original)?;
        let source = b"export default () => null;";
        std::fs::write(original.join("index.ts"), source)?;
        let project = Project::open(original.clone())?;
        let alias_root = Path::new("/tmp").join(root.file_name().unwrap());
        let target = macos_save_picker_path(alias_root.join("Copy"))?;
        assert_eq!(target, root.join("Copy"));
        assert!(Folder::open(&alias_root).is_err());
        let parent = Destination::open_parent(&original, &target)?;
        project.save_as(&target, &parent)?;
        let reopened = Project::open(target)?;
        assert_eq!(reopened.info()?["id"], project.info()?["id"]);
        assert_eq!(std::fs::read(reopened.path.join("index.ts"))?, source);
        assert_eq!(std::fs::read(original.join("index.ts"))?, source);

        let lookalike = PathBuf::from("/tmp-lookalike/Copy");
        assert_eq!(macos_save_picker_path(lookalike.clone())?, lookalike);
        for suffix in ["../Copy", "./Copy", "nested//Copy"] {
            assert!(macos_save_picker_path(alias_root.join(suffix)).is_err());
        }
        assert!(macos_save_picker_path(PathBuf::from("/tmp//Copy")).is_err());

        std::fs::create_dir(root.join("nested"))?;
        std::os::unix::fs::symlink(root, root.join("nested/link"))?;
        std::os::unix::fs::symlink(root.join("missing"), root.join("dangling"))?;
        for suffix in ["nested/link/Copy", "dangling", "Original/Copy"] {
            let target = macos_save_picker_path(alias_root.join(suffix))?;
            assert!(Destination::open_parent(&original, &target).is_err());
        }

        let target = macos_save_picker_path(alias_root.join("nested/Copy"))?;
        let parent = Destination::open_parent(&original, &target)?;
        std::fs::rename(root.join("nested"), root.join("old-parent"))?;
        std::fs::create_dir(root.join("nested"))?;
        assert!(project.save_as(&target, &parent).is_err());
        assert!(!target.exists());
        assert!(!root.join("old-parent/Copy").exists());
        Ok(())
    }

    #[test]
    fn save_grant_matches_project_target_and_action_once() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let original = root.join("Original");
        let target = root.join("Copy");
        for (dir, requested_target, moving) in [
            (root.join("Wrong project"), target.clone(), false),
            (original.clone(), target.with_extension("project"), false),
            (original.clone(), target.clone(), true),
            (original.clone(), target.clone(), false),
        ] {
            let mut grant = Some(Destination {
                dir: original.clone(),
                target: target.clone(),
                parent: Destination::open_parent(&original, &target)?,
                action: SaveAction::Save,
                recovery_name: None,
            });
            let matches = dir == original && requested_target == target && !moving;
            let request = Save {
                dir,
                target: requested_target,
            };
            assert_eq!(
                Destination::take(&mut grant, &request, moving).is_ok(),
                matches
            );
            assert!(Destination::take(&mut grant, &request, moving).is_err());
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finder_confirmation_does_not_block_dapi_scope() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        std::fs::write(dir.join("index.ts"), "export default () => null;")?;
        let project = Project::open(dir.clone())?;
        let host = Host::start_worker(None, dir.clone())?;
        let generation = uuid::Uuid::new_v4();
        *host.dapi_generation.lock().unwrap() = Some(generation);
        let (entered, confirming) = mpsc::sync_channel(1);
        let (approve, approval) = mpsc::sync_channel(1);

        assert!(
            host.queue
                .try_send(Work::FinderQueueTest(Box::new(move |drops, active| {
                    *active = Some(project);
                    drops
                        .spawn(move || {
                            let _ = entered.send(());
                            let _ = approval.recv_timeout(Duration::from_secs(10));
                        })
                        .unwrap();
                })))
                .is_ok()
        );
        confirming.recv_timeout(Duration::from_secs(3))?;
        let scope = tauri::async_runtime::block_on(host.dapi_scope());
        let _ = approve.send(());
        let _ = host.queue.try_send(Work::Stop);
        assert_eq!(scope?, (Some(generation), Some(dir)));
        Ok(())
    }

    #[test]
    fn audio_tools_have_the_export_renderer_timeout() {
        for tool in ["listen", "transcribe", "export"] {
            assert_eq!(dapi_timeout(tool), Duration::from_secs(180));
        }
        for tool in ["probe", "report"] {
            assert_eq!(dapi_timeout(tool), Duration::from_secs(30));
        }
    }

    #[test]
    fn save_picker_uses_only_absolute_starting_directory_hints() -> Result<()> {
        let remembered = std::env::temp_dir().join("previous orbital saves");
        for (hint, expected) in [
            (json!(&remembered), Some(remembered.as_path())),
            (json!("relative/saves"), None),
            (Value::Null, None),
        ] {
            let request: PickSave = parse(json!({
                "dir": "/projects/current", "name": "Untitled", "action": "save", "startIn": hint
            }))?;
            assert_eq!(request.starting_directory(), expected);
        }
        Ok(())
    }

    #[test]
    fn move_keeps_the_original_while_paid_work_is_pending() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let original = root.join("Original");
        let target = root.join("Moved");
        std::fs::create_dir(&original)?;
        let source = b"export default () => null;";
        std::fs::write(original.join("index.ts"), source)?;
        let mut project = Project::open(original.clone())?;
        let destination = Destination {
            dir: original.clone(),
            target: target.clone(),
            parent: Folder::open(&root)?,
            action: SaveAction::Move,
            recovery_name: None,
        };

        assert!(destination.move_project(&mut project, true).is_err());
        assert_eq!(std::fs::read(original.join("index.ts"))?, source);
        assert!(!target.exists());
        assert!(!project.write_failed);

        let original_id = project.info()?["id"].clone();
        let moved = destination.move_project(&mut project, false)?;
        assert_eq!(moved.info()?["id"], original_id);
        assert_eq!(std::fs::read(target.join("index.ts"))?, source);
        assert!(!original.exists());
        Ok(())
    }

    #[test]
    fn locate_recovers_a_legacy_project_after_an_interrupted_move() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let previous = root.join("Previous");
        let selected = root.join("Selected");
        std::fs::create_dir(&previous)?;
        std::fs::write(previous.join("index.ts"), "export default () => null;")?;
        let original = Project::open(previous.clone())?.info()?;
        let id = original["id"].as_str().unwrap().to_owned();
        let recent = RecentProject {
            dir: previous.clone(),
            id,
            legacy_identity: None,
        };
        // Stop after the exclusive rename, before Move can write the package or rekey Recent.
        let parent = Folder::open(&root)?;
        parent.publish_new(Path::new("Previous"), &parent, Path::new("Selected"))?;
        assert!(!previous.exists());
        assert!(!selected.join("package.json").exists());
        if let Some(identity) = original["legacyIdentity"].as_str() {
            let recent = RecentProject {
                dir: previous.clone(),
                id: recent.id.clone(),
                legacy_identity: Some(identity.to_owned()),
            };
            let mut project = Project::open(selected.clone())?;
            assert!(recent.locate(&mut project, |_, _| panic!("verified folder"))?);
            assert_eq!(project.recent_from, Some(previous.clone()));
        }
        let mut project = Project::open(selected.clone())?;
        assert!(!recent.locate(&mut project, |old, new| {
            assert_eq!((old, new), (previous.as_path(), selected.as_path()));
            false
        })?);
        assert!(project.recent_from.is_none());
        assert!(recent.locate(&mut project, |_, _| true)?);
        assert_eq!(project.recent_from, Some(previous));

        let known_identity = RecentProject {
            legacy_identity: Some("different-folder".into()),
            ..recent
        };
        let mut project = Project::open(selected.clone())?;
        assert!(
            known_identity
                .locate(&mut project, |_, _| panic!("known mismatch"))
                .is_err()
        );
        assert!(project.recent_from.is_none());
        std::fs::write(
            selected.join("package.json"),
            r#"{"projectId":"another-project"}"#,
        )?;
        let mut project = Project::open(selected)?;
        let recent = RecentProject {
            legacy_identity: None,
            ..known_identity
        };
        assert!(
            recent
                .locate(&mut project, |_, _| panic!("persisted ID mismatch"))
                .is_err()
        );
        assert!(project.recent_from.is_none());
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn external_links_require_absolute_http_urls_without_credentials() -> Result<()> {
        for url in [
            "http://localhost:8080/",
            "https://example.test/path?next=%2Fproject#section",
        ] {
            assert_eq!(external_url(json!({"url": url}))?.as_str(), url);
        }
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "mailto:owner@example.test",
            "-a Calculator",
            "//example.test",
            "https:example.test",
            "https:///example.test",
            "https://",
            "https://user@example.test",
            "https://user:pass@example.test",
            "https://@example.test",
            "https://example.test\\@other.test",
            "https://exa\tmple.test",
            "https://example.test/\u{0000}",
            "https://example.test/\u{0085}",
            " https://example.test",
        ] {
            assert!(external_url(json!({"url": url})).is_err(), "{url:?}");
        }
        for data in [
            Value::Null,
            json!({}),
            json!({"url": 1}),
            json!({"url": "https://example.test", "args": ["-a"]}),
        ] {
            assert!(external_url(data).is_err());
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_close_waits_for_helper_and_checkpoint_and_move_excludes_submission() -> Result<()> {
        let activity = Activity::default();
        let closing = Closing::default();
        activity.reserve(&closing, false)?; // A blocked helper process.
        activity.reserve(&closing, false)?; // A paid request awaiting checkpoint durability.
        assert!(activity.reserve(&closing, true).is_err());
        closing.state.lock().unwrap().attempt = Some(CloseAttempt {
            id: uuid::Uuid::new_v4(),
            deadline: CloseDeadline::Preparing,
            answered: None,
        });
        assert!(activity.reserve(&closing, false).is_err());
        std::thread::scope(|scope| {
            let (drained, done) = mpsc::sync_channel(1);
            let waiting = &activity;
            scope.spawn(move || {
                waiting.drain();
                drained.send(()).unwrap();
            });
            let both_active = done.recv_timeout(Duration::from_millis(25));
            activity.release();
            let one_active = done.recv_timeout(Duration::from_millis(25));
            activity.release();
            assert_eq!(both_active, Err(mpsc::RecvTimeoutError::Timeout));
            assert_eq!(one_active, Err(mpsc::RecvTimeoutError::Timeout));
            assert_eq!(done.recv_timeout(Duration::from_secs(2)), Ok(()));
        });
        assert!(activity.reserve(&closing, false).is_err());
        closing.state.lock().unwrap().attempt = None;
        activity.reserve(&closing, true)?;
        assert!(activity.reserve(&closing, false).is_err());
        activity.release();
        activity.reserve(&closing, false)?;
        activity.release();
        Ok(())
    }

    #[test]
    fn close_accepts_only_the_current_attempt_and_its_first_reply() {
        let now = Instant::now();
        let id = uuid::Uuid::new_v4();
        let mut attempt = CloseAttempt {
            id,
            deadline: CloseDeadline::Waiting(now + CLOSE_RESPONSE_TIMEOUT),
            answered: None,
        };
        assert!(!attempt.answer(uuid::Uuid::new_v4(), true, now));
        assert_eq!(attempt.answered, None);
        assert!(attempt.answer(id, false, now));
        assert!(!attempt.answer(id, true, now));
        assert_eq!(attempt.answered, Some(false));
    }

    #[test]
    fn quit_progress_extends_one_attempt_for_a_ten_minute_drain() {
        let start = Instant::now();
        let id = uuid::Uuid::new_v4();
        let mut attempt = CloseAttempt {
            id,
            deadline: CloseDeadline::Waiting(start + CLOSE_RESPONSE_TIMEOUT),
            answered: None,
        };
        for seconds in (5..=600).step_by(5) {
            let now = start + Duration::from_secs(seconds);
            assert!(attempt.awaiting(id, now));
            attempt.progress(id, now);
        }
        let expires = start + Duration::from_secs(620);
        attempt.progress(uuid::Uuid::new_v4(), expires - Duration::from_secs(1));
        attempt.progress(id, expires);
        assert!(matches!(attempt.deadline, CloseDeadline::Waiting(end) if end == expires));
        assert!(!attempt.awaiting(id, expires));
    }

    #[test]
    fn close_timeout_allows_retry_and_ignores_late_approval() {
        let now = Instant::now();
        let id = uuid::Uuid::new_v4();
        let mut pending = Some(CloseAttempt {
            id,
            deadline: CloseDeadline::Waiting(now),
            answered: None,
        });
        assert!(!pending.as_mut().unwrap().answer(id, true, now));
        assert_eq!(CloseAttempt::finish(&mut pending, id), Some(None));
        assert!(pending.is_none());

        let retry = uuid::Uuid::new_v4();
        pending = Some(CloseAttempt {
            id: retry,
            deadline: CloseDeadline::Waiting(now + CLOSE_RESPONSE_TIMEOUT),
            answered: None,
        });
        assert_eq!(CloseAttempt::finish(&mut pending, id), None);
        let attempt = pending.as_mut().unwrap();
        assert!(!attempt.answer(id, true, now));
        assert!(attempt.answer(retry, true, now));
        assert_eq!(CloseAttempt::finish(&mut pending, retry), Some(Some(true)));
    }

    #[test]
    fn project_write_consent_gives_quit_a_fresh_budget_in_both_timing_orders() {
        let start = Instant::now();
        let dismissed = start + CLOSE_RESPONSE_TIMEOUT * 2;
        let expires = dismissed + CLOSE_RESPONSE_TIMEOUT;
        for prompt_first in [true, false] {
            for ready in [true, false] {
                let mut state = CloseState::default();
                if prompt_first {
                    state.begin_consent(start);
                }
                let id = uuid::Uuid::new_v4();
                state.attempt = Some(CloseAttempt {
                    id,
                    deadline: CloseDeadline::Preparing,
                    answered: None,
                });
                state.arm(id, start);
                if !prompt_first {
                    state.begin_consent(start + Duration::from_secs(1));
                }
                let attempt = state.attempt.as_mut().unwrap();
                attempt.progress(id, dismissed);
                assert!(matches!(attempt.deadline, CloseDeadline::Paused));
                assert!(!attempt.answer(id, true, dismissed));

                state.end_consent(dismissed);
                let attempt = state.attempt.as_mut().unwrap();
                assert!(matches!(attempt.deadline, CloseDeadline::Waiting(end) if end == expires));
                assert!(!attempt.awaiting(id, expires));
                assert!(attempt.answer(id, ready, expires - Duration::from_secs(1)));
                assert_eq!(
                    CloseAttempt::finish(&mut state.attempt, id),
                    Some(Some(ready))
                );
                assert_eq!(state.attempt.is_some(), ready);
            }
        }
    }

    #[test]
    fn project_write_consent_does_not_rearm_an_expired_or_preparing_attempt() {
        let start = Instant::now();
        let expires = start + CLOSE_RESPONSE_TIMEOUT;
        let id = uuid::Uuid::new_v4();
        let mut state = CloseState {
            attempt: Some(CloseAttempt {
                id,
                deadline: CloseDeadline::Preparing,
                answered: None,
            }),
            ..CloseState::default()
        };
        state.begin_consent(start);
        state.end_consent(start);
        assert!(matches!(
            state.attempt.as_ref().unwrap().deadline,
            CloseDeadline::Preparing
        ));

        state.arm(id, start);
        state.begin_consent(expires);
        state.end_consent(expires + Duration::from_secs(1));
        assert!(!state.attempt.as_mut().unwrap().answer(id, true, expires));
        assert_eq!(CloseAttempt::finish(&mut state.attempt, id), Some(None));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn external_editor_accepts_project_roots_only() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let path = state.project.as_ref().unwrap().path.clone();
        let assets = path.join("assets");
        std::fs::create_dir(&assets)?;
        assert_eq!(
            state.shell_path(path.clone(), false, |_| panic!("active project"))?,
            path
        );
        assert!(
            state
                .shell_path(assets, false, |_| panic!("nested folder"))
                .is_err()
        );
        assert!(
            state
                .shell_path(root, false, |_| panic!("unrelated folder"))
                .is_err()
        );
        state.project = None;
        assert!(state.shell_path(path.clone(), false, |_| false).is_err());
        assert_eq!(
            state.shell_path(path.clone(), false, |dir| dir == path)?,
            path
        );
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finder_reveals_only_scoped_active_paths_without_confirmation() -> Result<()> {
        use std::{fs, os::unix::fs::symlink};

        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let state = draft_session(&root)?;
        let dir = &state.project.as_ref().unwrap().path;
        let assets = dir.join("assets");
        fs::create_dir(&assets)?;
        let file = assets.join("-R sample.mov");
        fs::write(&file, b"fixture")?;
        let outside = root.join("outside");
        fs::create_dir(&outside)?;
        fs::write(outside.join("file"), b"fixture")?;
        symlink(&outside, dir.join("escape"))?;
        symlink(outside.join("file"), assets.join("outside-link"))?;
        symlink(&file, assets.join("inside-link"))?;
        fs::hard_link(outside.join("file"), assets.join("hard-link"))?;
        let hidden = dir.join(".hidden");
        fs::write(&hidden, b"fixture")?;

        let reveal = |data| state.reveal_path(data, |_| panic!("unexpected Finder prompt"));
        for path in [dir, &assets, &file] {
            assert_eq!(reveal(json!({"path": path}))?, *path);
        }
        for path in [
            outside.join("file"),
            dir.join("escape/file"),
            dir.join("assets/../index.tsx"),
            assets.join("outside-link"),
            assets.join("inside-link"),
            assets.join("hard-link"),
            assets.join("missing"),
            hidden,
        ] {
            assert!(reveal(json!({"path": path})).is_err(), "{path:?}");
        }
        for data in [
            json!({}),
            json!({"path": 1}),
            json!({"path": "-a"}),
            json!({"path": dir, "args": ["-a"]}),
        ] {
            assert!(reveal(data).is_err());
        }
        let moved = root.join("moved-active");
        fs::rename(dir, &moved)?;
        fs::create_dir(dir)?;
        assert!(reveal(json!({"path": dir})).is_err());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn chat_history_confirmation_and_rpc_leave_dapi_scope_responsive() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let data = scratch.path().canonicalize()?;
        let project = Project::create(&data)?;
        let dir = project.path.clone();
        let host = Host::start_worker(None, data)?;
        let generation = uuid::Uuid::new_v4();
        *host.dapi_generation.lock().unwrap() = Some(generation);
        let (phase, entered) = mpsc::sync_channel(1);
        let (advance, resume) = mpsc::sync_channel(1);
        let (started, pending) = mpsc::sync_channel(1);

        assert!(
            host.queue
                .try_send(Work::ChatHistoryQueueTest(Box::new(
                    move |closing, active| {
                        *active = Some(project);
                        let job = ChatHistoryClear::spawn(closing, move |clear| {
                            for step in ["confirmation", "RPC"] {
                                phase.send(step)?;
                                resume.recv_timeout(Duration::from_secs(10))?;
                            }
                            clear.check_running()?;
                            Ok(Value::Null)
                        });
                        assert!(started.send(job).is_ok());
                    }
                )))
                .is_ok()
        );
        let job = pending.recv_timeout(Duration::from_secs(3))??;
        for step in ["confirmation", "RPC"] {
            assert_eq!(entered.recv_timeout(Duration::from_secs(3))?, step);
            assert_eq!(
                tauri::async_runtime::block_on(host.dapi_scope())?,
                (Some(generation), Some(dir.clone()))
            );
            assert!(ChatHistoryClear::spawn(&host.closing, |_| panic!("duplicate clear")).is_err());
            if step == "RPC" {
                host.stop();
            }
            advance.send(())?;
        }
        let error = tauri::async_runtime::block_on(job)?.unwrap_err();
        assert_eq!(error.to_string(), "The desktop is closing.");
        assert!(!host.closing.state.lock().unwrap().clearing_chat_history);
        assert!(ChatHistoryClear::spawn(&host.closing, |_| panic!("clear after stop")).is_err());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn chat_history_confirmation_binds_the_project_and_folder() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let data = scratch.path().canonicalize()?;
        let project = Project::create(&data)?;
        let info = project.info()?;
        let mut recent = RecentProject {
            dir: project.path.clone(),
            id: info["id"].as_str().unwrap().into(),
            legacy_identity: None,
        };
        assert_eq!(
            confirmed_chat_history_target(
                &data,
                &recent,
                || Ok(()),
                |path| {
                    assert_eq!(path, project.path);
                    Ok(false)
                }
            )?,
            None
        );
        assert_eq!(
            confirmed_chat_history_target(&data, &recent, || Ok(()), |_| Ok(true))?,
            Some(recent.id.clone())
        );
        let mut active = DocumentAdmission::default();
        let token = Document::default().token();
        active.publish(0, token);
        let admission = Mutex::new(active);
        let current_document = || admission.lock().unwrap().check_chat_history(token, 0);
        let error = confirmed_chat_history_target(&data, &recent, current_document, |_| {
            admission.lock().unwrap().cancel_chat_history();
            Ok(true)
        })
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "The desktop document is no longer active."
        );
        assert!(
            confirmed_chat_history_target(&data, &recent, current_document, |_| {
                panic!("stale document prompted")
            })
            .is_err()
        );
        let id = std::mem::replace(&mut recent.id, "different-project".into());
        assert!(
            confirmed_chat_history_target(
                &data,
                &recent,
                || Ok(()),
                |_| panic!("stale project prompted")
            )
            .is_err()
        );
        recent.id = id;
        let replacement = data.join("replacement");
        assert!(
            confirmed_chat_history_target(
                &data,
                &recent,
                || Ok(()),
                |path| {
                    let old = data.join("moved");
                    std::fs::rename(path, &old).unwrap();
                    std::fs::create_dir(&replacement).unwrap();
                    for entry in std::fs::read_dir(&old).unwrap() {
                        let entry = entry.unwrap();
                        if entry.file_type().unwrap().is_file() {
                            std::fs::copy(entry.path(), replacement.join(entry.file_name()))
                                .unwrap();
                        }
                    }
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&replacement, std::fs::Permissions::from_mode(0o700))
                        .unwrap();
                    std::fs::rename(&replacement, path).unwrap();
                    Ok(true)
                }
            )
            .is_err()
        );
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finder_confirmation_requires_the_affirmative_button() {
        let respond = |response: fn(String, String) -> MessageDialogResult| {
            confirm_finder_reveal(|buttons| {
                let MessageDialogButtons::OkCancelCustom(show, cancel) = buttons else {
                    panic!("expected custom affirmative and cancel buttons");
                };
                assert_eq!(show, "Show in Finder");
                assert_eq!(cancel, "Cancel");
                response(show, cancel)
            })
        };
        assert!(respond(|show, _| MessageDialogResult::Custom(show)));
        assert!(!respond(|_, cancel| MessageDialogResult::Custom(cancel)));
        assert!(!respond(|_, _| MessageDialogResult::Cancel));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn cold_dashboard_finder_requires_confirmation_of_each_exact_project_root() -> Result<()> {
        use std::{fs, os::unix::fs::symlink};

        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let draft = state.project.take().unwrap().path;
        let project = root.join("Local Project");
        fs::create_dir(&project)?;
        fs::write(project.join("index.tsx"), "export default () => null;")?;
        let plain = project.join("plain");
        fs::create_dir(&plain)?;
        let alias = root.join("alias");
        symlink(&project, &alias)?;

        for path in [&project, &draft] {
            assert!(state.reveal_path(json!({"path": path}), |_| false).is_err());
            assert_eq!(
                state.reveal_path(json!({"path": path}), |prompt| prompt == path)?,
                *path
            );
            assert!(state.reveal_path(json!({"path": path}), |_| false).is_err());
        }
        for path in [plain.join(".."), plain, project.join("index.tsx"), alias] {
            assert!(
                state
                    .reveal_path(json!({"path": path}), |_| panic!("invalid Finder prompt"))
                    .is_err(),
                "{path:?}"
            );
        }
        let moved = root.join("moved");
        assert!(
            state
                .reveal_path(json!({"path": project}), |prompt| {
                    fs::rename(prompt, &moved).unwrap();
                    fs::create_dir(prompt).unwrap();
                    fs::copy(moved.join("index.tsx"), prompt.join("index.tsx")).unwrap();
                    true
                })
                .is_err()
        );
        assert!(state.project.is_none());
        Ok(())
    }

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
        for invalid in [
            request(".preview.png", 1),
            request(&name, 0),
            request(&name, 2),
            request(&format!("image-{job}-2.mov"), 1),
        ] {
            assert!(
                state
                    .import_open(invalid, None, |_| panic!("invalid paid import prompted"))
                    .is_err()
            );
        }
        assert!(
            state
                .import_open(request(&name, 1), None, |_| panic!(
                    "unauthorized paid import prompted"
                ))
                .is_err()
        );
        let upload = |state: &mut Session, bytes: &[u8], expected: &[u8]| -> Result<uuid::Uuid> {
            let transfer = PaidTransfer {
                project_dir: dir.clone(),
                project_id: pid.clone(),
                job_id: job,
                files: vec![
                    PaidFile {
                        name: format!("image-{job}-1.png"),
                        size: 3,
                        digest: STANDARD.encode(Sha256::digest(expected)),
                    },
                    PaidFile {
                        name: name.clone(),
                        size: 3,
                        digest: STANDARD.encode(Sha256::digest(expected)),
                    },
                ],
            };
            let opened = state.import_open(request(&name, 1), Some(&transfer), |_| true)?;
            let id = serde_json::from_value(opened["id"].clone())?;
            state.import_chunk(ImportChunk {
                id,
                base64: STANDARD.encode(bytes),
            })?;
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
        assert_eq!(
            state.import_close(different).unwrap_err().to_string(),
            PAID_IMPORT_CONFLICT
        );
        assert_eq!(std::fs::read(&path)?, b"one");
        assert_eq!(std::fs::read_dir(path.parent().unwrap())?.count(), 1);

        std::fs::remove_file(&path)?;
        std::fs::write(&path, b"one")?; // Matching bytes without the native import marker.
        let unmarked = upload(&mut state, b"one", b"one")?;
        assert_eq!(
            state.import_close(unmarked).unwrap_err().to_string(),
            PAID_IMPORT_CONFLICT
        );
        assert_eq!(std::fs::read(&path)?, b"one");
        assert_eq!(std::fs::read_dir(path.parent().unwrap())?.count(), 1);
        Ok(())
    }

    pub(super) fn draft_session(root: &Path) -> Result<Session> {
        Ok(Session {
            data: root.to_path_buf(),
            analytics: analytics::Consent::start(root.to_path_buf()),
            project: Some(Project::create(root)?),
            save: None,
            watch: None,
            transfer: None,
            imports: BTreeMap::new(),
            asset_writes: BTreeMap::new(),
            #[cfg(target_os = "macos")]
            exports: export_save::Exports::default(),
            closing: Closing::default(),
            #[cfg(target_os = "macos")]
            activity: Activity::default(),
        })
    }

    fn open_asset_write(
        state: &mut Session,
        dir: &Path,
        path: &str,
        size: u64,
    ) -> Result<uuid::Uuid> {
        let opened = state.asset_write_open(AssetWriteOpen {
            dir: dir.to_path_buf(),
            path: path.into(),
            size,
        })?;
        parse::<TransferChunk>(opened).map(|reply| reply.id)
    }

    fn asset_bytes(state: &mut Session, id: uuid::Uuid, bytes: &[u8]) -> Result<Value> {
        state.asset_write_chunk(ImportChunk {
            id,
            base64: STANDARD.encode(bytes),
        })
    }

    #[test]
    fn asset_write_roundtrips_nested_binary_and_cache_and_replaces_atomically() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let dir = state.project.as_ref().unwrap().path.clone();
        let relative = "assets/masks/Tracking.mask";
        let path = dir.join(relative);
        let first = vec![0x80; CHUNK_SIZE];
        let last = [0, 1, 0xff];
        let id = open_asset_write(
            &mut state,
            &dir,
            relative,
            (first.len() + last.len()) as u64,
        )?;
        asset_bytes(&mut state, id, &first)?;
        assert!(!path.exists());
        assert!(state.switch_ready().is_err());
        asset_bytes(&mut state, id, &last)?;
        state.asset_write_close(id)?;
        assert_eq!(std::fs::read(&path)?, [first.as_slice(), &last].concat());
        let id = open_asset_write(&mut state, &dir, relative, 2)?;
        asset_bytes(&mut state, id, &[0, 0xff])?;
        assert_eq!(
            std::fs::metadata(&path)?.len(),
            (first.len() + last.len()) as u64
        );
        state.asset_write_close(id)?;
        assert_eq!(std::fs::read(&path)?, [0, 0xff]);
        let id = open_asset_write(&mut state, &dir, "cache/peaks/test.u8", 0)?;
        state.asset_write_close(id)?;
        let cache = dir.join("cache/peaks/test.u8");
        let opened = state.transfer(TransferRequest {
            selector: "#__electron-file-import-input__".into(),
            absolute_path: cache.clone(),
        })?;
        assert_eq!(opened["name"], "test.u8");
        assert_eq!(std::fs::metadata(cache)?.len(), 0);
        state.switch_ready()?;
        Ok(())
    }

    #[test]
    fn asset_write_denies_other_projects_traversal_source_and_links() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let dir = state.project.as_ref().unwrap().path.clone();
        let outside = root.join("outside");
        std::fs::create_dir(&outside)?;
        std::fs::write(outside.join("keep.png"), b"keep")?;
        let assets = dir.join("assets");
        std::fs::create_dir_all(&assets)?;
        std::os::unix::fs::symlink(&outside, assets.join("linked"))?;
        std::os::unix::fs::symlink(outside.join("keep.png"), assets.join("symlink.png"))?;
        std::fs::hard_link(outside.join("keep.png"), assets.join("hardlink.png"))?;
        let paid = format!("assets/image-{}-2.png", uuid::Uuid::new_v4());
        for path in [
            "/tmp/outside.png",
            "other/photo.png",
            "assets/../escape.png",
            "assets//bad.png",
            "assets/.hidden/photo.png",
            "assets/node_modules/x.png",
            "assets/source.ts",
            "assets/source.tsx",
            "assets/package.json",
            "assets/linked/keep.png",
            "assets/symlink.png",
            "assets/hardlink.png",
            "cache/peaks/wrong.js",
            "cache/other/file.u8",
            &paid,
        ] {
            assert!(
                open_asset_write(&mut state, &dir, path, 1).is_err(),
                "{path}"
            );
        }
        assert!(open_asset_write(&mut state, &outside, "assets/photo.png", 1).is_err());
        assert!(state.asset_writes.is_empty());
        assert_eq!(std::fs::read(outside.join("keep.png"))?, b"keep");
        Ok(())
    }

    #[test]
    fn asset_write_cleans_abort_and_partial_failures_without_replacing_destination() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let mut state = draft_session(&root)?;
        let dir = state.project.as_ref().unwrap().path.clone();
        let relative = "assets/output.png";
        let path = dir.join(relative);
        std::fs::create_dir_all(path.parent().unwrap())?;
        std::fs::write(&path, b"original")?;
        let id = open_asset_write(&mut state, &dir, relative, 4)?;
        asset_bytes(&mut state, id, b"new")?;
        state.asset_write_abort(id)?;
        state.asset_write_abort(id)?;
        let id = open_asset_write(&mut state, &dir, relative, 4)?;
        asset_bytes(&mut state, id, b"new")?;
        assert!(state.asset_write_close(id).is_err());
        let id = open_asset_write(&mut state, &dir, relative, 4)?;
        asset_bytes(&mut state, id, b"new")?;
        assert!(asset_bytes(&mut state, id, b"too long").is_err());
        assert!(state.asset_writes.is_empty());
        assert_eq!(std::fs::read(&path)?, b"original");
        assert_eq!(std::fs::read_dir(path.parent().unwrap())?.count(), 1);
        let id = open_asset_write(&mut state, &dir, "assets/race.png", 1)?;
        asset_bytes(&mut state, id, b"x")?;
        std::fs::write(dir.join("assets/race.png"), b"collision")?;
        assert!(state.asset_write_close(id).is_err());
        assert_eq!(std::fs::read(dir.join("assets/race.png"))?, b"collision");
        let id = open_asset_write(&mut state, &dir, relative, 1)?;
        asset_bytes(&mut state, id, b"x")?;
        let moved = dir.join("moved");
        std::fs::rename(dir.join("assets"), &moved)?;
        std::os::unix::fs::symlink(&moved, dir.join("assets"))?;
        assert!(state.asset_write_close(id).is_err());
        assert_eq!(std::fs::read(moved.join("output.png"))?, b"original");
        assert_eq!(std::fs::read_dir(moved)?.count(), 2);
        state.switch_ready()?;
        Ok(())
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
        state.save = Some(Destination {
            dir: a.clone(),
            target: root.join("save"),
            parent: Folder::open(&root)?,
            action: SaveAction::Save,
            recovery_name: None,
        });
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
            analytics: analytics::Consent::start(path.clone()),
            project: Some(draft),
            save: None,
            watch: None,
            transfer: None,
            imports: BTreeMap::new(),
            asset_writes: BTreeMap::new(),
            #[cfg(target_os = "macos")]
            exports: export_save::Exports::default(),
            closing: Closing::default(),
            #[cfg(target_os = "macos")]
            activity: Activity::default(),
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

        let absolute_path = state.project.as_ref().unwrap().path.join("media.bin");
        let reply = state.transfer(TransferRequest {
            selector: "#__electron-file-import-input__".into(),
            absolute_path: absolute_path.clone(),
        })?;
        let id = uuid::Uuid::parse_str(reply["id"].as_str().unwrap())?;
        assert_eq!(state.transfer_next(TransferChunk { id })?["done"], false);
        std::fs::write(absolute_path, b"truncated")?;
        let error = state.transfer_next(TransferChunk { id }).unwrap_err();
        assert!(error.to_string().contains("Project media changed"));
        assert!(state.transfer.is_none());
        Ok(())
    }
}

#[cfg(test)]
mod handoff_tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn updater_idle_includes_queued_and_rejected_work() {
        let (queue, worker) = WorkQueue::bounded(2, true);
        let update = queue.update.as_ref().unwrap();
        assert!(update.try_idle().is_some());
        assert!(queue.try_send(Work::WakeLoad).is_ok());
        assert!(queue.try_send(Work::WakeLoad).is_ok());
        assert!(queue.try_send(Work::WakeLoad).is_err());
        worker.recv().unwrap();
        assert!(update.try_idle().is_none());
        update.finished();
        assert!(update.try_idle().is_none());
        worker.recv().unwrap();
        update.finished();
        assert!(update.try_idle().is_some());
    }

    #[test]
    fn renderer_diagnostics_leave_the_last_project_queue_slot_for_save() {
        let navigation = Navigation::default();
        let logs = crate::diagnostics::Logs::default();
        let token = uuid::Uuid::new_v4();
        navigation.admission.lock().unwrap().publish(0, token);
        let (send, pending) = mpsc::sync_channel(32);
        let dispatch = |document, channel: &str, data| {
            let envelope = Envelope {
                document,
                request: Request {
                    id: "fixture".into(),
                    channel: channel.into(),
                    data,
                },
            };
            diagnostic_reply(&navigation, &logs, &envelope).unwrap_or_else(|| {
                send.try_send(envelope.request.channel).unwrap();
                Value::Null
            })
        };
        for _ in 0..31 {
            dispatch(Some(token), "file:write", Value::Null);
        }
        let diagnostic = json!({"level": "info", "event": "console", "message": "Ready"});
        for _ in 0..64 {
            assert_eq!(
                dispatch(Some(token), "diagnostics:log", diagnostic.clone())["ok"],
                true
            );
        }
        dispatch(Some(token), "projects:save", Value::Null);
        navigation.admission.lock().unwrap().invalidate();
        assert_eq!(
            dispatch(Some(token), "diagnostics:log", diagnostic)["ok"],
            false
        );
        assert_eq!(logs.all().as_array().unwrap().len(), 64);
        let queued: Vec<_> = pending.try_iter().collect();
        assert_eq!(queued.len(), 32);
        assert_eq!(queued.last().unwrap(), "projects:save");
    }

    #[test]
    fn latest_page_load_survives_a_full_work_queue() {
        let (queue, work) = WorkQueue::bounded(1, false);
        let loads = PageLoads(Mutex::new(None));
        queue.try_send(Work::DapiInvalidate).unwrap();

        loads.publish(&queue, "old");
        loads.publish(&queue, "latest");

        assert!(matches!(work.try_recv(), Ok(Work::DapiInvalidate)));
        assert_eq!(loads.take(), Some("latest"));
        assert_eq!(loads.take(), None);
        assert!(matches!(work.try_recv(), Err(mpsc::TryRecvError::Empty)));

        loads.publish(&queue, "idle");
        assert!(matches!(work.try_recv(), Ok(Work::WakeLoad)));
        assert_eq!(loads.take(), Some("idle"));
    }

    #[cfg(unix)]
    #[test]
    fn chat_history_navigation_policy_cancels_before_load_and_allows_retry() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let host = Host::start_worker(None, scratch.path().to_path_buf())?;
        let token = Document::default().token();
        let dapi = uuid::Uuid::new_v4();
        let admission = &host.navigation.admission;
        admission.lock().unwrap().publish(0, token);
        *host.dapi_generation.lock().unwrap() = Some(dapi);

        // A failed provisional reload and a same-origin frame may never signal Started.
        for _ in 0..2 {
            let queued = admission.lock().unwrap().clear_generation;
            host.navigation_allowed();
            let current = admission.lock().unwrap();
            assert!(current.check_chat_history(token, queued).is_err());
            assert!(
                current
                    .send_chat_history(token, queued, &mut || panic!("stale send"))
                    .is_none()
            );
            let retry = current.clear_generation;
            assert!(current.check_chat_history(token, retry).is_ok());
            assert_eq!(
                current
                    .send_chat_history(token, retry, &mut || Ok(1))
                    .unwrap()?,
                1
            );
            assert_eq!(host.dapi_generation(), Some(dapi));
        }

        host.navigation_allowed();
        host.loading();
        {
            let mut current = admission.lock().unwrap();
            let retry = current.clear_generation;
            let loaded = current.generation;
            let next = Document::default().token();
            assert!(current.check_chat_history(token, retry).is_err());
            current.publish(loaded, next);
            assert!(current.check_chat_history(token, retry).is_err());
            assert_eq!(
                current
                    .send_chat_history(next, retry, &mut || Ok(1))
                    .unwrap()?,
                1
            );
        }
        host.stop();
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn chat_history_rejects_stale_refresh_while_current_load_is_queued() {
        let (queue, work) = WorkQueue::bounded(1, false);
        let loads = PageLoads(Mutex::new(None));
        let mut admission = DocumentAdmission::default();
        let previous = Document::default().token();
        admission.publish(0, previous);

        let url = crate::app_url();
        loads.publish(&queue, (admission.invalidate(), url.clone()));
        let load_a = loads.take().unwrap();
        assert!(matches!(work.try_recv(), Ok(Work::WakeLoad)));
        loads.publish(&queue, (admission.invalidate(), url));
        let token_a = Document::default().token();
        admission.publish(load_a.0, token_a);
        for stale in [previous, token_a] {
            assert!(admission.check_chat_history(stale, 0).is_err());
            assert!(
                admission
                    .send_chat_history(stale, 0, &mut || panic!("stale send"))
                    .is_none()
            );
        }
        let load_b = loads.take().unwrap();
        assert_eq!(load_a.1, load_b.1);
        let token_b = Document::default().token();
        admission.publish(load_b.0, token_b);
        admission.publish(load_a.0, token_a);
        assert!(admission.check_chat_history(token_b, 0).is_ok());
        assert!(admission.check_chat_history(token_a, 0).is_err());
    }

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
        assert!(
            complete_dapi(
                &mut pending,
                b,
                Some(Path::new("/project-a")),
                json!({"id": id_b, "ok": true, "data": "A"}),
            )
            .is_err()
        );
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
