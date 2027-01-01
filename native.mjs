import {processAPI} from './web/process.js'
import { memoryMounts } from './network/9p-mounts.mjs'
import { guestServices, internetNetwork, packageNetwork } from './web/network.js'
import { prepareMounts } from './native-mounts.mjs'
import {open} from 'node:fs/promises'
import {readSync} from 'node:fs'
import {distributions, distroDevice, isKilnOS, imageName} from './web/distro.js'
import { readFile } from 'node:fs/promises'
import { openDisk } from './native-disk.mjs'
import { vsockDevice, blockDevice, bootMachine, entropyDevice, consoleDevice } from './web/.lowland/machine/index.ts'

export async function createKernel({ distro = 'none', network = false, tty = true,
  onOutput, nix = false, timeout = 45000, profile = 'base', cpus = 1, packages = false, data, mounts = [], forwards = [],
  safe = false, jit = true, systemd = false, mem, signal, checkpoint, vsock = vsockDevice() } = {}) {
  const workstation = distro === 'kiln-workstation'
  const browserImage = workstation || distro === 'kiln-browser'
  if(browserImage && (network || packages || (workstation && Object.keys(mounts).length)))
    throw Error('The offline browser image disallows network access and workstation host mounts')
  if(browserImage)distro='kiln-desktop'
  if (distro !== 'none' && !distributions.includes(distro)) throw Error('Unknown Linux distribution')
  if (distro !== 'none' && (packages || profile !== 'base')) throw Error('Lowland packages and dev tools require --distro none')
  if (jit !== true) throw Error('ARM64 execution requires JIT')
  if (![safe, systemd].every(flag => typeof flag === 'boolean')) throw Error('Expected boolean safe and systemd')
  if (systemd && !tty) throw Error('Use console mode for systemd')
  if (systemd) timeout = Math.max(timeout, 300000)
  if (systemd && distro !== 'ubuntu') throw Error('systemd requires ubuntu')
  if (typeof network !== 'boolean' && typeof network?.wisp !== 'string') throw Error('Expected boolean network or { wisp: URL }')
  if (!Array.isArray(forwards) || forwards.some(spec => typeof spec !== 'string' ||
      !/^\d{1,5}:\d{1,5}$/.test(spec) || spec.split(':').some(n => +n < 1 || +n > 65535))) {
    throw Error('--forward requires HOST:GUEST ports from 1 to 65535')
  }
  if (forwards.length && !network) throw Error('--forward requires --net')
  if (network && packages) throw Error('Choose either networking or repository-only access')
  if (!['base','dev'].includes(profile)) throw Error('Expected profile base or dev')
  if (!Number.isInteger(cpus) || cpus < 1 || cpus > 8) throw Error('Expected 1–8 CPUs')
  if (typeof packages !== 'boolean') throw Error('Expected packages to be boolean')
  const minimum = profile === 'dev' ? 1024 : 256
  mem ??= isKilnOS(distro) ? 2560 : profile === 'dev' ? 1536 : 384
  if (!Number.isInteger(mem) || mem < minimum || mem > 4095) throw Error(`Expected ${minimum}–4095 MiB for ${profile}`)
  signal?.throwIfAborted()
  if (!mounts || typeof mounts !== 'object' ||
      !Array.isArray(mounts) && ![Object.prototype, null].includes(Object.getPrototypeOf(mounts))) {
    throw Error('Expected mount specs or guest path map')
  }
  if(nix!==false&&(!isKilnOS(distro)||!(nix===true||typeof nix==='string'&&nix.startsWith('/'))))
    throw Error('Expected a Kiln OS profile and an absolute Nix image path or true')
  const shares = await prepareMounts(Array.isArray(mounts) ? mounts : [], data)
  const memory = memoryMounts(mounts, exec)
  const initcpio = await readFile(new URL(isKilnOS(distro) ? './build/kiln.cpio' : profile === 'dev' ? './build/dev.cpio' : './build/init.cpio', import.meta.url))
  const listeners = new Set(onOutput ? [onOutput] : [])
  const ready = Promise.withResolvers()
  // Abort may win while bootMachine is still creating its workers.
  void ready.promise.catch(() => {})
  const start = performance.now()
  let reader,closed=false,bytesIn=0,bytesOut=0,tail='',booting=true
  let queue=Promise.resolve()
  function send(data) {
    if (closed) throw Error('Guest stopped')
    const b = Buffer.from(data)
    bytesIn += b.length
    reader.enqueue(b)
  }
  function output(bytes){
    const chunk=Buffer.from(bytes)
    bytesOut+=chunk.length
    if(tty)for(const fn of listeners)fn(chunk)
    if(!booting)return
    tail=(tail+chunk.toString('latin1')).slice(-16384)
    if(tail.includes('KILN_DISK_FAILED'))return ready.reject(Error('Disk or share mount failed'))
    if(!tail.includes(systemd?'KILN_READY':'kiln# '))return
    if(shares.tags.some(tag=>!tail.includes('KILN_MOUNT_READY '+tag)))return ready.reject(Error('Guest mounts not confirmed'))
    if(disk&&!tail.includes('KILN_DISK_READY'))return ready.reject(Error('Disk mount not confirmed'))
    booting=false
    ready.resolve()
  }
  const device = consoleDevice(new ReadableStream({ start(c) { reader = c } }), new WritableStream({ write: bytes => output(bytes) }))
  const args = ['quiet', 'kiln.sessions=1', ...shares.args]
  if (safe) args.push('kiln.safe=1')
  if (systemd) args.push('kiln.systemd=1')
  const plugins = [device, entropyDevice(), vsock, ...shares.devices, ...memory.devices]
  const processes=processAPI(vsock)
  const disk = data === undefined ? null : await openDisk(data)
  let bootState, adapter, machine, stopForwards
  const images=[]
  async function attachImage(url){
    const file=await open(url,'r')
    images.push(file)
    const {size}=await file.stat()
    const hdr=Buffer.alloc(4)
    if(size%512||readSync(file.fd,hdr,0,4,1024)!==4||hdr.readUInt32LE()!==0xe0f5e1e2)
      throw Error('Invalid Kiln OS root image')
    plugins.push(blockDevice({capacity:size,read(offset,target){
      if(offset<0||offset+target.byteLength>size)throw RangeError('Kiln OS read outside image')
      const n=readSync(file.fd,target,0,target.byteLength,offset)
      if(n!==target.byteLength)throw Error('Short Kiln OS read')
      return n
    }}))
  }
  async function release() {
    stopForwards?.()
    await Promise.all(images.map(file=>file.close()))
    try { await adapter?.close() }
    finally { await disk?.close() }
  }
  try {
    signal?.throwIfAborted()
    if (disk) plugins.push(blockDevice(disk))
    if (distro !== 'none') {
      const url = new URL('./build/'+(workstation?'workstation':browserImage?'browser':imageName(distro))+'.erofs',import.meta.url)
      if (isKilnOS(distro)) {
        await attachImage(url)
        if(nix){
          await attachImage(nix===true?new URL('./build/nix/packages.erofs',import.meta.url):nix)
          args.push('kiln.nix=1')
        }
      } else plugins.push(distroDevice(await readFile(url)))
      args.push('kiln.distro='+distro, 'kiln.persistent='+(disk?'1':'0'))
    }
    if (network || packages) {
      if (network?.wisp !== undefined) {
        const { wispHost } = await import('./web/wisp.js')
        adapter = internetNetwork(await wispHost(network.wisp))
      } else adapter = network ? internetNetwork((await import('./network/host.mjs')).internetHost()) : packageNetwork()
      plugins.push(adapter.plugin)
    }
    if (checkpoint !== undefined) bootState = (await import('./server/checkpoint/index.mjs')).checkpoint(checkpoint)
    machine = await bootMachine({ checkpoint: bootState, cpus, maxPages: mem * 16, args, initcpio, plugins })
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
    return err ? { kind: 'error', code: 125, message: err.message } : { kind: 'halt', code: 0 }
  }
  const exited = machine.closed.then(() => finish(), finish)
  async function stop() { closed = true; machine.close(); await exited }
  const timer = setTimeout(() => ready.reject(Error('Guest startup timed out: ' + tail.slice(-300))), timeout)
  signal?.addEventListener('abort', stop, {once:true})
  try {
    signal?.throwIfAborted()
    await ready.promise
    await memory.initialize()
    if (forwards.length) {
      const { forwardPorts } = await import('./network/host.mjs')
      stopForwards = await forwardPorts(forwards, adapter.attachment)
      if (closed) { stopForwards(); throw Error('Guest stopped') }
    }
  } catch (e) {
    await stop()
    throw e
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
  const bootMs = performance.now() - start
  function exec(file,argv=[],options={}){
    // Explicitly ordered calls share one filesystem. spawn() starts
    // independent tasks and permits fully concurrent pipes and PTYs.
    const run=queue.then(async()=>{
      if(closed)throw Error('Guest stopped')
      bytesIn+=Buffer.byteLength(options.input??'')+Buffer.byteLength(file)
      const result=await processes.exec(file,argv,options)
      bytesOut+=Buffer.byteLength(result.stdout)+Buffer.byteLength(result.stderr)
      return result
    })
    queue=run.catch(()=>{})
    return run
  }
  return {
    exited, stop, exec, vsock, spawn:processes.spawn, mount: memory.mount,
    ...guestServices(adapter),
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
    metrics() { return { bootMs, ...(bootState && {checkpoint: bootState.metrics}), bytesIn, bytesOut, distro:workstation?'kiln-workstation':browserImage?'kiln-browser':distro, profile, cpus, mem, network, packages, diskBytes: disk?.capacity ?? 0, memoryBytes: machine.memory.buffer.byteLength } },
    async sync() {
      if (closed) throw Error('Guest stopped')
      if (!tty && (await exec('/bin/sync')).exitCode) throw Error('sync failed')
      disk?.flush()
    }
  }
}
