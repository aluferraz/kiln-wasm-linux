#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { constants } from 'node:os'

const usage = `Usage: kiln [options]

Boot an offline BusyBox shell on the Wasm kernel. Press Ctrl-] to quit.
  --run COMMAND          Execute /bin/sh -c COMMAND and return its status
  --cwd PATH             Guest working directory for --run
  --timeout SECONDS      Limit startup and execution time (exit 124)
  --input TEXT           Send delayed terminal keystrokes or supply --run stdin
  --distro NAME          none (Wasm, default), alpine or debian (ARM64)
  --no-net               Disable networking (default)
  --packages             Enable Lowland package repository access
  --profile NAME         base (default) or dev
  --mount /HOST:/GUEST[:ro]  Share a host directory (repeatable)
  --data PATH            Open or create a raw 128 MiB ext4 disk
  --cpus COUNT           Virtual CPUs, 1–8 (default 1)
  --mem MIB              Memory, default 384 base or 1536 dev
  -h, --help             Show this help
`

function parse() {
  const string = { type: 'string' }
  const { values: v } = parseArgs({ options: {
    help: { type: 'boolean', short: 'h' },
    distro: { ...string, default: 'none' },
    'no-net': { type: 'boolean' },
    mount: { ...string, multiple: true },
    profile: string, cpus: string, packages: { type: 'boolean' }, data: string,
    mem: string, run: string, cwd: string, timeout: string, input: string,
  } })
  if (v.help) return
  if (v['no-net'] && v.packages) throw Error('--packages conflicts with --no-net')
  if (v.cpus !== undefined && !/^[1-8]$/.test(v.cpus)) throw Error('--cpus requires 1–8')
  if (!['none','alpine','debian'].includes(v.distro)) {
    throw Error('Expected --distro none, alpine or debian')
  }
  if (v.mem !== undefined && (!/^\d+$/.test(v.mem) || !Number.isSafeInteger(+v.mem) || +v.mem < 1)) {
    throw Error('--mem requires a positive integer in MiB')
  }
  const ms = Math.ceil(Number(v.timeout) * 1000)
  if (v.timeout !== undefined && !(ms > 0 && ms <= 2147483647)) {
    throw Error('--timeout requires positive seconds up to 2147483.647')
  }
  if (v.cwd !== undefined && v.run === undefined) throw Error('--cwd requires --run')
  return {
    kernel: {
      distro: v.distro, network: false, tty: v.run === undefined,
      mounts: v.mount,
      profile: v.profile, packages: v.packages, data: v.data,
      cpus: v.cpus === undefined ? undefined : Number(v.cpus),
      mem: v.mem === undefined ? undefined : Number(v.mem),
    },
    command: v.run, cwd: v.cwd, input: v.input, ms,
  }
}

function signalStatus(signal) {
  const number = typeof signal === 'number' ? signal : constants.signals[signal]
  return number ? 128 + number : 125
}

function attachConsole(vm, input, finish, fail) {
  const { stdin, stdout } = process
  const wasRaw = stdin.isRaw

  function send(bytes) {
    try {
      const end = bytes.indexOf(0x1d)
      const data = end < 0 ? bytes : bytes.subarray(0, end)
      if (data.length) Promise.resolve(vm.write(data)).catch(fail)
      if (end >= 0) finish(0)
    } catch (err) { fail(err) }
  }
  async function resize() {
    try {
      if (stdout.columns && stdout.rows) await vm.resize(stdout.columns, stdout.rows)
    } catch (err) { fail(err) }
  }
  if (stdin.isTTY) stdin.setRawMode(true)
  stdin.on('data', send)
  stdin.on('error', fail)
  stdout.on('resize', resize)
  resize()
  const timer = input === undefined ? undefined : setTimeout(() => send(Buffer.from(input)), 1000)
  return () => {
    clearTimeout(timer)
    stdin.off('data', send)
    stdin.off('error', fail)
    stdin.pause()
    if (stdin.isTTY) stdin.setRawMode(wasRaw)
    stdout.off('resize', resize)
  }
}

async function run({ kernel, command, cwd, input, ms }) {
  const { createKernel } = await import('./native.mjs')
  const controller = new AbortController()
  kernel.signal = controller.signal
  if (kernel.tty) kernel.onOutput = bytes => process.stdout.write(bytes)
  const { promise: done, resolve: finish, reject: fail } = Promise.withResolvers()
  const signals = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(s => [s, () => finish(signalStatus(s))]))
  for (const [signal, handler] of signals) process.on(signal, handler)
  const timer = ms && setTimeout(() => {
    console.error('kiln: timed out')
    finish(124)
  }, ms)
  let vm, detach, closed = false
  async function start() {
    vm = await createKernel(kernel)
    if (closed) return vm.stop()
    if (kernel.tty) {
      detach = attachConsole(vm, input, finish, fail)
      const { kind, code } = await vm.exited
      finish(kind === 'signal' ? signalStatus(code) : code ?? 125)
    } else {
      const result = await vm.exec('/bin/sh', ['-c', command], { cwd, input, encoding: 'buffer' })
      if (closed) return
      if (result.stdout) process.stdout.write(result.stdout)
      if (result.stderr) process.stderr.write(result.stderr)
      finish(result.signal ? signalStatus(result.signal) : result.exitCode ?? 125)
    }
  }
  const running = start().catch(fail)
  try {
    return await done
  } finally {
    closed = true
    controller.abort()
    clearTimeout(timer)
    for (const [signal, handler] of signals) process.off(signal, handler)
    try {
      detach?.()
    } finally {
      // A timeout during boot still owns the eventual VM and must release it.
      if (!vm) await running
      else await vm.stop()
    }
  }
}

try {
  const options = parse()
  if (options) process.exitCode = await run(options)
  else process.stdout.write(usage)
} catch (err) {
  console.error('kiln:', err.message)
  process.exitCode = 125
}
