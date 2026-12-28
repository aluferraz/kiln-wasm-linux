// Chrome IWA Direct Sockets. Only connected sockets are used, including
// discovery, which udpGateway translates to a unicast console address.
import { consolePolicy } from './policy.mjs'

export async function directHost(ip) {
  if (typeof ip !== 'string' || ip !== ip.trim() || ip.includes(',')) {
    throw Error('Enter one canonical RFC 1918 console IPv4 address')
  }
  const policy = consolePolicy(ip)
  if (typeof TCPSocket !== 'function' || typeof UDPSocket !== 'function') {
    throw Error('Direct Sockets require an installed Chrome Isolated Web App')
  }

  const sockets = new Set()
  let stopped = false
  async function open(protocol, { hostname, port }, signal) {
    signal?.throwIfAborted()
    if (stopped || sockets.size >= 64 || !policy.allows(protocol, hostname, port)) {
      throw Error('Destination refused')
    }
    const udp = protocol === 'udp'
    const socket = udp
      ? new UDPSocket({ remoteAddress: ip, remotePort: port })
      : new TCPSocket(ip, port, { noDelay: true })
    const pending = Promise.withResolvers()
    let reader, writer, closed = false
    let timer = setTimeout(close, 15000)
    function close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', close)
      pending.reject(signal?.reason ?? Error('Connection closed'))
      // Closing both streams shuts down the socket while they are locked.
      reader?.cancel().catch(() => {})
      writer?.abort().catch(() => {})
    }
    sockets.add(close)
    signal?.addEventListener('abort', close, { once: true })
    function finished(error) {
      if (error) pending.reject(error)
      sockets.delete(close)
      close()
    }
    socket.closed.then(finished, finished)
    // Chrome cannot close a still-opening socket. Dispose of a late success.
    socket.opened.then(({ readable, writable }) => {
      if (closed) return socket.close().catch(() => {})
      clearTimeout(timer)
      reader = readable.getReader()
      writer = writable.getWriter()
      pending.resolve()
    }, pending.reject)
    await pending.promise

    // Expire inactive UDP mappings so repeated discovery can reuse flow slots.
    let last = Date.now()
    function expire() {
      const remaining = 30000 - (Date.now() - last)
      if (remaining <= 0) close()
      else timer = setTimeout(expire, remaining)
    }
    if (closed) throw Error('Connection closed')
    if (udp) expire()
    return {
      async read() {
        for (;;) {
          const result = await reader.read()
          if (!udp || result.done) return result
          const value = result.value.data
          if (value.byteLength > 1472) continue
          last = Date.now()
          return { value }
        }
      },
      async write(bytes) {
        if (closed) throw Error('Connection closed')
        if (!udp) return bytes == null ? writer.close() : writer.write(bytes)
        if (!bytes || bytes.byteLength > 1472) throw Error('Invalid UDP datagram')
        last = Date.now()
        return writer.write({ data: bytes })
      },
      close,
    }
  }
  return {
    consoles: [ip],
    resolveDns: async () => [],
    connect: (target, signal) => open('tcp', target, signal),
    connectUdp: (target, signal) => open('udp', target, signal),
    close() {
      stopped = true
      for (const close of sockets) close()
    },
  }
}
