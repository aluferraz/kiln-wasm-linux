import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createKernel} from '../native.mjs'
import {emitBlock} from '../web/recompiler.js'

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
  const {compiler}=await import('../web/recompiler.js')
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const view=new DataView(memory.buffer)
  let next=0, actual=[]
  const exports={
    kiln_lower:()=>next++,
    __indirect_function_table:{get:id=>(cpu,ins)=>{actual.push(id);return 0}}
  }
  const run=compiler(memory,()=>({exports}))
  // Two helper calls per block, 256 distinct imported functions in one group.
  new Uint32Array(memory.buffer,1024,2).set([0xf9400020,0xf9400421])
  for(let i=0;i<128;i++){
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
