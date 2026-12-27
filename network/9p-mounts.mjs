import { MemoryFs } from './9p-memory.mjs'
import { ninePDevice } from './9p-server.mjs'

// Virtio devices are enumerated at boot. Keep a bounded set of unbound
// channels, each reusable after Linux has completed a normal umount.
const limit = 4
function destination(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || Buffer.byteLength(path) > 4096 ||
      /[\x00-\x1f\x7f]/.test(path) || path.slice(1).split('/').some(p => !p || p === '.' || p === '..') ||
      /^\/(?:dev|proc|sys|run|system|lower|data)(?:\/|$)/.test(path) ||
      /^\/(?:bin|sbin|etc|lib|usr|tmp|root|home)$/.test(path)) throw Error('Invalid guest mount path')
}
const overlaps = (a, b) => a === b || b.startsWith(a + '/') || a.startsWith(b + '/')
function normalize(files) { return files instanceof MemoryFs ? files : new MemoryFs(files) }
// Wasm userspace buffers cannot take the netfs unbuffered pinning path.
// Use the Linux page cache for I/O and flush every write synchronously.
const script = `
target=
rest=$1
while [ -n "$rest" ]; do
  rest=\${rest#/}
  part=\${rest%%/*}
  target=$target/$part
  [ ! -L "$target" ] || exit 1
  [ -d "$target" ] || /run/busybox mkdir "$target" || exit 1
  rest=\${rest#"$part"}
done
exec /run/busybox mount -t 9p -o "trans=virtio,version=9p2000.L,cache=mmap,sync,access=any,msize=32768,nodev,nosuid,$3" "$2" "$1"
`

export function memoryMounts(mounts, exec) {
  const directories = Array.isArray(mounts) ? mounts.map(spec => spec.split(':')[1]) : []
  const initial = Array.isArray(mounts) ? [] : Object.entries(mounts)
  if (initial.length > limit) throw Error('Expected at most four 9P mounts')
  for (const [i, entry] of initial.entries()) {
    const [path, files] = entry
    destination(path)
    if (initial.slice(0, i).some(([other]) => overlaps(other, path))) {
      throw Error('Guest mounts must not overlap')
    }
    entry[1] = normalize(files)
  }
  const slots = Array.from({ length: limit }, (_, i) => ninePDevice('kmem' + i))
  const used = new Map()
  async function mount(path, files, { readOnly = false } = {}) {
    destination(path)
    if (typeof readOnly !== 'boolean') throw TypeError('Expected boolean readOnly')
    for (const other of [...directories, ...used.keys()]) {
      if (overlaps(other, path)) throw Error('Guest mounts must not overlap')
    }
    const fs = normalize(files)
    const slot = slots.find(s => ![...used.values()].includes(s))
    if (!slot) throw Error('No free 9P channels')
    used.set(path, slot)
    slot.attach(fs, readOnly)
    function release() {
      slot.detach()
      used.delete(path)
    }
    try {
      const r = await exec('/run/busybox', ['sh', '-ec', script, 'mount', path, slot.tag, readOnly ? 'ro' : 'rw'])
      if (r.exitCode) throw Error('Guest 9P mount failed: ' + (r.stderr.trim() || path))
    } catch (error) {
      release()
      throw error
    }
    let detached = false, pending
    async function detach() {
      const r = await exec('/run/busybox', ['umount', path])
      if (r.exitCode) throw Error('Guest 9P unmount failed: ' + (r.stderr.trim() || path))
      detached = true
      release()
    }
    return {
      path, fs, readOnly,
      async unmount() {
        if (detached) return
        if (!pending) pending = detach().finally(() => { pending = undefined })
        await pending
      },
    }
  }
  return {
    devices: slots.map(slot => slot.plugin),
    mount,
    async initialize() {
      for (const [path, files] of initial) await mount(path, files)
    },
  }
}
