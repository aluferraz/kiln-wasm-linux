import test from 'node:test'
import assert from 'node:assert/strict'
import {compiler} from '../web/recompiler.js'
import {readFile} from 'node:fs/promises'
import {codeStore,waits,translatorRegistry} from '../web/lanes.js'

test('shared hot code relocates ADR, ADRP, calls and loop exits, retaining private state',()=>{
  const runtime={}
  const patterns=[
    [0x94000002], // BL +8
    [0x10000060,0x14000001], // ADR X0,+12
    [0xb0000001,0x14000001], // ADRP X1,next page
    [0x51000442,0x35ffffe2], // SUB W2,1 / CBNZ
    [0xf9400020,0x14000001] // LDR via a per-instance helper
  ]
  function worker(seed,abi=runtime){
    const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
    const regs=new BigUint64Array(memory.buffer)
    const table=[]
    const metrics={reuses:0,bindings:0}
    const exports={
      kiln_slots:()=>2048,kiln_link:()=>1,kiln_reused:()=>8,kiln_lower:()=>1,kiln_miss:()=>0,
      __indirect_function_table:{
        grow:()=>1,set:(n,f)=>table[n]=f,
        get:()=>()=>{regs[0]=seed;regs[31]+=4n;return 0}
      }
    }
    const bind=compiler(memory,()=>({exports}),abi,metrics)
    return {regs,metrics,install(slot,addr,words){
      regs[31]=addr
      const ptr=4096+Number(addr&4095n)
      new Uint32Array(memory.buffer,ptr,words.length).set(words)
      return table[bind(0,slot,ptr,192|words.length,32)]
    }}
  }
  const first=worker(11n)
  for(let i=0;i<768;i++)first.install(i,0x100000n+BigInt(i*4096),patterns[i%5])
  const second=worker(97n)
  const base=0xffff1234000011a0n
  for(let i=0;i<24;i++)second.install(i,base+BigInt((i+1)*4096),patterns[0])
  assert.equal(second.metrics.bindings,1)
  for(let i=0;i<patterns.length;i++){
    second.regs[2]=3n
    const fn=second.install(50+i,base,patterns[i])
    assert.equal(fn(0,32),[1,2,2,6,2][i])
    assert.equal(second.regs[31],base+8n)
    if(i===0)assert.equal(second.regs[30],base+4n)
    if(i===1)assert.equal(second.regs[0],base+12n)
    if(i===2)assert.equal(second.regs[1],(base&-4096n)+4096n)
    if(i===3)assert.equal(second.regs[2],0n)
    if(i===4)assert.equal(second.regs[0],97n)
  }
  assert.equal(first.regs[0],0n)
  assert.equal(second.metrics.reuses,6)
  assert.equal(second.metrics.shared,6)
  second.install(50,base,[0x94000003])
  assert.equal(second.metrics.reuses,6)
  const unrelated=worker(77n,{})
  for(let i=0;i<32;i++)unrelated.install(i,base+BigInt(i*4096),patterns[0])
  assert.equal(unrelated.metrics.reuses,0)
})

test('module cache verifies bytes after a fingerprint collision, enforces byte limit',()=>{
  const header=[0,97,115,109,1,0,0,0]
  const data=Uint8Array.from([...header,0,0x81,2,0,...new Array(256).fill(0)])
  const cache=codeStore(400)
  const before=cache.compile(data)
  assert.equal(cache.compile(data.slice()),before)
  data[15]=1
  assert.notEqual(cache.compile(data),before)
  assert.equal(cache.stats().entries,1)
  assert.ok(cache.stats().bytes<=400)
})

test('synchronous wait fallback handles mismatched values and zero timeout after growth',()=>{
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:2})
  const {park32,park64}=waits(memory,false)
  assert.equal(park32(0,1,-1n),1)
  memory.grow(1)
  assert.equal(park64(65536,0n,0n),2)
})

test('translator identity survives a structured clone only for identical binaries',async()=>{
  const bytes=await readFile(new URL('../build/extra/usr/bin/a64',import.meta.url))
  const registry=translatorRegistry()
  const module=await WebAssembly.compile(bytes)
  const owner=registry.accept(module,bytes)
  assert.ok(owner.imageBytes.buffer instanceof SharedArrayBuffer)
  const other=structuredClone(owner)
  assert.notEqual(other.module,module)
  assert.equal(registry.accept(other.module,other.imageBytes).module,module)
  const changed=Buffer.concat([bytes,Buffer.from([0,2,1,65])])
  const alt=await WebAssembly.compile(changed)
  assert.equal(registry.accept(alt,changed).module,alt)
  assert.equal(registry.stats(),1)
})
