import { createKernel } from '../index.mjs'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'

const guest=await readFile(new URL('../build/extra/usr/bin/a64',import.meta.url))
const mod=await WebAssembly.compile(guest)
const absent=['cpu_step','exec_a64','exec_fpsimd','kiln_step']
for(const name of absent)assert.ok(!guest.includes(Buffer.from(name)))
assert.ok(WebAssembly.Module.imports(mod).some(x=>x.module==='kiln'&&x.name==='run'))
const start=performance.now()
const vm=await createKernel({tty:false,cpus:2,mem:512})
try{
  const bootMs=performance.now()-start
  const observations=[]
  for(const file of ['hot','share','mmcheck','threads','fork']){
    const before=performance.now()
    const r=await vm.exec('/opt/arm64/'+file,[],{env:{KILN_JIT_STATS:'1'}})
    assert.equal(r.exitCode,0,r.stderr)
    assert.match(r.stderr,/kiln jit blocks=/)
    if(file==='hot')assert.equal(r.stdout.trim(),'748b1260ef498e34')
    observations.push({file,ms:Math.round(performance.now()-before),output:r.stdout.trim(),counters:r.stderr.trim().split('\n')})
  }
  console.log(JSON.stringify({bootMs:Math.round(bootMs),absent,observations},null,2))
}finally{await vm.stop()}
