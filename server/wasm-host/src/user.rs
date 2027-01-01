use super::*;

pub struct Image {
    pub key: String,
    pub module: Module,
    pub min: u32,
    pub max: u32,
}
#[derive(Clone)]
pub struct Process {
    pub key: String,
    pub module: Module,
    pub mem: Mem,
    pub max: u32,
}
pub struct User {
    pub process: Process,
    pub instance: Instance,
    pub jit: jit::Compiler,
}

impl Image {
    pub fn allocate(&self) -> Result<Process> {
        let mem = Mem(SharedMemory::new(
            self.module.engine(),
            MemoryType::shared(self.min, self.max),
        )?);
        Ok(Process {
            key: self.key.clone(),
            module: self.module.clone(),
            mem,
            max: self.max,
        })
    }
}
impl Process {
    pub fn fork(&self) -> Result<Self> {
        let size = self.mem.0.size() as u32;
        let child = Image {
            key: self.key.clone(),
            module: self.module.clone(),
            min: size,
            max: self.max,
        }
        .allocate()?;
        // The importing ABI permits exactly 4 GiB. Copy in chunks so
        // neither the length nor an individual wasm32 address wraps.
        for offset in (0..size as usize * 65536).step_by(1 << 20) {
            let n = (size as usize * 65536 - offset).min(1 << 20) as u32;
            child
                .mem
                .copy(offset as u32, Some((&self.mem, offset as u32)), n)?;
        }
        Ok(child)
    }
}
pub fn load(mut ctx: impl AsContextMut<Data = State>, process: Process) -> Result<User> {
    let mut c = ctx.as_context_mut();
    let kernel = c.data().kernel.unwrap();
    let mut linker = Linker::new(process.module.engine());
    linker.define(&c, "env", "memory", process.mem.0.clone())?;
    for name in ["syscall", "get_thread_area"] {
        if name == "syscall" && c.data().machine.portable.is_some() {
            linker.func_wrap("linux", name, portable::syscall)?;
            continue;
        }
        let f = kernel.get_func(&mut c, name).unwrap();
        linker.define(&c, "linux", name, f)?;
    }
    linker.func_wrap(
        "linux",
        "copy_siginfo",
        |mut c: C, to: u32| -> Result<i32> {
            let i = c.data().kernel.unwrap();
            let result = i
                .get_typed_func::<u32, i32>(&mut c, "copy_siginfo")?
                .call(&mut c, to)?;
            if let Some(slot) = c.data_mut().signals.last_mut() {
                *slot = Some(result)
            }
            Ok(result)
        },
    )?;
    linker.func_wrap("kiln", "run", jit::install)?;
    let instance = linker.instantiate(&mut c, &process.module)?;
    Ok(User {
        process,
        instance,
        jit: jit::Compiler::default(),
    })
}

fn compile(mut c: C, limit: u32) -> Result<i32> {
    let Some(bytes) = c.data_mut().bytes.take() else {
        return Ok(-22);
    };
    let m = &c.data().machine;
    let key = if m.portable.is_some() {
        portable::hash(&bytes)
    } else {
        String::new()
    };
    let module = {
        let mut cache = m.images.lock().unwrap();
        if let Some((_, module)) = cache.iter().find(|(old, _)| old == &bytes) {
            module.clone()
        } else {
            // A user program must access exactly the one memory Linux
            // supplies. Reject private definitions even if never exported.
            for part in wasmparser::Parser::new(0).parse_all(&bytes) {
                match part {
                    Err(_) => return Ok(-8),
                    Ok(wasmparser::Payload::MemorySection(section)) if section.count() != 0 => {
                        return Ok(-8);
                    }
                    Ok(wasmparser::Payload::CodeSectionStart { .. }) => break,
                    _ => {}
                }
            }
            let compiled = if let Some(rt) = m.portable.as_ref().filter(|rt| rt.has(&key)) {
                rt.module(c.engine(), &key)
            } else {
                Module::new(c.engine(), &bytes)
            };
            let Ok(module) = compiled else {
                eprintln!("failed loading guest module {key}: {:?}", compiled.err());
                return Ok(-8);
            };
            // Retain the translator and common guest executables across
            // spawns. Use complete byte equality, and bound cache storage.
            if bytes.len() <= 4 << 20 {
                if cache.len() >= 4 {
                    cache.remove(0);
                }
                cache.push((bytes, module.clone()));
            }
            module
        }
    };
    let mut mem = None;
    for i in module.imports() {
        match (i.module(), i.name(), i.ty()) {
            ("env", "memory", ExternType::Memory(t))
                if mem.is_none() && t.is_shared() && !t.is_64() =>
            {
                mem = Some(t)
            }
            (namespace, name, ExternType::Func(f)) => {
                let count = match (namespace, name) {
                    ("kiln", "run") => 5,
                    ("linux", "syscall") => 7,
                    ("linux", "get_thread_area") => 0,
                    ("linux", "copy_siginfo") => 1,
                    _ => return Ok(-8),
                };
                if f.params().len() != count
                    || f.results().len() != 1
                    || f.params()
                        .chain(f.results())
                        .any(|ty| !matches!(ty, ValType::I32))
                {
                    return Ok(-8);
                }
            }
            _ => return Ok(-8),
        }
    }
    let Some(t) = mem else { return Ok(-8) };
    let max = limit.min(t.maximum().unwrap() as u32);
    let min = t.minimum() as u32;
    if min > max {
        return Ok(-12);
    }
    c.data_mut().image = Some(Image {
        key,
        module,
        min,
        max,
    });
    Ok(0)
}
fn user_func(c: &mut C, f: u32) -> Result<Func> {
    let i = c.data().user.as_ref().unwrap().instance;
    indirect(c, i, f)
}
fn signal(mut c: C, f: u32, handler: Option<u32>, sig: u32) -> Result<i32> {
    let func = user_func(&mut c, f)?;
    let r = if let Some(h) = handler {
        c.data_mut().signals.push(None);
        func.typed::<(u32, u32), ()>(&c)?.call(&mut c, (h, sig))
    } else if func.ty(&c).params().len() == 0 {
        func.typed::<(), ()>(&c)?.call(&mut c, ())
    } else {
        func.typed::<u32, ()>(&c)?.call(&mut c, sig)
    };
    let escaped = if let Err(e) = r {
        let Some(ex) = c.as_context_mut().take_pending_exception() else {
            return Err(e);
        };
        let owned = ex.to_owned_rooted(&mut c)?;
        c.data_mut().escape = Some(owned);
        true
    } else {
        false
    };
    let copied = if handler.is_some() {
        let kernel = c.data().kernel.unwrap();
        kernel
            .get_typed_func::<(), ()>(&mut c, "clear_siginfo")?
            .call(&mut c, ())?;
        c.data_mut().signals.pop().unwrap().unwrap_or(-22)
    } else {
        0
    };
    Ok(if escaped { 1 } else { copied })
}
fn transfer(c: C, to: u32, from: u32, n: u32, kind: &str) -> u32 {
    let Some(u) = &c.data().user else { return n };
    let user = &u.process.mem;
    let k = c.data().mem();
    let ptr = if kind == "read" { from } else { to };
    let count = (user.0.data_size().saturating_sub(ptr as usize)).min(n as usize) as u32;
    let result = match kind {
        "read" => k.copy(to, Some((user, from)), count),
        "write" => user.copy(to, Some((k, from)), count),
        _ => user.copy(to, None, count),
    };
    if result.is_ok() { n - count } else { n }
}
fn atomic(c: C, kind: &str, p: u32, a: u32, b: u32, d: u32) -> Result<i32> {
    let Some(u) = &c.data().user else {
        return Ok(-14);
    };
    let m = &u.process.mem;
    let v = match kind {
        "put" => {
            match b {
                1 => m.b(p)?.store(a as u8, SeqCst),
                2 => m.h(p)?.store(a as u16, SeqCst),
                4 => m.w(p)?.store(a, SeqCst),
                _ => return Ok(-22),
            };
            return Ok(0);
        }
        "get" => match b {
            1 => m.b(a)?.load(SeqCst) as u32,
            2 => m.h(a)?.load(SeqCst) as u32,
            4 => m.w(a)?.load(SeqCst),
            _ => return Ok(-22),
        },
        "cmp" => m
            .w(a)?
            .compare_exchange(b, d, SeqCst, SeqCst)
            .unwrap_or_else(|v| v),
        _ => {
            let w = m.w(a)?;
            match b {
                0 => w.swap(d, SeqCst),
                1 => w.fetch_add(d, SeqCst),
                2 => w.fetch_or(d, SeqCst),
                3 => w.fetch_and(!d, SeqCst),
                4 => w.fetch_xor(d, SeqCst),
                _ => return Ok(-38),
            }
        }
    };
    c.data().mem().w(p)?.store(v, SeqCst);
    Ok(0)
}
pub fn bind(l: &mut Linker<State>) -> Result<()> {
    l.func_wrap("user", "compile_begin", |mut c: C, n: u32| {
        c.data_mut().image = None;
        c.data_mut().bytes = None;
        let mut bytes = Vec::new();
        if n > 256 << 20 || bytes.try_reserve_exact(n as usize).is_err() {
            return -12;
        }
        bytes.resize(n as usize, 0);
        c.data_mut().bytes = Some(bytes);
        0
    })?;
    l.func_wrap(
        "user",
        "compile_write",
        |mut c: C, p: u32, off: u32, n: u32| {
            let Ok(src) = c.data().mem().read(p, n) else {
                return -22;
            };
            let Some(dst) = c
                .data_mut()
                .bytes
                .as_mut()
                .and_then(|b| b.get_mut(off as usize..off as usize + n as usize))
            else {
                return -22;
            };
            dst.copy_from_slice(&src);
            0
        },
    )?;
    l.func_wrap("user", "compile_end", compile)?;
    l.func_wrap("user", "compile_abort", |mut c: C| {
        let s = c.data_mut();
        s.bytes = None;
        s.image = None;
        s.prepared = None;
        s.successor = None;
    })?;
    l.func_wrap("user", "exec_prepare", |mut c: C| {
        let Some(image) = c.data_mut().image.take() else {
            return -22;
        };
        let Ok(process) = image.allocate() else {
            return -12;
        };
        match load(&mut c, process) {
            Ok(u) => {
                c.data_mut().prepared = Some(u);
                0
            }
            Err(e) => {
                eprintln!("exec: {e:#}");
                -8
            }
        }
    })?;
    l.func_wrap("user", "exec_instantiate", |mut c: C| -> Result<()> {
        let s = c.data_mut();
        s.user = Some(
            s.prepared
                .take()
                .ok_or_else(|| format_err!("missing prepared image"))?,
        );
        s.entry = None;
        s.escape = None;
        Ok(())
    })?;
    l.func_wrap("user", "exec_handoff", |mut c: C| -> Result<()> {
        c.data_mut()
            .successor
            .take()
            .ok_or_else(|| format_err!("missing exec successor"))?
            .send(())
            .map_err(|_| format_err!("exec successor lost"))?;
        halt(c)
    })?;
    l.func_wrap("user", "switch_entry", |mut c: C, f: u32, a: u32| {
        c.data_mut().entry = Some((f, a))
    })?;
    l.func_wrap("user", "unwind", |mut c: C| -> Result<()> {
        c.data_mut().unwind = true;
        bail!("user unwind")
    })?;
    l.func_wrap("user", "call", |mut c: C| -> Result<i32> {
        portable::before_user(&mut c)?;
        let r = if let Some((f, a)) = c.data().entry {
            let func = user_func(&mut c, f)?;
            if func.ty(&c).results().len() == 0 {
                func.typed::<u32, ()>(&c)?.call(&mut c, a)
            } else {
                func.typed::<u32, i32>(&c)?.call(&mut c, a).map(|_| ())
            }
        } else {
            let i = c
                .data()
                .user
                .as_ref()
                .ok_or_else(|| format_err!("no user context"))?
                .instance;
            let start = i
                .get_func(&mut c, "_start")
                .ok_or_else(|| format_err!("missing _start"))?;
            if start.ty(&c).results().len() == 0 {
                start.typed::<(), ()>(&c)?.call(&mut c, ())
            } else {
                start.typed::<(), i32>(&c)?.call(&mut c, ()).map(|_| ())
            }
        };
        if portable::after_user(&mut c)? {
            r?;
            return Ok(0);
        }
        if std::mem::take(&mut c.data_mut().unwind) {
            return Ok(1);
        }
        r?;
        Ok(0)
    })?;
    l.func_wrap("user", "rethrow", |mut c: C| -> Result<()> {
        let ex = c
            .data_mut()
            .escape
            .take()
            .ok_or_else(|| format_err!("no escaped exception"))?
            .to_rooted(&mut c);
        c.as_context_mut().throw(ex)
    })?;
    l.func_wrap("user", "call_signal_handler", |c: C, f: u32, s: u32| {
        signal(c, f, None, s)
    })?;
    l.func_wrap(
        "user",
        "call_siginfo_handler",
        |c: C, t: u32, f: u32, s: u32| signal(c, t, Some(f), s),
    )?;
    l.func_wrap("user", "memory_size", |c: C| {
        c.data()
            .user
            .as_ref()
            .map_or(0, |u| u.process.mem.0.size() as u32)
    })?;
    for name in ["read", "write"] {
        l.func_wrap("user", name, move |c: C, p: u32, a: u32, n: u32| {
            transfer(c, p, a, n, name)
        })?;
    }
    l.func_wrap("user", "write_zeroes", |c: C, p: u32, n: u32| {
        transfer(c, p, 0, n, "zero")
    })?;
    for name in ["get", "put"] {
        l.func_wrap("user", name, move |c: C, p: u32, a: u32, b: u32| {
            atomic(c, name, p, a, b, 0).unwrap_or(-14)
        })?;
    }
    for (name, kind) in [("futex_atomic_op", "op"), ("futex_atomic_cmpxchg", "cmp")] {
        l.func_wrap("user", name, move |c: C, p: u32, a: u32, b: u32, d: u32| {
            atomic(c, kind, p, a, b, d).unwrap_or(-14)
        })?;
    }
    Ok(())
}
