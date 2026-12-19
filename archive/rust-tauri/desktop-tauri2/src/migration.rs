//! Offline migration. Close both apps and use a private staging directory separate from either profile.

#[path = "migration_keychain.rs"]
mod keychain;

use rustix::{
    fs::{self, AtFlags, Dir, FileType, Mode, OFlags, RenameFlags, Stat},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    ffi::{OsStr, OsString},
    fs::File,
    io::{self, BufRead, BufReader, Read, Seek},
    os::{
        fd::{AsFd, OwnedFd},
        unix::ffi::OsStrExt,
    },
    path::{Component, Path, PathBuf},
};
use uuid::Uuid;

const SNAPSHOT: &str = "migration-v1";
const RECENT: &str = "recent-projects.json";
const AGENT_MCP: &str = "agent-mcp.json";
const INSTALLED: &str = ".electron-migration-v1";
const REENTRY: &str = "credentials-reentry-required";
const AGENTS: &[&str] = &[
    "antigravity",
    "claude-code",
    "claude-desktop",
    "codex",
    "cursor",
    "gemini-cli",
    "opencode2",
    "vscode",
    "windsurf",
];
const DIR: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const READ: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::CLOEXEC);
const SMALL_JSON: u64 = 1024 * 1024;
const RECOVERY_JSON: u64 = 32 * 1024 * 1024 + 16 * 1024;
const EVENT_LINE: u64 = 64 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum Problem {
    Missing,
    Corrupt,
    Permission,
    Unsafe,
    Overlap,
    Io,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Issue {
    pub path: PathBuf,
    pub problem: Problem,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Published,
    Duplicate,
    Conflict(Vec<PathBuf>),
}

#[derive(Debug, PartialEq, Eq)]
pub struct Report {
    pub outcome: Outcome,
    pub missing: Vec<PathBuf>,
    pub skipped: Vec<PathBuf>,
}

type Result<T> = std::result::Result<T, Issue>;
type Identity = (fs::Dev, u64);

fn issue(path: impl Into<PathBuf>, problem: Problem) -> Issue {
    Issue {
        path: path.into(),
        problem,
    }
}

fn io_issue(path: impl Into<PathBuf>, error: impl Into<io::Error>) -> Issue {
    let problem = match Errno::from_io_error(&error.into()) {
        Some(Errno::NOENT) => Problem::Missing,
        Some(Errno::ACCESS | Errno::PERM) => Problem::Permission,
        Some(Errno::LOOP | Errno::NOTDIR) => Problem::Unsafe,
        _ => Problem::Io,
    };
    issue(path, problem)
}

fn identity(stat: &Stat) -> Identity {
    (stat.st_dev, stat.st_ino)
}

fn permissions(stat: &Stat, needed: u32, forbidden: u32) -> bool {
    // geteuid has no preconditions.
    stat.st_uid == (unsafe { libc::geteuid() })
        && u32::from(stat.st_mode) & (needed | forbidden) == needed
}

#[cfg(target_os = "macos")]
fn check_acl(fd: &impl AsFd, path: &Path) -> Result<()> {
    use std::os::fd::AsRawFd;
    unsafe extern "C" {
        fn acl_get_fd_np(fd: libc::c_int, acl_type: libc::c_int) -> *mut libc::c_void;
        fn acl_free(acl: *mut libc::c_void) -> libc::c_int;
    }
    // Darwin returns ENOENT for a descriptor without an extended ACL.
    let acl = unsafe { acl_get_fd_np(fd.as_fd().as_raw_fd(), 0x100) };
    if acl.is_null() {
        if io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT) {
            return Ok(());
        }
    } else {
        unsafe { acl_free(acl) };
    }
    Err(issue(path, Problem::Permission))
}

#[cfg(not(target_os = "macos"))]
fn check_acl(_: &impl AsFd, _: &Path) -> Result<()> {
    Ok(())
}

struct Folder {
    fd: OwnedFd,
    path: PathBuf,
}

impl Folder {
    fn root(path: &Path, label: &str) -> Result<(Self, Vec<Identity>)> {
        let mut parts = path.components();
        if parts.next() != Some(Component::RootDir) {
            return Err(issue(label, Problem::Unsafe));
        }
        let mut fd = fs::open("/", DIR, Mode::empty()).map_err(|e| io_issue(label, e))?;
        let mut lineage = vec![];
        for part in parts {
            let Component::Normal(name) = part else {
                return Err(issue(label, Problem::Unsafe));
            };
            fd = fs::openat(&fd, name, DIR, Mode::empty()).map_err(|e| io_issue(label, e))?;
            let stat = fs::fstat(&fd).map_err(|e| io_issue(label, e))?;
            lineage.push(identity(&stat));
        }
        let stat = fs::fstat(&fd).map_err(|e| io_issue(label, e))?;
        let (needed, forbidden) = match label {
            "source" => (0o500, 0o022),
            "destination" => (0o700, 0o022),
            _ => (0o700, 0o077),
        };
        if lineage.is_empty() || !permissions(&stat, needed, forbidden) {
            return Err(issue(label, Problem::Permission));
        }
        check_acl(&fd, Path::new(label))?;
        Ok((
            Self {
                fd,
                path: PathBuf::new(),
            },
            lineage,
        ))
    }

    fn duplicate(&self) -> Result<Self> {
        let fd = self.fd.try_clone().map_err(|e| io_issue(&self.path, e))?;
        Ok(Self {
            fd,
            path: self.path.clone(),
        })
    }

    fn stat(&self, name: &OsStr) -> Result<Stat> {
        fs::statat(&self.fd, name, AtFlags::SYMLINK_NOFOLLOW)
            .map_err(|e| io_issue(self.path.join(name), e))
    }

    fn child(&self, name: &OsStr, private: bool) -> Result<Self> {
        let path = self.path.join(name);
        let fd = fs::openat(&self.fd, name, DIR, Mode::empty()).map_err(|e| io_issue(&path, e))?;
        let stat = fs::fstat(&fd).map_err(|e| io_issue(&path, e))?;
        if !permissions(&stat, 0o500, if private { 0o077 } else { 0o022 }) {
            return Err(issue(path, Problem::Permission));
        }
        check_acl(&fd, &path)?;
        Ok(Self { fd, path })
    }

    fn create(&self, name: &OsStr) -> Result<Self> {
        fs::mkdirat(&self.fd, name, Mode::RWXU).map_err(|e| io_issue(self.path.join(name), e))?;
        self.child(name, true).inspect_err(|_| {
            // The new directory has not received any data.
            let _ = fs::unlinkat(&self.fd, name, AtFlags::REMOVEDIR);
        })
    }

    fn names(&self) -> Result<BTreeSet<OsString>> {
        Dir::read_from(&self.fd)
            .and_then(|entries| {
                entries
                    .filter_map(|entry| match entry {
                        Ok(entry) => {
                            let name = entry.file_name().to_bytes();
                            (!matches!(name, b"." | b".."))
                                .then(|| Ok(OsStr::from_bytes(name).to_owned()))
                        }
                        Err(error) => Some(Err(error)),
                    })
                    .collect()
            })
            .map_err(|e| io_issue(&self.path, e))
    }

    fn read(&self, name: &OsStr, private: bool) -> Result<File> {
        let path = self.path.join(name);
        let initial = self.stat(name)?;
        if FileType::from_raw_mode(initial.st_mode) != FileType::RegularFile
            || initial.st_nlink != 1
        {
            return Err(issue(path, Problem::Unsafe));
        }
        let fd = fs::openat(&self.fd, name, READ, Mode::empty()).map_err(|e| io_issue(&path, e))?;
        let stat = fs::fstat(&fd).map_err(|e| io_issue(&path, e))?;
        if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
            || stat.st_nlink != 1
            || identity(&initial) != identity(&stat)
        {
            return Err(issue(path, Problem::Unsafe));
        }
        if !permissions(&stat, 0o400, if private { 0o077 } else { 0o022 }) {
            return Err(issue(path, Problem::Permission));
        }
        check_acl(&fd, &path)?;
        Ok(fd.into())
    }

    fn write(&self, name: &OsStr, mut input: impl Read) -> Result<()> {
        let path = self.path.join(name);
        let fd = fs::openat(
            &self.fd,
            name,
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC,
            Mode::RUSR | Mode::WUSR,
        )
        .map_err(|e| io_issue(&path, e))?;
        let stat = fs::fstat(&fd).map_err(|e| io_issue(&path, e))?;
        if stat.st_nlink != 1 || !permissions(&stat, 0o600, 0o077) {
            return Err(issue(path, Problem::Permission));
        }
        check_acl(&fd, &path)?;
        let mut output = File::from(fd);
        io::copy(&mut input, &mut output)
            .and_then(|_| output.sync_all())
            .map_err(|e| io_issue(path, e))
    }
}

fn name(text: &str) -> &OsStr {
    OsStr::new(text)
}

impl Report {
    fn skip_unsafe<T>(&mut self, result: Result<T>) -> Result<Option<T>> {
        match result {
            Ok(value) => Ok(Some(value)),
            Err(Issue {
                path,
                problem: Problem::Unsafe,
            }) => {
                self.skipped.push(path);
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    fn optional<T>(&mut self, result: Result<T>) -> Result<Option<T>> {
        match result {
            Err(Issue {
                path,
                problem: Problem::Missing,
            }) => {
                self.missing.push(path);
                Ok(None)
            }
            other => self.skip_unsafe(other),
        }
    }
}

fn read_json(folder: &Folder, leaf: &OsStr, limit: u64, private: bool) -> Result<Vec<u8>> {
    let path = folder.path.join(leaf);
    let mut bytes = Vec::new();
    folder
        .read(leaf, private)?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| io_issue(&path, e))?;
    if bytes.len() as u64 > limit {
        return Err(issue(path, Problem::Corrupt));
    }
    Ok(bytes)
}

fn json(folder: &Folder, leaf: &OsStr, limit: u64, private: bool) -> Result<(Vec<u8>, Value)> {
    let bytes = read_json(folder, leaf, limit, private)?;
    let value = serde_json::from_slice(&bytes)
        .map_err(|_| issue(folder.path.join(leaf), Problem::Corrupt))?;
    Ok((bytes, value))
}

// JavaScript strings can contain lone UTF-16 code units. Mask only those
// escapes for Rust's strict JSON parser, retaining offsets into the original.
fn mask_lone_surrogates(bytes: &[u8]) -> Option<Vec<u8>> {
    fn unit(bytes: &[u8]) -> Option<u16> {
        let hex = bytes.strip_prefix(b"\\u")?.get(..4)?;
        if !hex.iter().all(u8::is_ascii_hexdigit) {
            return None;
        }
        u16::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()
    }

    let mut masked = None;
    let mut in_string = false;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => in_string = !in_string,
            b'\\' if in_string => match unit(&bytes[i..]) {
                Some(0xd800..=0xdbff) if matches!(unit(&bytes[i + 6..]), Some(0xdc00..=0xdfff)) => {
                    i += 12;
                    continue;
                }
                Some(0xd800..=0xdfff) => {
                    masked.get_or_insert_with(|| bytes.to_vec())[i..i + 6]
                        .copy_from_slice(b"\\u0000");
                    i += 6;
                    continue;
                }
                _ => i += 1,
            },
            _ => {}
        }
        i += 1;
    }
    masked
}

fn chat_json(bytes: &[u8]) -> serde_json::Result<(Value, Option<Vec<u8>>)> {
    match serde_json::from_slice(bytes) {
        Ok(value) => Ok((value, None)),
        Err(error) => {
            let masked = mask_lone_surrogates(bytes).ok_or(error)?;
            Ok((serde_json::from_slice(&masked)?, Some(masked)))
        }
    }
}

fn valid_event(event: &Value) -> bool {
    let valid_item = |item: &Value| {
        item["id"].is_string()
            && match item["kind"].as_str() {
                Some("user" | "assistant" | "reasoning" | "notice") => item["text"].is_string(),
                Some("tool") => {
                    matches!(item["status"].as_str(), Some("running" | "done" | "failed"))
                }
                Some("question") => true,
                _ => false,
            }
    };
    match event["type"].as_str() {
        Some("turn.started") => event["turnId"].is_string() && valid_item(&event["user"]),
        Some("turn.completed") => matches!(
            event["status"].as_str(),
            Some("completed" | "interrupted" | "failed")
        ),
        Some("item.started" | "item.completed") => valid_item(&event["item"]),
        Some("item.delta") => event["itemId"].is_string() && event["text"].is_string(),
        Some("request.opened") => event["request"]["id"].is_string(),
        Some("request.resolved") => event["requestId"].is_string(),
        Some("chat.updated") => event["chat"].is_object(),
        _ => false,
    }
}

// The masked object has already passed full JSON validation. Use its member
// offsets to keep the original JS strings while dropping every resume member.
fn strip_chat_resume(original: &[u8], masked: &[u8]) -> Option<Vec<u8>> {
    let mut offset = 0;
    let mut next = |delimiter| {
        offset += masked[offset..]
            .iter()
            .position(|&b| !b.is_ascii_whitespace())?;
        if masked[offset] != delimiter {
            return None;
        }
        offset += 1;
        let mut values =
            serde_json::Deserializer::from_slice(&masked[offset..]).into_iter::<Value>();
        let value = values.next()?.ok()?;
        let start = offset;
        offset += values.byte_offset();
        Some((value, start, offset))
    };

    let mut output = vec![b'{'];
    let mut delimiter = b'{';
    while let Some((key, start, _)) = next(delimiter) {
        let (_, _, end) = next(b':')?;
        if key.as_str()? != "resume" {
            if output.len() > 1 {
                output.push(b',');
            }
            output.extend_from_slice(&original[start..end]);
        }
        delimiter = b',';
    }
    if masked[offset..].iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'}') {
        return None;
    }
    output.push(b'}');
    Some(output)
}

fn copy_agent_chat(
    source: &Folder,
    backup: &mut Output,
    prepared: &mut Output,
    report: &mut Report,
) -> Result<()> {
    let agent = name("agent-chat");
    let Some(source) = report.optional(source.child(agent, false))? else {
        return Ok(());
    };
    let mut agent_backup = backup.child(agent)?;
    let mut agent_prepared = prepared.child(agent)?;
    let chats = name("chats");
    if let Some(chats_source) = report.optional(source.child(chats, false))? {
        let mut backup = agent_backup.child(chats)?;
        let mut prepared = agent_prepared.child(chats)?;
        copy_chats(&chats_source, &mut backup, &mut prepared, report)?;
        agent_backup.finish(chats, backup);
        agent_prepared.finish(chats, prepared);
    }

    let markers = name("disabled-agents");
    if let Some(source) = report.optional(source.child(markers, false))? {
        let mut backup = agent_backup.child(markers)?;
        let mut prepared = agent_prepared.child(markers)?;
        for leaf in source.names()? {
            if !matches!(
                leaf.to_str(),
                Some("antigravity" | "claude" | "codex" | "local" | "opencode2" | "pi")
            ) {
                continue;
            }
            let leaf = leaf.as_os_str();
            let Some(input) = report.skip_unsafe(source.read(leaf, false))? else {
                continue;
            };
            if input
                .metadata()
                .map_err(|e| io_issue(source.path.join(leaf), e))?
                .len()
                != 0
            {
                return Err(issue(source.path.join(leaf), Problem::Corrupt));
            }
            backup.write(leaf, &[][..])?;
            prepared.write(leaf, &[][..])?;
        }
        agent_backup.finish(markers, backup);
        agent_prepared.finish(markers, prepared);
    }
    backup.finish(agent, agent_backup);
    prepared.finish(agent, agent_prepared);
    Ok(())
}

fn copy_chats(
    source: &Folder,
    backup: &mut Output,
    prepared: &mut Output,
    report: &mut Report,
) -> Result<()> {
    for id in source.names()? {
        if id == ".DS_Store" {
            continue;
        }
        let Some(source) = report.skip_unsafe(source.child(&id, false))? else {
            continue;
        };
        let meta = name("meta.json");
        let Some(original) = report.skip_unsafe(read_json(&source, meta, SMALL_JSON, false))?
        else {
            continue;
        };
        let invalid = || issue(source.path.join(meta), Problem::Corrupt);
        let (mut value, masked) = chat_json(&original).map_err(|_| invalid())?;
        let events = name("events.jsonl");
        let input = match source.read(events, false) {
            Err(error) if error.problem == Problem::Unsafe => {
                report.skipped.push(error.path);
                continue;
            }
            other => report.optional(other)?,
        };
        if !id
            .to_str()
            .is_some_and(|id| value["id"].as_str() == Some(id))
            || !["projectId", "cwd", "title", "harness", "model"]
                .iter()
                .all(|&key| value[key].is_string())
            || !["createdAt", "updatedAt"]
                .iter()
                .all(|&key| value[key].is_u64())
            || !matches!(
                value["status"].as_str(),
                Some("idle" | "running" | "waiting")
            )
        {
            return Err(invalid());
        }
        let sanitized = if let Some(masked) = masked {
            strip_chat_resume(&original, &masked).ok_or_else(invalid)?
        } else {
            value.as_object_mut().ok_or_else(invalid)?.remove("resume");
            serde_json::to_vec(&value).map_err(|_| invalid())?
        };
        let mut chat_backup = backup.child(&id)?;
        let mut chat_prepared = prepared.child(&id)?;
        chat_backup.write(meta, original.as_slice())?;
        chat_prepared.write(meta, sanitized.as_slice())?;
        if let Some(input) = input {
            let path = source.path.join(events);
            let mut input = match &chat_backup {
                Output::Write(folder) => {
                    folder.write(events, input)?;
                    folder.read(events, true)?
                }
                Output::Compare { .. } => input,
            };
            let mut log = BufReader::new(&mut input);
            let mut line = Vec::new();
            let mut complete = 0;
            let mut suffix = &b""[..];
            loop {
                line.clear();
                let size = (&mut log)
                    .take(EVENT_LINE + 1)
                    .read_until(b'\n', &mut line)
                    .map_err(|e| io_issue(&path, e))?;
                if size == 0 {
                    break;
                }
                if size as u64 > EVENT_LINE {
                    return Err(issue(&path, Problem::Corrupt));
                }
                let text = std::str::from_utf8(&line);
                if !text.is_ok_and(|text| text.trim().is_empty()) {
                    match chat_json(&line) {
                        Ok((event, _)) if valid_event(&event) => {
                            if !line.ends_with(b"\n") {
                                suffix = b"\n";
                            }
                        }
                        Err(error) if !line.ends_with(b"\n") && error.is_eof() => {
                            report.skipped.push(path.clone());
                            break;
                        }
                        _ => return Err(issue(&path, Problem::Corrupt)),
                    }
                }
                complete += size as u64;
            }
            input.rewind().map_err(|e| io_issue(&path, e))?;
            if matches!(chat_backup, Output::Compare { .. }) {
                chat_backup.write(events, &mut input)?;
                input.rewind().map_err(|e| io_issue(&path, e))?;
            }
            chat_prepared.write(events, input.take(complete).chain(suffix))?;
        }
        backup.finish(&id, chat_backup);
        prepared.finish(&id, chat_prepared);
    }
    Ok(())
}

fn copy_recovery(source: &Folder, backup: &mut Output, report: &mut Report) -> Result<()> {
    let leaf = name("fal-recovery");
    let Some(source) = report.optional(source.child(leaf, false))? else {
        return Ok(());
    };
    backup.directory(leaf, |backup| {
        for leaf in source.names()? {
            let Some(id) = leaf
                .to_str()
                .and_then(|s| s.strip_suffix(".json"))
                .filter(|id| {
                    Uuid::parse_str(id).is_ok_and(|uuid| uuid.hyphenated().to_string() == *id)
                })
            else {
                continue;
            };
            let Some((bytes, record)) =
                report.skip_unsafe(json(&source, &leaf, RECOVERY_JSON, true))?
            else {
                continue;
            };
            if record["version"].as_u64() != Some(1)
                || record["id"].as_str() != Some(&format!("byok:{id}"))
                || !record["model"].is_string()
                || !matches!(record["source"].as_str(), Some("desktop" | "local-agent"))
                || !record["createdAt"].is_u64()
                || !record["target"]["projectDir"]
                    .as_str()
                    .is_some_and(|dir| Path::new(dir).is_absolute() && !dir.contains('\0'))
                || !record["target"]["projectId"]
                    .as_str()
                    .is_some_and(|id| !id.is_empty())
                || !record["target"].get("path").is_some_and(|v| {
                    v.is_null()
                        || v.as_str().is_some_and(|path| {
                            !path.contains(['\0', '\\'])
                                && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
                        })
                })
                || !record
                    .get("ref")
                    .is_some_and(|v| v.is_null() || v.is_object())
                || !record
                    .get("files")
                    .is_some_and(|v| v.is_null() || v.is_array())
            {
                return Err(issue(source.path.join(&leaf), Problem::Corrupt));
            }
            backup.write(&leaf, bytes.as_slice())?;
        }
        Ok(())
    })
}

fn copy_drafts(source: &Folder, backup: &mut Output, report: &mut Report) -> Result<()> {
    let drafts = name("Drafts");
    let Some(source) = report.optional(source.child(drafts, false))? else {
        return Ok(());
    };
    backup.directory(drafts, |backup| {
        for id in source.names()? {
            if id.as_encoded_bytes().starts_with(b".") {
                continue;
            }
            let Some(source) = report.skip_unsafe(source.child(&id, false))? else {
                continue;
            };
            let package = name("package.json");
            let Some((bytes, metadata)) =
                report.skip_unsafe(json(&source, package, SMALL_JSON, false))?
            else {
                continue;
            };
            let invalid = || issue(source.path.join(package), Problem::Corrupt);
            if !id
                .to_str()
                .is_some_and(|id| metadata["projectId"].as_str() == Some(id))
            {
                return Err(invalid());
            }
            let entry = metadata["main"].as_str().ok_or_else(invalid)?;
            let entry = Path::new(entry.strip_prefix("./").unwrap_or(entry));
            let mut files = BTreeSet::new();
            let mut dirs = BTreeSet::new();
            let mut imports = BTreeSet::new();
            let copied = backup.directory(&id, |dest| {
                find_draft_json_imports(&source, Path::new(""), &mut imports)?;
                dest.write(package, bytes.as_slice())?;
                files.insert(PathBuf::from(package));
                copy_draft_files(
                    &source,
                    dest,
                    Path::new(""),
                    &imports,
                    &mut files,
                    &mut dirs,
                )
            });
            if report.skip_unsafe(copied)?.is_none() {
                continue;
            }
            if entry.file_name().is_none()
                || !entry
                    .components()
                    .all(|part| matches!(part, Component::Normal(_)))
                || !files.contains(entry)
            {
                return Err(invalid());
            }
            report.missing.extend(
                imports
                    .difference(&files)
                    .map(|path| source.path.join(path)),
            );
            report_missing_assets(&source, &files, &dirs, report)?;
        }
        Ok(())
    })
}

// shortcut: inspect assets[].source in parseable manifests up to 1 MiB, revisit when larger manifests need diagnostics.
// URLs, absolute paths, traversal, and non-portable paths are left unresolved.
// Checking archived paths avoids opening any manifest reference.
fn report_missing_assets(
    source: &Folder,
    files: &BTreeSet<PathBuf>,
    dirs: &BTreeSet<PathBuf>,
    report: &mut Report,
) -> Result<()> {
    let manifest = name("assets.yml");
    if !files.contains(Path::new(manifest)) {
        return Ok(());
    }
    let mut bytes = vec![];
    source
        .read(manifest, false)?
        .take(SMALL_JSON + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| io_issue(source.path.join(manifest), e))?;
    if bytes.len() as u64 > SMALL_JSON {
        return Ok(());
    }
    let Ok(manifest) = yaml::from_slice::<yaml::Value>(&bytes) else {
        return Ok(());
    };
    let Some(assets) = manifest["assets"].as_sequence() else {
        return Ok(());
    };
    let mut missing = BTreeSet::new();
    for asset in assets {
        let Some(path) = asset["source"].as_str() else {
            continue;
        };
        let relative = Path::new(path.strip_prefix("./").unwrap_or(path));
        let archived = if asset["type"].as_str() == Some("SEQUENCE") {
            dirs
        } else {
            files
        };
        if !path.contains([':', '\\', '\0'])
            && relative.file_name().is_some()
            && relative
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
            && !archived.contains(relative)
        {
            missing.insert(source.path.join(relative));
        }
    }
    report.missing.extend(missing);
    Ok(())
}

fn excluded_draft_name(text: &str, top: bool) -> bool {
    (text.starts_with('.') && !(top && text == ".gitignore"))
        || matches!(
            text.to_ascii_lowercase().as_str(),
            "node_modules"
                | "cache"
                | "dist"
                | "build"
                | "credentials"
                | "secrets"
                | "credentials.json"
                | "secrets.json"
                | "endpoint.json"
                | "package.json"
        )
}

fn draft_entries(source: &Folder, relative: &Path) -> Result<Vec<(OsString, FileType)>> {
    if source.path.components().count() > 64 {
        return Err(issue(&source.path, Problem::Unsafe));
    }
    let top = relative.as_os_str().is_empty();
    source
        .names()?
        .into_iter()
        .filter(|leaf| {
            leaf.to_str()
                .is_some_and(|text| !excluded_draft_name(text, top))
        })
        .map(|leaf| {
            let kind = FileType::from_raw_mode(source.stat(&leaf)?.st_mode);
            if !matches!(kind, FileType::Directory | FileType::RegularFile) {
                return Err(issue(source.path.join(leaf), Problem::Unsafe));
            }
            Ok((leaf, kind))
        })
        .collect()
}

fn find_draft_json_imports(
    source: &Folder,
    relative: &Path,
    imports: &mut BTreeSet<PathBuf>,
) -> Result<()> {
    for (leaf, kind) in draft_entries(source, relative)? {
        let path = relative.join(&leaf);
        if kind == FileType::Directory {
            find_draft_json_imports(&source.child(&leaf, false)?, &path, imports)?;
        } else if matches!(
            path.extension().and_then(OsStr::to_str),
            Some("ts" | "tsx" | "js" | "jsx")
        ) {
            // shortcut: scan source files up to 1 MiB, revisit if the compiler supports larger modules.
            let mut bytes = Vec::new();
            source
                .read(&leaf, false)?
                .take(SMALL_JSON + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| io_issue(source.path.join(&leaf), e))?;
            if bytes.len() as u64 > SMALL_JSON {
                continue;
            }
            let (Some(path), Ok(text)) = (path.to_str(), std::str::from_utf8(&bytes)) else {
                continue;
            };
            if text.contains("json") || text.contains('\\') {
                // The compiler returns normalized paths relative to the draft root.
                imports.extend(
                    orbital_compile::json_imports(path, text)
                        .into_iter()
                        .filter(|path| {
                            !path.contains(':')
                                && !path.split('/').any(|leaf| excluded_draft_name(leaf, false))
                        })
                        .map(PathBuf::from),
                );
            }
        }
    }
    Ok(())
}

// Archive project source and media without reading tool state, dotfiles or external asset paths.
fn copy_draft_files(
    source: &Folder,
    dest: &mut Output,
    relative: &Path,
    imports: &BTreeSet<PathBuf>,
    files: &mut BTreeSet<PathBuf>,
    dirs: &mut BTreeSet<PathBuf>,
) -> Result<()> {
    let top = relative.as_os_str().is_empty();
    for (leaf, kind) in draft_entries(source, relative)? {
        let text = leaf.to_str().unwrap();
        let path = relative.join(&leaf);
        if kind == FileType::Directory {
            let child = source.child(&leaf, false)?;
            dest.directory(&leaf, |dest| {
                copy_draft_files(&child, dest, &path, imports, files, dirs)
            })?;
            dirs.insert(path);
        } else if imports.contains(&path)
            || (top
                && matches!(
                    text,
                    "assets.yml" | "tsconfig.json" | "README.md" | ".gitignore"
                ))
            || matches!(
                Path::new(text)
                    .extension()
                    .and_then(OsStr::to_str)
                    .map(str::to_ascii_lowercase)
                    .as_deref(),
                Some(
                    "ts" | "tsx"
                        | "js"
                        | "jsx"
                        | "mjs"
                        | "css"
                        | "png"
                        | "jpg"
                        | "jpeg"
                        | "webp"
                        | "gif"
                        | "mask"
                        | "svg"
                        | "avif"
                        | "mp4"
                        | "mov"
                        | "webm"
                        | "m4v"
                        | "mp3"
                        | "wav"
                        | "m4a"
                        | "aac"
                        | "ogg"
                        | "flac"
                        | "ttf"
                        | "otf"
                        | "woff"
                        | "woff2"
                )
            )
        {
            dest.write(&leaf, source.read(&leaf, false)?)?;
            files.insert(path);
        }
    }
    Ok(())
}

fn equal_files(a: impl Read, b: File) -> io::Result<bool> {
    let (mut a, mut b) = (BufReader::new(a), BufReader::new(b));
    loop {
        let (left, right) = (a.fill_buf()?, b.fill_buf()?);
        let len = left.len().min(right.len());
        if len == 0 {
            return Ok(left.is_empty() && right.is_empty());
        }
        if left[..len] != right[..len] {
            return Ok(false);
        }
        a.consume(len);
        b.consume(len);
    }
}

enum Output {
    Write(Folder),
    Compare {
        actual: Option<Folder>,
        // Unmatched actual entries plus missing or mismatched expected entries.
        conflicts: BTreeSet<PathBuf>,
    },
}

fn comparable<T>(result: Result<T>) -> Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if matches!(error.problem, Problem::Missing | Problem::Unsafe) => Ok(None),
        Err(error) => Err(error),
    }
}

impl Output {
    fn compare(actual: Option<Folder>) -> Result<Self> {
        let mut conflicts = BTreeSet::new();
        if let Some(folder) = &actual {
            conflicts.extend(folder.names()?.iter().map(|leaf| folder.path.join(leaf)));
        }
        Ok(Self::Compare { actual, conflicts })
    }

    fn directory(
        &mut self,
        leaf: &OsStr,
        build: impl FnOnce(&mut Self) -> Result<()>,
    ) -> Result<()> {
        let mut child = self.child(leaf)?;
        let result = build(&mut child);
        if result.is_ok() {
            self.finish(leaf, child);
        } else if let (Self::Write(parent), Self::Write(child)) = (self, child) {
            discard(parent, leaf, &child)?;
        }
        result
    }

    fn child(&self, leaf: &OsStr) -> Result<Self> {
        match self {
            Self::Write(parent) => Ok(Self::Write(parent.create(leaf)?)),
            Self::Compare {
                actual: Some(parent),
                ..
            } => Self::compare(comparable(parent.child(leaf, true))?),
            Self::Compare { actual: None, .. } => Self::compare(None),
        }
    }

    fn finish(&mut self, leaf: &OsStr, child: Self) {
        if let Self::Compare {
            actual: Some(parent),
            conflicts,
        } = self
        {
            let path = parent.path.join(leaf);
            if let Self::Compare {
                actual: Some(_),
                conflicts: child_conflicts,
            } = child
            {
                conflicts.remove(&path);
                conflicts.extend(child_conflicts);
            } else {
                conflicts.insert(path);
            }
        }
    }

    fn write(&mut self, leaf: &OsStr, input: impl Read) -> Result<()> {
        match self {
            Self::Write(folder) => folder.write(leaf, input),
            Self::Compare {
                actual: Some(folder),
                conflicts,
            } => {
                let path = folder.path.join(leaf);
                if let Some(file) = comparable(folder.read(leaf, true))?
                    && equal_files(input, file).map_err(|e| io_issue(&path, e))?
                {
                    conflicts.remove(&path);
                    return Ok(());
                }
                conflicts.insert(path);
                Ok(())
            }
            Self::Compare { actual: None, .. } => Ok(()),
        }
    }
}

fn remove_scratch(folder: &Folder) -> Result<()> {
    for leaf in folder.names()? {
        let is_dir = FileType::from_raw_mode(folder.stat(&leaf)?.st_mode) == FileType::Directory;
        if is_dir {
            remove_scratch(&folder.child(&leaf, true)?)?;
        }
        fs::unlinkat(
            &folder.fd,
            &leaf,
            if is_dir {
                AtFlags::REMOVEDIR
            } else {
                AtFlags::empty()
            },
        )
        .map_err(|e| io_issue(folder.path.join(leaf), e))?;
    }
    Ok(())
}

fn discard(parent: &Folder, leaf: &OsStr, scratch: &Folder) -> Result<()> {
    remove_scratch(scratch)?;
    fs::unlinkat(&parent.fd, leaf, AtFlags::REMOVEDIR).map_err(|e| io_issue("staging", e))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Recent {
    dir: String,
    id: String,
    recorded_at: String,
    last_opened_at: String,
}

fn recent(bytes: &[u8]) -> Result<Vec<Recent>> {
    let entries: Vec<Recent> =
        serde_json::from_slice(bytes).map_err(|_| issue(RECENT, Problem::Corrupt))?;
    let mut dirs = BTreeSet::new();
    let valid_date = |value: &str| {
        value.len() == 24
            && value.ends_with('Z')
            && time::OffsetDateTime::parse(value, &time::format_description::well_known::Rfc3339)
                .is_ok()
    };
    if entries.len() > 4096
        || entries.iter().any(|item| {
            item.dir.len() > 4096
                || !item.dir.starts_with('/')
                || item.dir[1..]
                    .split('/')
                    .any(|part| part.is_empty() || matches!(part, "." | ".."))
                || item.dir.chars().any(char::is_control)
                || !dirs.insert(&item.dir)
                || item.id.len() > 128
                || !item
                    .id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
                || !valid_date(&item.recorded_at)
                || !valid_date(&item.last_opened_at)
        })
    {
        return Err(issue(RECENT, Problem::Corrupt));
    }
    Ok(entries)
}

fn agent_ids(bytes: &[u8]) -> Result<Vec<String>> {
    let ids: Vec<String> =
        serde_json::from_slice(bytes).map_err(|_| issue(AGENT_MCP, Problem::Corrupt))?;
    let mut seen = BTreeSet::new();
    if ids
        .iter()
        .any(|id| !AGENTS.contains(&id.as_str()) || !seen.insert(id))
    {
        return Err(issue(AGENT_MCP, Problem::Corrupt));
    }
    Ok(ids)
}

fn handoff(folder: &Folder, leaf: &str) -> Result<Option<Vec<u8>>> {
    match read_json(folder, name(leaf), SMALL_JSON, true) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.problem == Problem::Missing => Ok(None),
        Err(error) => Err(error),
    }
}

/// Publish a complete snapshot by exclusive rename. Compare an existing
/// snapshot read-only, including when another preparation wins the rename.
pub fn prepare(source: &Path, staging: &Path) -> Result<Report> {
    let (source, source_ids) = Folder::root(source, "source")?;
    let (staging, staging_ids) = Folder::root(staging, "staging")?;
    if source_ids.contains(staging_ids.last().unwrap())
        || staging_ids.contains(source_ids.last().unwrap())
    {
        return Err(issue("staging", Problem::Overlap));
    }
    let run = |output: &mut Output| {
        let mut report = Report {
            outcome: Outcome::Published,
            missing: vec![],
            skipped: vec![],
        };
        let backup_name = name("backup");
        let prepared_name = name("prepared");
        let mut backup = output.child(backup_name)?;
        let mut prepared = output.child(prepared_name)?;
        let ai = name("ai-source.json");
        if let Some((bytes, value)) = report.optional(json(&source, ai, SMALL_JSON, false))? {
            if !value.as_object().is_some_and(|fields| fields.len() == 1) {
                return Err(issue(ai, Problem::Corrupt));
            }
            let mode = value["source"]
                .as_str()
                .filter(|mode| matches!(*mode, "cloud" | "byok"))
                .ok_or_else(|| issue(ai, Problem::Corrupt))?;
            backup.write(ai, bytes.as_slice())?;
            prepared.write(name("byok-mode"), mode.as_bytes())?;
        }
        if let Some(bytes) = handoff(&source, RECENT)? {
            recent(&bytes)?;
            backup.write(name(RECENT), bytes.as_slice())?;
            prepared.write(name(RECENT), bytes.as_slice())?;
        }
        if let Some(bytes) = handoff(&source, AGENT_MCP)? {
            agent_ids(&bytes)?;
            backup.write(name(AGENT_MCP), bytes.as_slice())?;
            prepared.write(name(AGENT_MCP), bytes.as_slice())?;
        }
        match source.stat(name("credentials.vault")) {
            Ok(_)
                if keychain::transfer(true, None, "") == Err(keychain::TransferError::Reentry) =>
            {
                prepared.write(name(REENTRY), &[][..])?;
            }
            Ok(_) => return Err(issue("credentials.vault", Problem::Unsafe)),
            Err(error) if error.problem == Problem::Missing => {}
            Err(error) => return Err(error),
        }
        copy_agent_chat(&source, &mut backup, &mut prepared, &mut report)?;
        copy_drafts(&source, &mut backup, &mut report)?;
        copy_recovery(&source, &mut backup, &mut report)?;
        output.finish(backup_name, backup);
        output.finish(prepared_name, prepared);
        Ok(report)
    };
    let compare_existing = || -> Result<Report> {
        let mut actual = Output::compare(comparable(staging.child(name(SNAPSHOT), true))?)?;
        let mut report = run(&mut actual)?;
        if let Output::Compare {
            actual,
            mut conflicts,
        } = actual
        {
            if actual.is_none() {
                conflicts.insert(SNAPSHOT.into());
            }
            report.outcome = if conflicts.is_empty() {
                Outcome::Duplicate
            } else {
                Outcome::Conflict(conflicts.into_iter().collect())
            };
        }
        Ok(report)
    };
    match staging.stat(name(SNAPSHOT)) {
        Ok(_) => return compare_existing(),
        Err(error) if error.problem == Problem::Missing => {}
        Err(error) => return Err(error),
    }

    let scratch_name = format!(".migration-{}", Uuid::new_v4());
    let mut output = Output::Write(staging.create(name(&scratch_name))?);
    let result = run(&mut output).and_then(|report| {
        match fs::renameat_with(
            &staging.fd,
            scratch_name.as_str(),
            &staging.fd,
            SNAPSHOT,
            RenameFlags::NOREPLACE,
        ) {
            Ok(()) => Ok(Some(report)),
            Err(Errno::EXIST | Errno::NOTEMPTY) => Ok(None),
            Err(error) => Err(io_issue(SNAPSHOT, error)),
        }
    });
    if let Ok(Some(report)) = result {
        return Ok(report);
    }
    if let Output::Write(scratch) = output {
        discard(&staging, name(&scratch_name), &scratch)?;
    }
    result?;
    compare_existing()
}

fn destination(path: &Path) -> Result<(Folder, Vec<Identity>, &OsStr)> {
    let leaf = path
        .file_name()
        .ok_or_else(|| issue("destination", Problem::Unsafe))?;
    let parent = path
        .parent()
        .ok_or_else(|| issue("destination", Problem::Unsafe))?;
    let (folder, identities) = Folder::root(parent, "destination")?;
    Ok((folder, identities, leaf))
}

pub const PREVIOUS_TAURI_ID: &str = "studio.diffusion.orbital.tauri2";
pub const ORBITAL_ID: &str = "studio.orbital.editor";
const TAURI_IMPORTED: &str = ".previous-tauri-import-v1";

/// Import only the approved project source and media from a closed previous Tauri 2 profile.
pub fn import_previous_tauri(source: &Path, target: &Path) -> Result<Outcome> {
    if source.file_name() != Some(name(PREVIOUS_TAURI_ID)) {
        return Err(issue("source", Problem::Unsafe));
    }
    let (parent, parent_ids, leaf) = destination(target)?;
    if leaf != name(ORBITAL_ID) {
        return Err(issue("destination", Problem::Unsafe));
    }
    let (source, source_ids) = Folder::root(source, "source")?;
    if parent_ids.contains(source_ids.last().unwrap()) {
        return Err(issue("destination", Problem::Overlap));
    }

    let populate = |output: &mut Output| {
        let mut report = Report {
            outcome: Outcome::Published,
            missing: vec![],
            skipped: vec![],
        };
        copy_drafts(&source, output, &mut report)?;
        if let Some(path) = report.skipped.into_iter().next() {
            return Err(issue(path, Problem::Unsafe));
        }
        // A previous profile with no Drafts has no approved data to import.
        if report
            .missing
            .iter()
            .any(|path| path == Path::new("Drafts"))
        {
            return Err(issue("Drafts", Problem::Missing));
        }
        output.write(name(TAURI_IMPORTED), &[][..])
    };

    let compare_existing = |stat: Stat| {
        if source_ids.contains(&identity(&stat)) {
            return Err(issue("destination", Problem::Overlap));
        }
        let target = parent.child(leaf, true)?;
        if identity(&fs::fstat(&target.fd).map_err(|e| io_issue("destination", e))?)
            != identity(&stat)
        {
            return Err(issue("destination", Problem::Unsafe));
        }
        let mut output = Output::compare(Some(target))?;
        populate(&mut output)?;
        let Output::Compare { conflicts, .. } = output else {
            unreachable!()
        };
        Ok(if conflicts.is_empty() {
            Outcome::Duplicate
        } else {
            Outcome::Conflict(conflicts.into_iter().collect())
        })
    };

    match parent.stat(leaf) {
        Ok(stat) => return compare_existing(stat),
        Err(error) if error.problem == Problem::Missing => {}
        Err(error) => return Err(error),
    }
    let scratch_name = format!(".tauri-import-{}", Uuid::new_v4());
    let scratch = parent.create(name(&scratch_name))?;
    let result = (|| {
        populate(&mut Output::Write(scratch.duplicate()?))?;
        fs::fsync(&scratch.fd).map_err(|e| io_issue("destination", e))?;
        match fs::renameat_with(
            &parent.fd,
            scratch_name.as_str(),
            &parent.fd,
            leaf,
            RenameFlags::NOREPLACE,
        ) {
            Ok(()) => Ok(true),
            Err(Errno::EXIST | Errno::NOTEMPTY) => Ok(false),
            Err(error) => Err(io_issue("destination", error)),
        }
    })();
    if matches!(result, Ok(true)) {
        fs::fsync(&parent.fd).map_err(|e| io_issue("destination", e))?;
        return Ok(Outcome::Published);
    }
    discard(&parent, name(&scratch_name), &scratch)?;
    result?;
    compare_existing(parent.stat(leaf)?)
}

pub fn install(staging: &Path, target: &Path) -> Result<()> {
    let (staging, staging_ids) = Folder::root(staging, "staging")?;
    let (parent, destination_ids, leaf) = destination(target)?;
    if destination_ids.contains(staging_ids.last().unwrap()) {
        return Err(issue("destination", Problem::Overlap));
    }
    match parent.stat(leaf) {
        Err(error) if error.problem == Problem::Missing => {}
        Err(error) => return Err(error),
        Ok(_) => return Err(issue("destination", Problem::Unsafe)),
    }
    let snapshot = staging.child(name(SNAPSHOT), true)?;
    let prepared = snapshot.child(name("prepared"), true)?;
    let backup = snapshot.child(name("backup"), true)?;
    let scratch_name = format!(".migration-install-{}", Uuid::new_v4());
    let scratch = parent.create(name(&scratch_name))?;
    let result = (|| {
        for file in [RECENT, AGENT_MCP, REENTRY, "byok-mode"] {
            if let Some(bytes) = handoff(&prepared, file)? {
                match file {
                    RECENT => {
                        recent(&bytes)?;
                    }
                    AGENT_MCP => {
                        agent_ids(&bytes)?;
                    }
                    REENTRY if !bytes.is_empty() => return Err(issue(file, Problem::Corrupt)),
                    "byok-mode" if !matches!(bytes.as_slice(), b"byok" | b"cloud") => {
                        return Err(issue(file, Problem::Corrupt));
                    }
                    _ => {}
                }
                scratch.write(name(file), bytes.as_slice())?;
            }
        }
        let mut output = Output::Write(scratch.duplicate()?);
        let mut ignore = Output::compare(None)?;
        let mut report = Report {
            outcome: Outcome::Published,
            missing: vec![],
            skipped: vec![],
        };
        copy_agent_chat(&backup, &mut ignore, &mut output, &mut report)?;
        copy_drafts(&backup, &mut output, &mut report)?;
        if !report.skipped.is_empty() {
            return Err(issue("snapshot", Problem::Unsafe));
        }
        scratch.write(name(INSTALLED), &[][..])?;
        fs::fsync(&scratch.fd).map_err(|e| io_issue("destination", e))?;
        fs::renameat_with(
            &parent.fd,
            scratch_name.as_str(),
            &parent.fd,
            leaf,
            RenameFlags::NOREPLACE,
        )
        .map_err(|e| io_issue("destination", e))
    })();
    if result.is_err() {
        discard(&parent, name(&scratch_name), &scratch)?;
    } else {
        fs::fsync(&parent.fd).map_err(|e| io_issue("destination", e))?;
    }
    result
}

pub fn rollback(
    target: &Path,
    restore_mcp: impl FnOnce(&[String]) -> std::result::Result<(), ()>,
) -> Result<()> {
    let (parent, _, leaf) = destination(target)?;
    let installed = parent.child(leaf, true)?;
    if handoff(&installed, INSTALLED)?.as_deref() != Some(&[]) {
        return Err(issue("destination", Problem::Unsafe));
    }
    let mut retained = leaf.to_os_string();
    retained.push(".rollback");
    match parent.stat(&retained) {
        Err(error) if error.problem == Problem::Missing => {}
        Err(error) => return Err(error),
        Ok(_) => return Err(issue("rollback", Problem::Unsafe)),
    }
    let mut agents = Vec::new();
    for id in AGENTS {
        let journal = format!(".electron-mcp-{id}.json");
        match installed.stat(name(&journal)) {
            Ok(_) => agents.push((*id).to_owned()),
            Err(error) if error.problem == Problem::Missing => {}
            Err(error) => return Err(error),
        }
    }
    if !agents.is_empty() {
        restore_mcp(&agents).map_err(|()| issue(AGENT_MCP, Problem::Unsafe))?;
    }
    fs::renameat_with(
        &parent.fd,
        leaf,
        &parent.fd,
        retained,
        RenameFlags::NOREPLACE,
    )
    .map_err(|e| io_issue("destination", e))?;
    fs::fsync(&parent.fd).map_err(|e| io_issue("destination", e))
}

#[cfg(all(target_os = "macos", feature = "electron-cutover"))]
fn installed_profile(profile: &Path) -> Result<Option<Folder>> {
    let (parent, _, leaf) = destination(profile)?;
    let folder = match parent.child(leaf, true) {
        Ok(folder) => folder,
        Err(error) if error.problem == Problem::Missing => return Ok(None),
        Err(error) => return Err(error),
    };
    Ok((handoff(&folder, INSTALLED)?.as_deref() == Some(&[])).then_some(folder))
}

#[cfg(all(target_os = "macos", feature = "electron-cutover"))]
pub fn recent_projects(profile: &Path) -> Result<Option<Vec<Recent>>> {
    let Some(folder) = installed_profile(profile)? else {
        return Ok(None);
    };
    handoff(&folder, RECENT)?
        .map(|bytes| recent(&bytes))
        .transpose()
}

#[cfg(all(target_os = "macos", feature = "electron-cutover"))]
pub fn acknowledge_recent_projects(profile: &Path) -> Result<()> {
    if let Some(folder) = installed_profile(profile)? {
        match fs::unlinkat(&folder.fd, RECENT, AtFlags::empty()) {
            Ok(()) => fs::fsync(&folder.fd).map_err(|e| io_issue(RECENT, e))?,
            Err(Errno::NOENT) => {}
            Err(error) => return Err(io_issue(RECENT, error)),
        }
    }
    Ok(())
}

#[cfg(all(target_os = "macos", feature = "electron-cutover"))]
pub fn mcp_agents(profile: &Path) -> Result<Option<Vec<String>>> {
    let Some(folder) = installed_profile(profile)? else {
        return Ok(None);
    };
    handoff(&folder, AGENT_MCP)?
        .map(|bytes| agent_ids(&bytes))
        .transpose()
}

#[cfg(all(target_os = "macos", feature = "electron-cutover"))]
pub fn credentials_need_reentry(profile: &Path) -> Result<bool> {
    let Some(folder) = installed_profile(profile)? else {
        return Ok(false);
    };
    Ok(handoff(&folder, REENTRY)?.is_some())
}

#[cfg(all(target_os = "macos", feature = "electron-cutover"))]
pub fn command(
    args: &[std::ffi::OsString],
    restore_mcp: impl FnOnce(&Path, &[String]) -> bool,
) -> bool {
    let result = match args {
        [mode, source, staging] if mode == "prepare" => {
            prepare(Path::new(source), Path::new(staging)).and_then(|report| match report.outcome {
                Outcome::Published | Outcome::Duplicate => Ok(()),
                Outcome::Conflict(_) => Err(issue("staging", Problem::Unsafe)),
            })
        }
        [mode, staging, target] if mode == "install" => {
            install(Path::new(staging), Path::new(target))
        }
        [mode, target] if mode == "rollback" => {
            let target = Path::new(target);
            rollback(target, |agents| {
                if restore_mcp(target, agents) {
                    Ok(())
                } else {
                    Err(())
                }
            })
        }
        _ => {
            eprintln!(
                "Usage: --electron-migration prepare <closed Electron profile> <private staging directory> | install <staging> <new Tauri profile> | rollback <Tauri profile>"
            );
            return false;
        }
    };
    match result {
        Ok(()) => {
            if let [mode, _, target] = args
                && mode == "install"
                && credentials_need_reentry(Path::new(target)).unwrap_or(true)
            {
                eprintln!(
                    "Re-enter provider credentials in AI Providers. Electron credentials remain in Electron."
                );
            }
            true
        }
        Err(error) => {
            eprintln!("Offline migration failed ({:?}).", error.problem);
            false
        }
    }
}
