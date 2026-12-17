use crate::{
    compiler,
    scoped_fs::{Folder, Result, checked_relative},
};
use rustix::fs::FileType;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

const ENTRIES: [&str; 4] = ["index.tsx", "index.ts", "index.jsx", "index.js"];
const MANIFEST: &str = "assets.yml";
const PACKAGE: &str = "package.json";
const DRAFTS: &str = "Drafts";
const MAX_SOURCE: usize = 512 * 1024;
pub const MEDIA_FOLDER: &str = "assets";
const MAX_SNAPSHOT: usize = 8 * 1024 * 1024;
const MAX_PATHS: usize = 8192;
// Folder::names caps all entries in a directory, including recovery files.
const MAX_DIRECTORY_ENTRIES: usize = 4096;
const STARTER: &str = r##"export default function Project() {
  return (
    <stage id="stage" background="#161616">
      <scene id="scene" duration={5} />
    </stage>
  );
}
"##;

pub(crate) fn source_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext, "tsx" | "ts" | "jsx" | "js"))
}

fn json_file(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "json")
        && !path
            .as_os_str()
            .as_encoded_bytes()
            .eq_ignore_ascii_case(PACKAGE.as_bytes())
}

fn ignored(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "cache" | "dist")
}

fn is_recovery_file(folder: &Folder, name: &str, at_root: bool) -> Result<bool> {
    let Some(suffix) = name.strip_prefix(".orbital-recovery-") else {
        return Ok(false);
    };
    // Multi-file recovery journals are written at the project root.
    let id = if at_root {
        suffix.strip_suffix(".json").unwrap_or(suffix)
    } else {
        suffix
    };
    let Ok(uuid) = Uuid::try_parse(id) else {
        return Ok(false);
    };
    Ok(uuid.get_version() == Some(uuid::Version::Random)
        && uuid.get_variant() == uuid::Variant::RFC4122
        && uuid.hyphenated().encode_lower(&mut Uuid::encode_buffer()) == id
        && folder.metadata(Path::new(name))?.is_some_and(|stat| {
            FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile && stat.st_nlink == 1
        }))
}

fn path_text(path: &Path) -> Result<&str> {
    path.to_str()
        .ok_or_else(|| "Project paths must be valid UTF-8.".into())
}

pub(crate) fn validate_sources(entry: &str, sources: &BTreeMap<String, String>) -> Result<()> {
    if !source_file(Path::new(entry)) || !sources.contains_key(entry) || sources.len() > MAX_PATHS {
        return Err("Invalid compiler snapshot.".into());
    }
    let mut bytes = 0;
    for (name, source) in sources {
        let path = Path::new(name);
        checked_relative(path)?;
        if !(source_file(path) || json_file(path))
            || path.components().count() > 25
            || name.split('/').any(ignored)
        {
            return Err("Invalid compiler source filename.".into());
        }
        if source.len() > MAX_SOURCE {
            return Err("Project source exceeds the supported size.".into());
        }
        bytes += source.len();
        if bytes > MAX_SNAPSHOT {
            return Err("Project source snapshot is too large.".into());
        }
    }
    Ok(())
}

#[derive(Clone, PartialEq, Debug)]
pub struct Snapshot {
    pub entry: String,
    pub sources: BTreeMap<String, String>,
    package: Option<Vec<u8>>,
    manifest: Option<Vec<u8>>,
}

impl Snapshot {
    pub fn read(root: &Folder) -> Result<Self> {
        let mut sources = BTreeMap::new();
        let (mut bytes, mut paths) = (0, 0);
        let mut json_paths = BTreeSet::new();
        Self::read_sources(
            root,
            Path::new(""),
            &mut sources,
            &mut json_paths,
            &mut bytes,
            &mut paths,
        )?;
        let package = root.read(Path::new(PACKAGE), MAX_SOURCE)?;
        let record: Value = package
            .as_deref()
            .map(serde_json::from_slice)
            .transpose()?
            .unwrap_or(Value::Null);
        let entry = match record.get("main").and_then(Value::as_str) {
            Some(main) => {
                let main = main.strip_prefix("./").unwrap_or(main);
                checked_relative(Path::new(main))?;
                if !sources.contains_key(main) {
                    return Err("The project main entry must be a regular JSX, JS or TypeScript file inside the project.".into());
                }
                main
            }
            None => ENTRIES.into_iter().find(|entry| sources.contains_key(*entry))
                .ok_or("No project entry was found. Choose a folder with index.tsx, index.ts, index.jsx or index.js.")?,
        };
        if !json_paths.is_empty() {
            let imports = compiler::json_imports(entry, &sources)?;
            for path in imports.values().flatten().collect::<BTreeSet<_>>() {
                if !json_paths.contains(path) {
                    continue;
                }
                let data = root
                    .read(Path::new(path), MAX_SOURCE)?
                    .ok_or("Project JSON changed during snapshot.")?;
                bytes += data.len();
                if bytes > MAX_SNAPSHOT {
                    return Err("Project source snapshot is too large.".into());
                }
                sources.insert(path.clone(), String::from_utf8(data)?);
            }
        }
        Ok(Self {
            entry: entry.to_owned(),
            sources,
            package,
            manifest: root.read(Path::new(MANIFEST), MAX_SOURCE)?,
        })
    }

    fn read_sources(
        folder: &Folder,
        prefix: &Path,
        sources: &mut BTreeMap<String, String>,
        json_paths: &mut BTreeSet<String>,
        bytes: &mut usize,
        paths: &mut usize,
    ) -> Result<()> {
        let depth = prefix.components().count();
        let at_root = depth == 0;
        for name in folder.names()? {
            if depth > 24 {
                return Err("Project hierarchy exceeds the supported size.".into());
            }
            if is_recovery_file(folder, &name, at_root)? {
                continue;
            }
            *paths += 1;
            if *paths > MAX_PATHS {
                return Err("Project hierarchy exceeds the supported size.".into());
            }
            if at_root && (name.starts_with(".babelrc") || name.starts_with("babel.config.")) {
                return Err(
                    "Custom Babel configuration requires npm run dev:desktop:electron.".into(),
                );
            }
            if ignored(&name) {
                continue;
            }
            let leaf = Path::new(&name);
            let path = prefix.join(leaf);
            let Some(stat) = folder.metadata(leaf)? else {
                continue;
            };
            match FileType::from_raw_mode(stat.st_mode) {
                FileType::Directory => Self::read_sources(
                    &folder.child(leaf)?,
                    &path,
                    sources,
                    json_paths,
                    bytes,
                    paths,
                )?,
                FileType::RegularFile if source_file(leaf) => {
                    let source = folder
                        .read(leaf, MAX_SOURCE)?
                        .ok_or("Project source changed during snapshot.")?;
                    *bytes += source.len();
                    if *bytes > MAX_SNAPSHOT {
                        return Err("Project source snapshot is too large.".into());
                    }
                    sources.insert(path_text(&path)?.to_owned(), String::from_utf8(source)?);
                }
                FileType::Symlink if source_file(leaf) => {
                    return Err("Linked project source files are not supported.".into());
                }
                _ if json_file(&path) => {
                    if let Some(path) = path.to_str() {
                        json_paths.insert(path.to_owned());
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn check_json_edits(
        &self,
        imports: &BTreeMap<String, BTreeSet<String>>,
        edited: &BTreeMap<String, BTreeSet<String>>,
    ) -> Result<()> {
        for (file, paths) in edited {
            if paths.iter().any(|path| {
                !self.sources.contains_key(path)
                    && !imports.get(file).is_some_and(|paths| paths.contains(path))
            }) {
                return Err("Edit imports JSON outside the approved snapshot.".into());
            }
        }
        Ok(())
    }

    fn retain_json(&mut self, imports: &BTreeMap<String, BTreeSet<String>>) {
        let paths: BTreeSet<_> = imports.values().flatten().collect();
        self.sources
            .retain(|file, _| source_file(Path::new(file)) || paths.contains(file));
    }

    pub fn record(&self) -> Result<Value> {
        Ok(self
            .package
            .as_deref()
            .map(serde_json::from_slice)
            .transpose()?
            .unwrap_or_else(|| json!({})))
    }

    pub fn bytes(&self, path: &str) -> Option<&[u8]> {
        match path {
            PACKAGE => self.package.as_deref(),
            MANIFEST => self.manifest.as_deref(),
            _ => self.sources.get(path).map(|text| text.as_bytes()),
        }
    }
}

pub struct Project {
    pub path: PathBuf,
    pub root: Folder,
    pub draft: bool,
    pub approved: Snapshot,
    pub denied: Option<Snapshot>,
    pub write_failed: bool,
    id: String,
}

impl Project {
    pub fn open(path: PathBuf) -> Result<Self> {
        let root = Folder::open(&path)?;
        let approved = Snapshot::read(&root)?;
        Self::from_snapshot(path, root, false, approved)
    }

    fn from_snapshot(path: PathBuf, root: Folder, draft: bool, approved: Snapshot) -> Result<Self> {
        let record = approved.record()?;
        let id = record["projectId"]
            .as_str()
            .filter(|id| {
                !id.is_empty()
                    && id.len() <= 128
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            })
            .map(str::to_owned)
            .unwrap_or_else(|| {
                Uuid::new_v5(&Uuid::NAMESPACE_URL, path.as_os_str().as_encoded_bytes())
                    .simple()
                    .to_string()
            });
        Ok(Self {
            path,
            root,
            draft,
            approved,
            denied: None,
            write_failed: false,
            id,
        })
    }

    pub fn create(data: &Path) -> Result<Self> {
        std::fs::create_dir_all(data)?;
        let drafts = data.canonicalize()?.join(DRAFTS);
        match std::fs::create_dir(&drafts) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.into()),
        }
        let id = Uuid::new_v4().simple().to_string();
        let folder = Folder::open(&drafts)?.make_child(Path::new(&id))?;
        let record = json!({
            "name": "untitled", "displayName": "Untitled", "projectId": id,
            "private": true, "type": "module", "main": ENTRIES[0],
            "devDependencies": { "@diffusionstudio/jsx": "0.216.0", "solid-js": "^1.9.0" }
        });
        let package = serde_json::to_vec_pretty(&record)?;
        let manifest = b"version: 1\nfolders: []\nassets: []\n".to_vec();
        folder.create(Path::new(PACKAGE), &package)?;
        folder.create(Path::new(ENTRIES[0]), STARTER.as_bytes())?;
        folder.create(Path::new(MANIFEST), &manifest)?;
        let approved = Snapshot {
            entry: ENTRIES[0].into(),
            sources: BTreeMap::from([(ENTRIES[0].into(), STARTER.into())]),
            package: Some(package),
            manifest: Some(manifest),
        };
        Self::from_snapshot(drafts.join(id), folder, true, approved)
    }

    pub fn open_draft(data: &Path, path: &Path) -> Result<Option<Self>> {
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            return Ok(None);
        };
        let Ok(id) = Uuid::try_parse(name) else {
            return Ok(None);
        };
        if id.get_version() != Some(uuid::Version::Random)
            || id.get_variant() != uuid::Variant::RFC4122
            || id.simple().encode_lower(&mut Uuid::encode_buffer()) != name
        {
            return Ok(None);
        }
        let drafts = match data.canonicalize() {
            Ok(data) => data.join(DRAFTS),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        if path.as_os_str() != drafts.join(name).as_os_str() {
            return Ok(None);
        }
        let drafts = match Folder::open(&drafts) {
            Ok(folder) => folder,
            Err(error)
                if error.downcast_ref::<rustix::io::Errno>() == Some(&rustix::io::Errno::NOENT) =>
            {
                return Ok(None);
            }
            Err(error) => return Err(error),
        };
        let leaf = Path::new(name);
        if !drafts.metadata(leaf)?.is_some_and(|stat| {
            FileType::from_raw_mode(stat.st_mode) == FileType::Directory
                && stat.st_mode & 0o777 == 0o700
                && stat.st_uid == unsafe { libc::geteuid() }
        }) {
            return Ok(None);
        }
        let root = drafts.child(leaf)?;
        let approved = Snapshot::read(&root)?;
        if approved.record()?["projectId"].as_str() != Some(name) {
            return Ok(None);
        }
        Self::from_snapshot(path.to_path_buf(), root, true, approved).map(Some)
    }

    pub fn authorize(&self, dir: &Path) -> Result<()> {
        if self.path != dir || !self.root.same_directory(&Folder::open(dir)?)? {
            return Err(
                "Path does not name the active project. Restart Orbital to open another project."
                    .into(),
            );
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn byok_identity(&self) -> Result<Value> {
        self.authorize(&self.path)?;
        Ok(json!({"dir": self.path, "id": self.id}))
    }

    pub fn info(&self) -> Result<Value> {
        let name = self
            .path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Invalid project folder name.")?;
        let record = self.approved.record()?;
        let displayed = record["displayName"]
            .as_str()
            .map(str::trim)
            .filter(|name| !name.is_empty());
        let metadata = self.root.metadata(Path::new(&self.approved.entry))?;
        let modified = metadata
            .and_then(|stat| OffsetDateTime::from_unix_timestamp(stat.st_mtime).ok())
            .unwrap_or(OffsetDateTime::UNIX_EPOCH);
        let created = self
            .path
            .metadata()?
            .created()
            .map(OffsetDateTime::from)
            .unwrap_or(modified);
        Ok(json!({
            "id": self.id, "name": name, "displayName": displayed.unwrap_or(name), "dir": self.path,
            "entry": self.approved.entry, "draft": self.draft,
            "modifiedAt": modified.format(&Rfc3339)?, "createdAt": created.format(&Rfc3339)?
        }))
    }

    pub fn check_clean(&self) -> Result<()> {
        if Snapshot::read(&self.root)? != self.approved {
            return Err("Project files changed on disk. Reload and approve the new snapshot before writing.".into());
        }
        Ok(())
    }

    pub fn write_sources(&mut self, files: &BTreeMap<String, String>) -> Result<()> {
        if files.is_empty() {
            return Ok(());
        }
        self.authorize(&self.path)?;
        let mut edited = self.approved.clone();
        for (file, source) in files {
            checked_relative(Path::new(file))?;
            if !source_file(Path::new(file)) {
                return Err("Edit is outside the approved source files.".into());
            }
            let text = edited
                .sources
                .get_mut(file)
                .ok_or("Edit is outside the approved snapshot.")?;
            text.clone_from(source);
        }
        let mut imports = compiler::json_imports(&self.approved.entry, &self.approved.sources)?;
        let mut edited_imports = compiler::json_imports(&edited.entry, &edited.sources)?;
        edited.check_json_edits(&imports, &edited_imports)?;
        compiler::run(&edited, None)?
            .code
            .ok_or("Compiler returned no code.")?;
        self.check_clean()?;

        let mut recovery_slots = BTreeMap::new();
        for file in files.keys() {
            *recovery_slots
                .entry(Path::new(file).parent().unwrap())
                .or_insert(0) += 1;
        }
        if files.len() > 1 {
            // The bridge can keep a batch recovery journal after a failed exchange.
            *recovery_slots.entry(Path::new("")).or_insert(0) += 1;
        }
        for (parent, slots) in recovery_slots {
            let entries = if parent.as_os_str().is_empty() {
                self.root.names()?
            } else {
                self.root.child(parent)?.names()?
            };
            if entries.len() + slots > MAX_DIRECTORY_ENTRIES {
                return Err("Project directory has no room for edit recovery files.".into());
            }
        }

        // After any partial batch, source bytes are bounded by the larger endpoint.
        let mut writes: Vec<_> = files.iter().collect();
        writes.sort_by_key(|(file, source)| source.len() > self.approved.sources[*file].len());
        for (file, source) in writes {
            let baseline = &self.approved.sources[file];
            if let Err(error) = self.root.replace(
                Path::new(file),
                Some(baseline.as_bytes()),
                source.as_bytes(),
            ) {
                self.approved.retain_json(&imports);
                return Err(error);
            }
            self.approved.sources.insert(file.clone(), source.clone());
            imports.insert(
                file.clone(),
                edited_imports.remove(file).unwrap_or_default(),
            );
        }
        self.approved.retain_json(&imports);
        Ok(())
    }

    pub fn refresh_manifest(&mut self) -> Result<Value> {
        let manifest = self.root.read(Path::new(MANIFEST), MAX_SOURCE)?;
        let value = manifest
            .as_deref()
            .map(yaml::from_slice)
            .transpose()?
            .unwrap_or(Value::Null);
        self.approved.manifest = manifest;
        Ok(value)
    }

    pub fn write_document(&mut self, path: &str, bytes: &[u8]) -> Result<()> {
        self.check_clean()?;
        let target = match path {
            MANIFEST => &mut self.approved.manifest,
            PACKAGE => &mut self.approved.package,
            _ => return Err("Invalid project document.".into()),
        };
        self.root
            .replace(Path::new(path), target.as_deref(), bytes)?;
        *target = Some(bytes.to_vec());
        Ok(())
    }

    pub fn media_path<'a>(&self, input: &'a Path) -> Result<&'a Path> {
        let path = if input.is_absolute() {
            input
                .strip_prefix(&self.path)
                .map_err(|_| "Media path is outside the active project.")?
        } else {
            input
        };
        checked_relative(path)?;
        if path.iter().any(|part| part.to_str().is_none_or(ignored)) {
            return Err("Media path is outside the active project library.".into());
        }
        Ok(path)
    }

    pub fn save_as(&self, target: &Path, parent: &Folder) -> Result<Self> {
        if self.write_failed {
            return Err("A project write failed. Reload the project before saving a copy.".into());
        }
        self.save_snapshot_as(target, parent, self.approved.clone())
    }

    pub fn recover_copy(
        &self,
        target: &Path,
        parent: &Folder,
        changes: BTreeMap<String, Vec<u8>>,
    ) -> Result<Self> {
        let mut snapshot = self.approved.clone();
        for (path, content) in changes {
            match path.as_str() {
                PACKAGE => snapshot.package = Some(content),
                MANIFEST => snapshot.manifest = Some(content),
                _ if source_file(Path::new(&path)) => {
                    let source = snapshot
                        .sources
                        .get_mut(&path)
                        .ok_or("Recovery file is outside the approved project.")?;
                    *source = String::from_utf8(content)?;
                }
                _ => return Err("Recovery file is outside the approved project.".into()),
            }
        }
        let imports = compiler::json_imports(&self.approved.entry, &self.approved.sources)?;
        let edited_imports = compiler::json_imports(&snapshot.entry, &snapshot.sources)?;
        snapshot.check_json_edits(&imports, &edited_imports)?;
        snapshot.retain_json(&edited_imports);
        self.save_snapshot_as(target, parent, snapshot)
    }

    fn save_snapshot_as(
        &self,
        target: &Path,
        parent: &Folder,
        mut expected: Snapshot,
    ) -> Result<Self> {
        self.authorize(&self.path)?;
        self.check_clean()?;
        let leaf = Path::new(
            target
                .file_name()
                .ok_or("Choose a name for the new project folder.")?,
        );
        let parent_path = target
            .parent()
            .ok_or("Choose a parent folder for the new project.")?;
        if target.starts_with(&self.path)
            || !parent.same_directory(&Folder::open(parent_path)?)?
            || parent.metadata(leaf)?.is_some()
        {
            return Err("Choose a new folder outside the current project.".into());
        }
        let stage_name = format!(".orbital-save-{}", Uuid::new_v4());
        let stage = parent.make_child(Path::new(&stage_name))?;
        let mut paths = 0;
        // Keep the staging directory on failure so partial copies remain recoverable.
        copy_folder(&self.root, &stage, &mut paths, 0, false).map_err(|error| {
            format!("Save copy failed. Staged files are in {stage_name}: {error}")
        })?;
        for (file, source) in &expected.sources {
            if source_file(Path::new(file)) {
                stage.create(Path::new(file), source.as_bytes())?;
            }
        }
        if let Some(manifest) = &expected.manifest {
            stage.create(Path::new(MANIFEST), manifest)?;
        }
        let mut record = expected.record()?;
        let record = record.as_object_mut().ok_or("Invalid project package.")?;
        let name = path_text(leaf)?;
        record.insert("projectId".into(), json!(self.id));
        record.insert("displayName".into(), json!(name));
        let package = serde_json::to_vec_pretty(record)?;
        stage.create(Path::new(PACKAGE), &package)?;
        expected.package = Some(package);
        if Snapshot::read(&stage)? != expected {
            return Err(
                format!("Project changed during save. Staged files are in {stage_name}.").into(),
            );
        }
        self.check_clean()?;
        if !stage.same_directory(&parent.child(Path::new(&stage_name))?)? {
            return Err("Staged project folder changed before publication.".into());
        }
        parent.rename(Path::new(&stage_name), leaf, false)?;
        Self::from_snapshot(target.to_path_buf(), stage, false, expected)
    }
}

fn copy_folder(
    source: &Folder,
    target: &Folder,
    paths: &mut usize,
    depth: usize,
    media: bool,
) -> Result<()> {
    for name in source.names()? {
        if depth > 24 {
            return Err("Project hierarchy exceeds the supported size.".into());
        }
        if is_recovery_file(source, &name, depth == 0)? {
            continue;
        }
        *paths += 1;
        if *paths > MAX_PATHS {
            return Err("Project hierarchy exceeds the supported size.".into());
        }
        if (depth == 0 && matches!(name.as_str(), PACKAGE | MANIFEST))
            || (ignored(&name) && !matches!(name.as_str(), ".gitignore" | ".npmignore"))
        {
            continue;
        }
        let leaf = Path::new(&name);
        let stat = source
            .metadata(leaf)?
            .ok_or("Project file disappeared during save.")?;
        match FileType::from_raw_mode(stat.st_mode) {
            FileType::Directory => copy_folder(
                &source.child(leaf)?,
                &target.make_child(leaf)?,
                paths,
                depth + 1,
                depth == 0 && name == MEDIA_FOLDER,
            )?,
            FileType::RegularFile if !source_file(leaf) => source.copy_file(leaf, target, media)?,
            FileType::RegularFile => {}
            _ => {
                return Err(
                    "Save copy requires regular files and directories without links.".into(),
                );
            }
        }
    }
    Ok(())
}

pub fn millis(stat: &rustix::fs::Stat) -> i64 {
    stat.st_mtime.saturating_mul(1_000) + stat.st_mtime_nsec / 1_000_000
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    #[test]
    fn snapshot_approves_referenced_json_and_preserves_it_in_a_renamed_copy() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        let original = dir.join("Original");
        fs::create_dir_all(original.join("nested"))?;
        fs::write(original.join(PACKAGE), r#"{"main":"index.ts"}"#)?;
        fs::write(
            original.join("index.ts"),
            "export { default } from './nested/component';",
        )?;
        fs::write(
            original.join("nested/component.ts"),
            "import cues from '../sound-cues.json'; export default () => cues;",
        )?;
        fs::write(original.join("sound-cues.json"), "[42]")?;
        fs::write(original.join("unrelated.json"), vec![b' '; MAX_SOURCE + 1])?;

        let mut project = Project::open(original.clone())?;
        assert_eq!(project.approved.sources["sound-cues.json"], "[42]");
        assert!(!project.approved.sources.contains_key(PACKAGE));
        assert!(!project.approved.sources.contains_key("unrelated.json"));
        assert!(compiler::run(&project.approved, None)?.code.is_some());
        assert!(
            project
                .write_sources(&BTreeMap::from([("sound-cues.json".into(), "[]".into())]))
                .is_err()
        );

        let copy = project.save_as(&dir.join("Renamed"), &Folder::open(&dir)?)?;
        assert_eq!(copy.approved.record()?["displayName"], "Renamed");
        assert_eq!(copy.approved.sources["sound-cues.json"], "[42]");
        assert!(!copy.approved.sources.contains_key(PACKAGE));

        project.write_sources(&BTreeMap::from([(
            "nested/component.ts".into(),
            "export default () => [];".into(),
        )]))?;
        assert!(!project.approved.sources.contains_key("sound-cues.json"));
        project.check_clean()?;

        fs::write(
            copy.path.join("sound-cues.json"),
            vec![b' '; MAX_SOURCE + 1],
        )?;
        let error = Snapshot::read(&copy.root).unwrap_err();
        assert!(
            error.to_string().contains("exceeds the supported size"),
            "{error}"
        );
        Ok(())
    }

    #[test]
    fn drafts_resolve_the_app_data_ancestor_only() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        let home = dir.join("home");
        fs::create_dir(&home)?;
        let linked_home = dir.join("linked-home");
        symlink(&home, &linked_home)?;
        let data = linked_home.join("app-data");

        let draft = Project::create(&data)?;
        let path = draft.path.clone();
        assert!(path.starts_with(home.join("app-data").join(DRAFTS)));
        drop(draft);
        let reopened = Project::open_draft(&data, &path)?.expect("draft should reopen");
        reopened.authorize(&path)?;
        drop(reopened);
        let name = path.file_name().unwrap();
        assert!(Project::open_draft(&data, &data.join(DRAFTS).join(name))?.is_none());

        let moved_draft = dir.join("moved-draft");
        fs::rename(&path, &moved_draft)?;
        symlink(&moved_draft, &path)?;
        assert!(Project::open_draft(&data, &path)?.is_none());

        let drafts = path.parent().unwrap();
        let moved_drafts = dir.join("moved-drafts");
        fs::rename(drafts, &moved_drafts)?;
        symlink(&moved_drafts, drafts)?;
        assert!(Project::create(&data).is_err());
        assert!(Project::open_draft(&data, &path).is_err());
        Ok(())
    }

    #[test]
    fn source_write_reopens_at_the_project_path_limit() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        let left = dir.join("left");
        let right = dir.join("right");
        fs::create_dir(&left)?;
        fs::create_dir(&right)?;
        fs::write(dir.join("index.tsx"), STARTER)?;
        let root_entries = MAX_DIRECTORY_ENTRIES - 2;
        for (folder, entries) in [
            (&dir, root_entries - 3),
            (&left, 2048),
            (&right, MAX_PATHS - root_entries - 2048),
        ] {
            for i in 0..entries {
                fs::write(folder.join(format!("asset-{i}")), [])?;
            }
        }

        let mut project = Project::open(dir.clone())?;
        let proposed = STARTER.replace("#161616", "#292929");
        project.write_sources(&BTreeMap::from([("index.tsx".into(), proposed.clone())]))?;
        assert_eq!(
            Project::open(dir.clone())?.approved.sources["index.tsx"],
            proposed
        );
        let recovery = project
            .root
            .names()?
            .into_iter()
            .find(|name| name.starts_with(".orbital-recovery-") && !name.ends_with(".json"))
            .expect("source recovery file");
        assert_eq!(fs::read(dir.join(recovery))?, STARTER.as_bytes());

        let journal = dir.join(format!(".orbital-recovery-{}.json", Uuid::new_v4()));
        fs::write(&journal, "{}")?;
        let error = project
            .write_sources(&BTreeMap::from([("index.tsx".into(), STARTER.into())]))
            .unwrap_err()
            .to_string();
        assert!(error.contains("no room for edit recovery files"), "{error}");
        assert_eq!(
            Project::open(dir.clone())?.approved.sources["index.tsx"],
            proposed
        );
        assert_eq!(fs::read(journal)?, b"{}");

        fs::write(left.join(".orbital-recovery-lookalike"), [])?;
        let error = Project::open(dir).err().expect("path budget exceeded");
        assert!(error.to_string().contains("hierarchy exceeds"), "{error}");
        Ok(())
    }

    #[test]
    fn partial_source_write_reopens_at_the_snapshot_byte_limit() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        let blocked = dir.join("z");
        fs::create_dir(&blocked)?;
        let original = "export {}; ";
        fs::write(dir.join("index.tsx"), STARTER)?;
        for path in ["a.ts", "m.ts", "z/shrink.ts"] {
            fs::write(dir.join(path), original)?;
        }
        let filler = " ".repeat(MAX_SOURCE);
        for i in 0..MAX_SNAPSHOT / MAX_SOURCE - 1 {
            fs::write(dir.join(format!("padding-{i}.ts")), &filler)?;
        }
        fs::write(
            dir.join("padding-last.ts"),
            &filler[..MAX_SOURCE - STARTER.len() - 3 * original.len()],
        )?;
        let mut project = Project::open(dir.clone())?;
        let files = BTreeMap::from([
            ("a.ts".into(), format!("{original}  ")),
            ("m.ts".into(), original.trim_end().into()),
            ("z/shrink.ts".into(), original.trim_end().into()),
        ]);
        let permissions = fs::metadata(&blocked)?.permissions();
        fs::set_permissions(&blocked, fs::Permissions::from_mode(0o500))?;
        let result = project.write_sources(&files);
        fs::set_permissions(&blocked, permissions)?;
        let error = result.unwrap_err();
        assert_eq!(
            error.downcast_ref::<rustix::io::Errno>(),
            Some(&rustix::io::Errno::ACCESS),
            "{error}"
        );

        let reopened = Project::open(dir.clone())?;
        assert_eq!(reopened.approved, project.approved);
        assert_eq!(reopened.approved.sources["a.ts"], original);
        assert_eq!(reopened.approved.sources["z/shrink.ts"], original);
        assert_eq!(reopened.approved.sources["m.ts"], original.trim_end());
        let recovery = reopened
            .root
            .names()?
            .into_iter()
            .find(|name| name.starts_with(".orbital-recovery-"))
            .expect("source recovery file");
        assert_eq!(fs::read(dir.join(recovery))?, original.as_bytes());
        Ok(())
    }

    #[test]
    fn source_write_preflights_the_entire_batch() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let dir = scratch.path().canonicalize()?;
        let entry = dir.join("index.tsx");
        let other = dir.join("z.ts");
        std::fs::write(&entry, STARTER)?;
        std::fs::write(&other, "export {};")?;

        // Leave enough space for either replacement alone, but not for both.
        let padding = " ".repeat(MAX_SOURCE);
        for i in 0..MAX_SNAPSHOT / MAX_SOURCE - 1 {
            std::fs::write(dir.join(format!("padding-{i}.ts")), &padding)?;
        }
        let mut project = Project::open(dir)?;
        let baseline = project.approved.clone();
        let proposed = STARTER.replace("#161616", "#292929");
        let mut large_entry = proposed.clone();
        large_entry.push_str(&padding[..MAX_SOURCE - large_entry.len()]);

        for (first, second, expected) in [
            (proposed.clone(), format!("{padding} "), "source exceeds"),
            (large_entry, padding, "snapshot is too large"),
            (
                format!("import './z';\n{proposed}"),
                "export {".into(),
                "z.ts:1:",
            ),
        ] {
            let files = BTreeMap::from([("index.tsx".into(), first), ("z.ts".into(), second)]);
            let error = project.write_sources(&files).unwrap_err().to_string();
            assert!(error.contains(expected), "{error}");
            assert_eq!(std::fs::read_to_string(&entry)?, STARTER);
            assert_eq!(std::fs::read_to_string(&other)?, "export {};");
            assert_eq!(project.approved, baseline);
            project.check_clean()?;
        }
        Ok(())
    }
}
