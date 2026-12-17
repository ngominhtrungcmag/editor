use super::{Lifecycle, LocalChannel};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

const IDENTIFIER: &str = "studio.diffusion.orbital.tauri2.updater-fixture";
const CSP: &str = "default-src 'none'; script-src 'self'; connect-src 'none'";
const RECEIPT: &[u8] = b"verified fixture update\n";

pub struct Fixture {
    pub(crate) profile: PathBuf,
    pub(crate) lifecycle: Lifecycle,
}

fn private(path: &Path) -> bool {
    path.canonicalize().is_ok_and(|canonical| canonical == path)
        && fs::symlink_metadata(path).is_ok_and(|info| {
            info.is_dir()
                && info.uid() == unsafe { libc::geteuid() }
                && info.mode() & 0o777 == 0o700
        })
}

impl Fixture {
    pub fn preflight(config: &tauri::Config) -> Result<Self, &'static str> {
        if config.identifier != IDENTIFIER
            || !matches!(&config.app.windows[..], [window] if window.label == "main" && window.incognito && !window.create)
            || config.build.dev_url.is_some()
            || config.bundle.active
            || config
                .app
                .security
                .csp
                .as_ref()
                .map(ToString::to_string)
                .as_deref()
                != Some(CSP)
            || config.bundle.macos.info_plist.is_some()
        {
            return Err("isolated bundle configuration required");
        }
        let root = env::var_os("ORBITAL_UPDATER_FIXTURE_ROOT")
            .map(PathBuf::from)
            .filter(|path| {
                path.parent() == Some(Path::new("/private/tmp"))
                    && path
                        .file_name()
                        .is_some_and(|name| name.to_string_lossy().starts_with("orbital-updater-"))
                    && private(path)
            })
            .ok_or("private fixture root required")?;
        for (variable, leaf) in [
            ("HOME", "home"),
            ("CFFIXED_USER_HOME", "home"),
            ("TMPDIR", "tmp"),
        ] {
            let directory = root.join(leaf);
            if env::var_os(variable).as_deref() != Some(directory.as_os_str())
                || !private(&directory)
            {
                return Err("isolated home and temporary directories required");
            }
        }
        let profile = root.join("profile");
        let staging = root.join("updates");
        if [&profile, &staging].into_iter().any(|path| {
            !private(path)
                || fs::read_dir(path).map_or(true, |mut entries| entries.next().is_some())
        }) {
            return Err("empty private profile and update directories required");
        }
        let port = env::var("ORBITAL_UPDATER_FIXTURE_PORT")
            .ok()
            .and_then(|value| value.parse::<u16>().ok())
            .filter(|port| *port >= 1024)
            .ok_or("fixture port required")?;
        let key = env::var("ORBITAL_UPDATER_FIXTURE_PUBLIC_KEY")
            .ok()
            .and_then(|value| STANDARD.decode(value).ok())
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or("fixture public key required")?;
        Ok(Self {
            profile,
            lifecycle: Lifecycle::local(LocalChannel {
                port,
                key,
                staging,
                installer: receipt,
            }),
        })
    }
}

fn receipt(_: &mut File, staging: &Path) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(staging.join("fixture-install.receipt"))?;
    file.write_all(RECEIPT)?;
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_only_creates_an_exclusive_receipt() {
        let staging = tempfile::tempdir().unwrap();
        let mut payload = tempfile::tempfile().unwrap();
        payload.write_all(b"never executed or copied").unwrap();
        receipt(&mut payload, staging.path()).unwrap();
        assert_eq!(
            fs::read(staging.path().join("fixture-install.receipt")).unwrap(),
            RECEIPT
        );
        assert_eq!(
            receipt(&mut payload, staging.path()).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(staging.path().read_dir().unwrap().count(), 1);
    }
}
