import { launch } from './session.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { mkdir, realpath, stat, rmdir } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { posix, join } from 'node:path'
import { images } from './images.mjs'

const run = promisify(execFile)
async function docker(...args) {
  return (
    await run('docker', args, { timeout: 30000, maxBuffer: 1024 * 1024 })
  ).stdout.trim()
}
function absolute(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0'))
    throw Error('Expected absolute guest path')
  return path
}
function integer(n, min, max) {
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw RangeError('Expected integer between ' + min + ' and ' + max)
  return n
}
function checkDistro(name) {
  if (typeof name !== 'string' || !Object.hasOwn(images, name))
    throw Error('Unknown distro')
  return name
}
export async function fetchDistro(name) {
  await docker('pull', '--platform=linux/arm64', images[checkDistro(name)])
  return name
}

async function config({
  network = false,
  mem = 256,
  mounts = [],
  forwards = [],
}) {
  if (typeof network !== 'boolean') throw TypeError('Expected boolean network')
  const args = [
    '--init',
    '--platform=linux/arm64',
    '--pull=never',
    '--pids-limit=256',
    '--memory=' + integer(mem, 16, 65536) + 'm',
    '--security-opt=no-new-privileges',
    '--cap-drop=NET_RAW',
    '--network=' + (network ? 'bridge' : 'none'),
  ]
  for (const spec of mounts) {
    const [host, target, mode, ...rest] = spec.split(':')
    if (!host || rest.length || (mode !== undefined && mode !== 'ro'))
      throw Error('Invalid mount')
    const src = await realpath(host),
      dst = posix.normalize(absolute(target))
    if (
      !(await stat(src)).isDirectory() ||
      /[,"\n]/.test(src + dst) ||
      dst === '/' ||
      /^\/(dev|proc|sys|run|\.kiln)(\/|$)/.test(dst)
    )
      throw Error('Unsafe mount')
    args.push(
      '--mount',
      'type=bind,src=' + src + ',dst=' + dst + (mode ? ',readonly' : ''),
    )
  }
  for (const spec of forwards) {
    if (!network || !/^\d+:\d+$/.test(spec))
      throw Error('Forwarding requires network and host:guest ports')
    args.push(
      '-p',
      '127.0.0.1:' +
        spec
          .split(':')
          .map((n) => integer(Number(n), 1, 65535))
          .join(':'),
    )
  }
  return args
}

// A directory lock serializes writers even while the container is stopped.
export async function createKernel(options = {}) {
  const { distro = 'none', data, tty = true } = options
  const image = images[checkDistro(distro)]
  const args = await config(options)
  let lock,
    id,
    name = 'kiln-' + randomUUID(),
    fresh = false
  if (data !== undefined) {
    if (typeof data !== 'string' || !data) throw Error('Missing data directory')
    await mkdir(data, { recursive: true, mode: 0o700 })
    const path = await realpath(data)
    name =
      'kiln-' +
      createHash('sha256')
        .update(path + '\0' + distro)
        .digest('hex')
    lock = join(path, '.' + distro + '.lock')
    await mkdir(lock, { mode: 0o700 })
  }
  const unlock = async () => {
    if (lock) await rmdir(lock)
  }
  try {
    const label = createHash('sha256')
      .update(JSON.stringify([image, args, name]))
      .digest('hex')
    if (lock) {
      const found = await docker(
        'ps',
        '-aq',
        '--no-trunc',
        '--filter',
        'name=^/' + name + '$',
      )
      if (found) {
        const state = JSON.parse(
          await docker('inspect', '--format', '{{json .State.Running}}', found),
        )
        if (
          state ||
          (await docker(
            'inspect',
            '--format',
            '{{index .Config.Labels "kiln.config"}}',
            found,
          )) !== label
        )
          throw Error('Persistent guest busy or configuration changed')
        id = found
      }
    }
    if (!id) {
      id = await docker(
        'create',
        '--name',
        name,
        '--label',
        'kiln.config=' + label,
        ...args,
        image,
        '/bin/sh',
        '-c',
        'while :; do sleep 86400; done',
      )
      fresh = true
    }
    if (fresh) {
      for (const [local, dest] of [
        ['build/kiln', '/.kiln'],
        ['guest/profile', '/.kilnrc'],
      ])
        await docker(
          'cp',
          fileURLToPath(new URL(local, import.meta.url)),
          id + ':' + dest,
        )
    }
    await docker('start', id)
    return new Kernel(id, !!lock, unlock, tty)
  } catch (error) {
    try {
      if (fresh) await docker('rm', '-f', id)
    } finally {
      await unlock()
    }
    throw error
  }
}

class Kernel {
  #id
  #persistent
  #unlock
  #closing
  #console
  #finish
  #listeners = new Set()
  #started = performance.now()
  #runs = 0
  constructor(id, persistent, unlock, tty) {
    this.#id = id
    this.#persistent = persistent
    this.#unlock = unlock
    const { promise, resolve } = Promise.withResolvers()
    this.exited = promise
    this.#finish = resolve
    if (tty) {
      const p = (this.#console = launch(
        id,
        docker,
        [
          'exec',
          '-i',
          '-w',
          '/root',
          '-e',
          'ENV=/.kilnrc',
          '-e',
          'TERM=xterm-256color',
        ],
        '/bin/sh',
        ['-i'],
      ))
      const drain = async () => {
        for await (const bytes of p.output)
          for (const fn of this.#listeners) fn(bytes)
      }
      Promise.all([p.ended, drain()])
        .then(
          ([r]) => this.#close(r.code),
          () => this.#close(125),
        )
        .catch(() => {})
    }
  }
  #open() {
    if (this.#closing) throw Error('Guest is stopped')
  }
  onOutput(fn) {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }
  write(bytes) {
    this.#open()
    if (!this.#console) throw Error('Console disabled')
    return this.#console.write(bytes)
  }
  async resize(cols, rows) {
    this.#open()
    if (!this.#console) throw Error('Console disabled')
    return this.#console.resize(cols, rows)
  }
  #flags(file, args, { cwd = '/root', env = {}, user }) {
    this.#open()
    if (
      !file ||
      typeof file !== 'string' ||
      !Array.isArray(args) ||
      args.some((a) => typeof a !== 'string')
    )
      throw TypeError('Invalid argv')
    const flags = ['exec', '-i', '-w', absolute(cwd)]
    if (user !== undefined) flags.push('-u', String(user))
    for (const [key, value] of Object.entries(env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string')
        throw Error('Invalid environment')
      flags.push('-e', key + '=' + value)
    }
    return flags
  }
  async spawn(file = '/bin/sh', args = [], options = {}) {
    const flags = this.#flags(file, args, options)
    this.#runs++
    return launch(this.#id, docker, flags, file, args, options)
  }
  async exec(file, args = [], options = {}) {
    const {
      input = '',
      encoding = 'utf8',
      maxBuffer = 16 << 20,
      signal,
    } = options
    signal?.throwIfAborted()
    const flags = this.#flags(file, args, options)
    const token = randomUUID()
    if (typeof input !== 'string' && !(input instanceof Uint8Array))
      throw TypeError('Expected text or bytes')
    integer(maxBuffer, 1, 1 << 30)
    this.#runs++
    const task = run(
      'docker',
      [...flags, this.#id, '/.kiln', token, file, ...args],
      { encoding: 'buffer', maxBuffer: maxBuffer + 64, signal },
    )
    task.child.stdin?.on('error', () => {})
    task.child.stdin?.end(input)
    let result
    try {
      result = await task
    } catch (e) {
      if (
        e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ||
        e.name === 'AbortError'
      )
        await this.stop()
      throw e
    }
    const i = result.stderr.lastIndexOf('\0' + token + ':')
    const match =
      i >= 0 &&
      /^(-?\d+):(\d+)$/.exec(
        result.stderr.subarray(i + token.length + 2).toString(),
      )
    if (!match) throw Error('Missing guest status')
    if (result.stdout.length > maxBuffer || i > maxBuffer)
      throw RangeError('Guest output exceeds maxBuffer')
    const decode = (b) =>
      encoding === 'buffer' || encoding === null ? b : b.toString(encoding)
    return {
      stdout: decode(result.stdout),
      stderr: decode(result.stderr.subarray(0, i)),
      exitCode: +match[2] ? null : +match[1],
      signal: +match[2] || null,
    }
  }
  async readFile(path, encoding = 'buffer', options = {}) {
    const r = await this.exec(
      '/bin/sh',
      ['-ec', 'test -f "$1" && cat "$1"', 'read', absolute(path)],
      { maxBuffer: 64 << 20, ...options, encoding, cwd: '/' },
    )
    if (r.exitCode !== 0) throw Error(r.stderr.toString())
    return r.stdout
  }
  async writeFile(path, bytes, options = {}) {
    const r = await this.exec(
      '/bin/sh',
      [
        '-ec',
        `
      dst=$1
      [ ! -d "$dst" ] || exit 1
      tmp=$(mktemp "$dst.XXXXXXXX")
      trap 'rm -f "$tmp"' EXIT
      cat > "$tmp"
      if [ -f "$dst" ]; then chmod "$(stat -c %a "$dst")" "$tmp"; fi
      mv -f "$tmp" "$dst"
    `,
        'write',
        absolute(path),
      ],
      { ...options, cwd: '/', input: bytes },
    )
    if (r.exitCode !== 0) throw Error(r.stderr || 'Guest write failed')
  }
  async sync() {
    if ((await this.exec('sync')).exitCode !== 0) throw Error('sync failed')
  }
  stats() {
    return {
      commands: this.#runs,
      elapsedMs: performance.now() - this.#started,
      closing: !!this.#closing,
    }
  }
  stop() {
    return this.#close(0)
  }
  #close(code) {
    return (this.#closing ??= (async () => {
      try {
        if (this.#persistent) await docker('stop', '-t', '1', this.#id)
        else await docker('rm', '-f', this.#id)
        await this.#unlock()
        this.#finish({ kind: 'halt', code })
      } catch (e) {
        this.#finish({ kind: 'error', code: 125 })
        throw e
      } finally {
        this.#listeners.clear()
      }
    })())
  }
}

export function readGuestFile(vm, path, options) {
  return vm.readFile(path, 'buffer', options)
}
export function writeGuestFile(vm, path, bytes, options) {
  return vm.writeFile(path, bytes, options)
}
