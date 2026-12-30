// Compare the same distro binaries after a warm-up on a single VM.
// Each exec still gets a fresh address space. Time includes launch and exit.
import assert from 'node:assert/strict'
import {createKernel} from '../../native.mjs'

const vm=await createKernel({tty:false,distro:'debian',mem:768})
try{
  for(const [file,args] of [['/usr/bin/id',['-u']],['/usr/bin/dpkg-query',['-W','libc6']]]){
    const samplesMs={0:[],1:[]}
    let ref
    for(const mode of ['warm','0','1','1','0','1','0','0','1']){
      const t=performance.now()
      const r=await vm.exec(file,args,{env:{KILN_PRIVATE_FILE_MAP:mode==='warm'?'0':mode,KILN_JIT_CACHE:'desktop',KILN_CACHE_MIB:'32'}})
      const elapsed=Math.round(performance.now()-t)
      assert.equal(r.exitCode,0,r.stderr)
      ref??=r.stdout
      assert.equal(r.stdout,ref)
      if(mode!=='warm')samplesMs[mode].push(elapsed)
    }
    console.log(JSON.stringify({file,samplesMs}))
  }
}finally{await vm.stop()}
