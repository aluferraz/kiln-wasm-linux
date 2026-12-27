// One policy for direct Node guests and the browser relay. Connect only to
// validated numeric addresses, even if a guest supplied its own DNS answers.
import { publicIPv4, validName } from './policy.mjs'
import { createServer, createConnection } from 'node:net'
import { networkInterfaces } from 'node:os'
import { Resolver } from 'node:dns/promises'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { bridge } from './bridge.mjs'

function localAddress(address) {
  return Object.values(networkInterfaces()).flat().some(iface => iface.address === address)
}

export function publicAddress(address) {
  return publicIPv4(address) && !localAddress(address)
}

function allowed(protocol, hostname, port, consoleAccess) {
  return publicAddress(hostname) ||
    (consoleAccess?.(protocol, hostname, port) && !localAddress(hostname))
}

export function internetHost() {
  const resolver = new Resolver({ timeout: 2500, tries: 2 })
  let queries = 0
  async function resolveDns(name) {
    if (queries >= 32 || !validName(name)) return []
    queries++
    try {
      return (await resolver.resolve4(name + '.')).filter(publicAddress).slice(0, 8)
    } catch {
      return []
    } finally {
      queries--
    }
  }
  const sockets = new Set()
  async function connect({ hostname, port }, signal, consoleAccess) {
    if (!allowed('tcp', hostname, port, consoleAccess) || !Number.isInteger(port) || port < 1 || port > 65535 ||
        port === 25 || sockets.size >= 64) throw Error('Destination refused')
    const socket = createConnection({ host: hostname, port, family: 4, signal, allowHalfOpen: true })
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    // Even if the reader is waiting for a guest ACK, surface a reset through
    // the iterator on the next read. Never leave an unhandled error event.
    socket.on('error', () => {})
    socket.setTimeout(12000, () => socket.destroy(Error('TCP timeout')))
    await once(socket, 'connect')
    socket.setTimeout(120000)
    return socketPeer(socket)
  }
  const datagrams = new Set()
  let budget = 128, interval = Date.now()
  async function connectUdp({ hostname, port }, signal, consoleAccess) {
    signal?.throwIfAborted()
    if (!allowed('udp', hostname, port, consoleAccess) || !Number.isInteger(port) || port < 1 || port > 65535 ||
        datagrams.size >= 32) throw Error('Destination refused')
    const media = consoleAccess?.('udp',hostname,port) && [9296,9297].includes(port)
    let credits=128, last=Date.now()
    const socket = createSocket('udp4')
    const buffer = []
    let reader, closed = false
    function close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', close)
      datagrams.delete(close)
      reader?.resolve({ done: true })
      socket.close()
    }
    const timer = setTimeout(close, 30000)
    datagrams.add(close)
    socket.on('error', close)
    signal?.addEventListener('abort', close, { once: true })
    socket.on('message', value => {
      if (value.length > 1472) return
      if (media) timer.refresh()
      if (reader) {
        reader.resolve({ value })
        reader = undefined
      } else if (buffer.length < 32) buffer.push(value)
    })
    socket.connect(port, hostname)
    await once(socket, 'connect', { signal })
    return {
      read() {
        if (closed) return { done: true }
        if (buffer.length) return { value: buffer.shift() }
        reader = Promise.withResolvers()
        return reader.promise
      },
      async write(bytes) {
        if (closed || !bytes || bytes.length > 1472) throw Error('Invalid UDP datagram')
        const now = Date.now()
        if (media) {
          credits=Math.min(128,credits+Math.max(0,now-last)*2)
          last=now
          if (credits<1) return
          credits--
        } else {
          if (now - interval >= 1000) { budget = 128; interval = now }
          if (budget <= 0) return
          budget--
        }
        timer.refresh()
        await new Promise((resolve, reject) => {
          socket.send(bytes, err => err ? reject(err) : resolve())
        })
      },
      close,
    }
  }
  return {
    resolveDns, connect, connectUdp,
    close() {
      resolver.cancel()
      for (const close of datagrams) close()
      for (const socket of sockets) socket.destroy()
    },
  }
}

function socketPeer(socket) {
  // Node 22 Duplex.toWeb does not propagate FIN reliably on half-open TCP.
  const reader = socket.iterator({ destroyOnReturn: false })
  return {
    read: () => reader.next(),
    write: bytes => new Promise((resolve, reject) => {
      const complete = error => error ? reject(error) : resolve()
      if (bytes) socket.write(bytes, complete)
      else socket.end(complete)
    }),
    close: () => socket.destroy(),
  }
}

export async function forwardPorts(specs, attachment) {
  const servers = []
  const connections = new Set()
  function close() {
    for (const server of servers) server.close()
    for (const socket of connections) socket.destroy()
  }
  try {
    for (const spec of specs) {
      const [local, port] = spec.split(':').map(Number)
      const server = createServer({ allowHalfOpen: true }, async socket => {
        const controller = new AbortController()
        connections.add(socket)
        socket.on('error', () => socket.destroy())
        socket.once('close', () => {
          connections.delete(socket)
          controller.abort()
        })
        socket.setTimeout(120000, () => socket.destroy())
        try {
          const guest = await attachment.connect({ port, signal: controller.signal })
          await bridge(guest, socketPeer(socket))
        } catch {
          socket.destroy()
        }
      })
      server.maxConnections = 64
      server.listen(local, '127.0.0.1')
      await once(server, 'listening')
      servers.push(server)
    }
    return close
  } catch (error) {
    close()
    throw error
  }
}
