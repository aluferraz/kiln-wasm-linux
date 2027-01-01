//! Wasmtime's native compiled-module cache. Shared across fresh host processes.
//! Guest memories, blocked workers, stores and devices stay process-private.
//! Keep this entire directory and its parents outside guest-writable paths.
//! KILN_WASM_MMAP=off skips native file mapping. KILN_WASM_CACHE=off
//! disables both caches. Mapped kernel directories are outside Wasmtime's
//! eviction policy. Remove obsolete directories as units, never edit files.
use sha2::{Digest, Sha256};
use std::{
    cell::Cell,
    env, fs,
    hash::{Hash, Hasher},
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    time::Instant,
};
use wasmtime::{Cache, CacheConfig, Config, Engine, Module, Result, ensure};

#[derive(Default)]
pub struct Modules {
    cache: Option<Cache>,
    root: Option<PathBuf>,
    mapped_hit: Cell<bool>,
}

// Wasmtime's engine compatibility fingerprint covers the compiler, Wasm
// features, target ISA, CPU flags and module version. Hash it with the exact
// input bytes, including any checkpoint-specific changes to exports.
struct Fingerprint(Sha256);
impl Hasher for Fingerprint {
    fn write(&mut self, bytes: &[u8]) {
        self.0.update(bytes)
    }
    fn finish(&self) -> u64 {
        u64::from_le_bytes(self.0.clone().finalize()[..8].try_into().unwrap())
    }
}

pub(crate) fn digest(bytes: &[u8]) -> [u8; 32] {
    // The default sha2 backend on Apple Silicon does not use ARM SHA2.
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    if let Ok(len) = u32::try_from(bytes.len()) {
        unsafe extern "C" {
            fn CC_SHA256(data: *const u8, len: u32, out: *mut u8) -> *mut u8;
        }
        let mut out = [0; 32];
        // SAFETY: these disjoint buffers live through the one-shot call.
        unsafe { CC_SHA256(bytes.as_ptr(), len, out.as_mut_ptr()) };
        return out;
    }
    Sha256::digest(bytes).into()
}

fn artifact_path(root: &Path, engine: &Engine, bytes: &[u8]) -> PathBuf {
    let mut hash = Fingerprint(Sha256::new());
    hash.0.update(b"kiln-kernel-mmap-v1");
    hash.0.update(digest(bytes));
    engine.precompile_compatibility_hash().hash(&mut hash);
    root.join(format!("kernel-{:x}", hash.0.finalize()))
}

// Include the key in the checksum so a correctly serialized module moved
// to the wrong directory cannot silently replace a different kernel.
fn filename(dir: &Path, data: &[u8]) -> String {
    let sum = Sha256::new()
        .chain_update(dir.file_name().unwrap().as_encoded_bytes())
        .chain_update(digest(data))
        .finalize();
    format!("{sum:x}")
}

fn mapped(engine: &Engine, dir: &Path) -> Result<Option<Module>> {
    let meta = match fs::symlink_metadata(dir) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    // SAFETY: geteuid takes no arguments.
    let uid = unsafe { libc::geteuid() };
    ensure!(
        meta.is_dir() && meta.uid() == uid && meta.mode() & 0o077 == 0,
        "untrusted mapped kernel directory"
    );
    let mut entries = fs::read_dir(dir)?;
    let entry = entries
        .next()
        .ok_or_else(|| wasmtime::format_err!("empty kernel artifact"))??;
    ensure!(entries.next().is_none(), "unexpected kernel artifacts");
    let mut file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(entry.path())?;
    let m = file.metadata()?;
    ensure!(
        m.is_file()
            && m.uid() == uid
            && m.nlink() == 1
            && m.mode() & 0o777 == 0o400
            && m.len() <= 256 << 20,
        "untrusted mapped kernel file"
    );
    let mut data = Vec::with_capacity(m.len() as usize);
    file.read_to_end(&mut data)?;
    ensure!(
        entry.file_name() == std::ffi::OsStr::new(&filename(dir, &data)),
        "damaged mapped kernel file"
    );
    drop(data);
    // SAFETY: This is the same trusted host-only cache as Wasmtime's native
    // cache. Only serialize() output is published. The checksum detects
    // corruption, not hostile writers. Files are closed before publication,
    // never edited in place, and the verified inode is passed directly to
    // Wasmtime to keep the mapping valid across renames or unlink.
    match unsafe { Module::deserialize_open_file(engine, file) } {
        Ok(module) => Ok(Some(module)),
        // Some mounts prohibit executable mappings. Wasmtime can still use
        // its normal compressed cache and anonymous executable memory.
        Err(e) => {
            eprintln!("kernel mapping unavailable: {e}");
            Ok(None)
        }
    }
}

// Publish the digest and bytes together. Concurrent processes never replace
// a complete non-empty directory. A killed compiler can only leave staging
// files, which are outside the lookup namespace.
fn publish(dir: &Path, module: &Module) -> Result<()> {
    let data = module.serialize()?;
    ensure!(data.len() <= 256 << 20, "kernel artifact too large");
    let stage = dir.with_extension(format!("{}.tmp", std::process::id()));
    fs::DirBuilder::new().mode(0o700).create(&stage)?;
    let result = (|| -> Result<()> {
        let path = stage.join(filename(dir, &data));
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&path)?;
        file.write_all(&data)?;
        file.set_permissions(fs::Permissions::from_mode(0o400))?;
        file.sync_all()?;
        drop(file);
        fs::rename(&stage, dir)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}

impl Modules {
    pub fn configure(config: &mut Config) -> Result<Self> {
        let path = env::var_os("KILN_WASM_CACHE").unwrap_or_else(|| "build/wasm-host/cache".into());
        if path == "off" {
            return Ok(Self::default());
        }
        let path = env::current_dir()?.join(PathBuf::from(path));
        // Deserialized Wasmtime modules are executable code. Never use a
        // guest-writable path, a symlink or a directory open to other users.
        // Wasmtime cleanup recursively removes unfamiliar files below its
        // managed directory. Keep immutable mappings outside that subtree.
        let managed = path.join("wasmtime");
        for dir in [&path, &managed] {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)?;
            let info = fs::symlink_metadata(dir)?;
            // SAFETY: geteuid takes no arguments and has no preconditions.
            let uid = unsafe { libc::geteuid() };
            ensure!(
                info.is_dir() && info.uid() == uid && info.mode() & 0o077 == 0,
                "KILN_WASM_CACHE must be a private directory owned by this user"
            );
        }
        let mut options = CacheConfig::new();
        options
            .with_directory(managed)
            .with_baseline_compression_level(1)
            .with_files_total_size_soft_limit(512 << 20)
            .with_file_count_soft_limit(512);
        let cache = Cache::new(options)?;
        config.cache(Some(cache.clone()));
        Ok(Self {
            cache: Some(cache),
            root: (env::var_os("KILN_WASM_MMAP").as_deref() != Some(std::ffi::OsStr::new("off")))
                .then_some(path),
            mapped_hit: Cell::new(false),
        })
    }

    pub fn kernel(&self, engine: &Engine, bytes: &[u8]) -> Result<Module> {
        let start = Instant::now();
        let artifact = self
            .root
            .as_ref()
            .map(|path| artifact_path(path, engine, bytes));
        if let Some(dir) = &artifact
            && let Some(module) = mapped(engine, dir)?
        {
            self.mapped_hit.set(true);
            self.report("kernel", start.elapsed().as_secs_f64() * 1000.);
            return Ok(module);
        }
        let module = Module::new(engine, bytes)?;
        if let Some(dir) = artifact
            && !dir.exists()
            && let Err(e) = publish(&dir, &module)
            && !dir.exists()
        {
            eprintln!("could not publish mapped kernel: {e}");
        }
        self.report("kernel", start.elapsed().as_secs_f64() * 1000.);
        // Cranelift leaves large allocator arenas after a cold kernel
        // compilation. Re-exec once at this pre-boot boundary to release
        // them, preserving the broker PID and stdin/stdout. The new
        // process checks the input and compiler keys again. No data disk
        // has been opened and no guest code or device is active yet.
        if self
            .cache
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
            let (hits, misses) = self.cache.as_ref().map_or((0, 0), |c| {
                (
                    c.cache_hits() + self.mapped_hit.get() as usize,
                    c.cache_misses(),
                )
            });
            eprintln!(
                "{}",
                serde_json::json!({"kiln_module_cache":stage,"hits":hits,"misses":misses,"kernel_ms":elapsed_ms,"mapped":self.mapped_hit.get()})
            );
        }
    }
}
impl Drop for Modules {
    fn drop(&mut self) {
        self.report("exit", 0.);
    }
}

#[test]
fn immutable_kernel_cache() -> Result<()> {
    let root = env::temp_dir().join(format!("kiln-map-test-{}", std::process::id()));
    fs::DirBuilder::new().mode(0o700).create(&root)?;
    let engine = Engine::default();
    let bytes = b"\0asm\x01\0\0\0";
    let dir = artifact_path(&root, &engine, bytes);
    let mut config = Config::new();
    config.cranelift_opt_level(wasmtime::OptLevel::None);
    let other = Engine::new(&config)?;
    assert_ne!(dir, artifact_path(&root, &other, bytes));
    assert_ne!(dir, artifact_path(&root, &engine, b"different input"));
    assert!(mapped(&engine, &dir)?.is_none());
    let module = Module::new(&engine, bytes)?;
    publish(&dir, &module)?;
    assert!(publish(&dir, &module).is_err());
    assert!(mapped(&engine, &dir)?.is_some());
    let file = fs::read_dir(&dir)?.next().unwrap()?.path();
    // No mapped module survives this point.
    fs::remove_file(&file)?;
    fs::write(&file, b"truncated")?;
    fs::set_permissions(&file, fs::Permissions::from_mode(0o400))?;
    assert!(mapped(&engine, &dir).is_err());
    fs::remove_file(&file)?;
    std::os::unix::fs::symlink("/dev/null", &file)?;
    assert!(mapped(&engine, &dir).is_err());
    fs::remove_dir_all(root)?;
    Ok(())
}
