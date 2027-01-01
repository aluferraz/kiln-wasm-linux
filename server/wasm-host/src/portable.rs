//! Cooperative checkpoint of a single CPU, including the Wasm stacks on
//! either side of Linux's user.call -> linux.syscall boundary.
use super::*;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, env, fs, os::unix::fs::DirBuilderExt, path::PathBuf};

pub fn hash(data: &[u8]) -> String {
    snapshot::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
#[derive(Default)]
struct Gate {
    live: usize,
    parked: usize,
    idle: usize,
    requested: bool,
    frozen: usize,
}
pub struct Runtime {
    root: PathBuf,
    modules: PathBuf,
    loading: bool,
    output: Option<PathBuf>,
    key: String,
    gate: Mutex<Gate>,
    cache: Mutex<HashMap<String, Module>>,
}
pub struct Ticket(Option<Arc<Runtime>>);
impl Ticket {
    pub fn new(m: &Machine) -> Self {
        if let Some(rt) = &m.portable {
            rt.gate.lock().unwrap().live += 1;
        }
        Self(m.portable.clone())
    }
}
impl Drop for Ticket {
    fn drop(&mut self) {
        if let Some(rt) = &self.0 {
            rt.gate.lock().unwrap().live -= 1;
        }
    }
}
impl Runtime {
    pub fn has(&self, key: &str) -> bool {
        self.modules.join(format!("{key}.wasm")).is_file()
    }
    pub fn saving(&self) -> bool {
        self.output.is_some()
    }
    pub fn loading(&self) -> bool {
        self.loading
    }
    pub fn expected(&self) -> usize {
        self.gate.lock().unwrap().frozen
    }
    pub fn request(&self) {
        let mut g = self.gate.lock().unwrap();
        g.requested = true;
        eprintln!("freeze {} workers {} waiting", g.live, g.parked)
    }
    pub fn module(&self, engine: &Engine, key: &str) -> Result<Module> {
        ensure!(
            key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()),
            "bad module key"
        );
        let mut cache = self.cache.lock().unwrap();
        if let Some(m) = cache.get(key) {
            return Ok(m.clone());
        }
        let m = Module::new(engine, fs::read(self.modules.join(format!("{key}.wasm")))?)?;
        cache.insert(key.into(), m.clone());
        Ok(m)
    }
}
pub fn configure(
    kernel: &[u8],
    initrd: &[u8],
    pages: u32,
    args: &str,
    disks: &[disk::Disk],
) -> Result<Option<Arc<Runtime>>> {
    let Some(dir) = env::var_os("KILN_WASM_PORTABLE") else {
        return Ok(None);
    };
    let root = PathBuf::from(dir);
    let modules = PathBuf::from(env::var("KILN_PORTABLE_MODULES")?);
    let loading = match env::var("KILN_PORTABLE_MODE")?.as_str() {
        "save" => false,
        "load" => true,
        _ => bail!("expected save or load"),
    };
    ensure!(
        root.is_absolute() && modules.is_absolute() && vsock::Device::configured().is_none(),
        "portable mode requires absolute paths and no external devices"
    );
    let key = format!(
        "kp1:{}:{}:{pages}:{args}:{:?}",
        hash(kernel),
        hash(initrd),
        disks.iter().map(|d| d.config).collect::<Vec<_>>()
    );
    let output = if loading {
        env::var_os("KILN_REPUBLISH").map(PathBuf::from)
    } else {
        Some(root.clone())
    };
    if let Some(path) = &output {
        ensure!(
            path.is_absolute() && !path.exists(),
            "choose a new private absolute snapshot path"
        );
    }
    Ok(Some(Arc::new(Runtime {
        output,
        root,
        modules,
        loading,
        key,
        gate: Mutex::default(),
        cache: Mutex::default(),
    })))
}

#[derive(Default, Serialize, Deserialize)]
pub struct Continuation {
    pub entry: [u32; 2],
    pub frames: Vec<u32>,
    syscall: Option<[u32; 7]>,
    wait: Option<(u32, u64, i64, bool)>,
    #[serde(skip)]
    rewind: bool,
}

fn action(c: &mut C, i: Instance, op: &str, p: Option<u32>) -> Result<()> {
    if let Some(arg) = p {
        i.get_typed_func::<u32, ()>(&mut *c, op)?.call(c, arg)
    } else {
        i.get_typed_func::<(), ()>(&mut *c, op)?.call(c, ())
    }
}
fn push(c: &mut C, user: bool) -> Result<()> {
    let (i, mem) = if user {
        let u = c.data().user.as_ref().unwrap();
        (u.instance, u.process.mem.clone())
    } else {
        (c.data().kernel.unwrap(), c.data().mem().clone())
    };
    let base = u32::try_from(mem.0.grow(1)? * 65536)?;
    let end = base
        .checked_add(65532)
        .ok_or_else(|| format_err!("stack overflow"))?;
    mem.w(base)?.store(base + 8, SeqCst);
    mem.w(base + 4)?.store(end, SeqCst);
    c.data_mut().continuation.frames.push(base);
    action(c, i, "asyncify_start_unwind", Some(base))
}
fn pop(c: &mut C, i: Instance) -> Result<()> {
    let base = c
        .data_mut()
        .continuation
        .frames
        .pop()
        .ok_or_else(|| format_err!("missing continuation"))?;
    action(c, i, "asyncify_start_rewind", Some(base))
}
pub fn park(mut c: C, p: u32, v: u64, ns: i64, wide: bool) -> Result<i32> {
    let m = c.data().machine.clone();
    let (p, v, ns, wide) = if c.data().continuation.rewind {
        let i = c.data().kernel.unwrap();
        action(&mut c, i, "asyncify_stop_rewind", None)?;
        let cont = &mut c.data_mut().continuation;
        cont.rewind = false;
        ensure!(cont.frames.is_empty(), "unexpected parked frame");
        cont.wait
            .take()
            .ok_or_else(|| format_err!("missing park"))?
    } else {
        (p, v, ns, wide)
    };
    let wait = |duration| {
        if wide {
            m.memory.0.atomic_wait64(p.into(), v, duration)
        } else {
            m.memory.0.atomic_wait32(p.into(), v as u32, duration)
        }
    };
    let timeout = (ns >= 0).then(|| Duration::from_nanos(ns as u64));
    let Some(rt) = m.portable.as_ref().filter(|rt| rt.saving()) else {
        return Ok(wait(timeout)? as i32);
    };
    let started = Instant::now();
    let mut gate = rt.gate.lock().unwrap();
    gate.parked += 1;
    gate.idle += wide as usize;
    loop {
        if gate.frozen == 0 && gate.requested && gate.idle == 1 && gate.live == gate.parked {
            gate.frozen = gate.live;
            eprintln!("freezing {} workers", gate.live);
        }
        if gate.frozen != 0 {
            drop(gate);
            c.data_mut().continuation.wait = Some((p, v, ns, wide));
            push(&mut c, false)?;
            return Ok(0);
        }
        drop(gate);
        let slice = Duration::from_millis(50);
        let dur = timeout.map_or(slice, |t| t.saturating_sub(started.elapsed()).min(slice));
        let result = wait(Some(dur))? as i32;
        gate = rt.gate.lock().unwrap();
        if gate.frozen == 0 && (result != 2 || timeout.is_some_and(|t| started.elapsed() >= t)) {
            gate.parked -= 1;
            gate.idle -= wide as usize;
            return Ok(result);
        }
    }
}

pub fn before_user(c: &mut C) -> Result<()> {
    if c.data().continuation.rewind {
        let k = c.data().kernel.unwrap();
        action(c, k, "asyncify_stop_rewind", None)?;
        let u = c.data().user.as_ref().unwrap().instance;
        pop(c, u)?;
    }
    Ok(())
}
pub fn after_user(c: &mut C) -> Result<bool> {
    if c.data().continuation.frames.is_empty() {
        return Ok(false);
    }
    let u = c.data().user.as_ref().unwrap().instance;
    action(c, u, "asyncify_stop_unwind", None)?;
    push(c, false)?;
    Ok(true)
}
#[allow(clippy::too_many_arguments)]
pub fn syscall(mut c: C, a: u32, b: u32, d: u32, e: u32, f: u32, g: u32, h: u32) -> Result<u32> {
    let k = c.data().kernel.unwrap();
    let args = if c.data().continuation.rewind {
        let u = c.data().user.as_ref().unwrap().instance;
        action(&mut c, u, "asyncify_stop_rewind", None)?;
        pop(&mut c, k)?;
        c.data_mut()
            .continuation
            .syscall
            .take()
            .ok_or_else(|| format_err!("missing syscall"))?
    } else {
        [a, b, d, e, f, g, h]
    };
    let [a, b, d, e, f, g, h] = args;
    let value = k
        .get_typed_func::<(u32, u32, u32, u32, u32, u32, u32), u32>(&mut c, "syscall")?
        .call(&mut c, (a, b, d, e, f, g, h))?;
    if !c.data().continuation.frames.is_empty() {
        action(&mut c, k, "asyncify_stop_unwind", None)?;
        c.data_mut().continuation.syscall = Some(args);
        push(&mut c, true)?;
    }
    Ok(value)
}
pub fn finish(mut s: Store<State>) -> Result<()> {
    let k = s.data().kernel.unwrap();
    k.get_typed_func::<(), ()>(&mut s, "asyncify_stop_unwind")?
        .call(&mut s, ())?;
    let d = s.data();
    ensure!(
        d.signals.is_empty()
            && d.bytes.is_none()
            && d.prepared.is_none()
            && d.image.is_none()
            && d.successor.is_none()
            && d.escape.is_none(),
        "unstable process"
    );
    let tx = d.machine.tx.clone();
    tx.send(Event::Parked(Box::new(s)))
        .map_err(|_| format_err!("snapshot channel lost"))
}

#[derive(Serialize, Deserialize)]
struct AddressSpace {
    key: String,
    digest: String,
    pages: u32,
    max: u32,
}
#[derive(Serialize, Deserialize)]
struct Task {
    name: String,
    kernel: Vec<i64>,
    user: Option<(usize, Vec<i64>)>,
    user_entry: Option<(u32, u32)>,
    stack: Continuation,
}
#[derive(Serialize, Deserialize)]
struct Snapshot {
    key: String,
    now: u64,
    pages: u32,
    globals: Vec<i64>,
    console: console::Console,
    queues: Vec<Option<packed::Queue>>,
    spaces: Vec<AddressSpace>,
    tasks: Vec<Task>,
}
fn globals(s: &mut Store<State>, i: Instance) -> Result<Vec<i64>> {
    let mut out = vec![];
    while let Some(g) = i.get_global(&mut *s, &format!("__kp{}", out.len())) {
        out.push(match g.get(&mut *s) {
            Val::I32(x) => i64::from(x),
            Val::I64(x) => x,
            _ => bail!("invalid mutable global"),
        });
    }
    ensure!(!out.is_empty(), "uninstrumented worker");
    Ok(out)
}
fn bind_globals(s: &mut Store<State>, i: Instance, values: &[i64]) -> Result<()> {
    ensure!(globals(s, i)?.len() == values.len(), "wrong global count");
    for (n, &x) in values.iter().enumerate() {
        let g = i.get_global(&mut *s, &format!("__kp{n}")).unwrap();
        let v = match g.get(&mut *s) {
            Val::I32(_) => Val::I32(x.try_into()?),
            _ => Val::I64(x),
        };
        g.set(&mut *s, v)?;
    }
    Ok(())
}
pub fn publish(s: &mut Store<State>, workers: Vec<Box<Store<State>>>) -> Result<()> {
    let start = Instant::now();
    let m = s.data().machine.clone();
    let rt = m.portable.as_ref().unwrap();
    let output = rt.output.as_ref().unwrap();
    ensure!(!output.exists(), "choose a new snapshot directory");
    let stage = output.with_extension(format!("{}.staging", std::process::id()));
    fs::DirBuilder::new().mode(0o700).create(&stage)?;
    let mut img = Snapshot {
        key: rt.key.clone(),
        now: m.epoch.load(SeqCst) + m.start.elapsed().as_nanos() as u64,
        pages: m.memory.0.size() as u32,
        globals: globals(s, s.data().kernel.unwrap())?,
        console: std::mem::take(&mut s.data_mut().console),
        queues: m
            .boot
            .disks
            .iter()
            .map(|d| d.queue.lock().unwrap().clone())
            .collect(),
        spaces: vec![],
        tasks: vec![],
    };
    portable_memory::save(&m.memory, &stage.join("kernel.mem"))?;
    let mut shared = HashMap::new();
    for mut w in workers {
        let k = w.data().kernel.unwrap();
        let kernel = globals(&mut w, k)?;
        let user = if let Some(u) = &w.data().user {
            let inst = u.instance;
            let p = &u.process;
            let addr = p.mem.0.data().as_ptr() as usize;
            let idx = if let Some(&n) = shared.get(&addr) {
                n
            } else {
                let n = img.spaces.len();
                let key = p.key.clone();
                let digest = hash(&fs::read(rt.modules.join(format!("{key}.wasm")))?);
                img.spaces.push(AddressSpace {
                    key,
                    digest,
                    pages: p.mem.0.size() as u32,
                    max: p.max,
                });
                portable_memory::save(&p.mem, &stage.join(format!("user{n}.mem")))?;
                shared.insert(addr, n);
                n
            };
            Some((idx, globals(&mut w, inst)?))
        } else {
            None
        };
        let stack = std::mem::take(&mut w.data_mut().continuation);
        img.tasks.push(Task {
            name: format!("kiln-{}", img.tasks.len()),
            kernel,
            user,
            user_entry: w.data().entry,
            stack,
        });
    }
    let path = stage.join("state.json");
    fs::write(&path, serde_json::to_vec(&img)?)?;
    fs::File::open(path)?.sync_all()?;
    fs::rename(stage, output)?;
    eprintln!(
        "portable capture: {} tasks, {} address spaces, {} ms",
        img.tasks.len(),
        img.spaces.len(),
        start.elapsed().as_millis()
    );
    Ok(())
}
pub fn resume(s: &mut Store<State>) -> Result<()> {
    let m = s.data().machine.clone();
    let rt = m.portable.as_ref().unwrap();
    let img: Snapshot = serde_json::from_slice(&fs::read(rt.root.join("state.json"))?)?;
    ensure!(
        img.key == rt.key
            && img.queues.len() == m.boot.disks.len()
            && !img.tasks.is_empty()
            && img.tasks.len() <= 512,
        "incompatible snapshot"
    );
    let mut spaces = Vec::new();
    for a in img.spaces {
        ensure!(
            rt.has(&a.key)
                && hash(&fs::read(rt.modules.join(format!("{}.wasm", a.key)))?) == a.digest,
            "module mismatch"
        );
        let module = rt.module(m.kernel.engine(), &a.key)?;
        spaces.push(
            Image {
                key: a.key,
                module,
                min: a.pages,
                max: a.max,
            }
            .allocate()?,
        );
    }
    let size = m.memory.0.size();
    ensure!(size <= u64::from(img.pages), "invalid memory size");
    m.memory.0.grow(u64::from(img.pages) - size)?;
    let mut ready = vec![];
    for t in img.tasks {
        let mut w = instantiate(m.clone())?;
        let k = w.data().kernel.unwrap();
        bind_globals(&mut w, k, &t.kernel)?;
        if let Some((n, values)) = t.user {
            let p = spaces
                .get(n)
                .ok_or_else(|| format_err!("invalid address space"))?;
            let u = user::load(&mut w, p.clone())?;
            bind_globals(&mut w, u.instance, &values)?;
            w.data_mut().user = Some(u);
        }
        w.data_mut().entry = t.user_entry;
        w.data_mut().continuation = t.stack;
        w.data_mut().continuation.rewind = true;
        ready.push((w, t.name));
    }
    // Module start sections have completed. No workers have been released.
    // The published generation is immutable for the lifetime of all mappings.
    unsafe {
        portable_memory::restore(&m.memory, &rt.root.join("kernel.mem"))?;
        for (n, p) in spaces.iter().enumerate() {
            portable_memory::restore(&p.mem, &rt.root.join(format!("user{n}.mem")))?;
        }
    }
    let k = s.data().kernel.unwrap();
    bind_globals(s, k, &img.globals)?;
    s.data_mut().console = img.console;
    for (d, q) in m.boot.disks.iter().zip(img.queues) {
        *d.queue.lock().unwrap() = q;
    }
    m.early.store(false, SeqCst);
    m.epoch.store(
        img.now
            .checked_sub(m.start.elapsed().as_nanos() as u64)
            .ok_or_else(|| format_err!("invalid clock"))?,
        SeqCst,
    );
    for (mut w, name) in ready {
        let ticket = Ticket::new(&m);
        let tx = m.tx.clone();
        thread::Builder::new()
            .name(name.clone())
            .stack_size(4 << 20)
            .spawn(move || {
                let _ticket = ticket;
                let run = || -> Result<()> {
                    if let Some(mut u) = w.data_mut().user.take() {
                        u.jit.resume(&mut w, u.instance)?;
                        w.data_mut().user = Some(u);
                    }
                    let k = w.data().kernel.unwrap();
                    let base = w
                        .data_mut()
                        .continuation
                        .frames
                        .pop()
                        .ok_or_else(|| format_err!("missing kernel stack"))?;
                    let [f, arg] = w.data().continuation.entry;
                    k.get_typed_func::<u32, ()>(&mut w, "asyncify_start_rewind")?
                        .call(&mut w, base)?;
                    let r = enter(&mut w, f, arg);
                    if !w.data().continuation.frames.is_empty() {
                        r?;
                        return finish(w);
                    }
                    if w.data().halt { Ok(()) } else { r }
                };
                if let Err(e) = run() {
                    let _ = tx.send(Event::Failure(format!("{name}: {e:#}")));
                }
            })?;
    }
    eprintln!("portable restore {} ms", m.start.elapsed().as_millis());
    Ok(())
}
