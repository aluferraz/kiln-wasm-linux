import test from 'node:test'
import assert from 'node:assert/strict'
import {allowedTarget,browserFetch} from './fetch-bridge.js'
const url='https://packages.example.org/a%20b?x=1'

test('only HTTPS public hostname syntax on default port is accepted',()=>{
  for(const name of ['http://example.org/','https://user:pass@site.com','https://example.org:8443/',
    'https://localhost','https://host.local./','https://device.internal','https://host.tail.ts.net',
    'https://127.1','https://0x7f000001','https://[::1]','https://[::ffff:127.0.0.1]',
    'https://169.254.169.254','https://192.168.1.12','https://router','https://test..example.org']){
    assert.equal(allowedTarget(new URL(name)),false,name)
  }
  assert.ok(allowedTarget(new URL(url)))
  assert.ok(allowedTarget(new URL('https://mirrors.sdu.edu.cn/ubuntu/')))
})
test('credential isolation, body framing and streaming through normal Fetch',async()=>{
  let received,finish
  const handler=browserFetch((address,init)=>{
    received={address,...init}
    return new Response(new ReadableStream({start(c){finish=c;c.enqueue(Uint8Array.of(8,9,10))}}),
      {headers:{'content-length':'22','content-encoding':'gzip','set-cookie':'foo=bar','x-count':'3'}})
  })
  const response=await handler(new Request(url,{headers:{
    'Cookie':'secret','Cache-Control':'no-store','Connection':'keep-alive','Accept':'application/octet-stream',
    'Referer':'https://domain.test/path','X-Forwarded-Host':'127.0.0.1'}}))
  assert.equal(received.address,url)
  assert.equal(received.credentials,'omit')
  assert.equal(received.mode,'cors')
  assert.equal(received.referrerPolicy,'no-referrer')
  assert.equal(received.redirect,'error')
  assert.deepEqual([...received.headers],[['accept','application/octet-stream']])
  assert.deepEqual([...response.headers],[['x-count','3']])
  const reader=response.body.getReader()
  assert.deepEqual((await reader.read()).value,Uint8Array.of(8,9,10))
  finish.close()
  assert.equal((await reader.read()).done,true)
})
test('blocks IP literals, denies unsupported methods, reports network failures without exposing exceptions',async()=>{
  let hits=0
  const handler=browserFetch(()=>{hits++;throw Error('private details')})
  assert.equal((await handler(new Request('https://[::1]'))).status,403)
  assert.equal((await handler(new Request(url,{method:'PROPFIND'}))).status,405)
  assert.equal(hits,0)
  const response=await handler(new Request(url))
  assert.equal(response.status,502)
  assert.doesNotMatch(await response.text(),/private details/)
})
test('request bodies are bounded and preserve bytes',async()=>{
  const handler=browserFetch((_,init)=>new Response(init.body))
  const post=data=>new Request(url,{method:'POST',body:data})
  const data=Uint8Array.of(0,3,4,255)
  assert.deepEqual(new Uint8Array(await (await handler(post(data))).arrayBuffer()),data)
  assert.equal((await handler(post(new Uint8Array(8388609)))).status,413)
})
test('streams occupy a slot through cancellation, EOF or failure',async()=>{
  let cancelled=0
  const handler=browserFetch(()=>new Response(new ReadableStream({cancel(){cancelled++}})))
  const streams=await Promise.all(Array.from({length:8},()=>handler(new Request(url))))
  assert.equal((await handler(new Request(url))).status,429)
  await Promise.all(streams.map(r=>r.body.cancel()))
  assert.equal(cancelled,8)
  const next=await handler(new Request(url))
  assert.equal(next.status,200)
  await next.body.cancel()
})
