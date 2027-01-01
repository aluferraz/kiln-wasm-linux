//! Straight-line Wasm block compilation for Kiln's AArch64 translator.
//! The translator selects intrinsics and checks execution permissions, page
//! versions and budgets. Identical sequences of direct calls can share code
//! even when their operands differ. Only the private operand rows change.
use super::*;
use std::collections::HashMap;
use wasm_encoder as w;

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
    free: HashMap<Vec<u16>, Vec<Row>>,
    slots: Vec<Option<(Vec<u16>, Row)>>,
}

const PAGES: u32 = 2048;

fn rows(n: u32) -> u32 {
    match n {
        1..=5 => 16,
        6..=8 => 4,
        _ => 1,
    }
}

fn template(engine: &Engine, n: u32) -> Result<Module> {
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
    functions.function(0);
    let mut f = w::Function::new([]);
    for i in 0..n {
        imports.import("u", &i.to_string(), w::EntityType::Function(0));
        // op(cpu, operand). Stop at a taken branch or architectural trap.
        for op in [
            LocalGet(0),
            LocalGet(1),
            I32Load(w::MemArg {
                offset: (4 * i).into(),
                align: 2,
                memory_index: 0,
            }),
            Call(i),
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
    for i in 0..rows(n) {
        // One function pointer per independent operand row. All rows in this
        // instance use exactly the same ordered sequence of operation imports.
        functions.function(0);
        exports.export(&i.to_string(), w::ExportKind::Func, n + 1 + i);
        let mut wrapper = w::Function::new([]);
        for op in [
            LocalGet(0),
            GlobalGet(0),
            I32Const((i * 4 * n) as i32),
            I32Add,
            Call(n),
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
    fn allocate(&mut self, c: &mut C, shape: &[u16]) -> Result<()> {
        let n = shape.len() as u32;
        let module = match self.templates.get(&n) {
            Some(m) => m.clone(),
            None => {
                let mut entry = c.data().machine.templates[n as usize - 1].lock().unwrap();
                let m = if let Some(m) = entry.as_ref() {
                    m.clone()
                } else {
                    let m = template(c.engine(), n)?;
                    *entry = Some(m.clone());
                    m
                };
                self.templates.insert(n, m.clone());
                m
            }
        };
        let mem = self.operands.unwrap();
        let base = self.next;
        let end = base + rows(n) as usize * shape.len() * 4;
        let size = mem.data_size(&*c);
        if end > size {
            mem.grow(&mut *c, (end - size).div_ceil(65536) as u64)?;
        }
        let address = Global::new(
            &mut *c,
            GlobalType::new(ValType::I32, Mutability::Const),
            Val::I32(base as i32),
        )?;
        let mut imports = Vec::with_capacity(shape.len() + 2);
        imports.push(mem.into());
        imports.push(address.into());
        for &id in shape {
            imports.push(self.intrinsics[id as usize].unwrap().into());
        }
        let block = Instance::new(&mut *c, &module, &imports)?;
        let pool = self.free.entry(shape.to_vec()).or_default();
        for index in 0..rows(n) {
            let run = block.get_func(&mut *c, &index.to_string()).unwrap();
            pool.push(Row {
                run,
                addr: base + index as usize * shape.len() * 4,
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
        let mut shape = Vec::with_capacity(bytes.len() / 4);
        for chunk in bytes.chunks_exact(4) {
            let word = u32::from_le_bytes(chunk.try_into().unwrap());
            let id = if let Some(id) = self.decoded.get(&word) {
                *id
            } else {
                let id = self.selector.as_ref().unwrap().call(&mut *c, word)?;
                ensure!((id as u64) < base, "intrinsic points into block cache");
                if self.intrinsics[id as usize].is_none() {
                    self.intrinsics[id as usize] = Some(indirect(&mut *c, instance, id)?)
                }
                // Bound host metadata even for code generators producing new immediates.
                if self.decoded.len() == 262144 {
                    self.decoded.clear()
                }
                self.decoded.insert(word, id as u16);
                id as u16
            };
            shape.push(id);
        }
        if self.free.get(&shape).is_none_or(Vec::is_empty) {
            self.allocate(c, &shape)?
        }
        let row = self.free.get_mut(&shape).unwrap().pop().unwrap();
        self.operands.unwrap().write(&mut *c, row.addr, bytes)?;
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
