use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const REPO: &str = "ngominhtrungcmag/editor";
const PATH: &str = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
const UNCONFIRMED: &str =
    "GitHub CLI could not confirm issue creation. Check the repository before retrying.";

pub(super) fn report(
    args: &Value,
    version: &str,
    deadline: Instant,
) -> Result<Value, &'static str> {
    run(
        args,
        version,
        Path::new("gh"),
        std::env::home_dir().as_deref(),
        deadline,
    )
}

pub(super) fn run(
    args: &Value,
    version: &str,
    executable: &Path,
    home: Option<&Path>,
    deadline: Instant,
) -> Result<Value, &'static str> {
    let title = args["title"].as_str().unwrap_or_default().trim();
    if title.is_empty() || title.len() > 256 || title.contains(['\r', '\n', '\0']) {
        return Err("Provide a one-line title up to 256 bytes.");
    }
    if args
        .get("logs")
        .is_some_and(|logs| logs.as_f64() != Some(0.0))
    {
        return Err("Tauri reports accept only explicitly supplied text. Set logs to 0.");
    }
    let mut parts = Vec::new();
    if let Some(body) = args["body"]
        .as_str()
        .map(str::trim)
        .filter(|body| !body.is_empty())
    {
        parts.push(body.to_owned());
    }
    if let Some(commands) = args["commands"]
        .as_array()
        .filter(|commands| !commands.is_empty())
    {
        let commands = commands
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>();
        parts.push(format!("## Repro\n\n{}", commands.join("\n")));
    }
    let mut system = std::mem::MaybeUninit::<libc::utsname>::uninit();
    let release = if unsafe { libc::uname(system.as_mut_ptr()) } == 0 {
        let system = unsafe { system.assume_init() };
        unsafe { std::ffi::CStr::from_ptr(system.release.as_ptr()) }
            .to_string_lossy()
            .into_owned()
    } else {
        String::new()
    };
    let platform = if cfg!(target_os = "macos") {
        "darwin"
    } else {
        std::env::consts::OS
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        arch => arch,
    };
    parts.push(format!("## Environment\n\n| | |\n| --- | --- |\n| app | {version} |\n| platform | {platform} {release} ({arch}) |\n| desktop | Tauri 2 |"));
    let mut body = parts.join("\n\n");
    if body.len() > 16 * 1024 || body.contains('\0') {
        return Err("The issue body must be text up to 16 KiB.");
    }
    body.push('\n');

    let deadline = deadline.min(Instant::now() + Duration::from_secs(20));
    if Instant::now() >= deadline {
        return Err(UNCONFIRMED);
    }
    let mut child = Command::new(executable)
        .args([
            "issue",
            "create",
            "--repo",
            REPO,
            "--title",
            title,
            "--body-file",
            "-",
        ])
        .process_group(0)
        .env_clear()
        .env("HOME", home.ok_or(UNCONFIRMED)?)
        .env("PATH", PATH)
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => "GitHub CLI (gh) is unavailable.",
            _ => UNCONFIRMED,
        })?;
    let mut input = child.stdin.take().expect("piped stdin");
    let output = child.stdout.take().expect("piped stdout");
    let errors = child.stderr.take().expect("piped stderr");
    let (tx, rx) = std::sync::mpsc::channel();
    let reader = |pipe: Box<dyn Read + Send>, stderr| {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let result = pipe.take(4097).read_to_end(&mut bytes).map(|_| bytes);
            let _ = tx.send((stderr, result));
        });
    };
    reader(Box::new(output), false);
    reader(Box::new(errors), true);
    std::thread::spawn(move || {
        let _ = input.write_all(body.as_bytes());
    });
    let collect = || {
        let mut stdout = Vec::new();
        for _ in 0..2 {
            let (stderr, bytes) = rx
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|_| UNCONFIRMED)?;
            let bytes = bytes.map_err(|_| UNCONFIRMED)?;
            if bytes.len() > 4096 {
                return Err(UNCONFIRMED);
            }
            if !stderr {
                stdout = bytes;
            }
        }
        Ok(stdout)
    };
    let output = collect().and_then(|stdout| {
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break Ok(stdout),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                _ => break Err(UNCONFIRMED),
            }
        }
    });
    if output.is_err() {
        unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
        let _ = child.wait();
    }
    let output = output?;
    let invalid_url =
        "GitHub CLI did not return an issue URL. Check the repository before retrying.";
    let url = std::str::from_utf8(&output)
        .map_err(|_| invalid_url)?
        .trim()
        .lines()
        .last()
        .ok_or(invalid_url)?;
    let id = url
        .strip_prefix("https://github.com/ngominhtrungcmag/editor/issues/")
        .ok_or(invalid_url)?;
    if id.is_empty()
        || id.len() > 16
        || id.starts_with('0')
        || !id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(invalid_url);
    }
    Ok(json!({"url": url}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn only_supplied_text_reaches_mock_gh() {
        let dir = tempfile::tempdir().unwrap();
        let mock = dir.path().join("gh");
        std::fs::write(&mock, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$HOME/args\"\n/bin/cat > \"$HOME/body\"\nprintf '%s\\n' https://github.com/ngominhtrungcmag/editor/issues/42\n").unwrap();
        std::fs::set_permissions(&mock, std::fs::Permissions::from_mode(0o700)).unwrap();
        let invoke = |args: Value| {
            run(
                &args,
                "test",
                &mock,
                Some(dir.path()),
                Instant::now() + Duration::from_secs(2),
            )
        };
        assert!(invoke(json!({"title":"synthetic","logs":1})).is_err());
        assert!(!dir.path().join("args").exists());
        assert_eq!(
            invoke(json!({"title":" --flag ","body":"details","commands":["example"],"logs":0}))
                .unwrap()["url"],
            "https://github.com/ngominhtrungcmag/editor/issues/42"
        );
        assert_eq!(
            std::fs::read_to_string(dir.path().join("args")).unwrap(),
            "issue\ncreate\n--repo\nngominhtrungcmag/editor\n--title\n--flag\n--body-file\n-\n"
        );
        assert!(
            std::fs::read_to_string(dir.path().join("body"))
                .unwrap()
                .starts_with("details\n\n## Repro\n\nexample\n\n## Environment")
        );
    }
}
