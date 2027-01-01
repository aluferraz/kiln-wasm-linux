//! Synchronous virtio-blk using direct packed chains.
//! Device state is shared across Linux workers. Never hold the queue lock
//! when calling back into the kernel to signal an interrupt.
use super::*;
use std::{fs::File, os::unix::fs::FileExt};

const SEG_MAX: u32 = 128;
// VERSION_1, RING_PACKED and BLK_F_SEG_MAX. Add FLUSH for data or RO for images.
const FEATURES: u64 = (1 << 32) | (1 << 34) | (1 << 2);

pub struct Disk {
    file: File,
    writable: bool,
    capacity: u64,
    pub config: [u8; 16],
    queue: Mutex<Option<Queue>>,
}
use packed::{Queue, Segment};
impl Disk {
    pub fn open(path: &str) -> Result<Self> {
        Self::new(path, File::open(path)?, false)
    }
    pub fn private(path: &str) -> Result<Self> {
        Self::new(path, data::open(path)?, true)
    }
    pub fn features(&self) -> u64 {
        FEATURES | if self.writable { 1 << 9 } else { 1 << 5 }
    }
    fn new(path: &str, file: File, writable: bool) -> Result<Self> {
        let meta = file.metadata()?;
        let capacity = meta.len();
        ensure!(
            meta.is_file() && capacity >= 512 && capacity.is_multiple_of(512),
            "{path}: expected a regular file with whole 512-byte sectors"
        );
        let mut config = [0; 16];
        config[..8].copy_from_slice(&(capacity / 512).to_le_bytes());
        config[12..].copy_from_slice(&SEG_MAX.to_le_bytes());
        Ok(Self {
            file,
            writable,
            capacity,
            config,
            queue: Mutex::new(None),
        })
    }

    pub fn sync(&self) -> Result<()> {
        if self.writable {
            self.file.sync_all()?;
        }
        Ok(())
    }

    pub fn enable(&self, base: u32, size: u32, irq: u32) {
        *self.queue.lock().unwrap() = Some(Queue::new(base, size, irq));
    }

    pub fn disable(&self) {
        *self.queue.lock().unwrap() = None;
    }

    fn request(&self, mem: &Mem, chain: &[Segment]) -> Result<u32> {
        ensure!(chain.len() >= 2, "incomplete block request");
        let header = &chain[0];
        let status = chain.last().unwrap();
        ensure!(
            header.len == 16 && !header.writable && status.len == 1 && status.writable,
            "invalid block request header or status"
        );
        let data = &chain[1..chain.len() - 1];
        let hdr = mem.read(header.addr, 16)?;
        let kind = u32::from_le_bytes(hdr[..4].try_into().unwrap());
        let sector = u64::from_le_bytes(hdr[8..].try_into().unwrap());
        let mut written = 0;
        let code = match kind {
            0 => {
                ensure!(
                    data.iter().all(|s| s.writable),
                    "read into non-writable block descriptor"
                );
                let len = data.iter().map(|s| u64::from(s.len)).sum::<u64>();
                if let Some(start) = sector.checked_mul(512).filter(|&offset| {
                    len < u64::from(u32::MAX)
                        && offset <= self.capacity
                        && len <= self.capacity - offset
                }) {
                    // Bound scratch space even if the guest sends a very large descriptor.
                    let mut buf = [0u8; 65536];
                    'read: {
                        for segment in data {
                            let mut pos = 0;
                            while pos < segment.len {
                                let n = (segment.len - pos).min(buf.len() as u32);
                                let bytes = &mut buf[..n as usize];
                                if self
                                    .file
                                    .read_exact_at(bytes, start + u64::from(written))
                                    .is_err()
                                {
                                    break 'read 1; // IOERR
                                }
                                mem.write(
                                    segment
                                        .addr
                                        .checked_add(pos)
                                        .ok_or_else(|| format_err!("block address overflow"))?,
                                    bytes,
                                )?;
                                pos += n;
                                written += n;
                            }
                        }
                        0
                    }
                } else {
                    1
                }
            }
            1 if self.writable => {
                let len = data.iter().map(|s| u64::from(s.len)).sum::<u64>();
                let offset = sector
                    .checked_mul(512)
                    .filter(|&x| x <= self.capacity && len <= self.capacity - x);
                if let Some(mut start) = offset.filter(|_| {
                    len.is_multiple_of(512)
                        && data.iter().all(|s| {
                            !s.writable
                                && u64::from(s.addr) + u64::from(s.len) <= mem.0.data_size() as u64
                        })
                }) {
                    'write: {
                        for s in data {
                            let mut pos = 0;
                            while pos < s.len {
                                let n = (s.len - pos).min(65536);
                                if self
                                    .file
                                    .write_all_at(&mem.read(s.addr + pos, n)?, start)
                                    .is_err()
                                {
                                    break 'write 1;
                                }
                                start += u64::from(n);
                                pos += n;
                            }
                        }
                        0
                    }
                } else {
                    1
                }
            }
            4 if self.writable && data.is_empty() => u8::from(self.file.sync_all().is_err()),
            8 => {
                // GET_ID, no serial number
                if let Some(segment) = data.first().filter(|s| s.writable && s.len >= 20) {
                    mem.write(segment.addr, &[0; 20])?;
                    written = 20;
                    0
                } else {
                    1
                }
            }
            _ => 2, // UNSUPP, including writes to immutable images
        };
        mem.write(status.addr, &[code])?;
        Ok(written + 1) // Include the final writable status byte.
    }

    pub fn pump(&self, mem: &Mem) -> Result<Option<u32>> {
        let mut guard = self.queue.lock().unwrap();
        let Some(q) = guard.as_mut() else {
            return Ok(None);
        };
        q.pump(mem, usize::MAX, |chain| self.request(mem, chain))
    }
}
