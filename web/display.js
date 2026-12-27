import { virtioDevice } from './.lowland/machine/index.ts'

// One 2D virtio-gpu scanout. Linux supplies its backing as physical ranges
// inside the machine's Wasm memory. Only access that memory during a kick.
export function displayDevice(onFrame, width = 800, height = 600) {
  if (typeof onFrame !== 'function' || ![width, height].every(n => Number.isInteger(n) && n >= 64 && n <= 4096))
    throw new TypeError('Expected a frame callback and dimensions between 64 and 4096')
  const config = new Uint8Array(16)
  config[8] = 1 // num_scanouts
  const resources = new Map()
  let scanout = 0

  function command(bytes, memory) {
    const view = new DataView(bytes.buffer)
    const u32 = offset => view.getUint32(offset, true)
    const id = u32(24)
    switch (u32(0)) {
      case 0x100: return 0x1101 // GET_DISPLAY_INFO
      case 0x101: { // RESOURCE_CREATE_2D
        const format = u32(28), w = u32(32), h = u32(36)
        if (!id || resources.has(id) || resources.size >= 32 || !w || !h ||
            w > 4096 || h > 4096 || ![1, 2, 67, 134].includes(format)) return 0x1205
        resources.set(id, { width: w, height: h, swap: format <= 2 })
        break
      }
      case 0x102: // RESOURCE_UNREF
        if (scanout === id) scanout = 0
        resources.delete(id)
        break
      case 0x103: // SET_SCANOUT
        if (u32(40)) return 0x1202
        if (u32(44) && !resources.has(u32(44))) return 0x1203
        scanout = u32(44)
        break
      case 0x104: { // RESOURCE_FLUSH
        const resource = resources.get(u32(40))
        if (!resource) return 0x1203
        if (scanout !== u32(40) || !resource.dirty) break
        const { width, height, swap, ranges } = resource
        const rgba = new Uint8Array(width * height * 4)
        let pos = 0
        for (const [start, length] of ranges) {
          const n = Math.min(length, rgba.length - pos)
          rgba.set(new Uint8Array(memory, start, n), pos)
          pos += n
          if (pos === rgba.length) break
        }
        for (let i = 0; i < rgba.length; i += 4) {
          if (swap) {
            const b = rgba[i]
            rgba[i] = rgba[i+2]
            rgba[i+2] = b
          }
          rgba[i+3] = 255
        }
        resource.dirty = false
        onFrame({ width, height, rgba })
        break
      }
      case 0x105: { // TRANSFER_TO_HOST_2D, coalesced until flush
        const resource = resources.get(u32(48))
        if (!resource?.ranges) return 0x1203
        resource.dirty = true
        break
      }
      case 0x106: { // RESOURCE_ATTACH_BACKING
        const resource = resources.get(id), ranges = []
        if (!resource) return 0x1203
        const count = u32(28)
        if (count > 16384 || 32 + count * 16 > bytes.length) return 0x1205
        let size = 0
        for (let i = 32; i < 32 + count * 16; i += 16) {
          const start = u32(i), length = u32(i+8)
          if (u32(i+4) || start + length > memory.byteLength) return 0x1205
          ranges.push([start, length])
          size += length
        }
        if (size < resource.width * resource.height * 4) return 0x1205
        resource.ranges = ranges
        break
      }
      case 0x107:
        if (!resources.has(id)) return 0x1203
        resources.get(id).ranges = null
        resources.get(id).dirty = false
        break
      default: return 0x1200
    }
    return 0x1100
  }

  return virtioDevice(() => ({
    id: 16, queues: 2, config,
    reset() { resources.clear(); scanout = 0 },
    kick(index, queue) {
      for (const chain of queue) {
        if (index) { chain.release(0); continue } // cursor queue
        const buffers = [...chain]
        const inputs = buffers.filter(b => !b.writable)
        const length = inputs.reduce((n, b) => n + b.array.length, 0)
        if (length < 24 || length > 32 + 16384 * 16) { chain.release(0); continue }
        const request = new Uint8Array(Math.max(56, length))
        let offset = 0
        for (const { array } of inputs) { request.set(array, offset); offset += array.length }
        const status = command(request, inputs[0].array.buffer)
        const reply = new Uint8Array(status === 0x1101 ? 408 : 24)
        reply.set(request.subarray(0, 24)) // return fence ID and context
        const result = new DataView(reply.buffer)
        result.setUint32(0, status, true)
        if (status === 0x1101) {
          result.setUint32(32, width, true)
          result.setUint32(36, height, true)
          result.setUint32(40, 1, true)
        }
        let written = 0
        for (const { array, writable } of buffers) {
          if (!writable) continue
          const part = reply.subarray(written, written + array.length)
          array.set(part)
          written += part.length
        }
        chain.release(written)
      }
    }
  }))
}
