/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

use crate::{CUTOVER, NAME, PRODUCT, PROFILE, SMOKE};
use reqwest::{
    Method,
    blocking::{Client, Response},
    header::{HeaderMap, HeaderValue},
};
use serde_json::{Map, Value, json};
use std::{
    env, fmt,
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const PROTOCOL: &str = "2025-11-25";
const DEADLINE: Duration = Duration::from_secs(60);

#[derive(Debug)]
pub(crate) struct Error {
    message: String,
    down: bool,
    detail: Option<&'static str>,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<&str> for Error {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Self {
            message,
            down: false,
            detail: None,
        }
    }
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        error.to_string().into()
    }
}

impl From<reqwest::Error> for Error {
    fn from(error: reqwest::Error) -> Self {
        let mut cause: Option<&(dyn std::error::Error + 'static)> = Some(&error);
        while let Some(error) = cause {
            if error.downcast_ref::<io::Error>().is_some_and(|e| {
                matches!(
                    e.kind(),
                    io::ErrorKind::ConnectionRefused | io::ErrorKind::ConnectionReset
                )
            }) {
                return app_down("fetch failed");
            }
            cause = error.source();
        }
        if error.is_timeout() {
            "MCP error -32001: Request timed out".into()
        } else {
            "fetch failed".into()
        }
    }
}

fn app_down(detail: &'static str) -> Error {
    Error {
        message: format!("{PRODUCT} is not running. Launch the app first, then retry."),
        down: true,
        detail: Some(detail),
    }
}

fn uid() -> u32 {
    // getuid has no preconditions and matches the ownership checks in the JS CLI.
    unsafe { libc::getuid() }
}

#[derive(Clone)]
enum Route {
    Tcp {
        url: String,
        authorization: HeaderValue,
    },
    Socket(PathBuf),
}

fn discovery(path: &Path) -> Result<Route, Error> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|e| {
            if e.kind() == io::ErrorKind::NotFound {
                app_down("Orbital Studio is not running.")
            } else {
                "Orbital Studio MCP discovery is unavailable.".into()
            }
        })?;
    let invalid = || Error::from("Invalid Orbital Studio MCP discovery file.");
    let stat = file.metadata().map_err(|_| invalid())?;
    if !stat.is_file()
        || stat.uid() != uid()
        || stat.mode() & 0o777 != 0o600
        || stat.nlink() != 1
        || stat.len() > 1024
    {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    file.take(1025)
        .read_to_end(&mut bytes)
        .map_err(|_| invalid())?;
    if bytes.len() as u64 != stat.len() {
        return Err(invalid());
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    let url = value["url"].as_str().ok_or_else(invalid)?;
    let port = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|url| url.strip_suffix("/mcp"))
        .ok_or_else(invalid)?;
    if port.starts_with('0')
        || !port.bytes().all(|b| b.is_ascii_digit())
        || port.parse::<u16>().is_err()
    {
        return Err(invalid());
    }
    let auth = value["authorization"].as_str().ok_or_else(invalid)?;
    let token = auth.strip_prefix("Bearer ").ok_or_else(invalid)?;
    if token.len() != 32
        || !token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid());
    }
    let mut authorization = HeaderValue::from_str(auth).map_err(|_| invalid())?;
    authorization.set_sensitive(true);
    Ok(Route::Tcp {
        url: url.into(),
        authorization,
    })
}

fn socket_path() -> Result<PathBuf, Error> {
    let temp = Command::new("/usr/bin/getconf")
        .arg("DARWIN_USER_TEMP_DIR")
        .env_clear()
        .stderr(Stdio::null())
        .output()?;
    let temp = std::str::from_utf8(&temp.stdout)
        .map_err(|_| "Private socket directory is unavailable.")?
        .trim();
    let root = if temp.starts_with("/var/") {
        format!("/private{temp}")
    } else {
        temp.to_owned()
    };
    if !Path::new(&root).is_absolute() || !temp.starts_with('/') || root.contains('\0') {
        return Err("Private socket directory is unavailable.".into());
    }
    let profile = if SMOKE {
        "orb-editor-test"
    } else if CUTOVER {
        "orb-editor-cut"
    } else {
        "orb-editor"
    };
    Ok(Path::new(&root)
        .join(profile)
        .join("diffusionstudio/byok.sock"))
}

fn private_path(path: &Path, socket: bool) -> Result<(), Error> {
    let stat = fs::symlink_metadata(path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            Error::from(format!(
                "ENOENT: no such file or directory, lstat '{}'",
                path.display()
            ))
        } else {
            error.into()
        }
    })?;
    let (kind, mode, correct) = if socket {
        ("socket", 0o600, stat.file_type().is_socket())
    } else {
        ("directory", 0o700, stat.is_dir())
    };
    if !correct || stat.uid() != uid() || stat.mode() & 0o7777 != mode {
        return Err(format!("BYOK {kind} is not a private {kind}").into());
    }
    Ok(())
}

fn validate_socket(socket: &Path) -> Result<(), Error> {
    if socket.as_os_str().len() > 103 {
        return Err("BYOK socket path is too long".into());
    }
    let dir = socket.parent().ok_or("Invalid BYOK socket path")?;
    let root = dir.parent().ok_or("Invalid BYOK socket path")?;
    private_path(root, false)?;
    if root.canonicalize()? != root {
        return Err("BYOK temporary root is not canonical".into());
    }
    for parent in root.ancestors().skip(1) {
        let stat = fs::symlink_metadata(parent)?;
        if !stat.is_dir()
            || ![0, uid()].contains(&stat.uid())
            || (stat.mode() & 0o022 != 0 && stat.mode() & 0o1000 == 0)
        {
            return Err("BYOK temporary root has an unsafe ancestor".into());
        }
    }
    private_path(dir, false)?;
    if dir.canonicalize()? != dir {
        return Err("BYOK socket directory is not canonical".into());
    }
    private_path(socket, true)
}

fn byok(name: &str, args: &Value) -> bool {
    match name {
        "logs" => args["byok"] == true,
        "generate" => args.get("provider").is_some(),
        "job" => args["id"]
            .as_str()
            .is_some_and(|id| id.starts_with("byok:")),
        _ => false,
    }
}

#[derive(Clone)]
pub(crate) struct Session {
    route: Route,
    headers: HeaderMap,
}

impl Route {
    fn endpoint(&self) -> Result<(&str, Option<&Path>), Error> {
        match self {
            Self::Tcp { url, .. } => Ok((url, None)),
            Self::Socket(path) => {
                validate_socket(path)?;
                Ok(("http://localhost/mcp", Some(path)))
            }
        }
    }
}

impl Session {
    fn open(private: bool) -> Result<Self, Error> {
        let route = if private {
            let socket = socket_path()?;
            validate_socket(&socket)?;
            Route::Socket(socket)
        } else {
            let home = env::home_dir().ok_or("Orbital Studio MCP discovery is unavailable.")?;
            discovery(
                &home
                    .join("Library/Application Support")
                    .join(PROFILE)
                    .join("mcp/endpoint.json"),
            )?
        };
        Ok(Self {
            route,
            headers: HeaderMap::new(),
        })
    }

    fn request_headers(&self, method: &Method) -> HeaderMap {
        let mut headers = self.headers.clone();
        headers.insert(
            "accept",
            HeaderValue::from_static(if *method == Method::GET {
                "text/event-stream"
            } else {
                "application/json, text/event-stream"
            }),
        );
        if let Route::Tcp { authorization, .. } = &self.route {
            headers.insert("authorization", authorization.clone());
        }
        headers
    }

    fn request(
        &mut self,
        method: Method,
        message: Option<&Value>,
        timeout: Duration,
    ) -> Result<Response, Error> {
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5));
        let (url, socket) = self.route.endpoint()?;
        if let Some(path) = socket {
            builder = builder.unix_socket(path);
        }
        let mut request = builder
            .build()?
            .request(method.clone(), url)
            .timeout(timeout)
            .headers(self.request_headers(&method));
        if let Some(message) = message {
            request = request.json(message);
        }
        let response = request.send()?;
        if !response.status().is_success() && !(method == Method::GET && response.status() == 405) {
            let text = response.text().unwrap_or_default();
            return Err(
                format!("Streamable HTTP error: Error {method}ing to endpoint: {text}").into(),
            );
        }
        if let Some(id) = response.headers().get("mcp-session-id") {
            self.headers.insert("mcp-session-id", id.clone());
        }
        Ok(response)
    }

    fn send(
        &mut self,
        message: &Value,
        timeout: Duration,
        receive: impl FnMut(Value) -> Result<bool, Error>,
    ) -> Result<bool, Error> {
        let response = self.request(Method::POST, Some(message), timeout)?;
        let accepted = response.status() == 202;
        if !accepted && response.status() != 204 {
            receive_response(response, receive)?;
        }
        Ok(accepted)
    }

    fn listen_direct(&self) -> Result<tokio::runtime::Runtime, Error> {
        let listener = self.clone();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()?;
        // The direct client has no unsolicited server-message handlers. Dropping
        // this runtime on either RPC outcome cancels its optional event stream.
        runtime.spawn(async move {
            let Ok((url, socket)) = listener.route.endpoint() else {
                return;
            };
            let mut builder = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(5));
            if let Some(path) = socket {
                builder = builder.unix_socket(path);
            }
            if let Ok(client) = builder.build()
                && let Ok(mut response) = client
                    .get(url)
                    .headers(listener.request_headers(&Method::GET))
                    .send()
                    .await
                && response.status().is_success()
            {
                while let Ok(Some(_)) = response.chunk().await {}
            }
        });
        Ok(runtime)
    }

    fn rpc(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, Error> {
        let mut message = json!({"jsonrpc":"2.0","id":id,"method":method});
        if !params.is_null() {
            message["params"] = params;
        }
        let mut reply = None;
        self.send(&message, timeout, |response| {
            if response["id"] == id {
                reply = Some(response);
            }
            Ok(reply.is_some())
        })?;
        let response = reply.ok_or("MCP error -32001: Request timed out")?;
        if let Some(error) = response.get("error") {
            return Err(format!(
                "MCP error {}: {}",
                error["code"],
                error["message"].as_str().unwrap_or("")
            )
            .into());
        }
        Ok(response["result"].clone())
    }

    fn initialize(&mut self, version: &str) -> Result<Option<tokio::runtime::Runtime>, Error> {
        let response = self.rpc(
            0,
            "initialize",
            json!({
                "protocolVersion": PROTOCOL, "capabilities": {},
                "clientInfo": {"name":"diffusion","version":version}
            }),
            DEADLINE,
        )?;
        let protocol = response["protocolVersion"]
            .as_str()
            .ok_or("Invalid MCP initialize response")?;
        self.headers.insert(
            "mcp-protocol-version",
            HeaderValue::from_str(protocol).map_err(|_| "Invalid MCP protocol version")?,
        );
        let accepted = self.send(
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            DEADLINE,
            |_| Ok(true),
        )?;
        accepted.then(|| self.listen_direct()).transpose()
    }

    pub(crate) fn call(
        name: &str,
        args: Map<String, Value>,
        version: &str,
    ) -> Result<Option<Value>, Error> {
        let args = Value::Object(args);
        let private = byok(name, &args);
        let timeout = Duration::from_secs(match name {
            "export" => 3600,
            "capture" | "transcribe" | "listen" | "generate" | "job" => 600,
            _ => 60,
        });
        let connect = || {
            let mut session = Self::open(private)?;
            let events = session.initialize(version)?;
            Ok::<_, Error>((session, events))
        };
        let (mut session, _events) = connect().map_err(|error| {
            if private {
                "Open AI Providers in Orbital Studio to start the private BYOK socket.".into()
            } else {
                error
            }
        })?;
        let result = session.rpc(
            1,
            "tools/call",
            json!({"name":name,"arguments":args}),
            timeout,
        )?;
        if result["isError"] == true {
            let error = result["content"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|block| block["type"] == "text")
                .filter_map(|block| block["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            return Err(if error.is_empty() {
                format!("{name} failed")
            } else {
                error
            }
            .into());
        }
        Ok(result.get("structuredContent").cloned())
    }
}

fn receive_response(
    response: Response,
    mut receive: impl FnMut(Value) -> Result<bool, Error>,
) -> Result<(), Error> {
    let format = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if format.contains("application/json") {
        receive(response.json()?)?;
    } else if format.contains("text/event-stream") {
        let mut event = String::new();
        for line in BufReader::new(response).lines() {
            let line = line?;
            if let Some(data) = line.strip_prefix("data:") {
                event.push_str(data.strip_prefix(' ').unwrap_or(data));
                event.push('\n');
            } else if line.is_empty() && !event.is_empty() {
                let value = serde_json::from_str(&event).map_err(|e| e.to_string())?;
                event.clear();
                if receive(value)? {
                    break;
                }
            }
        }
    } else {
        return Err(format!("Streamable HTTP error: Unexpected content type: {format}").into());
    }
    Ok(())
}

fn ping() -> Result<(), Error> {
    let mut session = Session::open(false)?;
    let version = serde_json::from_str::<Value>(include_str!("../standard.json"))
        .expect("valid command contract");
    let _events = session.initialize(version["version"].as_str().unwrap())?;
    session.rpc(1, "ping", Value::Null, DEADLINE)?;
    Ok(())
}

fn launch(background: bool) -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    let mut launch = Command::new("open");
    if background {
        launch.arg("-g");
    }
    launch.args(["-b", PROFILE]);
    if background {
        launch.args(["--args", "--hidden"]);
    }
    launch
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn wait_for_app() -> Result<(), Error> {
    let start = Instant::now();
    loop {
        match ping() {
            Err(error) if error.down => {
                if start.elapsed() >= Duration::from_secs(30) {
                    return Err(format!(
                        "{PRODUCT} did not answer within 30s of launching ({})",
                        error.detail.unwrap_or("fetch failed")
                    )
                    .into());
                }
                thread::sleep(Duration::from_millis(200));
            }
            other => return other,
        }
    }
}

pub(crate) fn ensure_running(background: bool) -> Result<(), Error> {
    if background {
        match ping() {
            Ok(()) => return Ok(()),
            Err(error) if error.down => {}
            Err(error) => return Err(error),
        }
    }
    if launch(background) {
        wait_for_app()
    } else {
        ping()
    }
}

pub(crate) fn proxy(private: bool) -> Result<(), Error> {
    if !private && let Err(error) = ping() {
        if !error.down || !launch(true) {
            return Err(error);
        }
        wait_for_app()?;
    }
    let mut session = Session::open(private)?;
    proxy_stream(
        &mut session,
        private,
        io::stdin().lock(),
        |reply| {
            writeln!(io::stdout().lock(), "{reply}")?;
            Ok(())
        },
        true,
    )
}

fn proxy_stream(
    session: &mut Session,
    private: bool,
    input: impl BufRead,
    mut write: impl FnMut(Value) -> Result<(), Error>,
    listen: bool,
) -> Result<(), Error> {
    for line in input.lines() {
        let line = line?;
        let message: Value = match serde_json::from_str(&line) {
            Ok(message) => message,
            Err(error) => {
                eprintln!("[{NAME} mcp] {error}");
                continue;
            }
        };
        let params = &message["params"];
        if !private
            && message["method"] == "tools/call"
            && byok(
                params["name"].as_str().unwrap_or_default(),
                &params["arguments"],
            )
        {
            if let Some(id) = message.get("id") {
                write(json!({"jsonrpc":"2.0","id": id, "error": {
                    "code":-32000, "message": format!("BYOK requires a private socket. Check the desktop app and restart {NAME} mcp.")
                }}))?;
            }
            continue;
        }
        let accepted = session
            .send(&message, Duration::from_secs(3600), |reply| {
                let answered = message
                    .get("id")
                    .is_some_and(|id| reply.get("id") == Some(id));
                write(reply)?;
                Ok(answered)
            })
            .map_err(|error| Error::from(format!("[{NAME} mcp] {error}")))?;
        if listen && accepted && message["method"] == "notifications/initialized" {
            let mut listener = session.clone();
            thread::spawn(move || {
                let result = listener
                    .request(Method::GET, None, Duration::from_secs(3600))
                    .and_then(|response| match response {
                        response if response.status() == 200 => {
                            receive_response(response, |event| {
                                writeln!(io::stdout().lock(), "{event}")?;
                                Ok(false)
                            })
                        }
                        _ => Ok(()),
                    });
                if let Err(error) = result {
                    eprintln!("[{NAME} mcp] {error}");
                }
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::{
        fs::{PermissionsExt, symlink},
        net::UnixListener,
    };

    #[test]
    fn discovery_reads_only_private_regular_loopback_files() {
        let root = tempfile::tempdir().unwrap();
        let endpoint = root.path().join("endpoint.json");
        let invalid = || discovery(&endpoint).is_err();
        assert!(invalid());
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&endpoint)
            .unwrap();
        let good = json!({"url":"http://127.0.0.1:12345/mcp", "authorization":format!("Bearer {}", "a".repeat(32))});
        writeln!(file, "{good}").unwrap();
        assert!(matches!(discovery(&endpoint), Ok(Route::Tcp { .. })));
        let link = root.path().join("link");
        fs::hard_link(&endpoint, &link).unwrap();
        assert!(invalid());
        fs::remove_file(&link).unwrap();
        fs::set_permissions(&endpoint, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(invalid());
        fs::set_permissions(&endpoint, fs::Permissions::from_mode(0o600)).unwrap();
        for url in [
            "https://127.0.0.1:1234/mcp",
            "http://localhost:1234/mcp",
            "http://127.0.0.1:1234/other",
            "http://127.0.0.1:99999/mcp",
        ] {
            let mut payload = good.clone();
            payload["url"] = json!(url);
            fs::write(&endpoint, payload.to_string()).unwrap();
            assert!(invalid());
        }
        fs::write(&endpoint, " ".repeat(1025)).unwrap();
        assert!(invalid());
        fs::remove_file(&endpoint).unwrap();
        symlink(&link, &endpoint).unwrap();
        assert!(invalid());
    }

    #[test]
    fn stdio_byok_uses_only_the_validated_private_socket() {
        let root = tempfile::Builder::new()
            .prefix("ob-cli-")
            .tempdir_in(if cfg!(target_os = "macos") {
                "/private/tmp"
            } else {
                "/tmp"
            })
            .unwrap();
        fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let directory = root.path().join("diffusionstudio");
        fs::create_dir(&directory).unwrap();
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();
        let path = directory.join("byok.sock");
        let listener = UnixListener::bind(&path).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut headers = String::new();
            let mut reader = BufReader::new(&mut socket);
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                headers.push_str(&line);
            }
            assert!(headers.starts_with("POST /mcp HTTP/1.1"));
            assert!(!headers.contains("authorization:"));
            let size = headers
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .unwrap()
                .parse::<usize>()
                .unwrap();
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            let request: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(request["params"]["arguments"]["provider"], "fal");
            let reply = r#"data: {"jsonrpc":"2.0","id":7,"result":{"content":[],"structuredContent":{"mock":true}}}

"#;
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\n\r\n{reply}", reply.len()).unwrap();
        });
        let mut session = Session {
            route: Route::Socket(path.clone()),
            headers: HeaderMap::new(),
        };
        let input = br#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"generate","arguments":{"provider":"fal"}}}
"#;
        let mut replies = Vec::new();
        proxy_stream(
            &mut session,
            true,
            &input[..],
            |reply| {
                replies.push(reply);
                Ok(())
            },
            false,
        )
        .unwrap();
        server.join().unwrap();
        assert_eq!(replies[0]["result"]["structuredContent"]["mock"], true);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o666)).unwrap();
        let error = proxy_stream(&mut session, true, &input[..], |_| Ok(()), false).unwrap_err();
        assert!(
            error
                .to_string()
                .contains("BYOK socket is not a private socket")
        );
    }
}
