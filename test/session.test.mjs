import test from 'node:test'
import assert from 'node:assert/strict'
import { createKernel, readGuestFile, writeGuestFile } from '../index.mjs'
import { randomBytes, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'

test(
  'console, PTY, binary pipes and termination',
  { timeout: 35000 },
  async (t) => {
    const vm = await createKernel()
    t.after(() => vm.stop())
    let log = ''
    const unsub = vm.onOutput((b) => (log += Buffer.from(b).toString()))
    await vm.resize(91, 33)
    await vm.write('stty size\n')
    const p = await vm.spawn('cat', [], { pty: false })
    const bytes = randomBytes(65537)
    const output = new Response(p.stdout).bytes()
    const error = new Response(p.stderr).text()
    await new Response(bytes).body.pipeTo(p.stdin)
    assert.deepEqual(await output, new Uint8Array(bytes))
    assert.equal(await error, '')
    assert.deepEqual(await p.ended, { type: 'exit', code: 0 })
    const tty = await vm.spawn()
    const text = new Response(tty.output).text()
    await tty.resize(105, 41)
    await tty.write('stty size; exit 3\n')
    assert.match(await text, /41 105/)
    assert.equal((await tty.ended).code, 3)
    const sleeper = await vm.spawn('sleep', ['60'], { pty: false })
    await sleeper.kill('SIGUSR1')
    assert.equal((await sleeper.ended).code, 138)
    assert.match(log, /33 91/)
    unsub()
    await vm.write('poweroff\n')
    assert.deepEqual(await vm.exited, { kind: 'halt', code: 0 })
    await assert.rejects(vm.exec('true'))
  },
)

test('persistent filesystem retains binary changes and rejects concurrent owners', async (t) => {
  const data = await realpath(await mkdtemp(join(tmpdir(), 'kiln-test-')))
  const opts = { distro: 'alpine', data, tty: false }
  const name =
    'kiln-' +
    createHash('sha256')
      .update(data + '\0alpine')
      .digest('hex')
  let vm
  t.after(async () => {
    await vm?.stop()
    try {
      execFileSync('docker', ['rm', name])
    } finally {
      await rm(data, { recursive: true, force: true })
    }
  })
  vm = await createKernel(opts)
  await assert.rejects(createKernel(opts), { code: 'EEXIST' })
  const path = '/tmp/literal $PATH'
  const bytes = randomBytes(8193)
  await writeGuestFile(vm, path, 'one')
  await vm.exec('chmod', ['640', path])
  await writeGuestFile(vm, path, bytes)
  await vm.sync()
  await vm.stop()
  vm = await createKernel(opts)
  assert.deepEqual(await readGuestFile(vm, path), bytes)
  assert.equal((await vm.exec('stat', ['-c', '%a', path])).stdout, '640\n')
  await assert.rejects(readGuestFile(vm, 'relative'))
  await assert.rejects(writeGuestFile(vm, '/tmp', bytes))
  await assert.rejects(vm.exec('/no-such-command'))
  assert.equal((await vm.exec('pwd')).stdout, '/root\n')
})

test('invalid requests fail before launch', async () => {
  for (const opts of [
    { mem: -1 },
    { distro: '__proto__' },
    { mounts: ['/:/proc'] },
    { forwards: ['1:2'] },
    { network: 'none' },
  ])
    await assert.rejects(createKernel(opts))
})

test('abort interrupts an in-flight guest and releases the machine', async (t) => {
  const vm = await createKernel({ tty: false })
  t.after(() => vm.stop())
  const task = vm.exec('sleep', ['25'], { signal: AbortSignal.timeout(500) })
  await assert.rejects(task, { name: 'AbortError' })
  assert.equal((await vm.exited).kind, 'halt')
})

test(
  'loopback forwarding reaches a guest HTTP service',
  { timeout: 45000 },
  async (t) => {
    const { createServer } = await import('node:net')
    const reservation = createServer()
    await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve))
    const { port } = reservation.address()
    await new Promise((resolve) => reservation.close(resolve))
    const vm = await createKernel({
      tty: false,
      network: true,
      forwards: [port + ':8050'],
    })
    t.after(() => vm.stop())
    await vm.writeFile('/tmp/index.html', 'kiln-test')
    const server = await vm.spawn('httpd', ['-f', '-h', '/tmp', '-p', '8050'], {
      pty: false,
    })
    let response
    for (let i = 0; i < 30 && !response; i++) {
      try {
        response = await fetch('http://127.0.0.1:' + port, {
          signal: AbortSignal.timeout(500),
        })
      } catch {
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    assert.ok(response?.ok)
    assert.equal(await response.text(), 'kiln-test')
    await server.kill()
  },
)
