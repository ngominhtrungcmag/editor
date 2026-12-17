//! Private, synchronous RPC. Invoke from a blocking worker, never the UI thread.
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, BufReader, Write},
    os::{
        fd::{AsRawFd, RawFd},
        unix::process::CommandExt,
    },
    path::PathBuf,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Mutex, TryLockError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

const MAX_FRAME: usize = 64 * 1024;
const MAX_ID: u64 = (1 << 53) - 1;
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Error {
    Unavailable,
    Closed,
    Busy,
    Denied,
    InvalidRequest,
    Timeout,
    Transport,
    Protocol,
    Remote,
}

pub(crate) struct Supervisor {
    executable: PathBuf,
    #[cfg(test)]
    entry: Option<PathBuf>,
    state: Mutex<Option<Session>>,
    closed: AtomicBool,
    paid_recovery_lost: AtomicBool,
}

#[derive(Clone, Copy)]
struct Deadline<'a> {
    end: Instant,
    closed: Option<&'a AtomicBool>,
}

impl Deadline<'_> {
    fn remaining(self) -> Result<Duration, Error> {
        if self
            .closed
            .is_some_and(|closed| closed.load(Ordering::Acquire))
        {
            return Err(Error::Closed);
        }
        self.end
            .checked_duration_since(Instant::now())
            .ok_or(Error::Timeout)
    }
}

type SendGuard<'a> = &'a dyn Fn(&mut dyn FnMut() -> io::Result<usize>) -> Option<io::Result<usize>>;

type ReverseHandler<'a> = (&'a str, &'a dyn Fn(Value) -> Result<Value, Error>);

struct Session {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    id: u64,
    reverse_id: u64,
    pending: Option<u64>,
    incoming: Vec<u8>,
    outgoing: Vec<u8>,
    sent: usize,
    paid_recovery_unconfirmed: bool,
    retained: bool,
}

impl Supervisor {
    pub(crate) fn new(bin_dir: PathBuf) -> Self {
        Self {
            executable: bin_dir.join("orbital-agent-host"),
            #[cfg(test)]
            entry: None,
            state: Mutex::default(),
            closed: AtomicBool::new(false),
            paid_recovery_lost: AtomicBool::new(false),
        }
    }

    #[cfg(test)]
    pub(crate) fn test_executable(executable: PathBuf) -> Self {
        let mut supervisor = Self::new(PathBuf::new());
        supervisor.executable = executable;
        supervisor
    }

    fn chat_config(data_dir: PathBuf, cli: Option<PathBuf>) -> Value {
        json!({
            "dataDir": data_dir,
            "version": env!("CARGO_PKG_VERSION"),
            "mcp": crate::services::Services::chat_transport(),
            "cli": cli,
        })
    }

    pub(crate) fn clear_chat_history(
        &self,
        data_dir: PathBuf,
        cli: Option<PathBuf>,
        project_id: &str,
        guard: SendGuard<'_>,
    ) -> Result<Value, Error> {
        let mut config = Self::chat_config(data_dir, cli);
        config["projectId"] = json!(project_id);
        self.call_inner(
            "agent-chat.clear-history",
            config,
            Duration::from_secs(30),
            &[],
            Some(guard),
        )
    }

    pub(crate) fn chat_endpoint(
        &self,
        data_dir: PathBuf,
        cli: Option<PathBuf>,
    ) -> Result<Value, Error> {
        let endpoint = self.call(
            "agent-chat.endpoint",
            Self::chat_config(data_dir, cli),
            Duration::from_secs(5),
            &[],
        )?;
        let port = endpoint["port"]
            .as_u64()
            .filter(|port| (1..=65535).contains(port))
            .ok_or(Error::Protocol)?;
        let token = endpoint["token"]
            .as_str()
            .filter(|token| token.len() == 64 && token.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .ok_or(Error::Protocol)?;
        Ok(json!({"url": format!("ws://127.0.0.1:{port}/?token={token}")}))
    }

    /// The caller supplies the reverse methods authorized for this request.
    /// Reverse handlers must be bounded, nonblocking and must not reenter this supervisor.
    pub(crate) fn call(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
        reverse: &[ReverseHandler<'_>],
    ) -> Result<Value, Error> {
        self.call_inner(method, params, timeout, reverse, None)
    }

    fn call_inner(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
        reverse: &[ReverseHandler<'_>],
        guard: Option<SendGuard<'_>>,
    ) -> Result<Value, Error> {
        if method == "agent-chat.clear-history" && guard.is_none() {
            return Err(Error::Denied);
        }
        if !matches!(
            method,
            "runtime.ping"
                | "runtime.host-info"
                | "agent-chat.endpoint"
                | "agent-chat.clear-history"
                | "mcp.request"
                | "desktop.settings"
                | "desktop.byok"
                | "desktop.byok-listen"
        ) {
            return Err(Error::Denied);
        }
        let deadline = Deadline {
            end: Instant::now().checked_add(timeout).ok_or(Error::Timeout)?,
            closed: Some(&self.closed),
        };
        let mut state = self.state.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => Error::Busy,
            TryLockError::Poisoned(_) => Error::Closed,
        })?;
        deadline.remaining()?;
        if method == "desktop.byok" && self.paid_recovery_lost.load(Ordering::Acquire) {
            return Err(Error::Unavailable);
        }
        let id = state.as_ref().map_or(1, |session| session.id + 1);
        if id > MAX_ID {
            return Err(Error::InvalidRequest);
        }
        let byok_channel = (method == "desktop.byok")
            .then(|| params["channel"].as_str())
            .flatten();
        let paid = matches!(byok_channel, Some("byok:generate" | "byok:job"));
        let flush = byok_channel == Some("byok:flush-checkpoints");
        let transient = matches!(method, "mcp.request" | "desktop.settings");
        let mut request = json!({"jsonrpc":"2.0","id":id,"method":method});
        request["params"] = params;
        let frame = encode_frame(&request)?;
        if state.is_none() {
            *state = Some(Session::start(self, deadline)?);
        }
        let session = state.as_mut().unwrap();
        let result = session.exchange(id, frame, paid, deadline, reverse, guard);
        // Chat and BYOK own services and recovery state. MCP only owns state
        // when a local model preview was actually published.
        session.retained |= !transient
            || result.as_ref().is_ok_and(|reply| {
                reply
                    .pointer("/body/result/structuredContent/job/details/image")
                    .is_some_and(Value::is_string)
            });
        if flush && result.as_ref().is_ok_and(|reply| reply["data"] == true) {
            session.paid_recovery_unconfirmed = false;
        }
        // A deadline must not kill the process holding an unconfirmed paid reference.
        if matches!(result, Err(ref error) if !matches!(error, Error::Remote | Error::Denied)
            && (*error != Error::Timeout || !session.paid_recovery_unconfirmed))
        {
            if session.paid_recovery_unconfirmed {
                self.paid_recovery_lost.store(true, Ordering::Release);
            }
            state.take();
        } else if !session.retained {
            session.shutdown();
            state.take();
        }
        result
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn has_session(&self) -> bool {
        self.state.try_lock().map_or(true, |state| state.is_some())
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn needs_paid_checkpoint_confirmation(&self) -> bool {
        self.state.try_lock().map_or(true, |state| {
            state.is_some() || self.paid_recovery_lost.load(Ordering::Acquire)
        })
    }

    pub(crate) fn shutdown(&self) {
        self.closed.store(true, Ordering::Release);
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(mut session) = state.take() {
            session.shutdown();
        }
    }
}

impl Session {
    fn shutdown(&mut self) {
        let deadline = Deadline {
            end: Instant::now() + SHUTDOWN_TIMEOUT,
            closed: None,
        };
        let id = self.id + 1;
        if id <= MAX_ID {
            let frame = encode_frame(
                &json!({"jsonrpc":"2.0","id":id,"method":"runtime.shutdown","params":null}),
            )
            .expect("fixed shutdown frame fits");
            let _ = self.exchange(id, frame, false, deadline, &[], None);
        }
    }

    fn start(supervisor: &Supervisor, deadline: Deadline<'_>) -> Result<Self, Error> {
        if !supervisor.executable.is_absolute() {
            return Err(Error::Unavailable);
        }
        // Two OS-random UUIDs provide 244 random bits after version/variant bits.
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let mut command = Command::new(&supervisor.executable);
        #[cfg(test)]
        if let Some(entry) = &supervisor.entry {
            command.arg(entry);
        }
        command.process_group(0).env_clear();
        #[cfg(feature = "packaged-smoke")]
        command
            .env("TMPDIR", std::env::temp_dir())
            .env("ORBITAL_TAURI2_SMOKE", "1");
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| Error::Unavailable)?;
        let input = child.stdin.take().expect("piped stdin");
        let output = BufReader::new(child.stdout.take().expect("piped stdout"));
        let mut session = Self {
            child,
            input,
            output,
            id: 0,
            reverse_id: 0,
            pending: None,
            incoming: Vec::new(),
            outgoing: Vec::new(),
            sent: 0,
            paid_recovery_unconfirmed: false,
            retained: false,
        };
        nonblocking(session.input.as_raw_fd())?;
        nonblocking(session.output.get_ref().as_raw_fd())?;
        session.outgoing = encode_frame(
            &json!({"jsonrpc":"2.0","id":0,"method":"runtime.hello","params":{"version":1,"token":token}}),
        ).expect("fixed hello frame fits");
        session.finish_send(deadline)?;
        let reply = session.read(deadline)?;
        if reply["id"] != 0
            || reply.get("method").is_some()
            || reply.get("error").is_some()
            || reply["result"]["version"] != 1
            || !reply["result"]["token"]
                .as_str()
                .is_some_and(|value| bool::from(value.as_bytes().ct_eq(token.as_bytes())))
        {
            return Err(Error::Protocol);
        }
        Ok(session)
    }

    fn exchange(
        &mut self,
        id: u64,
        frame: Vec<u8>,
        paid: bool,
        deadline: Deadline<'_>,
        reverse: &[ReverseHandler<'_>],
        guard: Option<SendGuard<'_>>,
    ) -> Result<Value, Error> {
        if let Some(id) = self.pending {
            // Finish the old exchange without borrowing authorization from the new caller.
            self.finish_send(deadline)?;
            match self.reply(id, deadline, &[]) {
                Ok(_) | Err(Error::Remote) => {}
                Err(error) => return Err(error),
            }
        }
        deadline.remaining()?;
        self.id = id;
        self.pending = Some(id);
        self.paid_recovery_unconfirmed |= paid;
        self.outgoing = frame;
        if let Err(error) = self.send_frame(deadline, guard) {
            if guard.is_some() {
                // A partial guarded frame must never be resumed by a later RPC.
                if self.sent != 0 {
                    return Err(Error::Transport);
                }
                self.outgoing.clear();
                self.pending = None;
            }
            return Err(error);
        }
        self.reply(id, deadline, reverse)
    }

    fn reply(
        &mut self,
        id: u64,
        deadline: Deadline<'_>,
        reverse: &[ReverseHandler<'_>],
    ) -> Result<Value, Error> {
        loop {
            let mut reply = self.read(deadline)?;
            if let Some(method) = reply.get("method") {
                self.reverse_id += 1;
                let reverse_id = format!("child:{}", self.reverse_id);
                let method = method.as_str().ok_or(Error::Protocol)?;
                if reply["id"] != reverse_id
                    || reply.get("result").is_some()
                    || reply.get("error").is_some()
                {
                    return Err(Error::Protocol);
                }
                // Shutdown never dispatches callbacks.
                let handler = reverse.iter().find(|(allowed, _)| *allowed == method);
                let response = match handler {
                    Some((_, handler)) => match handler(reply["params"].take()) {
                        Ok(result) => json!({"jsonrpc":"2.0","id":reverse_id,"result":result}),
                        Err(_) => rpc_error(&reverse_id, -32603, "Host method failed"),
                    },
                    None => rpc_error(&reverse_id, -32601, "Method not found"),
                };
                self.outgoing = encode_frame(&response).unwrap_or_else(|_| {
                    encode_frame(&rpc_error(
                        &reverse_id,
                        -32603,
                        "Host response exceeds the frame limit",
                    ))
                    .expect("fixed reverse error frame fits")
                });
                self.finish_send(deadline)?;
                continue;
            }
            if reply["id"] != id || reply.get("result").is_some() == reply.get("error").is_some() {
                return Err(Error::Protocol);
            }
            self.pending = None;
            if let Some(error) = reply.get("error") {
                if error["code"].as_i64().is_none() || !error["message"].is_string() {
                    return Err(Error::Protocol);
                }
                return Err(Error::Remote);
            }
            return Ok(reply["result"].take());
        }
    }

    fn finish_send(&mut self, deadline: Deadline<'_>) -> Result<(), Error> {
        self.send_frame(deadline, None)
    }

    fn send_frame(
        &mut self,
        deadline: Deadline<'_>,
        guard: Option<SendGuard<'_>>,
    ) -> Result<(), Error> {
        while self.sent < self.outgoing.len() {
            ready(self.input.as_raw_fd(), libc::POLLOUT, deadline)?;
            let mut write = || self.input.write(&self.outgoing[self.sent..]);
            let result = match guard {
                Some(guard) => guard(&mut write).ok_or(Error::Denied)?,
                None => write(),
            };
            match result {
                Ok(0) => return Err(Error::Transport),
                Ok(written) => self.sent += written,
                Err(error) if retryable(&error) => continue,
                Err(_) => return Err(Error::Transport),
            }
        }
        self.outgoing.clear();
        self.sent = 0;
        Ok(())
    }

    fn read(&mut self, deadline: Deadline<'_>) -> Result<Value, Error> {
        loop {
            deadline.remaining()?;
            let chunk = match self.output.fill_buf() {
                Ok([]) => return Err(Error::Transport),
                Ok(chunk) => chunk,
                Err(error) if retryable(&error) => {
                    ready(self.output.get_ref().as_raw_fd(), libc::POLLIN, deadline)?;
                    continue;
                }
                Err(_) => return Err(Error::Transport),
            };
            let newline = chunk.iter().position(|byte| *byte == b'\n');
            let length = newline.unwrap_or(chunk.len());
            if length > MAX_FRAME - self.incoming.len() {
                return Err(Error::Protocol);
            }
            self.incoming.extend_from_slice(&chunk[..length]);
            self.output.consume(length + usize::from(newline.is_some()));
            if newline.is_some() {
                let value: Value =
                    serde_json::from_slice(&self.incoming).map_err(|_| Error::Protocol)?;
                self.incoming.clear();
                return if value["jsonrpc"] == "2.0" {
                    Ok(value)
                } else {
                    Err(Error::Protocol)
                };
            }
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // The unreaped group leader keeps its PID reserved. Kill remaining CLI children too.
        unsafe { libc::kill(-(self.child.id() as libc::pid_t), libc::SIGKILL) };
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn encode_frame(message: &Value) -> Result<Vec<u8>, Error> {
    // Limit allocation during serialization as well as on the wire.
    let mut frame = Vec::new();
    struct Frame<'a>(&'a mut Vec<u8>);
    impl Write for Frame<'_> {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if bytes.len() > MAX_FRAME - self.0.len() {
                return Err(io::Error::other("frame limit"));
            }
            self.0.write(bytes)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    serde_json::to_writer(Frame(&mut frame), message).map_err(|_| Error::InvalidRequest)?;
    frame.push(b'\n');
    Ok(frame)
}

fn rpc_error(id: &str, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn retryable(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock
    )
}

fn nonblocking(fd: RawFd) -> Result<(), Error> {
    // SAFETY: fd is borrowed from a live child pipe.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(Error::Transport);
    }
    Ok(())
}

fn ready(fd: RawFd, events: libc::c_short, deadline: Deadline<'_>) -> Result<(), Error> {
    let mut poll = libc::pollfd {
        fd,
        events,
        revents: 0,
    };
    loop {
        let millis = deadline.remaining()?.as_millis().saturating_add(1);
        // SAFETY: poll refers to one initialized record with a live descriptor.
        let ready = unsafe { libc::poll(&mut poll, 1, millis.min(25) as i32) };
        if ready > 0 {
            return Ok(());
        }
        if ready < 0 && io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
            return Err(Error::Transport);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WAIT: Duration = Duration::from_secs(3);

    fn fixture(source: &str) -> (tempfile::TempDir, Supervisor) {
        let dir = tempfile::tempdir().unwrap();
        let runtime = dir.path().join("orbital-sidecar");
        std::fs::create_dir(&runtime).unwrap();
        let node = std::env::split_paths(&std::env::var_os("PATH").expect("PATH"))
            .map(|dir| dir.join("node"))
            .find(|candidate| candidate.is_absolute() && candidate.is_file())
            .expect("Node is required for the sidecar integration tests");
        std::os::unix::fs::symlink(node, runtime.join("node")).unwrap();
        std::fs::write(runtime.join("bootstrap.mjs"), source).unwrap();
        let mut supervisor = Supervisor::new(dir.path().to_owned());
        supervisor.executable = runtime.join("node");
        supervisor.entry = Some(runtime.join("bootstrap.mjs"));
        (dir, supervisor)
    }

    #[test]
    fn lazy_reuses_session_and_reaps_on_shutdown() {
        let (_dir, supervisor) = fixture(include_str!("../sidecar/bootstrap.mjs"));
        assert!(supervisor.state.lock().unwrap().is_none());
        assert_eq!(
            supervisor.call("unknown", Value::Null, WAIT, &[]),
            Err(Error::Denied)
        );
        assert!(supervisor.state.lock().unwrap().is_none());
        assert_eq!(
            supervisor.call("runtime.ping", Value::Null, WAIT, &[]),
            Ok(json!({"ready": true}))
        );
        let pid = supervisor
            .state
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .child
            .id();
        assert_eq!(
            supervisor.call("runtime.host-info", Value::Null, WAIT, &[]),
            Err(Error::Remote)
        );
        assert_eq!(
            supervisor.call(
                "runtime.host-info",
                Value::Null,
                WAIT,
                &[("host.info", &|params| {
                    assert!(params.is_null());
                    Ok(json!({"fixture": true}))
                })]
            ),
            Ok(json!({"fixture": true}))
        );
        assert_eq!(
            supervisor
                .state
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .child
                .id(),
            pid
        );
        supervisor.shutdown();
        assert!(supervisor.state.lock().unwrap().is_none());
        // SAFETY: kill with signal zero only checks for the process.
        assert_eq!(unsafe { libc::kill(pid as libc::pid_t, 0) }, -1);
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
        assert_eq!(
            supervisor.call("runtime.ping", Value::Null, WAIT, &[]),
            Err(Error::Closed)
        );
    }

    #[test]
    fn stateless_mcp_reaps_before_returning_and_restarts_on_demand() {
        let source = include_str!("../sidecar/bootstrap.mjs").replace(
            "if (import.meta.main) start();",
            "start(undefined, async () => ({ pid: process.pid }));",
        );
        let (_dir, supervisor) = fixture(&source);
        assert!(supervisor.state.lock().unwrap().is_none());
        for _ in 0..2 {
            let reply = supervisor
                .call("mcp.request", Value::Null, WAIT, &[])
                .unwrap();
            let pid = reply["pid"].as_i64().unwrap() as libc::pid_t;
            assert!(supervisor.state.lock().unwrap().is_none());
            assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
            assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
        }
    }

    const MOCK: &str = r#"
        import { createInterface } from 'node:readline';
        import { appendFileSync } from 'node:fs';
        const input = createInterface({ input: process.stdin });
        for await (const line of input) {
          const request = JSON.parse(line);
          if (request.id === 0) {
            console.log(JSON.stringify({
              jsonrpc: "2.0", id: 0,
              result: { ...request.params, ...HELLO }
            }));
            continue;
          }
          appendFileSync(new URL('requests', import.meta.url), '1');
          ACTION
        }
    "#;

    #[test]
    fn chat_history_invalidation_during_startup_sends_no_clear() {
        let source = MOCK.replace(
            "console.log(JSON.stringify({",
            r#"appendFileSync(new URL('starting', import.meta.url), '1');
            const { existsSync } = await import('node:fs');
            const release = new URL('release', import.meta.url);
            while (!existsSync(release)) await new Promise(resolve => setTimeout(resolve, 5));
            console.log(JSON.stringify({"#,
        ).replace("HELLO", "{}").replace(
            "ACTION",
            "console.log(JSON.stringify({jsonrpc:'2.0', id:request.id, result:request.method}));",
        );
        let (dir, supervisor) = fixture(&source);
        let runtime = dir.path().join("orbital-sidecar");
        let admitted = Mutex::new(true);
        std::thread::scope(|scope| {
            let call = scope.spawn(|| {
                supervisor.clear_chat_history(dir.path().to_owned(), None, "project", &|write| {
                    admitted.lock().unwrap().then(write)
                })
            });
            let deadline = Instant::now() + WAIT;
            while !runtime.join("starting").exists() {
                assert!(
                    Instant::now() < deadline,
                    "sidecar never began its handshake"
                );
                std::thread::sleep(Duration::from_millis(5));
            }
            *admitted.lock().unwrap() = false;
            std::fs::write(runtime.join("release"), []).unwrap();
            assert_eq!(call.join().unwrap(), Err(Error::Denied));
        });
        assert!(!runtime.join("requests").exists());
        assert_eq!(
            supervisor.call("runtime.ping", Value::Null, WAIT, &[]),
            Ok(json!("runtime.ping"))
        );
        assert_eq!(std::fs::read(runtime.join("requests")).unwrap(), b"1");
    }

    #[test]
    fn passes_the_smoke_profile_only_to_the_smoke_sidecar() {
        let source = MOCK.replace("HELLO", "{}").replace(
            "ACTION",
            "console.log(JSON.stringify({jsonrpc:'2.0', id:request.id, result:process.env.ORBITAL_TAURI2_SMOKE ?? null}));",
        );
        let (_dir, supervisor) = fixture(&source);
        assert_eq!(
            supervisor.call("runtime.ping", Value::Null, WAIT, &[]),
            Ok(if cfg!(feature = "packaged-smoke") {
                json!("1")
            } else {
                Value::Null
            })
        );
    }

    #[test]
    fn chat_endpoint_uses_only_a_validated_loopback_port_and_token() {
        for (result, valid) in [
            (json!({"port": 1234, "token": "a".repeat(64)}), true),
            (json!({"port": 0, "token": "a".repeat(64)}), false),
            (json!({"port": 1234, "token": "bad"}), false),
        ] {
            let source = MOCK.replace("HELLO", "{}").replace(
                "ACTION",
                &format!(
                    "if (request.method !== 'agent-chat.endpoint' || process.env.PATH !== undefined) process.exit(1);
console.log(JSON.stringify({{jsonrpc:'2.0', id:request.id, result:{result}}}));"
                ),
            );
            let (dir, supervisor) = fixture(&source);
            let endpoint = supervisor.chat_endpoint(dir.path().to_owned(), None);
            if valid {
                assert_eq!(
                    endpoint,
                    Ok(json!({
                        "url": format!("ws://127.0.0.1:1234/?token={}", "a".repeat(64))
                    }))
                );
            } else {
                assert_eq!(endpoint, Err(Error::Protocol));
            }
        }
    }

    #[test]
    fn shutdown_interrupts_an_in_flight_request() {
        let (dir, supervisor) = fixture(&MOCK.replace("HELLO", "{}").replace("ACTION", ""));
        let marker = dir.path().join("orbital-sidecar/requests");
        std::thread::scope(|scope| {
            let call = scope.spawn(|| supervisor.call("runtime.ping", Value::Null, WAIT, &[]));
            let deadline = Instant::now() + Duration::from_secs(2);
            while !marker.exists() {
                assert!(Instant::now() < deadline, "request never reached fixture");
                std::thread::sleep(Duration::from_millis(5));
            }
            assert_eq!(
                supervisor.call("runtime.ping", Value::Null, WAIT, &[]),
                Err(Error::Busy)
            );
            supervisor.shutdown();
            assert_eq!(call.join().unwrap(), Err(Error::Closed));
        });
        assert!(supervisor.state.lock().unwrap().is_none());
    }

    #[test]
    fn rejects_bad_token_and_version_before_dispatch() {
        for hello in [r#"{token: "wrong"}"#, "{version: 2}"] {
            let (dir, supervisor) = fixture(&MOCK.replace("HELLO", hello).replace("ACTION", ""));
            assert_eq!(
                supervisor.call("runtime.ping", Value::Null, WAIT, &[]),
                Err(Error::Protocol)
            );
            assert!(supervisor.state.lock().unwrap().is_none());
            assert!(!dir.path().join("orbital-sidecar/requests").exists());
        }
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn paid_transport_loss_blocks_checkpoint_confirmation_and_new_paid_requests() {
        let source = MOCK.replace("HELLO", "{}").replace(
            "ACTION",
            "if (request.params?.channel === 'byok:generate') process.exit(2);
             console.log(JSON.stringify({jsonrpc:'2.0', id:request.id, result:{data:true}}));",
        );
        let (dir, supervisor) = fixture(&source);
        assert_eq!(
            supervisor.call(
                "desktop.byok",
                json!({"channel":"byok:generate"}),
                WAIT,
                &[]
            ),
            Err(Error::Transport)
        );
        assert!(!supervisor.has_session());
        assert!(supervisor.needs_paid_checkpoint_confirmation());
        for channel in ["byok:flush-checkpoints", "byok:generate"] {
            assert_eq!(
                supervisor.call("desktop.byok", json!({"channel":channel}), WAIT, &[]),
                Err(Error::Unavailable)
            );
        }
        assert_eq!(
            std::fs::read(dir.path().join("orbital-sidecar/requests")).unwrap(),
            b"1"
        );
    }

    #[test]
    fn rejects_local_frame_errors_without_restarting_the_sidecar() {
        let (_dir, supervisor) = fixture(include_str!("../sidecar/bootstrap.mjs"));
        assert_eq!(
            supervisor.call("runtime.ping", json!("x".repeat(MAX_FRAME)), WAIT, &[]),
            Err(Error::InvalidRequest)
        );
        assert!(supervisor.state.lock().unwrap().is_none());
        assert_eq!(
            supervisor.call(
                "runtime.host-info",
                Value::Null,
                WAIT,
                &[("host.info", &|_| Ok(json!("x".repeat(MAX_FRAME))))]
            ),
            Err(Error::Remote)
        );
        let mut state = supervisor.state.lock().unwrap();
        let session = state.as_mut().unwrap();
        assert!(session.pending.is_none());
        assert_eq!(session.id, 1);
        drop(state);
        assert_eq!(
            supervisor.call("runtime.ping", Value::Null, WAIT, &[]),
            Ok(json!({"ready": true}))
        );
        assert_eq!(supervisor.state.lock().unwrap().as_ref().unwrap().id, 2);
    }

    #[test]
    fn fails_closed_without_replay_on_crash_timeout_and_bad_frames() {
        for (action, expected) in [
            ("process.exit(2);", Error::Transport),
            ("", Error::Timeout),
            ("process.stdout.write('x'.repeat(65537));", Error::Protocol),
            (
                r#"console.log('{"jsonrpc":"2.0","id":2,"result":null}');"#,
                Error::Protocol,
            ),
        ] {
            let (dir, supervisor) = fixture(&MOCK.replace("HELLO", "{}").replace("ACTION", action));
            assert_eq!(
                supervisor.call("runtime.ping", Value::Null, Duration::from_secs(1), &[]),
                Err(expected)
            );
            assert!(supervisor.state.lock().unwrap().is_none());
            assert_eq!(
                std::fs::read(dir.path().join("orbital-sidecar/requests")).unwrap(),
                b"1"
            );
        }
    }
}
