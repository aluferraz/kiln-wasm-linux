//! Early Linux state, independent of Wasmtime's native code cache.
//! No store, host pointers, stacks or device state cross this boundary.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::Path,
};
use wasm_encoder::{Encode, ExportKind, ExportSection};
use wasmparser::{KnownCustom, Name, Parser, Payload};

const GLOBALS: [&str; 5] = [
    "__stack_pointer",
    "__tls_base",
    "current_cpu",
    "current_task",
    "thread_done",
];
const SEED: &str = "add_bootloader_randomness";
const BLOCK: usize = 4096;

// Rebuild only the export section, preserving code and custom sections.
pub fn exports(bytes: &mut Vec<u8>) -> Result<()> {
    let mut symbols = None;
    let mut names = [None; 5];
    let mut count = 0;
    let mut export = None;
    let mut next_section = 8;
    for item in Parser::new(0).parse_all(bytes) {
        let item = item?;
        if let Some((id, range)) = item.as_section() {
            if id == 7 {
                export = Some((next_section + 1, range.clone()));
            }
            next_section = range.end;
        }
        match item {
            Payload::GlobalSection(g) => count = g.count(),
            Payload::CustomSection(c) => {
                if let KnownCustom::Name(n) = c.as_known() {
                    for section in n {
                        match section? {
                            Name::Function(map) => {
                                for entry in map {
                                    let entry = entry?;
                                    if entry.name == SEED {
                                        symbols = Some(entry.index);
                                    }
                                }
                            }
                            Name::Global(map) => {
                                for entry in map {
                                    let entry = entry?;
                                    if let Some(slot) = names.get_mut(entry.index as usize) {
                                        *slot = Some(entry.name);
                                    }
                                }
                            }
                            _ => (),
                        }
                    }
                }
            }
            _ => (),
        }
    }
    ensure!(
        count == 5 && names == GLOBALS.map(Some),
        "unsupported checkpoint globals"
    );
    let seed = symbols.ok_or_else(|| format_err!("missing Linux entropy symbol"))?;
    let (start, r) = export.ok_or_else(|| format_err!("missing export section"))?;
    ensure!(bytes[start - 1] == 7, "unexpected export section offset");
    let end = r.end;
    let mut e = ExportSection::new();
    for item in wasmparser::ExportSectionReader::new(wasmparser::BinaryReader::new(&bytes[r], 0))? {
        let item = item?;
        let kind = match item.kind {
            wasmparser::ExternalKind::Func => ExportKind::Func,
            wasmparser::ExternalKind::Table => ExportKind::Table,
            wasmparser::ExternalKind::Memory => ExportKind::Memory,
            wasmparser::ExternalKind::Global => ExportKind::Global,
            wasmparser::ExternalKind::Tag => ExportKind::Tag,
            _ => bail!("unsupported kernel export"),
        };
        e.export(item.name, kind, item.index);
    }
    for (idx, name) in GLOBALS.iter().enumerate() {
        e.export(name, ExportKind::Global, idx as u32);
    }
    e.export(SEED, ExportKind::Func, seed);
    let mut payload = Vec::new();
    e.encode(&mut payload);
    bytes.splice(start..end, payload);
    Ok(())
}

#[derive(Default)]
pub struct Capture {
    pub marker: i64,
    pub worker: Option<[u32; 4]>,
    task: u32,
    offset: u32,
}
fn global(s: &mut Store<State>, index: usize) -> Result<Global> {
    s.data()
        .kernel
        .unwrap()
        .get_global(s, GLOBALS[index])
        .ok_or_else(|| format_err!("missing bootstrap global"))
}
pub fn record(c: &mut C, name: &str, p: u32, n: u32) -> Result<()> {
    if name == "get_devicetree" {
        let task = c
            .get_export("current_task")
            .and_then(Extern::into_global)
            .ok_or_else(|| format_err!("missing current task"))?
            .get(&mut *c)
            .unwrap_i32();
        c.data_mut().capture.as_mut().unwrap().task = task as u32;
    } else if name == "get_initrd" && n != 0 {
        c.data_mut().capture.as_mut().unwrap().offset = p;
    }
    Ok(())
}

// Restore the bootstrap CPU context only for the fresh entropy injection.
fn seed(s: &mut Store<State>, task: u32) -> Result<()> {
    let mut bytes = [0; 64];
    fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    let sp = global(s, 0)?;
    let cpu = global(s, 2)?;
    let current = global(s, 3)?;
    let top = sp.get(&mut *s).unwrap_i32() as u32;
    let p = top
        .checked_sub(64)
        .ok_or_else(|| format_err!("invalid bootstrap stack"))?;
    sp.set(&mut *s, Val::I32(p as i32))?;
    cpu.set(&mut *s, Val::I32(0))?;
    current.set(&mut *s, Val::I32(task as i32))?;
    s.data().mem().write(p, &bytes)?;
    s.data()
        .kernel
        .unwrap()
        .get_typed_func::<(u32, u32), ()>(&mut *s, SEED)?
        .call(&mut *s, (p, 64))?;
    s.data().mem().write(p, &[0; 64])?;
    current.set(&mut *s, Val::I32(0))?;
    cpu.set(&mut *s, Val::I32(-2))?;
    sp.set(s, Val::I32(top as i32))
}

// Fixed LE header: input digest, pages, initrd address, init_task, worker
// arguments and five i32 globals. Ordered address/data records follow.
// A trailing digest covers the whole header and every record.
fn capture(s: &mut Store<State>, key: &[u8]) -> Result<Vec<u8>> {
    let mem = s.data().mem().clone();
    let baseline = mem.read(0, mem.0.data_size() as u32)?;
    let mut nonce = [0; 8];
    fs::File::open("/dev/urandom")?.read_exact(&mut nonce)?;
    ensure!(nonce != [0; 8], "invalid scheduler marker");
    s.data_mut().capture = Some(Capture {
        marker: i64::from_le_bytes(nonce),
        ..Default::default()
    });
    s.data()
        .kernel
        .unwrap()
        .get_typed_func::<(), ()>(&mut *s, "boot")?
        .call(&mut *s, ())?;
    let cap = s.data_mut().capture.take().unwrap();
    let worker = cap
        .worker
        .ok_or_else(|| format_err!("missing bootstrap worker"))?;
    ensure!(
        cap.task != 0 && cap.offset != 0,
        "unexpected Linux bootstrap state"
    );
    let mut out = key.to_vec();
    for v in [mem.0.size() as u32, cap.offset, cap.task]
        .into_iter()
        .chain(worker)
    {
        out.extend(v.to_le_bytes());
    }
    for j in 0..5 {
        out.extend(global(s, j)?.get(&mut *s).unwrap_i32().to_le_bytes());
    }
    let initrd = &s.data().machine.boot.initrd;
    let start = cap.offset as usize;
    let end = start + initrd.len();
    let mut found = false;
    // Read one block at a time, including blocks beyond the original memory.
    // Never retain a second copy of the grown guest or the entire initrd.
    for pos in (0..mem.0.data_size()).step_by(BLOCK) {
        let mut data = mem.read(pos as u32, BLOCK as u32)?;
        let lo = pos.max(start);
        let hi = (pos + BLOCK).min(end);
        if lo < hi {
            ensure!(
                data[lo - pos..hi - pos] == initrd[lo - start..hi - start],
                "modified early initrd"
            );
            if hi - lo == BLOCK {
                continue;
            }
        }
        for (idx, word) in data.chunks_exact_mut(8).enumerate() {
            if word == nonce {
                ensure!(!found, "ambiguous scheduler origin");
                found = true;
                word.fill(0);
                mem.write((pos + idx * 8) as u32, word)?;
            }
        }
        if data != baseline.get(pos..pos + BLOCK).unwrap_or(&[0; BLOCK]) {
            out.extend((pos as u32).to_le_bytes());
            out.extend(data);
        }
    }
    ensure!(found, "missing scheduler origin");
    out.extend(Sha256::digest(&out));
    Ok(out)
}

fn resume(
    s: &mut Store<State>,
    bytes: &[u8],
    key: &[u8],
    limit: u32,
    restore: bool,
) -> Result<(u32, [u32; 4])> {
    ensure!(
        bytes.len() >= 112 && (bytes.len() - 112) % (BLOCK + 4) == 0 && bytes.starts_with(key),
        "invalid checkpoint header"
    );
    let (body, digest) = bytes.split_at(bytes.len() - 32);
    ensure!(
        Sha256::digest(body)[..] == *digest,
        "invalid checkpoint digest"
    );
    let word = |j: usize| u32::from_le_bytes(body[32 + j * 4..36 + j * 4].try_into().unwrap());
    let pages = word(0);
    let mem = s.data().mem().clone();
    ensure!(
        pages <= limit
            && pages as u64 >= mem.0.size()
            && word(2) != 0
            && word(9) == (-2i32) as u32
            && word(10) == 0,
        "invalid checkpoint state"
    );
    if restore {
        mem.0.grow(pages as u64 - mem.0.size())?;
        mem.write(word(1), &s.data().machine.boot.initrd)?;
        let mut next = 0;
        for block in body[80..].chunks_exact(BLOCK + 4) {
            let addr = u32::from_le_bytes(block[..4].try_into().unwrap());
            ensure!(
                addr >= next && (addr as usize).is_multiple_of(BLOCK),
                "invalid checkpoint address"
            );
            mem.write(addr, &block[4..])?;
            next = addr + BLOCK as u32;
        }
        for j in 0..5 {
            global(s, j)?.set(&mut *s, Val::I32(word(7 + j) as i32))?;
        }
    }
    Ok((word(2), [word(3), word(4), word(5), word(6)]))
}

// sha2 0.10's default aarch64 backend is scalar. Use the system
// implementation for multi-megabyte inputs on Apple Silicon.
fn input_hash(input: &[u8]) -> [u8; 32] {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    if let Ok(len) = u32::try_from(input.len()) {
        unsafe extern "C" {
            fn CC_SHA256(data: *const u8, len: u32, out: *mut u8) -> *mut u8;
        }
        let mut out = [0; 32];
        // SAFETY: input is valid for len bytes, out is a disjoint 32-byte
        // digest buffer and CommonCrypto retains neither pointer.
        unsafe { CC_SHA256(input.as_ptr(), len, out.as_mut_ptr()) };
        return out;
    }
    Sha256::digest(input).into()
}

#[test]
fn portable_hash() {
    let input = vec![0x5a; 65537];
    assert_eq!(input_hash(&input)[..], Sha256::digest(&input)[..]);
}

pub fn start(s: &mut Store<State>, dir: &Path, raw: &[u8], pages: u32) -> Result<()> {
    let start = Instant::now();
    ensure!(
        dir.is_absolute(),
        "KILN_WASM_CHECKPOINT requires absolute directory"
    );
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    let m = fs::symlink_metadata(dir)?;
    // SAFETY: geteuid takes no arguments.
    ensure!(
        m.is_dir() && m.uid() == unsafe { libc::geteuid() } && m.mode() & 0o077 == 0,
        "checkpoint directory must be private and owned by current user"
    );
    let boot = &s.data().machine.boot;
    let key = Sha256::new()
        .chain_update(b"kiln-wasm-early-v1")
        .chain_update(input_hash(raw))
        .chain_update(Sha256::digest(&boot.tree))
        .chain_update(input_hash(&boot.initrd))
        .chain_update(pages.to_le_bytes())
        .finalize();
    let path = dir.join(format!("{key:x}.kcp"));
    let (bytes, restore) = match fs::read(&path) {
        Ok(b) => (b, true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (capture(s, &key)?, false),
        Err(e) => return Err(e.into()),
    };
    let (task, worker) = resume(s, &bytes, &key, pages, restore)?;
    if !restore {
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        let mut f = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&tmp)?;
        let publish = f.write_all(&bytes).and_then(|_| fs::rename(&tmp, &path));
        if publish.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        publish?;
    }
    // boot() has finished copying its inputs. While there is still only
    // one owner we can release the host-side copies before starting Linux.
    let machine = Arc::get_mut(&mut s.data_mut().machine)
        .ok_or_else(|| format_err!("machine shared before first worker"))?;
    machine.boot.initrd = Vec::new();
    machine.boot.tree = Vec::new();
    machine.boot.root = Vec::new();
    seed(s, task)?;
    eprintln!(
        "{}",
        serde_json::json!({"kiln_checkpoint":if restore{"restored"}else{"captured"},"bytes":bytes.len(),"ms":start.elapsed().as_secs_f64()*1000.})
    );
    ensure!(
        launch(s.data_mut(), worker, 0, 0)? == 0,
        "bootstrap worker launch failed"
    );
    Ok(())
}
