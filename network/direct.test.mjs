import { test } from 'node:test'
import assert from 'node:assert/strict'
import { directHost } from './direct.mjs'

const hostname = '192.168.2.10'
const target = { hostname, port: 9295 }
const bytes = Uint8Array.of(12, 34)

function simulate(t, delayed = false) {
  const sockets = []
  class Socket {
    writes = []
    ready = Promise.withResolvers()
    opened = this.ready.promise
    end = Promise.withResolvers()
    closed = this.end.promise
    constructor(...args) {
      this.args = args
      sockets.push(this)
      if (!delayed) this.start()
    }
    start() {
      this.ready.resolve({
        readable: new ReadableStream({
          start: controller => { this.input = controller },
          cancel: () => { this.cancelled = true },
        }),
        writable: new WritableStream({
          write: value => { this.writes.push(value) },
          close: () => { this.fin = true },
          abort: () => { this.aborted = true },
        }),
      })
    }
    async close() { this.disposed = true }
  }
  globalThis.TCPSocket = globalThis.UDPSocket = Socket
  t.after(() => {
    delete globalThis.TCPSocket
    delete globalThis.UDPSocket
  })
  return sockets
}

test('Direct Sockets requires Chrome IWA and one exact private address', async t => {
  await assert.rejects(directHost(hostname), /Direct Sockets/)
  const sockets = simulate(t)
  for (const ip of [null, [hostname], '', '127.0.0.1', '172.32.1.1', '1.1.1.1', 'console.lan',
    '10.0.0.01', '10.2.3.256', ' '+hostname, hostname+','+hostname, hostname+',10.0.1.2']) {
    await assert.rejects(directHost(ip), /RFC 1918/)
  }
  const host = await directHost(hostname)
  assert.deepEqual(host.consoles, [hostname])
  assert.deepEqual(await host.resolveDns('example.com'), [])
  for (const connect of [host.connect, host.connectUdp]) {
    for (const ip of ['10.1.1.1', '1.1.1.1', 'console.lan', '255.255.255.255']) {
      await assert.rejects(connect({hostname: ip, port:9295}), /refused/)
    }
    for (const port of [80, 443, '9295', 9298]) await assert.rejects(connect({hostname, port}), /refused/)
  }
  await assert.rejects(host.connect({...target, port:9296}), /refused/)
  assert.equal(sockets.length, 0)
})

test('connected console UDP wraps messages and enforces the guest MTU', async t => {
  const sockets = simulate(t)
  const host = await directHost(hostname)
  t.after(() => host.close())
  for (const port of [987, 9295, 9296, 9297, 9302]) {
    const peer = await host.connectUdp({hostname, port})
    const socket = sockets.at(-1)
    assert.deepEqual(socket.args, [{remoteAddress:hostname, remotePort:port}])
    const large = new Uint8Array(1473)
    await assert.rejects(peer.write(large), /datagram/)
    await peer.write(bytes)
    assert.deepEqual(socket.writes, [{data:bytes}])
    socket.input.enqueue({data:large})
    socket.input.enqueue({data:bytes})
    assert.deepEqual((await peer.read()).value, bytes)
    const pending = peer.read()
    peer.close()
    assert.equal((await pending).done, true)
    assert.ok(socket.aborted)
  }
})

test('TCP reads continue after guest FIN and host shutdown cancels reads', async t => {
  const sockets = simulate(t)
  const host = await directHost(hostname)
  const peer = await host.connect(target)
  const [socket] = sockets
  assert.deepEqual(socket.args, [hostname, 9295, {noDelay:true}])
  await peer.write(bytes)
  await peer.write(null)
  assert.deepEqual(socket.writes, [bytes])
  assert.ok(socket.fin)
  socket.input.enqueue(bytes)
  assert.deepEqual((await peer.read()).value, bytes)
  host.close()
  assert.ok(socket.cancelled)
  await assert.rejects(host.connect(target), /refused/)
})

test('abort during open releases late sockets and failed opens propagate', async t => {
  const sockets = simulate(t, true)
  const host = await directHost(hostname)
  const controller = new AbortController()
  const pending = host.connect(target, controller.signal)
  controller.abort()
  await assert.rejects(pending, {name:'AbortError'})
  sockets[0].start()
  await assert.rejects(host.connect(target, controller.signal), {name:'AbortError'})
  assert.ok(sockets[0].disposed)
  const failed = host.connect(target)
  sockets[1].ready.reject(Error('Denied'))
  sockets[1].end.reject(Error('Denied'))
  await assert.rejects(failed, /Denied/)
})
