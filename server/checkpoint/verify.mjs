// Run with a JSPI-capable Node. Each guest starts in a new process.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,truncateSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createKernel} from '../../native.mjs'
import {checkpoint as openCheckpoint} from './index.mjs'

if(process.argv[2]==='--guest'){
  const [, , ,directory,distro,action]=process.argv
  const vm=await createKernel({tty:false,distro,checkpoint:action==='plain'?undefined:directory,
    safe:action==='changed',timeout:30000})
  try{
    const cmd='test ! -e /tmp/checkpoint-marker && touch /tmp/checkpoint-marker && cat /proc/sys/kernel/random/boot_id'
    const result=await vm.exec('/bin/sh',['-c',cmd])
    assert.equal(result.exitCode,0,result.stderr)
    const id=result.stdout.trim()
    assert.match(id,/^[0-9a-f-]{36}$/)
    const {bootMs,checkpoint}=vm.metrics()
    console.log(JSON.stringify({action,bootMs,checkpoint,id}))
  }finally{await vm.stop()}
}else{
  const dir=mkdtempSync(join(tmpdir(),'kiln-checkpoint-'))
  const distro=process.argv[2]??'none'
  const ids=new Set()
  function run(action,expected){
    const child=spawnSync(process.execPath,[...process.execArgv,import.meta.filename,'--guest',dir,distro,action],
      {encoding:'utf8',timeout:60000})
    if(action==='damaged'){
      assert.notEqual(child.status,0)
      assert.match(child.stderr,/Damaged Kiln checkpoint/)
      return
    }
    assert.equal(child.status,0,child.stderr)
    const row=JSON.parse(child.stdout)
    assert.equal(row.checkpoint?.mode,expected)
    assert(!ids.has(row.id),'Duplicate Linux boot ID')
    ids.add(row.id)
    console.log(JSON.stringify(row))
    return row.checkpoint
  }
  try{
    assert.throws(()=>openCheckpoint('relative'),/absolute/)
    run('plain')
    const baseline=run('first','captured')
    assert.equal(run('second','restored').key,baseline.key)
    assert.equal(run('third','restored').key,baseline.key)
    assert.notEqual(run('changed','captured').key,baseline.key)
    truncateSync(join(dir,baseline.key+'.kcp'),64)
    run('damaged')
    console.log(JSON.stringify({distro,uniqueBootIds:ids.size,corruptionRejected:true}))
  }finally{rmSync(dir,{recursive:true,force:true})}
}
