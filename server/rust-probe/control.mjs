// Matched artifact-only Node control. No workers, display, VM or syscalls.
// V8 can defer machine code generation, so compare measured endpoints.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const rss=()=>process.memoryUsage.rss()/1024
const now=()=>performance.now()
const baselineRssKiB=rss()
const retained=[]
const compile=name=>{
  const data=readFileSync('build/rust-probe/'+name+'.wasm')
  const started=now()
  const module=new WebAssembly.Module(data)
  const compileMs=now()-started
  retained.push(module)
  return {module,compileMs,wasmBytes:data.length}
}
const modules=['kernel','a64'].map(name=>{
  const {module,compileMs,wasmBytes}=compile(name)
  const started=now()
  const handles=Array.from({length:64},()=>module)
  const cloneAllMs=now()-started
  retained.push(handles)
  return {kind:name==='a64'?'translator':name,compileMs,wasmBytes,cloneAllMs,
    imports:WebAssembly.Module.imports(module).length,rssKiB:rss()}
})
const init=compile('init'),loop=compile('loop')
const beforeStoresRssKiB=rss()
const started=now()
const tasks=Array.from({length:64},()=>{
  const memory=new WebAssembly.Memory({initial:1,maximum:1,shared:true})
  const bind=mod=>new WebAssembly.Instance(mod.module,{u:{memory}}).exports.run
  return {regs:new BigUint64Array(memory.buffer),init:bind(init),run:bind(loop)}
})
const instantiateAllMs=now()-started
const afterStoresRssKiB=rss()
const runMs=[]
for(let i=0;i<7;i++){
  const t=tasks[i]
  assert.equal(t.regs[8],0n)
  const start=now()
  const prefix=t.init(0,11),retired=t.run(0,8000000)
  runMs.push(now()-start)
  assert.equal(prefix,11)
  assert.equal(retired,8000000)
  assert.equal(t.regs[8],0x748b1260ef498e34n)
  assert.equal(tasks[i+1].regs[8],0n)
}
const afterRunRssKiB=rss()
assert.equal(retained.length,6)
console.log(JSON.stringify({node:process.version,jspiAvailable:!!WebAssembly.Suspending,baselineRssKiB,modules,
  linuxBooted:false,hot:{stores:tasks.length,instancesPerStore:2,sharedModules:2,privateRegisterBytesPerStore:65536,
  compileMs:init.compileMs+loop.compileMs,instantiateAllMs,beforeStoresRssKiB,afterStoresRssKiB,
  afterRunRssKiB,arm64InstructionsPerRun:8000011,result:'748b1260ef498e34',runMs}},null,2))
