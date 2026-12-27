import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checksum} from '../web/.lowland/network/ip.ts'
import {udpGateway} from './udp.mjs'

function request(ip,port,source=51111,command='SRCH') {
  const version=port===987?'00020020':'00030010'
  const payload=new TextEncoder().encode(command+' * HTTP/1.1\ndevice-discovery-protocol-version:'+version+'\n\0')
  const frame=new Uint8Array(42+payload.length)
  frame.set([8,0,69],12)
  frame[22]=64
  frame[23]=17
  frame.set([192,0,2,2],26)
  frame.set(ip.split('.').map(Number),30)
  const view=new DataView(frame.buffer)
  view.setUint16(16,payload.length+28)
  view.setUint16(24,checksum(frame.subarray(14,34)))
  view.setUint16(34,source)
  view.setUint16(36,port)
  view.setUint16(38,payload.length+8)
  frame.set(payload,42)
  return frame
}
test('discovery replies preserve source IP and port for both forms of broadcast',async()=>{
  const consoles=['192.168.1.4','10.1.2.3']
  const sent=[],received=[]
  let closed=0
  const route=udpGateway({consoles,async connectUdp(target){
    let read=false
    return {
      close(){closed++},
      write(bytes){sent.push([target,bytes])},
      read(){
        if(read)return {done:true}
        read=true
        return {value:Uint8Array.of(10,20)}
      }
    }
  }})
  for(const [addr,port,source] of [['255.255.255.255',987,51111],['192.0.2.255',9302,51112]]){
    const frame=request(addr,port,source)
    assert.ok(route(frame,packet=>received.push(packet)))
    frame.fill(0) // Ethernet device reuses its buffer after the callback.
  }
  await new Promise(r=>setImmediate(r))
  assert.equal(received.length,4)
  assert.equal(sent.length,4)
  assert.equal(closed,4)
  for(const [i,frame] of received.entries()){
    const view=new DataView(frame.buffer)
    assert.equal(checksum(frame.subarray(14,34)),0)
    assert.equal(frame.subarray(26,30).join('.'),consoles[i%2])
    assert.equal(frame.subarray(30,34).join('.'),'192.0.2.2')
    assert.equal(view.getUint16(34),i<2?987:9302)
    assert.equal(view.getUint16(36),i<2?51111:51112)
    assert.equal(sent[i][1][0],83)
  }
})
test('no broadcast wake, arbitrary datagrams or guest-local forwarding',()=>{
  let calls=0
  const route=udpGateway({consoles:['10.1.2.3'],connectUdp(){calls++;throw Error('unexpected')}})
  for(const addr of ['255.255.255.255','192.0.2.255']){
    assert.equal(route(request(addr,9302,1234,'WAKEUP')),false)
    assert.equal(route(request(addr,9296)),false)
  }
  assert.equal(route(request('192.0.2.1',9302)),false)
  assert.equal(calls,0)
})
