import assert from 'node:assert/strict'
import test from 'node:test'
import {androidHost, isAndroid} from './host.js'

test('Android bridge confines a session to one bundled page and private console', async () => {
  const calls = []
  const getURL = path => 'moz-extension://local/' + path
  globalThis.location = new URL(getURL('index.html?distro=chiaki&cpus=2&mem=2048'))
  globalThis.window = {top:{}}
  globalThis.browser = {runtime:{
    id:'kiln@kiln.invalid', getURL,
    async sendNativeMessage(name,{op,args}) {
      assert.equal(name,'kiln')
      assert(args.every(v => typeof v === 'string'))
      calls.push([op,...args])
      return JSON.stringify({ok:true,value:{start:1,udp:2,read:'AQI='}[op]})
    }
  }}
  assert(!isAndroid())
  window.top = window
  assert(isAndroid())
  location.hash = 'spoof'
  assert(!isAndroid())
  location.hash = ''
  for (const ip of ['127.0.0.1','10.0.0.255','10.0.0.1,10.0.0.2','example.org','192.168.01.5','1.1.1.1'])
    await assert.rejects(androidHost(ip))
  const hostname = '192.168.1.22'
  const host = await androidHost(hostname)
  await assert.rejects(host.connect({hostname,port:9302}))
  await assert.rejects(host.connectUdp({hostname:'192.168.1.20',port:9302}))
  await assert.rejects(host.resolveDns('example.com'))
  const socket = await host.connectUdp({hostname,port:9302})
  await socket.write(Uint8Array.of(3,4))
  assert.deepEqual(await socket.read(),{value:Uint8Array.of(1,2)})
  socket.close()
  host.close()
  assert.deepEqual(calls,[
    ['start',hostname],['udp','1','9302'],['write','1','2','AwQ='],['read','1','2'],['close','1','2'],['stop','1']
  ])
})
