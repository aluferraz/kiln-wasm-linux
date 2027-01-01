// Host feasibility test. Missing Kiln imports are kept unresolved.
// No WASI, native guest VM, trap placeholders or default-valued imports.
use serde_json::{Value, json};
use std::{
    hint::black_box,
    process::Command,
    sync::atomic::{AtomicU8, Ordering},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use wasmtime::{
    Config, Engine, ExternType, Instance, Linker, MemoryType, Module, Result, SharedMemory, Store,
    TypedFunc, ensure, format_err,
};

fn rss_kib() -> Result<u64> {
    let output = Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .map_err(|e| format_err!("ps: {e}"))?;
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .map_err(|e| format_err!("rss: {e}"))
}
fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.
}
fn timeout(ns: i64) -> Option<Duration> {
    if ns < 0 {
        None
    } else {
        Some(Duration::from_nanos(ns as u64))
    }
}

// Bind native waits to the same SharedMemory used by the Wasm atomic.notify
// instructions. This synchronous path intentionally does not multiplex tasks.
fn bind_kernel(linker: &mut Linker<()>, memory: &SharedMemory) -> Result<()> {
    let origin = Instant::now();
    let epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    linker.func_wrap("kernel", "get_now_nsec", move || {
        (epoch + origin.elapsed().as_nanos()) as i64
    })?;
    linker.func_wrap("kernel", "get_wall_msec", || {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs_f64()
            * 1000.
    })?;
    let mem = memory.clone();
    linker.func_wrap("kernel", "park32", move |addr: u32, value: u32, ns: i64| {
        mem.atomic_wait32(addr.into(), value, timeout(ns))
            .map(|x| x as i32)
            .map_err(|t| format_err!("{t}"))
    })?;
    let mem = memory.clone();
    linker.func_wrap("kernel", "park64", move |addr: u32, value: u64, ns: i64| {
        mem.atomic_wait64(addr.into(), value, timeout(ns))
            .map(|x| x as i32)
            .map_err(|t| format_err!("{t}"))
    })?;
    Ok(())
}

fn check_abi(engine: &Engine, module: &Module, kernel: bool) -> Result<Value> {
    let mut store = Store::new(engine, ());
    let mut linker = Linker::new(engine);
    let ty = module
        .imports()
        .find_map(|imp| match imp.ty() {
            ExternType::Memory(ty) if imp.module() == "env" && imp.name() == "memory" => Some(ty),
            _ => None,
        })
        .ok_or_else(|| format_err!("missing memory import"))?;
    ensure!(ty.is_shared(), "expected a shared memory");
    let memory = SharedMemory::new(engine, ty.clone())?;
    linker.define(&store, "env", "memory", memory.clone())?;
    if kernel {
        bind_kernel(&mut linker, &memory)?;
    }
    let missing: Vec<_> = module
        .imports()
        .filter(|i| linker.get(&mut store, i.module(), i.name()).is_err())
        .map(|i| format!("{}.{}", i.module(), i.name()))
        .collect();
    let failure = linker
        .instantiate(&mut store, module)
        .err()
        .map(|e| format!("{e:#}"));
    Ok(
        json!({"sharedMemoryMinPages":ty.minimum(),"sharedMemoryMaxPages":ty.maximum(),
              "instantiated":failure.is_none(),"linkError":failure,
              "imports":module.imports().len(),"unresolved":missing}),
    )
}

// The emitted arithmetic loop reads and writes a private register file.
// Register 8 holds the result after two million iterations.
struct Task {
    store: Store<()>,
    memory: SharedMemory,
    init: TypedFunc<(i32, i32), i32>,
    run: TypedFunc<(i32, i32), i32>,
}
impl Task {
    fn new(engine: &Engine, init: &Module, run: &Module) -> Result<Self> {
        let mut store = Store::new(engine, ());
        let memory = SharedMemory::new(engine, MemoryType::shared(1, 1))?;
        let mut bind = |module: &Module| -> Result<TypedFunc<(i32, i32), i32>> {
            let ins = Instance::new(&mut store, module, &[memory.clone().into()])?;
            ins.get_typed_func(&mut store, "run")
        };
        let init = bind(init)?;
        let run = bind(run)?;
        Ok(Self {
            store,
            memory,
            init,
            run,
        })
    }
    fn result(&self) -> u64 {
        let mut bytes = [0; 8];
        for (i, cell) in self.memory.data()[64..72].iter().enumerate() {
            // SAFETY: one-byte loads have byte alignment. No Wasm invocation
            // is active in this store, and the memory is private to this Task.
            bytes[i] = unsafe { AtomicU8::from_ptr(cell.get()) }.load(Ordering::Relaxed);
        }
        u64::from_le_bytes(bytes)
    }
    fn execute(&mut self) -> Result<f64> {
        let start = Instant::now();
        let prefix = self.init.call(&mut self.store, (0, 11))?;
        let retired = self.run.call(&mut self.store, (0, 8_000_000))?;
        let elapsed = ms(start);
        ensure!(
            prefix == 11 && retired == 8_000_000,
            "unexpected instruction count {prefix}, {retired}"
        );
        ensure!(
            self.result() == 0x748b1260ef498e34,
            "incorrect ARM64 result"
        );
        Ok(elapsed)
    }
}

fn main() -> Result<()> {
    let baseline = rss_kib()?;
    let mut config = Config::new();
    config
        .shared_memory(true)
        .wasm_threads(true)
        .wasm_exceptions(true);
    let engine = Engine::new(&config)?;
    // The one-shot compiler accepts only Wasm. Its private stdout pipe
    // feeds the same executable without loading native code from disk.
    let mode = std::env::args().nth(1).unwrap_or_default();
    if mode == "--compile" {
        use std::io::Write;
        let path = std::env::args()
            .nth(2)
            .ok_or_else(|| format_err!("missing input"))?;
        let raw = std::fs::read(path).map_err(|e| format_err!("{e}"))?;
        let output = engine.precompile_module(&raw)?;
        std::io::stdout()
            .write_all(&output)
            .map_err(|e| format_err!("{e}"))?;
        return Ok(());
    }
    ensure!(mode.is_empty() || mode == "--split", "invalid mode");
    let mut retained = Vec::new();
    let mut records = Vec::new();
    for (kind, path) in [
        ("kernel", "build/rust-probe/kernel.wasm"),
        ("translator", "build/rust-probe/a64.wasm"),
    ] {
        let bytes = std::fs::read(path).map_err(|e| format_err!("{path}: {e}"))?;
        let start = Instant::now();
        let mut compiler_process_ms = 0.0;
        let module = if mode == "--split" {
            let exe = std::env::current_exe().map_err(|e| format_err!("{e}"))?;
            let output = Command::new(exe)
                .args(["--compile", path])
                .output()
                .map_err(|e| format_err!("{e}"))?;
            ensure!(output.status.success(), "compiler failed");
            compiler_process_ms = ms(start);
            // SAFETY: these bytes are only ever read from a direct private
            // child running this same trusted executable with the same
            // Config. No external cache, CLI native bytes, or guest data.
            unsafe { Module::deserialize(&engine, &output.stdout)? }
        } else {
            Module::new(&engine, &bytes)?
        };
        let compile = ms(start);
        let start = Instant::now();
        let copies: Vec<_> = (0..64).map(|_| module.clone()).collect();
        let clone_ms = ms(start);
        ensure!(
            copies
                .iter()
                .all(|m| Module::same(&module, m) && module.text().as_ptr() == m.text().as_ptr()),
            "code not shared"
        );
        let abi = check_abi(&engine, &module, kind == "kernel")?;
        records.push(
            json!({"kind":kind,"wasmBytes":bytes.len(),"nativeTextBytes":module.text().len(),
            "compileAndLoadMs":compile,"childProcessMs":compiler_process_ms,"sharedModuleHandles":copies.len(),"cloneAllMs":clone_ms,
            "rssKiB":rss_kib()?,"abi":abi}),
        );
        retained.push(copies);
    }
    let init_bytes = std::fs::read("build/rust-probe/init.wasm").unwrap();
    let loop_bytes = std::fs::read("build/rust-probe/loop.wasm").unwrap();
    let start = Instant::now();
    let init = Module::new(&engine, &init_bytes)?;
    let run = Module::new(&engine, &loop_bytes)?;
    let compile = ms(start);
    let pre = rss_kib()?;
    let start = Instant::now();
    let mut tasks = (0..64)
        .map(|_| Task::new(&engine, &init, &run))
        .collect::<Result<Vec<_>>>()?;
    let instantiate = ms(start);
    let bound = rss_kib()?;
    let mut times = vec![];
    for i in 0..7 {
        ensure!(tasks[i].result() == 0, "registers leaked between stores");
        times.push(tasks[i].execute()?);
        ensure!(tasks[i + 1].result() == 0, "sibling register changed");
    }
    let end = rss_kib()?;
    black_box((&retained, &tasks));
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
          "runtime":"Wasmtime 48.0.12 Cranelift","arch":std::env::consts::ARCH,
          "splitCompiler":mode=="--split","linuxBooted":false,"baselineRssKiB":baseline,"modules":records,
          "hot":{"stores":tasks.len(),"instancesPerStore":2,"sharedModules":2,
          "privateRegisterBytesPerStore":65536,"compileMs":compile,"instantiateAllMs":instantiate,
          "beforeStoresRssKiB":pre,"afterStoresRssKiB":bound,"afterRunRssKiB":end,
          "arm64InstructionsPerRun":8000011,"result":"748b1260ef498e34","runMs":times}
        }))
        .unwrap()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn park_reports_mismatch_timeout_and_invalid_alignment() -> Result<()> {
        let mut config = Config::new();
        config.shared_memory(true).wasm_threads(true);
        let engine = Engine::new(&config)?;
        let mut store = Store::new(&engine, ());
        let mut linker = Linker::new(&engine);
        let memory = SharedMemory::new(&engine, MemoryType::shared(1, 1))?;
        bind_kernel(&mut linker, &memory)?;
        let park32 = linker
            .get(&mut store, "kernel", "park32")?
            .into_func()
            .unwrap()
            .typed::<(u32, u32, i64), i32>(&store)?;
        let park64 = linker
            .get(&mut store, "kernel", "park64")?
            .into_func()
            .unwrap()
            .typed::<(u32, u64, i64), i32>(&store)?;
        assert_eq!(park32.call(&mut store, (0, 1, 0))?, 1);
        assert_eq!(park32.call(&mut store, (0, 0, 0))?, 2);
        assert_eq!(park64.call(&mut store, (0, 1, 0))?, 1);
        assert_eq!(park64.call(&mut store, (0, 0, 0))?, 2);
        assert!(park32.call(&mut store, (1, 0, 0)).is_err());
        assert!(park64.call(&mut store, (65536, 0, 0)).is_err());
        Ok(())
    }
}
