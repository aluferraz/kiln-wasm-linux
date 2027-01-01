//! Raw wasm32 linear memory. No host pointers, guard pages or allocator
//! metadata are serialized. A filesystem without sparse files also works.
use super::Mem;
use std::{
    fs::{File, OpenOptions},
    os::unix::fs::{FileExt, OpenOptionsExt},
    path::Path,
};
use wasmtime::{Result, ensure};

const WINDOW: usize = 1024 * 1024;
const BLOCK: usize = 4096;

/// Write a fresh staging file. Pause all workers, including memory growth,
/// until save finishes to get a consistent snapshot. Never truncate an inode
/// that could still be mapped by a restored guest.
pub fn save(mem: &Mem, path: &Path) -> Result<()> {
    let size = mem.0.data_size();
    ensure!(size as u64 <= 1 << 32, "expected wasm32 memory");
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    let result = (|| -> Result<()> {
        file.set_len(size as u64)?;
        for base in (0..size).step_by(WINDOW) {
            let bytes = mem.read(base as u32, (size - base).min(WINDOW) as u32)?;
            // Combine adjacent nonzero blocks into one positioned write.
            let mut start = 0;
            for (i, block) in bytes.chunks(BLOCK).enumerate() {
                if block == [0; BLOCK] {
                    let end = i * BLOCK;
                    if end > start {
                        file.write_all_at(&bytes[start..end], (base + start) as u64)?;
                    }
                    start = end + BLOCK;
                }
            }
            if start < bytes.len() {
                file.write_all_at(&bytes[start..], (base + start) as u64)?;
            }
        }
        file.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(path);
    }
    result
}

fn copy_image(file: &File, mem: &Mem, size: usize) -> Result<()> {
    let mut buf = vec![0; size.min(WINDOW)];
    for base in (0..size).step_by(WINDOW) {
        let bytes = &mut buf[..(size - base).min(WINDOW)];
        file.read_exact_at(bytes, base as u64)?;
        mem.write(base as u32, bytes)?;
    }
    Ok(())
}

/// Restore the full current linear memory, without changing its size.
///
/// # Safety
/// Use Wasmtime's ordinary private, mmap-backed shared memory allocation.
/// The host must have exclusive access: no live pointers/references into
/// linear memory, execution, growth or concurrent readers during this call.
/// The backing inode must remain immutable until every clone of the memory
/// is dropped (unlink or atomic replacement is fine). Discard the instance
/// on error. This restores memory only, not globals, stacks or device state.
pub unsafe fn restore(mem: &Mem, path: &Path) -> Result<()> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    let size = mem.0.data_size();
    ensure!(
        meta.is_file() && meta.len() == size as u64 && meta.len() <= 1 << 32,
        "expected a regular wasm32 image of exactly {size} bytes"
    );
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if size != 0 {
        use std::os::fd::AsRawFd;
        // SAFETY: sysconf takes no pointer arguments.
        let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
        let base = mem.0.data()[0].get().cast::<libc::c_void>();
        if page > 0
            && size.is_multiple_of(page as usize)
            && base.addr().is_multiple_of(page as usize)
        {
            let prot = libc::PROT_READ | libc::PROT_WRITE;
            let flags = libc::MAP_FIXED | libc::MAP_PRIVATE;
            // SAFETY: the caller grants this exact live interval exclusively.
            // Page alignment prevents rounding into either guard or the
            // reserved growth area. Private writes never dirty the image.
            let mapped = unsafe { libc::mmap(base, size, prot, flags, file.as_raw_fd(), 0) };
            if mapped == base {
                return Ok(());
            }
            // A failed MAP_FIXED can leave a hole. Restore anonymous pages
            // before copying instead of assuming the original mapping survived.
            // SAFETY: same exclusive interval as above.
            let anon = unsafe { libc::mmap(base, size, prot, flags | libc::MAP_ANON, -1, 0) };
            if anon != base {
                return Err(std::io::Error::last_os_error().into());
            }
        }
    }
    copy_image(&file, mem, size)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::MetadataExt, time::Instant};
    use wasmtime::{Config, Engine, MemoryType, SharedMemory};

    #[test]
    fn sparse_round_trip_and_private_writes() -> Result<()> {
        let mut cfg = Config::new();
        cfg.shared_memory(true).wasm_threads(true);
        let engine = Engine::new(&cfg)?;
        let make = |pages| SharedMemory::new(&engine, MemoryType::shared(pages, 2049)).map(Mem);
        let source = make(2048)?;
        let size = source.0.data_size();
        let path = std::env::temp_dir().join(format!("kiln-memory-{}", std::process::id()));
        let last = size as u32 - 1;
        source.write(0, b"start")?;
        source.write(WINDOW as u32 - 2, b"edge")?;
        source.write(last, &[77])?;
        save(&source, &path)?;
        let meta = fs::metadata(&path)?;
        assert_eq!(meta.len(), size as u64);
        eprintln!("128 MiB image allocated bytes: {}", meta.blocks() * 512);
        assert!(save(&source, &path).is_err());

        let a = make(2048)?;
        let b = make(2048)?;
        a.write(65536, b"erase")?;
        let start = Instant::now();
        // SAFETY: local, unaliased memories with no running workers; path
        // is never modified after save, even after unlink.
        unsafe { restore(&a, &path)? };
        eprintln!("128 MiB restore: {:?}", start.elapsed());
        unsafe { restore(&b, &path)? };
        assert!(unsafe { restore(&make(1)?, &path) }.is_err());
        assert_eq!(a.read(65536, 5)?, [0; 5]);
        a.write(0, b"other")?;
        a.write(65536, b"local")?;
        a.write(last, &[99])?;
        let file = File::open(&path)?;
        fs::remove_file(path)?;
        assert_eq!(b.read(0, 5)?, b"start");
        assert_eq!(b.read(65536, 5)?, [0; 5]);
        assert_eq!(b.read(last, 1)?, [77]);
        assert_eq!(a.read(WINDOW as u32 - 2, 4)?, b"edge");
        a.0.grow(1)?;
        assert_eq!(a.read(last, 2)?, [99, 0]);
        copy_image(&file, &a, size)?;
        assert_eq!(a.read(0, 5)?, b"start");
        assert_eq!(a.read(65536, 5)?, [0; 5]);
        assert_eq!(a.read(last, 1)?, [77]);
        Ok(())
    }
}
