import { client } from '@mercuryworkshop/wisp-js/client'
import { publicIPv4, validName } from '../network/policy.mjs'

// DNS travels through the selected Wisp endpoint too. Prefer UDP when
// negotiated and use length-delimited DNS over TCP otherwise.
async function lookup(name, open, udp) {
  if (!validName(name)) return []
  const id = crypto.getRandomValues(new Uint8Array(2))
  const labels = name.split('.').flatMap(label => [label.length, ...new TextEncoder().encode(label)])
  const query = Uint8Array.of(...id, 1,0, 0,1, 0,0, 0,0, 0,0, ...labels, 0, 0,1, 0,1)
  const peer = open({ hostname: '1.1.1.1', port: 53 }, AbortSignal.timeout(6000), udp)
  try {
    await peer.write(udp ? query : Uint8Array.of(query.length >> 8, query.length, ...query))
    let bytes = new Uint8Array()
    for (;;) {
      const { value, done } = await peer.read()
      if (done || value.length + bytes.length > 65537) return []
      const next = new Uint8Array(bytes.length + value.length)
      next.set(bytes)
      next.set(value, bytes.length)
      bytes = next
      if (udp) break
      if (bytes.length >= 2 && bytes.length >= 2 + bytes[0]*256 + bytes[1]) {
        bytes = bytes.subarray(2)
        break
      }
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    if (bytes[0] !== id[0] || bytes[1] !== id[1] || !(bytes[2] & 128) ||
        (bytes[3] & 15) || view.getUint16(4) !== 1) return []
    let pos = 12
    function skipName() {
      while (pos < bytes.length) {
        const len = bytes[pos++]
        if (!len) return
        if ((len & 192) === 192) { pos++; return }
        pos += len
      }
      throw Error('Invalid Wisp DNS response')
    }
    skipName()
    pos += 4
    const answers = []
    for (let i = 0; i < view.getUint16(6) && answers.length < 8; i++) {
      skipName()
      const size = view.getUint16(pos+8)
      if (view.getUint32(pos) === 0x00010001 && size === 4) {
        const addr = bytes.subarray(pos+10, pos+14).join('.')
        if (publicIPv4(addr)) answers.push(addr)
      }
      pos += 10 + size
    }
    return answers
  } finally { peer.close() }
}

export async function wispHost(endpoint) {
  const url = new URL(endpoint)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'wss:' && !(loopback && url.protocol === 'ws:') ||
      url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/')) {
    throw Error('Expected a trusted wss://host/path/ Wisp endpoint')
  }
  const conn = new client.ClientConnection(url.href, { wisp_version: 2 })
  const ready = Promise.withResolvers()
  const fail = () => ready.reject(Error('Wisp v2 handshake failed'))
  conn.onopen = () => conn.wisp_version === 2 ? ready.resolve() : fail()
  conn.onerror = conn.onclose = fail
  const timer = setTimeout(fail, 12000)
  try { await ready.promise }
  catch (error) { conn.close(); throw error }
  finally { clearTimeout(timer) }
  const peers = new Set()
  function open({ hostname, port }, signal, udp = false) {
    signal?.throwIfAborted()
    if (!conn.connected || peers.size >= 64 || !publicIPv4(hostname) || (!udp && port === 25)) {
      throw Error('Destination refused')
    }
    const stream = conn.create_stream(hostname, port, udp ? 'udp' : 'tcp')
    const queue = []
    let reader, queued = 0, ended = false, idle
    function close() {
      if (ended) return
      ended = true
      clearTimeout(idle)
      signal?.removeEventListener('abort', close)
      peers.delete(close)
      reader?.resolve({ done: true })
      if (stream.open) stream.close(2)
    }
    function refresh() {
      clearTimeout(idle)
      idle = setTimeout(close, udp ? 30000 : 120000)
    }
    refresh()
    peers.add(close)
    signal?.addEventListener('abort', close, { once: true })
    stream.onclose = close
    stream.onmessage = value => {
      refresh()
      if (reader) {
        reader.resolve({ value })
        reader = undefined
      } else {
        queued += value.length
        if (queued > 4 * 1024 * 1024 || queue.length > 2048) return close()
        queue.push(value)
      }
    }
    return {
      read() {
        if (queue.length) {
          const value = queue.shift()
          queued -= value.length
          return { value }
        }
        if (ended) return { done: true }
        reader = Promise.withResolvers()
        return reader.promise
      },
      async write(bytes) {
        if (!bytes) return // Wisp has no half-close. Continue reading until EOF.
        if (ended) throw Error('Wisp stream ended')
        refresh()
        stream.send(bytes)
        while (!ended && (stream.send_buffer.length || conn.ws.bufferedAmount > 524288)) {
          await new Promise(resolve => setTimeout(resolve, 5))
        }
      },
      close,
    }
  }
  return {
    connect: open,
    connectUdp: target => open(target, undefined, true),
    resolveDns: name => lookup(name, open, conn.udp_enabled).catch(() => []),
    close() {
      for (const close of peers) close()
      conn.close()
    },
  }
}
