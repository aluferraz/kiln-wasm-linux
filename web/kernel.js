// One worker owns each machine. Termination also cancels any in-flight asset requests.
export async function createKernel({ onOutput, snapshot, assetBase = './guest/', timeout = 45000 } = {}) {
  if (snapshot !== undefined && (!(snapshot instanceof ArrayBuffer) || !snapshot.byteLength)) {
    throw TypeError('Expected a nonempty snapshot ArrayBuffer')
  }
  let saving
  const base = new URL(assetBase, document.baseURI)
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  const listeners = new Set(onOutput ? [onOutput] : [])
  const ready = Promise.withResolvers()
  const exit = Promise.withResolvers()
  const encoder = new TextEncoder()
  let closed = false
  const timer = setTimeout(() => finish(1, Error('Linux did not reach the serial shell in time')), timeout)
  function finish(code, error) {
    if (closed) return
    closed = true
    clearTimeout(timer)
    worker.terminate()
    saving?.reject(error || Error('Machine stopped during snapshot'))
    ready.reject(error || Error('Machine stopped during startup'))
    listeners.clear()
    exit.resolve({ kind: code ? 'error' : 'halt', code })
  }
  worker.onerror = event => finish(1, Error(event.message || 'Cannot start VM worker'))
  worker.onmessage = ({ data }) => {
    if (data === 'ready') {
      clearTimeout(timer)
      ready.resolve()
    } else if (data === 'stopped') finish(0)
    else if (data.snapshot || data.saveError) {
      if (data.saveError) saving.reject(Error(data.saveError))
      else saving.resolve(data.snapshot)
      saving = null
    }
    else if (data.error) finish(1, Error(data.error))
    else {
      try { for (const fn of listeners) fn(data) }
      catch (error) { finish(1, error) }
    }
  }
  worker.postMessage({ base: base.href, snapshot })
  await ready.promise
  return {
    onOutput(fn) {
      if (closed) throw Error('Machine is stopped')
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async write(data) {
      if (closed) throw Error('Machine is stopped')
      if (typeof data === 'string') data = encoder.encode(data)
      if (!(data instanceof Uint8Array)) throw TypeError('Expected string or Uint8Array')
      worker.postMessage(data)
    },
    async snapshot() {
      if (closed) throw Error('Machine is stopped')
      if (saving) throw Error('Snapshot already in progress')
      saving = Promise.withResolvers()
      worker.postMessage('save')
      return saving.promise
    },
    async stop() {
      finish(0)
    },
    exited: exit.promise,
  }
}
