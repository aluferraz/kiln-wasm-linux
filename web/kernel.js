import {bootMachine, bootConsole, consoleDevice, entropyDevice} from './.lowland/machine/index.ts'

export async function createKernel({ onOutput, timeout = 45000 } = {}) {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    throw Error('Shared memory is unavailable. Use localhost or HTTPS with COOP and COEP headers.')
  }
  const started = performance.now()
  const response = await fetch(new URL('./guest/init.cpio', document.baseURI))
  if (!response.ok) throw Error('Cannot load init.cpio (HTTP ' + response.status + ')')
  const initcpio = new Uint8Array(await response.arrayBuffer())
  const listeners = new Set(onOutput ? [onOutput] : [])
  const ready = Promise.withResolvers()
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let tail = ''
  let booting = true
  let closed = false
  let input
  let bytesIn = 0
  let bytesOut = 0
  function write(chunk) {
    bytesOut += chunk.byteLength
    if (booting) {
      tail = (tail + decoder.decode(chunk, {stream:true})).slice(-8192)
      if (tail.includes('kiln# ')) {
        booting = false
        ready.resolve()
      }
    }
    for (const fn of listeners) fn(chunk)
  }
  const tty = consoleDevice(
    new ReadableStream({ start(controller) { input = controller } }),
    new WritableStream({write}),
  )
  const vm = await bootMachine({
    cpus: 1,
    initcpio,
    plugins: [bootConsole(new WritableStream({write})), tty, entropyDevice()],
  })
  function finish(error) {
    closed = true
    listeners.clear()
    ready.reject(error || Error('Machine stopped during startup'))
    return error ? {kind:'error', code:1, message:error.message} : {kind:'halt', code:0}
  }
  const exited = vm.closed.then(() => finish(), finish)
  const timer = setTimeout(() => ready.reject(Error('Linux did not reach the shell in time')), timeout)
  try {
    await ready.promise
  } catch (error) {
    vm.close()
    throw error
  } finally {
    clearTimeout(timer)
  }
  function assertRunning() {
    if (closed) throw Error('Machine is stopped')
  }
  return {
    onOutput(fn) {
      assertRunning()
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async write(data) {
      assertRunning()
      if (typeof data === 'string') data = encoder.encode(data)
      if (!(data instanceof Uint8Array)) throw TypeError('Expected string or Uint8Array')
      bytesIn += data.byteLength
      input.enqueue(data.slice())
    },
    resize(columns, rows) {
      assertRunning()
      tty.resize(columns, rows)
    },
    stats() {
      return {elapsedMs: performance.now() - started, bytesIn, bytesOut, memoryBytes: vm.memory.buffer.byteLength, closed}
    },
    async stop() {
      closed = true
      vm.close()
      await exited
    },
    exited,
  }
}
