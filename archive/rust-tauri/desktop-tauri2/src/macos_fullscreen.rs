use std::{
    cell::RefCell,
    collections::HashMap,
    ptr::NonNull,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use block2::RcBlock;
use objc2::{
    ClassType, MainThreadMarker, Message, msg_send,
    rc::{Retained, Weak},
    runtime::{AnyClass, AnyObject, ProtocolObject},
    sel,
};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSBorderType, NSBox, NSBoxType, NSColor, NSEvent, NSEventMask,
    NSEventModifierFlags, NSEventType, NSTitlePosition, NSVisualEffectBlendingMode,
    NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView, NSWindow, NSWindowButton,
    NSWindowDidBecomeKeyNotification, NSWindowDidEnterFullScreenNotification,
    NSWindowDidExitFullScreenNotification, NSWindowDidResignKeyNotification, NSWindowOrderingMode,
    NSWindowStyleMask,
};
use objc2_foundation::{
    NSArray, NSError, NSNotification, NSNotificationCenter, NSNumber, NSObjectProtocol, NSPoint,
    NSRect, NSString, ns_string,
};
use objc2_web_kit::WKWebView;
use serde_json::{Value, json};
use tauri::{Emitter, Manager, WebviewWindow, WindowEvent};

const TITLE_STRIP: f64 = 40.0;
const CORNER_RADIUS: f64 = 18.0;

pub(crate) const INIT_SCRIPT: &str = r#"
window.__orbitalWindowUi = true;
document.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    /* Existing Electron drag strips describe geometry but must pass through clicks in WebKit. */
    style.textContent = 'div.top-0.h-10.z-20:empty:is([style*="-webkit-app-region:drag"], [style*="-webkit-app-region: drag"]) { pointer-events: none }';
    document.head.append(style);
}, { once: true });
"#;

const HIT_TEST: &str = r#"
    if (window !== window.top || !document.hasFocus()) return false;
    const target = document.elementFromPoint(x, y);
    if (!target) return false;
    for (let node = target; node; node = node.parentElement) {
        if (node.matches('a, button, input, select, textarea, label, summary, iframe, canvas, video, audio, [role]:not([role="presentation"], [role="none"]), [tabindex], [draggable="true"], [inert]')
            || node.isContentEditable
            || /-webkit-app-region\s*:\s*no-drag/.test(node.getAttribute("style") || "")
            || node.className?.toString().includes("-webkit-app-region:no-drag")
            || getComputedStyle(node).getPropertyValue("-webkit-app-region") === "no-drag") return false;
    }
    const cursor = getComputedStyle(target).cursor;
    if (cursor !== "auto" && cursor !== "default") return false;
    return [...document.querySelectorAll('div.top-0.h-10.z-20:empty:is([style*="-webkit-app-region:drag"], [style*="-webkit-app-region: drag"])')].some(strip => {
        const rect = strip.getBoundingClientRect();
        return strip.parentElement.contains(target)
            && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
    });
"#;

#[derive(Default)]
pub(crate) struct DragGeneration(AtomicU64);

impl DragGeneration {
    pub(crate) fn invalidate(&self) -> u64 {
        self.0.fetch_add(1, Ordering::Relaxed).wrapping_add(1)
    }

    fn consume(&self, press: u64) -> bool {
        self.0
            .compare_exchange(
                press,
                press.wrapping_add(1),
                Ordering::Relaxed,
                Ordering::Relaxed,
            )
            .is_ok()
    }
}

struct Observers {
    notifications: [Retained<ProtocolObject<dyn NSObjectProtocol>>; 4],
    mouse: Option<Retained<AnyObject>>,
}

impl Drop for Observers {
    fn drop(&mut self) {
        let center = NSNotificationCenter::defaultCenter();
        for token in &self.notifications {
            // SAFETY: These are the observer tokens returned by this center.
            unsafe { center.removeObserver(token.as_ref()) };
        }
        if let Some(mouse) = &self.mouse {
            // SAFETY: The local event monitor was registered on this thread.
            unsafe { NSEvent::removeMonitor(mouse) };
        }
    }
}

thread_local! {
    // AppKit tokens stay on the main thread. The Tauri listener only carries the window key.
    static OBSERVERS: RefCell<HashMap<usize, Observers>> = RefCell::new(HashMap::new());
}

/// Install once after building the webview window in the setup hook.
pub(crate) fn install(window: &WebviewWindow, drag: Arc<DragGeneration>) -> tauri::Result<()> {
    let main = MainThreadMarker::new()
        .ok_or_else(|| std::io::Error::other("Window chrome requires the main thread"))?;
    let raw = window.ns_window()?.cast::<NSWindow>();
    let key = raw.addr();
    if OBSERVERS.with(|observers| observers.borrow().contains_key(&key)) {
        return Ok(());
    }
    // SAFETY: Tauri supplies this NSWindow pointer and the window is live on this thread.
    let native = unsafe { raw.as_ref() }.ok_or(tauri::Error::InvalidWindowHandle)?;
    let content = native
        .contentView()
        .ok_or(tauri::Error::InvalidWindowHandle)?;
    native.setOpaque(false);
    native.setBackgroundColor(Some(&NSColor::clearColor()));
    let effect = NSVisualEffectView::initWithFrame(main.alloc(), content.bounds());
    effect.setMaterial(NSVisualEffectMaterial::Sidebar);
    effect.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
    effect.setState(NSVisualEffectState::Active);
    let tint = NSBox::initWithFrame(main.alloc(), content.bounds());
    tint.setBoxType(NSBoxType::Custom);
    #[allow(deprecated)]
    tint.setBorderType(NSBorderType::NoBorder);
    tint.setTitlePosition(NSTitlePosition::NoTitle);
    tint.setTransparent(false);
    tint.setFillColor(&NSColor::colorWithSRGBRed_green_blue_alpha(
        0.07, 0.07, 0.07, 0.9,
    ));
    for view in [tint.as_super(), effect.as_super()] {
        view.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        view.setWantsLayer(true);
        content.addSubview_positioned_relativeTo(view, NSWindowOrderingMode::Below, None);
    }

    let state = Arc::new(AtomicBool::new(
        native.styleMask().contains(NSWindowStyleMask::FullScreen),
    ));
    update_chrome(native, &effect, state.load(Ordering::Relaxed));
    let center = NSNotificationCenter::defaultCenter();
    // SAFETY: AppKit exports these notification names as static NSStrings.
    let transitions = unsafe {
        [
            (NSWindowDidEnterFullScreenNotification, Some(true)),
            (NSWindowDidExitFullScreenNotification, Some(false)),
            (NSWindowDidBecomeKeyNotification, None),
            (NSWindowDidResignKeyNotification, None),
        ]
    };
    let tokens = transitions.map(|(name, fullscreen)| {
        let state = Arc::clone(&state);
        let app = window.app_handle().clone();
        let label = window.label().to_owned();
        let drag = drag.clone();
        let effect = Weak::new(&*effect);
        let weak_window = Weak::new(native);
        let callback = RcBlock::new(move |_: NonNull<NSNotification>| {
            drag.invalidate();
            if let (Some(native), Some(effect)) = (weak_window.load(), effect.load()) {
                update_chrome(
                    &native,
                    &effect,
                    fullscreen.unwrap_or_else(|| state.load(Ordering::Relaxed)),
                );
            }
            let Some(fullscreen) = fullscreen else { return };
            if !fullscreen
                && let Some(window) = app.get_webview_window(&label)
                && crate::window_ui::fullscreen_exited(&window).is_err()
            {
                eprintln!("Could not hide the Orbital window after leaving fullscreen.");
            }
            if let Some(payload) = transition_payload(&state, fullscreen)
                && app.emit_to(label.as_str(), "main:event", payload).is_err()
            {
                eprintln!("Could not emit the fullscreen state change.");
            }
        });
        // SAFETY: These notifications are delivered by this NSWindow on the main thread.
        unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(name),
                Some(native.as_ref()),
                None,
                &callback,
            )
        }
    });
    OBSERVERS.with(|observers| {
        observers.borrow_mut().insert(
            key,
            Observers {
                notifications: tokens,
                mouse: None,
            },
        );
    });
    let mouse_drag = drag.clone();
    window.with_webview(move |platform| {
        let Some(main) = MainThreadMarker::new() else {
            return;
        };
        // SAFETY: Tauri supplies a live WKWebView on the main thread.
        let webview = unsafe { &*platform.inner().cast::<WKWebView>() };
        let monitor = mouse_monitor(main, webview, mouse_drag);
        if monitor.is_none() {
            eprintln!("Could not install Orbital titlebar dragging.");
        }
        OBSERVERS.with(|observers| {
            if let Some(observers) = observers.borrow_mut().get_mut(&key) {
                observers.mouse = monitor;
            } else if let Some(monitor) = monitor {
                // SAFETY: The window closed before the monitor could be adopted.
                unsafe { NSEvent::removeMonitor(&monitor) };
            }
        });
    })?;
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
        ) {
            drag.invalidate();
        }
        if matches!(event, WindowEvent::Destroyed) {
            let observers = OBSERVERS.with(|observers| observers.borrow_mut().remove(&key));
            drop(observers);
        }
    });
    Ok(())
}

fn corner_style(fullscreen: bool) -> (f64, bool) {
    if fullscreen {
        (0.0, false)
    } else {
        (CORNER_RADIUS, true)
    }
}

fn update_chrome(window: &NSWindow, effect: &NSVisualEffectView, fullscreen: bool) {
    let (radius, clips) = corner_style(fullscreen);
    if let Some(content) = window.contentView() {
        content.setWantsLayer(true);
        if let Some(layer) = content.layer() {
            layer.setCornerRadius(radius);
            layer.setMasksToBounds(clips);
        }
    }
    if let Some(layer) = effect.layer() {
        layer.setCornerRadius(radius);
        layer.setMasksToBounds(clips);
        tune_blur(layer.as_ref());
    }
    window.invalidateShadow();
}

fn object_layers(layer: &AnyObject) -> Option<Retained<NSArray<AnyObject>>> {
    // SAFETY: The receiver is a CALayer or subclass and returns its layer list.
    unsafe { msg_send![layer, sublayers] }
}

fn backdrop_layer(layer: &AnyObject, class: &AnyClass) -> Option<Retained<AnyObject>> {
    if layer.class() == class {
        return Some(layer.retain());
    }
    object_layers(layer)?
        .iter()
        .find_map(|layer| backdrop_layer(&layer, class))
}

fn tune_blur(layer: &AnyObject) -> Option<()> {
    // shortcut: AppKit owns the material recipe, fall back to Sidebar if its blur layer is unavailable.
    let backdrop = backdrop_layer(layer, AnyClass::get(c"CABackdropLayer")?)?;
    let filter_class = AnyClass::get(c"CAFilter")?;
    if !filter_class.metaclass().responds_to(sel!(filterWithType:)) {
        return None;
    }
    // SAFETY: All selectors are on Core Animation layers or the available CAFilter class.
    unsafe {
        let filter: Option<Retained<AnyObject>> =
            msg_send![filter_class, filterWithType: ns_string!("gaussianBlur")];
        let filter = filter?;
        let _: () = msg_send![&filter, setValue: &*NSNumber::numberWithDouble(80.0), forKey: ns_string!("inputRadius")];
        let _: () = msg_send![&filter, setValue: &*NSNumber::numberWithBool(true), forKey: ns_string!("inputNormalizeEdges")];
        let _: () = msg_send![&backdrop, setFilters: &*NSArray::from_slice(&[&*filter])];
        if !std::ptr::eq(&*backdrop, layer) {
            let parent: Option<Retained<AnyObject>> = msg_send![&backdrop, superlayer];
            let parent = parent?;
            for sibling in object_layers(&parent)?.iter() {
                if !std::ptr::eq(&*sibling, &*backdrop) {
                    let _: () = msg_send![&*sibling, setHidden: true];
                }
            }
        }
    }
    Some(())
}

fn contains(bounds: NSRect, point: NSPoint) -> bool {
    point.x >= bounds.origin.x
        && point.x < bounds.origin.x + bounds.size.width
        && point.y >= bounds.origin.y
        && point.y < bounds.origin.y + bounds.size.height
}

fn eligible_press(modifiers: NSEventModifierFlags, buttons: usize) -> bool {
    let modified = modifiers.intersects(
        NSEventModifierFlags::CapsLock
            | NSEventModifierFlags::Shift
            | NSEventModifierFlags::Control
            | NSEventModifierFlags::Option
            | NSEventModifierFlags::Command
            | NSEventModifierFlags::Function,
    );
    !modified && buttons == 1
}

fn title_strip_position(x: f64, y: f64, width: f64, zoom: f64) -> Option<(f64, f64)> {
    if !zoom.is_finite() || zoom <= 0.0 || !(0.0..width).contains(&x) {
        return None;
    }
    let (x, y) = (x / zoom, y / zoom);
    (x.is_finite() && (0.0..TITLE_STRIP).contains(&y)).then_some((x, y))
}

fn can_drag(window: &NSWindow, webview: &WKWebView) -> bool {
    // SAFETY: Only the main-thread monitor and WebKit reply call this.
    let loading = unsafe { webview.isLoading() };
    !loading
        && window.isKeyWindow()
        && !window.styleMask().contains(NSWindowStyleMask::FullScreen)
        && webview
            .window()
            .is_some_and(|owner| std::ptr::eq(&*owner, window))
}

fn mouse_monitor(
    main: MainThreadMarker,
    webview: &WKWebView,
    drag: Arc<DragGeneration>,
) -> Option<Retained<AnyObject>> {
    let webview = Weak::new(webview);
    let callback = RcBlock::new(move |event: NonNull<NSEvent>| {
        let press = drag.invalidate();
        // SAFETY: AppKit supplies a live NSEvent to this main-thread local monitor.
        let event = unsafe { event.as_ref() };
        let original = event as *const NSEvent as *mut NSEvent;
        if event.r#type() != NSEventType::LeftMouseDown {
            return original;
        }
        let Some(window) = event.window(main) else {
            return original;
        };
        let Some(webview) = webview.load() else {
            return original;
        };
        if !eligible_press(event.modifierFlags(), NSEvent::pressedMouseButtons())
            || !can_drag(&window, &webview)
        {
            return original;
        }
        let point = event.locationInWindow();
        let local = webview.convertPoint_fromView(point, None);
        let bounds = webview.bounds();
        let x = local.x - bounds.origin.x;
        let y = if webview.isFlipped() {
            local.y - bounds.origin.y
        } else {
            bounds.origin.y + bounds.size.height - local.y
        };
        if [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ]
        .iter()
        .any(|button| {
            window.standardWindowButton(*button).is_some_and(|button| {
                !button.isHiddenOrHasHiddenAncestor()
                    && contains(button.bounds(), button.convertPoint_fromView(point, None))
            })
        }) {
            return original;
        }
        // SAFETY: The monitor is on the main thread and holds the live WKWebView.
        let zoom = unsafe { webview.pageZoom() };
        let Some((x, y)) = title_strip_position(x, y, bounds.size.width, zoom) else {
            return original;
        };
        let event = event.retain();
        let window = Weak::new(&*window);
        let weak_webview = Weak::new(&*webview);
        let drag = drag.clone();
        let script = NSString::from_str(&format!("((x,y) => {{ {HIT_TEST} }})({x},{y})"));
        let reply = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
            // SAFETY: WebKit invokes this block on the main thread with a live result or nil.
            let allowed = error.is_null()
                && unsafe { value.as_ref() }
                    .and_then(AnyObject::downcast_ref::<NSNumber>)
                    .is_some_and(NSNumber::boolValue);
            if allowed
                && NSEvent::pressedMouseButtons() == 1
                && let (Some(window), Some(webview)) = (window.load(), weak_webview.load())
                && can_drag(&window, &webview)
                // SAFETY: The reply runs on the main thread with a live WKWebView.
                && unsafe { webview.pageZoom() } == zoom
                && drag.consume(press)
            {
                window.performWindowDragWithEvent(&event);
            }
        });
        // SAFETY: The window's WebKit view and its reply block are main-thread only.
        unsafe { webview.evaluateJavaScript_completionHandler(&script, Some(&reply)) };
        original
    });
    // SAFETY: The monitor returns the original live event and does not intercept web events.
    unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::LeftMouseDown
                | NSEventMask::LeftMouseUp
                | NSEventMask::RightMouseDown
                | NSEventMask::OtherMouseDown,
            &callback,
        )
    }
}

fn transition_payload(state: &AtomicBool, fullscreen: bool) -> Option<Value> {
    (state.swap(fullscreen, Ordering::Relaxed) != fullscreen).then(|| {
        json!({
            "channel": "window:fullscreen-change",
            "data": { "fullscreen": fullscreen },
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fullscreen_removes_and_restores_corner_radius_and_clipping() {
        assert_eq!(
            [false, true, false].map(corner_style),
            [(18.0, true), (0.0, false), (18.0, true)]
        );
    }

    #[test]
    fn emits_once_per_fullscreen_transition() {
        let state = AtomicBool::new(false);
        assert_eq!(transition_payload(&state, false), None);
        for fullscreen in [true, false, true] {
            assert_eq!(
                transition_payload(&state, fullscreen),
                Some(json!({
                    "channel": "window:fullscreen-change",
                    "data": { "fullscreen": fullscreen },
                }))
            );
            assert_eq!(transition_payload(&state, fullscreen), None);
        }
    }

    #[test]
    fn drag_requires_an_unmodified_primary_press() {
        let plain = NSEventModifierFlags::empty();
        assert!(eligible_press(plain, 1));
        assert!(!eligible_press(plain, 2));
        assert!(!eligible_press(plain, 3));
        assert!(!eligible_press(NSEventModifierFlags::Command, 1));
    }

    #[test]
    fn drag_maps_button_and_empty_strip_positions_at_default_and_120_percent_zoom() {
        let hit_button = |(x, y)| (80.0..100.0).contains(&x) && (30.0..38.0).contains(&y);
        for (zoom, button, empty, below) in [
            (1.0, (90.0, 35.0), (110.0, 39.0), 40.0),
            (1.2, (108.0, 42.0), (132.0, 46.8), 48.0),
        ] {
            assert!(hit_button(
                title_strip_position(button.0, button.1, 200.0, zoom).unwrap()
            ));
            assert!(!hit_button(
                title_strip_position(empty.0, empty.1, 200.0, zoom).unwrap()
            ));
            assert_eq!(title_strip_position(empty.0, below, 200.0, zoom), None);
        }
    }

    #[test]
    fn drag_rejects_invalid_zoom_and_positions() {
        for zoom in [0.0, -1.0, f64::NAN, f64::INFINITY, f64::MIN_POSITIVE] {
            assert_eq!(title_strip_position(42.0, 10.0, 200.0, zoom), None);
        }
        assert_eq!(title_strip_position(-1.0, 10.0, 200.0, 1.0), None);
        assert_eq!(title_strip_position(200.0, 10.0, 200.0, 1.0), None);
        assert_eq!(title_strip_position(42.0, 33.0, 200.0, 0.8), None);
    }

    #[test]
    fn drag_replies_expire_on_release_or_replacement_and_are_consumed_once() {
        let drag = DragGeneration::default();
        let released = drag.invalidate();
        drag.invalidate();
        assert!(!drag.consume(released));

        let old = drag.invalidate();
        let current = drag.invalidate();
        assert!(!drag.consume(old));
        assert!(drag.consume(current));
        assert!(!drag.consume(current));
    }
}
