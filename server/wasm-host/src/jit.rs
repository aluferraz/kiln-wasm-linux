//! Straight-line Wasm block compilation for Kiln's AArch64 translator.
//! The translator selects intrinsics and checks execution permissions, page
//! versions and budgets. Identical sequences of direct calls can share code
//! even when their operands differ. Only the private operand rows change.
use super::*;
use std::collections::HashMap;
use wasm_encoder as w;

// Default rows bind a sequence of direct calls. Compact rows share code
// by block length, loading the intrinsic indices from private operand memory.
// Their call_indirect uses the translator's own table and checked function
// type. No function, table or row is shared across worker stores.
#[derive(Clone, Hash, PartialEq, Eq)]
enum Shape {
    Direct(Vec<u16>),
    Compact(u32),
}

fn compact() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| std::env::var_os("KILN_WASM_COMPACT").is_some_and(|v| v == "1"))
}

#[derive(Clone, Copy)]
struct Row {
    run: Func,
    addr: usize,
}

#[derive(Default)]
pub struct Compiler {
    templates: HashMap<u32, Module>,
    table: Option<(Table, u64)>,
    selector: Option<TypedFunc<u32, u32>>,
    intrinsics: Vec<Option<Func>>,
    decoded: HashMap<u32, u16>,
    operands: Option<Memory>,
    next: usize,
    free: HashMap<Shape, Vec<Row>>,
    slots: Vec<Option<(Shape, Row)>>,
}

const PAGES: u32 = 2048;

fn rows(n: u32, compact: bool) -> u32 {
    if compact {
        return 32;
    }
    match n {
        1..=5 => 16,
        6..=8 => 4,
        _ => 1,
    }
}

fn stride(n: u32, compact: bool) -> u32 {
    if compact { 8 * n } else { 4 * n }
}

fn template(engine: &Engine, n: u32, compact: bool) -> Result<Module> {
    use w::{Instruction::*, ValType::I32};
    let mut m = w::Module::new();
    let mut types = w::TypeSection::new();
    types.ty().function([I32, I32], [I32]);
    m.section(&types);
    let mut imports = w::ImportSection::new();
    let mut functions = w::FunctionSection::new();
    let mut exports = w::ExportSection::new();
    let mut code = w::CodeSection::new();
    imports.import(
        "u",
        "memory",
        w::MemoryType {
            minimum: 0,
            maximum: Some(PAGES.into()),
            memory64: false,
            shared: false,
            page_size_log2: None,
        },
    );
    imports.import(
        "u",
        "base",
        w::GlobalType {
            val_type: I32,
            mutable: false,
            shared: false,
        },
    );
    if compact {
        imports.import(
            "u",
            "table",
            w::TableType {
                element_type: w::RefType::FUNCREF,
                table64: false,
                minimum: 0,
                maximum: None,
                shared: false,
            },
        );
    }
    functions.function(0);
    let mut f = w::Function::new([]);
    for i in 0..n {
        // op(cpu, operand). Stop at a taken branch or architectural trap.
        for op in [
            LocalGet(0),
            LocalGet(1),
            I32Load(w::MemArg {
                offset: (4 * i).into(),
                align: 2,
                memory_index: 0,
            }),
        ] {
            f.instruction(&op);
        }
        if compact {
            f.instruction(&LocalGet(1))
                .instruction(&I32Load(w::MemArg {
                    offset: (4 * (n + i)).into(),
                    align: 2,
                    memory_index: 0,
                }))
                .instruction(&CallIndirect {
                    type_index: 0,
                    table_index: 0,
                });
        } else {
            imports.import("u", &i.to_string(), w::EntityType::Function(0));
            f.instruction(&Call(i));
        }
        for op in [
            If(w::BlockType::Empty),
            I32Const((i + 1) as i32),
            Return,
            End,
        ] {
            f.instruction(&op);
        }
    }
    f.instruction(&I32Const(n as i32)).instruction(&End);
    code.function(&f);
    let entry = if compact { 0 } else { n };
    for i in 0..rows(n, compact) {
        // One function pointer per independent operand row. All rows in this
        // instance use the same block length and imports.
        functions.function(0);
        exports.export(&i.to_string(), w::ExportKind::Func, entry + 1 + i);
        let mut wrapper = w::Function::new([]);
        for op in [
            LocalGet(0),
            GlobalGet(0),
            I32Const((i * stride(n, compact)) as i32),
            I32Add,
            Call(entry),
            End,
        ] {
            wrapper.instruction(&op);
        }
        code.function(&wrapper);
    }
    m.section(&imports)
        .section(&functions)
        .section(&exports)
        .section(&code);
    Module::new(engine, m.finish())
}

impl Compiler {
    fn allocate(&mut self, c: &mut C, shape: &Shape) -> Result<()> {
        let n = match shape {
            Shape::Direct(ids) => ids.len() as u32,
            Shape::Compact(n) => *n,
        };
        let module = match self.templates.get(&n) {
            Some(m) => m.clone(),
            None => {
                let mut entry = c.data().machine.templates[n as usize - 1].lock().unwrap();
                let m = if let Some(m) = entry.as_ref() {
                    m.clone()
                } else {
                    let m = template(c.engine(), n, compact())?;
                    *entry = Some(m.clone());
                    m
                };
                self.templates.insert(n, m.clone());
                m
            }
        };
        let mem = self.operands.unwrap();
        let base = self.next;
        let end = base + rows(n, compact()) as usize * stride(n, compact()) as usize;
        let size = mem.data_size(&*c);
        if end > size {
            mem.grow(&mut *c, (end - size).div_ceil(65536) as u64)?;
        }
        let address = Global::new(
            &mut *c,
            GlobalType::new(ValType::I32, Mutability::Const),
            Val::I32(base as i32),
        )?;
        let mut imports = Vec::with_capacity(n as usize + 2);
        imports.push(mem.into());
        imports.push(address.into());
        match shape {
            Shape::Direct(ids) => {
                for &id in ids {
                    imports.push(self.intrinsics[id as usize].unwrap().into());
                }
            }
            Shape::Compact(_) => imports.push(self.table.unwrap().0.into()),
        }
        let block = Instance::new(&mut *c, &module, &imports)?;
        let pool = self.free.entry(shape.clone()).or_default();
        for index in 0..rows(n, compact()) {
            let run = block.get_func(&mut *c, &index.to_string()).unwrap();
            pool.push(Row {
                run,
                addr: base + index as usize * stride(n, compact()) as usize,
            });
        }
        self.next = end;
        Ok(())
    }

    fn translate(&mut self, c: &mut C, instance: Instance, key: u32, bytes: &[u8]) -> Result<u32> {
        let (table, base) = if let Some(desc) = self.table {
            desc
        } else {
            let table = instance
                .get_table(&mut *c, "__indirect_function_table")
                .ok_or_else(|| format_err!("missing translator table"))?;
            let slots = instance
                .get_typed_func::<(), u32>(&mut *c, "kiln_slots")?
                .call(&mut *c, ())?;
            ensure!(
                matches!(slots, 2048 | 16384 | 65536),
                "invalid translator cache size"
            );
            let base = table.grow(&mut *c, slots.into(), Ref::Func(None))?;
            ensure!(base <= 65536, "excessive intrinsic count");
            self.intrinsics.resize(base as usize, None);
            self.slots.resize(slots as usize, None);
            self.table = Some((table, base));
            self.selector = Some(instance.get_typed_func::<u32, u32>(&mut *c, "kiln_link")?);
            self.operands = Some(Memory::new(&mut *c, MemoryType::new(0, Some(PAGES)))?);
            (table, base)
        };
        let slot = self
            .slots
            .get_mut(key as usize)
            .ok_or_else(|| format_err!("invalid translator slot"))?;
        // Only this instance can dispatch its table. The ARM64 dispatcher
        // calls us synchronously and replaces the old slot before running it.
        if let Some((old, row)) = slot.take() {
            self.free.get_mut(&old).unwrap().push(row)
        }
        let n = (bytes.len() / 4) as u32;
        let mut shape = if compact() {
            Shape::Compact(n)
        } else {
            Shape::Direct(Vec::with_capacity(n as usize))
        };
        let mut indices = [0u8; 128];
        for (idx, chunk) in bytes.chunks_exact(4).enumerate() {
            let word = u32::from_le_bytes(chunk.try_into().unwrap());
            let id = if let Some(id) = self.decoded.get(&word) {
                *id
            } else {
                let id = self.selector.as_ref().unwrap().call(&mut *c, word)?;
                ensure!((id as u64) < base, "intrinsic points into block cache");
                if !compact() && self.intrinsics[id as usize].is_none() {
                    self.intrinsics[id as usize] = Some(indirect(&mut *c, instance, id)?)
                }
                // Bound host metadata even for code generators producing new immediates.
                if self.decoded.len() == 262144 {
                    self.decoded.clear()
                }
                self.decoded.insert(word, id as u16);
                id as u16
            };
            match &mut shape {
                Shape::Direct(ids) => ids.push(id),
                Shape::Compact(_) => {
                    indices[4 * idx..4 * idx + 4].copy_from_slice(&(id as u32).to_le_bytes())
                }
            }
        }
        if self.free.get(&shape).is_none_or(Vec::is_empty) {
            self.allocate(c, &shape)?
        }
        let row = self.free.get_mut(&shape).unwrap().pop().unwrap();
        self.operands.unwrap().write(&mut *c, row.addr, bytes)?;
        if compact() {
            self.operands.unwrap().write(
                &mut *c,
                row.addr + bytes.len(),
                &indices[..bytes.len()],
            )?;
        }
        let index = base + key as u64;
        table.set(&mut *c, index, Ref::Func(Some(row.run)))?;
        self.slots[key as usize] = Some((shape, row));
        Ok(index as u32)
    }
}
pub fn install(mut c: C, _cpu: u32, key: u32, ptr: u32, mode: u32, budget: u32) -> Result<u32> {
    let n = mode & 63;
    ensure!(
        mode & 192 == 192 && mode < 512 && n > 0 && n <= 32 && n <= budget && ptr != 0,
        "invalid Kiln block request"
    );
    let user = c
        .data_mut()
        .user
        .as_mut()
        .ok_or_else(|| format_err!("no running translator"))?;
    let instance = user.instance;
    let words = user.process.mem.read(ptr, n * 4)?;
    let mut jit = std::mem::take(&mut user.jit);
    let result = jit.translate(&mut c, instance, key, &words);
    c.data_mut().user.as_mut().unwrap().jit = jit;
    result
}

#[test]
fn compact_rows_keep_operators_private_and_stop_on_trap() -> Result<()> {
    let engine = Engine::default();
    let mut store = Store::new(&engine, Vec::<u32>::new());
    let module = template(&engine, 2, true)?;
    let memory = Memory::new(&mut store, MemoryType::new(1, Some(PAGES)))?;
    let address = Global::new(
        &mut store,
        GlobalType::new(ValType::I32, Mutability::Const),
        Val::I32(16),
    )?;
    let table = Table::new(
        &mut store,
        TableType::new(RefType::FUNCREF, 2, None),
        Ref::Func(None),
    )?;
    for id in 0..2u32 {
        let op = Func::wrap(
            &mut store,
            move |mut c: Caller<'_, Vec<u32>>, cpu: u32, operand: u32| {
                c.data_mut().push(cpu + operand);
                id
            },
        );
        table.set(&mut store, id.into(), Ref::Func(Some(op)))?;
    }
    let instance = Instance::new(
        &mut store,
        &module,
        &[memory.into(), address.into(), table.into()],
    )?;
    let first = instance.get_typed_func::<(u32, u32), u32>(&mut store, "0")?;
    let second = instance.get_typed_func::<(u32, u32), u32>(&mut store, "1")?;
    // Row 0 runs both ops. Row 1 stops after its first op. Changing
    // row 0's function index must leave row 1 and its operands intact.
    let words = [11u32, 12, 0, 0, 21, 22, 1, 0];
    memory.write(
        &mut store,
        16,
        &words
            .into_iter()
            .flat_map(u32::to_le_bytes)
            .collect::<Vec<_>>(),
    )?;
    assert_eq!(first.call(&mut store, (100, 2))?, 2);
    assert_eq!(second.call(&mut store, (200, 2))?, 1);
    memory.write(&mut store, 24, &1u32.to_le_bytes())?;
    assert_eq!(first.call(&mut store, (300, 2))?, 1);
    assert_eq!(second.call(&mut store, (400, 2))?, 1);
    assert_eq!(store.data(), &[111, 112, 221, 311, 421]);
    Ok(())
}

impl Compiler {
    // Saved guest blocks reference table indices, not host code pointers.
    // Recreate the same range and let each first invocation JIT on demand.
    pub fn resume(&mut self, c: &mut Store<State>, instance: Instance) -> Result<()> {
        let Some(miss) = instance.get_func(&mut *c, "kiln_miss") else {
            return Ok(());
        };
        let count = instance
            .get_typed_func::<(), u32>(&mut *c, "kiln_slots")?
            .call(&mut *c, ())?;
        if count == 0 {
            return Ok(());
        }
        ensure!(
            matches!(count, 2048 | 16384 | 65536),
            "invalid saved JIT size"
        );
        let table = instance
            .get_table(&mut *c, "__indirect_function_table")
            .unwrap();
        let base = table.grow(&mut *c, count.into(), Ref::Func(Some(miss)))?;
        self.table = Some((table, base));
        self.intrinsics.resize(base as usize, None);
        self.slots.resize(count as usize, None);
        self.selector = Some(instance.get_typed_func::<u32, u32>(&mut *c, "kiln_link")?);
        self.operands = Some(Memory::new(&mut *c, MemoryType::new(0, Some(PAGES)))?);
        Ok(())
    }
}
