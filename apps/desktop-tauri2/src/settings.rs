mod atomic;
mod config;

use config::TARGETS;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};

static SERIAL: Mutex<()> = Mutex::new(());
const CLI_REPAIR: &str = "Orbital Studio Tauri 2.app/Contents/MacOS/orbital-cli";

fn invalid() -> io::Error {
    io::Error::other("Invalid desktop settings request")
}

fn links(home: &Path, name: &str) -> Vec<PathBuf> {
    let dir = home.join(".local/bin");
    if name == "diffusion" {
        vec![dir.join(name), dir.join("dapi")]
    } else {
        vec![dir.join(name)]
    }
}

fn access(path: &Path, mode: rustix::fs::Access) -> bool {
    rustix::fs::access(path, mode).is_ok()
}

fn current(path: &Path) -> io::Result<Option<PathBuf>> {
    match fs::read_link(path) {
        Ok(target) => Ok(Some(target)),
        Err(error)
            if error.kind() == io::ErrorKind::NotFound
                || error.raw_os_error() == Some(libc::EINVAL) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

pub(crate) fn dispatch(
    channel: &str,
    data: Value,
    binary: &Path,
    home: &Path,
    extra: Option<&Path>,
) -> io::Result<Value> {
    let _serial = SERIAL.lock().map_err(|_| invalid())?;
    run(
        channel,
        data,
        binary,
        home,
        extra,
        crate::identity::MCP_NAME,
    )
}

fn run(
    channel: &str,
    data: Value,
    binary: &Path,
    home: &Path,
    extra: Option<&Path>,
    name: &str,
) -> io::Result<Value> {
    if !home.is_absolute() || !binary.is_absolute() || binary.to_str().is_none() {
        return Err(invalid());
    }
    let available = access(binary, rustix::fs::Access::EXEC_OK);
    match channel {
        "settings:repair" if data.is_null() => {
            Ok(repair(binary, home, extra.ok_or_else(invalid)?, name))
        }
        "cli:status" if data.is_null() => {
            for path in links(home, name) {
                match fs::symlink_metadata(&path) {
                    Ok(_) => {
                        return Ok(
                            json!({"installed":true,"path":path,"managed":current(&path)?.as_deref() == Some(binary),"available":available}),
                        );
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
            Ok(json!({"installed":false,"path":null,"managed":false,"available":available}))
        }
        "cli:install" if data.is_null() => Ok(install(binary, home, name, available)),
        "cli:uninstall" if data.is_null() => {
            let mut removed = false;
            for path in links(home, name) {
                if current(&path)?.as_deref() == Some(binary) {
                    let parent = atomic::directory(path.parent().unwrap())?;
                    let leaf = path.file_name().unwrap();
                    let target = rustix::fs::readlinkat(&parent, leaf, Vec::new())?;
                    if target.to_bytes() != binary.as_os_str().as_encoded_bytes() {
                        continue;
                    }
                    rustix::fs::unlinkat(&parent, leaf, rustix::fs::AtFlags::empty())?;
                    removed = true;
                }
            }
            Ok(json!({"status":if removed {"removed"} else {"absent"}}))
        }
        "mcp:status" if data == json!({"interactive":true}) => {
            let agents = TARGETS.iter().map(|target| {
                let path = target.config(home);
                let text = atomic::read(&path)?.unwrap_or_default();
                let connected = target.ownership(&text, binary, name).is_ok_and(|(connected, _)| connected);
                Ok(json!({"id":target.id,"label":target.label,"config":path,"detected":target.detected(home),
                    "connected":connected,"unavailable":(!available).then_some("The Tauri MCP command is unavailable.")}))
            }).collect::<io::Result<Vec<_>>>()?;
            Ok(json!({"url":"","agents":agents}))
        }
        "mcp:apply" => {
            let add = ids(&data["add"])?;
            let remove = ids(&data["remove"])?;
            if add.iter().chain(&remove).collect::<HashSet<_>>().len() != add.len() + remove.len() {
                return Err(invalid());
            }
            let mut outcome = Outcome::default();
            for (id, adding) in add
                .iter()
                .map(|id| (*id, true))
                .chain(remove.iter().map(|id| (*id, false)))
            {
                let target = TARGETS.iter().find(|target| target.id == id).unwrap();
                let path = target.config(home);
                let apply = || {
                    if adding && !available {
                        return Err(invalid());
                    }
                    if adding {
                        atomic::ensure_directory(path.parent().unwrap())?;
                    }
                    if !adding && atomic::read(&path)?.is_none() {
                        return Ok(false);
                    }
                    atomic::edit(
                        &path,
                        false,
                        |text| target.update(text.unwrap_or_default(), binary, name, adding),
                        || Ok(()),
                    )
                };
                match apply() {
                    Ok(_) => outcome.success(id, adding),
                    Err(error) => {
                        outcome.failure(id, error, "Could not update the agent configuration.")
                    }
                }
            }
            Ok(outcome.value())
        }
        "mcp:migrate-electron" | "mcp:rollback-electron" if name == "diffusion" => {
            let rollback = channel == "mcp:rollback-electron";
            if !rollback && !available {
                return Err(invalid());
            }
            migrate(
                binary,
                home,
                extra.ok_or_else(invalid)?,
                ids(&data)?,
                rollback,
            )
        }
        _ => Err(invalid()),
    }
}

fn install(binary: &Path, home: &Path, name: &str, available: bool) -> Value {
    if !available {
        return json!({"status":"error","error":"The Tauri CLI is unavailable."});
    }
    let mut created = Vec::new();
    let mut install = || -> io::Result<()> {
        let dir = home.join(".local/bin");
        let dir = atomic::ensure_directory(&dir)?;
        for path in links(home, name) {
            if current(&path)?.as_deref() != Some(binary) {
                rustix::fs::symlinkat(binary, &dir, path.file_name().unwrap())?;
                created.push(path);
            }
        }
        Ok(())
    };
    if install().is_ok() {
        return json!({"status":"installed"});
    }
    for path in created {
        if current(&path).is_ok_and(|target| target.as_deref() == Some(binary)) {
            let _ = fs::remove_file(path);
        }
    }
    json!({"status":"error","error":"Could not install the CLI in ~/.local/bin. Check for existing files or permissions."})
}

fn stale(old: &Path, binary: &Path) -> bool {
    let Some(text) = old.to_str() else {
        return false;
    };
    if old == binary
        || !old.is_absolute()
        || text.contains("/AppTranslocation/")
        || text[1..]
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
        || !old.ends_with(CLI_REPAIR)
    {
        return false;
    }
    for path in old.ancestors() {
        if path == Path::new("/") {
            return false;
        }
        match fs::symlink_metadata(path) {
            Ok(info) => {
                return path != old
                    && info.is_dir()
                    && fs::canonicalize(path).is_ok_and(|p| p == path);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return false,
        }
    }
    false
}

fn repair(binary: &Path, home: &Path, executable: &Path, name: &str) -> Value {
    let mut repaired = 0;
    let mut failures = 0;
    let result = |repaired, failures| json!({"repaired":repaired,"failures":failures});
    if name != "orbital"
        || executable != binary.with_file_name("orbital-desktop-tauri2")
        || ![PathBuf::from("/Applications"), home.join("Applications")]
            .iter()
            .any(|root| root.join(CLI_REPAIR) == binary)
    {
        return result(repaired, failures);
    }
    let plist = binary
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("Info.plist");
    if ![binary, executable, &plist]
        .iter()
        .all(|path| path.is_file() && fs::canonicalize(path).is_ok_and(|real| real == *path))
        || ![binary, executable]
            .iter()
            .all(|path| access(path, rustix::fs::Access::EXEC_OK))
    {
        return result(repaired, failures);
    }
    for (key, expected) in [
        ("CFBundleIdentifier", "studio.orbital.editor"),
        ("CFBundleExecutable", "orbital-desktop-tauri2"),
    ] {
        let output = std::process::Command::new("/usr/bin/plutil")
            .args(["-extract", key, "raw", "-o", "-"])
            .arg(&plist)
            .output();
        if !output.is_ok_and(|out| {
            out.status.success()
                && out.stdout.len() <= 4096
                && String::from_utf8_lossy(&out.stdout).trim() == expected
        }) {
            return result(repaired, failures);
        }
    }
    let mut attempt = |result: io::Result<bool>| match result {
        Ok(true) => repaired += 1,
        Err(error) if error.kind() != io::ErrorKind::NotFound => failures += 1,
        _ => {}
    };
    for path in links(home, name) {
        attempt(atomic::edit(
            &path,
            true,
            |text| {
                Ok(text
                    .filter(|old| stale(Path::new(old), binary))
                    .map(|_| binary.to_string_lossy().into_owned()))
            },
            || Ok(()),
        ));
    }
    for target in TARGETS {
        attempt(atomic::edit(
            &target.config(home),
            false,
            |text| {
                let Some(text) = text else {
                    return Ok(None);
                };
                let Some(old) = target.managed_command(text, name)? else {
                    return Ok(None);
                };
                if !stale(Path::new(&old), binary) {
                    return Ok(None);
                }
                let old = json!(old).to_string();
                let new = json!(binary).to_string();
                for (offset, _) in text.match_indices(&old).take(8) {
                    let next = format!("{}{new}{}", &text[..offset], &text[offset + old.len()..]);
                    if target.managed_command(&next, name)?.as_deref() == binary.to_str() {
                        return Ok(Some(next));
                    }
                }
                Ok(None)
            },
            || Ok(()),
        ));
    }
    result(repaired, failures)
}

fn ids(data: &Value) -> io::Result<Vec<&str>> {
    let data = data
        .as_array()
        .filter(|ids| ids.len() <= TARGETS.len())
        .ok_or_else(invalid)?;
    data.iter()
        .map(|id| {
            id.as_str()
                .filter(|id| TARGETS.iter().any(|target| target.id == *id))
                .ok_or_else(invalid)
        })
        .collect()
}

#[derive(Default)]
struct Outcome {
    added: Vec<String>,
    removed: Vec<String>,
    failures: Vec<Value>,
}

impl Outcome {
    fn success(&mut self, id: &str, adding: bool) {
        (if adding {
            &mut self.added
        } else {
            &mut self.removed
        })
        .push(id.to_owned());
    }

    fn failure(&mut self, id: &str, error: io::Error, message: &str) {
        let error = error.get_ref().and_then(|error| error.downcast_ref::<atomic::Conflict>())
            .map_or_else(|| message.to_owned(), |conflict| format!("Concurrent changes were preserved in the private {conflict} directory next to this configuration. Merge those changes before retrying."));
        self.failures.push(json!({"id":id,"error":error}));
    }

    fn value(self) -> Value {
        json!({"added":self.added,"removed":self.removed,"failures":self.failures})
    }
}

#[derive(Deserialize, Serialize)]
struct Journal {
    binary: PathBuf,
    before: String,
}

fn migrate(
    binary: &Path,
    home: &Path,
    profile: &Path,
    agents: Vec<&str>,
    rollback: bool,
) -> io::Result<Value> {
    if agents.iter().collect::<HashSet<_>>().len() != agents.len() {
        return Err(invalid());
    }
    let dir = atomic::directory(profile)?;
    if !atomic::private(&dir, 0o700)? {
        return Err(invalid());
    }
    let mut outcome = Outcome::default();
    for target in TARGETS.iter().filter(|target| agents.contains(&target.id)) {
        let path = target.config(home);
        let journal = profile.join(format!(".electron-mcp-{}.json", target.id));
        let change = || {
            let saved = atomic::read(&journal)?
                .map(|text| {
                    use std::os::unix::fs::MetadataExt;
                    let info = fs::symlink_metadata(&journal)?;
                    if info.uid() != unsafe { libc::geteuid() }
                        || info.mode() & 0o777 != 0o600
                        || text.len() > 8192
                    {
                        return Err(invalid());
                    }
                    let entry: Journal = serde_json::from_str(&text).map_err(io::Error::other)?;
                    if !entry.binary.is_absolute()
                        || !entry.binary.ends_with("orbital-cli")
                        || entry.before.is_empty()
                    {
                        return Err(invalid());
                    }
                    Ok(entry)
                })
                .transpose()?;
            let pending = RefCell::new(None);
            atomic::edit(
                &path,
                false,
                |text| {
                    let text = text.ok_or_else(invalid)?;
                    if rollback {
                        let saved = saved.as_ref().ok_or_else(invalid)?;
                        return target.restore(text, &saved.binary, home, &saved.before);
                    }
                    let Some(edit) = target.migrate(text, binary, home)? else {
                        if let Some(saved) = &saved
                            && saved.binary == binary
                            && target.restore(text, binary, home, &saved.before)?.is_some()
                        {
                            return Ok(None);
                        }
                        return Err(invalid());
                    };
                    if let Some(saved) = &saved {
                        if saved.binary != binary || saved.before != edit.before {
                            return Err(invalid());
                        }
                    } else {
                        *pending.borrow_mut() = Some(
                            serde_json::to_string(&Journal {
                                binary: binary.into(),
                                before: edit.before.clone(),
                            })
                            .map_err(io::Error::other)?,
                        );
                    }
                    Ok(Some(edit.apply(text)))
                },
                || {
                    if let Some(pending) = pending.borrow_mut().take() {
                        let current = atomic::directory(profile)?;
                        if pending.len() > 8192
                            || !atomic::same_node(
                                &rustix::fs::fstat(&dir)?,
                                &rustix::fs::fstat(&current)?,
                            )
                            || !atomic::private(&current, 0o700)?
                        {
                            return Err(invalid());
                        }
                        atomic::edit(
                            &journal,
                            false,
                            |text| {
                                if text.is_some() {
                                    return Err(invalid());
                                }
                                Ok(Some(pending))
                            },
                            || Ok(()),
                        )?;
                        rustix::fs::fsync(&dir)?;
                    }
                    Ok(())
                },
            )
        };
        match change() {
            Ok(_) => outcome.success(target.id, !rollback),
            Err(error) => outcome.failure(target.id, error, if rollback {
                "Restore this agent’s Electron registration manually or restore its migrated entry and retry."
            } else { "Existing registration could not be migrated safely." }),
        }
    }
    Ok(outcome.value())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sidecar::Supervisor;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn native_settings_dispatch_without_agent_host() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().canonicalize().unwrap();
        let supervisor = Supervisor::new(home.clone());
        let binary = home.join("Applications").join(CLI_REPAIR);
        let bin = binary.parent().unwrap();
        fs::create_dir_all(bin).unwrap();
        let executable = bin.join("orbital-desktop-tauri2");
        for path in [&binary, &executable] {
            fs::write(path, b"synthetic").unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        fs::write(bin.parent().unwrap().join("Info.plist"),
            b"<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>studio.orbital.editor</string><key>CFBundleExecutable</key><string>orbital-desktop-tauri2</string></dict></plist>").unwrap();

        let no_spawn = |channel: &str| {
            assert_eq!(supervisor.spawn_count(), 0, "{channel}");
            assert!(!supervisor.has_session(), "{channel}");
            eprintln!("{channel}: spawns=0 has_session=false");
        };
        let settings = |channel, data| {
            let reply = dispatch(channel, data, &binary, &home, Some(&executable)).unwrap();
            no_spawn(channel);
            reply
        };
        assert_eq!(settings("cli:status", Value::Null)["available"], true);
        assert_eq!(settings("cli:install", Value::Null)["status"], "installed");
        assert_eq!(settings("cli:status", Value::Null)["managed"], true);
        let link = links(&home, crate::identity::MCP_NAME).remove(0);
        let cursor = home.join(".cursor/mcp.json");
        let codex = home.join(".codex/config.toml");
        assert_eq!(
            settings("mcp:apply", json!({"add":["cursor","codex"],"remove":[]}))["added"],
            json!(["cursor", "codex"])
        );
        let status = settings("mcp:status", json!({"interactive":true}));
        for id in ["cursor", "codex"] {
            let registry = status["agents"]
                .as_array()
                .unwrap()
                .iter()
                .find(|agent| agent["id"] == id)
                .unwrap();
            assert_eq!(registry["connected"], true);
        }
        if crate::identity::MCP_NAME == "orbital" {
            let stale = home.join("Missing").join(CLI_REPAIR);
            fs::remove_file(&link).unwrap();
            symlink(&stale, &link).unwrap();
            fs::write(&cursor, format!(r#"{{"large":12345678901234567890123456,"mcpServers":{{"orbital":{{"command":{},"args":["mcp"]}}}}}}"#, json!(stale))).unwrap();
            assert_eq!(
                settings("settings:repair", Value::Null),
                json!({"repaired":2,"failures":0})
            );
            assert_eq!(fs::read_link(link).unwrap(), binary);
            assert!(
                fs::read_to_string(&cursor)
                    .unwrap()
                    .contains("12345678901234567890123456")
            );
        } else {
            assert_eq!(
                settings("settings:repair", Value::Null),
                json!({"repaired":0,"failures":0})
            );
        }
        assert_eq!(
            settings("mcp:apply", json!({"add":[],"remove":["cursor","codex"]}))["removed"],
            json!(["cursor", "codex"])
        );
        assert_eq!(settings("cli:uninstall", Value::Null)["status"], "removed");
        assert_eq!(settings("cli:status", Value::Null)["installed"], false);

        let profile = home.join("private-profile");
        fs::create_dir(&profile).unwrap();
        fs::set_permissions(&profile, fs::Permissions::from_mode(0o700)).unwrap();
        let cursor_text = r#"{"keep":12345678901234567890123456,"mcpServers":{"diffusion":{"url":"http://127.0.0.1:3274/mcp"}}}"#;
        let codex_text = "# keep\r\n[mcp_servers.diffusion]\r\nurl = \"http://127.0.0.1:3274/mcp\"\r\n[other]\r\nfoo = 1\r\n";
        fs::write(&cursor, cursor_text).unwrap();
        fs::write(&codex, codex_text).unwrap();
        let migrate = |channel| {
            let reply = run(
                channel,
                json!(["cursor", "codex"]),
                &binary,
                &home,
                Some(&profile),
                "diffusion",
            )
            .unwrap();
            no_spawn(channel);
            reply
        };
        for _ in 0..2 {
            assert_eq!(
                migrate("mcp:migrate-electron"),
                json!({"added":["cursor","codex"],"removed":[],"failures":[]})
            );
        }
        assert!(
            fs::read_to_string(&cursor)
                .unwrap()
                .contains("12345678901234567890123456")
        );
        for _ in 0..2 {
            assert_eq!(
                migrate("mcp:rollback-electron"),
                json!({"added":[],"removed":["cursor","codex"],"failures":[]})
            );
            assert_eq!(fs::read_to_string(&cursor).unwrap(), cursor_text);
            assert_eq!(fs::read_to_string(&codex).unwrap(), codex_text);
        }
    }
}
