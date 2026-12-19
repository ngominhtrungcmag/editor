use rustix::fs::{self, AtFlags, Dir, Mode, OFlags};
use std::{
    ffi::{CStr, CString},
    fs::File,
    io::{self, Read, Write},
    os::fd::{AsFd, AsRawFd, OwnedFd},
    path::{Component, Path, PathBuf},
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

const DIR: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const READ: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::CLOEXEC);
const IMPORT_ATTRIBUTE: &str = "user.studio.diffusion.orbital.import";

pub fn mark_import(file: &File, name: &Path) -> Result<()> {
    fs::fsetxattr(
        file,
        IMPORT_ATTRIBUTE,
        name.as_os_str().as_encoded_bytes(),
        fs::XattrFlags::CREATE,
    )?;
    Ok(())
}

pub fn is_import(file: &File, name: &Path) -> Result<bool> {
    let mut value = [0; 255];
    match fs::fgetxattr(file, IMPORT_ATTRIBUTE, &mut value[..]) {
        Ok(size) => Ok(&value[..size] == name.as_os_str().as_encoded_bytes()),
        #[cfg(target_os = "macos")]
        Err(rustix::io::Errno::NOATTR) => Ok(false),
        #[cfg(target_os = "linux")]
        Err(rustix::io::Errno::NODATA) => Ok(false),
        Err(rustix::io::Errno::NOTSUP | rustix::io::Errno::RANGE) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

pub struct Folder(OwnedFd);

#[derive(Debug)]
pub struct UnsupportedExchange(pub PathBuf);

impl std::fmt::Display for UnsupportedExchange {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "The filesystem cannot exchange existing files atomically. Proposed bytes are preserved in {}.",
            self.0.display()
        )
    }
}

impl std::error::Error for UnsupportedExchange {}

pub fn checked_relative(path: &Path) -> Result<()> {
    if path.as_os_str().is_empty()
        || path.as_os_str().as_encoded_bytes().contains(&b'\\')
        || path
            .as_os_str()
            .as_encoded_bytes()
            .split(|byte| *byte == b'/')
            .any(|part| part.is_empty() || part == b"." || part == b".." || part.contains(&0))
        || path
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("Invalid project-relative path.".into());
    }
    Ok(())
}

impl Folder {
    pub fn open(path: &Path) -> Result<Self> {
        if !path.is_absolute() {
            return Err("Expected an absolute native path.".into());
        }
        let mut current = Self(fs::open("/", DIR, Mode::empty())?);
        for part in path.components().skip(1) {
            let Component::Normal(name) = part else {
                return Err("Invalid native path.".into());
            };
            current = current.child(Path::new(name))?;
        }
        Ok(current)
    }

    pub fn child(&self, path: &Path) -> Result<Self> {
        checked_relative(path)?;
        let mut current = self.0.as_fd().try_clone_to_owned()?;
        for name in path.iter() {
            current = fs::openat(current, name, DIR, Mode::empty())?;
        }
        Ok(Self(current))
    }

    fn parent<'a>(&self, path: &'a Path) -> Result<(Self, &'a Path)> {
        checked_relative(path)?;
        let parent = path.parent().filter(|path| !path.as_os_str().is_empty());
        let current = match parent {
            Some(parent) => self.child(parent)?,
            None => Self(self.0.as_fd().try_clone_to_owned()?),
        };
        Ok((current, Path::new(path.file_name().unwrap())))
    }

    pub fn names(&self) -> Result<Vec<String>> {
        let mut names = Vec::new();
        for entry in Dir::read_from(&self.0)? {
            let entry = entry?;
            let name = entry
                .file_name()
                .to_str()
                .map_err(|_| "Project filenames must be valid UTF-8.")?;
            if name != "." && name != ".." {
                if names.len() >= 4096 {
                    return Err("Project directory contains too many entries.".into());
                }
                names.push(name.to_owned());
            }
        }
        Ok(names)
    }

    pub fn metadata(&self, path: &Path) -> Result<Option<fs::Stat>> {
        let (parent, leaf) = self.parent(path)?;
        match fs::statat(&parent.0, leaf, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => Ok(Some(stat)),
            Err(rustix::io::Errno::NOENT) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn open_file(&self, path: &Path) -> Result<Option<File>> {
        let (parent, leaf) = self.parent(path)?;
        let fd = match fs::openat(&parent.0, leaf, READ, Mode::empty()) {
            Ok(fd) => fd,
            Err(rustix::io::Errno::NOENT) => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let stat = fs::fstat(&fd)?;
        if fs::FileType::from_raw_mode(stat.st_mode) != fs::FileType::RegularFile
            || stat.st_nlink != 1
        {
            return Err("Project files must be regular files with no links.".into());
        }
        Ok(Some(File::from(fd)))
    }

    pub fn read(&self, path: &Path, limit: usize) -> Result<Option<Vec<u8>>> {
        let Some(file) = self.open_file(path)? else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
        if bytes.len() > limit {
            return Err("Project file exceeds the supported size.".into());
        }
        Ok(Some(bytes))
    }

    pub fn make_child(&self, name: &Path) -> Result<Self> {
        let (parent, leaf) = self.parent(name)?;
        fs::mkdirat(&parent.0, leaf, Mode::from_bits_truncate(0o700))?;
        parent.child(leaf)
    }

    pub fn private_child(&self, name: &Path) -> Result<Self> {
        let folder = if self.metadata(name)?.is_some() {
            self.child(name)?
        } else {
            self.make_child(name)?
        };
        let stat = fs::fstat(&folder.0)?;
        if stat.st_mode & 0o777 != 0o700 || stat.st_uid != unsafe { libc::geteuid() } {
            return Err("Project trash must be private and owned by the current user.".into());
        }
        Ok(folder)
    }

    pub fn create(&self, path: &Path, content: &[u8]) -> Result<()> {
        let mut file = self.create_file(path)?;
        file.write_all(content)?;
        file.sync_all()?;
        Ok(())
    }

    pub fn create_file(&self, path: &Path) -> Result<File> {
        let (parent, leaf) = self.parent(path)?;
        let fd = fs::openat(
            &parent.0,
            leaf,
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::from_bits_truncate(0o600),
        )?;
        Ok(File::from(fd))
    }

    pub fn unlink_file(&self, path: &Path, file: &File) -> Result<()> {
        let Some(named) = self.metadata(path)? else {
            return Ok(());
        };
        let stat = fs::fstat(file)?;
        if stat.st_dev != named.st_dev || stat.st_ino != named.st_ino {
            return Err("Import staging file changed.".into());
        }
        let (parent, leaf) = self.parent(path)?;
        match fs::unlinkat(&parent.0, leaf, AtFlags::empty()) {
            Ok(()) | Err(rustix::io::Errno::NOENT) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn check_file(&self, path: &Path, file: &File, size: u64) -> Result<()> {
        let stat = fs::fstat(file)?;
        let named = self
            .metadata(path)?
            .ok_or("Import staging file disappeared.")?;
        if stat.st_dev != named.st_dev
            || stat.st_ino != named.st_ino
            || stat.st_nlink != 1
            || stat.st_size as u64 != size
        {
            return Err("Import staging file changed.".into());
        }
        Ok(())
    }

    pub fn copy_file(&self, name: &Path, target: &Self, media: bool) -> Result<()> {
        let Some(mut input) = self.open_file(name)? else {
            return Err("Project file disappeared during save.".into());
        };
        let fd = fs::openat(
            &target.0,
            name,
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::from_bits_truncate(0o600),
        )?;
        let mut file = File::from(fd);
        io::copy(&mut input, &mut file)?;
        if media && is_import(&input, name)? {
            mark_import(&file, name)?;
        }
        file.sync_all()?;
        Ok(())
    }

    pub fn check_media(&self, name: &Path, baseline: &fs::Stat) -> Result<()> {
        let named = self.metadata(name)?.ok_or("Imported media disappeared.")?;
        if named.st_dev != baseline.st_dev
            || named.st_ino != baseline.st_ino
            || fs::FileType::from_raw_mode(named.st_mode) != fs::FileType::RegularFile
            || named.st_nlink != 1
            || named.st_size != baseline.st_size
            || named.st_mtime != baseline.st_mtime
            || named.st_mtime_nsec != baseline.st_mtime_nsec
        {
            return Err("Imported media changed on disk.".into());
        }
        Ok(())
    }

    pub fn move_media(&self, name: &Path, trash: &Self, baseline: &fs::Stat) -> Result<()> {
        if name.parent() != Some(Path::new("")) {
            return Err("Expected a single media filename.".into());
        }
        self.check_media(name, baseline)?;
        rename_atomic(&self.0, name, &trash.0, name, false)?;
        // Check the moved entry in case another process won the race before rename.
        if let Err(error) = trash.check_media(name, baseline) {
            match rename_atomic(&trash.0, name, &self.0, name, false) {
                Ok(()) => return Err(error),
                Err(restore) => return Err(format!(
                    "{error} The moved entry remains in project trash as {} because it could not be restored: {restore}",
                    name.display()
                ).into()),
            }
        }
        Ok(())
    }

    pub fn replace(&self, path: &Path, baseline: Option<&[u8]>, content: &[u8]) -> Result<()> {
        let (parent, leaf) = self.parent(path)?;
        let limit = baseline.map_or(0, <[u8]>::len);
        if parent.read(leaf, limit.saturating_add(1))?.as_deref() != baseline {
            return Err("Project file changed on disk. Reload before editing.".into());
        }
        let name = format!(".orbital-recovery-{}", uuid::Uuid::new_v4());
        let recovery = Path::new(&name);
        parent.create(recovery, content)?;
        parent
            .publish_edit(recovery, leaf, baseline)
            .map_err(|mut error| {
                if let Some(unsupported) = error.downcast_mut::<UnsupportedExchange>() {
                    unsupported.0 = path.with_file_name(recovery);
                }
                error
            })
    }

    fn publish_edit(&self, recovery: &Path, leaf: &Path, baseline: Option<&[u8]>) -> Result<()> {
        // Keep displaced bytes even if another writer wins between the check and exchange.
        if let Err(error) = self.rename(recovery, leaf, baseline.is_some()) {
            if baseline.is_some()
                && error
                    .downcast_ref::<io::Error>()
                    .and_then(io::Error::raw_os_error)
                    .is_some_and(|errno| {
                        errno == libc::ENOTSUP
                            || errno == libc::EOPNOTSUPP
                            || errno == libc::ENOSYS
                            || errno == libc::EINVAL
                    })
            {
                return Err(UnsupportedExchange(recovery.to_path_buf()).into());
            }
            return Err(format!(
                "Could not publish the edit. The proposed bytes are in {}: {error}",
                recovery.display()
            )
            .into());
        }
        if let Some(expected) = baseline
            && !matches!(self.read(recovery, expected.len()), Ok(Some(bytes)) if bytes == expected)
        {
            return Err(format!("Concurrent edit detected. The displaced file is preserved as {} beside the edited file. Reload before editing.", recovery.display()).into());
        }
        Ok(())
    }

    pub fn rename(&self, from: &Path, to: &Path, exchange: bool) -> Result<()> {
        let (source, from) = self.parent(from)?;
        let (target, to) = self.parent(to)?;
        rename_atomic(&source.0, from, &target.0, to, exchange)
    }

    pub fn copy_move_file(&self, name: &Path, target: &Self) -> Result<()> {
        let input = self
            .open_file(name)?
            .ok_or("Project file disappeared during move.")?;
        let output = target.create_file(name)?;
        copy_move_data(&input, &output)?;
        output.sync_all()?;
        Ok(())
    }

    pub fn copy_move_metadata(&self, target: &Self) -> Result<()> {
        #[cfg(target_os = "macos")]
        copy_macos(&self.0, &target.0, fs::CopyfileFlags::METADATA)?;
        #[cfg(not(target_os = "macos"))]
        fs::fchmod(
            &target.0,
            Mode::from_bits_truncate(fs::fstat(&self.0)?.st_mode),
        )?;
        target.sync()
    }

    pub fn same_directory(&self, other: &Self) -> Result<bool> {
        let (left, right) = (fs::fstat(&self.0)?, fs::fstat(&other.0)?);
        Ok(left.st_dev == right.st_dev && left.st_ino == right.st_ino)
    }

    pub fn same_volume(&self, other: &Self) -> Result<bool> {
        Ok(fs::fstat(&self.0)?.st_dev == fs::fstat(&other.0)?.st_dev)
    }

    pub fn outside(&self, destination: &Self) -> Result<bool> {
        let mut current = Self(self.0.as_fd().try_clone_to_owned()?);
        let destination = fs::fstat(&destination.0)?;
        for _ in 0..libc::PATH_MAX {
            let stat = fs::fstat(&current.0)?;
            if stat.st_dev == destination.st_dev && stat.st_ino == destination.st_ino {
                return Ok(false);
            }
            let parent = Self(fs::openat(&current.0, "..", DIR, Mode::empty())?);
            if current.same_directory(&parent)? {
                return Ok(true);
            }
            current = parent;
        }
        Ok(false)
    }

    pub fn owner_writable_only(&self) -> Result<u32> {
        let stat = fs::fstat(&self.0)?;
        if stat.st_uid != unsafe { libc::geteuid() }
            || stat.st_mode & 0o022 != 0
            || !self.honors_private_mode()?
        {
            return Err("The export staging directory is not private.".into());
        }
        Ok(u32::from(stat.st_mode & 0o777))
    }

    pub fn check_file_add_access(&self) -> Result<()> {
        use fs::Access;
        use rustix::io::Errno;

        let access = |mode| fs::accessat(&self.0, ".", mode, AtFlags::EACCESS);
        // Darwin's _WRITE_OK in sys/unistd.h checks add_file independently of add_subdirectory.
        #[cfg(target_os = "macos")]
        let file_add = Access::from_bits_retain(1 << 10);
        #[cfg(not(target_os = "macos"))]
        let file_add = Access::WRITE_OK;

        let write_denied = matches!(access(file_add), Err(Errno::ACCESS | Errno::ROFS));
        if write_denied || matches!(access(Access::EXEC_OK), Err(Errno::ACCESS)) {
            return Err(
                "The export folder is not writable or searchable. Choose another folder.".into(),
            );
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn honors_private_mode(&self) -> Result<bool> {
        use std::ffi::{c_int, c_void};

        unsafe extern "C" {
            fn acl_get_fd_np(fd: c_int, kind: c_int) -> *mut c_void;
            fn acl_free(acl: *mut c_void) -> c_int;
        }
        const ACL_TYPE_EXTENDED: c_int = 0x100;
        let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
        if unsafe { libc::fstatfs(self.0.as_raw_fd(), info.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error().into());
        }
        let flags = unsafe { info.assume_init() }.f_flags;
        if flags & libc::MNT_IGNORE_OWNERSHIP as u32 != 0 {
            return Ok(false);
        }
        // Extended ACLs can grant access beyond the directory's mode bits.
        let acl = unsafe { acl_get_fd_np(self.0.as_raw_fd(), ACL_TYPE_EXTENDED) };
        if !acl.is_null() {
            unsafe { acl_free(acl) };
            return Ok(false);
        }
        Ok(io::Error::last_os_error().raw_os_error() == Some(libc::ENOENT))
    }

    #[cfg(target_os = "linux")]
    fn honors_private_mode(&self) -> Result<bool> {
        // Linux POSIX ACL write grants also require a writable group mask.
        Ok(true)
    }

    pub fn publish_new(&self, from: &Path, target: &Self, to: &Path) -> Result<()> {
        let (source, from) = self.parent(from)?;
        let (target, to) = target.parent(to)?;
        rename_atomic(&source.0, from, &target.0, to, false)
    }

    pub fn remove_empty_child(&self, name: &Path, directory: &Self) -> Result<()> {
        self.owner_writable_only()?;
        let (parent, leaf) = self.parent(name)?;
        let Some(named) = parent.metadata(leaf)? else {
            return Ok(());
        };
        let stat = fs::fstat(&directory.0)?;
        if stat.st_dev != named.st_dev || stat.st_ino != named.st_ino {
            return Err("The export staging directory changed.".into());
        }
        Ok(fs::unlinkat(&parent.0, leaf, AtFlags::REMOVEDIR)?)
    }

    pub fn identity(&self) -> Result<Option<String>> {
        let stat = fs::fstat(&self.0)?;
        let metadata = File::from(self.0.try_clone()?).metadata()?;
        Ok(metadata
            .created()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|birth| format!("{}:{}:{}", stat.st_dev, stat.st_ino, birth.as_nanos())))
    }

    pub fn sync(&self) -> Result<()> {
        Ok(fs::fsync(&self.0)?)
    }
}

#[cfg(target_os = "macos")]
fn copy_macos(from: impl AsFd, to: impl AsFd, flags: fs::CopyfileFlags) -> Result<()> {
    // Null requests a temporary copyfile state owned by the OS.
    if unsafe {
        libc::fcopyfile(
            from.as_fd().as_raw_fd(),
            to.as_fd().as_raw_fd(),
            std::ptr::null_mut(),
            flags.bits(),
        )
    } != 0
    {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}

fn copy_move_data(input: &File, output: &File) -> Result<()> {
    #[cfg(target_os = "macos")]
    copy_macos(input, output, fs::CopyfileFlags::ALL)?;
    #[cfg(not(target_os = "macos"))]
    {
        io::copy(&mut &*input, &mut &*output)?;
        fs::fchmod(output, Mode::from_bits_truncate(fs::fstat(input)?.st_mode))?;
    }
    Ok(())
}

fn rename_atomic(
    source: &OwnedFd,
    from: &Path,
    target: &OwnedFd,
    to: &Path,
    exchange: bool,
) -> Result<()> {
    let (from, to) = (
        CString::new(from.as_os_str().as_encoded_bytes())?,
        CString::new(to.as_os_str().as_encoded_bytes())?,
    );
    exchange_or_exclusive(source, &from, target, &to, exchange)?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn exchange_or_exclusive(
    source: &OwnedFd,
    from: &CStr,
    target: &OwnedFd,
    to: &CStr,
    exchange: bool,
) -> io::Result<()> {
    let flags = if exchange {
        libc::RENAME_SWAP
    } else {
        libc::RENAME_EXCL
    };
    // Both names are single components beneath already-open, no-follow directories.
    let result = unsafe {
        libc::renameatx_np(
            source.as_raw_fd(),
            from.as_ptr(),
            target.as_raw_fd(),
            to.as_ptr(),
            flags,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_os = "linux")]
fn exchange_or_exclusive(
    source: &OwnedFd,
    from: &CStr,
    target: &OwnedFd,
    to: &CStr,
    exchange: bool,
) -> io::Result<()> {
    let flags = if exchange {
        fs::RenameFlags::EXCHANGE
    } else {
        fs::RenameFlags::NOREPLACE
    };
    fs::renameat_with(source, from, target, to, flags).map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exchange_preserves_an_edit_written_after_the_baseline_check() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?;
        let root = Folder::open(&path)?;
        let entry = Path::new("index.tsx");
        let recovery = Path::new(".orbital-recovery-test");
        root.create(entry, b"baseline")?;
        root.create(recovery, b"orbital edit")?;
        std::fs::write(path.join(entry), b"external edit after precheck")?;
        assert!(
            root.publish_edit(recovery, entry, Some(b"baseline"))
                .unwrap_err()
                .to_string()
                .contains("Concurrent edit")
        );
        assert_eq!(root.read(entry, 128)?.unwrap(), b"orbital edit");
        assert_eq!(
            root.read(recovery, 128)?.unwrap(),
            b"external edit after precheck"
        );
        Ok(())
    }

    #[test]
    fn no_directory_symlink_hard_link_or_traversal_grant() -> Result<()> {
        let scratch = tempfile::tempdir()?;
        let path = scratch.path().canonicalize()?;
        let root = Folder::open(&path)?;
        let project = root.make_child(Path::new("project"))?;
        std::fs::write(path.join("outside"), b"secret")?;
        std::os::unix::fs::symlink(&path, path.join("project/symlink"))?;
        std::fs::hard_link(path.join("outside"), path.join("project/hardlink"))?;
        assert!(project.read(Path::new("../outside"), 128).is_err());
        assert!(project.read(Path::new("symlink/outside"), 128).is_err());
        assert!(project.read(Path::new("hardlink"), 128).is_err());
        assert!(project.read(Path::new("symlink"), 128).is_err());
        Ok(())
    }
}
