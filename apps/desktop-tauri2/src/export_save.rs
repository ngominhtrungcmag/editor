use super::{Window, parse};
use crate::scoped_fs::{Folder, Result, checked_relative};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::File,
    io,
    os::unix::fs::FileExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const CHUNK_SIZE: usize = 1024 * 1024;
const MAX_CHUNK_BASE64: usize = CHUNK_SIZE.div_ceil(3) * 4;
const MAX_NAME_BYTES: usize = 240;
const STALE: &str = "The export save is no longer active.";
const OCCUPIED: &str = "An item already exists at the export destination. Choose a new name.";
const CHANGED: &str = "The export destination changed on disk. Choose the destination again.";
const PRIVATE: &str =
    "Could not use a private staging folder on the export volume. Choose another private folder.";
const AMBIGUOUS: &str = "The export was written, but the destination changed during the save. Check the destination before retrying.";

// Check borrowed IPC values before the bridge clones or queues the payload.
pub(super) fn valid_payload(channel: &str, data: &Value) -> bool {
    let Some(fields) = data.as_object() else {
        return false;
    };
    let id = || data["id"].as_str().is_some_and(|id| id.len() == 36);
    match channel {
        "export:pick" => {
            fields.len() == 1
                && data["name"]
                    .as_str()
                    .is_some_and(|name| name.len() <= MAX_NAME_BYTES)
        }
        "export:write" => {
            fields.len() == 3
                && id()
                && data["offset"].is_u64()
                && data["base64"]
                    .as_str()
                    .is_some_and(|bytes| bytes.len() <= MAX_CHUNK_BASE64)
        }
        "export:commit" | "export:abort" => fields.len() == 1 && id(),
        _ => false,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pick {
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteChunk {
    id: Uuid,
    offset: u64,
    base64: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveId {
    id: Uuid,
}

#[derive(Default)]
pub(super) struct Exports {
    cleanup: Cleanup,
}

#[derive(Clone, Default)]
pub(super) struct Cleanup(Arc<Mutex<State>>);

#[derive(Default)]
struct State {
    closed: bool,
    staged: Option<Staged>,
}

impl Cleanup {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub(super) fn busy(&self) -> bool {
        self.lock().staged.is_some()
    }

    pub(super) fn shutdown(&self) {
        let mut state = self.lock();
        state.closed = true;
        state.staged = None;
    }

    fn commit(&self, id: Uuid, sync: impl FnOnce(&File) -> io::Result<()>) -> Result<()> {
        let file = self.lock().active(id)?.file.try_clone()?;
        let synced = sync(&file);
        let mut state = self.lock();
        let staged = state.take(id)?;
        synced?;
        staged.commit()
    }
}

impl Exports {
    pub(super) fn cleanup(&self) -> Cleanup {
        self.cleanup.clone()
    }

    pub(super) fn reset(&mut self) {
        self.cleanup.lock().staged = None;
    }

    pub(super) fn busy(&self) -> bool {
        self.cleanup.busy()
    }

    pub(super) fn request(&mut self, window: &Window, channel: &str, data: Value) -> Result<Value> {
        match channel {
            "export:pick" => {
                let Pick { name } = parse(data)?;
                let (name, extension) = suggested_name(&name)?;
                self.cleanup.lock().check_available()?;
                let Some(target) = window
                    .dialog()
                    .file()
                    .set_parent(window)
                    .set_title("Save export")
                    .add_filter(extension.to_ascii_uppercase(), &[extension])
                    .set_file_name(name)
                    .blocking_save_file()
                else {
                    return Ok(Value::Null);
                };
                let path = target.into_path()?;
                let id = self.cleanup.lock().register(&path, extension)?;
                Ok(json!({ "id": id }))
            }
            "export:write" => {
                let WriteChunk { id, offset, base64 } = parse(data)?;
                let bytes = decode_chunk(&base64)?;
                self.cleanup.lock().write(id, offset, &bytes)?;
                Ok(Value::Null)
            }
            "export:commit" => {
                let SaveId { id } = parse(data)?;
                self.cleanup.commit(id, File::sync_all)?;
                Ok(Value::Null)
            }
            "export:abort" => {
                let SaveId { id } = parse(data)?;
                self.cleanup.lock().take(id)?.discard()?;
                Ok(Value::Null)
            }
            _ => Err("Unknown export save request.".into()),
        }
    }
}

impl Drop for Exports {
    fn drop(&mut self) {
        self.cleanup.shutdown();
    }
}

impl State {
    fn check_available(&self) -> Result<()> {
        if self.closed {
            return Err("Export saves are closed.".into());
        }
        if self.staged.is_some() {
            return Err("An export save is already active.".into());
        }
        Ok(())
    }

    fn register(&mut self, path: &Path, extension: &str) -> Result<Uuid> {
        self.check_available()?;
        let id = Uuid::new_v4();
        self.staged = Some(Staged::new(id, path, extension)?);
        Ok(id)
    }

    fn active(&mut self, id: Uuid) -> Result<&mut Staged> {
        self.staged
            .as_mut()
            .filter(|staged| staged.id == id)
            .ok_or_else(|| STALE.into())
    }

    fn take(&mut self, id: Uuid) -> Result<Staged> {
        self.active(id)?;
        Ok(self.staged.take().unwrap())
    }

    fn write(&mut self, id: Uuid, offset: u64, bytes: &[u8]) -> Result<()> {
        self.write_with(id, offset, bytes, File::write_all_at)
    }

    fn write_with(
        &mut self,
        id: Uuid,
        offset: u64,
        bytes: &[u8],
        write: impl FnOnce(&File, &[u8], u64) -> io::Result<()>,
    ) -> Result<()> {
        let staged = self.active(id)?;
        if offset > staged.len {
            return Err("Export writes cannot skip bytes.".into());
        }
        let end = offset
            .checked_add(bytes.len() as u64)
            .filter(|end| *end <= i64::MAX as u64)
            .ok_or("Export write exceeds the supported file size.")?;
        if let Err(error) = write(&staged.file, bytes, offset) {
            self.staged = None;
            return Err(error.into());
        }
        staged.len = staged.len.max(end);
        Ok(())
    }
}

struct Staged {
    id: Uuid,
    parent: PathBuf,
    folder: Folder,
    leaf: PathBuf,
    stage_base: Folder,
    stage_name: PathBuf,
    stage_folder: Folder,
    #[cfg(test)]
    stage_path: PathBuf,
    cleanup_attempted: bool,
    file: File,
    len: u64,
}

impl Staged {
    fn new(id: Uuid, path: &Path, extension: &str) -> Result<Self> {
        let leaf = Path::new(path.file_name().ok_or("Choose an export filename.")?);
        let name = leaf.to_str().ok_or("Choose a valid export filename.")?;
        if !file_name(name)?.eq_ignore_ascii_case(extension) {
            return Err("The export filename must use the selected format's extension.".into());
        }
        let parent = path.parent().ok_or("Choose an export folder.")?;
        let folder = Folder::open(parent)?;
        folder.check_file_add_access()?;
        if folder.metadata(leaf)?.is_some() {
            return Err(OCCUPIED.into());
        }
        let (_base_path, stage_base) = staging_base(parent, &folder)?;
        let stage_name = PathBuf::from(format!(".orbital-export-{id}"));
        // The private directory assumes same-UID processes do not actively race its contents.
        let stage_folder = stage_base.make_child(&stage_name)?;
        let file = match check_stage_directory(&stage_base, &stage_name, &stage_folder)
            .and_then(|()| stage_folder.create_file(stage_leaf()))
        {
            Ok(file) => file,
            Err(error) => {
                let _ = stage_base.remove_empty_child(&stage_name, &stage_folder);
                return Err(error);
            }
        };
        Ok(Self {
            id,
            parent: parent.to_path_buf(),
            folder,
            leaf: leaf.to_path_buf(),
            #[cfg(test)]
            stage_path: _base_path.join(&stage_name),
            stage_base,
            stage_name,
            stage_folder,
            cleanup_attempted: false,
            file,
            len: 0,
        })
    }

    fn check_parent(&self) -> Result<()> {
        if !self.folder.same_directory(&Folder::open(&self.parent)?)? {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    fn check_destination(&self) -> Result<()> {
        self.check_parent()?;
        if self.folder.metadata(&self.leaf)?.is_some() {
            return Err(OCCUPIED.into());
        }
        Ok(())
    }

    fn commit(self) -> Result<()> {
        self.commit_with(Self::publish)
    }

    fn commit_with(mut self, publish: impl FnOnce(&Self) -> Result<()>) -> Result<()> {
        if self.len == 0 {
            return Err("The export has no data to save.".into());
        }
        self.check_destination()?;
        publish(&self)?;
        self.verify_published()?;
        self.clean().map_err(|error| {
            format!("The export was saved, but its staging folder could not be removed: {error}")
                .into()
        })
    }

    fn publish(&self) -> Result<()> {
        check_stage_directory(&self.stage_base, &self.stage_name, &self.stage_folder)?;
        self.stage_folder
            .check_file(stage_leaf(), &self.file, self.len)?;
        self.stage_folder
            .publish_new(stage_leaf(), &self.folder, &self.leaf)
            .map_err(|error| {
                if error
                    .downcast_ref::<io::Error>()
                    .is_some_and(|error| error.kind() == io::ErrorKind::AlreadyExists)
                {
                    OCCUPIED.into()
                } else {
                    error
                }
            })
    }

    fn verify_published(&self) -> Result<()> {
        self.folder
            .check_file(&self.leaf, &self.file, self.len)
            .and_then(|()| self.check_parent())
            .map_err(|_| AMBIGUOUS.into())
    }

    fn discard(mut self) -> Result<()> {
        self.clean()
    }

    fn clean(&mut self) -> Result<()> {
        self.cleanup_attempted = true;
        check_stage_directory(&self.stage_base, &self.stage_name, &self.stage_folder)?;
        self.stage_folder.unlink_file(stage_leaf(), &self.file)?;
        self.stage_base
            .remove_empty_child(&self.stage_name, &self.stage_folder)
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        if !self.cleanup_attempted {
            let _ = self.clean();
        }
    }
}

fn stage_leaf() -> &'static Path {
    Path::new("data")
}

fn check_stage_directory(base: &Folder, name: &Path, stage: &Folder) -> Result<()> {
    let check = || -> Result<bool> {
        base.owner_writable_only()?;
        Ok(stage.owner_writable_only()? == 0o700 && stage.same_directory(&base.child(name)?)?)
    };
    if !matches!(check(), Ok(true)) {
        return Err(PRIVATE.into());
    }
    Ok(())
}

fn staging_base(parent: &Path, destination: &Folder) -> Result<(PathBuf, Folder)> {
    // Foundation can place its replacement directory inside the selected folder on other volumes.
    let temp = std::env::temp_dir().canonicalize().ok();
    for path in temp
        .as_deref()
        .into_iter()
        .chain(parent.ancestors().skip(1))
    {
        if let Ok(folder) = Folder::open(path)
            && matches!(folder.same_volume(destination), Ok(true))
            && matches!(folder.outside(destination), Ok(true))
            && folder
                .owner_writable_only()
                .is_ok_and(|mode| mode & 0o300 == 0o300)
        {
            return Ok((path.to_path_buf(), folder));
        }
    }
    Err(PRIVATE.into())
}

fn file_name(name: &str) -> Result<&str> {
    let path = Path::new(name);
    if name.contains(['/', ':'])
        || name.chars().any(char::is_control)
        || checked_relative(path).is_err()
    {
        return Err("Choose a valid export filename.".into());
    }
    path.extension()
        .and_then(|extension| extension.to_str())
        .ok_or_else(|| "The export filename needs a supported extension.".into())
}

fn suggested_name(name: &str) -> Result<(String, &'static str)> {
    if name.len() > MAX_NAME_BYTES {
        return Err("The suggested export filename is too long.".into());
    }
    let extension = match file_name(name)?.to_ascii_lowercase().as_str() {
        "png" => "png",
        "mp4" => "mp4",
        "webm" => "webm",
        "mov" => "mov",
        "ogg" => "ogg",
        _ => return Err("Unsupported export format.".into()),
    };
    let stem = Path::new(name).file_stem().and_then(|stem| stem.to_str());
    let stem = stem.unwrap_or_default().trim_matches([' ', '.']);
    if stem.is_empty() {
        return Err("Choose a valid export filename.".into());
    }
    Ok((format!("{stem}.{extension}"), extension))
}

fn decode_chunk(encoded: &str) -> Result<Vec<u8>> {
    if encoded.len() > MAX_CHUNK_BASE64 {
        return Err("Export chunk exceeds 1 MiB.".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid export chunk encoding.")?;
    if bytes.len() > CHUNK_SIZE {
        return Err("Export chunk exceeds 1 MiB.".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    use std::os::unix::fs::MetadataExt;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    #[test]
    fn export_payload_is_bounded_before_enqueue() {
        let mut chunk = json!({
            "id": Uuid::new_v4(),
            "offset": 0,
            "base64": "A".repeat(MAX_CHUNK_BASE64),
        });
        assert!(valid_payload("export:write", &chunk));
        chunk["base64"] = json!("A".repeat(MAX_CHUNK_BASE64 + 1));
        assert!(!valid_payload("export:write", &chunk));
        assert!(!valid_payload(
            "export:pick",
            &json!({"name": "x.png", "path": "/tmp/x.png"})
        ));
    }

    #[test]
    fn positioned_writes_reject_gaps_without_truncating_rewrites() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?.join("clip.mp4");
        let mut state = State::default();
        let id = state.register(&path, "mp4")?;
        state.write(id, 0, b"123456")?;
        assert!(state.write(id, 7, b"gap").is_err());
        assert!(state.write(id, u64::MAX, b"overflow").is_err());
        state.write(id, 0, b"AB")?;
        state.write(id, 5, b"FGH")?;
        let staged = state.take(id)?;
        staged.file.sync_all()?;
        staged.commit()?;
        assert_eq!(fs::read(path)?, b"AB345FGH");
        assert_eq!(fs::read_dir(scratch.path())?.count(), 1);
        Ok(())
    }

    #[test]
    fn abort_removes_stage_without_publishing() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        let path = parent.join("new.png");
        let mut state = State::default();
        let id = state.register(&path, "png")?;
        state.write(id, 0, b"discarded")?;
        let stage = state.active(id)?.stage_path.clone();
        state.take(id)?.discard()?;
        assert!(!stage.exists());
        assert!(state.take(id).is_err());
        assert_eq!(fs::read_dir(parent)?.count(), 0);
        Ok(())
    }

    #[test]
    fn reset_rejects_stale_ids_and_shutdown_cleans_active_stage() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        let path = parent.join("clip.mov");
        let mut exports = Exports::default();
        let cleanup = exports.cleanup();
        let old_id = cleanup.lock().register(&path, "mov")?;
        let stage = cleanup.lock().active(old_id)?.stage_path.clone();
        assert!(exports.busy());
        assert!(cleanup.lock().register(&path, "mov").is_err());
        exports.reset();
        assert!(!stage.exists());
        assert!(!exports.busy());
        assert_eq!(fs::read_dir(&parent)?.count(), 0);
        let id = cleanup.lock().register(&path, "mov")?;
        let stage = cleanup.lock().active(id)?.stage_path.clone();
        assert!(cleanup.lock().write(old_id, 0, b"stale").is_err());
        assert!(cleanup.lock().take(old_id).is_err());
        cleanup.lock().write(id, 0, b"partial")?;
        cleanup.shutdown();
        assert!(!stage.exists());
        assert!(!exports.busy());
        assert_eq!(fs::read_dir(parent)?.count(), 0);
        exports.reset();
        assert!(cleanup.lock().register(&path, "mov").is_err());
        Ok(())
    }

    #[test]
    fn drop_clears_active_stage_with_cleanup_handle_still_alive() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        let path = parent.join("audio.ogg");
        let exports = Exports::default();
        let cleanup = exports.cleanup();
        let id = cleanup.lock().register(&path, "ogg")?;
        let stage = cleanup.lock().active(id)?.stage_path.clone();
        drop(exports);
        assert!(!stage.exists());
        assert_eq!(fs::read_dir(parent)?.count(), 0);
        assert!(cleanup.lock().register(&path, "ogg").is_err());
        Ok(())
    }

    #[test]
    fn registration_refuses_destination_without_write_or_search_access() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        let path = parent.join("clip.mp4");
        let mut state = State::default();
        let original = fs::metadata(&parent)?.permissions();
        for mode in [0o500, 0o600] {
            fs::set_permissions(&parent, fs::Permissions::from_mode(mode))?;
            let result = state.register(&path, "mp4");
            fs::set_permissions(&parent, original.clone())?;
            assert_eq!(
                result.unwrap_err().to_string(),
                "The export folder is not writable or searchable. Choose another folder."
            );
            assert!(state.staged.is_none());
        }
        assert_eq!(fs::read_dir(parent)?.count(), 0);
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn registration_refuses_acl_denying_file_add_with_search_access() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        let status = std::process::Command::new("/bin/chmod")
            .args(["+a", "everyone deny add_file"])
            .arg(&parent)
            .status()?;
        assert!(status.success());
        let path = parent.join("clip.mp4");
        assert_eq!(
            fs::metadata(&path).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
        let mut state = State::default();
        assert_eq!(
            state.register(&path, "mp4").unwrap_err().to_string(),
            "The export folder is not writable or searchable. Choose another folder."
        );
        assert!(state.staged.is_none());
        assert_eq!(fs::read_dir(parent)?.count(), 0);
        Ok(())
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn export_accepts_acl_allowing_file_add_and_search_without_subdirectory_add() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?.join("destination");
        fs::create_dir(&parent)?;
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o500))?;
        let status = std::process::Command::new("/bin/chmod")
            .args(["+a", "everyone allow add_file,search"])
            .arg(&parent)
            .status()?;
        assert!(status.success());
        assert_eq!(
            fs::create_dir(parent.join("subdir")).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        let path = parent.join("clip.mp4");
        let cleanup = Cleanup::default();
        let id = cleanup.lock().register(&path, "mp4")?;
        cleanup.lock().write(id, 0, b"export")?;
        cleanup.commit(id, File::sync_all)?;
        assert_eq!(fs::read(&path)?, b"export");
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
        Ok(())
    }

    #[test]
    fn registration_refuses_destination_created_after_picker_precheck() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        let path = parent.join("clip.webm");
        let mut state = State::default();
        state.check_available()?;
        fs::write(&path, b"original")?;
        assert_eq!(
            state.register(&path, "webm").unwrap_err().to_string(),
            OCCUPIED
        );
        assert!(state.staged.is_none());
        assert_eq!(fs::read(path)?, b"original");
        assert_eq!(fs::read_dir(parent)?.count(), 1);
        Ok(())
    }

    #[test]
    fn commit_refuses_destination_created_after_registration() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        let path = parent.join("clip.mp4");
        let mut state = State::default();
        let id = state.register(&path, "mp4")?;
        state.write(id, 0, b"export")?;
        fs::write(&path, b"external edit")?;
        assert_eq!(state.take(id)?.commit().unwrap_err().to_string(), OCCUPIED);
        assert_eq!(fs::read(&path)?, b"external edit");
        assert_eq!(fs::read_dir(&parent)?.count(), 1);
        Ok(())
    }

    #[test]
    fn publish_preserves_destination_changed_after_precheck() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        let path = parent.join("clip.mp4");
        let mut state = State::default();
        let id = state.register(&path, "mp4")?;
        state.write(id, 0, b"export")?;
        let staged = state.take(id)?;
        staged.check_destination()?;
        fs::write(&path, b"external edit")?;
        assert_eq!(staged.publish().unwrap_err().to_string(), OCCUPIED);
        drop(staged);
        assert_eq!(fs::read(&path)?, b"external edit");
        assert_eq!(fs::read_dir(&parent)?.count(), 1);
        Ok(())
    }

    #[test]
    fn symlinks_and_replaced_parent_are_rejected() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let parent = root.join("destination");
        fs::create_dir(&parent)?;
        fs::write(root.join("outside.png"), b"outside")?;
        symlink(root.join("outside.png"), parent.join("link.png"))?;
        symlink(&parent, root.join("link"))?;
        let mut state = State::default();
        assert!(state.register(&parent.join("link.png"), "png").is_err());
        assert!(state.register(&root.join("link/new.png"), "png").is_err());
        let id = state.register(&parent.join("new.png"), "png")?;
        state.write(id, 0, b"export")?;
        fs::rename(&parent, root.join("moved"))?;
        fs::create_dir(&parent)?;
        assert!(state.take(id)?.commit().is_err());
        assert_eq!(fs::read(root.join("outside.png"))?, b"outside");
        assert_eq!(fs::read_dir(&parent)?.count(), 0);
        assert_eq!(fs::read_dir(root.join("moved"))?.count(), 1);
        Ok(())
    }

    #[test]
    fn partial_write_and_sync_enospc_clear_active_save_and_remove_stage() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let target = scratch.path().canonicalize()?.join("full.mp4");
        let cleanup = Cleanup::default();
        let id = cleanup.lock().register(&target, "mp4")?;
        let stage = cleanup.lock().active(id)?.stage_path.clone();
        let error = cleanup
            .lock()
            .write_with(id, 0, b"export", |file, bytes, offset| {
                file.write_all_at(&bytes[..2], offset)?;
                Err(io::Error::from_raw_os_error(libc::ENOSPC))
            })
            .unwrap_err();
        assert_eq!(
            error.downcast_ref::<io::Error>().unwrap().raw_os_error(),
            Some(libc::ENOSPC)
        );
        assert!(cleanup.lock().active(id).is_err());
        assert!(!stage.exists());
        assert!(!target.exists());

        let id = cleanup.lock().register(&target, "mp4")?;
        cleanup.lock().write(id, 0, b"export")?;
        let stage = cleanup.lock().active(id)?.stage_path.clone();
        let error = cleanup
            .commit(id, |file| {
                assert_eq!(file.metadata()?.len(), 6);
                Err(io::Error::from_raw_os_error(libc::ENOSPC))
            })
            .unwrap_err();
        assert_eq!(
            error.downcast_ref::<io::Error>().unwrap().raw_os_error(),
            Some(libc::ENOSPC)
        );
        assert!(cleanup.lock().active(id).is_err());
        assert!(!stage.exists());
        assert!(!target.exists());
        Ok(())
    }

    #[test]
    fn post_publish_move_reports_ambiguity_and_preserves_both_folders() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let parent = root.join("destination");
        let path = parent.join("clip.mp4");
        let moved = root.join("moved");
        fs::create_dir(&parent)?;
        let mut state = State::default();
        let id = state.register(&path, "mp4")?;
        state.write(id, 0, b"export")?;
        let staged = state.take(id)?;
        let private_path = staged.stage_path.clone();
        let result = staged.commit_with(|staged| {
            staged.publish()?;
            fs::rename(&parent, &moved)?;
            fs::create_dir(&parent)?;
            fs::write(&path, b"other save")?;
            Ok(())
        });
        assert_eq!(result.unwrap_err().to_string(), AMBIGUOUS);
        assert_eq!(fs::read(moved.join("clip.mp4"))?, b"export");
        assert_eq!(fs::read(path)?, b"other save");
        assert!(!private_path.exists());
        Ok(())
    }

    #[test]
    fn abort_preserves_replaced_stage_file() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?.join("clip.mp4");
        let staged = Staged::new(Uuid::new_v4(), &path, "mp4")?;
        let stage = staged.stage_path.clone();
        let file = stage.join(stage_leaf());
        fs::remove_file(&file)?;
        fs::write(&file, b"replacement")?;
        assert!(staged.discard().is_err());
        assert_eq!(fs::read(&file)?, b"replacement");
        assert!(!path.exists());
        fs::remove_file(file)?;
        fs::remove_dir(stage)?;
        Ok(())
    }

    #[test]
    fn commit_and_drop_leave_shared_stage_untouched() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?.join("clip.mp4");
        let mut state = State::default();
        let id = state.register(&path, "mp4")?;
        state.write(id, 0, b"export")?;
        let staged = state.take(id)?;
        let stage = staged.stage_path.clone();
        let file = stage.join(stage_leaf());
        fs::set_permissions(&stage, fs::Permissions::from_mode(0o777))?;
        assert_eq!(staged.commit().unwrap_err().to_string(), PRIVATE);
        assert_eq!(fs::read(&file)?, b"export");
        assert!(!path.exists());
        fs::remove_file(file)?;
        fs::remove_dir(stage)?;
        Ok(())
    }

    #[test]
    fn shutdown_leaves_replacement_stage_directory_untouched() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?.join("clip.mp4");
        let cleanup = Cleanup::default();
        let id = cleanup.lock().register(&path, "mp4")?;
        let stage = cleanup.lock().active(id)?.stage_path.clone();
        let moved = stage.with_extension("moved");
        fs::rename(&stage, &moved)?;
        fs::create_dir(&stage)?;
        fs::write(stage.join(stage_leaf()), b"replacement")?;
        cleanup.shutdown();
        assert_eq!(fs::read(stage.join(stage_leaf()))?, b"replacement");
        assert!(moved.join(stage_leaf()).exists());
        assert!(!path.exists());
        for dir in [stage, moved] {
            fs::remove_file(dir.join(stage_leaf()))?;
            fs::remove_dir(dir)?;
        }
        Ok(())
    }

    fn abort_after_chmod(parent: &Path, expected_stage_base: Option<&Path>) -> Result<()> {
        let path = parent.join("aborted.mp4");
        let mut state = State::default();
        let id = state.register(&path, "mp4")?;
        state.write(id, 0, b"partial")?;
        let staged = state.take(id)?;
        let stage = staged.stage_path.clone();
        assert!(stage.join(stage_leaf()).is_file());
        assert!(!stage.starts_with(parent));
        if let Some(base) = expected_stage_base {
            assert_eq!(stage.parent(), Some(base));
        }
        let permissions = fs::metadata(parent)?.permissions();
        fs::set_permissions(parent, fs::Permissions::from_mode(0o500))?;
        let probe = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path);
        let discarded = staged.discard();
        fs::set_permissions(parent, permissions)?;
        assert_eq!(probe.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        discarded?;
        assert!(!stage.join(stage_leaf()).exists());
        assert!(!stage.exists());
        assert!(!path.exists());
        Ok(())
    }

    #[test]
    fn abort_after_destination_loses_write_permission() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        abort_after_chmod(&scratch.path().canonicalize()?, None)
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires P0_TEST_VOLUME on a writable second volume"]
    fn cross_volume_save_and_abort_after_chmod() -> Result<()> {
        let root = PathBuf::from(std::env::var_os("P0_TEST_VOLUME").ok_or("Set P0_TEST_VOLUME.")?);
        assert!(root.is_absolute());
        let root = root.canonicalize()?;
        let tmp_device = fs::metadata(std::env::temp_dir())?.dev();
        assert_ne!(fs::metadata(&root)?.dev(), tmp_device);
        let scratch = tempfile::tempdir_in(&root)?;
        let private_root = scratch.path().join("private-root");
        fs::create_dir(&private_root)?;
        fs::set_permissions(&private_root, fs::Permissions::from_mode(0o700))?;
        let shared = private_root.join("shared");
        fs::create_dir(&shared)?;
        fs::set_permissions(&shared, fs::Permissions::from_mode(0o777))?;
        let parent = shared.join("destination");
        fs::create_dir(&parent)?;
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o700))?;
        let path = parent.join("clip.mp4");
        let cleanup = Cleanup::default();
        let id = cleanup.lock().register(&path, "mp4")?;
        cleanup.lock().write(id, 0, b"cross volume export")?;
        let stage = cleanup.lock().active(id)?.stage_path.clone();
        assert_eq!(fs::metadata(&stage)?.dev(), fs::metadata(&parent)?.dev());
        assert_eq!(stage.parent(), Some(private_root.as_path()));
        cleanup.commit(id, File::sync_all)?;
        assert_eq!(fs::read(&path)?, b"cross volume export");
        assert_eq!(fs::metadata(&path)?.dev(), fs::metadata(&root)?.dev());
        assert!(!stage.exists());
        abort_after_chmod(&parent, Some(&private_root))
    }

    #[test]
    fn invalid_names_payloads_and_oversized_chunks_are_rejected() -> Result<()> {
        for name in [
            "../clip.mp4",
            "folder/clip.mp4",
            "folder\\clip.mp4",
            "/clip.mp4",
            "clip\n.mp4",
            "clip.mp3",
            "clip",
            ".mp4",
        ] {
            assert!(suggested_name(name).is_err(), "{name}");
        }
        assert_eq!(suggested_name(" .Clip .OGG")?, ("Clip.ogg".into(), "ogg"));
        assert!(parse::<Pick>(json!({ "name": "clip.mp4", "path": "/tmp/clip.mp4" })).is_err());
        assert!(parse::<SaveId>(json!({ "id": "invalid" })).is_err());
        let id = Uuid::new_v4();
        for offset in [json!(-1), json!(1.5), json!("0")] {
            assert!(
                parse::<WriteChunk>(json!({ "id": id, "offset": offset, "base64": "" })).is_err()
            );
        }
        assert!(decode_chunk("AA=Z").is_err());
        assert_eq!(
            decode_chunk(&STANDARD.encode(vec![0; CHUNK_SIZE]))?.len(),
            CHUNK_SIZE
        );
        assert!(decode_chunk(&STANDARD.encode(vec![0; CHUNK_SIZE + 1])).is_err());
        let scratch = tempfile::tempdir()?;
        let parent = scratch.path().canonicalize()?;
        assert!(
            State::default()
                .register(&parent.join("clip.mov"), "mp4")
                .is_err()
        );
        assert_eq!(fs::read_dir(parent)?.count(), 0);
        Ok(())
    }
}
