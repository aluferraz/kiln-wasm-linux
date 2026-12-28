// Time real commands in a Linux VM. Each exec gets a new JIT instance.
import {createKernel} from '../native.mjs'
import assert from 'node:assert/strict'
const vm=await createKernel({tty:false,distro:'debian',mem:768})
try{
  for(const [file,args,expected] of [
    ['/usr/bin/id',['-u'],'0'],
    ['/usr/bin/seq',['1','10000'],'10000'],
    ['/usr/bin/dpkg-query',['-W','libc6'],'libc6'],
    ['/usr/bin/sha256sum',['/usr/bin/dpkg'],'/usr/bin/dpkg']
  ]){
    const samples=[]
    for(let i=0;i<5;i++){
      const t=performance.now()
      const r=await vm.exec(file,args)
      samples.push(Math.round(performance.now()-t))
      assert.equal(r.exitCode,0,r.stderr)
      assert.ok(r.stdout.includes(expected))
    }
    console.log(JSON.stringify({file,samples,medianMs:[...samples].sort((a,b)=>a-b)[2]}))
  }
}finally{await vm.stop()}
