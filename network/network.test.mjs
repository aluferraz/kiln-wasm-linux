import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { internetHost, publicAddress } from './host.mjs'
import { authorized, installRelay, listConsoles } from './relay.mjs'
import { consolePolicy } from './policy.mjs'
import { dhcpReply } from './dhcp.mjs'
const WebSocket = createRequire(new URL('../web/package.json', import.meta.url))('ws')

test('reject local, metadata, special-use and noncanonical addresses before socket creation', async t => {
  const host = internetHost()
  t.after(() => host.close())
  for (const hostname of [
    '0.0.0.0', '10.3.1.1', '100.64.0.1', '100.100.100.200', '127.0.0.2',
    '168.63.129.16', '169.254.169.254', '172.31.255.255', '192.0.0.1', '192.0.2.1',
    '192.168.4.1', '192.88.99.2', '198.18.1.1', '198.51.100.3', '203.0.113.3',
    '224.0.0.1', '255.255.255.255', '::1', '::ffff:10.0.0.1', '0177.0.0.1',
    'localhost', '127.1', '2130706433', '0x7f000001', ['1.1.1.1'],
  ]) {
    assert.equal(publicAddress(hostname), false, String(hostname))
    await assert.rejects(host.connect({ hostname, port: 443 }), /refused/)
  }
  assert.equal(publicAddress('1.1.1.1'), true)
  for (const port of [0, -1, 65536, '443', 25, NaN]) {
    await assert.rejects(host.connect({ hostname: '1.1.1.1', port }), /refused/)
  }
  for (const name of ['localhost', 'host.local', 'test.internal', 'example.com.', 'abc..net', 'a'.repeat(64)+'.com']) {
    assert.deepEqual(await host.resolveDns(name), [])
  }
})

test('relay requires exact origin and a named Tailscale identity for remote clients', () => {
  const hostname = 'server.example.ts.net'
  const login = 'person@example.com'
  const options = { port: 4173, hostname, users: new Set([login]) }
  const remote = { origin: 'https://' + hostname, host: hostname, 'tailscale-user-login': login }
  assert.equal(authorized(remote, options), true)
  for (const changed of [
    { origin: 'null' }, { origin: 'https://' + hostname + '.invalid' }, { origin: undefined },
    { host: 'localhost:4173' }, { 'tailscale-user-login': undefined }, { 'tailscale-user-login': 'other' },
  ]) assert.equal(authorized({ ...remote, ...changed }, options), false)
  const local = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' }
  assert.equal(authorized(local, options), true)
  assert.equal(authorized({ ...local, 'x-forwarded-for': '100.64.0.1' }, options), false)
})

test('relay refuses cross-origin upgrades, validates loopback targets, and survives bad input', async t => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const { port } = server.address()
  installRelay(server, { port, users: new Set() })
  const address = '127.0.0.1:' + port
  const open = (origin = 'http://' + address) => new WebSocket('ws://' + address + '/kiln/network', { origin })
  await assert.rejects(once(open('https://unrelated.example'), 'open'), /403/)
  for (const payload of ['{', '{"op":"tcp","hostname":"127.0.0.1","port":80}']) {
    const ws = open()
    await once(ws, 'open')
    ws.send(payload)
    await once(ws, 'close')
  }
  const probe = open()
  await once(probe, 'open')
  probe.send('{"op":"probe"}')
  const [msg] = await once(probe, 'message')
  assert.equal(msg.toString(), 'true')
  probe.close()
})

test('DHCP acknowledges the guest reservation only', () => {
  const packet = Buffer.alloc(342)
  const mac = [2,0,0,0,0,2]
  packet.set(mac, 6)
  packet.writeUInt16BE(0x800, 12)
  packet[14] = 0x45
  packet.writeUInt16BE(328, 16)
  packet[23] = 17
  packet.writeUInt16BE(68, 34)
  packet.writeUInt16BE(67, 36)
  packet.writeUInt16BE(308, 38)
  packet.set([1,1,6,0,10,20,30,40], 42)
  packet.set(mac, 70)
  packet.writeUInt32BE(0x63825363, 278)
  packet.set([53,1,1,255], 282)
  const offer = dhcpReply(packet)
  assert.equal(offer[284], 2)
  assert.deepEqual([...offer.slice(46,50)], [10,20,30,40])
  assert.deepEqual([...offer.slice(58,62)], [192,0,2,2])
  packet.set([53,1,3,50,4,192,0,2,2,255], 282)
  assert.equal(dhcpReply(packet)[284], 5)
  packet[290] = 3
  assert.equal(dhcpReply(packet), undefined)
  assert.equal(dhcpReply(packet.subarray(0, 287)), undefined)
})

test('UDP and TCP apply the same destination filters before contacting the host', async t => {
  const host = internetHost()
  t.after(() => host.close())
  for (const hostname of ['0.0.0.0', '127.0.0.1', '192.0.2.1', '100.100.100.100', '169.254.169.254', '192.168.1.1']) {
    await assert.rejects(host.connectUdp({ hostname, port: 53 }), /refused/)
  }
})

test('Wisp endpoints reject insecure remote, credential-bearing or malformed URLs', async () => {
  const { wispHost } = await import('../web/wisp.js')
  for (const endpoint of ['http://localhost/', 'ws://example.com/', 'wss://user@example.com/', 'wss://example.com/path']) {
    await assert.rejects(wispHost(endpoint), /trusted/)
  }
})

test('console access requires explicitly configured private IPs and Chiaki ports', () => {
  const empty = consolePolicy()
  assert.deepEqual(empty.addresses, [])
  assert.equal(empty.allows('tcp', '10.0.0.7', 9295), false)
  for (const invalid of [
    '', '127.0.0.1', '100.64.0.1', '169.254.169.254', '172.15.255.255', '172.32.0.0',
    '8.8.8.8', '192.168.1.01', '10.0.0.256', '10.0.0.0/8', 'ps5.home', '10.0.0.7,',
    '10.0.0.7,::1', '255.255.255.255', '::ffff:192.168.1.1',
  ]) assert.throws(() => consolePolicy(invalid), /KILN_CONSOLE_IP/)
  const ips = ['10.0.0.7', '172.16.1.7', '172.31.254.7', '192.168.1.7']
  const policy = consolePolicy([...ips, ips[0]].join(', '))
  assert.deepEqual(policy.addresses, ips)
  for (const ip of [...ips, '10.0.0.8', '192.168.1.8', 'ps5.home', undefined, [ips[0]]]) {
    for (const port of [22, 80, 987, 9295, 9296, 9297, 9302, 9303, '9295']) {
      assert.equal(policy.allows('tcp', ip, port), ips.includes(ip) && port === 9295)
      assert.equal(policy.allows('udp', ip, port), ips.includes(ip) && [987, 9295, 9296, 9297, 9302].includes(port))
    }
  }
})

test('console list requires a named Tailscale user and same-origin request', () => {
  const hostname = 'server.example.ts.net'
  const login = 'owner@example.org'
  const consoles = consolePolicy('10.0.0.7,192.168.1.7')
  const options = { hostname, users: new Set([login]), consoles }
  const headers = { host: hostname, 'tailscale-user-login': login }
  assert.deepEqual(listConsoles(headers, options), ['10.0.0.7', '192.168.1.7'])
  assert.deepEqual(listConsoles({ ...headers, origin: 'https://' + hostname, 'sec-fetch-site': 'same-origin' }, options), consoles.addresses)
  for (const changed of [
    { host: 'localhost:4173' }, { origin: 'null' }, { origin: 'https://other.example' },
    { 'tailscale-user-login': undefined }, { 'tailscale-user-login': 'guest@example.org' },
    { 'sec-fetch-site': 'cross-site' },
  ]) assert.equal(listConsoles({ ...headers, ...changed }, options), null)
  assert.throws(() => installRelay(createServer(), { ...options, users: new Set() }), /KILN_USERS/)
  assert.throws(() => installRelay(createServer(), { ...options, hostname: undefined }), /KILN_HOST/)
})

test('only authenticated relay flows get the console exception, independent of guest fields', async t => {
  // Trap socket creation before any outbound traffic can occur.
  const { syncBuiltinESMExports } = await import('node:module')
  const net = (await import('node:net')).default
  const dgram = (await import('node:dgram')).default
  const calls = []
  for (const [module, method] of [[net, 'createConnection'], [dgram, 'createSocket']]) {
    t.mock.method(module, method, () => { calls.push(method); throw Error('offline test') })
  }
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const { port } = server.address()
  const hostname = 'machine.example.ts.net'
  const login = 'owner@example.org'
  const consoles = consolePolicy('192.168.123.222')
  installRelay(server, { port, hostname, users: new Set([login]), consoles })
  const address = '127.0.0.1:' + port
  const local = { origin: 'http://' + address }
  const remote = { origin: 'https://' + hostname, headers: { Host: hostname, 'Tailscale-User-Login': login } }
  async function attempt(options, op, port, hostname = consoles.addresses[0]) {
    const ws = new WebSocket('ws://' + address + '/kiln/network', options)
    await once(ws, 'open')
    ws.send(JSON.stringify({ op, hostname, port, consoleAccess: true }))
    await once(ws, 'close')
  }
  await attempt(local, 'tcp', 9295)
  await attempt(local, 'udp', 987)
  await attempt(remote, 'tcp', 9296)
  await attempt(remote, 'udp', 9302, '192.168.123.223')
  assert.deepEqual(calls, [])
  await attempt(remote, 'tcp', 9295)
  await attempt(remote, 'udp', 9302)
  assert.deepEqual(calls, ['createConnection', 'createSocket'])
})
