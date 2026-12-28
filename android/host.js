import { consolePolicy } from '../network/policy.mjs'

export function isAndroid() {
  return globalThis.location?.protocol === 'moz-extension:' &&
    globalThis.browser?.runtime?.id === 'kiln@kiln.invalid' && window === window.top &&
    location.href === browser.runtime.getURL('index.html?distro=chiaki&cpus=2&mem=2048')
}

async function call(op, ...args) {
  const result = JSON.parse(await browser.runtime.sendNativeMessage('kiln', {op, args: args.map(String)}))
  if (!result?.ok) throw Error('Android console socket unavailable or denied')
  return result.value ?? null
}

export async function androidHost(ip) {
  if (!isAndroid() || typeof ip !== 'string' || ip.includes(',') || ip.trim() !== ip || /\.(0|255)$/.test(ip))
    throw Error('Enter one private console IPv4 address')
  const policy = consolePolicy(ip)
  const session = await call('start', ip)
  let closed = false
  async function open(protocol, {hostname, port}, signal) {
    signal?.throwIfAborted()
    if (closed || !policy.allows(protocol, hostname, port)) throw Error('Console access denied')
    const id = await call(protocol, session, port)
    let done = false
    function close() {
      if (done) return
      done = true
      signal?.removeEventListener('abort', close)
      void call('close', session, id).catch(()=>{})
    }
    if (signal?.aborted || closed) {
      close()
      throw Error('Connection closed')
    }
    signal?.addEventListener('abort', close, {once:true})
    return {
      close,
      async read() {
        if (done) return {done:true}
        const data = await call('read', session, id)
        return data === null ? {done:true} : {value:Uint8Array.from(atob(data), c => c.charCodeAt(0))}
      },
      async write(bytes) {
        if (!bytes) return call('fin', session, id)
        for (let i = 0; i < bytes.length; i += 32768)
          await call('write', session, id, btoa(String.fromCharCode(...bytes.subarray(i, i+32768))))
      },
    }
  }
  return {
    consoles: [ip],
    async resolveDns() { throw Error('DNS is disabled') },
    connectUdp: target => open('udp', target),
    connect: (target, signal) => open('tcp', target, signal),
    close() {
      closed = true
      void call('stop', session).catch(()=>{})
    },
  }
}
