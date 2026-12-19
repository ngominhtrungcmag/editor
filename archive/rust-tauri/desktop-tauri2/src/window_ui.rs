use crate::bridge::Host;
use objc2::{ClassType, MainThreadMarker, msg_send, sel};
use objc2_app_kit::{NSApplication, NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSWindow};
use objc2_foundation::{NSDictionary, NSString};
use serde_json::json;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, Manager, WebviewWindow,
    image::Image,
    menu::{IconMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};

const TRAY: &str = "orbital-status";
const READY: &str = "Ready for agents";
const BUSY: &str = "An agent is working…";
const BUSY_LINGER: Duration = Duration::from_millis(1500);

#[derive(Default)]
struct BusyStatus {
    renderer: bool,
    visible: bool,
    deadline: Option<Instant>,
}

impl BusyStatus {
    fn update(&mut self, active: bool, pulse: bool, now: Instant) -> Option<Instant> {
        if active {
            self.visible = true;
            self.deadline = None;
        } else if pulse || (self.visible && self.deadline.is_none()) {
            self.visible = true;
            let deadline = now + BUSY_LINGER;
            self.deadline = Some(deadline);
            return Some(deadline);
        } else if self.deadline.is_some_and(|deadline| now >= deadline) {
            self.visible = false;
            self.deadline = None;
        }
        None
    }
}

struct WindowUi {
    hide_after_fullscreen: AtomicBool,
    zoom: Mutex<i32>,
    busy: Mutex<BusyStatus>,
    status: IconMenuItem<tauri::Wry>,
    menu: Menu<tauri::Wry>,
    project: IconMenuItem<tauri::Wry>,
    ready_symbol: Image<'static>,
    busy_symbol: Image<'static>,
    idle_icon: Image<'static>,
    busy_icon: Image<'static>,
}

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    let menu = Menu::default(app.handle())?;
    for item in menu.items()? {
        let Some(submenu) = item.as_submenu() else {
            continue;
        };
        match submenu.text()?.as_str() {
            "File" => {
                submenu.remove_at(0)?;
                submenu.append(&MenuItem::with_id(
                    app,
                    "hide-window",
                    "Close Window",
                    true,
                    Some("Cmd+W"),
                )?)?;
            }
            "Edit" => {
                submenu.remove_at(1)?;
                submenu.remove_at(0)?;
                submenu.insert_items(
                    &[
                        &MenuItem::with_id(app, "edit-undo", "Undo", true, Some("Cmd+Z"))?,
                        &MenuItem::with_id(app, "edit-redo", "Redo", true, Some("Cmd+Shift+Z"))?,
                    ],
                    0,
                )?;
            }
            "View" => {
                submenu.append(&PredefinedMenuItem::separator(app)?)?;
                for (id, title, key) in [
                    ("zoom-in", "Zoom In", "Cmd+Alt+="),
                    ("zoom-out", "Zoom Out", "Cmd+Alt+-"),
                    ("zoom-reset", "Actual Size", "Cmd+Alt+0"),
                    ("reload-window", "Reload", "Cmd+R"),
                    ("force-reload-window", "Force Reload", "Cmd+Shift+R"),
                    #[cfg(debug_assertions)]
                    ("devtools", "Toggle Developer Tools", "Cmd+Alt+I"),
                ] {
                    submenu.append(&MenuItem::with_id(app, id, title, true, Some(key))?)?;
                }
            }
            "Window" => {
                submenu.remove_at(3)?;
                submenu.remove_at(2)?;
            }
            name if name == app.package_info().name => {
                submenu.remove_at(7)?;
                submenu.insert(&PredefinedMenuItem::show_all(app, None)?, 6)?;
                submenu.append(&MenuItem::with_id(
                    app,
                    "quit-app",
                    format!("Quit {}", app.package_info().name),
                    true,
                    Some("Cmd+Q"),
                )?)?;
            }
            _ => {}
        }
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if let Some(window) = app.get_webview_window("main")
            && handle_menu(&window, event.id().as_ref()).is_err()
        {
            eprintln!("Could not complete the window menu action.");
        }
    });

    let idle_icon = Image::from_bytes(include_bytes!(
        "../../../packages/desktop-host/assets/tray/idleTemplate.png"
    ))?;
    let busy_icon = Image::from_bytes(include_bytes!(
        "../../../packages/desktop-host/assets/tray/busyTemplate.png"
    ))?;
    let ready_symbol = menu_image(
        "checkmark.circle",
        include_bytes!("../../../packages/desktop-host/assets/tray/menu/ready.png"),
    )?;
    let busy_symbol = menu_image(
        "sparkles",
        include_bytes!("../../../packages/desktop-host/assets/tray/menu/busy.png"),
    )?;
    let status = tray_item(app, "tray-status", READY, false, &ready_symbol)?;
    let project = tray_item(
        app,
        "tray-project",
        "",
        false,
        &menu_image(
            "folder",
            include_bytes!("../../../packages/desktop-host/assets/tray/menu/project.png"),
        )?,
    )?;
    let tray_menu = Menu::with_items(
        app,
        &[
            &tray_item(
                app,
                "open-window",
                "Open Orbital Studio",
                true,
                &menu_image(
                    "macwindow",
                    include_bytes!("../../../packages/desktop-host/assets/tray/menu/open.png"),
                )?,
            )?,
            &tray_item(
                app,
                "hide-window",
                "Hide Orbital Studio",
                true,
                &menu_image(
                    "eye.slash",
                    include_bytes!("../../../packages/desktop-host/assets/tray/menu/hide.png"),
                )?,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &status,
            &PredefinedMenuItem::separator(app)?,
            &tray_item(
                app,
                "quit-app",
                "Quit Orbital Studio",
                true,
                &menu_image(
                    "power",
                    include_bytes!("../../../packages/desktop-host/assets/tray/menu/quit.png"),
                )?,
            )?,
        ],
    )?;
    TrayIconBuilder::with_id(TRAY)
        .icon_templated(idle_icon.clone())
        .tooltip(format!("Orbital Studio — {READY}"))
        .menu(&tray_menu)
        .build(app)?;
    app.manage(WindowUi {
        hide_after_fullscreen: AtomicBool::new(false),
        zoom: Mutex::new(0),
        busy: Mutex::default(),
        status,
        menu: tray_menu,
        project,
        ready_symbol,
        busy_symbol,
        idle_icon,
        busy_icon,
    });
    Ok(())
}

fn menu_image(symbol: &str, fallback: &'static [u8]) -> tauri::Result<Image<'static>> {
    let png = (|| {
        // SAFETY: NSImage is an AppKit class and the selector is available from macOS 11.
        let available: bool = unsafe {
            msg_send![NSImage::class(), respondsToSelector: sel!(imageWithSystemSymbolName:accessibilityDescription:)]
        };
        if !available {
            return None;
        }
        let image = NSImage::imageWithSystemSymbolName_accessibilityDescription(
            &NSString::from_str(symbol),
            None,
        )?;
        let tiff = image.TIFFRepresentation()?;
        let bitmap = NSBitmapImageRep::imageRepWithData(&tiff)?;
        // SAFETY: The bitmap has a backing image and accepts an empty PNG options dictionary.
        let data = unsafe {
            bitmap.representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::new(),
            )
        }?;
        Image::from_bytes(&data.to_vec()).ok().map(Image::to_owned)
    })();
    png.map_or_else(|| Image::from_bytes(fallback), Ok)
}

fn tray_item(
    app: &tauri::App,
    id: &str,
    label: &str,
    enabled: bool,
    image: &Image<'_>,
) -> tauri::Result<IconMenuItem<tauri::Wry>> {
    let item = IconMenuItem::with_id(app, id, label, enabled, None, None::<&str>)?;
    item.set_icon_templated(Some(image.clone()))?;
    Ok(item)
}

fn project_label(dir: Option<&Path>) -> Option<String> {
    dir.and_then(Path::file_name)
        .map(|name| format!("Project: {}", name.to_string_lossy()))
}

pub fn set_project(app: &AppHandle, dir: Option<&Path>) {
    let label = project_label(dir);
    let handle = app.clone();
    let update = app.run_on_main_thread(move || {
        let Some(state) = handle.try_state::<WindowUi>() else {
            return;
        };
        let shown = state.menu.get(state.project.id()).is_some();
        let result = match label {
            Some(label) => state.project.set_text(label).and_then(|()| {
                if shown {
                    Ok(())
                } else {
                    state.menu.insert(&state.project, 4)
                }
            }),
            None if shown => state.menu.remove(&state.project),
            None => Ok(()),
        };
        if result.is_err() {
            eprintln!("Could not update the Orbital tray project.");
        }
    });
    if update.is_err() {
        eprintln!("Could not schedule the Orbital tray project update.");
    }
}

fn handle_menu(window: &WebviewWindow, id: &str) -> tauri::Result<()> {
    match id {
        "open-window" => show(window),
        "hide-window" => hide(window),
        "quit-app" => {
            #[cfg(feature = "updater-fixture")]
            window.app_handle().exit(0);
            #[cfg(not(feature = "updater-fixture"))]
            window.state::<Host>().request_close(window.clone());
            Ok(())
        }
        "reload-window" | "force-reload-window" => window.emit_to(
            window.label(),
            "main:event",
            json!({ "channel": "window:reload-requested", "data": null }),
        ),
        "edit-undo" | "edit-redo" => handle_history_menu(window, id == "edit-redo"),
        "zoom-in" | "zoom-out" | "zoom-reset" => {
            let state = window.state::<WindowUi>();
            let mut zoom = state.zoom.lock().unwrap();
            let next = match id {
                "zoom-in" => (*zoom + 1).min(5),
                "zoom-out" => (*zoom - 1).max(-4),
                _ => 0,
            };
            window.set_zoom(1.2_f64.powi(next))?;
            *zoom = next;
            Ok(())
        }
        #[cfg(debug_assertions)]
        "devtools" => {
            if window.is_devtools_open() {
                window.close_devtools();
            } else {
                window.open_devtools();
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn handle_history_menu(window: &WebviewWindow, redo: bool) -> tauri::Result<()> {
    let main = MainThreadMarker::new()
        .ok_or_else(|| std::io::Error::other("Edit menu handling requires the main thread"))?;
    let app = NSApplication::sharedApplication(main);
    let native = window.ns_window()?.cast::<NSWindow>();
    if app
        .keyWindow()
        .is_some_and(|key| std::ptr::eq(key.as_ref(), native))
    {
        return window.emit_to(
            window.label(),
            "main:event",
            json!({ "channel": "window:edit-history", "data": if redo { "redo" } else { "undo" } }),
        );
    }

    let action = if redo { sel!(redo:) } else { sel!(undo:) };
    // SAFETY: Both are standard AppKit actions. AppKit resolves the target in the responder chain.
    unsafe { app.sendAction_to_from(action, None, None) };
    Ok(())
}

pub fn reopen(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main")
        && show(&window).is_err()
    {
        eprintln!("Could not reopen the Orbital window.");
    }
}

pub fn show(window: &WebviewWindow) -> tauri::Result<()> {
    window
        .state::<WindowUi>()
        .hide_after_fullscreen
        .store(false, Ordering::Relaxed);
    window
        .app_handle()
        .set_activation_policy(tauri::ActivationPolicy::Regular)?;
    window.app_handle().show()?;
    window.show()?;
    window.unminimize()?;
    window.set_focus()?;
    crate::updater::host::refresh(window.app_handle());
    Ok(())
}

pub fn hide(window: &WebviewWindow) -> tauri::Result<()> {
    if window.is_fullscreen()? {
        let state = window.state::<WindowUi>();
        state.hide_after_fullscreen.store(true, Ordering::Relaxed);
        if let Err(error) = window.set_fullscreen(false) {
            state.hide_after_fullscreen.store(false, Ordering::Relaxed);
            return Err(error);
        }
        Ok(())
    } else {
        window.hide()?;
        crate::updater::host::refresh(window.app_handle());
        Ok(())
    }
}

pub fn fullscreen_exited(window: &WebviewWindow) -> tauri::Result<()> {
    if window
        .state::<WindowUi>()
        .hide_after_fullscreen
        .swap(false, Ordering::Relaxed)
    {
        window.hide()?;
        crate::updater::host::refresh(window.app_handle());
    }
    Ok(())
}

pub fn renderer_busy(window: &WebviewWindow) -> bool {
    window
        .try_state::<WindowUi>()
        .is_none_or(|state| state.busy.lock().unwrap().renderer)
}

pub fn set_busy(app: &AppHandle, busy: bool) -> tauri::Result<()> {
    schedule_busy(app, Some(busy), false)
}

pub fn refresh_busy(app: &AppHandle, started: bool) {
    let _ = schedule_busy(app, None, started);
}

fn schedule_busy(app: &AppHandle, renderer_busy: Option<bool>, pulse: bool) -> tauri::Result<()> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let Some(state) = handle.try_state::<WindowUi>() else {
            return;
        };
        let (changed, busy, timer) = {
            let mut state = state.busy.lock().unwrap();
            if let Some(busy) = renderer_busy {
                state.renderer = busy;
            }
            let active = state.renderer
                || handle
                    .try_state::<Host>()
                    .is_some_and(|host| host.ai_busy());
            let previous = state.visible;
            let timer = state.update(active, pulse, Instant::now());
            (previous != state.visible, state.visible, timer)
        };
        crate::updater::host::refresh(&handle);
        if let Some(deadline) = timer {
            let handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep_until(deadline.into()).await;
                refresh_busy(&handle, false);
            });
        }
        if !changed {
            return;
        }
        let Some(tray) = handle.tray_by_id(TRAY) else {
            return;
        };
        let (label, icon, symbol) = if busy {
            (BUSY, &state.busy_icon, &state.busy_symbol)
        } else {
            (READY, &state.idle_icon, &state.ready_symbol)
        };
        if state.status.set_text(label).is_err()
            || state
                .status
                .set_icon_templated(Some(symbol.clone()))
                .is_err()
            || tray
                .set_tooltip(Some(format!("Orbital Studio — {label}")))
                .is_err()
            || tray.set_icon_templated(Some(icon.clone())).is_err()
        {
            eprintln!("Could not update the Orbital tray status.");
        }
    })
}

pub fn remove_tray(app: &AppHandle) {
    app.remove_tray_by_id(TRAY);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn busy_lingers_after_both_sources_and_a_stale_timer_cannot_clear_new_work() {
        let mut status = BusyStatus::default();
        let start = Instant::now();
        assert!(status.update(true, false, start).is_none());
        assert!(status.visible);
        let first = status.update(false, false, start).unwrap();
        assert_eq!(first - start, Duration::from_millis(1500));
        assert!(
            status
                .update(true, false, start + Duration::from_secs(1))
                .is_none()
        );
        let last = status
            .update(false, false, start + Duration::from_secs(1))
            .unwrap();
        assert!(status.update(false, false, first).is_none());
        assert!(status.visible);
        status.update(false, false, last);
        assert!(!status.visible);
        assert!(status.update(false, true, last).is_some());
        assert!(status.visible);
    }

    #[test]
    fn project_label_uses_only_the_folder_name() {
        assert_eq!(
            project_label(Some(Path::new("/private/projects/My Film"))).as_deref(),
            Some("Project: My Film")
        );
        assert!(project_label(None).is_none());
    }
}
