use super::*;
#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct Queue {
    base: u32,
    size: u32,
    index: u32,
    wrap: bool,
    irq: u32,
}
pub struct Segment {
    pub addr: u32,
    pub len: u32,
    pub writable: bool,
}

impl Queue {
    pub fn new(base: u32, size: u32, irq: u32) -> Self {
        Self {
            base,
            size,
            irq,
            index: 0,
            wrap: true,
        }
    }
    pub fn pump(
        &mut self,
        mem: &Mem,
        max: usize,
        mut request: impl FnMut(&[Segment]) -> Result<u32>,
    ) -> Result<Option<u32>> {
        let q = self;
        let mut budget = max;
        let mut remaining = q.size;
        let mut irq = None;
        let mut chain = Vec::new();
        while remaining > 0 && budget > 0 {
            budget -= 1;
            let head = q.base + q.index * 16;
            let wrap = q.wrap;
            chain.clear();
            loop {
                let p = q.base + q.index * 16;
                let flags = mem.h(p + 14)?.load(SeqCst);
                if (flags & 128 != 0) != q.wrap || (flags & 32768 != 0) == q.wrap {
                    ensure!(chain.is_empty(), "incomplete packed descriptor chain");
                    return Ok(irq);
                }
                ensure!(
                    flags & 4 == 0 && chain.len() < 130 && remaining != 0,
                    "indirect or oversized descriptor chain"
                );
                ensure!(
                    mem.w(p + 4)?.load(SeqCst) == 0,
                    "invalid descriptor address"
                );
                chain.push(Segment {
                    addr: mem.w(p)?.load(SeqCst),
                    len: mem.w(p + 8)?.load(SeqCst),
                    writable: flags & 2 != 0,
                });
                remaining -= 1;
                q.index += 1;
                if q.index == q.size {
                    q.index = 0;
                    q.wrap = !q.wrap;
                }
                if flags & 1 == 0 {
                    break;
                }
            }
            let n = request(&chain)?;
            mem.w(head + 8)?.store(n, SeqCst);
            // Complete in order. The buffer ID is already in the head.
            mem.h(head + 14)?.store(
                (if wrap { 0x8080 } else { 0 }) | if n > 0 { 2 } else { 0 },
                SeqCst,
            );
            irq = Some(q.irq);
        }
        Ok(irq)
    }
}
