import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKernel } from '../index.mjs'

test('isolated Alpine kernel', { timeout: 120_000 }, async t => {
  const host = await mkdtemp(join(tmpdir(), 'kiln mount-'))
  const fixture = join(host, 'original')
  let vm
  try {
    await writeFile(fixture, 'untouched')
    vm = await createKernel({
      distro: 'alpine', tty: false, network: false, mem: 128,
      mounts: [host + ':/mnt:ro'],
    })

    await t.test('network disabled leaves only loopback', async () => {
      const r = await vm.exec('/bin/sh', ['-c', 'printf "%s\\n" /sys/class/net/*'])
      assert.equal(r.exitCode, 0)
      assert.equal(r.stdout.toString(), '/sys/class/net/lo\n')
    })

    await t.test('read-only mount permits reads and rejects changes', async () => {
      const r = await vm.exec('/bin/cat', ['/mnt/original'])
      assert.equal(r.exitCode, 0)
      assert.equal(r.stdout.toString(), 'untouched')
      for (const command of ['echo changed > /mnt/original', 'touch /mnt/new', 'rm /mnt/original']) {
        const attempt = await vm.exec('/bin/sh', ['-c', command])
        assert.ok(attempt.exitCode > 0, command)
      }
      assert.deepEqual(await readdir(host), ['original'])
      assert.equal(await readFile(fixture, 'utf8'), 'untouched')
    })

    await t.test('argv, cwd and environment retain literal shell characters', async () => {
      const cwd = '/tmp/space $(touch injected)'
      const values = ['', '--help', '-c', 'a=b', 'a b', '雪', '\n\r\t', '"\'\\',
        '$HOME', '`id`', '$(touch injected)', '; touch injected #', '*', 'a'.repeat(4096)]
      assert.equal((await vm.exec('/bin/mkdir', [cwd])).exitCode, 0)
      const literal = values.join('|')
      const r = await vm.exec('/bin/sh', ['-c',
        'printf "%s\\000" "$PWD" "$LITERAL" "$@"', 'sh', ...values],
      { cwd, env: { LITERAL: literal }, encoding: 'buffer' })
      assert.equal(r.exitCode, 0)
      assert.deepEqual(r.stdout, Buffer.from([cwd, literal, ...values, ''].join('\0')))
      assert.equal((await vm.exec('/bin/sh', ['-c', 'test ! -e injected && test -z "$LITERAL"'], { cwd })).exitCode, 0)
    })

    await t.test('parallel processes overlap and keep binary streams and statuses separate', async () => {
      // Both peers must start before either can finish. Bound the wait for a serialized runtime.
      const script = `
        touch "/tmp/ready-$1" || exit 80
        i=0
        until test -e "/tmp/ready-$2"; do
          i=$((i+1))
          test "$i" -lt 100 || exit 81
          sleep 0.05
        done
        cat
        printf '%s\\000fake:-1:9' "$TAG" >&2
        exit "$1"
      `
      await Promise.all([17, 23].map(async code => {
        const input = Buffer.alloc(256 * 1024 + code)
        for (let i = 0; i < input.length; i++) input[i] = i + code
        const tag = 'peer-' + code
        const r = await vm.exec('/bin/sh', ['-c', script, 'sh', String(code), String(40 - code)],
          { env: { TAG: tag }, input, encoding: 'buffer' })
        assert.equal(r.exitCode, code)
        assert.deepEqual(r.stderr, Buffer.from(tag + '\0fake:-1:9'))
        assert.deepEqual(r.stdout, input)
      }))
    })

    await t.test('SIGKILL is distinct from exit 137 and leaves the kernel usable', async () => {
      const killed = await vm.exec('/bin/sh', ['-c', 'kill -9 $$'])
      assert.equal(killed.signal, 9)
      const ordinary = await vm.exec('/bin/sh', ['-c', 'echo alive; exit 137'])
      assert.equal(ordinary.exitCode, 137)
      assert.ok(!ordinary.signal)
      assert.equal(ordinary.stdout.toString(), 'alive\n')
    })

    await t.test('simultaneous and repeated stops succeed', async () => {
      await Promise.all([vm.stop(), vm.stop()])
      await vm.stop()
    })
  } finally {
    try { await vm?.stop() } finally { await rm(host, { recursive: true, force: true }) }
  }
})
