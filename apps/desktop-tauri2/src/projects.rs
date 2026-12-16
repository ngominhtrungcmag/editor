use crate::{
    compiler,
    scoped_fs::{Folder, Result, checked_relative},
};
use rustix::fs::FileType;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io,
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
#[cfg(any(not(feature = "packaged-smoke"), test))]
const STARTER: &str = r##"export default function Project() {
  return (
    <stage id="stage" background="#161616">
      <scene id="scene" duration={5} />
    </stage>
  );
}
"##;
#[cfg(all(feature = "packaged-smoke", not(test)))]
const STARTER: &str = include_str!("../tests/fixtures/smoke-scene.tsx");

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

#[cfg(any(target_os = "macos", test))]
fn cloud_sync_kind(
    path: &Path,
    home: &Path,
    domains: impl Fn(&Path) -> Option<String>,
) -> Option<&'static str> {
    fn resolved(path: &Path) -> PathBuf {
        path.ancestors()
            .find_map(|head| {
                Some(
                    head.canonicalize()
                        .ok()?
                        .join(path.strip_prefix(head).ok()?),
                )
            })
            .unwrap_or_else(|| path.to_path_buf())
    }
    let real = resolved(path);
    let mobile = home.join("Library/Mobile Documents");
    let icloud = mobile.join("com~apple~CloudDocs");
    if real.starts_with(resolved(&mobile))
        || (["Desktop", "Documents"]
            .iter()
            .any(|name| real.starts_with(resolved(&home.join(name))))
            && ["Desktop", "Documents"]
                .iter()
                .any(|name| icloud.join(name).is_dir()))
    {
        return Some("iCloud Drive");
    }
    const PROVIDERS: [(&str, &str); 5] = [
        ("com.apple.CloudDocs", "iCloud Drive"),
        ("com.google.drivefs", "Google Drive"),
        ("com.dropbox", "Dropbox"),
        ("com.microsoft.OneDrive", "OneDrive"),
        ("com.box", "Box"),
    ];
    if let Some(domain) = real
        .ancestors()
        .filter_map(domains)
        .find(|domain| !domain.is_empty())
    {
        return Some(
            PROVIDERS
                .iter()
                .find(|(prefix, _)| domain.starts_with(prefix))
                .map_or("a cloud sync service", |(_, label)| *label),
        );
    }
    let storage = resolved(&home.join("Library/CloudStorage"));
    if let Ok(relative) = real.strip_prefix(storage) {
        let name = relative
            .iter()
            .next()
            .and_then(|name| name.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        return Some(if name.starts_with("dropbox") {
            "Dropbox"
        } else if name.starts_with("onedrive") {
            "OneDrive"
        } else if name.starts_with("googledrive") {
            "Google Drive"
        } else if name.starts_with("box") {
            "Box"
        } else {
            "a cloud sync service"
        });
    }
    for (folder, service) in [
        ("Dropbox", "Dropbox"),
        ("OneDrive", "OneDrive"),
        ("Google Drive", "Google Drive"),
    ] {
        if real.starts_with(resolved(&home.join(folder))) {
            return Some(service);
        }
    }
    None
}

pub(crate) fn confirm_cloud_location(_path: &Path) -> Result<bool> {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        let home = std::env::var_os("HOME").ok_or("Could not determine the home folder.")?;
        if let Some(service) = cloud_sync_kind(_path, Path::new(&home), |path| {
            let mut bytes = [0u8; 1024];
            let size =
                rustix::fs::getxattr(path, "com.apple.file-provider-domain-id", &mut bytes[..])
                    .ok()?;
            Some(std::str::from_utf8(&bytes[..size]).ok()?.trim().to_owned())
        }) {
            let result = std::process::Command::new("/usr/bin/osascript")
                .args(["-e", r#"on run argv
    try
        display alert "This folder is synced" message ((item 1 of argv) & " syncs this folder. Sync conflicts can undo edits, lose work, or prevent the project from building.") as warning buttons {"Cancel", "Use Anyway"} default button "Cancel" cancel button "Cancel"
        return button returned of result
    on error messageText number errorNumber
        if errorNumber is -128 then return "Cancel"
        error messageText number errorNumber
    end try
end run"#, service])
                .output()?;
            return match (result.status.success(), result.stdout.as_slice()) {
                (true, b"Use Anyway\n") => Ok(true),
                (true, b"Cancel\n") => Ok(false),
                _ => Err("Could not display the cloud sync warning.".into()),
            };
        }
    }
    Ok(true)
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
        Self::read_project(root, false).map(|(snapshot, _)| snapshot)
    }

    fn read_project(root: &Folder, init: bool) -> Result<(Self, bool)> {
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
        if init
            && (package.is_some() && !record.is_object()
                || record.get("main").is_some_and(|main| !main.is_string()))
        {
            return Err("Invalid project package or main entry.".into());
        }
        let mut starter = false;
        let entry = match record.get("main").and_then(Value::as_str) {
            Some(main) => {
                let main = main.strip_prefix("./").unwrap_or(main);
                checked_relative(Path::new(main))?;
                if !sources.contains_key(main) {
                    return Err("The project main entry must be a regular JSX, JS or TypeScript file inside the project.".into());
                }
                main
            }
            None => match ENTRIES.into_iter().find(|entry| sources.contains_key(*entry)) {
                Some(entry) => entry,
                None if init => {
                    for entry in ENTRIES {
                        if root.metadata(Path::new(entry))?.is_some() {
                            return Err("The existing project entry is not a regular source file.".into());
                        }
                    }
                    bytes += STARTER.len();
                    if bytes > MAX_SNAPSHOT {
                        return Err("Project source snapshot is too large.".into());
                    }
                    starter = true;
                    sources.insert(ENTRIES[0].into(), STARTER.into());
                    ENTRIES[0]
                }
                None => return Err(io::Error::new(io::ErrorKind::NotFound,
                    "No project entry was found. Choose a folder with index.tsx, index.ts, index.jsx or index.js.").into()),
            },
        };
        if init {
            let added = usize::from(starter) + usize::from(package.is_none());
            if added > 0 && paths + added > MAX_PATHS {
                return Err("Project hierarchy exceeds the supported size.".into());
            }
        }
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
        Ok((
            Self {
                entry: entry.to_owned(),
                sources,
                package,
                manifest: root.read(Path::new(MANIFEST), MAX_SOURCE)?,
            },
            starter,
        ))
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

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RecentMatch {
    Verified,
    UnverifiableLegacy,
    Different,
}

fn legacy_id(path: &Path) -> String {
    Uuid::new_v5(&Uuid::NAMESPACE_URL, path.as_os_str().as_encoded_bytes())
        .simple()
        .to_string()
}

fn valid_project_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

pub struct Project {
    pub path: PathBuf,
    pub root: Folder,
    pub draft: bool,
    pub approved: Snapshot,
    pub denied: Option<Snapshot>,
    pub write_failed: bool,
    pub recent_from: Option<PathBuf>,
    #[cfg(target_os = "macos")]
    pub(crate) paid_relocation: Option<crate::vault::Relocation>,
    id: String,
}

pub(crate) struct MovedProject {
    pub(crate) path: PathBuf,
    parent: Folder,
    root: Folder,
    package: Vec<u8>,
}

impl MovedProject {
    pub(crate) fn open(self, previous: &Path, id: &str) -> Result<Project> {
        let Self {
            path,
            parent,
            root,
            package,
        } = self;
        let current = Project::scan_moved(parent, previous, id)?
            .ok_or("The moved project is no longer unique.")?;
        if current.path != path
            || !root.same_directory(&current.root)?
            || current.package != package
            || !root.same_directory(&Folder::open(&path)?)?
            || root.read(Path::new(PACKAGE), MAX_SOURCE)?.as_deref() != Some(&package)
        {
            return Err("The moved project changed during confirmation.".into());
        }
        let snapshot = Snapshot::read(&root)?;
        if snapshot.package.as_deref() != Some(&package) {
            return Err("The moved project changed during opening.".into());
        }
        let project = Project::from_snapshot(path, root, false, snapshot)?;
        project.authorize(&project.path)?;
        Ok(project)
    }
}

impl Project {
    pub fn open(path: PathBuf) -> Result<Self> {
        Self::open_confirmed(path, confirm_cloud_location)
    }

    fn open_confirmed(
        path: PathBuf,
        approve_cloud: impl FnOnce(&Path) -> Result<bool>,
    ) -> Result<Self> {
        let root = Folder::open(&path)?;
        if !approve_cloud(&path)? {
            return Err("Opening the synced project folder was cancelled.".into());
        }
        if !root.same_directory(&Folder::open(&path)?)? {
            return Err("The selected project folder changed.".into());
        }
        let approved = Snapshot::read(&root)?;
        let project = Self::from_snapshot(path, root, false, approved)?;
        project.authorize(&project.path)?;
        Ok(project)
    }

    pub(crate) fn open_silent(path: PathBuf) -> Result<Self> {
        let root = Folder::open(&path)?;
        let approved = Snapshot::read(&root)?;
        Self::from_snapshot(path, root, false, approved)
    }

    pub(crate) fn init_selected(
        path: PathBuf,
        approve_cloud: impl FnOnce(&Path) -> Result<bool>,
        trust: impl FnOnce(&Path) -> bool,
        approve_write: impl FnOnce(&Path) -> bool,
    ) -> Result<Option<Self>> {
        let root = Folder::open(&path)?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Choose a project folder with a valid name.")?;
        if !approve_cloud(&path)? {
            return Ok(None);
        }
        if !root.same_directory(&Folder::open(&path)?)? {
            return Err("The selected project folder changed.".into());
        }
        let (mut expected, starter) = Snapshot::read_project(&root, true)?;
        let add_package = expected.package.is_none();
        let added = usize::from(starter) + usize::from(add_package);
        if added > 0 && root.names()?.len() + added > MAX_DIRECTORY_ENTRIES {
            return Err("Project hierarchy exceeds the supported size.".into());
        }
        if !trust(&path) {
            return Ok(None);
        }
        if added > 0 {
            if !approve_write(&path) {
                return Ok(None);
            }
            if !root.same_directory(&Folder::open(&path)?)? {
                return Err("The selected project folder changed.".into());
            }
            let package = add_package
                .then(|| serde_json::to_vec_pretty(&json!({
                    "displayName": name, "projectId": Uuid::new_v4().simple().to_string(),
                    "private": true, "type": "module", "main": expected.entry,
                    "devDependencies": { "@diffusionstudio/jsx": "0.216.0", "solid-js": "^1.9.0" }
                })))
                .transpose()?;
            let files: Vec<_> = [
                starter.then_some((ENTRIES[0], STARTER.as_bytes())),
                package.as_deref().map(|content| (PACKAGE, content)),
            ]
            .into_iter()
            .flatten()
            .collect();
            if Snapshot::read_project(&root, true)? != (expected.clone(), starter) {
                return Err("Project files changed before initialization.".into());
            }
            publish_init_files(&root, &path, &files)?;
            if let Some(package) = package {
                expected.package = Some(package);
            }
        }
        let project = Self::from_snapshot(path, root, false, expected)?;
        project.authorize(&project.path)?;
        project.check_clean()?;
        Ok(Some(project))
    }

    pub(crate) fn find_moved(
        previous: &Path,
        id: &str,
        approve_scan: impl FnOnce(&Path) -> bool,
    ) -> Option<MovedProject> {
        let Some(base) = previous.parent().filter(|path| path.parent().is_some()) else {
            return None;
        };
        if !valid_project_id(id)
            || !previous.is_absolute()
            || previous.file_name().is_none()
            || previous
                .components()
                .any(|part| part == std::path::Component::ParentDir)
        {
            return None;
        }
        let parent = Folder::open(base).ok()?;
        if !approve_scan(base) {
            return None;
        }
        // An inconclusive search leaves the manual Locate flow available.
        Self::scan_moved(parent, previous, id).ok().flatten()
    }

    fn scan_moved(parent: Folder, previous: &Path, id: &str) -> Result<Option<MovedProject>> {
        let base = previous
            .parent()
            .ok_or("Missing previous project parent.")?;
        let original = Path::new(
            previous
                .file_name()
                .ok_or("Missing previous project name.")?,
        );
        if !parent.same_directory(&Folder::open(base)?)? || parent.metadata(original)?.is_some() {
            return Ok(None);
        }
        let mut matched = None;
        let mut bytes = 0;
        for name in parent.names()? {
            let leaf = Path::new(&name);
            if name.starts_with('.') {
                continue;
            }
            if !parent
                .metadata(leaf)?
                .is_some_and(|stat| FileType::from_raw_mode(stat.st_mode) == FileType::Directory)
            {
                continue;
            }
            let folder = parent.child(leaf)?;
            let package = Path::new(PACKAGE);
            if !folder.metadata(package)?.is_some_and(|stat| {
                FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile && stat.st_nlink == 1
            }) {
                continue;
            }
            let Some(package) = folder.read(package, MAX_SOURCE)? else {
                continue;
            };
            bytes += package.len();
            if bytes > MAX_SNAPSHOT {
                return Ok(None);
            }
            let Ok(record) = serde_json::from_slice::<Value>(&package) else {
                continue;
            };
            if record["projectId"].as_str() != Some(id) {
                continue;
            }
            if matched.is_some() {
                return Ok(None);
            }
            matched = Some((base.join(leaf), folder, package));
        }
        if !parent.same_directory(&Folder::open(base)?)? || parent.metadata(original)?.is_some() {
            return Ok(None);
        }
        Ok(matched.map(|(path, root, package)| MovedProject {
            path,
            parent,
            root,
            package,
        }))
    }

    fn from_snapshot(path: PathBuf, root: Folder, draft: bool, approved: Snapshot) -> Result<Self> {
        let record = approved.record()?;
        let id = record["projectId"]
            .as_str()
            .filter(|id| valid_project_id(id))
            .map(str::to_owned)
            .unwrap_or_else(|| legacy_id(&path));
        Ok(Self {
            path,
            root,
            draft,
            approved,
            denied: None,
            write_failed: false,
            recent_from: None,
            #[cfg(target_os = "macos")]
            paid_relocation: None,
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
        #[cfg(all(feature = "packaged-smoke", not(test)))]
        let record = {
            let mut record = record;
            record["diffusion"] = json!({
                "initialized": true,
                "export": { "scene": {
                    "format": "mp4",
                    "video": { "codec": "avc", "fps": 24, "resolution": 96 },
                    "audio": { "enabled": true, "codec": "aac" }
                } }
            });
            record
        };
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
        Ok(json!({"dir": self.path, "id": self.id, "folderIdentity": self.root.identity()?}))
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
            "legacyIdentity": self.legacy_identity()?,
            "entry": self.approved.entry, "draft": self.draft,
            "modifiedAt": modified.format(&Rfc3339)?, "createdAt": created.format(&Rfc3339)?
        }))
    }

    fn has_persisted_id(&self) -> Result<bool> {
        Ok(self.approved.record()?["projectId"].as_str() == Some(self.id.as_str()))
    }

    fn legacy_identity(&self) -> Result<Option<String>> {
        if self.has_persisted_id()? {
            return Ok(None);
        }
        self.root.identity()
    }

    pub(crate) fn recent_match(
        &self,
        dir: &Path,
        id: &str,
        legacy: Option<&str>,
    ) -> Result<RecentMatch> {
        use RecentMatch::*;
        if let Some(expected) = legacy {
            let identity = self.root.identity()?;
            let package = self.approved.record()?;
            let persisted = package["projectId"].as_str();
            let same_folder = identity.as_deref() == Some(expected)
                && (persisted != Some(self.id.as_str()) || persisted == Some(id));
            let completed_move = self.path != dir
                && persisted == Some(id)
                && id == legacy_id(dir)
                && identity.is_some()
                && package["legacyMove"] == json!({"from": expected, "to": identity});
            return Ok(if same_folder || completed_move {
                Verified
            } else {
                Different
            });
        }
        Ok(if self.has_persisted_id()? {
            if id == self.id || (id.is_empty() && self.path == dir) {
                Verified
            } else {
                Different
            }
        } else if self.path == dir && (id.is_empty() || id == self.id) {
            Verified
        } else if !id.is_empty() && id == legacy_id(dir) {
            UnverifiableLegacy
        } else {
            Different
        })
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
        self.save_snapshot_as(target, parent, self.approved.clone(), None)
    }

    pub fn duplicate(&self) -> Result<Self> {
        if self.write_failed {
            return Err("A project write failed. Reload before duplicating.".into());
        }
        let info = self.info()?;
        let name = info["name"]
            .as_str()
            .ok_or("Invalid project folder name.")?;
        let display = info["displayName"]
            .as_str()
            .ok_or("Invalid project name.")?;
        let display = if self.draft && display == name {
            "Untitled"
        } else {
            display
        };
        let id = Uuid::new_v4().simple().to_string();
        let base = self.path.parent().ok_or("Project has no parent folder.")?;
        let parent = Folder::open(base)?;
        if self.draft {
            let title = format!("{display} (Copy {})", &id[..12]);
            return self.save_snapshot_as(
                &base.join(&id),
                &parent,
                self.approved.clone(),
                Some((&id, &title)),
            );
        }
        for number in 1..=4096 {
            let suffix = if number == 1 {
                "-copy".to_owned()
            } else {
                format!("-copy-{number}")
            };
            let stem = name.floor_char_boundary(255 - suffix.len());
            let leaf = format!("{}{suffix}", &name[..stem]);
            if parent.metadata(Path::new(&leaf))?.is_none() {
                let display = if number == 1 {
                    format!("{display} (Copy)")
                } else {
                    format!("{display} (Copy {number})")
                };
                return self.save_snapshot_as(
                    &base.join(leaf),
                    &parent,
                    self.approved.clone(),
                    Some((&id, &display)),
                );
            }
        }
        Err("Could not find a free name for the project copy.".into())
    }

    pub fn move_to(
        &self,
        target: &Path,
        parent: &Folder,
        recovery_name: Option<&str>,
    ) -> Result<Self> {
        if self.draft || self.write_failed {
            return Err("Move requires a saved project with no failed writes.".into());
        }
        self.authorize(&self.path)?;
        self.check_clean()?;
        let source_path = self.path.parent().ok_or("Project has no parent folder.")?;
        let source = Folder::open(source_path)?;
        let old_name = Path::new(self.path.file_name().ok_or("Invalid project folder.")?);
        let parent_path = target.parent().ok_or("Invalid destination folder.")?;
        let leaf = Path::new(target.file_name().ok_or("Invalid destination name.")?);
        if !parent.same_directory(&Folder::open(parent_path)?)? || parent.metadata(leaf)?.is_some()
        {
            return Err("Choose a new destination folder.".into());
        }
        for ancestor in parent_path.ancestors() {
            if self.root.same_directory(&Folder::open(ancestor)?)? {
                return Err("Choose a destination outside the project.".into());
            }
        }

        if (!self.root.same_volume(parent)?) != recovery_name.is_some() {
            return Err("The destination volume changed. Choose the destination again.".into());
        }
        if !confirm_cloud_location(target)? {
            return Err("Moving to the synced folder was cancelled.".into());
        }
        let mut record = self.approved.record()?;
        let display = self.info()?["displayName"].clone();
        let fields = record.as_object_mut().ok_or("Invalid project package.")?;
        let package = if fields.get("projectId") != Some(&json!(self.id))
            || fields
                .get("displayName")
                .and_then(Value::as_str)
                .is_none_or(|name| name.trim().is_empty())
        {
            fields.insert("projectId".into(), json!(self.id));
            fields.insert("displayName".into(), display);
            let bytes = serde_json::to_vec_pretty(&record)?;
            if bytes.len() > MAX_SOURCE {
                return Err("Project package is too large to retain its identity and name.".into());
            }
            Some(bytes)
        } else {
            None
        };

        if let Some(recovery_name) = recovery_name {
            return self.move_across_volumes(
                target,
                parent,
                leaf,
                &source,
                old_name,
                recovery_name,
                package,
            );
        }
        self.check_clean()?;
        if !self.root.same_directory(&source.child(old_name)?)? {
            return Err("The source folder changed before move.".into());
        }
        self.move_within_volume(target, parent, leaf, &source, old_name, package)
    }

    fn move_within_volume(
        &self,
        target: &Path,
        parent: &Folder,
        leaf: &Path,
        source: &Folder,
        old_name: &Path,
        package: Option<Vec<u8>>,
    ) -> Result<Self> {
        path_text(leaf)?;
        check_destination_parent(target, parent)?;
        // Publish directly so an interrupted move always leaves a visible folder.
        source.publish_new(old_name, parent, leaf)?;
        let moved = (|| -> Result<Self> {
            if !self.root.same_directory(&parent.child(leaf)?)? {
                return Err("The source folder changed during move.".into());
            }
            let mut moved = Self::verified_move(target, &self.root, &self.approved)?;
            if let Some(bytes) = package {
                moved.write_document(PACKAGE, &bytes)?;
                moved.id = self.id.clone();
            }
            Ok(moved)
        })();
        let moved = moved.map_err(|error| self.move_recovery_error(target, &error))?;
        moved.authorize(target)?;
        Ok(moved)
    }

    fn move_recovery_error(&self, target: &Path, error: &dyn std::fmt::Display) -> String {
        // An exclusive rename cannot bind the entry being renamed to an open folder.
        let identity = Folder::open(target).and_then(|folder| self.root.same_directory(&folder));
        let recovery = match identity {
            Ok(true) => format!("The project folder was found at {}.", target.display()),
            _ => format!(
                "Could not verify the project folder at {}. Check Finder for the original folder before reopening.",
                target.display()
            ),
        };
        format!(
            "{error} {recovery} The previous path was {}.",
            self.path.display()
        )
    }

    fn verified_move(target: &Path, expected: &Folder, snapshot: &Snapshot) -> Result<Self> {
        let moved = Self::open_silent(target.to_path_buf())?;
        if !expected.same_directory(&moved.root)? || moved.approved != *snapshot {
            return Err("Project changed during move.".into());
        }
        moved.info()?;
        Ok(moved)
    }

    fn move_across_volumes(
        &self,
        target: &Path,
        parent: &Folder,
        leaf: &Path,
        source: &Folder,
        old_name: &Path,
        recovery_name: &str,
        package: Option<Vec<u8>>,
    ) -> Result<Self> {
        let stage_leaf = Path::new(recovery_name);
        check_destination_parent(target, parent)?;
        let stage = parent.make_child(stage_leaf)?;
        let stage_path = target.with_file_name(stage_leaf);
        let replacing_package = package.is_some();
        let mut expected = self.approved.clone();
        (|| -> Result<()> {
            move_tree(&self.root, &stage, &mut 0, 0, true, replacing_package)?;
            if let Some(mut package) = package {
                if let (Some(from), Some(to)) = (self.legacy_identity()?, stage.identity()?) {
                    let mut record: Value = serde_json::from_slice(&package)?;
                    record["legacyMove"] = json!({"from": from, "to": to});
                    package = serde_json::to_vec_pretty(&record)?;
                    if package.len() > MAX_SOURCE {
                        return Err("Project package is too large to retain its move identity.".into());
                    }
                }
                stage.create(Path::new(PACKAGE), &package)?;
                expected.package = Some(package);
                stage.sync()?;
            }
            move_tree(&self.root, &stage, &mut 0, 0, false, replacing_package)?;
            Self::verified_move(&stage_path, &stage, &expected)?;
            self.authorize(&self.path)?;
            self.check_clean()?;
            check_destination_parent(target, parent)?;
            parent.rename(stage_leaf, leaf, false)?;
            parent.sync()?;
            Ok(())
        })().map_err(|error| format!(
            "Could not publish the move to {}. The original is still in place. Check {} for staged files: {error}",
            target.display(), stage_path.display(),
        ))?;
        let moved = Self::verified_move(target, &stage, &expected)?;
        self.retire_move_source(&moved, source, old_name, stage_leaf, replacing_package)?;
        Ok(moved)
    }

    fn retire_move_source(
        &self,
        moved: &Self,
        source: &Folder,
        old_name: &Path,
        recovery_leaf: &Path,
        replacing_package: bool,
    ) -> Result<()> {
        let target = &moved.path;
        let recovery = self.path.with_file_name(recovery_leaf);
        self.check_clean()?;
        if !self.root.same_directory(&source.child(old_name)?)? {
            return Err(format!(
                "The source folder changed. The copy is at {}.",
                target.display()
            )
            .into());
        }
        source
            .rename(old_name, recovery_leaf, false)
            .map_err(|error| {
                format!(
                    "Could not retire the original folder. The verified copy is at {}: {error}",
                    target.display()
                )
            })?;
        let verified = (|| -> Result<()> {
            if !self.root.same_directory(&source.child(recovery_leaf)?)? {
                return Err("The source folder changed during move.".into());
            }
            self.check_clean()?;
            move_tree(&self.root, &moved.root, &mut 0, 0, false, replacing_package)?;
            moved.check_clean()?;
            source.sync()?;
            moved.authorize(target)
        })();
        if let Err(error) = verified {
            if !source
                .child(recovery_leaf)
                .and_then(|folder| self.root.same_directory(&folder))
                .unwrap_or(false)
            {
                return Err(format!(
                    "{error} Could not verify the original at {}. Check the destination at {}.",
                    recovery.display(),
                    target.display()
                )
                .into());
            }
            return match source.rename(recovery_leaf, old_name, false) {
                Ok(()) => match source.sync() {
                    Ok(()) => Err(format!(
                        "{error} The original is still in place. Check the destination at {}.",
                        target.display()
                    )
                    .into()),
                    Err(sync) => Err(format!(
                        "{error} Could not sync the restored folder name: {sync}. Check the original at {} or the recovery folder at {}.",
                        self.path.display(),
                        recovery.display()
                    )
                    .into()),
                },
                Err(restore) => Err(format!(
                    "{error} Could not restore the folder from {}: {restore}",
                    recovery.display()
                )
                .into()),
            };
        }
        // An external writer can still hold the original folder or a file open.
        Ok(())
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
        self.save_snapshot_as(target, parent, snapshot, None)
    }

    fn save_snapshot_as(
        &self,
        target: &Path,
        parent: &Folder,
        mut expected: Snapshot,
        duplicate: Option<(&str, &str)>,
    ) -> Result<Self> {
        if duplicate.is_none() {
            check_destination_parent(target, parent)?;
            if !confirm_cloud_location(target)? {
                return Err("Saving to the synced folder was cancelled.".into());
            }
        }
        self.authorize(&self.path)?;
        self.check_clean()?;
        let leaf = Path::new(
            target
                .file_name()
                .ok_or("Choose a name for the new project folder.")?,
        );
        check_destination_parent(target, parent)?;
        if target.starts_with(&self.path)
            || !parent.outside(&self.root)?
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
        let (id, display) = duplicate.unwrap_or((&self.id, name));
        record.insert("projectId".into(), json!(id));
        record.insert("displayName".into(), json!(display));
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
        check_destination_parent(target, parent)?;
        parent.rename(Path::new(&stage_name), leaf, false)?;
        let saved = Self::from_snapshot(
            target.to_path_buf(),
            stage,
            self.draft && duplicate.is_some(),
            expected,
        )?;
        saved.authorize(target)?;
        saved.check_clean()?;
        Ok(saved)
    }
}

fn publish_init_files(root: &Folder, path: &Path, files: &[(&str, &[u8])]) -> Result<()> {
    for (index, (name, content)) in files.iter().enumerate() {
        let publish = (|| -> Result<()> {
            if !root.same_directory(&Folder::open(path)?)? {
                return Err("The selected project folder changed.".into());
            }
            root.create(Path::new(name), content)
        })();
        if let Err(error) = publish {
            let sync_error = root
                .sync()
                .err()
                .map(|error| format!(" Could not sync the folder: {error}."))
                .unwrap_or_default();
            let partial = if index == 0 {
                String::new()
            } else {
                format!(
                    " Initialization already created {}. Keep that file.",
                    path.join(files[0].0).display()
                )
            };
            return Err(format!(
                "Could not write {}: {error}. If this attempt created the file, it may be incomplete.{partial}{sync_error} Inspect the destination before reopening the folder to finish setup.",
                path.join(name).display(),
            ).into());
        }
    }
    root.sync()
}

fn check_destination_parent(target: &Path, parent: &Folder) -> Result<()> {
    let path = target
        .parent()
        .ok_or("Choose a parent folder for the new project.")?;
    if !parent.same_directory(&Folder::open(path)?)? {
        return Err("The destination parent folder changed. Choose the destination again.".into());
    }
    Ok(())
}

fn move_tree(
    source: &Folder,
    target: &Folder,
    paths: &mut usize,
    depth: usize,
    copy: bool,
    replacing_package: bool,
) -> Result<()> {
    let mut names = source.names()?;
    *paths += names.len();
    if depth > 24 || *paths > MAX_PATHS {
        return Err("Project hierarchy exceeds the supported size.".into());
    }
    if replacing_package {
        names.retain(|name| name != PACKAGE);
    }
    if !copy {
        let mut actual = target.names()?;
        if replacing_package {
            actual.retain(|name| name != PACKAGE);
        }
        names.sort_unstable();
        actual.sort_unstable();
        if names != actual {
            return Err("Project entries changed during move.".into());
        }
    }
    for name in names {
        let leaf = Path::new(&name);
        let stat = source
            .metadata(leaf)?
            .ok_or("Project entry disappeared during move.")?;
        match FileType::from_raw_mode(stat.st_mode) {
            FileType::Directory => {
                let child = if copy {
                    target.make_child(leaf)?
                } else {
                    target.child(leaf)?
                };
                move_tree(&source.child(leaf)?, &child, paths, depth + 1, copy, false)?;
            }
            FileType::RegularFile if copy => source.copy_move_file(leaf, target)?,
            FileType::RegularFile => {
                let digest = |folder: &Folder| -> Result<_> {
                    let mut file = folder
                        .open_file(leaf)?
                        .ok_or("Project file disappeared during move.")?;
                    let mut digest = Sha256::new();
                    let size = io::copy(&mut file, &mut digest)?;
                    folder.check_file(leaf, &file, size)?;
                    Ok(digest.finalize())
                };
                if digest(source)? != digest(target)? {
                    return Err("Project file contents changed during move.".into());
                }
            }
            _ => {
                return Err(
                    "Cross-volume moves require regular files and directories without links."
                        .into(),
                );
            }
        }
    }
    if copy {
        source.copy_move_metadata(target)?;
    }
    Ok(())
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

    #[test]
    fn cloud_detection_checks_ancestors_and_paths_before_the_destination_exists() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let home = temp.path().canonicalize()?;
        let local = home.join("Local");
        std::fs::create_dir(&local)?;
        let target = local.join("New/Project");
        assert_eq!(cloud_sync_kind(&target, &home, |_| None), None);
        for (domain, label) in [
            ("com.dropbox.domain", "Dropbox"),
            ("org.example.sync", "a cloud sync service"),
        ] {
            assert_eq!(
                cloud_sync_kind(&target, &home, |path| {
                    (path == local).then(|| domain.to_owned())
                }),
                Some(label)
            );
        }
        let cloud = home.join("Library/Mobile Documents/com~apple~CloudDocs");
        std::fs::create_dir_all(cloud.join("Desktop"))?;
        for (folder, label) in [
            ("Desktop", "iCloud Drive"),
            ("Documents", "iCloud Drive"),
            ("Library/Mobile Documents", "iCloud Drive"),
            ("Library/CloudStorage/GoogleDrive-account", "Google Drive"),
            ("Library/CloudStorage/OneDrive-Personal", "OneDrive"),
            ("Dropbox", "Dropbox"),
        ] {
            assert_eq!(
                cloud_sync_kind(&home.join(folder).join("New"), &home, |_| None),
                Some(label)
            );
        }
        Ok(())
    }

    #[test]
    fn open_checks_for_the_folder_then_asks_before_reading_sources() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().canonicalize()?;
        assert!(
            Project::open_confirmed(path.join("Missing"), |_| panic!("missing folder")).is_err()
        );
        std::fs::write(path.join(ENTRIES[0]), [0xff])?;
        let error = Project::open_confirmed(path.clone(), |selected| {
            assert_eq!(selected, path);
            Ok(false)
        })
        .err()
        .expect("opening refused");
        assert_eq!(
            error.to_string(),
            "Opening the synced project folder was cancelled."
        );
        assert!(Project::open_confirmed(path, |_| Ok(true)).is_err());
        Ok(())
    }

    #[test]
    fn init_requires_consent_and_keeps_existing_files() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().canonicalize()?;
        std::fs::write(path.join("keep.txt"), b"keep")?;
        for (cloud, trust, write) in [
            (false, true, true),
            (true, false, true),
            (true, true, false),
        ] {
            assert!(
                Project::init_selected(path.clone(), |_| Ok(cloud), |_| trust, |_| write)?
                    .is_none()
            );
            assert!(!path.join(PACKAGE).exists());
            assert!(!path.join(ENTRIES[0]).exists());
        }
        let project = Project::init_selected(path.clone(), |_| Ok(true), |_| true, |_| true)?
            .expect("project initialized");
        assert!(project.has_persisted_id()?);
        assert_eq!(std::fs::read(path.join("keep.txt"))?, b"keep");
        assert!(
            Project::init_selected(path, |_| Ok(true), |_| true, |_| panic!("unexpected write"))?
                .is_some()
        );
        Ok(())
    }

    #[test]
    fn init_rejects_invalid_packages_missing_main_and_links() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().canonicalize()?.join("Project");
        std::fs::create_dir(&path)?;
        let init = |path| {
            Project::init_selected(path, |_| Ok(true), |_| true, |_| panic!("unexpected write"))
        };
        for package in [b"broken".as_slice(), b"null", br#"{"main": "missing.tsx"}"#] {
            std::fs::write(path.join(PACKAGE), package)?;
            assert!(init(path.clone()).is_err());
            assert_eq!(std::fs::read(path.join(PACKAGE))?, package);
            assert!(!path.join(ENTRIES[0]).exists());
        }
        let package = br#"{"name":"existing","scripts":{"build":"example"}}"#;
        std::fs::write(path.join(PACKAGE), package)?;
        assert!(Project::init_selected(path.clone(), |_| Ok(true), |_| true, |_| true)?.is_some());
        assert_eq!(std::fs::read(path.join(PACKAGE))?, package);
        let linked = path.with_file_name("Linked");
        std::os::unix::fs::symlink(&path, &linked)?;
        assert!(init(linked).is_err());
        Ok(())
    }

    #[test]
    fn init_handles_denied_writes_and_revalidates_after_consent() -> Result<()> {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir()?;
        let path = temp.path().canonicalize()?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o500))?;
        let result = Project::init_selected(path.clone(), |_| Ok(true), |_| true, |_| true);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
        assert!(result.is_err());
        assert!(!path.join(PACKAGE).exists() && !path.join(ENTRIES[0]).exists());

        let result = Project::init_selected(
            path.clone(),
            |_| Ok(true),
            |_| true,
            |path| {
                std::fs::write(path.join(ENTRIES[0]), "export default () => null;").unwrap();
                true
            },
        );
        assert!(result.is_err());
        assert_eq!(
            std::fs::read_to_string(path.join(ENTRIES[0]))?,
            "export default () => null;"
        );
        assert!(!path.join(PACKAGE).exists());
        Ok(())
    }

    #[test]
    fn init_publication_preserves_files_when_a_writer_wins_either_destination() -> Result<()> {
        for conflict in [ENTRIES[0], PACKAGE] {
            for link in [false, true] {
                let temp = tempfile::tempdir()?;
                let path = temp.path().canonicalize()?;
                let root = Folder::open(&path)?;
                let files = [
                    (ENTRIES[0], STARTER.as_bytes()),
                    (PACKAGE, b"{}".as_slice()),
                ];
                let destination = path.join(conflict);
                if link {
                    root.create(Path::new("untouched.txt"), b"concurrent bytes")?;
                    symlink("untouched.txt", &destination)?;
                } else {
                    root.create(Path::new(conflict), b"concurrent bytes")?;
                }
                let error = publish_init_files(&root, &path, &files)
                    .expect_err("destination exists")
                    .to_string();
                assert!(error.contains(&destination.display().to_string()));
                assert!(error.contains("may be incomplete"));
                assert_eq!(std::fs::read(&destination)?, b"concurrent bytes");
                assert_eq!(std::fs::symlink_metadata(&destination)?.is_symlink(), link);
                if conflict == PACKAGE {
                    assert_eq!(std::fs::read(path.join(ENTRIES[0]))?, STARTER.as_bytes());
                    assert!(error.contains(&format!(
                        "already created {}",
                        path.join(ENTRIES[0]).display()
                    )));
                } else {
                    assert!(!path.join(PACKAGE).exists());
                }
                assert_eq!(
                    root.names()?.len(),
                    1 + usize::from(link) + usize::from(conflict == PACKAGE)
                );
            }
        }
        Ok(())
    }

    #[test]
    fn moved_lookup_requires_scan_permission_and_a_unique_persisted_id() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let previous = root.join("Previous");
        let fixture = |name| -> Result<PathBuf> {
            let path = root.join(name);
            std::fs::create_dir(&path)?;
            std::fs::write(path.join(PACKAGE), br#"{"projectId":"same-id"}"#)?;
            std::fs::write(path.join(ENTRIES[0]), STARTER)?;
            Ok(path)
        };
        let moved = fixture("Moved")?;
        fixture(".Hidden")?;
        std::os::unix::fs::symlink(&moved, root.join("Link"))?;
        assert!(Project::find_moved(&previous, "same-id", |_| false).is_none());
        assert_eq!(
            Project::find_moved(&previous, "same-id", |parent| {
                assert_eq!(parent, root);
                true
            })
            .expect("unique moved project")
            .open(&previous, "same-id")?
            .path,
            moved
        );
        std::fs::write(moved.join(ENTRIES[0]), [0xff])?;
        let found = Project::find_moved(&previous, "same-id", |_| true)
            .expect("package lookup does not read sources");
        assert!(found.open(&previous, "same-id").is_err());
        let found = Project::find_moved(&previous, "same-id", |_| true)
            .expect("candidate found before package changed");
        std::fs::write(moved.join(ENTRIES[0]), STARTER)?;
        std::fs::write(
            moved.join(PACKAGE),
            br#"{"projectId":"same-id","name":"changed"}"#,
        )?;
        assert!(found.open(&previous, "same-id").is_err());
        std::fs::write(moved.join(PACKAGE), br#"{"projectId":"same-id"}"#)?;
        let found = Project::find_moved(&previous, "same-id", |_| true)
            .expect("candidate found before the previous folder returned");
        let restored = fixture("Previous")?;
        assert!(found.open(&previous, "same-id").is_err());
        std::fs::rename(restored, root.join(".Restored"))?;
        let found = Project::find_moved(&previous, "same-id", |_| true)
            .expect("candidate found before duplicate appeared");
        let copy = fixture("Copy")?;
        assert!(found.open(&previous, "same-id").is_err());
        assert!(Project::find_moved(&previous, "same-id", |_| true).is_none());
        std::fs::rename(copy, root.join(".Copy"))?;
        let found = Project::find_moved(&previous, "same-id", |_| true)
            .expect("candidate found before the folder was replaced");
        std::fs::rename(moved, root.join(".Moved"))?;
        fixture("Moved")?;
        assert!(found.open(&previous, "same-id").is_err());
        assert!(Project::find_moved(&root.join("missing/Previous"), "same-id", |_| true).is_none());
        Ok(())
    }
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    #[test]
    fn recent_identity_accepts_the_moved_folder_and_rejects_another_project() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let first = root.join("First");
        let moved = root.join("Moved");
        let other = root.join("Other");
        fs::create_dir(&first)?;
        fs::create_dir(&other)?;
        for dir in [&first, &other] {
            fs::write(dir.join("index.ts"), "export default () => null;")?;
            fs::write(dir.join(PACKAGE), r#"{"projectId":"first"}"#)?;
        }
        fs::write(other.join(PACKAGE), r#"{"projectId":"other"}"#)?;
        fs::rename(&first, &moved)?;
        assert_eq!(
            Project::open(moved.clone())?.recent_match(&first, "first", None)?,
            RecentMatch::Verified
        );
        assert_eq!(
            Project::open(other.clone())?.recent_match(&first, "first", None)?,
            RecentMatch::Different
        );

        fs::remove_file(moved.join(PACKAGE))?;
        fs::remove_file(other.join(PACKAGE))?;
        let legacy = Project::open(moved.clone())?;
        let identity = legacy.legacy_identity()?;
        fs::rename(&moved, &first)?;
        if let Some(identity) = identity.as_deref() {
            assert_eq!(
                Project::open(first.clone())?.recent_match(&moved, &legacy.id, Some(identity))?,
                RecentMatch::Verified
            );
            assert_eq!(
                Project::open(other.clone())?.recent_match(&moved, &legacy.id, Some(identity))?,
                RecentMatch::Different
            );
        }
        let renamed = Project::open(first)?;
        assert_eq!(
            renamed.recent_match(&moved, &legacy.id, None)?,
            RecentMatch::UnverifiableLegacy
        );
        assert_eq!(
            renamed.recent_match(&moved, "persisted-id", None)?,
            RecentMatch::Different
        );
        Ok(())
    }

    #[test]
    fn duplicate_assigns_fresh_identity_and_keeps_drafts_and_saved_copies_independent() -> Result<()>
    {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let parent = Folder::open(&root)?;
        let mut original = Project::create(&root)?;
        let draft = original.duplicate()?;
        let incomplete = Project::create(&root)?;
        fs::write(incomplete.path.join(PACKAGE), "{")?;
        let second_draft = original.duplicate()?;
        assert_ne!(draft.id, original.id);
        assert_ne!(second_draft.id, draft.id);
        assert!(Project::open_draft(&root, &draft.path)?.is_some());
        assert_eq!(
            draft.info()?["displayName"],
            format!("Untitled (Copy {})", &draft.id[..12])
        );
        let reopened = Project::open_draft(&root, &second_draft.path)?.expect("copy is a draft");
        assert_eq!(
            reopened.info()?["displayName"],
            format!("Untitled (Copy {})", &reopened.id[..12])
        );
        assert_ne!(
            draft.info()?["displayName"],
            reopened.info()?["displayName"]
        );
        let mut record = original.approved.record()?;
        record["displayName"] = Value::Null;
        original.write_document(PACKAGE, &serde_json::to_vec(&record)?)?;
        let unnamed_copy = original.duplicate()?;
        assert_eq!(
            unnamed_copy.info()?["displayName"],
            format!("Untitled (Copy {})", &unnamed_copy.id[..12])
        );
        let saved = original.save_as(&root.join("Saved"), &parent)?;
        let first = saved.duplicate()?;
        let mut second = saved.duplicate()?;
        assert_eq!(first.path, root.join("Saved-copy"));
        assert_eq!(second.path, root.join("Saved-copy-2"));
        assert_eq!(first.info()?["displayName"], "Saved (Copy)");
        assert_eq!(second.info()?["displayName"], "Saved (Copy 2)");
        assert_ne!(first.id, second.id);
        assert_ne!(saved.id, second.id);
        second.write_sources(&BTreeMap::from([(
            ENTRIES[0].to_owned(),
            "export default () => null;".into(),
        )]))?;
        assert_eq!(Project::open(second.path)?.id, second.id);
        saved.check_clean()?;
        original.check_clean()
    }

    #[test]
    fn concurrent_draft_duplicates_use_their_own_uuid_for_the_title() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let original = Project::create(&root)?;
        let barrier = std::sync::Barrier::new(2);
        let (first, second) = std::thread::scope(|scope| {
            let duplicate = || {
                barrier.wait();
                original.duplicate()
            };
            let first = scope.spawn(duplicate);
            let second = duplicate();
            (first.join().expect("duplicate thread panicked"), second)
        });
        let (first, second) = (first?, second?);
        for copy in [&first, &second] {
            let reopened = Project::open_draft(&root, &copy.path)?.expect("copy is a draft");
            assert_eq!(
                reopened.info()?["displayName"],
                format!("Untitled (Copy {})", &copy.id[..12])
            );
        }
        assert_ne!(first.info()?["displayName"], second.info()?["displayName"]);
        Ok(())
    }

    #[test]
    fn duplicate_uses_short_unique_suffixes_when_drafts_exceeds_the_listing_limit() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let original = Project::create(&root)?;
        for index in 0..MAX_DIRECTORY_ENTRIES {
            fs::write(root.join(DRAFTS).join(format!("unrelated-{index}")), [])?;
        }

        let first = original.duplicate()?;
        let second = original.duplicate()?;
        for copy in [&first, &second] {
            assert!(Project::open_draft(&root, &copy.path)?.is_some());
            assert_eq!(
                copy.info()?["displayName"],
                format!("Untitled (Copy {})", &copy.id[..12])
            );
        }
        assert_ne!(first.info()?["displayName"], second.info()?["displayName"]);
        Ok(())
    }

    #[test]
    fn move_keeps_identity_and_all_files_and_refuses_collisions_or_stale_sources() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let parent = Folder::open(&root)?;
        let source = root.join("Original");
        fs::create_dir(&source)?;
        fs::write(source.join("index.ts"), "export default () => null;")?;
        fs::write(source.join(".extra"), b"keep this")?;
        let project = Project::open(source.clone())?;
        let destination = root.join("Changed Name");
        fs::create_dir(&destination)?;
        assert!(project.move_to(&destination, &parent, None).is_err());
        let occupant = Folder::open(&destination)?;
        // A destination created after the caller's precheck must also survive.
        assert!(
            project
                .move_within_volume(
                    &destination,
                    &parent,
                    Path::new("Changed Name"),
                    &parent,
                    Path::new("Original"),
                    None,
                )
                .is_err()
        );
        assert!(occupant.same_directory(&Folder::open(&destination)?)?);
        project.authorize(&source)?;
        assert!(!source.join(PACKAGE).exists());
        fs::remove_dir(&destination)?;
        fs::write(source.join("index.ts"), "export default () => 1;")?;
        assert!(project.move_to(&destination, &parent, None).is_err());
        assert!(!destination.exists());
        let updated = Project::open(source.clone())?;
        let moved = updated.move_to(&destination, &parent, None)?;
        assert!(!source.exists());
        assert_eq!(fs::read(destination.join(".extra"))?, b"keep this");
        assert_eq!(Project::open(destination)?.id, project.id);
        assert_eq!(moved.info()?["displayName"], "Original");
        Ok(())
    }

    #[test]
    fn move_leaves_unverified_folder_at_destination_after_source_replacement() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let parent = Folder::open(&root)?;
        let source = root.join("Original");
        let saved = root.join("Saved");
        let destination = root.join("Destination");
        let old_name = Path::new("Original");
        fs::create_dir(&source)?;
        fs::write(source.join("index.ts"), "export default () => null;")?;
        let project = Project::open(source.clone())?;
        assert!(project.root.same_directory(&parent.child(old_name)?)?);
        fs::rename(&source, &saved)?;
        fs::create_dir(&source)?;
        fs::write(source.join("index.ts"), "export default () => null;")?;
        let replacement = Folder::open(&source)?;
        let error = project
            .move_within_volume(
                &destination,
                &parent,
                Path::new("Destination"),
                &parent,
                old_name,
                None,
            )
            .err()
            .expect("move must reject the replacement");
        let message = error.to_string();
        assert!(message.contains("The source folder changed during move."));
        assert!(message.contains("Could not verify the project folder"));
        assert!(message.contains(source.to_str().unwrap()));
        assert!(message.contains(destination.to_str().unwrap()));
        assert!(!source.exists());
        assert!(replacement.same_directory(&Folder::open(&destination)?)?);
        assert!(project.root.same_directory(&Folder::open(&saved)?)?);
        assert_eq!(parent.names()?.len(), 2);
        Ok(())
    }

    #[test]
    fn move_recovery_leaves_finder_replacement_at_destination() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let source = root.join("Original");
        let destination = root.join("Destination");
        let relocated = root.join("Relocated");
        fs::create_dir(&source)?;
        fs::write(source.join("index.ts"), "export default () => null;")?;
        let project = Project::open(source.clone())?;
        fs::rename(&source, &destination)?;
        let message = project.move_recovery_error(&destination, &"Verification failed.");
        assert!(message.contains("The project folder was found at"));
        assert!(message.contains(destination.to_str().unwrap()));

        fs::rename(&destination, &relocated)?;
        fs::create_dir(&destination)?;
        let replacement = Folder::open(&destination)?;
        let message = project.move_recovery_error(&destination, &"Verification failed.");
        assert!(message.contains("Could not verify the project folder"));
        assert!(message.contains(destination.to_str().unwrap()));
        assert!(message.contains(source.to_str().unwrap()));
        assert!(!source.exists());
        assert!(replacement.same_directory(&Folder::open(&destination)?)?);
        assert!(project.root.same_directory(&Folder::open(&relocated)?)?);
        Ok(())
    }

    #[test]
    fn staged_move_restores_source_after_published_destination_is_replaced() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let parent = Folder::open(&root)?;
        let source = root.join("Original");
        let saved = root.join("Saved");
        let target = root.join("Destination");
        fs::create_dir(&source)?;
        let entry = "export default () => null;";
        fs::write(source.join("index.ts"), entry)?;
        let project = Project::open(source.clone())?;
        fs::create_dir(&target)?;
        let published = Folder::open(&target)?;
        move_tree(&project.root, &published, &mut 0, 0, true, false)?;
        let moved = Project::verified_move(&target, &published, &project.approved)?;
        fs::rename(&target, &saved)?;
        fs::create_dir(&target)?;
        fs::write(target.join("index.ts"), entry)?;
        let replacement = Folder::open(&target)?;

        let recovery = Path::new(".move-recovery");
        let result =
            project.retire_move_source(&moved, &parent, Path::new("Original"), recovery, false);
        let error = result.err().expect("move must reject the replacement");
        assert!(
            error
                .to_string()
                .contains("The original is still in place.")
        );
        assert!(!root.join(recovery).exists());
        assert!(replacement.same_directory(&Folder::open(&target)?)?);
        assert!(published.same_directory(&Folder::open(&saved)?)?);
        project.authorize(&source)?;
        project.check_clean()?;
        Ok(())
    }

    #[test]
    #[ignore = "requires P0_TEST_VOLUME on a writable second volume"]
    fn move_to_a_second_volume_retains_identity_and_source_recovery() -> Result<()> {
        let volume =
            PathBuf::from(std::env::var_os("P0_TEST_VOLUME").ok_or("Set P0_TEST_VOLUME.")?);
        assert!(volume.is_absolute());
        let source_root = tempfile::tempdir()?;
        let destination_root = tempfile::tempdir_in(volume.canonicalize()?)?;
        let source = source_root.path().canonicalize()?.join("Original");
        let destination_root = destination_root.path().canonicalize()?;
        let parent = Folder::open(&destination_root)?;
        let destination = destination_root.join("Renamed");
        fs::create_dir(&source)?;
        fs::write(source.join("index.ts"), "export default () => null;")?;
        fs::write(source.join(".extra"), b"keep this")?;
        let project = Project::open(source.clone())?;
        assert!(!project.root.same_volume(&parent)?);
        let moved = project.move_to(&destination, &parent, Some(".move-recovery"))?;
        assert_eq!(moved.id, project.id);
        assert_eq!(moved.info()?["displayName"], "Original");
        assert!(!source.exists());
        assert_eq!(fs::read(destination.join(".extra"))?, b"keep this");
        assert_eq!(
            fs::read(source.with_file_name(".move-recovery").join(".extra"))?,
            b"keep this"
        );
        Ok(())
    }

    #[test]
    fn verified_copy_preserves_the_original_and_refuses_unsupported_entries() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let root = scratch.path().canonicalize()?;
        let parent = Folder::open(&root)?;
        let path = root.join("Original");
        fs::create_dir_all(path.join("node_modules"))?;
        fs::write(path.join("index.ts"), "export default () => null;")?;
        fs::write(path.join("node_modules/data"), b"keep this too")?;
        let project = Project::open(path.clone())?;
        let leaf = Path::new("Destination");
        let target = root.join(leaf);
        symlink("index.ts", path.join(".link"))?;
        assert!(
            project
                .move_across_volumes(
                    &target,
                    &parent,
                    leaf,
                    &parent,
                    Path::new("Original"),
                    ".failed",
                    None
                )
                .is_err()
        );
        assert!(path.exists() && !target.exists());
        fs::remove_file(path.join(".link"))?;
        let occupant = parent.make_child(leaf)?;
        assert!(
            project
                .move_across_volumes(
                    &target,
                    &parent,
                    leaf,
                    &parent,
                    Path::new("Original"),
                    ".collision",
                    None
                )
                .is_err()
        );
        assert!(occupant.same_directory(&parent.child(leaf)?)?);
        project.authorize(&path)?;
        fs::remove_dir(&target)?;
        fs::write(path.join("index.ts"), "export default () => 1;")?;
        assert!(
            project
                .move_across_volumes(
                    &target,
                    &parent,
                    leaf,
                    &parent,
                    Path::new("Original"),
                    ".stale",
                    None
                )
                .is_err()
        );
        assert!(!target.exists());
        project.authorize(&path)?;
        assert_eq!(
            fs::read_to_string(path.join("index.ts"))?,
            "export default () => 1;"
        );
        let original_parent = root.join("Source");
        fs::create_dir(&original_parent)?;
        let original_folder = Folder::open(&original_parent)?;
        fs::rename(&path, original_parent.join("Original"))?;
        let project = Project::open(original_parent.join("Original"))?;
        let package =
            serde_json::to_vec(&json!({"projectId": project.id, "displayName":"Original"}))?;
        let moved = project.move_across_volumes(
            &target,
            &parent,
            leaf,
            &original_folder,
            Path::new("Original"),
            ".retained",
            Some(package),
        )?;
        assert_eq!(moved.id, project.id);
        if let Some(identity) = project.legacy_identity()? {
            assert_eq!(
                Project::open(target.clone())?.recent_match(
                    &project.path,
                    &project.id,
                    Some(&identity)
                )?,
                RecentMatch::Verified
            );
            let copy = root.join("Unrelated Copy");
            fs::create_dir(&copy)?;
            fs::copy(target.join("index.ts"), copy.join("index.ts"))?;
            fs::copy(target.join(PACKAGE), copy.join(PACKAGE))?;
            assert_eq!(
                Project::open(copy)?.recent_match(&project.path, &project.id, Some(&identity))?,
                RecentMatch::Different
            );
        }
        assert_eq!(
            fs::read(target.join("node_modules/data"))?,
            b"keep this too"
        );
        assert_eq!(
            fs::read(original_parent.join(".retained/node_modules/data"))?,
            b"keep this too"
        );
        assert!(!original_parent.join(".retained/package.json").exists());
        assert!(!project.path.exists());
        Ok(())
    }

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
