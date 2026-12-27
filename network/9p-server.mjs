// Linux 9P2000.L over one virtio-9p queue. The Linux client can split the
// request header, data, reply header and data across many scatter-gather pages.
import { virtioDevice } from '../web/.lowland/machine/index.ts'
import { fail, lookup, tree } from './9p-memory.mjs'

const msize = 32768
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
class Reader {
  constructor(bytes) { this.bytes = bytes; this.pos = 7 }
  take(n) {
    if (n > this.bytes.length - this.pos) fail('EPROTO')
    const data = this.bytes.subarray(this.pos, this.pos + n)
    this.pos += n
    return data
  }
  u16() { return this.take(2).readUInt16LE() }
  u32() { return this.take(4).readUInt32LE() }
  u64() {
    const x = Number(this.take(8).readBigUInt64LE())
    if (!Number.isSafeInteger(x)) fail('EOVERFLOW')
    return x
  }
  string() { return decode.decode(this.take(this.u16())) }
}
class Response {
  constructor(input, limit) {
    this.bytes = Buffer.allocUnsafe(limit)
    this.pos = 7
    this.bytes[4] = input[4] + 1
    input.copy(this.bytes, 5, 5, 7)
  }
  put(data) {
    if (data.length > this.bytes.length - this.pos) fail('EMSGSIZE')
    this.pos += data.copy(this.bytes, this.pos)
  }
  u8(x) { this.pos = this.bytes.writeUInt8(x, this.pos) }
  u16(x) { this.pos = this.bytes.writeUInt16LE(x, this.pos) }
  u32(x) { this.pos = this.bytes.writeUInt32LE(x >>> 0, this.pos) }
  u64(x) { this.pos = this.bytes.writeBigUInt64LE(BigInt(x), this.pos) }
  string(s) {
    const bytes = Buffer.from(s)
    this.u16(bytes.length)
    this.put(bytes)
  }
  qid(node) {
    this.u8(node.children ? 128 : 0)
    this.u32(node.version)
    this.u64(node.id)
  }
  finish(errno) {
    if (errno) {
      this.bytes[4] = 7 // Rlerror
      this.pos = 7
      this.u32(errno)
    }
    this.bytes.writeUInt32LE(this.pos)
    return this.bytes.subarray(0, this.pos)
  }
}

function server(memory, readOnly) {
  const fs = tree(memory)
  const handles = new Map()
  function get(id) { return handles.get(id) || fail('EBADF') }
  function forget(id) {
    const { node } = get(id)
    handles.delete(id)
    node.refs--
    fs.release(node)
  }
  function reset() { for (const id of handles.keys()) forget(id) }
  function bind(id, node, replace = false) {
    if (handles.has(id)) {
      if (!replace) fail('EBUSY')
      if (get(id).node === node) return
      forget(id)
    }
    if (handles.size >= 8192) fail('EMFILE')
    node.refs++
    handles.set(id, { node })
  }
  function writable() { if (readOnly) fail('EROFS') }

  function serve(op, req, res) {
    const id = req.u32()
    if (op === 100) { // Tversion
      reset()
      res.u32(Math.min(id, msize))
      res.string(req.string() === '9P2000.L' ? '9P2000.L' : 'unknown')
      return
    }
    if (op === 104) { // Tattach
      bind(id, fs.root)
      res.qid(fs.root)
      return
    }
    const handle = get(id)
    const node = handle.node
    switch (op) {
      case 8: { // Tstatfs
        const free = Math.floor((fs.capacity - fs.total) / 4096)
        res.u32(0x01021997)
        res.u32(4096)
        for (const value of [fs.capacity/4096, free, free, fs.maxFiles, fs.maxFiles-fs.count, 1]) res.u64(value)
        res.u32(255)
        break
      }
      case 110: { // Twalk, including zero-component clones
        const next = req.u32(), count = req.u16()
        if (count > 16) fail('EINVAL')
        let current = node
        res.u16(count)
        for (let i = 0; i < count; i++) {
          const name = req.string()
          try { current = lookup(current, name) }
          catch (error) {
            if (!i) throw error
            res.bytes.writeUInt16LE(i, 7)
            return
          }
          res.qid(current)
        }
        bind(next, current, next === id)
        break
      }
      case 24: { // Tgetattr
        res.u64(0x7ff)
        res.qid(node)
        res.u32(node.mode)
        res.u32(0)
        res.u32(0)
        const len = node.data.length
        const links = node.children ? 2 + [...node.children.values()].filter(n => n.children).length : 1
        for (const value of [node.linked ? links : 0, 0, len, 4096, Math.ceil(len/512)]) res.u64(value)
        for (let i = 0; i < 3; i++) {
          res.u64(Math.floor(node.mtime / 1000))
          res.u64((node.mtime % 1000) * 1000000)
        }
        for (const value of [0, 0, 0, node.version]) res.u64(value)
        break
      }
      case 26: { // Tsetattr
        writable()
        const mask = req.u32(), mode = req.u32(), uid = req.u32(), gid = req.u32()
        if ((mask & 2 && uid) || (mask & 4 && gid)) fail('EPERM')
        if (mask & 8) fs.resize(node, req.u64())
        if (mask & 1) node.mode = (node.mode & 0o170000) | (mode & 0o777)
        node.mtime = Date.now()
        node.version++
        if (node.linked) fs.emit(node, mask & 8 ? 'write' : 'chmod')
        break
      }
      case 12: { // Tlopen
        const flags = req.u32()
        if ((flags & 3) || (flags & 0o1000)) writable()
        if (flags & 0o1000) fs.write(node, Buffer.alloc(0), 0, true)
        handle.flags = flags
        res.qid(node)
        res.u32(0)
        break
      }
      case 14: { // Tlcreate
        writable()
        const name = req.string(), flags = req.u32(), mode = req.u32()
        const child = fs.create(node, name, false, mode)
        bind(id, child, true)
        get(id).flags = flags
        res.qid(child)
        res.u32(0)
        break
      }
      case 72: { // Tmkdir
        writable()
        res.qid(fs.create(node, req.string(), true, req.u32()))
        break
      }
      case 40: { // Treaddir
        if (!node.children) fail('ENOTDIR')
        const offset = req.u64()
        const end = Math.min(res.bytes.length, req.u32() + 11)
        const entries = [['.', node], ['..', node.parent || node], ...node.children]
        res.u32(0)
        for (let i = offset; i < entries.length; i++) {
          const [name, child] = entries[i]
          if (res.pos + 24 + Buffer.byteLength(name) > end) break
          res.qid(child)
          res.u64(i+1)
          res.u8(child.children ? 4 : 8)
          res.string(name)
        }
        res.bytes.writeUInt32LE(res.pos - 11, 7)
        break
      }
      case 116: { // Tread
        if (node.children) fail('EISDIR')
        const offset = req.u64(), count = Math.min(req.u32(), res.bytes.length - 11)
        const data = node.data.subarray(offset, offset + count)
        res.u32(data.length)
        res.put(data)
        break
      }
      case 118: { // Twrite
        writable()
        if (!(handle.flags & 3)) fail('EBADF')
        const offset = req.u64(), data = req.take(req.u32())
        fs.write(node, data, handle.flags & 0o2000 ? node.data.length : offset)
        res.u32(data.length)
        break
      }
      case 74: { // Trenameat
        writable()
        fs.rename(node, req.string(), get(req.u32()).node, req.string())
        break
      }
      case 76: { // Tunlinkat
        writable()
        fs.remove(node, req.string(), !!(req.u32() & 0x200))
        break
      }
      case 50: break // Tfsync: all writes are synchronous
      case 120: forget(id); break
      default: fail('EOPNOTSUPP')
    }
  }
  return {
    reset,
    respond(input, size) {
      const res = new Response(input, size)
      try {
        if (input[4] !== 108) serve(input[4], new Reader(input), res)
        return res.finish()
      } catch (error) {
        return res.finish(error.errno || 5)
      }
    },
  }
}

export function ninePDevice(tag) {
  const config = Buffer.alloc(2 + Buffer.byteLength(tag))
  config.writeUInt16LE(config.length - 2)
  config.write(tag, 2)
  let session
  const plugin = virtioDevice(() => ({
    id: 9, queues: 1, features: 1n, config,
    reset() { session?.reset() },
    close() { session?.reset(); session = undefined },
    kick(index, queue) {
      for (const chain of queue) {
        const input = [], output = []
        let length = 0, available = 0
        for (const { array, writable } of chain) {
          if (writable) {
            output.push(array)
            available += array.length
          } else {
            input.push(array)
            length += array.length
          }
        }
        if (length < 7 || length > msize || available < 11) {
          chain.release(0)
          continue
        }
        const bytes = Buffer.concat(input, length)
        if (bytes.readUInt32LE() !== length) {
          chain.release(0)
          continue
        }
        const reply = session ? session.respond(bytes, Math.min(msize, available))
          : new Response(bytes, 11).finish(19) // ENODEV on an unbound channel
        let written = 0
        for (const target of output) {
          const part = reply.subarray(written, written + target.length)
          target.set(part)
          written += part.length
        }
        chain.release(written)
      }
    },
  }))
  return {
    plugin, tag,
    attach(memory, readOnly) {
      if (session) fail('EBUSY')
      session = server(memory, readOnly)
    },
    detach() { session?.reset(); session = undefined },
  }
}
