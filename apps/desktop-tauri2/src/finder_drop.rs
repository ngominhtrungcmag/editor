use super::{
    CHUNK_SIZE, Document, MAX_IMPORT_SIZE, Project, Window,
    clipboard::{MAX_FILES, Source, display_path},
    confirm, parse,
};
use crate::{
    projects::MEDIA_FOLDER,
    scoped_fs::{Folder, Result, mark_import},
};
use objc2_web_kit::WKWebView;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{Read, Write},
    os::unix::fs::FileExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Once},
    time::{Duration, Instant},
};
use tauri::{DragDropEvent, Emitter, Manager, WindowEvent};
use uuid::Uuid;

const ATTACHMENTS: &str = "finder-attachments";
const EXPIRED: &str = "The Finder drop is no longer active.";
const TTL: Duration = Duration::from_secs(60);

#[derive(Clone, PartialEq)]
struct Scope {
    document: Uuid,
    project: Option<PathBuf>,
}

impl Scope {
    fn new(document: &Document, project: Option<&Project>) -> Self {
        Self {
            document: document.token(),
            project: project.map(|project| project.path.clone()),
        }
    }
}

#[derive(Clone)]
struct Ticket {
    id: Uuid,
    scope: Scope,
    expires: Instant,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Target {
    Project,
    Chat,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: Uuid,
    target: Target,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cancellation {
    id: Uuid,
}

enum Phase {
    Offered(Vec<Media>),
    Approved(Target, Vec<Media>),
}

#[derive(Default)]
struct State {
    scope: Option<Scope>,
    ticket: Option<Ticket>,
    phase: Option<Phase>,
}

impl State {
    fn set_scope(&mut self, scope: Option<Scope>) {
        *self = Self {
            scope,
            ..Self::default()
        };
    }

    fn update_project(&mut self, scope: Scope) {
        if self.scope.as_ref().is_some_and(|current| {
            current.document == scope.document && current.project != scope.project
        }) {
            self.set_scope(Some(scope));
        }
    }

    fn offer(&mut self) -> Option<Ticket> {
        self.ticket = None;
        self.phase = None;
        let scope = self.scope.clone()?;
        let ticket = Ticket {
            id: Uuid::new_v4(),
            scope,
            expires: Instant::now() + TTL,
        };
        self.ticket = Some(ticket.clone());
        Some(ticket)
    }

    fn active(&self, id: Uuid, scope: &Scope) -> bool {
        self.ticket.as_ref().is_some_and(|ticket| {
            ticket.id == id && &ticket.scope == scope && Instant::now() < ticket.expires
        })
    }

    fn cancel_ticket(&mut self, id: Uuid, document: Option<Uuid>) {
        if self
            .ticket
            .as_ref()
            .is_some_and(|ticket| ticket.id == id && Some(ticket.scope.document) == document)
        {
            self.ticket = None;
            self.phase = None;
        }
    }

    fn take(&mut self, id: Uuid, scope: &Scope, channel: &str, target: Target) -> Result<Phase> {
        let matches = match (channel, &self.phase) {
            ("finder-drop:confirm", Some(Phase::Offered(_))) => true,
            ("finder-drop:copy", Some(Phase::Approved(approved, _))) => target == *approved,
            _ => false,
        };
        if !self.active(id, scope) || !matches {
            return Err(EXPIRED.into());
        }
        self.phase.take().ok_or_else(|| EXPIRED.into())
    }
}

pub(super) struct Drops {
    worker: Arc<tokio::sync::Semaphore>,
    listener: Once,
    state: Mutex<State>,
}

impl Default for Drops {
    fn default() -> Self {
        Self {
            worker: Arc::new(tokio::sync::Semaphore::new(1)),
            listener: Once::new(),
            state: Mutex::default(),
        }
    }
}

impl Drops {
    pub(super) fn spawn<T: Send + 'static>(
        &self,
        task: impl FnOnce() -> T + Send + 'static,
    ) -> Result<tauri::async_runtime::JoinHandle<T>> {
        let permit = self
            .worker
            .clone()
            .try_acquire_owned()
            .map_err(|_| "Another Finder drop is still finishing.")?;
        Ok(tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            task()
        }))
    }

    pub(super) fn set_scope(&self, document: &Document, project: Option<&Project>) {
        self.state
            .lock()
            .unwrap()
            .set_scope(Some(Scope::new(document, project)));
    }

    pub(super) fn update_project(&self, document: &Document, project: Option<&Project>) {
        self.state
            .lock()
            .unwrap()
            .update_project(Scope::new(document, project));
    }

    pub(super) fn invalidate(&self) {
        self.state.lock().unwrap().set_scope(None);
    }

    pub(super) fn cancel(&self) {
        let mut state = self.state.lock().unwrap();
        state.ticket = None;
        state.phase = None;
    }

    pub(super) fn cancel_ticket(&self, document: Option<Uuid>, data: Value) -> Result<Value> {
        let Cancellation { id } = parse(data)?;
        self.state.lock().unwrap().cancel_ticket(id, document);
        Ok(Value::Null)
    }

    pub(super) fn listen(self: &Arc<Self>, window: &Window) {
        self.listener.call_once(|| {
            let app = window.app_handle().clone();
            let drops = self.clone();
            window.on_window_event(move |event| {
                let WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) = event else {
                    return;
                };
                let Some(window) = app.get_webview_window("main").filter(local_window) else {
                    drops.invalidate();
                    return;
                };
                let Some(ticket) = drops.state.lock().unwrap().offer() else {
                    return;
                };
                // Capture identity at the native event. Content is read only after approval.
                let sources = inspect_media(paths).ok();
                let names = sources.as_ref().map(|sources| {
                    sources.iter().map(|media| media.name.clone()).collect::<Vec<_>>()
                });
                {
                    let mut state = drops.state.lock().unwrap();
                    if !state.active(ticket.id, &ticket.scope) {
                        return;
                    }
                    state.phase = sources.map(Phase::Offered);
                }
                let (x, y) = (position.x, position.y);
                let drops = drops.clone();
                let emit = window.clone();
                let _ =
                    window.with_webview(move |webview| {
                        // Wry's macOS drop coordinates are AppKit points.
                        let zoom = unsafe { (&*webview.inner().cast::<WKWebView>()).pageZoom() };
                        if let Some((x, y)) = css_position(x, y, zoom)
                            && drops.check(&emit, ticket.id, &ticket.scope).is_ok()
                        {
                            let _ = emit.emit_to("main", "main:event", json!({
                                "channel": "finder-drop:offer",
                                "data": { "document": ticket.scope.document, "id": ticket.id, "x": x, "y": y, "names": names },
                            }));
                        }
                    });
            });
        });
    }

    fn check(&self, window: &Window, id: Uuid, scope: &Scope) -> Result<()> {
        if !local_window(window) {
            self.invalidate();
            return Err(EXPIRED.into());
        }
        if !self.state.lock().unwrap().active(id, scope) {
            return Err(EXPIRED.into());
        }
        Ok(())
    }
}

fn local_window(window: &Window) -> bool {
    window.label() == "main" && window.url().is_ok_and(|url| crate::app_origin(&url))
}

fn css_position(x: f64, y: f64, zoom: f64) -> Option<(f64, f64)> {
    (x.is_finite() && y.is_finite() && zoom.is_finite() && zoom > 0.0).then(|| (x / zoom, y / zoom))
}

pub(super) struct Destination {
    scope: Scope,
    project_identity: Option<String>,
    data: PathBuf,
}

impl Destination {
    pub(super) fn new(
        document: &Document,
        project: Option<&Project>,
        data: PathBuf,
    ) -> Result<Self> {
        Ok(Self {
            scope: Scope::new(document, project),
            project_identity: project
                .map(|project| project.root.identity())
                .transpose()?
                .flatten(),
            data,
        })
    }

    pub(super) fn run(
        self,
        drops: &Drops,
        window: &Window,
        channel: &str,
        data: Value,
    ) -> Result<Value> {
        let Request { id, target } = parse(data)?;
        let scope = self.scope.clone();
        let active = || drops.check(window, id, &scope);
        active()?;
        let phase = drops
            .state
            .lock()
            .unwrap()
            .take(id, &scope, channel, target)?;
        match (channel, phase) {
            ("finder-drop:confirm", Phase::Offered(sources)) => {
                let directory = self.drop_directory(target)?;
                check_sources(&sources)?;
                let paths = sources
                    .iter()
                    .map(|media| display_path(&media.source.path))
                    .collect::<Vec<_>>()
                    .join("\n");
                active()?;
                let approved = confirm(
                    window,
                    "Import Finder files?",
                    format!(
                        "Copy these files:\n{paths}\n\nInto:\n{}",
                        display_path(&directory)
                    ),
                    "Import Files",
                );
                active()?;
                if !approved {
                    return Ok(json!(false));
                }
                self.drop_directory(target)?;
                check_sources(&sources)?;
                let mut state = drops.state.lock().unwrap();
                if !state.active(id, &scope) {
                    return Err(EXPIRED.into());
                }
                state.phase = Some(Phase::Approved(target, sources));
                Ok(json!(true))
            }
            ("finder-drop:copy", Phase::Approved(approved, sources)) if target == approved => {
                let directory = self.drop_directory(target)?;
                let parent = directory
                    .parent()
                    .ok_or("Invalid Finder drop destination.")?;
                let name = Path::new(
                    directory
                        .file_name()
                        .ok_or("Invalid Finder drop destination.")?,
                );
                active()?;
                let folder = match target {
                    Target::Project => {
                        let root = self.project_root()?;
                        if root.metadata(name)?.is_some() {
                            root.child(name)?
                        } else {
                            root.make_child(name)?
                        }
                    }
                    Target::Chat => {
                        let base = Folder::open(
                            parent.parent().ok_or("Invalid application data folder.")?,
                        )?;
                        let leaf = Path::new(
                            parent
                                .file_name()
                                .ok_or("Invalid application data folder.")?,
                        );
                        let root = if base.metadata(leaf)?.is_some() {
                            base.child(leaf)?
                        } else {
                            base.make_child(leaf)?
                        };
                        root.private_child(name)?
                    }
                };
                let check = || {
                    active()?;
                    self.drop_directory(target)?;
                    if !folder.same_directory(&Folder::open(&directory)?)? {
                        return Err("The Finder drop destination changed.".into());
                    }
                    Ok(())
                };
                copy_media(&folder, &directory, sources, target, check, || {
                    if drops.state.lock().unwrap().active(id, &scope) {
                        Ok(())
                    } else {
                        Err(EXPIRED.into())
                    }
                })
            }
            _ => Err(EXPIRED.into()),
        }
    }

    fn project_root(&self) -> Result<Folder> {
        let path = self.scope.project.as_ref().ok_or("Open a project first.")?;
        let root = Folder::open(path)?;
        if self.project_identity.is_none() || root.identity()? != self.project_identity {
            return Err("The Finder drop project changed.".into());
        }
        Ok(root)
    }

    fn drop_directory(&self, target: Target) -> Result<PathBuf> {
        match target {
            Target::Project => {
                self.project_root()?;
                Ok(self.scope.project.as_ref().unwrap().join(MEDIA_FOLDER))
            }
            Target::Chat => Ok(self.data.join(ATTACHMENTS)),
        }
    }
}

fn media_name(path: &Path) -> Result<String> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Invalid media filename.")?;
    if name.len() > 255
        || name.starts_with('.')
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err("Invalid media filename.".into());
    }
    Ok(name.to_owned())
}

struct Media {
    source: Source,
    name: String,
    extension: String,
}

fn inspect_media(paths: &[PathBuf]) -> Result<Vec<Media>> {
    if paths.is_empty() || paths.len() > MAX_FILES {
        return Err("Drop up to eight media files.".into());
    }
    let mut remaining = MAX_IMPORT_SIZE;
    paths.iter().map(|path| {
        let name = media_name(path)?;
        let extension = path.extension().and_then(|ext| ext.to_str()).unwrap_or_default().to_ascii_lowercase();
        let source = Source::inspect(path.clone()).map_err(|_| "Dropped media must be an accessible, nonempty regular file with no links, up to 2 GiB.")?;
        remaining = remaining.checked_sub(source.stat.st_size as u64)
            .ok_or("Dropped media exceeds the combined 2 GiB limit.")?;
        Ok(Media { source, name, extension })
    }).collect()
}

fn check_sources(sources: &[Media]) -> Result<()> {
    for media in sources {
        media
            .source
            .check_identity()
            .map_err(|_| "A dropped file changed or is unavailable.")?;
    }
    Ok(())
}

struct Staged<'a> {
    folder: &'a Folder,
    path: Option<PathBuf>,
    final_name: PathBuf,
    file: File,
    size: u64,
}

impl Drop for Staged<'_> {
    fn drop(&mut self) {
        if let Some(path) = &self.path {
            let _ = self.folder.unlink_file(path, &self.file);
        }
    }
}

fn copy_media(
    folder: &Folder,
    directory: &Path,
    sources: Vec<Media>,
    target: Target,
    check: impl Fn() -> Result<()>,
    current: impl Fn() -> Result<()>,
) -> Result<Value> {
    check()?;
    // Validate the entire batch before creating any file.
    let inputs = sources.iter().map(|media| {
        let input = media.source.open().map_err(|_| "A dropped file changed or is unavailable.")?;
        let mut header = vec![0; (media.source.stat.st_size as usize).min(4096)];
        input.read_exact_at(&mut header, 0).map_err(|_| "Could not check dropped media.")?;
        let size = media.source.stat.st_size as u64;
        let matches = match media.extension.as_str() {
            "mp3" => matches_mp3(&input, &header, size)?,
            "wav" => matches_wave(&input, &header, size)?,
            "mp4" | "mov" | "m4v" | "m4a" => matches_media(&media.extension, &header, size)
                && has_iso_media(&input, size)?,
            ext => matches_media(ext, &header, size),
        };
        if !matches {
            return Err("The dropped file's content does not match a supported image, audio, or video format.".into());
        }
        media.source.check(&input).map_err(|_| "A dropped file changed.")?;
        Ok(input)
    }).collect::<Result<Vec<_>>>()?;

    let mut copies = Vec::with_capacity(inputs.len());
    let mut buffer = vec![0; CHUNK_SIZE];
    for (media, mut input) in sources.iter().zip(inputs) {
        check()?;
        media
            .source
            .check(&input)
            .map_err(|_| "A dropped file changed before import.")?;
        let id = Uuid::new_v4();
        let path = PathBuf::from(format!(".orbital-import-{id}"));
        let mut final_name = PathBuf::from(&media.name);
        // A transport stream must not become a TypeScript source in the project.
        if target == Target::Project && media.extension == "ts" {
            final_name.set_extension("m2ts");
        }
        let mut copy = Staged {
            folder,
            file: folder.create_file(&path)?,
            path: Some(path),
            final_name,
            size: media.source.stat.st_size as u64,
        };
        let mut remaining = copy.size;
        while remaining != 0 {
            let count = remaining.min(buffer.len() as u64) as usize;
            input
                .read_exact(&mut buffer[..count])
                .map_err(|_| "Could not read dropped media.")?;
            copy.file.write_all(&buffer[..count])?;
            remaining -= count as u64;
            current()?;
        }
        media
            .source
            .check(&input)
            .map_err(|_| "A dropped file changed during import.")?;
        copy.file.sync_all()?;
        copies.push(copy);
    }

    let mut results = Vec::with_capacity(copies.len());
    for (media, copy) in sources.iter().zip(&mut copies) {
        check()?;
        let staged = copy.path.as_deref().unwrap();
        folder.check_file(staged, &copy.file, copy.size)?;
        if folder.metadata(&copy.final_name)?.is_some() {
            let extension = copy.final_name.extension().unwrap().to_str().unwrap();
            let stem = copy.final_name.file_stem().unwrap().to_str().unwrap();
            let suffix = format!(" ({}).{extension}", Uuid::new_v4());
            let end = stem.floor_char_boundary(stem.len().min(255 - suffix.len()));
            copy.final_name = PathBuf::from(format!("{}{suffix}", &stem[..end]));
        }
        if target == Target::Project {
            mark_import(&copy.file, &copy.final_name)?;
            copy.file.sync_all()?;
        }
        check()?;
        folder.rename(staged, &copy.final_name, false)?;
        copy.path = Some(copy.final_name.clone());
        folder.check_file(&copy.final_name, &copy.file, copy.size)?;
        results.push(json!({"name": media.name, "path": directory.join(&copy.final_name)}));
    }
    folder.sync()?;
    check()?;
    for copy in &mut copies {
        copy.path = None;
    }
    Ok(json!(results))
}

fn matches_mp3(input: &File, header: &[u8], size: u64) -> Result<bool> {
    let mut frame = [0; 4];
    let mut start = 0;
    if header.starts_with(b"ID3") {
        let Some(tag) = header.get(..10).filter(|tag| {
            (2..=4).contains(&tag[3]) && tag[4] != 0xff && tag[6..].iter().all(|&byte| byte < 128)
        }) else {
            return Ok(false);
        };
        start = 10
            + tag[6..]
                .iter()
                .fold(0u64, |size, &byte| (size << 7) | u64::from(byte));
        if tag[3] == 4 && tag[5] & 0x10 != 0 {
            start += 10;
        }
    }
    let remaining = size.saturating_sub(start);
    if remaining < 4 {
        return Ok(false);
    }
    if let Some(bytes) = header.get(start as usize..start as usize + frame.len()) {
        frame.copy_from_slice(bytes);
    } else {
        input
            .read_exact_at(&mut frame, start)
            .map_err(|_| "Could not check dropped media.")?;
    }
    let version = (frame[1] >> 3) & 3;
    let rate = ((frame[2] >> 2) & 3) as usize;
    let bitrate = (frame[2] >> 4) as usize;
    if frame[0] != 0xff || frame[1] & 0xe6 != 0xe2 || version == 1 || rate == 3 || bitrate == 15 {
        return Ok(false);
    }
    // Free-format streams do not declare a frame size.
    if bitrate == 0 {
        return Ok(remaining >= 24);
    }
    let sample_rate = [44_100, 48_000, 32_000][rate];
    let frame_size = if version == 3 {
        let kbps = [
            0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
        ][bitrate];
        144_000 * kbps / sample_rate
    } else {
        let kbps = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160][bitrate];
        72_000 * kbps / (sample_rate / if version == 2 { 2 } else { 4 })
    };
    Ok(remaining >= frame_size + u64::from((frame[2] >> 1) & 1))
}

// shortcut: cap metadata reads per container, raise if real files exceed this.
const MAX_CONTAINER_ENTRIES: usize = 256;

fn matches_wave(input: &File, header: &[u8], size: u64) -> Result<bool> {
    if header.get(..4) != Some(b"RIFF") || header.get(8..12) != Some(b"WAVE") {
        return Ok(false);
    }
    let end = 8 + u64::from(u32::from_le_bytes(header[4..8].try_into().unwrap()));
    if end > size {
        return Ok(false);
    }
    let mut offset = 12;
    let mut format = false;
    let mut data = false;
    for _ in 0..MAX_CONTAINER_ENTRIES {
        if offset == end {
            return Ok(format && data);
        }
        if offset + 8 > end {
            return Ok(false);
        }
        let mut chunk = [0; 8];
        input.read_exact_at(&mut chunk, offset)?;
        let length = u64::from(u32::from_le_bytes(chunk[4..].try_into().unwrap()));
        let start = offset + 8;
        offset = start + length + length % 2;
        if offset > end {
            return Ok(false);
        }
        match &chunk[..4] {
            b"fmt " if !format && length >= 16 => {
                let mut fields = [0; 16];
                input.read_exact_at(&mut fields, start)?;
                if fields[..2] == [0, 0]
                    || fields[2..4] == [0, 0]
                    || fields[4..8] == [0; 4]
                    || fields[12..14] == [0, 0]
                {
                    return Ok(false);
                }
                format = true;
            }
            b"fmt " => return Ok(false),
            b"data" => data |= length != 0,
            _ => {}
        }
    }
    Ok(offset == end && format && data)
}

fn iso_box(input: &File, offset: u64, end: u64) -> Result<Option<([u8; 4], u64, u64)>> {
    if offset + 8 > end {
        return Ok(None);
    }
    let mut header = [0; 8];
    input.read_exact_at(&mut header, offset)?;
    let mut start = offset + 8;
    let length = match u32::from_be_bytes(header[..4].try_into().unwrap()) {
        0 => end - offset,
        1 if offset + 16 <= end => {
            let mut wide = [0; 8];
            input.read_exact_at(&mut wide, start)?;
            start += 8;
            u64::from_be_bytes(wide)
        }
        1 => return Ok(None),
        length => u64::from(length),
    };
    Ok((length >= start - offset && length <= end - offset)
        .then(|| (header[4..].try_into().unwrap(), start, offset + length)))
}

fn has_iso_track(input: &File, mut offset: u64, end: u64) -> Result<bool> {
    for _ in 0..MAX_CONTAINER_ENTRIES {
        let Some((kind, mut start, next)) = iso_box(input, offset, end)? else {
            break;
        };
        offset = next;
        if &kind != b"mdia" {
            continue;
        }
        for _ in 0..MAX_CONTAINER_ENTRIES {
            let Some((kind, payload, child_end)) = iso_box(input, start, next)? else {
                break;
            };
            if &kind == b"hdlr" && child_end - payload >= 24 {
                let mut handler = [0; 4];
                input.read_exact_at(&mut handler, payload + 8)?;
                return Ok(matches!(&handler, b"vide" | b"soun"));
            }
            start = child_end;
        }
        break;
    }
    Ok(false)
}

fn has_iso_movie(input: &File, mut offset: u64, end: u64) -> Result<bool> {
    let mut header = false;
    let mut track = false;
    for _ in 0..MAX_CONTAINER_ENTRIES {
        if offset == end {
            break;
        }
        let Some((kind, start, next)) = iso_box(input, offset, end)? else {
            return Ok(false);
        };
        match &kind {
            b"mvhd" => header |= next - start >= 100,
            b"trak" if !track => track = has_iso_track(input, start, next)?,
            _ => {}
        }
        offset = next;
    }
    Ok(offset == end && header && track)
}

fn has_iso_media(input: &File, size: u64) -> Result<bool> {
    let mut offset = 0;
    let mut movie = false;
    let mut media = false;
    for _ in 0..MAX_CONTAINER_ENTRIES {
        if offset == size {
            break;
        }
        let Some((kind, start, end)) = iso_box(input, offset, size)? else {
            return Ok(false);
        };
        match &kind {
            b"moov" if !movie => movie = has_iso_movie(input, start, end)?,
            b"mdat" => media |= end > start,
            _ => {}
        }
        offset = end;
    }
    Ok(offset == size && movie && media)
}

fn matches_media(ext: &str, header: &[u8], size: u64) -> bool {
    let at = |offset: usize, bytes: &[u8]| header.get(offset..offset + bytes.len()) == Some(bytes);
    let number = |offset: usize, order: fn([u8; 4]) -> u32| {
        header
            .get(offset..offset + 4)
            .map(|bytes| u64::from(order(bytes.try_into().unwrap())))
    };
    let le = |offset| number(offset, u32::from_le_bytes);
    let be = |offset| number(offset, u32::from_be_bytes);
    let riff = |kind: &[u8], minimum, after| {
        at(0, b"RIFF")
            && at(8, kind)
            && le(4).zip(le(16)).is_some_and(|(riff, chunk)| {
                riff + 8 <= size && chunk >= minimum && 12 + chunk + (chunk % 2) + after <= riff
            })
    };
    let iso = |brands: &[&[u8]]| {
        let Some(length) = header
            .get(..4)
            .map(|bytes| u32::from_be_bytes(bytes.try_into().unwrap()) as usize)
        else {
            return false;
        };
        at(4, b"ftyp")
            && length >= 16
            && length % 4 == 0
            && length as u64 + 8 <= size
            && header
                .get(length + 4..length + 8)
                .is_none_or(|kind| kind != [0; 4])
            && be(length).is_none_or(|atom| {
                atom == 0
                    || atom == 1 && length as u64 + 16 <= size
                    || atom >= 8 && length as u64 + atom <= size
            })
            && header.get(..length).is_some_and(|ftyp| {
                brands.iter().any(|brand| {
                    at(8, brand)
                        || ftyp[16..]
                            .as_chunks::<4>()
                            .0
                            .iter()
                            .any(|entry| entry == *brand)
                })
            })
    };
    let ebml = |doctype: &[u8]| {
        if !at(0, b"\x1a\x45\xdf\xa3") {
            return false;
        }
        let Some(&first) = header.get(4).filter(|&&byte| byte != 0) else {
            return false;
        };
        let width = first.leading_zeros() as usize + 1;
        let Some(bytes) = header.get(5..4 + width) else {
            return false;
        };
        let length = bytes
            .iter()
            .fold(u64::from(first & ((0xffu16 >> width) as u8)), |n, &b| {
                (n << 8) | u64::from(b)
            });
        let start = 4 + width;
        if length + start as u64 + 5 > size {
            return false;
        }
        let end = (start as u64 + length).min(header.len() as u64) as usize;
        header.get(start..end).is_some_and(|fields| {
            fields.windows(3 + doctype.len()).any(|field| {
                field[..3] == [0x42, 0x82, 0x80 | doctype.len() as u8] && &field[3..] == doctype
            })
        }) && header
            .get(end)
            .is_none_or(|byte| matches!(byte, 0x18 | 0xec | 0xbf))
    };
    match ext {
        "png" | "apng" => {
            at(0, b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR")
                && be(16)
                    .zip(be(20))
                    .is_some_and(|(width, height)| width > 0 && height > 0)
                && header.get(24..29).is_some_and(|fields| {
                    matches!(fields[0], 1 | 2 | 4 | 8 | 16)
                        && matches!(fields[1], 0 | 2 | 3 | 4 | 6)
                        && fields[2..4] == [0, 0]
                        && fields[4] <= 1
                })
                && be(33).is_some_and(|length| length + 57 <= size)
                && header
                    .get(37..41)
                    .is_some_and(|kind| kind.iter().all(u8::is_ascii_alphabetic) && kind != b"IEND")
        }
        "jpg" | "jpeg" => {
            at(0, b"\xff\xd8")
                && header.get(2..).is_some_and(|markers| {
                    let prefix = markers.iter().take_while(|&&byte| byte == 0xff).count();
                    let Some(segment) = markers.get(prefix..prefix + 3).filter(|_| prefix > 0)
                    else {
                        return false;
                    };
                    let length = u64::from(u16::from_be_bytes([segment[1], segment[2]]));
                    (0xc0..=0xfe).contains(&segment[0])
                        && !(0xd0..=0xd9).contains(&segment[0])
                        && length >= 2
                        && prefix as u64 + length + 5 <= size
                        && markers
                            .get(prefix + 1 + length as usize)
                            .is_none_or(|&byte| byte == 0xff)
                })
        }
        "gif" => {
            (at(0, b"GIF87a") || at(0, b"GIF89a"))
                && header.get(6..13).is_some_and(|screen| {
                    let start = if screen[4] & 0x80 != 0 {
                        13 + 3 * (2 << (screen[4] & 7))
                    } else {
                        13
                    };
                    screen[..2] != [0, 0]
                        && screen[2..4] != [0, 0]
                        && (header.get(start) == Some(&0x2c) && size >= start as u64 + 13
                            || header.get(start) == Some(&0x21) && size >= start as u64 + 5)
                })
        }
        "webp" => {
            (at(12, b"VP8 ") && riff(b"WEBP", 11, 0) && at(23, b"\x9d\x01\x2a"))
                || (at(12, b"VP8L") && riff(b"WEBP", 6, 0) && at(20, b"\x2f"))
                || (at(12, b"VP8X") && le(16) == Some(10) && riff(b"WEBP", 10, 8))
        }
        "bmp" => {
            size >= 26
                && at(0, b"BM")
                && le(2) == Some(size)
                && le(10)
                    .zip(le(14))
                    .is_some_and(|(pixels, dib)| dib >= 12 && pixels >= 14 + dib && pixels < size)
        }
        "tif" | "tiff" => {
            let order = if at(0, b"II*\0") {
                le(4)
            } else if at(0, b"MM\0*") {
                be(4)
            } else {
                None
            };
            order.is_some_and(|ifd| {
                ifd >= 8
                    && ifd + 18 <= size
                    && header
                        .get(ifd as usize..ifd as usize + 2)
                        .is_none_or(|count| count != [0, 0])
            })
        }
        "ico" => {
            at(0, b"\0\0\x01\0")
                && header.get(4..6).is_some_and(|count| {
                    let count = u64::from(u16::from_le_bytes(count.try_into().unwrap()));
                    count > 0
                        && le(14).zip(le(18)).is_some_and(|(length, offset)| {
                            offset >= 6 + 16 * count && length >= 12 && offset + length <= size
                        })
                })
        }
        "avif" => iso(&[b"avif", b"avis"]),
        "heic" | "heif" => iso(&[b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1"]),
        "avi" => {
            riff(b"AVI ", 68, 8)
                && at(12, b"LIST")
                && at(20, b"hdrlavih")
                && le(28).is_some_and(|length| length >= 56)
        }
        "aif" | "aiff" => {
            at(0, b"FORM")
                && (at(8, b"AIFF") || at(8, b"AIFC"))
                && be(4).zip(be(16)).is_some_and(|(form, chunk)| {
                    form + 8 <= size && chunk > 0 && 20 + chunk + (chunk % 2) <= form
                })
        }
        "flac" => {
            size >= 48
                && (at(0, b"fLaC\0\0\0\x22") || at(0, b"fLaC\x80\0\0\x22"))
                && !at(8, b"\0\0")
                && be(18).is_some_and(|fields| fields >> 12 != 0)
        }
        "ogg" | "oga" | "opus" | "ogv" => {
            at(0, b"OggS\0")
                && header
                    .get(26)
                    .and_then(|&count| header.get(27..27 + count as usize))
                    .is_some_and(|segments| {
                        let start = 27 + segments.len();
                        let length: u64 = segments.iter().map(|&length| u64::from(length)).sum();
                        let first = segments
                            .iter()
                            .position(|&length| length != 255)
                            .map_or(length, |end| 255 * end as u64 + u64::from(segments[end]));
                        size >= start as u64 + length
                            && match ext {
                                "opus" => first >= 19 && at(start, b"OpusHead"),
                                "ogv" => first >= 42 && at(start, b"\x80theora"),
                                _ => {
                                    first >= 30 && at(start, b"\x01vorbis")
                                        || first >= 19 && at(start, b"OpusHead")
                                        || first >= 51 && at(start, b"\x7fFLAC")
                                }
                            }
                    })
        }
        "aac" => header.get(..7).is_some_and(|frame| {
            let length = (u64::from(frame[3] & 3) << 11)
                | (u64::from(frame[4]) << 3)
                | u64::from(frame[5] >> 5);
            frame[0] == 0xff
                && frame[1] & 0xf6 == 0xf0
                && frame[2] & 0x3c < 0x34
                && length > (if frame[1] & 1 == 0 { 9 } else { 7 })
                && length <= size
        }),
        "m4a" => iso(&[b"M4A ", b"M4B ", b"mp42", b"isom"]),
        "mp4" | "m4v" | "mov" => iso(&[
            b"isom", b"iso2", b"iso5", b"iso6", b"mp41", b"mp42", b"avc1", b"M4V ", b"qt  ",
        ]),
        "webm" => ebml(b"webm"),
        "mkv" => ebml(b"matroska"),
        "mpg" | "mpeg" => header.get(4..12).is_some_and(|fields| {
            size >= 16
                && (at(0, b"\0\0\x01\xba")
                    && (fields[0] & 0xf1 == 0x21 && fields[2] & 1 != 0 && fields[4] & 1 != 0
                        || fields[0] & 0xc4 == 0x44 && fields[2] & 4 != 0 && fields[4] & 4 != 0)
                    || at(0, b"\0\0\x01\xb3")
                        && fields[0..2] != [0, 0]
                        && (fields[1] & 15 != 0 || fields[2] != 0)
                        && (1..=8).contains(&(fields[3] & 15))
                        && fields[6] & 0x20 != 0)
        }),
        "ts" | "m2ts" => [0, 4].iter().any(|&start| {
            let stride = 188 + start;
            size >= (3 * stride) as u64
                && (0..3).all(|packet| {
                    let offset = start + packet * stride;
                    at(offset, b"\x47")
                        && header.get(offset + 3).is_some_and(|byte| byte & 0x30 != 0)
                })
        }),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};

    fn fixture_dir() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().canonicalize().unwrap();
        (temp, path)
    }

    fn fixtures(root: &Path) -> Vec<PathBuf> {
        let png = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/2kAAAAASUVORK5CYII=").unwrap();
        let wav = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\0\0";
        let video = STANDARD
            .decode("AAABswEAEBP//+AYAAABuAAIAEAAAAEAAA//+AAAAQET+H0pSIg=")
            .unwrap();
        [
            ("image.png", png.as_slice()),
            ("sound.wav", wav.as_slice()),
            ("video.mpg", video.as_slice()),
        ]
        .into_iter()
        .map(|(name, bytes)| {
            let path = root.join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        })
        .collect()
    }

    #[test]
    fn copies_real_media_in_order_to_project_or_dashboard_chat() -> Result<()> {
        let (_temp, root) = fixture_dir();
        let paths = fixtures(&root);
        for (directory, target) in [("project", Target::Project), ("chat", Target::Chat)] {
            let folder = Folder::open(&root)?.make_child(Path::new(directory))?;
            let directory = root.join(directory);
            let result = copy_media(
                &folder,
                &directory,
                inspect_media(&paths)?,
                target,
                || Ok(()),
                || Ok(()),
            )?;
            let results = result.as_array().unwrap();
            assert_eq!(results.len(), paths.len());
            for (entry, original) in results.iter().zip(&paths) {
                let copied = Path::new(entry["path"].as_str().unwrap());
                assert_eq!(
                    entry["name"].as_str(),
                    original.file_name().unwrap().to_str()
                );
                assert_eq!(copied.parent(), Some(directory.as_path()));
                assert_eq!(copied.file_name(), original.file_name());
                assert_ne!(copied, original);
                assert_eq!(std::fs::read(copied)?, std::fs::read(original)?);
            }
            assert_eq!(folder.names()?.len(), paths.len());
        }
        Ok(())
    }

    #[test]
    fn duplicate_finder_names_do_not_overwrite_existing_files() -> Result<()> {
        let (_temp, root) = fixture_dir();
        let original = fixtures(&root).remove(0);
        for target in [Target::Project, Target::Chat] {
            let folder = Folder::open(&root)?.make_child(Path::new(if target == Target::Chat {
                "chat"
            } else {
                "project"
            }))?;
            let directory = root.join(if target == Target::Chat {
                "chat"
            } else {
                "project"
            });
            let name = original.file_name().unwrap();
            folder.create(Path::new(name), b"existing")?;
            let result = copy_media(
                &folder,
                &directory,
                inspect_media(&[original.clone(), original.clone()])?,
                target,
                || Ok(()),
                || Ok(()),
            )?;
            let first = Path::new(result[0]["path"].as_str().unwrap());
            let second = Path::new(result[1]["path"].as_str().unwrap());
            assert_ne!(first, second);
            assert_eq!(std::fs::read(directory.join(name))?, b"existing");
            for copy in [first, second] {
                assert_eq!(std::fs::read(copy)?, std::fs::read(&original)?);
            }
        }
        Ok(())
    }

    #[test]
    fn rejects_fake_media_links_and_limits_and_rolls_back_on_cancellation() -> Result<()> {
        let (_temp, root) = fixture_dir();
        let mut sources = fixtures(&root);
        let folder = Folder::open(&root)?.make_child(Path::new("chat"))?;
        let directory = root.join("chat");
        let fake = root.join("fake.png");
        std::fs::write(&fake, b"{\"hello\":true}")?;
        sources.push(fake.clone());
        assert!(
            copy_media(
                &folder,
                &directory,
                inspect_media(&sources)?,
                Target::Chat,
                || Ok(()),
                || Ok(())
            )
            .is_err()
        );
        assert!(folder.names()?.is_empty());
        sources.pop();

        let child = root.join("linked.png");
        std::os::unix::fs::symlink(&sources[0], &child)?;
        assert!(inspect_media(&[child]).is_err());
        let alias = root.join("alias");
        std::os::unix::fs::symlink(&root, &alias)?;
        assert!(inspect_media(&[alias.join("image.png")]).is_err());
        assert!(inspect_media(&vec![sources[0].clone(); MAX_FILES + 1]).is_err());
        let large = root.join("large.wav");
        File::create(&large)?.set_len(MAX_IMPORT_SIZE)?;
        assert!(inspect_media(&[large.clone(), sources[0].clone()]).is_err());
        File::options()
            .write(true)
            .open(&large)?
            .set_len(MAX_IMPORT_SIZE + 1)?;
        assert!(inspect_media(&[large]).is_err());

        let writes = std::cell::Cell::new(0);
        let cancelled = || {
            writes.set(writes.get() + 1);
            if writes.get() == 2 {
                Err(EXPIRED.into())
            } else {
                Ok(())
            }
        };
        assert!(
            copy_media(
                &folder,
                &directory,
                inspect_media(&sources)?,
                Target::Chat,
                || Ok(()),
                cancelled
            )
            .is_err()
        );
        assert!(folder.names()?.is_empty());
        Ok(())
    }

    #[test]
    fn claims_are_one_use_and_bound_to_drop_project_document_and_time() {
        let scope = Scope {
            document: Uuid::new_v4(),
            project: None,
        };
        let mut state = State::default();
        state.set_scope(Some(scope.clone()));
        let ticket = state.offer().unwrap();
        state.phase = Some(Phase::Offered(Vec::new()));
        assert!(
            state
                .take(ticket.id, &scope, "finder-drop:confirm", Target::Chat)
                .is_ok()
        );
        assert!(
            state
                .take(ticket.id, &scope, "finder-drop:confirm", Target::Chat)
                .is_err()
        );
        let next = state.offer().unwrap();
        assert!(!state.active(ticket.id, &scope));
        assert!(!state.active(
            next.id,
            &Scope {
                project: Some("/project".into()),
                ..scope.clone()
            }
        ));
        assert!(!state.active(
            next.id,
            &Scope {
                document: Uuid::new_v4(),
                ..scope.clone()
            }
        ));
        assert!(state.active(next.id, &scope));
        state.ticket.as_mut().unwrap().expires = Instant::now();
        state.phase = Some(Phase::Offered(Vec::new()));
        assert!(
            state
                .take(next.id, &scope, "finder-drop:confirm", Target::Chat)
                .is_err()
        );
        let next = state.offer().unwrap();
        state.set_scope(None);
        assert!(!state.active(next.id, &scope));
        assert!(state.offer().is_none());
        assert_eq!(css_position(400.0, 240.0, 1.0), Some((400.0, 240.0)));
        assert_eq!(css_position(400.0, 240.0, 2.0), Some((200.0, 120.0)));
        assert_eq!(css_position(400.0, 240.0, 0.0), None);
    }

    #[test]
    fn project_relocation_retires_tickets_without_restoring_invalid_documents() {
        let mut state = State::default();
        let old = Scope {
            document: Uuid::new_v4(),
            project: Some("/old".into()),
        };
        let new = Scope {
            project: Some("/new".into()),
            ..old.clone()
        };
        state.set_scope(Some(old.clone()));
        let ticket = state.offer().unwrap();
        state.update_project(new.clone());
        assert!(!state.active(ticket.id, &old));
        let next = state.offer().unwrap();
        assert!(state.active(next.id, &new));

        state.update_project(Scope {
            document: Uuid::new_v4(),
            ..old
        });
        assert!(state.active(next.id, &new));
        state.set_scope(None);
        state.update_project(new);
        assert!(state.offer().is_none());
    }

    #[test]
    fn concurrent_replay_cannot_claim_either_step_or_swap_targets() {
        let scope = Scope {
            document: Uuid::new_v4(),
            project: None,
        };
        let mut state = State::default();
        state.set_scope(Some(scope.clone()));
        let ticket = state.offer().unwrap();
        state.phase = Some(Phase::Offered(Vec::new()));
        let state = Mutex::new(state);
        let race = |channel| {
            let start = std::sync::Barrier::new(2);
            let claim = || {
                start.wait();
                state
                    .lock()
                    .unwrap()
                    .take(ticket.id, &scope, channel, Target::Chat)
                    .is_ok()
            };
            std::thread::scope(|threads| {
                let first = threads.spawn(claim);
                let second = threads.spawn(claim);
                assert_ne!(first.join().unwrap(), second.join().unwrap());
            });
        };
        race("finder-drop:confirm");
        {
            let mut state = state.lock().unwrap();
            state.phase = Some(Phase::Approved(Target::Chat, Vec::new()));
            assert!(
                state
                    .take(ticket.id, &scope, "finder-drop:copy", Target::Project)
                    .is_err()
            );
            assert!(
                state
                    .take(ticket.id, &scope, "finder-drop:confirm", Target::Chat)
                    .is_err()
            );
        }
        race("finder-drop:copy");
    }

    #[test]
    fn rejects_same_name_replacements_before_confirmation_and_copy() -> Result<()> {
        let (_temp, root) = fixture_dir();
        let paths = fixtures(&root);
        let path = &paths[0];
        let replace = || -> Result<()> {
            let replacement = root.join("replacement.png");
            std::fs::copy(path, &replacement)?;
            std::fs::rename(replacement, path)?;
            Ok(())
        };
        let offered = inspect_media(&paths)?;
        replace()?;
        assert!(check_sources(&offered).is_err());

        let approved = inspect_media(&paths)?;
        check_sources(&approved)?;
        replace()?;
        let directory = root.join("chat");
        let folder = Folder::open(&root)?.make_child(Path::new("chat"))?;
        assert!(
            copy_media(
                &folder,
                &directory,
                approved,
                Target::Chat,
                || Ok(()),
                || Ok(())
            )
            .is_err()
        );
        assert!(folder.names()?.is_empty());
        Ok(())
    }

    #[test]
    fn cancellation_only_retires_the_matching_document_and_ticket() {
        let mut state = State::default();
        let scope = Scope {
            document: Uuid::new_v4(),
            project: None,
        };
        state.set_scope(Some(scope.clone()));
        let old = state.offer().unwrap();
        let ticket = state.offer().unwrap();
        state.phase = Some(Phase::Approved(Target::Chat, Vec::new()));

        state.cancel_ticket(old.id, Some(scope.document));
        state.cancel_ticket(ticket.id, None);
        state.cancel_ticket(ticket.id, Some(Uuid::new_v4()));
        assert!(state.active(ticket.id, &scope));
        state.cancel_ticket(ticket.id, Some(scope.document));
        assert!(!state.active(ticket.id, &scope));
        assert!(state.phase.is_none());
    }

    #[test]
    fn checks_iso_media_and_tail_metadata_without_reading_payload() -> Result<()> {
        let file = tempfile::tempfile()?;
        let ftyp = b"\0\0\0\x10ftypisom\0\0\0\0";
        file.write_all_at(ftyp, 0)?;
        file.write_all_at(b"\0\0\0\x08free", 16)?;
        let mut header = [0; 24];
        file.read_exact_at(&mut header, 0)?;
        assert!(matches_media("mp4", &header, 24));
        assert!(!has_iso_media(&file, 24)?);

        let moov = 16 + 8192;
        file.write_all_at(b"\0\0\x20\0mdat", 16)?;
        file.write_all_at(b"\x01", 24)?;
        file.write_all_at(b"\0\0\0\x84moov\0\0\0\x6cmvhd", moov)?;
        file.write_all_at(b"\0\0\0\x10trak\0\0\0\x08free", moov + 116)?;
        assert!(!has_iso_media(&file, moov + 132)?);

        file.write_all_at(b"\0\0\0\xa4moov", moov)?;
        file.write_all_at(b"\0\0\0\x30trak\0\0\0\x28mdia", moov + 116)?;
        file.write_all_at(
            b"\0\0\0\x20hdlr\0\0\0\0\0\0\0\0vide\0\0\0\0\0\0\0\0\0\0\0\0",
            moov + 132,
        )?;
        let end = moov + 164;
        assert!(has_iso_media(&file, end)?);
        assert!(!has_iso_media(&file, end - 1)?);
        file.write_all_at(b"text", moov + 148)?;
        assert!(!has_iso_media(&file, end)?);
        file.write_all_at(b"soun", moov + 148)?;
        assert!(has_iso_media(&file, end)?);
        file.write_all_at(b"free", 20)?;
        assert!(!has_iso_media(&file, end)?);
        file.write_all_at(b"\0\0\0\x08mdat", end)?;
        assert!(!has_iso_media(&file, end + 8)?);
        Ok(())
    }

    #[test]
    fn wave_skips_padded_junk_and_requires_nonempty_data() -> Result<()> {
        let file = tempfile::tempfile()?;
        let format = 12 + 8 + 4098;
        let end = format + 24 + 8 + 2;
        file.write_all_at(b"RIFF\0\0\0\0WAVEJUNK\x01\x10\0\0", 0)?;
        file.write_all_at(&((end - 8) as u32).to_le_bytes(), 4)?;
        file.write_all_at(
            b"fmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\0\0",
            format,
        )?;
        let mut header = [0; 12];
        file.read_exact_at(&mut header, 0)?;
        assert!(matches_wave(&file, &header, end)?);
        assert!(!matches_wave(&file, &header, end - 1)?);
        file.write_all_at(b"\0\0\0\0", end - 6)?;
        header[4..8].copy_from_slice(&((end - 10) as u32).to_le_bytes());
        assert!(!matches_wave(&file, &header, end - 2)?);
        Ok(())
    }

    #[test]
    fn uses_a_positioned_read_for_large_id3_and_rejects_truncated_media() -> Result<()> {
        let (_temp, root) = fixture_dir();
        let path = root.join("sound.mp3");
        let mut file = File::options()
            .read(true)
            .write(true)
            .create_new(true)
            .open(path)?;
        // An 8192-byte ID3v2.4 tag with a footer, followed by a 417-byte MP3 frame.
        file.write_all(b"ID3\x04\0\x10\0\0\x40\0")?;
        file.write_all_at(b"3DI\x04\0\x10\0\0\x40\0", 8202)?;
        file.write_all_at(b"\xff\xfb\x90\x00", 8212)?;
        let mut header = [0; 4096];
        file.read_exact_at(&mut header, 0)?;
        assert!(!matches_mp3(&file, &header, 8216)?);
        file.set_len(8212 + 417)?;
        assert!(matches_mp3(&file, &header, 8212 + 417)?);
        assert!(matches_mp3(&file, b"\xff\xfb\x90\x00", 417)?);

        for (ext, signature) in [
            ("png", &b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR"[..]),
            ("jpg", &b"\xff\xd8\xff"[..]),
            ("gif", &b"GIF89a"[..]),
            ("webp", &b"RIFF\x0c\0\0\0WEBPVP8X"[..]),
            ("flac", &b"fLaC\x80\0\0\x22"[..]),
            ("aac", &b"\xff\xf1\x50\x80\x00\xe0\xfc"[..]),
            ("mpeg", &b"\0\0\x01\xb3"[..]),
            ("webm", &b"\x1a\x45\xdf\xa3B\x82\x84webm"[..]),
        ] {
            let mut padded = [0; 64];
            padded[..signature.len()].copy_from_slice(signature);
            assert!(!matches_media(ext, &padded, padded.len() as u64), "{ext}");
        }
        Ok(())
    }
}
