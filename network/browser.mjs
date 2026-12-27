export async function browserHost(discovery=false) {
  const url = new URL('/kiln/network', location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const sockets = new Set()

  function open(request, signal) {
    signal?.throwIfAborted()
    if (sockets.size >= 64) throw Error('Too many connections')
    const ws = new WebSocket(url)
    sockets.add(ws)
    ws.binaryType = 'arraybuffer'
    const hello = Promise.withResolvers()
    let read, write
    const packets = []
    const close = () => ws.close()
    const timer = setTimeout(close, 15000)
    signal?.addEventListener('abort', close, { once: true })
    ws.onopen = () => ws.send(JSON.stringify(request))
    ws.onclose = () => {
      sockets.delete(ws)
      clearTimeout(timer)
      signal?.removeEventListener('abort', close)
      const error = Error('Kiln network relay unavailable or connection refused')
      hello.reject(error)
      read?.reject(error)
      write?.reject(error)
    }
    function send(data) {
      if (ws.readyState !== WebSocket.OPEN) throw Error('Connection closed')
      ws.send(data)
    }
    ws.onmessage = ({ data }) => {
      clearTimeout(timer)
      if (request.op !== 'tcp' && request.op !== 'udp') {
        try { hello.resolve(JSON.parse(data)) } catch (error) { hello.reject(error) }
        close()
      } else if (data === 'ready' || data === 'datagrams') {
        const datagrams = data === 'datagrams' && request.push
        hello.resolve({
          read() {
            if (packets.length) return Promise.resolve({value:packets.shift()})
            if (ws.readyState !== WebSocket.OPEN) return Promise.resolve({done:true})
            if (!request.push) send('read')
            read = Promise.withResolvers()
            return read.promise
          },
          write(bytes) {
            if (datagrams) {
              if (ws.bufferedAmount < 65536) send(bytes)
              return
            }
            send(bytes || 'fin')
            write = Promise.withResolvers()
            return write.promise
          },
          close,
        })
      } else if (write && data === 'ack') {
        write.resolve()
        write = null
      } else if (read && (data === 'fin' || data instanceof ArrayBuffer)) {
        read.resolve(data === 'fin' ? { done: true } : { value: new Uint8Array(data) })
        read = null
      } else if (request.push && data instanceof ArrayBuffer) {
        if (packets.length < 128) packets.push(new Uint8Array(data))
      } else close()
    }
    return hello.promise
  }
  let consoles = []
  if (discovery) {
    const response = await fetch('/kiln/consoles', {cache:'no-store'})
    if (response.ok) consoles = await response.json()
  }
  await open({ op: 'probe' })
  return {
    consoles,
    resolveDns: name => open({ op: 'dns', name }),
    connectUdp: target => open({ op: 'udp', ...target, push:true, datagrams:true }),
    connect: (target, signal) => open({ op: 'tcp', ...target }, signal),
    close() { for (const ws of sockets) ws.close() },
  }
}
