use crate::{
    projects::{Snapshot, source_file, validate_sources},
    scoped_fs::Result,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, Read, Write},
    net::Shutdown,
    os::{
        fd::{AsRawFd, OwnedFd, RawFd},
        unix::net::UnixStream,
    },
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

pub const CHILD_ARG: &str = "--orbital-native-compiler";
const MAX_MESSAGE: usize = 64 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
struct Request {
    entry: String,
    sources: BTreeMap<String, String>,
    edits: Option<Value>,
    #[serde(default)]
    discover_json: bool,
}

#[derive(Deserialize)]
pub struct Output {
    pub code: Option<String>,
    pub error: Option<String>,
    #[serde(default)]
    pub skipped: Vec<String>,
    pub ids: Option<Value>,
    pub unrolled: Option<Vec<String>>,
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    #[serde(default)]
    json_imports: BTreeMap<String, BTreeSet<String>>,
}

pub fn run(snapshot: &Snapshot, edits: Option<Value>) -> Result<Output> {
    request(&snapshot.entry, &snapshot.sources, edits, false)
}

fn may_import_json(file: &str, source: &str) -> bool {
    // JSON suffixes can also be written with JavaScript string escapes.
    source_file(file.as_ref()) && (source.contains("json") || source.contains('\\'))
}

pub fn json_imports(
    entry: &str,
    sources: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, BTreeSet<String>>> {
    if !sources
        .iter()
        .any(|(file, source)| may_import_json(file, source))
    {
        return Ok(BTreeMap::new());
    }
    Ok(request(entry, sources, None, true)?.json_imports)
}

fn request(
    entry: &str,
    sources: &BTreeMap<String, String>,
    edits: Option<Value>,
    discover_json: bool,
) -> Result<Output> {
    validate_sources(entry, sources)?;
    let message = serde_json::to_vec(&json!({
        "entry": entry, "sources": sources, "edits": edits, "discover_json": discover_json,
    }))?;
    if message.len() > MAX_MESSAGE {
        return Err("Compiler request exceeds the supported size.".into());
    }
    #[cfg(not(test))]
    let executable = std::env::current_exe()?;
    // Cargo builds the real binary for the integration tests in this package.
    #[cfg(test)]
    let executable = std::env::current_exe()?
        .ancestors()
        .skip(1)
        .map(|dir| dir.join(env!("CARGO_PKG_NAME")))
        .find(|file| file.is_file())
        .ok_or("Run the full host cargo test command to build the executable.")?;
    let scratch = tempfile::tempdir()?;
    let response = run_command(
        Command::new(executable)
            .arg(CHILD_ARG)
            .current_dir(scratch.path()),
        &message,
        DEADLINE,
    )?;
    let output: Output = serde_json::from_slice(&response)
        .map_err(|_| "Native compiler returned an invalid response.")?;
    if let Some(error) = output.error {
        return Err(error.into());
    }
    Ok(output)
}

fn run_command(command: &mut Command, message: &[u8], timeout: Duration) -> Result<Vec<u8>> {
    let (mut stream, child_stream) = UnixStream::pair()?;
    stream.set_nonblocking(true)?;
    let stdin = OwnedFd::from(child_stream.try_clone()?);
    let stdout = OwnedFd::from(child_stream);
    let deadline = Instant::now() + timeout;
    let mut child = command
        .env_clear()
        .stdin(Stdio::from(stdin))
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Could not start the native compiler: {error}"))?;
    // Command retains the child's socket descriptors until its stdio is replaced.
    command.stdin(Stdio::null()).stdout(Stdio::null());
    let response = exchange(&mut child, &mut stream, message, deadline);
    if response.is_err() {
        let _ = child.kill();
        child.wait()?;
    }
    response
}

fn remaining(deadline: Instant) -> Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|remaining| !remaining.is_zero())
        .ok_or_else(|| "Native compiler timed out.".into())
}

fn exchange(
    child: &mut Child,
    stream: &mut UnixStream,
    mut message: &[u8],
    deadline: Instant,
) -> Result<Vec<u8>> {
    // The compiler reads one complete request before writing a response.
    while !message.is_empty() {
        wait_ready(stream, libc::POLLOUT, deadline)?;
        match stream.write(message) {
            Ok(0) => return Err(io::Error::from(io::ErrorKind::WriteZero).into()),
            Ok(size) => message = &message[size..],
            Err(error) if retry(&error) => continue,
            Err(error) => return Err(error.into()),
        }
    }
    stream
        .shutdown(Shutdown::Write)
        .map_err(|error| format!("Could not finish compiler request: {error}"))?;
    let mut response = Vec::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        wait_ready(stream, libc::POLLIN, deadline)?;
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(size) if response.len() + size <= MAX_MESSAGE => {
                response.extend_from_slice(&buffer[..size]);
            }
            Ok(_) => return Err("Native compiler response exceeds the supported size.".into()),
            Err(error) if retry(&error) => continue,
            Err(error) => return Err(error.into()),
        }
    }
    loop {
        if let Some(status) = child.try_wait()? {
            return if status.success() {
                Ok(response)
            } else {
                Err(format!("Native compiler stopped unexpectedly ({status}).").into())
            };
        }
        std::thread::sleep(remaining(deadline)?.min(Duration::from_millis(5)));
    }
}

fn wait_ready(stream: &UnixStream, events: libc::c_short, deadline: Instant) -> Result<()> {
    let mut descriptor = libc::pollfd {
        fd: stream.as_raw_fd(),
        events,
        revents: 0,
    };
    loop {
        let timeout = remaining(deadline)?.as_millis().max(1) as libc::c_int;
        match unsafe { libc::poll(&mut descriptor, 1, timeout) } {
            1 => return Ok(()),
            0 => continue,
            _ => {
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::Interrupted {
                    return Err(error.into());
                }
            }
        }
    }
}

fn retry(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    )
}

pub fn child_main() -> i32 {
    if std::env::args_os().len() != 2 || restrict_child().is_err() {
        return 1;
    }
    let response = child_request().unwrap_or_else(|error| json!({ "error": error.to_string() }));
    let Ok(bytes) = serde_json::to_vec(&response) else {
        return 1;
    };
    let mut stdout = io::stdout().lock();
    let bytes = if bytes.len() <= MAX_MESSAGE {
        &bytes
    } else {
        br#"{"error":"Native compiler response exceeds the supported size."}"#.as_slice()
    };
    i32::from(
        stdout
            .write_all(bytes)
            .and_then(|()| stdout.flush())
            .is_err(),
    )
}

fn restrict_child() -> Result<()> {
    #[cfg(target_os = "linux")]
    let fd_directory = "/proc/self/fd";
    #[cfg(not(target_os = "linux"))]
    let fd_directory = "/dev/fd";
    let descriptors = std::fs::read_dir(fd_directory)?
        .map(|entry| entry.map(|file| file.file_name().to_string_lossy().parse::<RawFd>().ok()))
        .collect::<io::Result<Vec<_>>>()?;
    for fd in descriptors
        .into_iter()
        .flatten()
        .filter(|fd| *fd > libc::STDERR_FILENO)
    {
        unsafe { libc::close(fd) };
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        if unsafe { libc::getrlimit(libc::RLIMIT_AS, &mut limit) } == -1 {
            return Err(io::Error::last_os_error().into());
        }
        #[cfg(target_os = "linux")]
        let baseline = 0;
        #[cfg(target_os = "macos")]
        let baseline = {
            let mut info = std::mem::MaybeUninit::<libc::proc_taskinfo>::uninit();
            let size = std::mem::size_of::<libc::proc_taskinfo>() as libc::c_int;
            let read = unsafe {
                libc::proc_pidinfo(
                    libc::getpid(),
                    libc::PROC_PIDTASKINFO,
                    0,
                    info.as_mut_ptr().cast(),
                    size,
                )
            };
            if read != size {
                return Err("Could not measure native compiler address space.".into());
            }
            // macOS includes the pre-mapped shared region in the address space limit.
            unsafe { info.assume_init() }.pti_virtual_size
        };
        limit.rlim_cur = limit.rlim_cur.min(baseline + 2 * 1024 * 1024 * 1024);
        limit.rlim_max = limit.rlim_cur;
        if unsafe { libc::setrlimit(libc::RLIMIT_AS, &limit) } == -1 {
            return Err(io::Error::last_os_error().into());
        }
    }
    Ok(())
}

fn child_request() -> Result<Value> {
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_MESSAGE as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_MESSAGE {
        return Err("Compiler request exceeds the supported size.".into());
    }
    let request: Request =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid compiler request.")?;
    validate_sources(&request.entry, &request.sources)?;
    if request.discover_json {
        let imports: BTreeMap<_, _> = request
            .sources
            .iter()
            .filter(|(file, source)| may_import_json(file, source))
            .filter_map(|(file, source)| {
                let imports = orbital_compile::json_imports(file, source);
                (!imports.is_empty()).then_some((file, imports))
            })
            .collect();
        Ok(json!({ "json_imports": imports }))
    } else if let Some(edits) = request.edits {
        if edits.as_array().is_none_or(|edits| edits.len() > 128)
            || edits.to_string().len() > 512 * 1024
        {
            return Err("Project edit is too large or invalid.".into());
        }
        let mut sources = request.sources;
        sources.retain(|file, _| source_file(file.as_ref()));
        Ok(orbital_edit::edit(&sources, edits)?)
    } else {
        Ok(json!({ "code": orbital_compile::compile(&request.entry, &request.sources)? }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn child_deadline_covers_blocked_read_and_write() {
        let oversized_pipe_write = vec![0; 1024 * 1024];
        for message in [b"".as_slice(), &oversized_pipe_write] {
            let start = Instant::now();
            let result = run_command(
                Command::new("/bin/sleep").arg("10"),
                message,
                Duration::from_millis(100),
            );
            assert_eq!(
                result.unwrap_err().to_string(),
                "Native compiler timed out."
            );
            assert!(start.elapsed() < Duration::from_secs(5));
        }
    }
}
