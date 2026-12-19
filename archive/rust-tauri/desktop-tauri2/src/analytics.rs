use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
};

const PREFERENCE: &str = "analytics-consent";

pub(crate) struct Consent {
    profile: PathBuf,
    enabled: bool,
    event: Option<&'static str>,
}

impl Consent {
    pub(crate) fn start(profile: PathBuf) -> Self {
        let enabled = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
            .open(profile.join(PREFERENCE))
            .and_then(|file| {
                if !file.metadata()?.is_file() {
                    return Ok(false);
                }
                let mut bytes = Vec::new();
                file.take(5).read_to_end(&mut bytes)?;
                Ok(bytes == b"true")
            })
            .unwrap_or(false);
        Self {
            profile,
            enabled,
            event: enabled.then_some("app_opened"),
        }
    }

    pub(crate) fn enabled(&self) -> bool {
        self.enabled
    }

    pub(crate) fn set(&mut self, enabled: bool) -> io::Result<()> {
        fs::create_dir_all(&self.profile)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.profile)?;
        file.write_all(if enabled { b"true" } else { b"false" })?;
        file.as_file().sync_all()?;
        file.persist(self.profile.join(PREFERENCE))?;
        self.enabled = enabled;
        if !enabled {
            let _ = self.event.take();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{ffi::CString, os::unix::fs::symlink, sync::mpsc, thread, time::Duration};

    #[test]
    fn fifo_and_symlink_preferences_fail_closed() -> io::Result<()> {
        let profile = tempfile::tempdir()?;
        let path = profile.path().join(PREFERENCE);
        let fifo = CString::new(path.as_os_str().as_encoded_bytes())?;
        // The CString keeps the path valid and NUL-terminated for mkfifo.
        if unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let (tx, rx) = mpsc::channel();
        let profile_path = profile.path().to_owned();
        thread::spawn(move || tx.send(Consent::start(profile_path)));
        let consent = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("starting with a FIFO and no writer must not block");
        assert!(!consent.enabled());
        assert_eq!(consent.event, None);

        fs::remove_file(&path)?;
        let target = profile.path().join("target");
        fs::write(&target, b"true")?;
        symlink(&target, &path)?;
        let consent = Consent::start(profile.path().to_owned());
        assert!(!consent.enabled());
        assert_eq!(consent.event, None);
        Ok(())
    }

    #[test]
    fn only_startup_consent_records_one_event_and_revocation_clears_it() -> io::Result<()> {
        let profile = tempfile::tempdir()?;
        let start = || Consent::start(profile.path().to_owned());
        let mut consent = start();
        assert!(!consent.enabled());
        assert_eq!(consent.event, None);
        consent.set(true)?;
        assert!(consent.enabled());
        assert_eq!(consent.event, None);

        let mut consent = start();
        assert!(consent.enabled());
        assert_eq!(consent.event, Some("app_opened"));
        consent.set(true)?;
        assert_eq!(consent.event, Some("app_opened"));
        consent.set(false)?;
        assert!(!consent.enabled());
        assert_eq!(consent.event, None);
        let restarted = start();
        assert!(!restarted.enabled());
        assert_eq!(restarted.event, None);
        consent.set(true)?;
        assert_eq!(consent.event, None);
        Ok(())
    }

    #[test]
    fn malformed_preferences_fail_closed_and_failed_saves_keep_state() -> io::Result<()> {
        let profile = tempfile::tempdir()?;
        let path = profile.path().join(PREFERENCE);
        for contents in ["", "TRUE", "\"true\"", "true\n", "1", "{\"enabled\":true}"] {
            fs::write(&path, contents)?;
            let consent = Consent::start(profile.path().to_owned());
            assert!(!consent.enabled());
            assert_eq!(consent.event, None);
        }
        fs::remove_file(&path)?;
        fs::create_dir(&path)?;
        let mut consent = Consent::start(profile.path().to_owned());
        assert!(consent.set(true).is_err());
        assert!(!consent.enabled());
        assert_eq!(consent.event, None);
        Ok(())
    }
}
