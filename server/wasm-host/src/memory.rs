use super::*;
use std::sync::atomic::{AtomicU8, AtomicU16, AtomicU32, Ordering::*};

#[derive(Clone)]
pub struct Mem(pub SharedMemory);

macro_rules! accessor {
    ($method:ident,$ty:ty) => {
        pub fn $method(&self, p: u32) -> Result<&$ty> {
            let n = std::mem::size_of::<$ty>();
            let start = p as usize;
            ensure!(
                start.is_multiple_of(n) && start + n <= self.0.data_size(),
                "invalid atomic access at {p}"
            );
            // SAFETY: shared linear memory has a stable page-aligned base. The
            // checked, aligned word stays mapped for the lifetime of this borrow.
            Ok(unsafe { <$ty>::from_ptr(self.0.data()[start].get().cast()) })
        }
    };
}
impl Mem {
    accessor!(b, AtomicU8);
    accessor!(h, AtomicU16);
    accessor!(w, AtomicU32);
    fn range(&self, p: u32, n: usize) -> Result<&[std::cell::UnsafeCell<u8>]> {
        self.0
            .data()
            .get(p as usize..p as usize + n)
            .ok_or_else(|| format_err!("invalid range {p}+{n}"))
    }
    pub fn read(&self, p: u32, n: u32) -> Result<Vec<u8>> {
        // SAFETY: byte atomics have alignment 1, bounds checked above use.
        Ok(self
            .range(p, n as usize)?
            .iter()
            .map(|x| unsafe { AtomicU8::from_ptr(x.get()) }.load(Relaxed))
            .collect())
    }
    pub fn write(&self, p: u32, v: &[u8]) -> Result<()> {
        for (cell, x) in self.range(p, v.len())?.iter().zip(v) {
            // SAFETY: byte alignment, valid shared memory borrow.
            unsafe { AtomicU8::from_ptr(cell.get()) }.store(*x, Relaxed)
        }
        Ok(())
    }
    pub fn copy(&self, p: u32, src: Option<(&Mem, u32)>, len: u32) -> Result<()> {
        let dst = self.range(p, len as usize)?;
        let from = src.map(|(m, a)| m.range(a, len as usize)).transpose()?;
        for (i, x) in dst.iter().enumerate() {
            // SAFETY: source and destination ranges have been checked, byte
            // operations avoid forming exclusive references to shared memory.
            unsafe {
                AtomicU8::from_ptr(x.get()).store(
                    from.map_or(0, |s| AtomicU8::from_ptr(s[i].get()).load(Relaxed)),
                    Relaxed,
                )
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_access_alignment_growth_and_copy() -> Result<()> {
        let mut cfg = Config::new();
        cfg.shared_memory(true).wasm_threads(true);
        let engine = Engine::new(&cfg)?;
        let make = || SharedMemory::new(&engine, MemoryType::shared(1, 2)).map(Mem);
        let a = make()?;
        let b = make()?;
        assert!(a.w(1).is_err());
        assert!(a.h(3).is_err());
        assert!(a.w(65536).is_err());
        assert!(a.read(u32::MAX, 2).is_err());
        a.0.grow(1)?;
        a.w(65536)?.store(0x12345678, SeqCst);
        b.copy(65532, Some((&a, 65536)), 4)?;
        assert_eq!(b.read(65532, 4)?, [0x78, 0x56, 0x34, 0x12]);
        assert!(b.copy(65532, Some((&a, 65536)), 5).is_err());
        b.copy(65532, None, 4)?;
        assert_eq!(b.w(65532)?.load(SeqCst), 0);
        assert_eq!(a.w(65536)?.load(SeqCst), 0x12345678);
        Ok(())
    }
}
