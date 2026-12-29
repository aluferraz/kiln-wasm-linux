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

test('conditional selects and signed/unsigned bitfield aliases lower directly',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const regs=new BigUint64Array(memory.buffer)
  const build=ins=>{
    const {binary}=emitBlock([ins>>>0],0n,()=>assert.fail('unexpected helper'))
    return new WebAssembly.Instance(new WebAssembly.Module(binary),{u:{memory}}).exports.run
  }
  for(const width of [32,64]){
    const size=width===64?0x80000000:0
    const mask=x=>BigInt.asUintN(width,x)
    for(const inv of [0,1])for(const inc of [0,1]){
      // EQ, Rn=1, Rm=2, Rd=2 tests an aliased destination.
      const select=build(size|0x1a820022|(inv<<30)|(inc<<10))
      regs[1]=0xfffffffffffffff9n
      for(const eq of [true,false]){
        regs[2]=123n
        regs[32]=eq?1n<<30n:0n
        select(0,1)
        const alt=inv?(inc?-123n:~123n):(inc?124n:123n)
        assert.equal(regs[2],mask(eq?regs[1]:alt))
      }
    }
    for(const r of [0,3,15,width-1])for(const s of [0,7,20,width-1])for(const unsigned of [0,1]){
      const extract=build(size|0x13000020|(unsigned<<30)|(width===64?1<<22:0)|(r<<16)|(s<<10))
      for(const v of [0n,0xffffffffffffffffn,0x8000aa557f80ab42n]){
        regs[1]=v
        extract(0,1)
        const extend=unsigned?BigInt.asUintN:BigInt.asIntN
        const field=extend(s+1,v)
        assert.equal(regs[0],mask(r>s?field<<BigInt(width-r):field>>BigInt(r)))
      }
    }
  }
})

test('PC literals preserve signed LEB boundaries and full 64-bit addresses',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const regs=new BigUint64Array(memory.buffer)
  for(const address of [60n,8188n,0xfffffffcn,0xaaaa12345000n,1n<<60n,0xfffffffffffffffen]){
    const {binary}=emitBlock([0xf9400020],address,()=>7)
    const u={memory,0(){assert.equal(regs[31],address);return 0}}
    new WebAssembly.Instance(new WebAssembly.Module(binary),{u}).exports.run(0,1)
    assert.equal(regs[31],BigInt.asUintN(64,address+4n))
  }
})

test('logical masks rotate and replicate, and flag-setting forms discard writes to ZR',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const regs=new BigUint64Array(memory.buffer)
  const run=ins=>{
    const {binary}=emitBlock([ins>>>0],0n,()=>assert.fail('wanted logical lowering'))
    new WebAssembly.Instance(new WebAssembly.Module(binary),{u:{memory}}).exports.run(0,1)
  }
  // 8-bit element of 0b00000111 rotated right once, ORRed with XZR.
  const imm=(1<<16)|(0x32<<10)|(31<<5)
  run(0xb2000000|imm)
  assert.equal(regs[0],0x8383838383838383n)
  run(0x32000000|imm|31)
  assert.equal(regs[34],0x83838383n)
  regs[32]=0xf0000000n
  run(0xf240001f|(1<<16)) // TST X0, #0x8000000000000000
  assert.equal(regs[32],0x80000000n)
  run(0x7200001f|(2<<16)) // TST W0, #0x40000000
  assert.equal(regs[32],0x40000000n)
  assert.equal(regs[34],0x83838383n)
  run(0xaa0003e1) // MOV X1, X0
  assert.equal(regs[1],regs[0])
  run(0xea210002) // BICS X2, X0, X1
  assert.equal(regs[2],0n)
  assert.equal(regs[32],0x40000000n)
})

test('helper exits count prior iterations only when the block loops',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const regs=new BigUint64Array(memory.buffer)
  const base=0xaaaa12345000n
  const run=(words,stop)=>{
    const {binary}=emitBlock(words,base,()=>7)
    const u={memory,0:()=>--stop===0}
    return new WebAssembly.Instance(new WebAssembly.Module(binary),{u}).exports.run(0,32)
  }
  // LDR, B -4. Stop at the third load before taking the branch.
  assert.equal(run([0xf9400020,0x17ffffff],3),5)
  assert.equal(regs[31],base)
  assert.equal(run([0xd503201f,0xf9400020,0x14000002],1),2)
  assert.equal(regs[31],base+4n)
  assert.equal(run([0xd503201f,0xf9400020,0x14000002],2),3)
  assert.equal(regs[31],base+16n)
})

test('cached arithmetic keeps both halves of a word and excludes PC-relative values',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const regs=new BigUint64Array(memory.buffer)
  const words=new Uint32Array(memory.buffer,4096,2)
  const run=compiler(memory,()=>({exports:{}}))
  for(const address of [0x1000n,0xaaaa12345000n]){
    for(const value of [5,2053,5]){
      // MOVZ X0, value followed by ADR X1, .  Only bit 16 changes.
      words.set([0xd2800000|(value<<5),0x10000001])
      regs[31]=address
      assert.equal(run(0,1,4096,2,2),2)
      assert.equal(regs[0],BigInt(value))
      assert.equal(regs[1],address+4n)
    }
  }
})

test('cold linked branches execute from immutable operands before and after compaction',async t=>{
  const memory=new WebAssembly.Memory({shared:true,initial:512,maximum:65536})
  const {instance}=await WebAssembly.instantiate(await readFile(new URL('../build/extra/usr/bin/a64',import.meta.url)),{
    env:{memory},kiln:{run:assert.fail},linux:{syscall:assert.fail,get_thread_area:assert.fail,copy_siginfo:assert.fail}
  })
  const run=compiler(memory,()=>instance)
  const cpu=20<<20, page=cpu+4096
  const regs=new BigUint64Array(memory.buffer,cpu)
  const code=new Uint32Array(memory.buffer,page,1024)
  const table=instance.exports.__indirect_function_table
  const Module=WebAssembly.Module
  const calls=t.mock.method(WebAssembly,'Module',function(bytes){return new Module(bytes)})
  const slots=[]
  const branches=[
    [0x94000003,12n,4n], // BL
    [0x17ffffff,-4n,88n], // B backwards
    [0xd63f03c0,88n,4n], // BLR X30 reads the old link register
    [0x34000040,8n,88n], // CBZ W0 ignores X0 high bits
    [0xb4000040,4n,88n], // CBZ X0
    [0xb7000040,8n,88n], // TBNZ X0,32
    [0x54000041,8n,88n]  // B.NE
  ]
  const check=i=>{
    regs[0]=1n<<32n
    regs[30]=88n
    regs[31]=BigInt(i*4+4096)
    const [,delta,link]=branches[i%branches.length]
    const addr=regs[31]
    assert.equal(table.get(slots[i])(cpu,32),1)
    assert.equal(regs[31],delta===88n?88n:addr+delta)
    assert.equal(regs[30],link===4n?addr+link:link)
  }
  for(let i=0;i<260;i++){
    regs[31]=BigInt(i*4+4096)
    code[i]=branches[i%branches.length][0]
    slots.push(run(cpu,i,page+i*4,193,32))
    code[i]=0
    check(i)
  }
  // One length template, one optimized group of 128 blocks.
  assert.ok(calls.mock.callCount()<=2)
  for(let i=0;i<260;i++)check(i)
})

test('bounded JIT admits reused slots, discards cold links and never evicts a replacement',async()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:512,maximum:65536})
  const {instance}=await WebAssembly.instantiate(await readFile(new URL('../build/extra/usr/bin/a64',import.meta.url)),{
    env:{memory},kiln:{run:assert.fail},linux:{syscall:assert.fail,get_thread_area:assert.fail,copy_siginfo:assert.fail}
  })
  const table=instance.exports.__indirect_function_table
  const base=table.length
  const exports={...instance.exports,kiln_slots:()=>2048,kiln_shape:undefined,kiln_reused:i=>i!==3}
  const bind=compiler(memory,()=>({exports}))
  const cpu=20<<20, ptr=cpu+4096
  const regs=new BigUint64Array(memory.buffer,cpu)
  const code=new Uint32Array(memory.buffer,ptr,1)
  function install(slot,n){
    regs[31]=BigInt(n*4096)
    code[0]=0x14000002
    return bind(cpu,slot,ptr,193,32)
  }
  const cold=install(3,1)
  install(4,2)
  const replacement=install(4,3)
  const hot=install(5,4)
  const linked=table.get(hot)
  for(let i=6;i<800;i++)install(i,i)
  assert.equal(table.length,base+2048)
  assert.equal(table.get(cold),exports.kiln_miss)
  assert.notEqual(table.get(hot),linked)
  for(const [slot,n] of [[replacement,3],[hot,4]]){
    regs[31]=BigInt(n*4096)
    assert.equal(table.get(slot)(cpu,32),1)
    assert.equal(regs[31],BigInt(n*4096+8))
  }
  assert.throws(()=>install(2048,800),/Invalid block slot/)
  for(let i=800;i<2900;i++)install(6+i%2000,i)
  assert.equal(table.get(hot),exports.kiln_miss)
  assert.equal(table.get(replacement),exports.kiln_miss)
})
