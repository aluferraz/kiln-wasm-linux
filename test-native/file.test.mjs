import test from 'node:test'
import assert from 'node:assert/strict'
import {createKernel,readGuestFile,writeGuestFile} from '../index.mjs'

test('Wasm guest binary file helpers preserve permissions and literal paths',async t=>{
  const vm=await createKernel({tty:false})
  t.after(()=>vm.stop())
  await assert.rejects(vm.exec('/missing-command'), /launch failed/)
  assert.equal((await vm.exec('sh',['-c','exit 127'])).exitCode,127)
  const file='/tmp/a file $PATH'
  const value=Buffer.from([0,10,128,255])
  await writeGuestFile(vm,file,'initial')
  await vm.exec('chmod',['640',file])
  await writeGuestFile(vm,file,value)
  assert.deepEqual(await readGuestFile(vm,file),value)
  assert.equal((await vm.exec('stat',['-c','%a',file])).stdout,'640\n')
  await assert.rejects(readGuestFile(vm,'relative'))
  await assert.rejects(writeGuestFile(vm,'/tmp',value))
})
