import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {createKernel} from '../index.mjs'

test('process sessions preserve PTYs, binary streams, environment and signals',{timeout:60000},async t=>{
  const vm=await createKernel()
  t.after(()=>vm.stop())
  const shell=await vm.spawn()
  const text=new Response(shell.output).text()
  await shell.resize(90,32)
  await shell.write('tty; stty size; exit 7\n')
  assert.deepEqual(await shell.ended,{type:'exit',code:7})
  assert.match(await text,/\/dev\/pts\/\d+\s+32 90/)
  const data=randomBytes(512*1024+1)
  const child=await vm.spawn('sh',['-c','cat; printf %s "$TAG" >&2'],{pty:false,env:{TAG:'literal $0'}})
  const result=await Promise.all([
    new Response(child.stdout).bytes(),
    new Response(child.stderr).text(),
    new Response(data).body.pipeTo(child.stdin),
    child.ended
  ])
  assert.deepEqual(Buffer.from(result[0]),data)
  assert.equal(result[1],'literal $0')
  assert.equal(result[3].code,0)
  const [a,b]=await Promise.all([vm.spawn('sleep',['60'],{pty:false}),vm.spawn('true',[],{pty:false})])
  assert.equal((await b.ended).code,0)
  await a.kill(9)
  assert.deepEqual(await a.ended,{type:'signal',signal:9})
  const killed=await vm.exec('sh',['-c','kill -9 $$'])
  assert.equal(killed.signal,9)
  assert.equal(killed.exitCode,null)
  assert.equal((await vm.exec('sh',['-c','exit 137'])).exitCode,137)
  await assert.rejects(vm.spawn('/missing'),{code:'EREMOTE',stage:'exec',guestCode:'ENOENT'})
})
