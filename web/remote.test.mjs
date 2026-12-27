import {test} from 'node:test'
import assert from 'node:assert/strict'
import {controller,frames} from './remote.js'
import {manualConsoles} from '../network/consoles.mjs'

test('preserve binary frames across arbitrary pipe boundaries',async()=>{
  const bytes=Buffer.from([86,0,0,0,3,0,1,255,65,0,0,0,1,128])
  for(let i=1;i<=bytes.length;i++){
    const parts=[],results=[]
    for(let j=0;j<bytes.length;j+=i) parts.push(bytes.subarray(j,j+i))
    await frames(parts,(t,b)=>results.push([t,...b]))
    assert.deepEqual(results,[['V',0,1,255],['A',128]])
  }
  await assert.rejects(frames([bytes.slice(0,-1)],()=>{}),/Truncated/)
  await assert.rejects(frames([Buffer.from([86,255,255,255,255])],()=>{}),/Invalid/)
})
test('combine analog controls and keyboard into a little-endian record',()=>{
  const pad={buttons:{6:{value:.5},9:{pressed:true}},axes:[1,-1,0,0]}
  assert.deepEqual([...controller(pad,new Set(['KeyX','ArrowDown']))],
    [129,16,0,0,128,0,255,127,1,128,0,0,0,0])
})
test('manual address opens only after a matching console reply, expires, and stays user-specific',()=>{
  for(const [port,model,version] of [[987,'PS4','00020020'],[9302,'PS5','00030010']]){
    let now=0
    const allow=manualConsoles(()=>now)
    const probe={op:'udp',hostname:'192.168.20.4',port}
    const stream={...probe,port:9296}
    assert.equal(allow(stream),undefined)
    for(const hostname of ['127.0.0.1','169.254.169.254','10.0.0.2,10.0.0.3'])
      assert.equal(allow({...probe,hostname}),undefined)
    const guard=allow(probe)
    assert.throws(()=>guard.check(Buffer.from('WAKEUP')))
    guard.check(Buffer.from('SRCH * HTTP/1.1\ndevice-discovery-protocol-version:'+version+'\n\0'))
    assert.throws(()=>guard.reply(Buffer.from('HTTP/1.1 200 OK')))
    guard.reply(Buffer.from('HTTP/1.1 620 Server Standby\nhost-type:'+model+'\ndevice-discovery-protocol-version:'+version+'\n'))
    assert.ok(allow(stream))
    assert.equal(allow({...stream,port:443}),undefined)
    assert.equal(manualConsoles()(stream),undefined)
    now+=120001
    assert.equal(allow(stream),undefined)
  }
})
