import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createKernel } from '../native.mjs'

function cli(args, input = '') {
  const result = spawnSync(process.execPath, ['native-cli.mjs', ...args], {
    cwd: new URL('../', import.meta.url), input, timeout: 30000,
    env: { ...process.env, PATH: '/nonexistent' },
  })
  assert.ifError(result.error)
  return result
}

test('offline Wasm CLI separates binary streams, status and cwd', () => {
  const r = cli(['--no-net', '--distro', 'none', '--cwd', '/tmp',
    '--run', "uname -m; pwd; printf '\\000\\377'; printf error >&2; exit 42"])
  assert.equal(r.status, 42, r.stderr.toString())
  assert.deepEqual(r.stdout, Buffer.concat([Buffer.from('wasm\n/tmp\n'), Buffer.from([0,255])]))
  assert.equal(r.stderr.toString(), 'error')
})

test('interactive delayed input and Ctrl-] shutdown', () => {
  const r = cli(['--input', 'uname -m\nexit\n'])
  assert.equal(r.status, 0, r.stderr.toString())
  assert.match(r.stdout.toString(), /kiln# [^\n]*\r?\nwasm\r?\n/)
  assert.equal(cli([], '\x1d').status, 0)
})

test('deadline, failure to launch and signal statuses', () => {
  assert.equal(cli(['--timeout','0.02','--run','sleep 30']).status, 124)
  assert.equal(cli(['--timeout','3','--run','sleep 30']).status, 124)
  assert.equal(cli(['--cwd','/not-present','--run','true']).status, 125)
  assert.equal(cli(['--run','kill -TERM $$']).status, 143)
})

test('commands share one guest, preserve bytes and keep argv literal', {timeout:30000}, async t => {
  const vm = await createKernel({ tty:false, mem:256 })
  t.after(() => vm.stop())
  const probe = await vm.exec('/bin/sh', ['-c','pwd; head -1 /proc/meminfo'])
  assert.match(probe.stdout, /^\/root\nMemTotal:/)
  const kib = Number(probe.stdout.match(/(\d+) kB/)[1])
  assert.ok(kib > 200 * 1024 && kib <= 256 * 1024)
  assert.equal(probe.signal, null)
  assert.deepEqual(vm.stats(),vm.metrics())
  const bytes = Buffer.from(Array.from({length:8192}, (_,i) => i % 256))
  const [write, read] = await Promise.all([
    vm.exec('/bin/sh',['-c','cat > /tmp/data'],{input:bytes}),
    vm.exec('/bin/cat',['/tmp/data'],{encoding:'buffer'}),
  ])
  assert.equal(write.exitCode, 0)
  assert.deepEqual(read.stdout, bytes)
  const literal = "a ' $(id)\n\""
  const r = await vm.exec('/bin/sh',['-c','printf %s "$1$VAR"','sh',literal],{env:{VAR:literal}})
  assert.equal(r.stdout,literal + literal)
  await vm.sync()
  assert.ok(vm.metrics().bytesIn > 8192)
  await Promise.all([vm.stop(), vm.stop()])
  assert.deepEqual(await vm.exited,{kind:'halt',code:0})
  await assert.rejects(vm.exec('/bin/true'), /stopped/)
})
