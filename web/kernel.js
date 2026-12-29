import {readKernelTrace} from './kernel-trace.js'
import {ubuntuLayers} from './canonical.js'
import {processAPI} from './process.js'
import {chunkStore,fetchParts} from './chunks.js'
import {androidHost,isAndroid} from '../android/host.js'
import {directHost} from '../network/direct.mjs'
import {distributions} from './distro.js'
import {internetNetwork, packageNetwork, guestServices} from './network.js'
import {browserHost} from '../network/browser.mjs'
import {vsockDevice,bootMachine, bootConsole, blockDevice, consoleDevice, entropyDevice} from './.lowland/machine/index.ts'

import {openDisk} from './storage.js'
export {exportDisk, importDisk, resetDisk, diskSize} from './storage.js'

export async function createKernel({ ubuntuISO, onOutput, onDownload, onNetworkUnavailable, timeout = 45000, storage = false, vsock = undefined, plugins = [], args = [], profile = 'base', safe = false, memoryMiB, systemd = false, network = false, cpus = 1 } = {}) {
  if ((!globalThis.crossOriginIsolated && !isAndroid()) || typeof SharedArrayBuffer === 'undefined') {
    throw Error('Shared memory is unavailable. Use localhost or HTTPS with COOP and COEP headers.')
  }
  if(profile==='ubuntu-iso'){
    profile='ubuntu-gui'
    ubuntuISO=ubuntuISO||true
    memoryMiB??=3072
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
  const trace=globalThis.__kilnTrace
  if(trace)args=[...args,'kiln.trace=1']
  trace?.('boot-request',{cpus,memoryMiB,profile})
  const started = performance.now()
  const initcpio = profile==='dev' ? await fetchParts('dev.cpio') : await (async()=>{
    const res=await fetch(new URL('./guest/init.cpio',document.baseURI))
    if(!res.ok)throw Error('Cannot load init.cpio (HTTP '+res.status+')')
    return new Uint8Array(await res.arrayBuffer())
  })()
  let root,store,media=[]
  if(ubuntuISO){
    if(profile!=='ubuntu-gui')throw Error('ISO boot requires the Ubuntu GUI profile')
    const layers=await ubuntuLayers(ubuntuISO,onDownload)
    store={close(){for(const layer of layers)layer.close()}}
    media=layers.map(layer=>blockDevice(layer))
    args=[...args,'kiln.distro=ubuntu-iso','kiln.gnome=1','kiln.persistent='+(storage?'1':'0')]
  }else if (distro) {
    store=await chunkStore(new URL('./guest/'+profile+'.erofs.json',document.baseURI),{onProgress:onDownload})
    try{
      const header=new Uint8Array(4096)
      await store.read(0,header)
      if(store.capacity%512 || new DataView(header.buffer).getUint32(1024,true)!==0xe0f5e1e2)throw Error('Invalid EROFS image')
      root=blockDevice(store)
    }catch(e){store.close();throw e}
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
      if (tail.includes((systemd||(ubuntuISO&&args.includes('kiln.gdm=1')))?'KILN_READY':'kiln# ')) {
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
  if (![false, true, 'packages'].includes(network) && typeof network?.wisp !== 'string' && typeof network?.consoleIP !== 'string') throw Error('Invalid network mode')
  const disk = storage ? await openDisk(storage) : null
  let vm, net,traceTimer,drainTrace
  try {
    if (typeof network?.consoleIP==='string') {
      net=internetNetwork(await (isAndroid()?androidHost:directHost)(network.consoleIP))
    } else if (network?.wisp !== undefined) {
      const { wispHost } = await import('./wisp.js')
      net = internetNetwork(await wispHost(network.wisp))
    } else if (network === true) {
      try {net = internetNetwork(await browserHost(profile==='chiaki'))}
      catch(error){
        if(!onNetworkUnavailable)throw error
        onNetworkUnavailable(error)
      }
    }
    else if (network === 'packages' && !distro) net = packageNetwork()
    vm = await bootMachine({
      cpus,
      maxPages:memoryMiB===undefined?undefined:memoryMiB*16,
      initcpio,
      args,
      plugins: [
        bootConsole(new WritableStream({write})), tty, entropyDevice(),
        ...(disk ? [blockDevice(disk)] : []),
        ...(root ? [root] : media),
        ...(net ? [net.plugin] : []), ...plugins,
      ],
    })
  } catch (error) {
    store?.close()
    net?.close()
    await disk?.close()
    throw error
  }
  if(trace){
    trace('boot-machine',{durationMs:performance.now()-started})
    drainTrace=readKernelTrace(vm,trace)
    traceTimer=setInterval(drainTrace,200)
    globalThis.__kilnDrain=drainTrace
  }
  function finish(error) {
    clearInterval(traceTimer)
    drainTrace?.(true)
    closed = true
    store?.close()
    net?.close()
    listeners.clear()
    ready.reject(error || Error('Machine stopped during startup'))
    return error ? {kind:'error', code:1, message:error.message} : {kind:'halt', code:0}
  }
  const exited = vm.closed.then(() => finish(), finish)
  const timer = setTimeout(() => ready.reject(Error('Linux did not reach the shell in time')), timeout)
  try {
    await ready.promise
    trace?.("guest-ready",{durationMs:performance.now()-started})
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
      return {lanes:vm.laneStats?.(),elapsedMs: performance.now() - started, bytesIn, bytesOut, storage, network: net ? network : false, diskBytes: disk?.capacity ?? 0, memoryBytes: vm.memory.buffer.byteLength, closed}
    },
    async stop() {
      closed = true
      vm.close()
      await exited
    },
    exited,
  }
}
