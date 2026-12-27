// Lowland handles gateway DNS and guest-local UDP. Forward only external,
// unfragmented IPv4 datagrams, preserving a connected socket per guest flow.
import { checksum } from '../web/.lowland/network/ip.ts'

function decode(frame) {
  if (frame.length < 42 || frame[23] !== 17 || frame[14] !== 0x45) return
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  const length = view.getUint16(38)
  if (view.getUint16(12) !== 0x0800 || (view.getUint16(20) & 0x3fff) ||
      view.getUint32(26) !== 0xc0000202 ||
      length < 8 || length > 1480 || length + 34 > frame.length ||
      length + 20 !== view.getUint16(16) || checksum(frame.subarray(14, 34))) return
  const hostname = frame.subarray(30,34).join('.')
  const port = view.getUint16(36)
  return {
    target: { hostname, port },
    payload: frame.subarray(42, 34 + length),
  }
}

function response(request, payload) {
  const frame = new Uint8Array(42 + payload.length)
  const view = new DataView(frame.buffer)
  frame.set([2,0,0,0,0,2, 2,0,0,0,0,1, 8,0, 0x45])
  view.setUint16(16, payload.length + 28)
  frame[22] = 64
  frame[23] = 17
  frame.set(request.subarray(30,34), 26)
  frame.set(request.subarray(26,30), 30)
  view.setUint16(24, checksum(frame.subarray(14,34)))
  frame.set(request.subarray(36,38), 34)
  frame.set(request.subarray(34,36), 36)
  view.setUint16(38, payload.length + 8)
  frame.set(payload, 42)
  return frame
}

const searches = new Map([[987,'00020020'],[9302,'00030010']].map(([port,version]) =>
  [port,new TextEncoder().encode('SRCH * HTTP/1.1\ndevice-discovery-protocol-version:'+version+'\n\0')]))

export function udpGateway(host) {
  const flows = new Map()
  function handle(frame, send) {
    const packet = decode(frame)
    if (!packet) return false
    const {target:{hostname,port},payload} = packet
    if (hostname==='255.255.255.255' || hostname==='192.0.2.255') {
      // Expand only Chiaki's exact search packet. Never forward arbitrary
      // broadcast payloads or broadcast from a real host interface.
      const search=searches.get(port)
      if (!search || payload.length!==search.length || !search.every((b,i)=>payload[i]===b)) return false
      for (const ip of host.consoles || []) {
        const copy=Uint8Array.from(frame.subarray(0,42))
        copy.set(ip.split('.').map(Number),30)
        route(copy,send,ip,port,payload)
      }
      return true
    }
    if (hostname.startsWith('192.0.2.')) return false
    return route(frame,send,hostname,port,payload)
  }
  function route(frame,send,hostname,port,payload) {
    const key=hostname+':'+port+':'+(frame[34]*256+frame[35])
    const target={hostname,port}
    let flow = flows.get(key)
    if (!flow) {
      if (flows.size >= 32) return true
      const header = Uint8Array.from(frame.subarray(0,42))
      flow = { queue: [], sending: false }
      flows.set(key, flow)
      async function start() {
        try {
          flow.peer = await host.connectUdp(target)
          void flush()
          for (;;) {
            const { done, value } = await flow.peer.read()
            if (done) break
            if (value.length <= 1472) await send(response(header, value))
          }
        } catch {
          // UDP is best effort. A refused or idle flow expires silently.
        } finally {
          flows.delete(key)
          flow.peer?.close()
        }
      }
      void start()
    }
    if (flow.queue.length < 32) flow.queue.push(Uint8Array.from(payload))
    if (flow.peer && !flow.sending) void flush()
    async function flush() {
      flow.sending = true
      try {
        while (flow.queue.length) await flow.peer.write(flow.queue.shift())
      } catch {
        flow.peer.close()
      } finally {
        flow.sending = false
      }
    }
    return true
  }
  return handle
}
