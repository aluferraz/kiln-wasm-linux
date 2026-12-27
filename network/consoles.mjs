import { consolePolicy } from './policy.mjs'

// Per authenticated user. Permit only a fixed discovery datagram to an
// unlisted private IP. A matching reply opens the Remote Play ports briefly.
export function manualConsoles(now = Date.now) {
  const grants = new Map()
  let next = 0
  return function access({op, hostname, port}, configured=false) {
    if (typeof hostname !== 'string' || hostname.includes(',') || hostname.trim()!==hostname) return
    let policy
    try { policy=consolePolicy(hostname) } catch { return }
    if (!policy.allows(op, hostname, port)) return
    if (port!==987 && port!==9302)
      return grants.get(hostname)>now() ? {allows:policy.allows} : undefined
    const model=port===987?'PS4':'PS5'
    const version=port===987?'00020020':'00030010'
    const expected=Buffer.from('SRCH * HTTP/1.1\ndevice-discovery-protocol-version:'+version+'\n\0')
    let sent=false
    return {
      allows: policy.allows,
      check(bytes) {
        if(!Buffer.isBuffer(bytes) || !expected.equals(bytes) || (!configured && now()<next)) throw Error('Invalid discovery')
        if (!configured) next=now()+500
        sent=true
      },
      reply(bytes) {
        const lines=bytes.toString('ascii').split(/\r?\n/)
        if(!sent || !/^HTTP\/1\.1 (200|620) /.test(lines[0]) ||
          !lines.includes('host-type:'+model) ||
          !lines.includes('device-discovery-protocol-version:'+version)) throw Error('Invalid reply')
        if(grants.size>=32) grants.delete(grants.keys().next().value)
        grants.set(hostname,now()+120000)
      }
    }
  }
}
