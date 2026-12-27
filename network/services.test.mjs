import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createKernel } from '../native.mjs'

test('no network by default, forwards explicitly gated', async t => {
  await assert.rejects(createKernel({ forwards: ['1234:9876'] }), /requires --net/)
  await assert.rejects(createKernel({ network: true, forwards: ['0:9876'] }), /HOST:GUEST/)
  const vm = await createKernel({ tty: false })
  t.after(() => vm.stop())
  assert.equal(vm.metrics().network, false)
  assert.equal((await vm.exec('/bin/sh', ['-c', 'test ! -d /sys/class/net/eth0'])).exitCode, 0)
  await assert.rejects(vm.connect(80), /disabled/)
  await assert.rejects(vm.fetch('http://localhost/'), /disabled/)
})

test('Linux DHCP, guest HTTP, stream connection, localhost forwarding and cleanup', async t => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  server.close()
  const vm = await createKernel({ tty: false, network: true, forwards: [port + ':9080'] })
  t.after(() => vm.stop())
  const result = await vm.exec('/bin/sh', ['-ec', 'cat /proc/net/pnp; echo test-response > /tmp/index.html; busybox httpd -p 9080 -h /tmp'])
  assert.equal(result.exitCode, 0, result.stderr)
  assert.match(result.stdout, /#PROTO: DHCP\nnameserver 192\.0\.2\.1/)
  const response = await vm.fetch('http://localhost:9080/')
  assert.equal(await response.text(), 'test-response\n')
  const forwarded = await fetch('http://127.0.0.1:' + port + '/')
  assert.equal(await forwarded.text(), 'test-response\n')
  const socket = await vm.connect(9080)
  const writer = socket.writable.getWriter()
  await writer.write(Buffer.from('GET / HTTP/1.0\r\n\r\n'))
  await writer.close()
  const output = await new Response(socket.readable).text()
  assert.match(output, /test-response/)
  await vm.stop()
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  server.close()
})

test('CLI delayed console chunks, safe-mode argument, and literal --run stdin', { timeout: 40000 }, async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const file = fileURLToPath(new URL('../cli.mjs', import.meta.url))
  const cli = (...args) => promisify(execFile)(process.execPath, [file, ...args], { timeout: 18000 })
  const consoleResult = await cli('--distro', 'none', '--safe', '--input', '{0.1}cat /proc/cmdline\\n{0.1}exit\\n')
  assert.match(consoleResult.stdout, /kiln\.safe=1/)
  const literal = '{1}echo test\\n'
  assert.equal((await cli('--distro', 'none', '--input', literal, '--run', 'cat')).stdout, literal)
  await assert.rejects(cli('--net-wisp', 'wss://example.com/', '--no-net'), /conflicts/)
  await assert.rejects(cli('--systemd', '--distro', 'debian'), /requires/)
  await assert.rejects(createKernel({ jit: false }), /JIT/)
})
