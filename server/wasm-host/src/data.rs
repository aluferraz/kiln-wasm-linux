//! Private, journaled ext4 image, published without replacing existing files.
use super::*;
use flate2::read::GzDecoder;
use std::{
    fs::{self, File, OpenOptions},
    io::ErrorKind,
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt},
    path::Path,
};

const CAPACITY: u64 = 128 << 20;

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
