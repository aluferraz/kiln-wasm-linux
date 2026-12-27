// Loaded only when explicitly enabled on the loopback server.
import { createRequire } from 'node:module'
import { manualConsoles } from './consoles.mjs'
import { internetHost } from './host.mjs'
const { WebSocketServer } = createRequire(new URL('../web/package.json', import.meta.url))('ws')

function authenticated(headers, { hostname, users }) {
  return Boolean(hostname && headers.host === hostname && users.has(headers['tailscale-user-login']))
}

export function listConsoles(headers, options) {
  // Same-origin fetch GET may omit Origin.
  if (!authenticated(headers, options) ||
      (headers.origin !== undefined && headers.origin !== 'https://' + headers.host) ||
      (headers['sec-fetch-site'] !== undefined && headers['sec-fetch-site'] !== 'same-origin')) return null
  return options.consoles?.addresses ?? []
}

export function authorized(headers, options) {
  const { port } = options
  const host = headers.host
  if (host === '127.0.0.1:' + port || host === 'localhost:' + port) {
    return headers.origin === 'http://' + host && !headers['x-forwarded-for'] &&
      !headers['tailscale-user-login']
  }
  return headers.origin === 'https://' + host && authenticated(headers, options)
}

// One WebSocket per guest flow, one in-flight read and one write.
// Binary messages carry raw payloads. Text control frames preserve TCP FIN
// in each direction. Browser pulls only after Linux ACKs the previous chunk.
function serve(ws, host, consoleAccess, manual) {
  const controller = new AbortController()
  let timer = setTimeout(() => ws.terminate(), 15000)
  let datagrams = false, pending = 0
  let requested = false, peer, grant, reading = false, writing = false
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
        const configured = consoleAccess?.(request.op, request.hostname, request.port)
        grant = manual?.(request, configured)
        peer = await connect(request, controller.signal, grant?.allows || consoleAccess)
        clearTimeout(timer)
        // Expire an abandoned reader even if TCP still has buffered data.
        timer = setTimeout(() => ws.terminate(), 125000)
        datagrams = request.op==='udp' && request.push===true && request.datagrams===true &&
          (configured || !!grant) && [9296,9297].includes(request.port)
        ws.send(datagrams ? 'datagrams' : 'ready')
        // A request/response per datagram limits video to one packet per RTT.
        if (request.push === true && request.op === 'udp') {
          reading = true
          while (!controller.signal.aborted) {
            const { value, done } = await peer.read()
            if (done) return ws.close()
            timer.refresh()
            grant?.reply?.(value)
            if (ws.bufferedAmount < 262144) ws.send(value)
          }
        }
        return
      }
      if (!peer) return ws.terminate()
      timer.refresh()
      if (!binary && bytes.toString() === 'read') {
        if (reading || readEnd) return ws.terminate()
        reading = true
        const { value, done } = await peer.read()
        if (!done) grant?.reply?.(value)
        readEnd = done
        reading = false
        ws.send(done ? 'fin' : value)
        return
      }
      if (datagrams) {
        if (!binary || bytes.length>1472) return ws.terminate()
        if (pending>=64) return
        pending++
        try { await peer.write(bytes) } finally { pending-- }
        return
      }
      if (writing || writeEnd || (!binary && bytes.toString() !== 'fin')) return ws.terminate()
      writing = true
      writeEnd = !binary
      grant?.check?.(bytes)
      await peer.write(binary ? bytes : null)
      writing = false
      ws.send('ack')
    } catch {
      ws.terminate()
    }
  })
}

export function installRelay(server, options) {
  if ((options.manual || options.consoles?.addresses.length) && (!options.hostname || !options.users?.size))
    throw Error('KILN_CONSOLE_IP requires KILN_HOST and KILN_USERS')
  const host = internetHost()
  const policies = new Map()
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false })
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/kiln/network' || !authorized(req.headers, options) || sockets.clients.size >= 64) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    // Only the authenticated HTTPS branch can receive the private exception.
    const access = authenticated(req.headers, options) ? options.consoles?.allows : undefined
    const login = req.headers['tailscale-user-login']
    if (access && options.manual && !policies.has(login)) policies.set(login, manualConsoles())
    sockets.handleUpgrade(req, socket, head, ws => serve(ws, host, access, access && policies.get(login)))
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
