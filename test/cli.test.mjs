import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Exercise argument parsing, stdio, signals and cleanup in an isolated process.
function invoke(args, stdin = '') {
  const cwd = mkdtempSync(join(tmpdir(), 'kiln-cli-'))
  try {
    copyFileSync(new URL('../cli.mjs', import.meta.url), join(cwd, 'cli.mjs'))
    writeFileSync(join(cwd, 'trace'), '')
    writeFileSync(join(cwd, 'index.mjs'), `
      import { appendFileSync } from 'node:fs'
      const log = value => appendFileSync('trace', JSON.stringify(value) + '\\n')
      export async function createKernel(options) {
        log(options)
        if (options.data === 'slow') await new Promise(resolve => setTimeout(resolve, 100))
        if (options.data === 'error') throw Error('boot failed')
        const keepAlive = setInterval(() => {}, 500)
        const exit = Promise.withResolvers()
        return {
          async exec(path, argv, opts) {
            log([path, argv, opts])
            if (argv[1] === 'sleep') return new Promise(() => {})
            if (argv[1] === 'signal') return { signal: 'SIGTERM', exitCode: null }
            return { stdout: Buffer.from([0, 255]), stderr: Buffer.from('err'), exitCode: 42 }
          },
          onOutput(fn) { fn('ready'); return () => log('detach') },
          write(bytes) {
            log(bytes.toString())
            if (bytes.toString() === 'exit') exit.resolve({ kind: 'halt', code: 3 })
          },
          exited: exit.promise,
          async stop() { log('stop'); clearInterval(keepAlive) },
        }
      }
    `)
    const result = spawnSync(process.execPath, ['cli.mjs', ...args], { cwd, input: stdin, timeout: 5000 })
    assert.ifError(result.error)
    const trace = readFileSync(join(cwd, 'trace'), 'utf8').split('\n').filter(Boolean).map(JSON.parse)
    return { ...result, stderr: result.stderr.toString(), trace }
  } finally { rmSync(cwd, { recursive: true, force: true }) }
}

test('interactive defaults, output and Ctrl-] detach', () => {
  const r = invoke([], 'abc\x1dignored')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout.toString(), 'ready')
  assert.deepEqual(r.trace, [
    { distro: 'alpine', network: true, tty: true, mounts: [], forwards: [] },
    'abc', 'detach', 'stop',
  ])
})

test('delayed input reaches the terminal and exit status propagates', () => {
  const r = invoke(['--input', 'exit', '--distro', 'none'])
  assert.equal(r.status, 3, r.stderr)
  assert.equal(r.trace[0].distro, 'none')
  assert.deepEqual(r.trace.slice(1), ['exit', 'detach', 'stop'])
})

test('run preserves shell text, options, binary output and status', () => {
  const command = 'printf "$HOME"; exit 42'
  const r = invoke(['--run', command, '--cwd', '/tmp', '--input', 'foo', '--no-net',
    '--distro', 'debian', '--mem', '256', '--data', 'disk',
    '--mount', '.:/src:ro', '--mount', '/tmp:/tmp', '--forward', '8080:80', '--forward', '4443:443'])
  assert.equal(r.status, 42, r.stderr)
  assert.deepEqual(r.stdout, Buffer.from([0, 255]))
  assert.equal(r.stderr, 'err')
  assert.deepEqual(r.trace, [
    { distro: 'debian', network: false, tty: false, mem: 256, data: 'disk',
      mounts: ['.:/src:ro', '/tmp:/tmp'], forwards: ['8080:80', '4443:443'] },
    ['/bin/sh', ['-c', command], { cwd: '/tmp', input: 'foo', encoding: 'buffer' }],
    'stop',
  ])
})

test('deadline stops the VM and returns 124', () => {
  const r = invoke(['--run', 'sleep', '--timeout', '0.03'])
  assert.equal(r.status, 124, r.stderr)
  assert.match(r.stderr, /timed out/)
  assert.equal(r.trace.at(-1), 'stop')
})

test('signal and startup failure return distinct statuses', () => {
  assert.equal(invoke(['--run', 'signal']).status, 143)
  const r = invoke(['--data', 'error'])
  assert.equal(r.status, 125)
  assert.match(r.stderr, /boot failed/)
})

test('help and invalid options do not start a kernel', () => {
  const help = invoke(['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout.toString(), /Ctrl-\]/)
  assert.deepEqual(help.trace, [])
  for (const args of [['--mem', '0'], ['--timeout', 'NaN'], ['--mount', 'src'],
    ['--forward', '8000:99999'], ['--distro', 'bad'], ['--cwd', '/tmp'], ['--invalid']]) {
    const r = invoke(args)
    assert.equal(r.status, 125, String(args))
    assert.deepEqual(r.trace, [])
  }
})

test('timeout during startup releases the late VM without starting a command', () => {
  const r = invoke(['--data', 'slow', '--timeout', '0.02', '--run', 'unused'])
  assert.equal(r.status, 124, r.stderr)
  assert.deepEqual(r.trace.slice(1), ['stop'])
})

test('provisioned guest runs shell commands and honors deadlines', {
  skip: process.env.KILN_CLI_INTEGRATION !== '1',
}, () => {
  function runGuest(...args) {
    const result = spawnSync(process.execPath, ['cli.mjs', '--no-net', ...args], {
      cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 60000,
    })
    assert.ifError(result.error)
    return result
  }
  const r = runGuest('--cwd', '/tmp', '--run', 'pwd; uname -s; printf diagnostic >&2; exit 7')
  assert.equal(r.status, 7, r.stderr)
  assert.equal(r.stdout, '/tmp\nLinux\n')
  assert.equal(r.stderr, 'diagnostic')
  const slow = runGuest('--timeout', '3', '--run', 'sleep 30')
  assert.equal(slow.status, 124, slow.stderr)
  assert.match(slow.stderr, /timed out/)
})
