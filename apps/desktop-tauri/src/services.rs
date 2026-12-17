use axum::{
    Json, Router,
    body::{Bytes, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::{Value, json};
use std::{future::Future, io, net::Ipv4Addr, pin::Pin, sync::Arc, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{net::TcpListener, time::timeout};
use uuid::Uuid;

pub const ORIGIN: &str = "http://tauri.localhost";
const MAX_PAYLOAD: usize = 16 * 1024;
const PROTOCOL: &str = "2025-11-25";

pub struct Services {
    access: Arc<Access>,
}

struct Access {
    host: String,
    mcp_token: String,
    dispatch: Box<dyn Fn(Value) -> Dispatch + Send + Sync>,
}

type Dispatch = Pin<Box<dyn Future<Output = Option<(StatusCode, Value)>> + Send>>;

impl Services {
    pub fn bind(
        dispatch: impl Fn(Value) -> Dispatch + Send + Sync + 'static,
    ) -> io::Result<(Self, impl Future<Output = io::Result<()>> + Send + 'static)> {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let access = Arc::new(Access {
            host: listener.local_addr()?.to_string(),
            mcp_token: format!("Bearer {}", Uuid::new_v4().simple()),
            dispatch: Box::new(dispatch),
        });
        let router = Router::new()
            .route("/mcp", post(mcp))
            .with_state(Arc::clone(&access));
        Ok((Self { access }, async move {
            axum::serve(TcpListener::from_std(listener)?, router).await
        }))
    }

    #[cfg(target_os = "macos")]
    pub fn publish(&self, data: &std::path::Path) -> io::Result<()> {
        use std::{
            fs,
            io::Write,
            os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
        };
        let dir = data.join("mcp");
        fs::create_dir_all(data)?;
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        let metadata = fs::symlink_metadata(&dir)?;
        if !metadata.is_dir()
            || metadata.permissions().mode() & 0o777 != 0o700
            || metadata.uid() != unsafe { libc::geteuid() }
        {
            return Err(io::Error::other("Invalid MCP discovery directory"));
        }
        let mut file = tempfile::NamedTempFile::new_in(&dir)?;
        serde_json::to_writer(
            &mut file,
            &json!({
                "url": format!("http://{}/mcp", self.access.host),
                "authorization": self.access.mcp_token
            }),
        )?;
        file.flush()?;
        file.persist(dir.join("endpoint.json"))?;
        Ok(())
    }
}

fn only_header<'a>(headers: &'a HeaderMap, name: &str) -> Result<Option<&'a str>, StatusCode> {
    let all = headers.get_all(name);
    let mut values = all.iter();
    let value = values.next().map(|value| value.to_str());
    if values.next().is_some() || matches!(value, Some(Err(_))) {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(value.and_then(Result::ok))
}

fn check_origin(headers: &HeaderMap, host: &str, browser_required: bool) -> Result<(), StatusCode> {
    if only_header(headers, "host")? != Some(host) {
        return Err(StatusCode::FORBIDDEN);
    }
    match only_header(headers, "origin")? {
        Some(ORIGIN) => Ok(()),
        None if !browser_required => Ok(()),
        _ => Err(StatusCode::FORBIDDEN),
    }
}

fn check_token(token: Option<&str>, expected: &str) -> Result<(), StatusCode> {
    if token.is_some_and(|token| bool::from(token.as_bytes().ct_eq(expected.as_bytes()))) {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn mcp(State(access): State<Arc<Access>>, req: Request) -> Result<Response, StatusCode> {
    let headers = req.headers();
    check_origin(headers, &access.host, false)?;
    check_token(only_header(headers, "authorization")?, &access.mcp_token)?;
    if !only_header(headers, "content-type")?
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"))
    {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    if let Some(version) = only_header(headers, "mcp-protocol-version")?
        && !matches!(version, PROTOCOL | "2025-06-18" | "2025-03-26")
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let bytes = timeout(
        Duration::from_secs(5),
        to_bytes(req.into_body(), MAX_PAYLOAD),
    )
    .await
    .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
    .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    Ok(mcp_reply(&access, &bytes).await)
}

fn rpc_error(id: &Value, code: i32, message: &str) -> Response {
    Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }))
        .into_response()
}

async fn mcp_reply(access: &Access, bytes: &Bytes) -> Response {
    let Ok(req) = serde_json::from_slice::<Value>(bytes) else {
        return rpc_error(&Value::Null, -32700, "Parse error");
    };
    let id = &req["id"];
    let method = req["method"].as_str();
    if req["jsonrpc"] != "2.0"
        || method.is_none()
        || req
            .get("id")
            .is_some_and(|id| !id.is_string() && !id.is_number())
    {
        return rpc_error(&Value::Null, -32600, "Invalid request");
    }
    if req.get("id").is_none() {
        return StatusCode::ACCEPTED.into_response();
    }
    let params = &req["params"];
    let result = match method.unwrap() {
        "initialize" => {
            let Some(version) = params["protocolVersion"].as_str() else {
                return rpc_error(id, -32602, "Invalid initialize params");
            };
            if !params["clientInfo"]["name"].is_string()
                || !params["clientInfo"]["version"].is_string()
                || !params["capabilities"].is_object()
            {
                return rpc_error(id, -32602, "Invalid initialize params");
            }
            let version = match version {
                PROTOCOL | "2025-06-18" | "2025-03-26" => version,
                _ => PROTOCOL,
            };
            json!({
                "protocolVersion": version, "capabilities": { "tools": {} },
                "serverInfo": { "name": "diffusion", "title": "Orbital Studio", "version": env!("CARGO_PKG_VERSION") }
            })
        }
        "ping" => json!({}),
        "tools/list" | "tools/call" => {
            let id = id.clone();
            return match (access.dispatch)(req).await {
                Some((status, body)) => (status, Json(body)).into_response(),
                None => rpc_error(&id, -32603, "The local MCP host is unavailable or busy"),
            };
        }
        _ => return rpc_error(id, -32601, "Method not found"),
    };
    Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use std::{
        io::{Read, Write},
        net::TcpStream,
    };

    fn mock_dispatch(request: Value) -> Dispatch {
        Box::pin(async move {
            let id = &request["id"];
            let payload = match request["method"].as_str() {
                Some("tools/list") => json!({"result": {"tools": [{"name": "window"}]}}),
                _ if request["params"]["arguments"].is_null() => {
                    json!({"result": {"structuredContent": {"visible": true}}})
                }
                _ => json!({"error": {"code": -32602}}),
            };
            let mut response = json!({"jsonrpc": "2.0", "id": id});
            response
                .as_object_mut()
                .unwrap()
                .extend(payload.as_object().unwrap().clone());
            Some((StatusCode::OK, response))
        })
    }

    #[cfg(unix)]
    #[test]
    fn screenshot_consent_times_out_and_holds_slot_until_dismissed() {
        static PROMPT: ScreenshotPrompt = ScreenshotPrompt(std::sync::atomic::AtomicBool::new(false));
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let (started, open) = tokio::sync::oneshot::channel();
            let (answer, dismissed) = tokio::sync::oneshot::channel();
            let deadline = tokio::time::Instant::now() + Duration::from_millis(250);
            let consent = PROMPT.ask(deadline, move || {
                started.send(()).unwrap();
                dismissed.blocking_recv().unwrap()
            });
            let (result, opened) = tokio::join!(consent, open);
            opened.unwrap();
            assert_eq!(result, Err("Screenshot consent expired."));
            let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
            assert_eq!(
                PROMPT.ask(deadline, || panic!("duplicate dialog")).await,
                Err("A screenshot consent prompt is already open.")
            );
            answer.send(true).unwrap();
            // The late approval cannot be reused. A fresh request gets its own answer.
            while PROMPT.0.load(std::sync::atomic::Ordering::Acquire) {
                assert!(tokio::time::Instant::now() < deadline);
                tokio::task::yield_now().await;
            }
            assert_eq!(PROMPT.ask(deadline, || false).await, Err("Screenshot access was declined."));
        });
    }

    #[cfg(unix)]
    #[test]
    fn screenshot_capture_requires_current_scope_and_live_request() {
        let request = json!({"method":"tools/call","params":{"name":"screenshot"}});
        assert!(requests_screenshot(&request));
        let mut custom = request.clone();
        custom["params"]["arguments"] = json!({"output":"/tmp/custom"});
        assert!(!requests_screenshot(&custom));
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        let (live, stop) = tokio::sync::watch::channel(());
        assert!(screenshot_scope_is_current(deadline, &stop, || true));
        assert!(!screenshot_scope_is_current(deadline, &stop, || false));
        assert!(!screenshot_scope_is_current(tokio::time::Instant::now(), &stop, || true));
        drop(live);
        assert!(!screenshot_scope_is_current(deadline, &stop, || true));
    }

    #[test]
    fn mcp_checks_credentials_and_preserves_dispatch_errors() {
        let host = "127.0.0.1:43210";
        let access = Arc::new(Access {
            host: host.into(),
            mcp_token: "Bearer mcp-test".into(),
            dispatch: Box::new(mock_dispatch),
        });
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let post = |authority, origin: Option<&str>, token: Option<&str>, body| {
            let mut req = Request::builder()
                .method("POST")
                .uri("/mcp")
                .header("host", authority)
                .header("content-type", "application/json");
            if let Some(origin) = origin {
                req = req.header("origin", origin);
            }
            if let Some(token) = token {
                req = req.header("authorization", token);
            }
            runtime.block_on(async {
                let reply = mcp(
                    State(Arc::clone(&access)),
                    req.body(Body::from(body)).unwrap(),
                )
                .await?;
                Ok::<_, StatusCode>(to_bytes(reply.into_body(), MAX_PAYLOAD).await.unwrap())
            })
        };
        let read = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"window"}}"#;
        let mutate = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"window","arguments":{"visible":false}}}"#;
        let token = Some(access.mcp_token.as_str());
        assert_eq!(post(host, None, None, read), Err(StatusCode::UNAUTHORIZED));
        assert_eq!(
            post(host, None, Some("Bearer chat-test"), read),
            Err(StatusCode::UNAUTHORIZED)
        );
        assert_eq!(
            post("other.local", None, token, read),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            post(host, Some("null"), token, read),
            Err(StatusCode::FORBIDDEN)
        );
        let read: Value =
            serde_json::from_slice(&post(host, Some(ORIGIN), token, read).unwrap()).unwrap();
        assert_eq!(
            read["result"]["structuredContent"],
            json!({ "visible": true })
        );
        let mutate: Value =
            serde_json::from_slice(&post(host, None, token, mutate).unwrap()).unwrap();
        assert_eq!(mutate["error"]["code"], -32602);
    }

    fn exchange(host: &str, request: &str) -> String {
        let mut stream = TcpStream::connect(host).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    #[test]
    fn loopback_checks_credentials_host_and_origin() {
        let (services, serve) = Services::bind(mock_dispatch).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let (stop, done) = tokio::sync::oneshot::channel();
        let task = std::thread::spawn(move || {
            runtime.block_on(async {
                let server = tokio::spawn(serve);
                let _ = done.await;
                server.abort();
            });
        });
        let access = &services.access;

        let post = |host: &str, headers: &str, body: &str| {
            exchange(
                &access.host,
                &format!(
                    "POST /mcp HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{headers}\r\n{body}",
                    body.len(),
                ),
            )
        };
        let list = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
        let auth = format!("Authorization: {}\r\n", access.mcp_token);
        assert!(post(&access.host, "", list).starts_with("HTTP/1.1 401"));
        assert!(post("other.local", &auth, list).starts_with("HTTP/1.1 403"));
        assert!(
            post(&access.host, &format!("{auth}Origin: null\r\n"), list)
                .starts_with("HTTP/1.1 403")
        );
        assert!(post(&access.host, &format!("{auth}{auth}"), list).starts_with("HTTP/1.1 400"));
        let response = post(
            &access.host,
            &auth,
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#,
        );
        assert!(response.starts_with("HTTP/1.1 200") && response.contains("2025-06-18"));
        assert!(
            post(
                &access.host,
                &auth,
                r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#
            )
            .starts_with("HTTP/1.1 202")
        );
        let response = post(&access.host, &auth, list);
        assert!(response.starts_with("HTTP/1.1 200") && response.contains(r#""name":"window""#));
        let response = post(
            &access.host,
            &auth,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"window"}}"#,
        );
        assert!(
            response.starts_with("HTTP/1.1 200")
                && response.contains(r#""structuredContent":{"visible":true}"#)
        );
        let response = post(
            &access.host,
            &auth,
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"window","arguments":{"visible":false}}}"#,
        );
        assert!(response.contains("-32602"));

        stop.send(()).unwrap();
        task.join().unwrap();
    }
}

pub(crate) async fn dispatch(app: tauri::AppHandle, request: Value) -> Option<(StatusCode, Value)> {
    #[cfg(unix)]
    {
        use crate::{
            bridge::{Host, confirm},
            diagnostics::{Logs, Media, Screenshots},
            sidecar::{Error, Supervisor},
        };
        use tauri::Manager;

        let runtime = tokio::runtime::Handle::current();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(35);
        let origin = app.state::<Host>().dapi_scope().await.ok()?;
        let screenshot_requested = requests_screenshot(&request);
        if screenshot_requested {
            origin.0?;
            let window = app.get_webview_window("main")?;
            let consent = SCREENSHOT_PROMPT
                .ask(deadline, move || {
                    confirm(
                        &window,
                        "Share an editor screenshot?",
                        "A local MCP client is requesting an image of the Orbital Studio editor."
                            .into(),
                        "Share Screenshot",
                    )
                })
                .await;
            if let Err(message) = consent {
                return Some((StatusCode::OK, json!({
                    "jsonrpc": "2.0", "id": request["id"],
                    "result": { "isError": true, "content": [{ "type": "text", "text": message }] }
                })));
            }
            let current = tokio::time::timeout_at(deadline, app.state::<Host>().dapi_scope()).await.ok()?.ok()?;
            if current != origin || tokio::time::Instant::now() >= deadline {
                return None;
            }
        }
        let (_keepalive, stop) = tokio::sync::watch::channel(());
        let response = tauri::async_runtime::spawn_blocking(move || {
            let host = app.state::<Host>();
            let (generation, project) = &origin;
            let current = || runtime.block_on(host.dapi_scope()).is_ok_and(|scope| scope == origin);
            let opened = std::cell::RefCell::new(None);
            let screenshot = std::cell::RefCell::<Option<Media>>::new(None);
            let call = |params: Value| {
                if generation.is_none() || !current() {
                    return Err(Error::Denied);
                }
                let tool = params["tool"].as_str().ok_or(Error::Denied)?;
                if tool == "logs" && params["args"]["byok"] != true {
                    let logs = app.state::<Arc<Logs>>();
                    return Ok(json!({"ok": true, "data": logs.query(&params["args"])}));
                }
                if tool == "screenshot" {
                    let approved = || screenshot_requested && screenshot_scope_is_current(deadline, &stop, current);
                    if screenshot.borrow().is_some() || !approved() {
                        return Err(Error::Denied);
                    }
                    let window = app.get_webview_window("main").ok_or(Error::Unavailable)?;
                    let screens = app.try_state::<Screenshots>().ok_or(Error::Unavailable)?;
                    let capture = screens.capture(&window).ok_or(Error::Unavailable)?;
                    if !approved() {
                        return Err(Error::Denied);
                    }
                    let descriptor = capture.descriptor();
                    *screenshot.borrow_mut() = Some(capture);
                    return Ok(json!({"ok": true, "data": descriptor}));
                }
                if tool == "media:read" && let Some(capture) = screenshot.borrow_mut().as_mut() {
                    let chunk = capture.read(&params["args"]).ok_or(Error::Denied)?;
                    return Ok(json!({"ok": true, "data": chunk}));
                }
                if tool == "window" {
                    let window = app.get_webview_window("main").ok_or(Error::Unavailable)?;
                    match params["args"]["visible"].as_bool() {
                        Some(true) => {
                            window.show().map_err(|_| Error::Unavailable)?;
                            window.set_focus().map_err(|_| Error::Unavailable)?;
                        }
                        Some(false) => window.hide().map_err(|_| Error::Unavailable)?,
                        None => {}
                    }
                    let visible = window.is_visible().map_err(|_| Error::Unavailable)?;
                    return Ok(json!({"ok": true, "data": {"visible": visible}}));
                }
                if !matches!(
                    tool,
                    "context"
                        | "check"
                        | "fonts"
                        | "probe"
                        | "open"
                        | "generate"
                        | "job"
                        | "export"
                        | "capture"
                        | "grab"
                        | "filmstrip"
                        | "waveform"
                        | "media:read"
                ) {
                    return Err(Error::Denied);
                }
                if matches!(tool, "probe" | "grab" | "filmstrip" | "waveform") {
                    let path = params["args"]["path"].as_str().ok_or(Error::Denied)?;
                    if path != path.trim()
                        || path.contains([':', '\\', '\0'])
                        || path.starts_with('/')
                        || path.split('/').any(|part| matches!(part, "" | "." | ".."))
                    {
                        return Err(Error::Denied);
                    }
                }
                if tool == "open"
                    && !params["args"]["dir"].as_str().is_some_and(|dir| {
                        dir.len() <= 4096
                            && !dir.contains(['\0', '\r', '\n'])
                            && std::path::Path::new(dir).is_absolute()
                    })
                {
                    return Err(Error::Denied);
                }
                let mut stop = stop.clone();
                let reply = runtime.block_on(async {
                    tokio::select! {
                        reply = host.call_dapi(*generation, project.clone(), tool.into(), params["args"].clone()) => {
                            reply.map_err(|_| Error::Remote)
                        }
                        _ = stop.changed() => Err(Error::Closed),
                    }
                })?;
                if tool == "open" && reply["ok"] == true {
                    *opened.borrow_mut() = params["args"]["dir"].as_str().map(std::path::PathBuf::from);
                }
                Ok(reply)
            };
            let result = app.state::<Supervisor>().call(
                "mcp.request",
                json!({"body": request, "version": env!("CARGO_PKG_VERSION")}),
                deadline.saturating_duration_since(tokio::time::Instant::now()),
                &[("dapi:call", &call)],
            );
            // A successful open replies after the native handoff to its target.
            let admitted = runtime.block_on(host.dapi_scope()).is_ok_and(|scope| {
                scope == origin || opened.borrow().as_ref().is_some_and(|target| scope.1.as_ref() == Some(target))
            });
            if admitted { result } else { Err(Error::Denied) }
        });
        let response = tokio::time::timeout_at(deadline, response).await.ok()?.ok()?.ok()?;
        let status =
            StatusCode::from_u16(u16::try_from(response["status"].as_u64()?).ok()?).ok()?;
        Some((status, response["body"].clone()))
    }
    #[cfg(not(unix))]
    {
        let _ = (app, request);
        None
    }
}

#[cfg(unix)]
fn screenshot_scope_is_current(
    deadline: tokio::time::Instant,
    stop: &tokio::sync::watch::Receiver<()>,
    current: impl FnOnce() -> bool,
) -> bool {
    stop.has_changed().is_ok()
        && tokio::time::Instant::now() < deadline
        && current()
        && stop.has_changed().is_ok()
        && tokio::time::Instant::now() < deadline
}

#[cfg(unix)]
fn requests_screenshot(request: &Value) -> bool {
    request["method"] == "tools/call"
        && request["params"]["name"] == "screenshot"
        && request["params"].get("arguments").is_none_or(|args| {
            args.is_object() && args.get("output").is_none()
        })
}

#[cfg(unix)]
#[derive(Default)]
struct ScreenshotPrompt(std::sync::atomic::AtomicBool);

#[cfg(unix)]
static SCREENSHOT_PROMPT: ScreenshotPrompt = ScreenshotPrompt(std::sync::atomic::AtomicBool::new(false));

#[cfg(unix)]
impl ScreenshotPrompt {
    async fn ask(
        &'static self,
        deadline: tokio::time::Instant,
        confirm: impl FnOnce() -> bool + Send + 'static,
    ) -> Result<(), &'static str> {
        use std::sync::atomic::Ordering;

        if self.0.swap(true, Ordering::AcqRel) {
            return Err("A screenshot consent prompt is already open.");
        }
        // The blocking task owns the slot until the native dialog actually closes.
        struct Pending(&'static ScreenshotPrompt);
        impl Drop for Pending {
            fn drop(&mut self) {
                self.0.0.store(false, Ordering::Release);
            }
        }
        let pending = Pending(self);
        let answer = tauri::async_runtime::spawn_blocking(move || {
            let _pending = pending;
            tokio::time::Instant::now() < deadline && confirm()
        });
        match tokio::time::timeout_at(deadline, answer).await {
            Ok(Ok(approved)) if tokio::time::Instant::now() < deadline => {
                approved.then_some(()).ok_or("Screenshot access was declined.")
            }
            _ => Err("Screenshot consent expired."),
        }
    }
}
