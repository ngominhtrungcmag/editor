#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod bridge;
mod compiler;
mod diagnostics;
mod projects;
mod scoped_fs;
mod services;
#[cfg(unix)]
mod sidecar;
mod startup;
#[cfg(target_os = "macos")]
mod vault;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WebviewWindowBuilder, WindowEvent,
    webview::NewWindowResponse,
};
use tauri_runtime_cef::{
    Cef, FrameEventKind, SandboxPolicy, WebviewCefExt, WebviewWindowBuilderCefExt,
    cef::{CefString, ImplBrowser, ImplFrame},
};

const APP_URL: &str = "http://tauri.localhost/";

struct LocalServices(tauri::async_runtime::JoinHandle<()>);

fn app_origin(url: &tauri::Url) -> bool {
    url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none()
}

fn check_startup_retry(
    app: &AppHandle,
    recovery: Arc<Mutex<startup::Recovery>>,
    deadline_elapsed: bool,
    trace: bool,
) {
    let Some(window) = app.get_webview_window("main") else {
        if trace {
            eprintln!("orbital-boot: retry skipped (main window unavailable)");
        }
        return;
    };
    if window
        .with_cef_webview(move |webview| {
            let browser = webview.browser();
            let frame = browser
                .main_frame()
                .filter(|frame| browser.is_valid() != 0 && frame.is_valid() != 0);
            let url = frame
                .as_ref()
                .map(|frame| CefString::from(&frame.url()).to_string());
            // Startup only needs the live main frame and load state. The all-frame
            // document capability has additional admission guards for IPC.
            let decision = recovery.lock().unwrap().take_retry(
                browser.is_loading() != 0,
                url.as_deref(),
                deadline_elapsed,
            );
            match (decision, frame) {
                (Ok(startup::RetryAction::StopLoad), _) => {
                    if trace {
                        eprintln!("orbital-boot: stopping stalled startup load");
                    }
                    // LoadingStateChanged schedules a fresh frame and load-state check.
                    browser.stop_load();
                }
                (Ok(startup::RetryAction::LoadRoot), Some(frame)) => {
                    if trace {
                        eprintln!("orbital-boot: retrying packaged root from startup placeholder");
                    }
                    frame.load_url(Some(&CefString::from(APP_URL)));
                }
                (Err(reason), _) if trace => {
                    eprintln!("orbital-boot: retry skipped ({reason})");
                }
                _ => {}
            }
        })
        .is_err()
        && trace
    {
        eprintln!("orbital-boot: could not schedule navigation retry");
    }
}

fn receive_auth(app: &AppHandle, url: &str) {
    if app
        .try_state::<auth::Callback>()
        .is_some_and(|callback| callback.receive(url))
    {
        let _ = app.emit_to(
            "main",
            "main:event",
            serde_json::json!({
                "channel": "auth:tauri-ready", "data": null,
            }),
        );
    }
}

fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(compiler::CHILD_ARG.as_ref()) {
        std::process::exit(compiler::child_main());
    }
    run_app();
}

#[tauri_runtime_cef::cef_entry_point]
fn run_app() {
    let trace = matches!(
        std::env::var("ORBITAL_CEF_STARTUP_TRACE").as_deref(),
        Ok("1")
    );
    if trace {
        eprintln!("orbital-boot: starting CEF");
    }
    let cef = Cef::default()
        .sandbox(SandboxPolicy::Required)
        .command_line_arg("enable-blink-features", Some("CanvasDrawElement"));
    tauri::Builder::default()
        .runtime(cef)
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(bridge::main_request)
        .setup(move |app| {
            let data = app.path().app_local_data_dir()?;
            #[cfg(target_os = "macos")]
            app.manage(vault::PrivateAgent::new());
            app.manage(auth::Callback::new(data.clone()));
            for arg in std::env::args_os().skip(1) {
                if let Some(url) = arg.to_str().filter(|arg| arg.starts_with("orbital-tauri:")) {
                    receive_auth(app.handle(), url);
                }
            }
            #[cfg(unix)]
            app.manage(sidecar::Supervisor::new(
                tauri::utils::platform::external_bin_dir()?,
            ));
            app.manage(bridge::Host::start(app.handle().clone(), data.clone())?);
            let handle = app.handle().clone();
            match services::Services::bind(move |request| {
                Box::pin(services::dispatch(handle.clone(), request))
            }) {
                Ok((services, run)) => {
                    #[cfg(target_os = "macos")]
                    if services.publish(&data).is_err() {
                        eprintln!("Orbital MCP discovery is unavailable.");
                    }
                    let task = tauri::async_runtime::spawn(async {
                        if run.await.is_err() {
                            eprintln!("Orbital local services listener stopped.");
                        }
                    });
                    app.manage(LocalServices(task));
                }
                Err(_) => eprintln!("Orbital local services are unavailable."),
            }
            let config = &app.config().app.windows[0];
            let packaged_root = !tauri::is_dev()
                && matches!(&config.url, tauri::utils::config::WebviewUrl::App(path) if path == std::path::Path::new("index.html"));
            let mut recovery = startup::Recovery::default();
            if !packaged_root {
                recovery.close();
            }
            let recovery = Arc::new(Mutex::new(recovery));
            let frame_recovery = Arc::clone(&recovery);
            let frame_app = app.handle().clone();
            let logs = Arc::new(diagnostics::Logs::default());
            app.manage(logs.clone());
            let screenshots = diagnostics::Screenshots::default();
            let window = WebviewWindowBuilder::from_config(app, config)?
                // CEF alpha misses virtual protocol factories when it reuses the global profile.
                .data_directory("orbital-main".into())
                .on_navigation(app_origin)
                .on_page_load(move |window, load| {
                    if matches!(load.event(), tauri::webview::PageLoadEvent::Finished)
                        && app_origin(load.url())
                    {
                        let host = window.state::<bridge::Host>();
                        if !host.navigation(load.url(), startup::Load::Finished) {
                            host.loaded(window.clone(), load.url().clone());
                        }
                    }
                    if trace {
                        let page = if app_origin(load.url()) {
                            "app"
                        } else if startup::is_placeholder(load.url().as_str()) {
                            "placeholder"
                        } else {
                            "other"
                        };
                        eprintln!("orbital-boot: {page} {:?}", load.event());
                    }
                })
                .on_frame_event(move |event| {
                    let retry = match &event.kind {
                        FrameEventKind::NavigationStarted { url } if event.is_main => {
                            frame_recovery.lock().unwrap().started(url.as_str());
                            false
                        }
                        FrameEventKind::DocumentCommitted { url } if event.is_main => {
                            frame_recovery.lock().unwrap().committed(url.as_str());
                            false
                        }
                        FrameEventKind::NavigationFailed { url } if event.is_main => {
                            frame_recovery.lock().unwrap().failed(url.as_str());
                            false
                        }
                        FrameEventKind::RendererTerminated => {
                            frame_recovery.lock().unwrap().close();
                            false
                        }
                        FrameEventKind::LoadingStateChanged { is_loading: false } => {
                            frame_recovery.lock().unwrap().finished_loading()
                        }
                        _ => false,
                    };
                    if retry {
                        let app = frame_app.clone();
                        let recovery = Arc::clone(&frame_recovery);
                        // Dispatch from outside the CEF callback so navigation cannot
                        // reenter StopLoad if CEF reports completion synchronously.
                        tauri::async_runtime::spawn(async move {
                            check_startup_retry(&app, recovery, false, trace);
                        });
                    }
                    if event.is_main {
                        let host = frame_app.state::<bridge::Host>();
                        match &event.kind {
                            FrameEventKind::DocumentCommitted { url } => {
                                if !host.navigation(url, startup::Load::Committed) {
                                    host.invalidate_dapi();
                                }
                            }
                            FrameEventKind::NavigationFailed { url } => {
                                host.navigation(url, startup::Load::Failed);
                            }
                            FrameEventKind::RendererTerminated => host.invalidate_dapi(),
                            _ => {}
                        }
                    }
                    if trace {
                        match event.kind {
                            FrameEventKind::NavigationFailed { url }
                                if event.is_main && app_origin(&url) =>
                            {
                                eprintln!("orbital-boot: app navigation failed");
                            }
                            FrameEventKind::RendererTerminated => {
                                eprintln!("orbital-boot: renderer terminated");
                            }
                            _ => {}
                        }
                    }
                })
                .on_console_message(move |entry| {
                    logs.record(&entry);
                    if trace
                        && matches!(
                            entry.message.as_str(),
                            "orbital-boot: HTML script"
                                | "orbital-boot: module started"
                                | "orbital-boot: desktop bridge ready"
                                | "orbital-boot: app module loaded"
                                | "orbital-boot: module initialization failed"
                        )
                    {
                        eprintln!("{}", entry.message);
                    }
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            if screenshots.observe(&window).is_ok() {
                app.manage(screenshots);
            }
            if packaged_root {
                let handle = app.handle().clone();
                // CEF can leave the internal placeholder visible with a load still pending.
                std::thread::Builder::new().spawn(move || {
                    std::thread::sleep(Duration::from_secs(2));
                    check_startup_retry(&handle, recovery, true, trace);
                })?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && let WindowEvent::CloseRequested { api, .. } = event
                && let Some(webview) = window.app_handle().get_webview_window("main")
            {
                api.prevent_close();
                window.state::<bridge::Host>().request_close(webview);
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start Orbital Studio")
        .run(|app, event| match event {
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
                for url in urls {
                    receive_auth(app, url.as_str());
                }
            }
            RunEvent::Exit => {
                if let Some(services) = app.try_state::<LocalServices>() {
                    services.0.abort();
                }
                let host = app.state::<bridge::Host>();
                host.invalidate_dapi();
                host.stop();
                #[cfg(target_os = "macos")]
                if let Some(agent) = app.try_state::<vault::PrivateAgent>() {
                    agent.stop();
                }
                #[cfg(unix)]
                app.state::<sidecar::Supervisor>().shutdown();
            }
            _ => {}
        });
}
