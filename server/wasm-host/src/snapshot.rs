//! Wasmtime's native compiled-module cache. Shared across fresh host processes.
//! Guest memories, blocked workers, stores and devices stay process-private.
use std::{
    env, fs,
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::PathBuf,
    time::Instant,
};
use wasmtime::{Cache, CacheConfig, Config, Engine, Module, Result, ensure};

pub struct Modules(Option<Cache>);

impl Modules {
    pub fn configure(config: &mut Config) -> Result<Self> {
        let path = env::var_os("KILN_WASM_CACHE").unwrap_or_else(|| "build/wasm-host/cache".into());
        if path == "off" {
            return Ok(Self(None));
        }
        let path = env::current_dir()?.join(PathBuf::from(path));
        // Deserialized Wasmtime modules are executable code. Never use a
        // guest-writable path, a symlink or a directory open to other users.
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&path)?;
        let info = fs::symlink_metadata(&path)?;
        // SAFETY: geteuid takes no arguments and has no preconditions.
        let uid = unsafe { libc::geteuid() };
        ensure!(
            info.is_dir() && info.uid() == uid && info.mode() & 0o077 == 0,
            "KILN_WASM_CACHE must be a private directory owned by this user"
        );
        let mut options = CacheConfig::new();
        options
            .with_directory(path)
            .with_baseline_compression_level(1)
            .with_files_total_size_soft_limit(512 << 20)
            .with_file_count_soft_limit(512);
        let cache = Cache::new(options)?;
        config.cache(Some(cache.clone()));
        Ok(Self(Some(cache)))
    }

    pub fn kernel(&self, engine: &Engine, bytes: &[u8]) -> Result<Module> {
        let start = Instant::now();
        let module = Module::new(engine, bytes)?;
        self.report("kernel", start.elapsed().as_secs_f64() * 1000.);
        // Cranelift leaves large allocator arenas after a cold kernel
        // compilation. Re-exec once at this pre-boot boundary to release
        // them, preserving the broker PID and stdin/stdout. Wasmtime
        // checks its own cache keys on the second pass. No data disk
        // has been opened and no guest code or device is active yet.
        if self
            .0
            .as_ref()
            .is_some_and(|cache| cache.cache_misses() != 0)
            && env::var_os("KILN_WASM_REEXEC").is_none()
        {
            use std::os::unix::process::CommandExt;
            let error = std::process::Command::new(env::current_exe()?)
                .args(env::args_os().skip(1))
                .env("KILN_WASM_REEXEC", "1")
                .exec();
            return Err(error.into());
        }
        Ok(module)
    }

    fn report(&self, stage: &str, elapsed_ms: f64) {
        if env::var_os("KILN_WASM_CACHE_STATS").is_some() {
            let (hits, misses) = self
                .0
                .as_ref()
                .map_or((0, 0), |c| (c.cache_hits(), c.cache_misses()));
            eprintln!(
                "{}",
                serde_json::json!({"kiln_module_cache":stage,"hits":hits,"misses":misses,"kernel_ms":elapsed_ms})
            );
        }
    }
}
impl Drop for Modules {
    fn drop(&mut self) {
        self.report("exit", 0.);
    }
}
