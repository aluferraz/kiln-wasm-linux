// Packed virtio-console with one buffer per chain, as submitted by Linux.
// We do not negotiate indirect descriptors or event index suppression.
use super::*;
use std::collections::VecDeque;
#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct Queue {
    base: u32,
    size: u32,
    index: u32,
    wrap: bool,
    irq: u32,
}
#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct Console {
    queues: [Option<Queue>; 2],
    pub input: VecDeque<u8>,
    open: bool,
}
pub fn pump(mut ctx: impl AsContextMut<Data = State>, vq: u32) -> Result<()> {
    let mut c = ctx.as_context_mut();
    let memory = c.data().mem().clone();
    let console = &mut c.data_mut().console;
    let rx = vq == 0;
    if rx && !console.open {
        return Ok(());
    }
    let Some(q) = console
        .queues
        .get_mut(vq as usize)
        .ok_or_else(|| format_err!("invalid queue"))?
    else {
        return Ok(());
    };
    let mut sent = false;
    for _ in 0..q.size {
        if rx && console.input.is_empty() {
            break;
        }
        let p = q.base + q.index * 16;
        let flags = memory.h(p + 14)?.load(SeqCst);
        if (flags & 128 != 0) != q.wrap || (flags & 32768 != 0) == q.wrap {
            break;
        }
        ensure!(
            flags & 7 == if rx { 2 } else { 0 },
            "invalid console descriptor {flags:#x}"
        );
        let addr = memory.w(p)?.load(SeqCst);
        ensure!(
            memory.w(p + 4)?.load(SeqCst) == 0,
            "invalid descriptor address"
        );
        let len = memory.w(p + 8)?.load(SeqCst);
        let count = if rx {
            let n = console.input.len().min(len as usize);
            memory.write(addr, &console.input.drain(..n).collect::<Vec<_>>())?;
            n as u32
        } else {
            let mut out = std::io::stdout().lock();
            out.write_all(&memory.read(addr, len)?)?;
            out.flush()?;
            console.open = true;
            len
        };
        memory.w(p + 8)?.store(count, SeqCst);
        memory.h(p + 14)?.store(
            (if q.wrap { 0x8080 } else { 0 }) | if count > 0 { 2 } else { 0 },
            SeqCst,
        );
        q.index += 1;
        if q.index == q.size {
            q.index = 0;
            q.wrap = !q.wrap
        }
        sent = true;
    }
    if sent {
        let id = q.irq;
        irq(&mut c, id)?
    }
    Ok(())
}
fn disk<'a>(c: &'a C, d: u32) -> Result<&'a disk::Disk> {
    c.data()
        .machine
        .boot
        .disks
        .get((d - 1) as usize)
        .ok_or_else(|| format_err!("invalid disk {d}"))
}
fn pump_disk(c: C, d: u32, v: u32) -> Result<()> {
    ensure!(v == 0, "invalid disk queue");
    if let Some(id) = disk(&c, d)?.pump(c.data().mem())? {
        irq(c, id)?
    }
    Ok(())
}
pub fn bind(l: &mut Linker<State>) -> Result<()> {
    l.func_wrap(
        "virtio",
        "setup",
        |c: C, d: u32, _irq: u32, p: u32, n: u32| -> Result<()> {
            ensure!(c.data().capture.is_none(), "early Linux device access");
            let config: &[u8] = if vsock::device(&c, d).is_some() {
                &vsock::CONFIG
            } else if d == 0 {
                &boot::SIZE
            } else {
                &disk(&c, d)?.config
            };
            ensure!(n >= config.len() as u32, "invalid device config size {n}");
            c.data().mem().write(p, config)
        },
    )?;
    l.func_wrap(
        "virtio",
        "set_features",
        |c: C, d: u32, v: u64| -> Result<()> {
            ensure!(c.data().capture.is_none(), "early Linux device access");
            let offered = if vsock::device(&c, d).is_some() {
                vsock::FEATURES
            } else if d == 0 {
                boot::FEATURES
            } else {
                disk(&c, d)?.features()
            };
            ensure!(v == offered, "unexpected device {d} features {v:#x}");
            Ok(())
        },
    )?;
    l.func_wrap(
        "virtio",
        "enable_vring",
        |mut c: C, d: u32, v: u32, n: u32, p: u32, id: u32| -> Result<()> {
            ensure!(c.data().capture.is_none(), "early Linux device access");
            ensure!(
                n > 0 && n <= 32768 && p % 16 == 0 && p.checked_add(n * 16).is_some(),
                "invalid ring"
            );
            if let Some(device) = vsock::device(&c, d) {
                ensure!(v < 3, "invalid vsock queue");
                device.lock().unwrap().queues[v as usize] = Some(packed::Queue::new(p, n, id));
                return vsock::pump(c);
            }
            ensure!(v < 2, "invalid ring");
            if d != 0 {
                ensure!(v == 0, "invalid disk queue");
                disk(&c, d)?.enable(p, n, id);
                return pump_disk(c, d, v);
            }
            c.data_mut().console.queues[v as usize] = Some(Queue {
                base: p,
                size: n,
                index: 0,
                wrap: true,
                irq: id,
            });
            pump(c, v)
        },
    )?;
    l.func_wrap(
        "virtio",
        "disable_vring",
        |mut c: C, d: u32, v: u32| -> Result<()> {
            ensure!(c.data().capture.is_none(), "early Linux device access");
            if let Some(device) = vsock::device(&c, d) {
                ensure!(v < 3, "invalid vsock queue");
                device.lock().unwrap().queues[v as usize] = None;
                return Ok(());
            }
            if d != 0 {
                ensure!(v == 0, "invalid disk queue");
                disk(&c, d)?.disable();
                return Ok(());
            }
            ensure!(v < 2, "invalid ring");
            c.data_mut().console.queues[v as usize] = None;
            Ok(())
        },
    )?;
    l.func_wrap(
        "virtio",
        "notify",
        |mut c: C, d: u32, v: u32| -> Result<()> {
            ensure!(c.data().capture.is_none(), "early Linux device access");
            if vsock::device(&c, d).is_some() {
                ensure!(v < 3, "invalid vsock queue");
                return vsock::pump(c);
            }
            if d != 0 {
                return pump_disk(c, d, v);
            }
            pump(&mut c, v)?;
            if v == 1 {
                pump(c, 0)?
            }
            Ok(())
        },
    )?;
    l.func_wrap(
        "virtio",
        "reset",
        |mut c: C, d: u32, p: u32| -> Result<()> {
            ensure!(c.data().capture.is_none(), "early Linux device access");
            if let Some(device) = vsock::device(&c, d) {
                device.lock().unwrap().reset()
            } else if d != 0 {
                disk(&c, d)?.disable()
            } else {
                let dev = &mut c.data_mut().console;
                dev.queues = [None, None];
                dev.open = false;
            }
            if p != 0 {
                let m = c.data().mem();
                m.w(p)?.store(1, SeqCst);
                m.0.atomic_notify(p.into(), u32::MAX)
                    .map_err(|e| format_err!("{e}"))?;
            }
            Ok(())
        },
    )?;
    Ok(())
}
