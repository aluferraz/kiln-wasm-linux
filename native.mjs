import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { bootMachine, entropyDevice, consoleDevice } from './web/.lowland/machine/index.ts'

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
if ! (cd ${quote(cwd)} && command -v ${quote(file)}) >/dev/null 2>&1 || ! mkdir "$d"; then
  echo ${id}:launch
  echo ${id}:done
  exit 125
fi
base64 -d >"$d/in" <<'END_INPUT'
${Buffer.from(input).toString('base64').replace(/.{76}/g, '$&\n')}
END_INPUT
(cd ${quote(cwd)} || exit 125
${cmd}
) <"$d/in" >"$d/out" 2>"$d/err"
status=$?
printf '\\n${id}:%d\\n' "$status"
base64 "$d/out"
echo :
base64 "$d/err"
rm -rf "$d"
echo ${id}:done
`
  return Buffer.from(src).toString('base64') + '\n'
}

export async function createKernel({ distro = 'none', network = false, tty = true,
  onOutput, timeout = 30000, mem, signal } = {}) {
  if (distro !== 'none') throw Error('This Wasm build supports --distro none only')
  if (network) throw Error('This Wasm build is offline')
  if (mem !== undefined && (!Number.isInteger(mem) || mem < 32 || mem > 4095)) throw Error('Invalid guest memory in MiB')
  signal?.throwIfAborted()
  const initcpio = await readFile(new URL('./build/init.cpio', import.meta.url))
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
    if (stage === 'boot' && tail.includes('kiln# ')) {
      tail = ''
      if (tty) { stage = 'console'; ready.resolve(); return }
      stage = 'switch'
      send("stty raw -echo; exec sh -c 'echo KILN_CHANNEL; while IFS= read -r line; do printf %s \"$line\" | base64 -d | sh; done'\n")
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
  const args = ['quiet']
  const maxPages = mem === undefined ? undefined : mem * 16
  const machine = await bootMachine({ cpus: 1, maxPages, args, initcpio, plugins: [device, entropyDevice()] })
  function finish(err) {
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
    metrics() { return { bootMs, bytesIn, bytesOut, memoryBytes: machine.memory.buffer.byteLength } },
    async sync() {
      if (tty) throw Error('Use tty: false for sync')
      if ((await exec('/bin/sync')).exitCode) throw Error('sync failed')
    }
  }
}
