import test from 'node:test'
import assert from 'node:assert/strict'
import {compiler} from '../web/recompiler.js'

function fixture(){
  const memory=new WebAssembly.Memory({shared:true,initial:1,maximum:65536})
  const regs=new BigUint64Array(memory.buffer)
  const page=new Uint32Array(memory.buffer,4096,1024)
  const slots=[]
  const table={
    get:()=>()=>0,
    grow:()=>8,
    set:(i,fn)=>{slots[i]=fn}
  }
  const exports={kiln_lower:()=>3,kiln_miss:()=>0,__indirect_function_table:table}
  const run=compiler(memory,()=>({exports}))
  function bind(index,address=0xaaaa12345000n){
    regs[31]=address
    return run(0,index,page.byteOffset,128|64|2,10)
  }
  page.set([0xf9400020,0xd65f03c0]) // LDR, RET
  return {bind,page,slots}
}

function trace(t){
  let now=0
  const events=[]
  t.mock.method(performance,'now',()=>now)
  globalThis.__kilnTrace=(name,data)=>events.push({name,data})
  t.after(()=>{
    delete globalThis.__kilnTrace
    delete globalThis.__kilnFlushJit
  })
  return {events,at:time=>{now=time}}
}

test('disabled JIT tracing leaves compiler dispatch and the worker clock alone',t=>{
  const now=t.mock.method(performance,'now',()=>assert.fail('untraced clock read'))
  const {bind,slots}=fixture()
  assert.equal(slots[bind(2)](0,10),2)
  assert.equal(now.mock.callCount(),0)
  assert.equal(globalThis.__kilnFlushJit,undefined)
})

test('worker buckets span instances, close on the first request after 1s and flush once on exit',t=>{
  const {events,at}=trace(t)
  const {bind,slots}=fixture()
  const index=bind(1)
  at(950)
  assert.equal(bind(1),index)
  assert.equal(events.length,0)
  at(1100)
  assert.equal(slots[index](0,10),2) // direct calls do not enter the JS compiler
  assert.equal(events.length,0)
  fixture().bind(2)
  assert.deepEqual(events,[{name:'jit',data:{
    durationMs:1100,elapsedMs:1100,requests:3,tableBinds:3,cacheHits:1,cacheMisses:2,
    packMs:0,moduleMs:0,instanceMs:0,maxModuleMs:0,maxInstanceMs:0,
    compileMs:0,bindMs:0,compactMs:0,compiledBlocks:2,directInstructions:2,
    helperInstructions:2,compactions:0,compactedBlocks:0,discardedBlocks:0,
    evictedBlocks:0,cacheSize:1,tableSlots:65536
  }}])
  at(1250)
  bind(1)
  globalThis.__kilnFlushJit()
  globalThis.__kilnFlushJit()
  assert.equal(events.length,2)
  assert.equal(events[1].data.durationMs,150)
  assert.equal(events[1].data.cacheHits,1)
  assert.equal(events[1].data.compiledBlocks,0)
})

test('speculative drops and compacted bodies are counted separately',t=>{
  const {events,at}=trace(t)
  const {bind,page}=fixture()
  page.set([0xd503201f,0x34000020,0xd65f03c0]) // NOP, CBZ +4, RET
  for(let i=0;i<256;i++)bind(i,BigInt(i)*4096n)
  at(500)
  globalThis.__kilnFlushJit()
  const {data}=events[0]
  assert.equal(data.compiledBlocks,512)
  assert.equal(data.directInstructions,768)
  assert.equal(data.helperInstructions,0)
  assert.equal(data.compactions,1)
  assert.equal(data.compactedBlocks,128)
  assert.equal(data.discardedBlocks,128)
  assert.equal(data.evictedBlocks,0)
  assert.equal(data.cacheSize,384)
})

test('binding excludes compile and retention spans and a broken sink cannot interrupt execution',t=>{
  let clock=0
  const events=[]
  t.mock.method(performance,'now',()=>++clock)
  globalThis.__kilnTrace=(name,data)=>{
    events.push(data)
    throw Error('sink failure')
  }
  t.after(()=>{
    delete globalThis.__kilnTrace
    delete globalThis.__kilnFlushJit
  })
  const {bind,slots}=fixture()
  const index=bind(1)
  bind(1)
  globalThis.__kilnFlushJit()
  assert.equal(events.length,1)
  const {compileMs,compactMs,bindMs,durationMs}=events[0]
  assert.ok(compileMs>0 && compactMs>0 && bindMs>0)
  assert.ok(compileMs+compactMs+bindMs<=durationMs)
  assert.equal(slots[index](0,10),2)
})
