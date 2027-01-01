#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { constants } from 'node:os'

const usage = `Usage: kiln [options]

Boot an offline BusyBox shell on the Wasm kernel. Press Ctrl-] to quit.
  --run COMMAND          Execute /bin/sh -c COMMAND and return its status
  --cwd PATH             Guest working directory for --run
  --timeout SECONDS      Limit startup and execution time (exit 124)
  --input TEXT           Send console text ({seconds} delay) or supply --run stdin
  --distro NAME          none (Wasm, default), alpine, debian, ubuntu, desktop, toolbox, kiln-agent, kiln-desktop or kiln-browser (ARM64)
  --safe                 Mount data without applying saved system overlays
  --nix                  Attach build/nix/packages.erofs on Kiln OS
  --systemd              Request systemd startup (requires --distro ubuntu)
  --net                  Enable public IPv4 TCP, UDP and DNS
  --net-wisp URL         Route through a trusted Wisp v2 endpoint
  --forward HOST:GUEST   Forward a loopback TCP port (repeatable, requires --net)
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
    nix: { type: 'boolean' }, safe: { type: 'boolean' }, systemd: { type: 'boolean' },
    'net-wisp': string, net: { type: 'boolean' }, 'no-net': { type: 'boolean' },
    forward: { ...string, multiple: true },
    mount: { ...string, multiple: true },
    profile: string, cpus: string, packages: { type: 'boolean' }, data: string,
    mem: string, run: string, cwd: string, timeout: string, input: string,
  } })
  if (v.help) return
  if (v.systemd && v.distro !== 'ubuntu') throw Error('--systemd requires --distro ubuntu')
  if (v['net-wisp'] !== undefined && (!v['net-wisp'] || v.net || v['no-net'] || v.packages)) {
    throw Error('--net-wisp requires a URL and conflicts with other network modes')
  }
  if (v.net && (v['no-net'] || v.packages)) throw Error('--net conflicts with --no-net or --packages')
  if (v['no-net'] && v.packages) throw Error('--packages conflicts with --no-net')
  if (v.cpus !== undefined && !/^[1-8]$/.test(v.cpus)) throw Error('--cpus requires 1–8')
  if (!['none','alpine','debian','ubuntu','desktop','toolbox','kiln-agent','kiln-desktop','kiln-browser'].includes(v.distro)) {
    throw Error('Expected --distro none, alpine, debian, ubuntu, desktop, toolbox, kiln-agent, kiln-desktop or kiln-browser')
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
      distro: v.distro, network: v['net-wisp'] ? { wisp: v['net-wisp'] } : v.net, tty: v.run === undefined,
      nix: v.nix, safe: v.safe, systemd: v.systemd,
      mounts: v.mount, forwards: v.forward,
      profile: v.profile, packages: v.packages, data: v.data,
      cpus: v.cpus === undefined ? undefined : Number(v.cpus),
      mem: v.mem === undefined ? undefined : Number(v.mem),
    },
    command: v.run, cwd: v.cwd, input: v.run === undefined ? consoleInput(v.input) : v.input, ms,
  }
}

// Keep --run stdin literal. In an interactive script, a delay applies
// before the following chunk. Preserve the original one second initial wait.
function consoleInput(input = '') {
  const steps = []
  let delay = 1000
  for (const [i, part] of input.split(/\{(\d+(?:\.\d+)?)\}/).entries()) {
    if (i % 2) {
      delay = Math.round(Number(part) * 1000)
      if (delay > 2147483647) throw Error('Console delay out of range')
    } else if (part) {
      const text = part.replace(/\\([nrt\\])/g, (_, ch) => ({ n: '\n', r: '\r', t: '\t' }[ch] ?? ch))
      steps.push({ delay, text })
    }
  }
  return steps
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
  let timer, index = 0
  function advance() {
    const step = input[index++]
    if (step) timer = setTimeout(() => {
      send(Buffer.from(step.text))
      advance()
    }, step.delay)
  }
  advance()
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
