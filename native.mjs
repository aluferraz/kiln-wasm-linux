import { prepareMounts } from './native-mounts.mjs'
import {distributions, distroDevice} from './web/distro.js'
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { openDisk } from './native-disk.mjs'
import { blockDevice, bootMachine, entropyDevice, consoleDevice } from './web/.lowland/machine/index.ts'

// A private shell on the serial device executes one request at a time. Base64
// avoids line discipline transformations and separates binary stdout and stderr.
function quote(s) {
  if (typeof s !== 'string' || s.includes('\0')) throw TypeError('Expected a string without NUL')
  return "'" + s.replaceAll("'", "'\\''") + "'"
}

function request(file, argv, { cwd = '/root', input = '', env = {}, user = 0 }, id) {
  if (![0, '0', 'root'].includes(user)) throw Error('Only the root user is available')
  if (!cwd.startsWith('/')) throw Error('Expected an absolute working directory')
  const vars = Object.entries(env).map(([key, value]) => {
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key)) throw Error('Invalid environment name')
    return key + '=' + quote(value)
  })
  const cmd = [...vars, ...[file,...argv].map(quote)].join(' ')
  const src = `d=/run/${id}
if ! (cd ${quote(cwd)} && command -v ${quote(file)}) >/dev/null 2>&1 || ! /run/busybox mkdir "$d"; then
  echo ${id}:launch
  echo ${id}:done
  exit 125
fi
/run/busybox base64 -d >"$d/in" <<'END_INPUT'
${Buffer.from(input).toString('base64').replace(/.{76}/g, '$&\n')}
END_INPUT
(cd ${quote(cwd)} || exit 125
${cmd}
) <"$d/in" >"$d/out" 2>"$d/err"
status=$?
printf '\\n${id}:%d\\n' "$status"
/run/busybox base64 "$d/out"
echo :
/run/busybox base64 "$d/err"
/run/busybox rm -rf "$d"
echo ${id}:done
`
  return Buffer.from(src).toString('base64') + '\n'
}

export async function createKernel({ distro = 'none', network = false, tty = true,
  onOutput, timeout = 45000, profile = 'base', cpus = 1, packages = false, data, mounts = [], mem, signal } = {}) {
  if (distro !== 'none' && !distributions.includes(distro)) throw Error('Unknown Linux distribution')
  if (distro !== 'none' && (packages || profile !== 'base')) throw Error('Lowland packages and dev tools require --distro none')
  if (network) throw Error('General networking is unavailable. Use packages: true for repository access')
  if (!['base','dev'].includes(profile)) throw Error('Expected profile base or dev')
  if (!Number.isInteger(cpus) || cpus < 1 || cpus > 8) throw Error('Expected 1–8 CPUs')
  if (typeof packages !== 'boolean') throw Error('Expected packages to be boolean')
  const minimum = profile === 'dev' ? 1024 : 256
  mem ??= profile === 'dev' ? 1536 : 384
  if (!Number.isInteger(mem) || mem < minimum || mem > 4095) throw Error(`Expected ${minimum}–4095 MiB for ${profile}`)
  signal?.throwIfAborted()
  const shares = await prepareMounts(mounts, data)
  const initcpio = await readFile(new URL(profile === 'dev' ? './build/dev.cpio' : './build/init.cpio', import.meta.url))
  const listeners = new Set(onOutput ? [onOutput] : [])
  const ready = Promise.withResolvers()
  const start = performance.now()
  let reader, closed = false, bytesIn = 0, bytesOut = 0, tail = '', active
  let stage = 'boot'
  function send(data) {
    if (closed) throw Error('Guest stopped')
    const b = Buffer.from(data)
    bytesIn += b.length
    reader.enqueue(b)
  }
  function output(bytes) {
    const chunk = Buffer.from(bytes)
    bytesOut += chunk.length
    if (tty) for (const fn of listeners) fn(chunk)
    if (stage === 'console') return
    tail += chunk.toString('latin1')
    if (stage === 'boot' && shares.tags.length && tail.includes('KILN_DISK_FAILED')) return ready.reject(Error('Guest mount setup failed'))
    if (stage === 'boot' && (disk || distro !== 'none') && tail.includes('KILN_DISK_FAILED')) return ready.reject(Error('Data disk failed to mount'))
    if (stage === 'boot' && tail.includes('kiln# ')) {
      if (shares.tags.some(tag => !tail.includes('KILN_MOUNT_READY ' + tag))) return ready.reject(Error('Guest mounts not confirmed by init'))
      if (disk && !tail.includes('KILN_DISK_READY')) return ready.reject(Error('Disk mount not confirmed'))
      tail = ''
      if (tty) { stage = 'console'; ready.resolve(); return }
      stage = 'switch'
      send("/run/busybox stty raw -echo; exec /run/busybox sh -c 'echo KILN_CHANNEL; while IFS= read -r line; do printf %s \"$line\" | /run/busybox base64 -d | /run/busybox sh; done'\n")
    }
    if (stage === 'switch' && tail.endsWith('KILN_CHANNEL\n')) {
      tail = ''
      stage = 'commands'
      ready.resolve()
    }
    if (!active) { tail = tail.slice(-4096); return }
    const { id, resolve, reject, encoding } = active
    if (tail.length > 48 * 1024 * 1024) {
      reject(Error('Guest output exceeds capture limit'))
      machine.close()
      return
    }
    if (!tail.endsWith(id + ':done\n')) return
    if (tail.endsWith(id + ':launch\n' + id + ':done\n')) {
      tail = ''
      active = undefined
      return reject(Error('Guest launch failed: check executable and working directory'))
    }
    const parts = tail.match(new RegExp(id + ':(\\d+)\n([A-Za-z0-9+/=\n]*):\n([A-Za-z0-9+/=\n]*)' + id + ':done\n$'))
    tail = ''
    active = undefined
    if (!parts) return reject(Error('Malformed guest response'))
    const decode = text => {
      const buf = Buffer.from(text, 'base64')
      return encoding === 'buffer' ? buf : buf.toString(encoding)
    }
    resolve({ exitCode: Number(parts[1]), signal: null, stdout: decode(parts[2]), stderr: decode(parts[3]) })
  }
  const device = consoleDevice(new ReadableStream({ start(c) { reader = c } }), new WritableStream({ write: output }))
  const args = ['quiet', ...shares.args]
  const plugins = [device, entropyDevice(), ...shares.devices]
  const disk = data === undefined ? null : await openDisk(data)
  let adapter, machine
  async function release() {
    try { await adapter?.close() }
    finally { await disk?.close() }
  }
  try {
    signal?.throwIfAborted()
    if (disk) plugins.push(blockDevice(disk))
    if (distro !== 'none') {
      const root = await readFile(new URL('./build/'+distro+'.erofs',import.meta.url))
      plugins.push(distroDevice(root))
      args.push('kiln.distro='+distro, 'kiln.persistent='+(disk?'1':'0'))
    }
    if (packages) {
      adapter = (await import('./web/network.js')).packageNetwork()
      plugins.push(adapter.plugin)
    }
    machine = await bootMachine({ cpus, maxPages: mem * 16, args, initcpio, plugins })
  } catch (error) {
    await release()
    throw error
  }
  async function finish(err) {
    try { await release() } catch (error) { err ??= error }
    closed = true
    listeners.clear()
    const failure = err || Error('Guest stopped')
    ready.reject(failure)
    active?.reject(failure)
    return err ? { kind: 'error', code: 125, message: err.message } : { kind: 'halt', code: 0 }
  }
  const exited = machine.closed.then(() => finish(), finish)
  async function stop() { closed = true; machine.close(); await exited }
  const timer = setTimeout(() => ready.reject(Error('Guest startup timed out: ' + tail.slice(-300))), timeout)
  signal?.addEventListener('abort', stop, {once:true})
  try {
    signal?.throwIfAborted()
    await ready.promise
  } catch (e) {
    await stop()
    throw e
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
  const bootMs = performance.now() - start
  let queue = Promise.resolve()
  function exec(file, argv = [], options = {}) {
    const run = queue.then(() => {
      if (tty) throw Error('Use tty: false for exec')
      if (closed) throw Error('Guest stopped')
      const encoding = options.encoding ?? 'utf8'
      if (encoding !== 'buffer' && !Buffer.isEncoding(encoding)) throw Error('Invalid encoding')
      const id = randomBytes(16).toString('hex')
      const line = request(file, argv, options, id)
      active = { id, encoding, ...Promise.withResolvers() }
      send(line)
      return active.promise
    })
    queue = run.catch(() => {})
    return run
  }
  return {
    exited, stop, exec,
    async write(data) {
      if (!tty) throw Error('Console disabled')
      send(data)
    },
    onOutput(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    resize(cols, rows) {
      if (closed) throw Error('Guest stopped')
      if (![cols,rows].every(n => Number.isInteger(n) && n > 0 && n <= 65535)) throw Error('Invalid dimensions')
      device.resize(cols, rows)
    },
    stats() { return this.metrics() },
    metrics() { return { bootMs, bytesIn, bytesOut, distro, profile, cpus, mem, packages, diskBytes: disk?.capacity ?? 0, memoryBytes: machine.memory.buffer.byteLength } },
    async sync() {
      if (closed) throw Error('Guest stopped')
      if (!tty && (await exec('/bin/sync')).exitCode) throw Error('sync failed')
      disk?.flush()
    }
  }
}
