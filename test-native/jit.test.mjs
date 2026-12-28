import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createKernel} from '../native.mjs'
import {compiler,emitBlock} from '../web/recompiler.js'

test('runtime requires a block compiler, with no fallback entry point',async()=>{
  const bytes=await readFile(new URL('../build/extra/usr/bin/a64',import.meta.url))
  const module=await WebAssembly.compile(bytes)
  assert.ok(WebAssembly.Module.imports(module).some(x=>x.module==='kiln'&&x.name==='run'))
  assert.ok(WebAssembly.Module.exports(module).some(x=>x.name==='kiln_lower'))
  for(const name of ['cpu_step','exec_a64','kiln_step','exec_fpsimd']){
    assert.equal(bytes.includes(Buffer.from(name)),false,name)
  }
  await assert.rejects(createKernel({jit:false}),/JIT/)
})

test('register arithmetic and backward branches compile without helpers',()=>{
  // MOV W0,7; ADD X1,X1,X0; SUB W0,W0,1; CBNZ W0,...
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const regs=new BigUint64Array(memory.buffer)
  const run=(words,address,budget)=>{
    const {binary,ids}=emitBlock(words,BigInt(address),()=>{throw Error('unexpected helper')})
    assert.deepEqual(ids,[])
    const module=new WebAssembly.Module(binary)
    return new WebAssembly.Instance(module,{u:{memory}}).exports.run(0,budget)
  }
  assert.equal(run([0x528000e0],0,12),1)
  const loop=[0x8b000021,0x51000400,0x35ffffc0]
  assert.equal(run(loop,4,9),9)
  assert.equal(regs[31],4n)
  assert.equal(run(loop,4,30),12)
  assert.equal(regs[1],28n)
  assert.equal(regs[31],16n)
})

test('guest compiles cold code, hot loops, pthreads and shared pages',{timeout:90000},async t=>{
  const vm=await createKernel({tty:false,mem:512})
  t.after(()=>vm.stop())
  const r=await vm.exec('/opt/arm64/hot',[],{env:{KILN_JIT_STATS:'1'}})
  assert.equal(r.exitCode,0,r.stderr)
  assert.equal(r.stdout.trim(),'748b1260ef498e34')
  assert.match(r.stderr,/kiln jit blocks=[1-9]\d* retired=8000\d+/)
  const threads=await vm.exec('/opt/arm64/threads')
  assert.equal(threads.exitCode,0,threads.stderr)
  assert.match(threads.stdout,/total=4000 mutex=4000 tls=99,21,24/)
  const shared=await vm.exec('/opt/arm64/share')
  assert.equal(shared.exitCode,0,shared.stderr)
  assert.match(shared.stdout,/anonymous and file mappings passed/)
})

test('generated add/sub flags match signed and unsigned arithmetic on boundaries',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const regs=new BigUint64Array(memory.buffer)
  for(const width of [32,64])for(const subtract of [0,1]){
    const mask=(1n<<BigInt(width))-1n,sign=1n<<BigInt(width-1)
    const ins=((width===64?0x80000000:0)|(subtract<<30)|0x2b010000)>>>0
    const {binary}=emitBlock([ins],0n,()=>assert.fail('wanted direct lowering'))
    const {run}=new WebAssembly.Instance(new WebAssembly.Module(binary),{u:{memory}}).exports
    for(const x of [0n,1n,sign-1n,sign,mask])for(const y of [0n,1n,sign-1n,sign,mask]){
      regs[0]=x;regs[1]=y;run(0,1)
      const full=subtract?x-y:x+y
      const v=full&mask
      const signed=BigInt.asIntN(width,x)+(subtract?-1n:1n)*BigInt.asIntN(width,y)
      const expected=(v&sign?8:0)|(v===0n?4:0)|((subtract?x>=y:full>mask)?2:0)|((signed < -sign || signed>=sign)?1:0)
      assert.equal(regs[0],v)
      assert.equal(new DataView(memory.buffer).getUint32(256,true)>>>28,expected)
    }
  }
})

test('grouped Wasm blocks retain PC and relocate helper indices across LEB boundaries',async()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const view=new DataView(memory.buffer)
  let next=0, actual=[]
  const exports={
    kiln_lower:()=>next++,
    __indirect_function_table:{get:id=>(cpu,ins)=>{actual.push(id);return 0}}
  }
  const run=compiler(memory,()=>({exports}))
  // The first 128 blocks become a single compacted module once the
  // next 128 displace them. Each contributes two distinct helpers.
  new Uint32Array(memory.buffer,1024,2).set([0xf9400020,0xf9400421])
  for(let i=0;i<256;i++){
    view.setBigUint64(248,BigInt(i*8),true)
    assert.equal(run(0,i+1,1024,2,2),2)
  }
  actual=[]
  for(let i=0;i<128;i++){
    assert.equal(run(0,i+1,0,0,2),2)
    assert.equal(view.getBigUint64(248,true),BigInt(i*8+8))
  }
  assert.deepEqual(actual,Array.from({length:256},(_,i)=>i))
})

test('same-page successors compile together and are checked before execution',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const view=new DataView(memory.buffer)
  const page=new Uint32Array(memory.buffer,65536-4096)
  const lowered=[],executed=[]
  const exports={
    kiln_lower:ins=>{lowered.push(ins);return ins},
    __indirect_function_table:{get:id=>()=>{executed.push(id);return 0}}
  }
  const run=compiler(memory,()=>({exports}))
  const base=0xaaaa12345000n
  function enter(index,key,size,budget=size){
    view.setBigUint64(248,base+BigInt(index*4),true)
    return run(0,key,page.byteOffset+index*4,64|size,budget)
  }
  // CBZ W0,+12, then two paths ending in RET or the page boundary.
  page.set([0x34000060,0xf9400020,0xd65f03c0,0xf9400421,0xf9400822],1019)
  assert.equal(enter(1019,1,1),1)
  assert.deepEqual(lowered,[0xf9400020,0xf9400421,0xf9400822])
  assert.deepEqual(executed,[])
  assert.equal(view.getBigUint64(248,true),base+4088n)
  assert.equal(enter(1022,2,2),2)
  assert.equal(lowered.length,3)
  assert.deepEqual(executed,[0xf9400421,0xf9400822])
  assert.equal(view.getBigUint64(248,true),base+4096n)
  // A budget truncation or code modification must miss the speculative entry.
  assert.equal(enter(1022,3,1),1)
  assert.deepEqual(executed.slice(2),[0xf9400421])
  page[1020]=0xf9400c23
  assert.equal(enter(1020,4,2),2)
  assert.equal(executed.at(-1),0xf9400c23)
  assert.throws(()=>enter(1023,5,2),/crosses page/)
})

test('direct table dispatch preserves original imports and survives slot reuse and compaction',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const table=new WebAssembly.Table({element:'anyfunc',initial:7})
  const run=compiler(memory,()=>({exports:{__indirect_function_table:table}}))
  const view=new DataView(memory.buffer)
  const page=new Uint32Array(memory.buffer,4096,1024)
  // Each block ends with an indirect return. Changing MOVZ at the same
  // address must replace its old entry, even during a later compaction.
  const install=(slot,value)=>{
    page.set([0xd2800000|(value<<5),0xd65f03c0])
    view.setBigUint64(248,0x400000n,true)
    return run(0,slot,4096,128|64|2,10)
  }
  const call=index=>{
    assert.equal(table.get(index)(0,10),2)
    return view.getBigUint64(0,true)
  }
  const first=install(5,17)
  assert.equal(first,12)
  assert.equal(call(first),17n)
  assert.equal(install(5,99),first)
  assert.equal(call(first),99n)
  const stable=install(8,42)
  const original=table.get(stable)
  for(let i=0;i<300;i++)install(5,100+i)
  assert.notEqual(table.get(stable),original)
  assert.equal(call(stable),42n)
  assert.equal(call(first),399n)
  assert.equal(table.get(6),null)
  assert.equal(table.length,65543)
  assert.throws(()=>install(65536,1),/Invalid block slot/)
  assert.throws(()=>run(0,0,4096,128|2,10),/Invalid block slot/)
})

test('desktop table covers the extended set without changing normal table limits',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const table=new WebAssembly.Table({element:'anyfunc',initial:3})
  const bind=compiler(memory,()=>({exports:{__indirect_function_table:table}}))
  const view=new DataView(memory.buffer)
  view.setBigUint64(248,0x1000n,true)
  new Uint32Array(memory.buffer,4096,2).set([0xd2800120,0xd65f03c0])
  const flags=256|128|64|2
  assert.throws(()=>bind(0,0,4096,256|2,10),/Invalid desktop cache mode/)
  const index=bind(0,262143,4096,flags,10)
  assert.equal(index,262146)
  assert.equal(table.length,262147)
  assert.equal(table.get(index)(0,10),2)
  assert.equal(view.getBigUint64(0,true),9n)
  assert.throws(()=>bind(0,262144,4096,flags,10),/Invalid block slot/)
})
