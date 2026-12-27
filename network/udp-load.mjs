// Local-only WebSocket -> UDP -> WebSocket round trip. Redirect the test
// destination to an ephemeral loopback port before opening any relay socket.
import {createServer} from 'node:http'
import dgram from 'node:dgram'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {installRelay} from './relay.mjs'
import {consolePolicy} from './policy.mjs'
const WebSocket=createRequire(new URL('../web/package.json',import.meta.url))('ws')
const echo=dgram.createSocket('udp4')
echo.on('message',(packet,remote)=>echo.send(packet,remote.port,remote.address))
echo.bind(0,'127.0.0.1')
await once(echo,'listening')
const original=dgram.Socket.prototype.connect
const ip='192.168.123.222'
dgram.Socket.prototype.connect=function(port,host){
  assert.equal(host,ip)
  assert.equal(port,9296)
  return original.call(this,echo.address().port,'127.0.0.1')
}
const server=createServer()
server.listen(0,'127.0.0.1')
await once(server,'listening')
const {port}=server.address()
const hostname='relay.example.ts.net'
const login='test@example.org'
const close=installRelay(server,{port,hostname,users:new Set([login]),consoles:consolePolicy(ip)})
const ws=new WebSocket('ws://127.0.0.1:'+port+'/kiln/network',{
  origin:'https://'+hostname,headers:{Host:hostname,'Tailscale-User-Login':login}
})
try{
  await once(ws,'open')
  ws.send(JSON.stringify({op:'udp',hostname:ip,port:9296,push:true,datagrams:true}))
  const [hello]=await once(ws,'message')
  assert.equal(hello.toString(),'datagrams')
  const times=[],seen=new Set()
  const n=3000
  ws.on('message',(data,binary)=>{
    assert.ok(binary)
    assert.equal(data.length,1200)
    const seq=data.readUInt32BE()
    assert.ok(seq<n && !seen.has(seq))
    seen.add(seq)
    times.push(performance.now()-data.readDoubleBE(4))
  })
  const start=performance.now()
  let lastSent
  for(let i=0;i<n;i+=5){
    await new Promise(r=>setTimeout(r,Math.max(0,start+i-performance.now())))
    for(let j=0;j<5;j++){
      const b=Buffer.alloc(1200)
      b.writeUInt32BE(i+j)
      lastSent=performance.now()
      b.writeDoubleBE(lastSent,4)
      ws.send(b)
    }
  }
  await new Promise(r=>setTimeout(r,300))
  times.sort((a,b)=>a-b)
  const percentile=q=>times[Math.floor(times.length*q)]?.toFixed(2)
  console.log({sent:n,received:times.length,lost:n-times.length,p50ms:percentile(.5),p95ms:percentile(.95),p99ms:percentile(.99),Mbps:(times.length*9.6/(lastSent-start)).toFixed(2)})
  assert.ok(times.length>=n*.99)
}finally{
  dgram.Socket.prototype.connect=original
  ws.terminate()
  close()
  echo.close()
  server.close()
}
