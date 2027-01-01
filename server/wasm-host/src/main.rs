//! Standalone synchronous Wasmtime host for Kiln's wasm32 Linux ABI.
mod boot;
mod checkpoint;
mod console;
mod data;
mod disk;
mod jit;
mod lazy;
mod memory;
mod packed;
mod portable;
mod portable_memory;
mod snapshot;
mod user;
mod vsock;
use memory::Mem;
use std::{
    io::{Read, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use user::{Image, User};
use wasmtime::*;

enum Event {
    Parked(Box<Store<State>>),
    Freeze,
    Vsock(vsock::Input),
    Main(u32, u32),
    Input(Vec<u8>),
    Exit(i32),
    Failure(String),
}
struct Machine {
    portable: Option<Arc<portable::Runtime>>,
    memory: Mem,
    kernel: Module,
    boot: boot::Boot,
    tx: mpsc::Sender<Event>,
    start: Instant,
    epoch: std::sync::atomic::AtomicU64,
    early: AtomicBool,
    // These cache only executable code. Worker-local imports, tables,
    // memories and operand rows must never cross store boundaries.
    images: Mutex<Vec<(Vec<u8>, Module)>>,
    templates: [Mutex<Option<Module>>; 32],
}
#[derive(Default)]
struct Worker {
    continuation: portable::Continuation,
    capture: Option<checkpoint::Capture>,
    kernel: Option<Instance>,
    user: Option<User>,
    bytes: Option<Vec<u8>>,
    image: Option<Image>,
    prepared: Option<User>,
    entry: Option<(u32, u32)>,
    successor: Option<mpsc::Sender<()>>,
    halt: bool,
    unwind: bool,
    escape: Option<OwnedRooted<ExnRef>>,
    signals: Vec<Option<i32>>,
    console: console::Console,
}
struct State {
    limits: StoreLimits,
    machine: Arc<Machine>,
    worker: Worker,
}
impl std::ops::Deref for State {
    type Target = Worker;
    fn deref(&self) -> &Worker {
        &self.worker
    }
}
impl std::ops::DerefMut for State {
    fn deref_mut(&mut self) -> &mut Worker {
        &mut self.worker
    }
}
impl State {
    fn send(&self, event: Event) -> Result<()> {
        self.machine
            .tx
            .send(event)
            .map_err(|_| format_err!("host stopped"))
    }
    fn mem(&self) -> &Mem {
        &self.machine.memory
    }
}
type C<'a> = Caller<'a, State>;

fn indirect(
    mut c: impl AsContextMut<Data = State>,
    instance: Instance,
    index: u32,
) -> Result<Func> {
    let t = instance
        .get_table(&mut c, "__indirect_function_table")
        .ok_or_else(|| format_err!("missing indirect function table"))?;
    match t.get(&mut c, index.into()) {
        Some(Ref::Func(Some(f))) => Ok(f),
        _ => bail!("invalid function pointer {index}"),
    }
}
fn enter(store: &mut Store<State>, index: u32, arg: u32) -> Result<()> {
    let instance = store.data().kernel.unwrap();
    let f = indirect(&mut *store, instance, index)?;
    f.typed::<u32, ()>(&*store)?.call(store, arg)
}
fn irq(mut c: impl AsContextMut<Data = State>, num: u32) -> Result<()> {
    let instance = c.as_context().data().kernel.unwrap();
    instance
        .get_typed_func::<u32, ()>(&mut c, "trigger_irq")?
        .call(c, num)
}

fn instantiate(m: Arc<Machine>) -> Result<Store<State>> {
    let engine = m.kernel.engine();
    let mut store = Store::new(
        engine,
        State {
            machine: m.clone(),
            worker: Worker::default(),
            // A guest process may compile more distinct ARM64 blocks than the
            // default 10k Wasmtime instances, particularly Xorg and LLVM.
            limits: StoreLimitsBuilder::new().instances(1_048_576).build(),
        },
    );
    store.limiter(|s| &mut s.limits);
    let mut l = Linker::new(engine);
    l.define(&store, "env", "memory", m.memory.0.clone())?;
    for name in ["get_devicetree", "get_initramfs", "get_initrd"] {
        l.func_wrap(
            "boot",
            name,
            move |mut c: C, p: u32, n: u32| -> Result<u32> {
                if c.data().capture.is_some() {
                    checkpoint::record(&mut c, name, p, n)?;
                }
                let b = &c.data().machine.boot;
                let v = match name {
                    "get_devicetree" => &b.tree,
                    "get_initramfs" => &b.root,
                    _ => &b.initrd,
                };
                if n != 0 {
                    ensure!(v.len() <= n as usize, "boot buffer too short");
                    c.data().mem().write(p, v)?
                }
                Ok(v.len() as u32)
            },
        )?;
    }
    l.func_wrap("kernel", "get_now_nsec", |c: C| {
        let m = &c.data().machine;
        if let Some(cap) = &c.data().capture {
            return cap.marker;
        }
        m.epoch
            .load(std::sync::atomic::Ordering::Relaxed)
            .wrapping_add(m.start.elapsed().as_nanos() as u64) as i64
    })?;
    l.func_wrap("kernel", "get_wall_msec", || {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs_f64()
            * 1000.
    })?;
    l.func_wrap("kernel", "park32", |c: C, p: u32, v: u32, ns: i64| {
        portable::park(c, p, v as u64, ns, false)
    })?;
    l.func_wrap("kernel", "park64", |c: C, p: u32, v: u64, ns: i64| {
        portable::park(c, p, v, ns, true)
    })?;
    l.func_wrap(
        "kernel",
        "boot_console_write",
        |c: C, p: u32, n: u32| -> Result<()> {
            if c.data().machine.early.load(SeqCst) {
                std::io::stderr().write_all(&c.data().mem().read(p, n)?)?
            }
            Ok(())
        },
    )?;
    l.func_wrap("kernel", "boot_console_close", |c: C| {
        c.data().machine.early.store(false, SeqCst)
    })?;
    l.func_wrap("kernel", "get_stacktrace", |mut c: C, p: u32, n: u32| {
        let trace = format!("{}", WasmBacktrace::force_capture(&mut c));
        c.data()
            .mem()
            .write(p, &trace.as_bytes()[..trace.len().min(n as usize)])
    })?;
    l.func_wrap("kernel", "breakpoint", |mut c: C| {
        eprintln!("Linux breakpoint {}", WasmBacktrace::force_capture(&mut c))
    })?;
    l.func_wrap("kernel", "halt_worker", halt)?;
    l.func_wrap("kernel", "terminate_machine", |c: C, r: i32| {
        c.data().send(Event::Exit(r))?;
        halt(c)
    })?;
    l.func_wrap("kernel", "run_on_main", |c: C, f: u32, a: u32| {
        ensure!(c.data().capture.is_none(), "early Linux main event");
        c.data().send(Event::Main(f, a))
    })?;
    l.func_wrap("kernel", "spawn_worker", spawn)?;
    user::bind(&mut l)?;
    console::bind(&mut l)?;
    let i = l.instantiate(&mut store, &m.kernel)?;
    store.data_mut().kernel = Some(i);
    Ok(store)
}
fn halt(mut c: C) -> Result<()> {
    c.data_mut().halt = true;
    bail!("worker halted")
}

fn spawn(mut c: C, f: u32, a: u32, p: u32, n: u32, mode: u32, wait: u32) -> Result<i32> {
    if let Some(cap) = &mut c.data_mut().capture {
        ensure!(
            mode == 0 && wait == 0 && cap.worker.is_none(),
            "unexpected early Linux worker"
        );
        cap.worker = Some([f, a, p, n]);
        return Ok(0);
    }
    launch(c.data_mut(), [f, a, p, n], mode, wait)
}

fn launch(state: &mut State, [f, a, p, n]: [u32; 4], mode: u32, wait: u32) -> Result<i32> {
    let name = String::from_utf8_lossy(&state.mem().read(p, n)?).replace('\0', "");
    let machine = state.machine.clone();
    let process = match mode {
        0 => None,
        1 | 2 if mode == 1 || wait != 0 => {
            let Some(user) = state.user.as_ref() else {
                return Ok(-22);
            };
            Some(user.process.clone())
        }
        3 if wait != 0 => None,
        _ => return Ok(-22),
    };
    let exec = if mode == 3 {
        let Some(image) = state.image.take() else {
            return Ok(-22);
        };
        let (tx, rx) = mpsc::channel();
        state.successor = Some(tx);
        Some((image, rx))
    } else {
        None
    };
    let ticket = portable::Ticket::new(&machine);
    let result = thread::Builder::new()
        .name(name.clone())
        .stack_size(4 << 20)
        .spawn(move || {
            let _ticket = ticket;
            let run = || -> Result<()> {
                let mut s = instantiate(machine.clone())?;
                let prepare = || -> Result<Option<User>> {
                    let process = match &exec {
                        Some((img, _)) => Some(img.allocate()?),
                        None if mode == 2 => Some(process.unwrap().fork()?),
                        None => process,
                    };
                    process.map(|x| user::load(&mut s, x)).transpose()
                };
                let u = prepare();
                if mode >= 2 {
                    let mem = &machine.memory;
                    let number = mem.w(wait + 4)?.load(SeqCst);
                    mem.w(wait)?
                        .store(if u.is_ok() { 1 } else { (-12i32) as u32 }, SeqCst);
                    irq(&mut s, number)?;
                    if let Err(e) = u {
                        eprintln!("failed preparing {name}: {e:#}");
                        return Ok(());
                    }
                }
                s.data_mut().user = u?;
                if let Some((_, rx)) = exec {
                    if rx.recv().is_err() {
                        return Ok(());
                    }
                }
                s.data_mut().continuation.entry = [f, a];
                let r = enter(&mut s, f, a);
                if !s.data().continuation.frames.is_empty() {
                    r?;
                    return portable::finish(s);
                }

                if s.data().halt { Ok(()) } else { r }
            };
            if let Err(e) = run() {
                let _ = machine.tx.send(Event::Failure(format!("{name}: {e:#}")));
            }
        });
    if result.is_err() {
        state.successor = None;
        return Ok(-11);
    }
    Ok(0)
}
fn main() -> Result<()> {
    let mut cfg = Config::new();
    cfg.shared_memory(true)
        .wasm_threads(true)
        .wasm_exceptions(true);
    let modules = snapshot::Modules::configure(&mut cfg)?;
    let engine = Engine::new(&cfg)?;
    let checkpoint = std::env::var_os("KILN_WASM_CHECKPOINT").map(std::path::PathBuf::from);
    let mut raw = std::fs::read(
        std::env::var_os("KILN_KERNEL").unwrap_or_else(|| "web/public/guest/vmlinux.wasm".into()),
    )?;
    if checkpoint.is_some() {
        checkpoint::exports(&mut raw)?;
    }
    let mut args = std::env::args().skip(1).peekable();
    let initrd = if args.peek().is_some_and(|a| !a.starts_with("--")) {
        args.next().unwrap()
    } else {
        "build/kiln.cpio".into()
    };
    let initrd = std::fs::read(initrd)?;
    let mut disks = Vec::new();
    let mut memory_mib = 512u32;
    let mut private_disk = None;
    let mut late_disk = None;
    let mut cmdline = String::from("console=hvc0");
    while let Some(arg) = args.next() {
        let value = args
            .next()
            .ok_or_else(|| format_err!("missing value for {arg}"))?;
        match arg.as_str() {
            "--late-data" => {
                ensure!(late_disk.replace(value).is_none(), "duplicate --late-data");
            }
            "--data" => {
                ensure!(private_disk.replace(value).is_none(), "duplicate --data");
            }
            "--mem" => {
                memory_mib = value.parse()?;
                ensure!(
                    (64..=4095).contains(&memory_mib),
                    "--mem expects 64 to 4095 MiB"
                );
            }
            "--disk" => disks.push(disk::Disk::open(&value)?),
            "--append" => {
                cmdline.push(' ');
                cmdline.push_str(&value)
            }
            _ => bail!("unknown option {arg}"),
        }
    }
    ensure!(
        private_disk.is_none() || late_disk.is_none(),
        "--data and --late-data are mutually exclusive"
    );
    let portable = portable::configure(&raw, &initrd, memory_mib * 16, &cmdline, &disks)?;
    ensure!(
        portable.is_none()
            || (checkpoint.is_none() && private_disk.is_none() && late_disk.is_none()),
        "portable snapshot requires immutable disks and no bootstrap checkpoint"
    );
    let kernel = modules.kernel(&engine, &raw)?;
    let _late_listener = if let Some(path) = late_disk {
        let (disk, listener) = disk::Disk::late(&path, &disks)?;
        disks.push(disk);
        Some(listener)
    } else {
        None
    };
    if let Some(path) = private_disk {
        disks.insert(0, disk::Disk::private(&path)?);
        cmdline.push_str(" kiln.persistent=1");
    }
    let pages = memory_mib * 16;
    let boot = boot::Boot::new(&raw, initrd, pages, disks, cmdline, checkpoint.is_some())?;
    let ty = kernel
        .imports()
        .find_map(|i| match i.ty() {
            ExternType::Memory(t) => Some(t),
            _ => None,
        })
        .ok_or_else(|| format_err!("no memory import"))?;
    let memory = Mem(SharedMemory::new(
        &engine,
        MemoryType::shared(
            ty.minimum() as u32,
            if portable.is_some() {
                (pages + 512).min(65536)
            } else {
                pages
            },
        ),
    )?);
    let (tx, rx) = mpsc::channel();
    let machine = Arc::new(Machine {
        portable: portable.clone(),
        memory,
        kernel,
        boot,
        tx: tx.clone(),
        start: Instant::now(),
        epoch: std::sync::atomic::AtomicU64::new(
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos() as u64,
        ),
        early: AtomicBool::new(true),
        images: Mutex::default(),
        templates: Default::default(),
    });
    let _sessions = vsock::listen(&tx)?;
    let mut s = instantiate(machine)?;
    let i = s.data().kernel.unwrap();
    if portable.as_ref().is_some_and(|rt| rt.loading()) {
        portable::resume(&mut s)?;
    } else if let Some(path) = checkpoint {
        checkpoint::start(&mut s, &path, &raw, pages)?;
    } else {
        i.get_typed_func::<(), ()>(&mut s, "boot")?
            .call(&mut s, ())?;
    }
    drop(raw);
    let saving = portable.as_ref().is_some_and(|rt| rt.saving());
    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = std::io::stdin().read(&mut buf) {
            if n == 0 && saving {
                let _ = tx.send(Event::Freeze);
            }
            if n == 0 || tx.send(Event::Input(buf[..n].to_vec())).is_err() {
                break;
            }
        }
    });
    let mut frozen = Vec::new();
    loop {
        match rx.recv()? {
            Event::Freeze => portable.as_ref().unwrap().request(),
            Event::Parked(worker) => {
                frozen.push(worker);
                let rt = portable.as_ref().unwrap();
                if frozen.len() == rt.expected() {
                    ensure!(rx.try_recv().is_err(), "pending device events");
                    return portable::publish(&mut s, frozen);
                }
            }
            Event::Exit(0 | 2) => {
                for disk in &s.data().machine.boot.disks {
                    disk.report("exit");
                    disk.sync()?;
                }
                return Ok(());
            }
            Event::Exit(r) => bail!("machine termination reason {r}"),
            Event::Failure(e) => bail!("{e}"),
            Event::Main(f, a) => enter(&mut s, f, a)?,
            Event::Vsock(input) => vsock::handle(&mut s, input)?,
            Event::Input(data) => {
                for disk in &s.data().machine.boot.disks {
                    disk.report("input");
                }
                s.data_mut().console.input.extend(data);
                console::pump(&mut s, 0)?;
            }
        }
    }
}
