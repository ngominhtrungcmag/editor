use super::{Error, Policy, Readiness, Transport, Updater, loopback::Loopback};
use semver::Version;
use std::{fs::File, io, path::PathBuf, sync::Arc};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

type Installer = fn(&mut File, &std::path::Path) -> io::Result<()>;

pub(super) struct LocalChannel {
    pub(super) port: u16,
    pub(super) key: [u8; 32],
    pub(super) staging: PathBuf,
    pub(super) installer: Installer,
}

#[derive(Clone, Default)]
pub struct Lifecycle {
    updater: Arc<Updater>,
    channel: Option<Arc<LocalChannel>>,
}

impl Lifecycle {
    #[cfg(any(test, feature = "updater-fixture"))]
    pub(super) fn local(channel: LocalChannel) -> Self {
        Self {
            updater: Arc::new(Updater::enabled()),
            channel: Some(Arc::new(channel)),
        }
    }

    pub fn initialize(self, app: &AppHandle) {
        app.manage(self.clone());
        self.start(app);
    }

    fn start(&self, app: &AppHandle) {
        let Some(channel) = self.channel.clone() else {
            return;
        };
        let lifecycle = self.clone();
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let transport = Loopback(channel.port);
            for _ in 0..super::ATTEMPTS {
                match lifecycle.check(&transport, app.package_info().version.clone()) {
                    Ok(()) => {
                        let handle = app.clone();
                        let _ = app.run_on_main_thread(move || refresh(&handle));
                        break;
                    }
                    Err(Error::Io(_) | Error::Timeout | Error::Http | Error::PayloadSize) => {}
                    Err(_) => break,
                }
            }
        });
    }

    pub(super) fn check(&self, transport: &impl Transport, current: Version) -> Result<(), Error> {
        let channel = self.channel.as_ref().ok_or(Error::Disabled)?;
        let policy = Policy {
            current,
            os: std::env::consts::OS,
            arch: std::env::consts::ARCH,
            channel: "local",
            key: &channel.key,
            staging: &channel.staging,
        };
        let url = format!("http://127.0.0.1:{}/manifest", channel.port);
        self.updater.check(transport, &url, &policy)
    }

    pub(super) fn offer(&self, readiness: Readiness) -> Option<Version> {
        self.updater.offer(readiness)
    }

    pub(super) fn install(&self, readiness: Readiness) -> Result<(), Error> {
        let channel = self.channel.as_ref().ok_or(Error::Disabled)?;
        self.updater.install(readiness, |file| {
            (channel.installer)(file, &channel.staging)
        })
    }

    pub fn stop(&self) {
        self.updater.stop();
    }
}

#[cfg(feature = "updater-fixture")]
mod fixture;
#[cfg(feature = "updater-fixture")]
pub use fixture::Fixture;

fn readiness(window: &WebviewWindow, worker_idle: bool) -> Readiness {
    let host = window.state::<crate::bridge::Host>();
    Readiness {
        visible: window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true),
        renderer_busy: crate::window_ui::renderer_busy(window),
        ai_busy: host.ai_busy(),
        exporting: host.exporting(),
        pending_writes: !worker_idle || host.update_writes_pending(),
    }
}

pub fn refresh(app: &AppHandle) {
    let Some(lifecycle) = app.try_state::<Lifecycle>() else {
        return;
    };
    if lifecycle.channel.is_none() {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let lifecycle = lifecycle.inner().clone();
    let idle = window
        .state::<crate::bridge::Host>()
        .try_update_idle()
        .is_some();
    let Some(version) = lifecycle.offer(readiness(&window, idle)) else {
        return;
    };
    let target = window.clone();
    window
        .dialog()
        .message(format!("Version {version} is ready to install."))
        .title("Update available")
        .parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Install".into(),
            "Later".into(),
        ))
        .show(move |accepted| {
            if accepted {
                let handle = target.app_handle().clone();
                let _ = handle.run_on_main_thread(move || {
                    let host = target.state::<crate::bridge::Host>();
                    let idle = host.try_update_idle();
                    if let Err(error) = lifecycle.install(readiness(&target, idle.is_some()))
                        && !matches!(error, Error::Busy)
                    {
                        target
                            .dialog()
                            .message("The verified update is unavailable.")
                            .show(|_| {});
                    }
                });
            } else {
                lifecycle.updater.defer();
            }
        });
}
