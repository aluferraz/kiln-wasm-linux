// Loaded only when explicitly enabled on the loopback server.
import { createRequire } from 'node:module'
import { internetHost } from './host.mjs'
const { WebSocketServer } = createRequire(new URL('../web/package.json', import.meta.url))('ws')

export function authorized(headers, { port, hostname, users }) {
  const host = headers.host
  if (host === '127.0.0.1:' + port || host === 'localhost:' + port) {
    return headers.origin === 'http://' + host && !headers['x-forwarded-for'] &&
      !headers['tailscale-user-login']
  }
  return Boolean(hostname && host === hostname && headers.origin === 'https://' + host &&
    users.has(headers['tailscale-user-login']))
}

// One WebSocket per guest flow, one in-flight read and one write.
// Binary messages carry raw payloads. Text control frames preserve TCP FIN
// in each direction. Browser pulls only after Linux ACKs the previous chunk.
function serve(ws, host) {
  const controller = new AbortController()
  let timer = setTimeout(() => ws.terminate(), 15000)
  let requested = false, peer, reading = false, writing = false
  let readEnd = false, writeEnd = false
  ws.on('error', () => ws.terminate())
  ws.on('close', () => {
    clearTimeout(timer)
    controller.abort()
    peer?.close()
  })
  ws.on('message', async (bytes, binary) => {
    try {
      if (!requested) {
        requested = true
        if (binary || bytes.length > 512) return ws.terminate()
        const request = JSON.parse(bytes.toString())
        if (request.op === 'probe' || request.op === 'dns') {
          const reply = request.op === 'dns' ? await host.resolveDns(request.name) : true
          ws.send(JSON.stringify(reply))
          return ws.close()
        }
        if (request.op !== 'tcp' && request.op !== 'udp') return ws.terminate()
        const connect = request.op === 'tcp' ? host.connect : host.connectUdp
        peer = await connect(request, controller.signal)
        clearTimeout(timer)
        // Expire an abandoned reader even if TCP still has buffered data.
        timer = setTimeout(() => ws.terminate(), 125000)
        return ws.send('ready')
      }
      if (!peer) return ws.terminate()
      timer.refresh()
      if (!binary && bytes.toString() === 'read') {
        if (reading || readEnd) return ws.terminate()
        reading = true
        const { value, done } = await peer.read()
        readEnd = done
        reading = false
        ws.send(done ? 'fin' : value)
        return
      }
      if (writing || writeEnd || (!binary && bytes.toString() !== 'fin')) return ws.terminate()
      writing = true
      writeEnd = !binary
      await peer.write(binary ? bytes : null)
      writing = false
      ws.send('ack')
    } catch {
      ws.terminate()
    }
  })
}

export function installRelay(server, options) {
  const host = internetHost()
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false })
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/kiln/network' || !authorized(req.headers, options) || sockets.clients.size >= 64) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(req, socket, head, ws => serve(ws, host))
  })
  function close() {
    server.off('close', close)
    for (const ws of sockets.clients) ws.terminate()
    sockets.close()
    host.close()
  }
  server.once('close', close)
  return close
}
