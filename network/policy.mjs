// Shared by the browser Wisp client and the standalone Node relay.
// Require canonical dotted decimal so Node never treats a target as a name.
function number(address) {
  if (typeof address !== 'string' || address.length > 15) return null
  const bytes = address.split('.')
  if (bytes.length !== 4 || bytes.some(byte =>
    !/^(0|[1-9][0-9]{0,2})$/.test(byte) || Number(byte) > 255)) return null
  return bytes.reduce((ip, byte) => ip * 256 + Number(byte), 0)
}

const blocked = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
  '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '168.63.129.16/32', // Azure platform virtual IP
].map(subnet => {
  const [address, bits] = subnet.split('/')
  const shift = 32 - Number(bits)
  return { prefix: number(address) >>> shift, shift }
})

export function publicIPv4(address) {
  const value = number(address)
  return value !== null && !blocked.some(({ prefix, shift }) => (value >>> shift) === prefix)
}

export function validName(name) {
  return typeof name === 'string' && name.length <= 253 && name.includes('.') &&
    !/\.(local|internal|home|lan|localhost|arpa|ts\.net)$/i.test(name) &&
    name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}
