#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analytics;
#[cfg(target_os = "macos")]
mod apple_ai;
mod auth;
mod bridge;
mod compiler;
mod diagnostics;
#[cfg(target_os = "macos")]
mod editors;
mod identity;
#[cfg(target_os = "macos")]
mod macos_fullscreen;
#[cfg(target_os = "macos")]
#[cfg_attr(not(feature = "electron-cutover"), allow(dead_code))]
mod migration;
mod projects;
mod scoped_fs;
mod services;
#[cfg(unix)]
mod sidecar;
mod startup;
#[cfg(any(test, target_os = "macos"))]
mod updater;
#[cfg(target_os = "macos")]
mod vault;
#[cfg(target_os = "macos")]
mod window_ui;

use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WebviewWindowBuilder, WindowEvent,
    webview::NewWindowResponse,
};

#[cfg(not(any(target_os = "windows", target_os = "android")))]
const APP_ORIGIN: &str = "tauri://localhost";
#[cfg(any(target_os = "windows", target_os = "android"))]
const APP_ORIGIN: &str = "http://tauri.localhost";

struct LocalServices {
    task: tauri::async_runtime::JoinHandle<()>,
    #[cfg(target_os = "macos")]
    discovery: Option<std::path::PathBuf>,
}

impl LocalServices {
    fn stop(&self) {
        #[cfg(target_os = "macos")]
        if let Some(path) = &self.discovery {
            // The app still holds its profile instance lock.
            let _ = std::fs::remove_file(path);
        }
        self.task.abort();
    }
}
#[cfg(target_os = "macos")]
struct LaunchListener(tauri::async_runtime::JoinHandle<()>);

fn app_url() -> tauri::Url {
    format!("{APP_ORIGIN}/")
        .parse()
        .expect("valid application URL")
}

fn app_origin(url: &tauri::Url) -> bool {
    url[..url::Position::BeforePath] == *APP_ORIGIN
}

fn route_callback(
    auth: Option<&auth::Callback>,
    checkout: Option<&auth::Checkout>,
    url: &str,
) -> Option<auth::Flow> {
    if auth.is_some_and(|callback| callback.receive(url)) {
        Some(auth::Flow::Auth)
    } else if checkout.is_some_and(|callback| callback.0.receive(url)) {
        Some(auth::Flow::Checkout)
    } else {
        None
    }
}

fn receive_callback(app: &AppHandle, url: &str) {
    let auth = app.try_state::<auth::Callback>();
    let checkout = app.try_state::<auth::Checkout>();
    if let Some(flow) = route_callback(auth.as_deref(), checkout.as_deref(), url) {
        let _ = app.emit_to(
            "main",
            "main:event",
            serde_json::json!({ "channel": flow.event(), "data": null }),
        );
    }
}

#[cfg(target_os = "macos")]
mod launch {
    use rustix::fs::{FlockOperation, flock};
    use serde::{Deserialize, Serialize};
    use sha2::{Digest, Sha256};
    use std::{
        ffi::OsString,
        fs::{self, DirBuilder, File, OpenOptions},
        io::{self, Read, Write},
        net::Shutdown,
        os::unix::{
            ffi::OsStringExt,
            fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
            net::{SocketAddr, UnixListener, UnixStream},
        },
        path::{Path, PathBuf},
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Url};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        sync::oneshot,
    };

    const TIMEOUT: Duration = Duration::from_secs(5);
    const MAX_MESSAGE: u64 = 32 * 1024;
    const ACK: u8 = 1;

    #[derive(Default, Deserialize, PartialEq, Serialize)]
    pub struct Launch {
        pub hidden: bool,
        pub url: Option<String>,
    }

    impl Launch {
        pub fn from_args(args: impl IntoIterator<Item = OsString>) -> Self {
            let mut launch = Self::default();
            for arg in args {
                if arg == "--hidden" {
                    launch.hidden = true;
                } else if launch.url.is_none()
                    && let Ok(url) = arg.into_string()
                    && super::identity::is_protocol_link(&url)
                    && url.len() <= 4096
                    && Url::parse(&url).is_ok()
                {
                    launch.url = Some(url);
                }
            }
            launch
        }

        pub fn dispatch(self, forward: impl FnOnce(String), show: impl FnOnce()) {
            if let Some(url) = self.url {
                forward(url);
            }
            if !self.hidden {
                show();
            }
        }
    }

    pub fn directory() -> io::Result<PathBuf> {
        let mut bytes = vec![0; libc::PATH_MAX as usize];
        // SAFETY: bytes is writable for the full length passed to confstr.
        let len = unsafe {
            libc::confstr(
                libc::_CS_DARWIN_USER_TEMP_DIR,
                bytes.as_mut_ptr().cast(),
                bytes.len(),
            )
        };
        if len == 0 {
            return Err(io::Error::last_os_error());
        }
        if len > bytes.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Darwin user temp directory is too long",
            ));
        }
        bytes.truncate(len - 1);
        if bytes.last() == Some(&b'/') {
            bytes.pop();
        }
        let runtime = PathBuf::from(OsString::from_vec(bytes));
        // SAFETY: geteuid takes no arguments and has no preconditions.
        let uid = unsafe { libc::geteuid() };
        check_directory(&runtime, uid)?;
        let path = runtime.join("orbital");
        match DirBuilder::new().mode(0o700).create(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        check_directory(&path, uid)?;
        Ok(path)
    }

    fn check_directory(path: &Path, uid: libc::uid_t) -> io::Result<()> {
        let info = fs::symlink_metadata(path)?;
        if !path.is_absolute()
            || !info.is_dir()
            || info.uid() != uid
            || info.mode() & 0o777 != 0o700
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "unsafe launch directory",
            ));
        }
        Ok(())
    }

    fn remaining(deadline: Instant) -> io::Result<Duration> {
        deadline
            .checked_duration_since(Instant::now())
            .filter(|time| !time.is_zero())
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::TimedOut, "launch acknowledgment timed out")
            })
    }

    fn forward(mut stream: UnixStream, message: &[u8], deadline: Instant) -> io::Result<()> {
        stream.set_write_timeout(Some(remaining(deadline)?))?;
        stream.write_all(message)?;
        stream.shutdown(Shutdown::Write)?;
        stream.set_read_timeout(Some(remaining(deadline)?))?;
        let mut ack = [0];
        stream.read_exact(&mut ack)?;
        if ack != [ACK] {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid launch acknowledgment",
            ));
        }
        Ok(())
    }

    fn open_lock(directory: &Path, key: &str) -> io::Result<File> {
        OpenOptions::new()
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(directory.join(format!("{key}.lock")))
    }

    pub fn lock_for_migration(bundle: &str) -> io::Result<File> {
        let key = format!("{:x}", Sha256::digest(bundle.as_bytes()));
        let lock = open_lock(&directory()?, &key)?;
        flock(&lock, FlockOperation::NonBlockingLockExclusive)?;
        Ok(lock)
    }

    pub struct Instance {
        _lock: File,
        socket: PathBuf,
    }

    impl Instance {
        pub fn claim(
            directory: &Path,
            bundle: &str,
            launch: &Launch,
        ) -> io::Result<Option<(Self, UnixListener)>> {
            let key = format!("{:x}", Sha256::digest(bundle.as_bytes()));
            // A 128-bit bundle hash leaves room for Darwin's per-user directory.
            let socket = directory.join(format!("{}.s", &key[..32]));
            SocketAddr::from_pathname(&socket)?;
            let lock = open_lock(directory, &key)?;
            let deadline = Instant::now() + TIMEOUT;
            let message = serde_json::to_vec(launch)?;
            loop {
                match flock(&lock, FlockOperation::NonBlockingLockExclusive) {
                    Ok(()) => {
                        match fs::remove_file(&socket) {
                            Ok(()) => {}
                            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                            Err(error) => return Err(error),
                        }
                        let listener = UnixListener::bind(&socket)?;
                        let instance = Self {
                            _lock: lock,
                            socket,
                        };
                        listener.set_nonblocking(true)?;
                        return Ok(Some((instance, listener)));
                    }
                    Err(rustix::io::Errno::WOULDBLOCK) => {}
                    Err(error) => return Err(error.into()),
                }
                remaining(deadline)?;
                match UnixStream::connect(&socket)
                    .and_then(|stream| forward(stream, &message, deadline))
                {
                    Ok(()) => return Ok(None),
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::NotFound
                                | io::ErrorKind::ConnectionRefused
                                | io::ErrorKind::ConnectionReset
                                | io::ErrorKind::ConnectionAborted
                                | io::ErrorKind::BrokenPipe
                                | io::ErrorKind::NotConnected
                                | io::ErrorKind::UnexpectedEof
                        ) =>
                    {
                        std::thread::sleep(Duration::from_millis(10).min(remaining(deadline)?));
                    }
                    Err(error) => return Err(error),
                }
            }
        }

        pub fn stop_listening(&self) {
            // The lock file stays in place so contenders always lock the same inode.
            let _ = fs::remove_file(&self.socket);
        }
    }

    impl Drop for Instance {
        fn drop(&mut self) {
            self.stop_listening();
        }
    }

    pub async fn receive(
        mut stream: tokio::net::UnixStream,
        dispatch: impl FnOnce(Launch, oneshot::Sender<()>),
    ) {
        let _ = tokio::time::timeout(TIMEOUT, async {
            let Some(launch) = read(&mut stream).await else {
                return;
            };
            let (ack, completed) = oneshot::channel();
            dispatch(launch, ack);
            if completed.await.is_ok() {
                let _ = stream.write_all(&[ACK]).await;
            }
        })
        .await;
    }

    async fn read(stream: &mut tokio::net::UnixStream) -> Option<Launch> {
        let mut bytes = Vec::new();
        stream
            .take(MAX_MESSAGE + 1)
            .read_to_end(&mut bytes)
            .await
            .ok()?;
        if bytes.len() as u64 > MAX_MESSAGE {
            return None;
        }
        serde_json::from_slice(&bytes).ok()
    }

    pub async fn listen(app: AppHandle, listener: UnixListener) {
        let result: io::Result<()> = async {
            let listener = tokio::net::UnixListener::from_std(listener)?;
            loop {
                let (stream, _) = listener.accept().await?;
                let handle = app.clone();
                receive(stream, |launch, ack| {
                    let _ = app.run_on_main_thread(move || {
                        launch.dispatch(
                            |url| super::receive_callback(&handle, &url),
                            || super::window_ui::reopen(&handle),
                        );
                        let _ = ack.send(());
                    });
                })
                .await;
            }
        }
        .await;
        if result.is_err() {
            eprintln!("Orbital could not receive subsequent launches.");
        }
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).as_deref() == Some("--previous-tauri-import".as_ref()) {
        use std::path::Path;
        let args: Vec<_> = std::env::args_os().skip(2).take(3).collect();
        let [source, target] = args.as_slice() else {
            eprintln!(
                "Usage: --previous-tauri-import <absolute previous Tauri profile> <absolute Orbital profile>"
            );
            std::process::exit(1);
        };
        let (Ok(_target), Ok(_source)) = (
            launch::lock_for_migration(migration::ORBITAL_ID),
            launch::lock_for_migration(migration::PREVIOUS_TAURI_ID),
        ) else {
            eprintln!("Close both Tauri apps before importing the previous profile.");
            std::process::exit(1);
        };
        let status = match migration::import_previous_tauri(Path::new(source), Path::new(target)) {
            Ok(migration::Outcome::Published | migration::Outcome::Duplicate) => 0,
            Ok(migration::Outcome::Conflict(_)) => {
                eprintln!("Previous Tauri import found a conflicting Orbital profile.");
                1
            }
            Err(error) => {
                eprintln!("Previous Tauri import failed ({:?}).", error.problem);
                1
            }
        };
        std::process::exit(status);
    }
    #[cfg(all(target_os = "macos", feature = "electron-cutover"))]
    if std::env::args_os().nth(1).as_deref() == Some("--electron-migration".as_ref()) {
        let args: Vec<_> = std::env::args_os().skip(2).take(4).collect();
        let _lock = if args.first().is_some_and(|mode| mode == "rollback") {
            match launch::lock_for_migration(identity::CUTOVER_BUNDLE_ID) {
                Ok(lock) => Some(lock),
                Err(_) => {
                    eprintln!("Close the Tauri app before rolling back the migration.");
                    std::process::exit(1);
                }
            }
        } else {
            None
        };
        std::process::exit(if migration::command(&args, restore_electron_mcp) {
            0
        } else {
            1
        });
    }
    if std::env::args_os().nth(1).as_deref() == Some(compiler::CHILD_ARG.as_ref()) {
        std::process::exit(compiler::child_main());
    }
    run_app();
}

#[cfg(all(target_os = "macos", feature = "electron-cutover"))]
fn restore_electron_mcp(profile: &std::path::Path, agents: &[String]) -> bool {
    let (Ok(bin), Some(home)) = (
        tauri::utils::platform::external_bin_dir(),
        std::env::home_dir(),
    ) else {
        eprintln!("Could not locate the bundled MCP helper or the agent configuration directory.");
        return false;
    };
    let supervisor = sidecar::Supervisor::new(bin.clone());
    let result = supervisor.call(
        "desktop.settings",
        serde_json::json!({
            "channel": "mcp:rollback-electron", "data": agents, "binary": bin.join("orbital-cli"),
            "profile": profile, "home": home,
        }),
        std::time::Duration::from_secs(15),
        &[],
    );
    supervisor.shutdown();
    if let Ok(result) = result
        && let Some(failures) = result["failures"].as_array()
    {
        for failure in failures {
            if let Some(id) = failure["id"].as_str()
                && agents.iter().any(|agent| agent == id)
            {
                eprintln!(
                    "MCP rollback for {id} needs attention. Restore its original Electron registration or restore the exact migrated entry and retry."
                );
            }
        }
        if !failures.is_empty() {
            return false;
        }
        if let Some(restored) = result["removed"].as_array()
            && restored.len() == agents.len()
            && agents
                .iter()
                .all(|agent| restored.iter().any(|entry| entry.as_str() == Some(agent)))
        {
            return true;
        }
    }
    eprintln!("Could not verify restoration of the journaled MCP registrations.");
    false
}

#[cfg(all(
    feature = "updater-fixture",
    any(
        feature = "packaged-smoke",
        feature = "electron-cutover",
        not(target_os = "macos")
    )
))]
compile_error!("updater-fixture requires its own macOS application");

fn run_app() {
    let context = tauri::generate_context!();
    #[cfg(feature = "updater-fixture")]
    let fixture = updater::host::Fixture::preflight(context.config()).unwrap_or_else(|error| {
        eprintln!("Updater fixture preflight failed: {error}");
        std::process::exit(1);
    });
    #[cfg(feature = "updater-fixture")]
    if std::env::args_os().nth(1).as_deref() == Some("--updater-fixture-preflight".as_ref()) {
        return;
    }
    #[cfg(all(target_os = "macos", not(feature = "updater-fixture")))]
    let instance_dir = launch::directory();
    #[cfg(feature = "updater-fixture")]
    let instance_dir = Ok(std::env::temp_dir());
    #[cfg(target_os = "macos")]
    let launch = launch::Launch::from_args(std::env::args_os().skip(1));
    #[cfg(target_os = "macos")]
    let (instance, listener) = match instance_dir.and_then(|directory| {
        launch::Instance::claim(&directory, &context.config().identifier, &launch)
    }) {
        Ok(Some(primary)) => primary,
        Ok(None) => return,
        Err(error) => {
            eprintln!("Orbital could not establish a single instance: {error}");
            std::process::exit(1);
        }
    };
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let hidden = launch.hidden;
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!hidden);
    #[allow(unused_mut)]
    let mut app = builder
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(bridge::main_request)
        .setup(move |app| {
            #[cfg(feature = "packaged-smoke")]
            if app.config().identifier != "studio.orbital.editor.smoke" {
                return Err("The smoke fixture requires its own bundle identifier.".into());
            }
            #[cfg(feature = "electron-cutover")]
            if app.config().identifier != identity::CUTOVER_BUNDLE_ID {
                return Err(
                    "The cutover build requires the Diffusion Studio bundle identifier.".into(),
                );
            }
            #[cfg(not(feature = "updater-fixture"))]
            let data = app.path().app_local_data_dir()?;
            #[cfg(feature = "updater-fixture")]
            let data = fixture.profile;
            #[cfg(all(target_os = "macos", not(feature = "updater-fixture")))]
            app.manage(vault::PrivateAgent::new());
            app.manage(auth::Callback::new(data.clone(), auth::Flow::Auth));
            app.manage(auth::Checkout(auth::Callback::new(
                data.clone(),
                auth::Flow::Checkout,
            )));
            #[cfg(target_os = "macos")]
            if let Some(url) = launch.url {
                receive_callback(app.handle(), &url);
            }
            #[cfg(not(target_os = "macos"))]
            for arg in std::env::args_os().skip(1) {
                if let Some(url) = arg.to_str().filter(|arg| identity::is_protocol_link(arg)) {
                    receive_callback(app.handle(), url);
                }
            }
            #[cfg(all(unix, not(feature = "updater-fixture")))]
            app.manage(sidecar::Supervisor::new(
                tauri::utils::platform::external_bin_dir()?,
            ));
            app.manage(bridge::Host::start(app.handle().clone(), data.clone())?);
            #[cfg(not(feature = "updater-fixture"))]
            let handle = app.handle().clone();
            #[cfg(not(feature = "updater-fixture"))]
            match services::Services::bind(move |request| {
                Box::pin(services::dispatch(handle.clone(), request))
            }) {
                Ok((services, run)) => {
                    #[cfg(target_os = "macos")]
                    let discovery = services
                        .publish(&data)
                        .map_err(|_| {
                            eprintln!("Orbital MCP discovery is unavailable.");
                        })
                        .ok();
                    let task = tauri::async_runtime::spawn(async {
                        if run.await.is_err() {
                            eprintln!("Orbital local services listener stopped.");
                        }
                    });
                    app.manage(LocalServices {
                        task,
                        #[cfg(target_os = "macos")]
                        discovery,
                    });
                }
                Err(_) => eprintln!("Orbital local services are unavailable."),
            }
            #[cfg(target_os = "macos")]
            window_ui::install(app)?;
            let config = &app.config().app.windows[0];
            app.manage(diagnostics::Logs::default());
            app.manage(diagnostics::Screenshots::default());
            let builder = WebviewWindowBuilder::from_config(app, config)?;
            #[cfg(target_os = "macos")]
            let drag = std::sync::Arc::new(macos_fullscreen::DragGeneration::default());
            #[cfg(target_os = "macos")]
            let navigation_drag = drag.clone();
            #[cfg(target_os = "macos")]
            let loading_drag = drag.clone();
            #[cfg(target_os = "macos")]
            let builder = {
                let builder = builder
                    .background_color(tauri::webview::Color(0, 0, 0, 0))
                    .initialization_script(macos_fullscreen::INIT_SCRIPT);
                if hidden {
                    builder.visible(false).focused(false)
                } else {
                    builder
                }
            };
            let navigation_app = app.handle().clone();
            let _window = builder
                .on_navigation(move |url| {
                    if !app_origin(url) {
                        return false;
                    }
                    #[cfg(target_os = "macos")]
                    navigation_drag.invalidate();
                    // The URL-only policy hook may also see same-origin frame navigation.
                    navigation_app.state::<bridge::Host>().navigation_allowed();
                    true
                })
                .initialization_script(diagnostics::init_script())
                .on_page_load(move |window, load| {
                    if !app_origin(load.url()) {
                        return;
                    }
                    let host = window.state::<bridge::Host>();
                    match load.event() {
                        tauri::webview::PageLoadEvent::Started => {
                            #[cfg(target_os = "macos")]
                            loading_drag.invalidate();
                            host.loading();
                            #[cfg(target_os = "macos")]
                            if window_ui::set_busy(window.app_handle(), false).is_err() {
                                eprintln!("Could not reset the Orbital tray status.");
                            }
                        }
                        tauri::webview::PageLoadEvent::Finished => {
                            host.loaded(window.clone(), load.url().clone());
                        }
                    }
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            #[cfg(target_os = "macos")]
            macos_fullscreen::install(&_window, drag)?;
            #[cfg(all(target_os = "macos", not(feature = "updater-fixture")))]
            updater::host::Lifecycle::default().initialize(app.handle());
            #[cfg(feature = "updater-fixture")]
            fixture.lifecycle.initialize(app.handle());
            #[cfg(target_os = "macos")]
            app.manage(LaunchListener(tauri::async_runtime::spawn(launch::listen(
                app.handle().clone(),
                listener,
            ))));
            #[cfg(all(
                target_os = "macos",
                not(debug_assertions),
                not(feature = "packaged-smoke"),
                feature = "custom-protocol"
            ))]
            bridge::repair_settings(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if window.label() == "main"
                && matches!(event, WindowEvent::Focused(_) | WindowEvent::Resized(_))
            {
                updater::host::refresh(window.app_handle());
            }
            if window.label() == "main"
                && let WindowEvent::CloseRequested { api, .. } = event
                && let Some(webview) = window.app_handle().get_webview_window("main")
            {
                api.prevent_close();
                #[cfg(target_os = "macos")]
                if window_ui::hide(&webview).is_err() {
                    eprintln!("Could not hide the Orbital window.");
                }
                #[cfg(not(target_os = "macos"))]
                window.state::<bridge::Host>().request_close(webview);
            }
        })
        .build(context)
        .expect("failed to start Orbital Studio");
    #[cfg(target_os = "macos")]
    if hidden {
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    #[cfg(target_os = "macos")]
    let mut startup_urls: Vec<tauri::Url> = Vec::new();
    app.run(move |app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Ready => {
            for url in startup_urls.drain(..) {
                receive_callback(app, url.as_str());
            }
        }
        #[cfg(not(feature = "updater-fixture"))]
        RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            if let Some(window) = app.get_webview_window("main") {
                api.prevent_exit();
                app.state::<bridge::Host>().request_close(window);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            if app.get_webview_window("main").is_some() {
                for url in urls {
                    receive_callback(app, url.as_str());
                }
                window_ui::reopen(app);
            } else {
                startup_urls.extend(urls);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => window_ui::reopen(app),
        RunEvent::Exit => {
            #[cfg(target_os = "macos")]
            {
                app.state::<updater::host::Lifecycle>().stop();
                instance.stop_listening();
                app.state::<LaunchListener>().0.abort();
            }
            #[cfg(target_os = "macos")]
            window_ui::remove_tray(app);
            if let Some(services) = app.try_state::<LocalServices>() {
                services.stop();
            }
            let host = app.state::<bridge::Host>();
            host.loading();
            host.stop();
            #[cfg(target_os = "macos")]
            if let Some(agent) = app.try_state::<vault::PrivateAgent>() {
                agent.stop();
            }
            #[cfg(all(unix, not(feature = "updater-fixture")))]
            app.state::<sidecar::Supervisor>().shutdown();
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packaged_origin_matches_scheme_and_authority_exactly() {
        assert!(app_origin(&app_url()));
        for denied in [
            "https://localhost/",
            "http://127.0.0.1/",
            "tauri://localhost.evil/",
            "tauri://localhost:443/",
            "tauri://user@localhost/",
        ] {
            assert!(!app_origin(&denied.parse().unwrap()), "{denied}");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn shutdown_withdraws_mcp_discovery() {
        use std::os::unix::fs::PermissionsExt;

        let data = tempfile::tempdir().unwrap();
        let (services, run) = services::Services::bind(|_| Box::pin(async { None })).unwrap();
        let path = services.publish(data.path()).unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        let local = LocalServices {
            task: tauri::async_runtime::spawn(async { run.await.unwrap() }),
            discovery: Some(path.clone()),
        };
        local.stop();
        assert_eq!(
            std::fs::metadata(path).unwrap_err().kind(),
            std::io::ErrorKind::NotFound
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_flags_are_exact_and_only_the_first_protocol_url_is_forwarded() {
        let parse = |args: &[&str]| launch::Launch::from_args(args.iter().map(|arg| (*arg).into()));
        assert!(!parse(&[]).hidden);
        let normal = parse(&["--hidden=true", "--Hidden", "https://example.com"]);
        assert!(!normal.hidden);
        assert!(normal.url.is_none());

        let url = &format!(
            "{}://auth/callback?code=sample&state=0123456789abcdef0123456789abcdef",
            identity::SCHEME
        );
        let invalid = &format!("{}://[invalid]", identity::SCHEME);
        assert!(parse(&[invalid]).url.is_none());
        let hidden = parse(&["--hidden", invalid, url, "orbital-tauri2://ignored"]);
        assert!(hidden.hidden);
        assert_eq!(hidden.url.as_deref(), Some(url.as_str()));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn checkout_routes_through_forwarded_launch_and_cold_state() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth::Callback::fixture(dir.path().into(), auth::Flow::Auth);
        let checkout = auth::Callback::fixture(dir.path().into(), auth::Flow::Checkout);
        let redirect = checkout.begin().unwrap();
        let state = redirect
            .query_pairs()
            .find(|(key, _)| key == "state")
            .unwrap()
            .1;
        let url = format!(
            "{}://checkout/callback?status=success&plan=plus&state={state}",
            identity::SCHEME
        );
        let cold = auth::Checkout(auth::Callback::fixture(
            dir.path().into(),
            auth::Flow::Checkout,
        ));
        let run = || {
            let forwarded = launch::Launch::from_args(["--hidden".into(), url.as_str().into()]);
            let mut event = None;
            forwarded.dispatch(
                |url| {
                    event = route_callback(Some(&auth), Some(&cold), &url).map(auth::Flow::event);
                },
                || panic!("hidden launch opened a window"),
            );
            event
        };
        assert_eq!(run(), Some("checkout:callback"));
        assert_eq!(run(), None);
        assert_eq!(
            cold.0.take().unwrap(),
            format!(
                "{}://checkout/callback?status=success&plan=plus",
                identity::SCHEME
            )
        );
        assert_eq!(cold.0.take(), None);
        assert_eq!(auth.take(), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn concurrent_launches_are_dispatched_and_acknowledged_by_one_primary() {
        use launch::{Instance, Launch};
        use std::{io::Write, os::unix::net::UnixStream, sync::Barrier, time::Duration};

        let directory = tempfile::tempdir_in("/tmp").unwrap();
        let bundle = "studio.diffusion.orbital.test";
        let url = &format!(
            "{}://auth/callback?code=%66ixture&state=0123456789abcdef0123456789abcdef",
            identity::SCHEME
        );
        let invalid = &format!("{}://[invalid]", identity::SCHEME);
        let launches = [
            Launch::from_args(["--hidden-ish", invalid.as_str()].map(Into::into)),
            Launch::from_args([invalid.as_str(), url.as_str()].map(Into::into)),
            Launch::from_args(["--hidden", url.as_str()].map(Into::into)),
        ];
        let (instance, listener) = Instance::claim(directory.path(), bundle, &Launch::default())
            .unwrap()
            .unwrap();
        let socket = listener.local_addr().unwrap();
        let socket = socket.as_pathname().unwrap();
        let barrier = Barrier::new(launches.len() + 1);
        let mut urls = Vec::new();
        let mut shows = 0;
        std::thread::scope(|scope| {
            let callers: Vec<_> = launches
                .iter()
                .map(|request| {
                    let barrier = &barrier;
                    let directory = directory.path();
                    scope.spawn(move || {
                        barrier.wait();
                        assert!(
                            Instance::claim(directory, bundle, request)
                                .unwrap()
                                .is_none()
                        );
                    })
                })
                .collect();
            barrier.wait();
            tauri::async_runtime::block_on(async {
                let listener = tokio::net::UnixListener::from_std(listener).unwrap();
                for _ in &launches {
                    let (stream, _) =
                        tokio::time::timeout(Duration::from_secs(2), listener.accept())
                            .await
                            .unwrap()
                            .unwrap();
                    launch::receive(stream, |request, ack| {
                        request.dispatch(|url| urls.push(url), || shows += 1);
                        ack.send(()).unwrap();
                    })
                    .await;
                }

                let mut malformed = UnixStream::connect(socket).unwrap();
                malformed.write_all(b"invalid IPC").unwrap();
                drop(malformed);
                let (stream, _) = listener.accept().await.unwrap();
                launch::receive(stream, |_, _| panic!("malformed launch was dispatched")).await;
            });
            for caller in callers {
                caller.join().unwrap();
            }
        });
        assert_eq!(urls, [url.as_str(), url.as_str()]);
        assert_eq!(shows, 2);
        assert!(
            Instance::claim(directory.path(), "other.bundle", &Launch::default())
                .unwrap()
                .is_some()
        );
        instance.stop_listening();
        assert!(!socket.exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_reclaims_instance_when_primary_quits_before_acknowledgment() {
        use launch::{Instance, Launch};
        use std::{sync::mpsc, time::Duration};

        let directory = tempfile::tempdir_in("/tmp").unwrap();
        let bundle = "studio.diffusion.orbital.test";
        let (instance, listener) = Instance::claim(directory.path(), bundle, &Launch::default())
            .unwrap()
            .unwrap();
        let request = Launch::from_args(["--hidden"].map(Into::into));
        std::thread::scope(|scope| {
            let (claimed, replacement) = mpsc::channel();
            let args = &request;
            let directory = directory.path();
            scope.spawn(move || {
                let result = Instance::claim(directory, bundle, args);
                claimed.send(result).unwrap();
            });
            tauri::async_runtime::block_on(async {
                let listener = tokio::net::UnixListener::from_std(listener).unwrap();
                let (stream, _) = tokio::time::timeout(Duration::from_secs(2), listener.accept())
                    .await
                    .unwrap()
                    .unwrap();
                launch::receive(stream, |received, _ack| {
                    assert!(received == request);
                    assert!(matches!(
                        replacement.try_recv(),
                        Err(mpsc::TryRecvError::Empty)
                    ));
                    instance.stop_listening();
                })
                .await;
            });
            drop(instance);
            assert!(
                replacement
                    .recv_timeout(Duration::from_secs(2))
                    .unwrap()
                    .unwrap()
                    .is_some()
            );
        });
    }
}
