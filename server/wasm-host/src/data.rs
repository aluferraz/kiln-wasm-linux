//! Private, journaled ext4 image, published without replacing existing files.
use super::*;
use flate2::read::GzDecoder;
use std::{
    fs::{self, File, OpenOptions},
    io::ErrorKind,
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt},
    path::Path,
};

pub const CAPACITY: u64 = 128 << 20;

fn validate(file: &File) -> Result<()> {
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.len() == CAPACITY && meta.nlink() == 1,
        "expected 128 MiB regular private disk with exactly one link"
    );
    let mut sb = [0u8; 1024];
    file.read_exact_at(&mut sb, 1024)?;
    ensure!(
        sb[56..58] == 0xef53u16.to_le_bytes()
            && sb[24..28] == 2u32.to_le_bytes()
            && sb[4..8] == ((CAPACITY / 4096) as u32).to_le_bytes()
            && sb[92] & 4 != 0,
        "expected journaled ext4 data image with 4096-byte blocks"
    );
    Ok(())
}

fn create(path: &str) -> Result<File> {
    let temp = format!("{path}.{}.new", std::process::id());
    let file = OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(&temp)?;
    let publish = (|| -> Result<()> {
        file.try_lock()?;
        let mut source = GzDecoder::new(File::open("build/data.img.gz")?);
        let mut buf = [0u8; 65536];
        for offset in (0..CAPACITY).step_by(buf.len()) {
            source.read_exact(&mut buf)?;
            for (i, block) in buf.chunks_exact(4096).enumerate() {
                if block != [0u8; 4096] {
                    file.write_all_at(block, offset + (i * 4096) as u64)?;
                }
            }
        }
        ensure!(source.read(&mut buf)? == 0, "oversized disk template");
        file.set_len(CAPACITY)?;
        validate(&file)?;
        file.sync_all()?;
        fs::hard_link(&temp, path)?;
        Ok(())
    })();
    let cleanup = fs::remove_file(&temp);
    publish?;
    cleanup?;
    let parent = Path::new(path)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    File::open(parent)?.sync_all()?;
    Ok(file)
}

pub fn open(path: &str) -> Result<File> {
    ensure!(!path.is_empty(), "missing --data path");
    ensure!(
        matches!(fs::symlink_metadata(format!("{path}.lock")),Err(e) if e.kind()==ErrorKind::NotFound),
        "data disk locked by another host"
    );
    let file = match OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return create(path),
        Err(e) => return Err(e.into()),
    };
    // This lock follows the open inode through broker promotion and is
    // released by the OS even if the worker is killed.
    file.try_lock()
        .map_err(|e| format_err!("cannot lock private data disk: {e}"))?;
    validate(&file)?;
    Ok(file)
}

// The broker owns a private directory outside the guest. Only the open
// file is published to the block backend, never a path to reopen later.
use std::{
    os::unix::{
        fs::PermissionsExt,
        net::{UnixListener, UnixStream},
    },
    path::PathBuf,
    sync::OnceLock,
};

pub type Slot = Arc<OnceLock<File>>;

fn checked_parent(path: &str) -> Result<PathBuf> {
    let p = Path::new(path);
    ensure!(
        p.is_absolute() && p.file_name().is_some() && !path.chars().any(char::is_control),
        "expected absolute file path"
    );
    let parent = p.parent().unwrap();
    let expected = parent.to_path_buf();
    // Darwin exposes /tmp and /var as system aliases under /private.
    #[cfg(target_os = "macos")]
    let expected = if let Ok(rest) = parent.strip_prefix("/tmp") {
        Path::new("/private/tmp").join(rest)
    } else if let Ok(rest) = parent.strip_prefix("/var") {
        Path::new("/private/var").join(rest)
    } else {
        expected
    };
    ensure!(
        parent.canonicalize()? == expected
            && parent.join(p.file_name().unwrap()).as_os_str() == p.as_os_str()
            && !path
                .split('/')
                .skip(1)
                .any(|part| matches!(part, "" | "." | "..")),
        "aliased data path"
    );
    Ok(parent.to_owned())
}

fn receive(stream: &mut UnixStream, aliases: &[(u64, u64)]) -> Result<File> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    let mut buf = [0u8; 4097];
    let mut used = 0;
    let start = Instant::now();
    loop {
        ensure!(
            used < buf.len() && start.elapsed() < Duration::from_secs(3),
            "invalid data request"
        );
        let count = stream.read(&mut buf[used..])?;
        ensure!(count != 0, "missing path terminator");
        used += count;
        if let Some(end) = buf[..used].iter().position(|b| *b == b'\n') {
            ensure!(end + 1 == used, "trailing data");
            let path = std::str::from_utf8(&buf[..end])?;
            checked_parent(path)?;
            let file = open(path)?;
            let meta = file.metadata()?;
            ensure!(
                !aliases.contains(&(meta.dev(), meta.ino())),
                "private disk aliases existing disk"
            );
            return Ok(file);
        }
    }
}

pub struct Listener {
    path: PathBuf,
    inode: (u64, u64),
}
impl Drop for Listener {
    fn drop(&mut self) {
        if fs::symlink_metadata(&self.path).is_ok_and(|m| (m.dev(), m.ino()) == self.inode) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub fn listen(path: &str, slot: Slot, aliases: Vec<(u64, u64)>) -> Result<Listener> {
    let parent = fs::metadata(checked_parent(path)?)?;
    // SAFETY: geteuid has no arguments or preconditions.
    ensure!(
        parent.is_dir() && parent.uid() == unsafe { libc::geteuid() } && parent.mode() & 0o077 == 0,
        "late data socket needs a private owner-only directory"
    );
    let listener = UnixListener::bind(path)?;
    let meta = fs::symlink_metadata(path)?;
    let guard = Listener {
        path: path.into(),
        inode: (meta.dev(), meta.ino()),
    };
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    thread::Builder::new()
        .name("kiln-late-data".into())
        .spawn(move || {
            while let Ok((mut stream, _)) = listener.accept() {
                match receive(&mut stream, &aliases) {
                    Ok(file) => {
                        if slot.set(file).is_err() {
                            break;
                        }
                        // Close before acknowledging, including if the peer has
                        // disconnected. A bound guest can never be reassigned.
                        drop(listener);
                        let _ = stream.write_all(b"OK\n");
                        return;
                    }
                    Err(e) => {
                        eprintln!("late data rejected: {e}");
                        let _ = stream.write_all(b"ERR\n");
                    }
                }
            }
        })?;
    Ok(guard)
}
