use rustix::fs::{self as at, AtFlags, FileType, Mode, OFlags, Stat};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::fd::{AsRawFd, OwnedFd},
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub(super) const LIMIT: usize = 2 * 1024 * 1024;
const DIR: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const READ: OFlags = OFlags::RDONLY
    .union(OFlags::NONBLOCK)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

pub(super) fn directory(path: &Path) -> io::Result<OwnedFd> {
    open_directory(path, false)
}

pub(super) fn ensure_directory(path: &Path) -> io::Result<OwnedFd> {
    open_directory(path, true)
}

fn open_directory(path: &Path, create: bool) -> io::Result<OwnedFd> {
    use std::path::Component;
    if !path.is_absolute() {
        return Err(io::Error::other("Unsafe settings directory"));
    }
    let mut fd = at::open("/", DIR, Mode::empty())?;
    for component in path.components().skip(1) {
        let Component::Normal(name) = component else {
            return Err(io::Error::other("Unsafe settings directory"));
        };
        if create {
            match at::mkdirat(&fd, name, Mode::from_bits_truncate(0o777)) {
                Ok(()) | Err(rustix::io::Errno::EXIST) => {}
                Err(error) => return Err(error.into()),
            }
        }
        fd = at::openat(&fd, name, DIR, Mode::empty())?;
    }
    if fs::canonicalize(path)? != path {
        return Err(io::Error::other("Noncanonical settings directory"));
    }
    Ok(fd)
}

pub(super) fn same_node(left: &Stat, right: &Stat) -> bool {
    left.st_dev == right.st_dev && left.st_ino == right.st_ino
}

fn same_file(left: &Stat, right: &Stat, displaced: bool) -> bool {
    same_node(left, right)
        && left.st_mode == right.st_mode
        && left.st_uid == right.st_uid
        && left.st_gid == right.st_gid
        && left.st_size == right.st_size
        && left.st_nlink == right.st_nlink
        && left.st_mtime == right.st_mtime
        && left.st_mtime_nsec == right.st_mtime_nsec
        && (displaced
            || (left.st_ctime == right.st_ctime && left.st_ctime_nsec == right.st_ctime_nsec))
}

fn plain(fd: &OwnedFd) -> bool {
    unsafe extern "C" {
        fn acl_get_fd_np(fd: libc::c_int, kind: libc::c_int) -> *mut libc::c_void;
        fn acl_free(acl: *mut libc::c_void) -> libc::c_int;
    }
    let fd = fd.as_raw_fd();
    let acl = unsafe { acl_get_fd_np(fd, 0x100) };
    if !acl.is_null() {
        unsafe { acl_free(acl) };
        return false;
    }
    if io::Error::last_os_error().raw_os_error() != Some(libc::ENOENT) {
        return false;
    }
    const PROVENANCE: &[u8] = b"com.apple.provenance\0";
    let mut names = [0; PROVENANCE.len() + 1];
    let len = unsafe {
        libc::flistxattr(
            fd,
            names.as_mut_ptr().cast(),
            names.len(),
            libc::XATTR_SHOWCOMPRESSION,
        )
    };
    len == 0 || (len == PROVENANCE.len() as isize && names.starts_with(PROVENANCE))
}

pub(super) fn private(fd: &OwnedFd, mode: u32) -> io::Result<bool> {
    let stat = at::fstat(fd)?;
    Ok(stat.st_uid == unsafe { libc::geteuid() }
        && u32::from(stat.st_mode & 0o777) == mode
        && plain(fd))
}

struct Snapshot {
    stat: Stat,
    data: Vec<u8>,
}

fn snapshot(
    parent: &OwnedFd,
    name: &Path,
    link: bool,
    check_metadata: bool,
) -> io::Result<Option<Snapshot>> {
    let stat = match at::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(stat) => stat,
        Err(rustix::io::Errno::NOENT) => return Ok(None),
        Err(err) => return Err(err.into()),
    };
    let data = if link && FileType::from_raw_mode(stat.st_mode) == FileType::Symlink {
        at::readlinkat(parent, name, Vec::new())?.into_bytes()
    } else if !link
        && FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile
        && stat.st_nlink == 1
        && stat.st_size >= 0
        && stat.st_size <= LIMIT as i64
    {
        let fd = at::openat(parent, name, READ, Mode::empty())?;
        if !same_file(&stat, &at::fstat(&fd)?, false) || (check_metadata && !plain(&fd)) {
            return Err(io::Error::other(
                "Settings metadata changed or cannot be preserved",
            ));
        }
        let mut data = Vec::new();
        File::from(fd)
            .take(stat.st_size as u64 + 1)
            .read_to_end(&mut data)?;
        if data.len() != stat.st_size as usize {
            return Err(io::Error::other("Settings length changed"));
        }
        data
    } else {
        return Err(io::Error::other("Invalid settings file"));
    };
    if !same_file(
        &stat,
        &at::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)?,
        false,
    ) {
        return Err(io::Error::other("Settings file changed"));
    }
    Ok(Some(Snapshot { stat, data }))
}

pub(super) fn read(path: &Path) -> io::Result<Option<String>> {
    let parent = match directory(path.parent().unwrap()) {
        Ok(fd) => fd,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    snapshot(&parent, Path::new(path.file_name().unwrap()), false, false)?
        .map(|entry| String::from_utf8(entry.data).map_err(io::Error::other))
        .transpose()
}

#[derive(Debug)]
pub(super) struct Conflict(pub(super) PathBuf);

impl std::fmt::Display for Conflict {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0.display())
    }
}

impl std::error::Error for Conflict {}

fn exchange(from: &OwnedFd, to: &OwnedFd, name: &Path, replace: bool) -> io::Result<()> {
    let name = std::ffi::CString::new(name.as_os_str().as_encoded_bytes())?;
    let flags = if replace {
        libc::RENAME_SWAP
    } else {
        libc::RENAME_EXCL
    };
    let result = unsafe {
        libc::renameatx_np(
            from.as_raw_fd(),
            name.as_ptr(),
            to.as_raw_fd(),
            name.as_ptr(),
            flags,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

pub(super) fn edit(
    path: &Path,
    link: bool,
    compute: impl FnOnce(Option<&str>) -> io::Result<Option<String>>,
    before_swap: impl FnOnce() -> io::Result<()>,
) -> io::Result<bool> {
    edit_inner(path, link, compute, before_swap, || {})
}

fn edit_inner(
    path: &Path,
    link: bool,
    compute: impl FnOnce(Option<&str>) -> io::Result<Option<String>>,
    before_swap: impl FnOnce() -> io::Result<()>,
    after_check: impl FnOnce(),
) -> io::Result<bool> {
    let parent_path = path.parent().unwrap();
    let parent = directory(parent_path)?;
    let parent_stat = at::fstat(&parent)?;
    let name = Path::new(path.file_name().unwrap());
    let before = snapshot(&parent, name, link, false)?;
    let text = before
        .as_ref()
        .map(|file| std::str::from_utf8(&file.data))
        .transpose()
        .map_err(io::Error::other)?;
    let Some(next) = compute(text)? else {
        return Ok(false);
    };
    if text == Some(&next) {
        return Ok(false);
    }
    let matches = |candidate: Option<Snapshot>, displaced| match (&before, candidate) {
        (None, None) => true,
        (Some(before), Some(candidate)) => {
            before.data == candidate.data && same_file(&before.stat, &candidate.stat, displaced)
        }
        _ => false,
    };
    if !matches(snapshot(&parent, name, link, true)?, false) {
        return Err(io::Error::other("Settings file changed"));
    }

    let scratch_name = format!(".orbital-repair-{}", Uuid::new_v4());
    at::mkdirat(
        &parent,
        scratch_name.as_str(),
        Mode::from_bits_truncate(0o700),
    )?;
    let scratch = at::openat(&parent, scratch_name.as_str(), DIR, Mode::empty())?;
    let scratch_stat = at::fstat(&scratch)?;
    let mut cleanup = None;
    let mut retain = false;
    let result = (|| {
        if !private(&scratch, 0o700)? {
            return Err(io::Error::other("Unsafe settings staging directory"));
        }
        if link {
            at::symlinkat(next.as_str(), &scratch, name)?;
            cleanup = Some(at::statat(&scratch, name, AtFlags::SYMLINK_NOFOLLOW)?);
        } else {
            let fd = at::openat(
                &scratch,
                name,
                OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                Mode::from_bits_truncate(0o600),
            )?;
            cleanup = Some(at::fstat(&fd)?);
            let mut file = File::from(fd.try_clone()?);
            file.write_all(next.as_bytes())?;
            if let Some(before) = &before {
                if before.stat.st_mode & 0o7000 != 0 {
                    return Err(io::Error::other("Settings mode cannot be preserved"));
                }
                let info = at::fstat(&fd)?;
                if info.st_uid != before.stat.st_uid || info.st_gid != before.stat.st_gid {
                    return Err(io::Error::other("Settings ownership cannot be preserved"));
                }
                at::fchmod(&fd, Mode::from_bits_truncate(before.stat.st_mode & 0o777))?;
            }
            file.sync_all()?;
        }
        let staged = snapshot(&scratch, name, link, true)?
            .ok_or_else(|| io::Error::other("Settings stage disappeared"))?;
        before_swap()?;
        if !same_node(&parent_stat, &at::fstat(directory(parent_path)?)?)
            || !matches(snapshot(&parent, name, link, true)?, false)
            || !snapshot(&scratch, name, link, true)?.is_some_and(|current| {
                same_file(&staged.stat, &current.stat, false) && current.data == next.as_bytes()
            })
        {
            return Err(io::Error::other("Settings changed before publication"));
        }
        after_check();
        exchange(&scratch, &parent, name, before.is_some())?;
        cleanup = before.as_ref().map(|file| file.stat);
        if before.is_some()
            && !snapshot(&scratch, name, link, true).is_ok_and(|candidate| matches(candidate, true))
        {
            retain = true;
            return Err(io::Error::other(Conflict(PathBuf::from(&scratch_name))));
        }
        at::fsync(&parent)?;
        Ok(true)
    })();
    if !retain
        && at::statat(&parent, scratch_name.as_str(), AtFlags::SYMLINK_NOFOLLOW)
            .is_ok_and(|stat| same_node(&scratch_stat, &stat))
    {
        if cleanup.is_some_and(|expected| {
            at::statat(&scratch, name, AtFlags::SYMLINK_NOFOLLOW)
                .is_ok_and(|stat| same_node(&expected, &stat))
        }) {
            let _ = at::unlinkat(&scratch, name, AtFlags::empty());
        }
        let _ = at::unlinkat(&parent, scratch_name.as_str(), AtFlags::REMOVEDIR);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_exchange_preserves_racing_migration_and_rollback_changes() {
        let scratch = tempfile::tempdir().unwrap();
        let home = scratch.path().canonicalize().unwrap();
        let path = home.join("config");
        for (before, after) in [("electron", "tauri"), ("tauri", "electron")] {
            fs::write(&path, before).unwrap();
            let err = edit_inner(
                &path,
                false,
                |text| {
                    assert_eq!(text, Some(before));
                    Ok(Some(after.into()))
                },
                || Ok(()),
                || fs::write(&path, "concurrent save").unwrap(),
            )
            .unwrap_err();
            let conflict = err.get_ref().unwrap().downcast_ref::<Conflict>().unwrap();
            assert_eq!(
                fs::read_to_string(home.join(&conflict.0).join("config")).unwrap(),
                "concurrent save"
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), after);
        }
    }

    #[test]
    fn atomic_edit_rejects_acl_xattr_symlink_and_hardlink() {
        let scratch = tempfile::tempdir().unwrap();
        let dir = scratch.path().canonicalize().unwrap();
        let path = dir.join("config");
        let edit = || edit(&path, false, |_| Ok(Some("updated".into())), || Ok(()));
        fs::write(&path, "original").unwrap();
        let file = File::open(&path).unwrap();
        at::fsetxattr(
            &file,
            "com.orbital.test-attribute",
            b"keep",
            at::XattrFlags::CREATE,
        )
        .unwrap();
        assert!(edit().is_err());
        at::fremovexattr(&file, "com.orbital.test-attribute").unwrap();
        let output = std::process::Command::new("/bin/chmod")
            .args(["+a", "everyone allow read"])
            .arg(&path)
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(edit().is_err());
        let output = std::process::Command::new("/bin/chmod")
            .arg("-N")
            .arg(&path)
            .output()
            .unwrap();
        assert!(output.status.success());
        let other = dir.join("other");
        fs::hard_link(&path, &other).unwrap();
        assert!(edit().is_err());
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(&other, &path).unwrap();
        assert!(edit().is_err());
        assert_eq!(fs::read_to_string(other).unwrap(), "original");
    }
}
