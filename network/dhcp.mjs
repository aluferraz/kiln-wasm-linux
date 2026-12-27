// This isolated Ethernet segment has a single, permanent DHCP reservation.
// Linux IP autoconfiguration uses DISCOVER then REQUEST before running init.
const gateway = [192, 0, 2, 1]
const address = [192, 0, 2, 2]
const client = [2, 0, 0, 0, 0, 2]
const server = [2, 0, 0, 0, 0, 1]

function checksum(view, start, length) {
  let sum = 0
  for (let i = start; i < start + length; i += 2) sum += view.getUint16(i)
  while (sum > 65535) sum = (sum & 65535) + (sum >>> 16)
  return ~sum & 65535
}

export function dhcpReply(frame) {
  const packet = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  // Ethernet + IPv4 (no options/fragments) + UDP + BOOTP + DHCP cookie.
  if (frame.length < 282 || packet.getUint16(12) !== 0x0800 ||
      frame[14] !== 0x45 || frame[23] !== 17 || (packet.getUint16(20) & 0x3fff) ||
      packet.getUint16(34) !== 68 || packet.getUint16(36) !== 67 ||
      frame[42] !== 1 || frame[43] !== 1 || frame[44] !== 6 ||
      packet.getUint32(278) !== 0x63825363 ||
      !client.every((b, i) => frame[6 + i] === b && frame[70 + i] === b)) return
  const end = 34 + packet.getUint16(38)
  if (end > frame.length || end > 14 + packet.getUint16(16)) return
  let type
  for (let i = 282; i < end;) {
    const option = frame[i++]
    if (option === 255) break
    if (!option) continue
    const size = frame[i++]
    if (i + size > end) return
    if (option === 53 && size === 1) type = frame[i]
    if (option === 54 && (size !== 4 || !gateway.every((b,j) => b === frame[i+j]))) return
    if (option === 50 && (size !== 4 || !address.every((b,j) => b === frame[i+j]))) return
    i += size
  }
  if (type !== 1 && type !== 3) return

  const reply = new Uint8Array(342)
  const out = new DataView(reply.buffer)
  reply.fill(255, 0, 6)
  reply.set(server, 6)
  out.setUint16(12, 0x0800)
  reply[14] = 0x45
  out.setUint16(16, reply.length - 14)
  reply[22] = 64
  reply[23] = 17
  reply.set(gateway, 26)
  reply.fill(255, 30, 34)
  out.setUint16(24, checksum(out, 14, 20))
  out.setUint16(34, 67)
  out.setUint16(36, 68)
  out.setUint16(38, reply.length - 34)
  reply.set([2, 1, 6], 42)
  reply.set(frame.subarray(46, 50), 46)
  reply.set(frame.subarray(52, 54), 52)
  reply.set(address, 58)
  reply.set(gateway, 62)
  reply.set(client, 70)
  out.setUint32(278, 0x63825363)
  reply.set([
    53, 1, type === 1 ? 2 : 5,
    54, 4, ...gateway,
    51, 4, 255, 255, 255, 255,
    1, 4, 255, 255, 255, 0,
    3, 4, ...gateway,
    6, 4, ...gateway,
    255,
  ], 282)
  return reply
}
