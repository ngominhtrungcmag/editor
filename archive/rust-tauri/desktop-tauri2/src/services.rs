use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Request, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::{Value, json};
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(unix)]
use std::sync::{Mutex, Weak};
use std::{
    future::Future,
    io,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    pin::Pin,
    sync::Arc,
    time::Duration,
};
use subtle::ConstantTimeEq;
use tokio::{net::TcpListener, time::timeout};
use uuid::Uuid;

pub const ORIGIN: &str = crate::APP_ORIGIN;
const MAX_PAYLOAD: usize = 16 * 1024;
const PROTOCOL: &str = "2025-11-25";

#[cfg(unix)]
static CHAT_ACCESS: Mutex<Option<Weak<Access>>> = Mutex::new(None);

tokio::task_local! {
    static CHAT_SCOPE: (PathBuf, Option<Uuid>);
}

pub struct Services {
    access: Arc<Access>,
}

struct Access {
    host: String,
    mcp_token: String,
    instructions: String,
    #[cfg(target_os = "macos")]
    published: AtomicBool,
    dispatch: Box<dyn Fn(Value) -> Dispatch + Send + Sync>,
}

type Dispatch = Pin<Box<dyn Future<Output = Option<(StatusCode, Value)>> + Send>>;

fn docs_dir(executable: &Path) -> Option<PathBuf> {
    let bin = executable.parent()?;
    let contents = bin.parent()?;
    if bin.ends_with("MacOS")
        && contents.ends_with("Contents")
        && contents
            .parent()?
            .extension()
            .is_some_and(|ext| ext == "app")
    {
        return Some(contents.join("Resources/docs"));
    }
    #[cfg(debug_assertions)]
    return Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()?
        .parent()
        .map(|root| root.join("docs"));
    #[cfg(not(debug_assertions))]
    None
}

fn mcp_instructions(docs: Option<&Path>) -> String {
    use std::{fs, io::Read};

    const FALLBACK: &str = "Orbital Studio, a video editor, is running on this machine and you are connected to it. The tools are the whole API; their descriptions are authoritative.";
    let read = || {
        let dir = docs?;
        let instructions = dir.join("INSTRUCTIONS.md");
        if !fs::symlink_metadata(dir.parent()?).ok()?.is_dir()
            || !fs::symlink_metadata(dir).ok()?.is_dir()
            || !fs::symlink_metadata(&instructions).ok()?.is_file()
        {
            return None;
        }
        let mut text = String::new();
        fs::File::open(instructions)
            .ok()?
            .take(16 * 1024 + 1)
            .read_to_string(&mut text)
            .ok()?;
        if text.len() > 16 * 1024 {
            return None;
        }
        let text = if text.trim().is_empty() {
            FALLBACK
        } else {
            text.trim()
        };
        Some(format!(
            "{text}\n\nThe docs, including every page named above, are the files at `{}`: the skills, the tool and JSX reference, guides, runnable examples, and the brand kit (fonts, imagery, components to copy). They belong to the app; read them, never edit them.",
            dir.display(),
        ))
    };
    read().unwrap_or_else(|| FALLBACK.to_owned())
}

impl Services {
    pub fn bind(
        dispatch: impl Fn(Value) -> Dispatch + Send + Sync + 'static,
    ) -> io::Result<(Self, impl Future<Output = io::Result<()>> + Send + 'static)> {
        let docs = std::env::current_exe().ok().and_then(|exe| docs_dir(&exe));
        Self::bind_with_instructions(dispatch, mcp_instructions(docs.as_deref()))
    }

    fn bind_with_instructions(
        dispatch: impl Fn(Value) -> Dispatch + Send + Sync + 'static,
        instructions: String,
    ) -> io::Result<(Self, impl Future<Output = io::Result<()>> + Send + 'static)> {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let access = Arc::new(Access {
            host: listener.local_addr()?.to_string(),
            mcp_token: format!("Bearer {}", Uuid::new_v4().simple()),
            #[cfg(target_os = "macos")]
            published: AtomicBool::new(false),
            dispatch: Box::new(dispatch),
            instructions,
        });
        let router = Router::new()
            .route("/mcp", post(mcp))
            .route("/chat-mcp", post(mcp))
            .with_state(Arc::clone(&access));
        #[cfg(unix)]
        if let Ok(mut current) = CHAT_ACCESS.lock() {
            *current = Some(Arc::downgrade(&access));
        }
        Ok((Self { access }, async move {
            axum::serve(TcpListener::from_std(listener)?, router).await
        }))
    }

    #[cfg(unix)]
    pub(crate) fn chat_transport() -> Value {
        Self::chat_access().map_or(Value::Null, |access| {
            json!({
                "url": format!("http://{}/chat-mcp", access.host),
                "authorization": access.mcp_token,
            })
        })
    }

    #[cfg(unix)]
    fn chat_access() -> Option<Arc<Access>> {
        CHAT_ACCESS.lock().ok()?.as_ref()?.upgrade()
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn cli_discovery_ready() -> bool {
        Self::chat_access().is_some_and(|access| access.published.load(Ordering::Acquire))
    }

    #[cfg(target_os = "macos")]
    pub fn publish(&self, data: &std::path::Path) -> io::Result<std::path::PathBuf> {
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
        let endpoint = dir.join("endpoint.json");
        file.persist(&endpoint)?;
        self.access.published.store(true, Ordering::Release);
        Ok(endpoint)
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
    let chat = req.uri().path() == "/chat-mcp";
    check_origin(headers, &access.host, false)?;
    if chat && (headers.contains_key("origin") || req.uri().query().is_some()) {
        return Err(StatusCode::FORBIDDEN);
    }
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
    let Ok(request) = serde_json::from_slice(&bytes) else {
        return Ok(rpc_error(&Value::Null, -32700, "Parse error"));
    };
    if chat {
        let ChatRequest {
            cwd,
            generation,
            rpc,
        } = serde_json::from_value(request).map_err(|_| StatusCode::BAD_REQUEST)?;
        if !cwd.is_absolute() {
            return Err(StatusCode::BAD_REQUEST);
        }
        return CHAT_SCOPE
            .scope((cwd, generation), async {
                match (generation, rpc) {
                    (None, None) => {
                        // A private scope lookup for opening a chat, before any MCP request.
                        let (status, body) = (access.dispatch)(Value::Null)
                            .await
                            .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
                        Ok((status, Json(body)).into_response())
                    }
                    (Some(_), Some(rpc)) => Ok(mcp_reply(&access, rpc).await),
                    _ => Err(StatusCode::BAD_REQUEST),
                }
            })
            .await;
    }
    Ok(mcp_reply(&access, request).await)
}

fn rpc_error(id: &Value, code: i32, message: &str) -> Response {
    Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }))
        .into_response()
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ChatRequest {
    cwd: PathBuf,
    generation: Option<Uuid>,
    rpc: Option<Value>,
}

fn chat_tool_blocked(name: &Value) -> bool {
    matches!(name.as_str(), Some("open" | "report"))
}

async fn mcp_reply(access: &Access, req: Value) -> Response {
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
                "instructions": access.instructions,
                "serverInfo": { "name": "diffusion", "title": "Orbital Studio", "version": env!("CARGO_PKG_VERSION") }
            })
        }
        "ping" => json!({}),
        "tools/list" | "tools/call" => {
            let id = id.clone();
            let scoped = CHAT_SCOPE.try_with(|_| ()).is_ok();
            let list = method == Some("tools/list");
            if scoped && !list && chat_tool_blocked(&params["name"]) {
                return rpc_error(&id, -32602, "This tool is unavailable in Agent Chat.");
            }
            return match (access.dispatch)(req).await {
                Some((status, mut body)) => {
                    if scoped
                        && list
                        && let Some(tools) = body
                            .pointer_mut("/result/tools")
                            .and_then(Value::as_array_mut)
                    {
                        tools.retain(|tool| !chat_tool_blocked(&tool["name"]));
                    }
                    (status, Json(body)).into_response()
                }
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
        static PROMPT: ScreenshotPrompt =
            ScreenshotPrompt(std::sync::atomic::AtomicBool::new(false));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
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
            assert_eq!(
                PROMPT.ask(deadline, || false).await,
                Err("Screenshot access was declined.")
            );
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
        assert!(!screenshot_scope_is_current(
            tokio::time::Instant::now(),
            &stop,
            || true
        ));
        drop(live);
        assert!(!screenshot_scope_is_current(deadline, &stop, || true));
    }

    #[test]
    fn mcp_checks_credentials_and_preserves_dispatch_errors() {
        let host = "127.0.0.1:43210";
        let access = Arc::new(Access {
            host: host.into(),
            mcp_token: "Bearer mcp-test".into(),
            instructions: mcp_instructions(None),
            #[cfg(target_os = "macos")]
            published: AtomicBool::new(false),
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
        let initialized: Value =
            serde_json::from_slice(&post(host, None, token, INITIALIZE).unwrap()).unwrap();
        assert!(
            initialized["result"]["instructions"]
                .as_str()
                .unwrap()
                .contains("The tools are the whole API")
        );
    }

    const INITIALIZE: &str = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#;

    #[test]
    fn mcp_http_initialize_serves_bundle_docs() {
        let app = tempfile::tempdir().unwrap();
        let docs = fixture_docs(app.path());
        let host = "127.0.0.1:43210";
        let access = Arc::new(Access {
            host: host.into(),
            mcp_token: "Bearer mcp-test".into(),
            instructions: mcp_instructions(Some(&docs)),
            #[cfg(target_os = "macos")]
            published: AtomicBool::new(false),
            dispatch: Box::new(mock_dispatch),
        });
        let response = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let request = Request::builder()
                    .method("POST")
                    .uri("/mcp")
                    .header("host", host)
                    .header("content-type", "application/json")
                    .header("authorization", &access.mcp_token)
                    .body(Body::from(INITIALIZE))
                    .unwrap();
                let reply = mcp(State(access), request).await.unwrap();
                assert_eq!(reply.status(), StatusCode::OK);
                serde_json::from_slice::<Value>(
                    &to_bytes(reply.into_body(), MAX_PAYLOAD).await.unwrap(),
                )
                .unwrap()
            });
        assert_eq!(response["result"]["protocolVersion"], "2025-06-18");
        assert_docs(&response, Some(&docs));
    }

    #[cfg(unix)]
    #[test]
    fn chat_route_requires_private_auth_and_matches_the_active_scope() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let host = "127.0.0.1:43210";
        let project = Arc::new(Mutex::new((
            Some(Uuid::nil()),
            Some(PathBuf::from("/project-a")),
        )));
        let dispatched = Arc::new(AtomicUsize::new(0));
        let active = Arc::clone(&project);
        let calls = Arc::clone(&dispatched);
        let access = Arc::new(Access {
            host: host.into(),
            mcp_token: "Bearer chat-fixture".into(),
            instructions: mcp_instructions(None),
            #[cfg(target_os = "macos")]
            published: AtomicBool::new(false),
            dispatch: Box::new(move |request| {
                if let Ok(cwd) = CHAT_SCOPE.try_with(|(cwd, _)| cwd.clone()) {
                    assert_eq!(cwd, PathBuf::from("/project-a"));
                }
                assert!(request.get("cwd").is_none());
                let scope = active.lock().unwrap().clone();
                let result = if request.is_null() {
                    chat_generation(&scope).map(|generation| (StatusCode::OK, json!(generation)))
                } else {
                    chat_scope_error(&request, &scope).or_else(|| {
                        calls.fetch_add(1, Ordering::Relaxed);
                        let payload = if request["method"] == "tools/list" {
                            json!({"tools": [{"name": "open"}, {"name": "report"}, {"name": "context"}]})
                        } else {
                            json!({"tool": request["params"]["name"]})
                        };
                        Some((StatusCode::OK, json!({"result": payload})))
                    })
                };
                Box::pin(async move { result })
            }),
        });
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let post = |route: &str, token: &str, origin: Option<&str>, body: Value| {
            let mut request = Request::builder()
                .method("POST")
                .uri(route)
                .header("host", host)
                .header("authorization", token)
                .header("content-type", "application/json");
            if let Some(origin) = origin {
                request = request.header("origin", origin);
            }
            let request = request.body(Body::from(body.to_string())).unwrap();
            runtime.block_on(async {
                let reply = mcp(State(Arc::clone(&access)), request).await?;
                Ok::<_, StatusCode>(to_bytes(reply.into_body(), MAX_PAYLOAD).await.unwrap())
            })
        };
        let token = &access.mcp_token;
        let lookup = json!({"cwd": "/project-a"});
        let list = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"});
        let call = |name: &str| json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name}});
        let scoped = |generation, rpc: Value| json!({"cwd": "/project-a", "generation": generation, "rpc": rpc});
        let chat = |token: &str, origin: Option<&str>, body| post("/chat-mcp", token, origin, body);
        let reply =
            |body| serde_json::from_slice::<Value>(&chat(token, None, body).unwrap()).unwrap();
        assert_eq!(
            chat("wrong", None, lookup.clone()),
            Err(StatusCode::UNAUTHORIZED)
        );
        assert_eq!(
            chat(token, Some(ORIGIN), lookup.clone()),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            chat(token, None, json!({"cwd": "relative"})),
            Err(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            chat(
                token,
                None,
                json!({"cwd": "/project-a", "rpc": call("context")})
            ),
            Err(StatusCode::BAD_REQUEST)
        );

        let generation: Uuid = serde_json::from_value(reply(lookup.clone())).unwrap();
        let replacement = Uuid::new_v4();
        project.lock().unwrap().0 = Some(replacement);
        let stale = reply(scoped(generation, call("context")));
        assert_eq!(stale["error"]["code"], -32000);
        assert_eq!(dispatched.load(Ordering::Relaxed), 0);

        assert_eq!(reply(lookup), json!(replacement));
        for name in ["open", "report"] {
            let denied = reply(scoped(replacement, call(name)));
            assert_eq!(denied["error"]["code"], -32602, "{name}");
        }
        assert_eq!(dispatched.load(Ordering::Relaxed), 0);
        assert_eq!(
            reply(scoped(replacement, list.clone()))["result"]["tools"],
            json!([{"name": "context"}])
        );
        assert_eq!(
            reply(scoped(replacement, call("context")))["result"]["tool"],
            "context"
        );
        assert_eq!(dispatched.load(Ordering::Relaxed), 2);

        project.lock().unwrap().1 = Some(PathBuf::from("/project-b"));
        let stale = reply(scoped(replacement, call("context")));
        assert_eq!(stale["error"]["code"], -32000);
        assert_eq!(dispatched.load(Ordering::Relaxed), 2);

        let cli = |body| {
            serde_json::from_slice::<Value>(&post("/mcp", token, None, body).unwrap()).unwrap()
        };
        assert_eq!(
            cli(list)["result"]["tools"],
            json!([{"name": "open"}, {"name": "report"}, {"name": "context"}])
        );
        for name in ["open", "report"] {
            assert_eq!(cli(call(name))["result"]["tool"], name);
        }
        assert_eq!(dispatched.load(Ordering::Relaxed), 5);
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
        loopback(None);
        let app = tempfile::tempdir().unwrap();
        loopback(Some(&fixture_docs(app.path())));
    }

    fn fixture_docs(app: &Path) -> PathBuf {
        let exe = app.join("Orbital.app/Contents/MacOS/orbital");
        let docs = docs_dir(&exe).unwrap();
        assert_eq!(docs, app.join("Orbital.app/Contents/Resources/docs"));
        std::fs::create_dir_all(&docs).unwrap();
        std::fs::write(docs.join("INSTRUCTIONS.md"), "Read the fixture guide.\n").unwrap();
        docs
    }

    #[cfg(unix)]
    #[test]
    fn audio_tools_require_project_relative_media() {
        for tool in ["transcribe", "listen"] {
            assert!(renderer_tool_allowed(
                tool,
                &json!({"path": "media/voice.wav"})
            ));
            for denied in [
                "",
                " ../voice.wav",
                "../voice.wav",
                "/voice.wav",
                "file:voice.wav",
                "https://example.invalid/a",
                "media//a",
                "media/./a",
                "media\\a",
                "a\0b",
            ] {
                assert!(!renderer_tool_allowed(tool, &json!({"path": denied})));
            }
            assert!(!renderer_tool_allowed(tool, &json!({})));
        }
        assert!(!renderer_tool_allowed(
            "transcribe",
            &json!({"path": "a", "output": "/tmp/a"})
        ));
        assert!(!renderer_tool_allowed("report", &json!({"path": "a"})));
    }

    fn assert_docs(response: &Value, docs: Option<&Path>) {
        let instructions = response["result"]["instructions"].as_str().unwrap();
        if let Some(docs) = docs {
            assert!(instructions.starts_with("Read the fixture guide."));
            assert!(instructions.contains(&format!("`{}`", docs.display())));
        } else {
            assert!(instructions.contains("The tools are the whole API"));
            assert!(!instructions.contains("the files at"));
        }
    }

    fn loopback(docs: Option<&Path>) {
        let (services, serve) =
            Services::bind_with_instructions(mock_dispatch, mcp_instructions(docs)).unwrap();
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
        let response = post(&access.host, &auth, INITIALIZE);
        assert!(response.starts_with("HTTP/1.1 200") && response.contains("2025-06-18"));
        let body: Value = serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
        assert_docs(&body, docs);
        let unsupported = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"future","clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#;
        assert!(post(&access.host, &auth, unsupported).contains(PROTOCOL));
        let invalid = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#;
        assert!(post(&access.host, &auth, invalid).contains("-32602"));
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

#[cfg(unix)]
fn chat_generation((generation, project): &(Option<Uuid>, Option<PathBuf>)) -> Option<Uuid> {
    let generation = (*generation)?;
    CHAT_SCOPE.with(|(cwd, pinned)| {
        (project.as_ref() == Some(cwd) && pinned.is_none_or(|pinned| pinned == generation))
            .then_some(generation)
    })
}

#[cfg(unix)]
fn chat_scope_error(
    request: &Value,
    scope: &(Option<Uuid>, Option<PathBuf>),
) -> Option<(StatusCode, Value)> {
    (CHAT_SCOPE.try_with(|_| ()).is_ok() && chat_generation(scope).is_none()).then(|| {
        (
            StatusCode::OK,
            json!({
                "jsonrpc": "2.0", "id": request["id"],
                "error": { "code": -32000, "message": "The chat project is not active." }
            }),
        )
    })
}

pub(crate) async fn dispatch(app: tauri::AppHandle, request: Value) -> Option<(StatusCode, Value)> {
    #[cfg(unix)]
    {
        use crate::{
            bridge::{Host, confirm, dapi_timeout},
            diagnostics::{Logs, Media, Screenshots},
            sidecar::{Error, Supervisor},
        };
        use tauri::Manager;

        let runtime = tokio::runtime::Handle::current();
        let tool = if request["method"] == "tools/call" {
            request["params"]["name"].as_str().unwrap_or_default()
        } else {
            ""
        };
        // Reserve time after the renderer responds for the bounded media transfer.
        let transfer_budget =
            Duration::from_secs(if matches!(tool, "export" | "transcribe" | "listen") {
                15
            } else {
                5
            });
        let deadline = tokio::time::Instant::now() + dapi_timeout(tool) + transfer_budget;
        let report = tool == "report";
        let origin = if report {
            (None, None)
        } else {
            app.state::<Host>().dapi_scope().await.ok()?
        };
        let chat = CHAT_SCOPE.try_with(|_| ()).is_ok();
        if chat && request.is_null() {
            return Some(match chat_generation(&origin) {
                Some(generation) => (StatusCode::OK, json!(generation)),
                None => (StatusCode::CONFLICT, Value::Null),
            });
        }
        if let Some(error) = chat_scope_error(&request, &origin) {
            return Some(error);
        }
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
                return Some((
                    StatusCode::OK,
                    json!({
                        "jsonrpc": "2.0", "id": request["id"],
                        "result": { "isError": true, "content": [{ "type": "text", "text": message }] }
                    }),
                ));
            }
            let current = tokio::time::timeout_at(deadline, app.state::<Host>().dapi_scope())
                .await
                .ok()?
                .ok()?;
            if current != origin || tokio::time::Instant::now() >= deadline {
                return None;
            }
        }
        let (_keepalive, stop) = tokio::sync::watch::channel(());
        let response = tauri::async_runtime::spawn_blocking(move || {
            let host = app.state::<Host>();
            let (generation, project) = &origin;
            let current = || {
                runtime
                    .block_on(host.dapi_scope())
                    .is_ok_and(|scope| scope == origin)
            };
            let opened = std::cell::RefCell::new(None);
            let screenshot = std::cell::RefCell::<Option<Media>>::new(None);
            let call = |params: Value| {
                if generation.is_none() || !current() {
                    return Err(Error::Denied);
                }
                let tool = params["tool"].as_str().ok_or(Error::Denied)?;
                if chat && tool == "open" {
                    return Err(Error::Denied);
                }
                if tool == "logs" && params["args"]["byok"] != true {
                    let logs = app.state::<Logs>();
                    return Ok(json!({"ok": true, "data": logs.query(&params["args"])}));
                }
                if tool == "screenshot" {
                    let approved = || {
                        screenshot_requested
                            && screenshot_scope_is_current(deadline, &stop, current)
                    };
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
                if tool == "media:read"
                    && let Some(capture) = screenshot.borrow_mut().as_mut()
                {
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
                if !renderer_tool_allowed(tool, &params["args"]) {
                    return Err(Error::Denied);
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
                            match reply {
                                Ok(reply) => Ok(reply),
                                Err(error) if error.to_string() == "The editor did not reply in time." =>
                                    Ok(json!({"ok": false, "error": {"message": "The editor did not reply in time."}})),
                                Err(_) => Err(Error::Remote),
                            }
                        }
                        _ = stop.changed() => Err(Error::Closed),
                    }
                })?;
                if tool == "open" && reply["ok"] == true {
                    *opened.borrow_mut() =
                        params["args"]["dir"].as_str().map(std::path::PathBuf::from);
                }
                Ok(reply)
            };
            let callbacks = [("dapi:call", &call as &dyn Fn(Value) -> Result<Value, Error>)];
            let result = app.state::<Supervisor>().call(
                "mcp.request",
                json!({"body": request, "version": env!("CARGO_PKG_VERSION")}),
                deadline.saturating_duration_since(tokio::time::Instant::now()),
                if report { &[] } else { &callbacks },
            );
            // The issue can already exist by the time gh replies.
            if report {
                return result;
            }
            // A successful open replies after the native handoff to its target.
            let admitted = runtime.block_on(host.dapi_scope()).is_ok_and(|scope| {
                scope == origin
                    || opened
                        .borrow()
                        .as_ref()
                        .is_some_and(|target| scope.1.as_ref() == Some(target))
            });
            if admitted { result } else { Err(Error::Denied) }
        });
        let response = tokio::time::timeout_at(deadline, response)
            .await
            .ok()?
            .ok()?
            .ok()?;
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
fn renderer_tool_allowed(tool: &str, args: &Value) -> bool {
    match tool {
        "probe" | "grab" | "filmstrip" | "waveform" | "transcribe" | "listen" => {
            (tool != "transcribe" || args.get("output").is_none())
                && args["path"].as_str().is_some_and(|path| {
                    path == path.trim()
                        && !path.contains([':', '\\', '\0'])
                        && !path.starts_with('/')
                        && !path.split('/').any(|part| matches!(part, "" | "." | ".."))
                })
        }
        "context" | "check" | "fonts" | "open" | "generate" | "job" | "export" | "capture"
        | "media:read" => true,
        _ => false,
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
        && request["params"]
            .get("arguments")
            .is_none_or(|args| args.is_object() && args.get("output").is_none())
}

#[cfg(unix)]
#[derive(Default)]
struct ScreenshotPrompt(std::sync::atomic::AtomicBool);

#[cfg(unix)]
static SCREENSHOT_PROMPT: ScreenshotPrompt =
    ScreenshotPrompt(std::sync::atomic::AtomicBool::new(false));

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
            Ok(Ok(approved)) if tokio::time::Instant::now() < deadline => approved
                .then_some(())
                .ok_or("Screenshot access was declined."),
            _ => Err("Screenshot consent expired."),
        }
    }
}
