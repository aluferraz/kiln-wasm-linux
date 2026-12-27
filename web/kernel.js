import {processAPI} from './process.js'
import {distributions, distroDevice} from './distro.js'
import {internetNetwork, packageNetwork, guestServices} from './network.js'
import {browserHost} from '../network/browser.mjs'
import {vsockDevice,bootMachine, bootConsole, blockDevice, consoleDevice, entropyDevice} from './.lowland/machine/index.ts'

import {openDisk} from './storage.js'
export {exportDisk, importDisk, resetDisk, diskSize} from './storage.js'

export async function createKernel({ onOutput, timeout = 45000, storage = false, vsock = undefined, plugins = [], args = [], profile = 'base', safe = false, memoryMiB, systemd = false, network = false, cpus = 1 } = {}) {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    throw Error('Shared memory is unavailable. Use localhost or HTTPS with COOP and COEP headers.')
  }
  const distro = distributions.includes(profile)
  if (!distro && !['base','dev'].includes(profile)) throw RangeError('Invalid profile')
  if (!Number.isInteger(cpus) || cpus < 1 || cpus > 8) throw RangeError('Expected 1–8 CPUs')
  if (safe) args=[...args,'kiln.safe=1']
  if (systemd && profile !== 'ubuntu') throw Error('systemd requires Ubuntu')
  if (systemd) args=[...args,'kiln.systemd=1']
  if (memoryMiB!==undefined && (!Number.isInteger(memoryMiB)||memoryMiB<128||memoryMiB>4095))throw RangeError('Expected 128–4095 MiB')
  const sessions=vsock || plugins.find(p=>typeof p.listen==='function' && typeof p.connect==='function') || vsockDevice()
  if(!plugins.includes(sessions))plugins=[...plugins,sessions]
  args=[...args,'kiln.sessions=1']
  const started = performance.now()
  const response = await fetch(new URL(profile === 'dev' ? './guest/dev.cpio' : './guest/init.cpio', document.baseURI))
  if (!response.ok) throw Error('Cannot load init.cpio (HTTP ' + response.status + ')')
  const initcpio = new Uint8Array(await response.arrayBuffer())
  let root
  if (distro) {
    const res = await fetch(new URL('./guest/'+profile+'.erofs',document.baseURI))
    if (!res.ok) throw Error('Guest filesystem unavailable: ' + profile)
    root = distroDevice(new Uint8Array(await res.arrayBuffer()))
    args = [...args, 'kiln.distro='+profile, 'kiln.persistent='+(storage ? '1':'0')]
  }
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
  let mounted = false
  function write(chunk) {
    bytesOut += chunk.byteLength
    if (booting) {
      tail = (tail + decoder.decode(chunk, {stream:true})).slice(-8192)
      if (tail.includes('KILN_DISK_READY')) mounted = true
      if ((distro || storage) && tail.includes('KILN_DISK_FAILED')) {
        ready.reject(Error('Could not mount the data disk'))
      }
      if (tail.includes(systemd?'KILN_READY':'kiln# ')) {
        booting = false
        if ((storage || distro) && !mounted) ready.reject(Error('Data disk mount was not confirmed by init'))
        else ready.resolve()
      }
    }
    for (const fn of listeners) fn(chunk)
  }
  const tty = consoleDevice(
    new ReadableStream({ start(controller) { input = controller } }),
    new WritableStream({write}),
  )
  if (![false, true, 'packages'].includes(network) && typeof network?.wisp !== 'string') throw Error('Invalid network mode')
  const disk = storage ? await openDisk(storage) : null
  let vm, net
  try {
    if (network?.wisp !== undefined) {
      const { wispHost } = await import('./wisp.js')
      net = internetNetwork(await wispHost(network.wisp))
    } else if (network === true) net = internetNetwork(await browserHost(profile==='chiaki'))
    else if (network === 'packages' && !distro) net = packageNetwork()
    vm = await bootMachine({
      cpus,
      maxPages:memoryMiB===undefined?undefined:memoryMiB*16,
      initcpio,
      args,
      plugins: [
        bootConsole(new WritableStream({write})), tty, entropyDevice(),
        ...(disk ? [blockDevice(disk)] : []),
        ...(root ? [root] : []),
        ...(net ? [net.plugin] : []), ...plugins,
      ],
    })
  } catch (error) {
    net?.close()
    await disk?.close()
    throw error
  }
  function finish(error) {
    closed = true
    net?.close()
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
    await exited
    throw error
  } finally {
    clearTimeout(timer)
  }
  function assertRunning() {
    if (closed) throw Error('Machine is stopped')
  }
  return {
    ...guestServices(net),
    vsock:sessions,...processAPI(sessions),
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
    // The guest mounts the disk synchronously. This barrier waits for all
    // writes submitted to the device. No text is injected into the live tty.
    async sync() {
      assertRunning()
      await disk?.flush()
    },
    async exportDisk() {
      assertRunning()
      if (!disk) throw Error('No data disk attached')
      return disk.export()
    },
    stats() {
      return {elapsedMs: performance.now() - started, bytesIn, bytesOut, storage, network: net ? network : false, diskBytes: disk?.capacity ?? 0, memoryBytes: vm.memory.buffer.byteLength, closed}
    },
    async stop() {
      closed = true
      vm.close()
      await exited
    },
    exited,
  }
}
