// A private tree per MemoryFs. No filesystem path in this module reaches
// Node's host filesystem. Retain unlinked objects until the last fid closes.
import { constants } from 'node:os'

export function fail(code) {
  throw Object.assign(Error(code), { code, errno: constants.errno[code] })
}

function component(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' ||
      name.includes('/') || name.includes('\0')) fail('EINVAL')
  if (Buffer.byteLength(name) > 255) fail('ENAMETOOLONG')
  return name
}

function parts(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) fail('EINVAL')
  if (path === '/') return []
  if (Buffer.byteLength(path) > 4096) fail('ENAMETOOLONG')
  return path.slice(1).split('/').map(component)
}

function pathOf(node) {
  const names = []
  for (; node.parent; node = node.parent) names.push(node.name)
  return '/' + names.reverse().join('/')
}

export function lookup(parent, name) {
  if (!parent.children) fail('ENOTDIR')
  if (name === '..') return parent.parent || parent
  if (name === '.') return parent
  return parent.children.get(component(name)) || fail('ENOENT')
}

function bytes(data) {
  if (typeof data !== 'string' && !(data instanceof Uint8Array)) fail('EINVAL')
  return Buffer.from(data)
}

const storage = new WeakMap()
export function tree(fs) { return storage.get(fs) || fail('EINVAL') }

class Tree {
  next = 1
  total = 0
  count = 0
  capacity = 64 * 1024 * 1024
  maxFiles = 4096
  listeners = new Set()
  root = this.create(null, '', true, 0o755)

  emit(node, type, oldPath) {
    const event = { type, path: pathOf(node) }
    if (oldPath) event.oldPath = oldPath
    for (const listener of this.listeners) {
      // Keep application callbacks outside the virtqueue transaction.
      queueMicrotask(() => listener({ ...event }))
    }
  }
  create(parent, name, directory, mode) {
    if (parent) {
      if (!parent.children) fail('ENOTDIR')
      if (!parent.linked) fail('ENOENT')
      if (parent.children.has(component(name))) fail('EEXIST')
    }
    if (this.count >= this.maxFiles) fail('ENOSPC')
    this.count++
    const node = {
      parent, name, id: this.next++, version: 1, refs: 0, linked: true,
      mode: (directory ? 0o040000 : 0o100000) | (mode & 0o777),
      children: directory ? new Map() : null, data: Buffer.alloc(0), mtime: Date.now(),
    }
    if (parent) {
      parent.children.set(name, node)
      parent.mtime = Date.now()
      parent.version++
      this.emit(node, directory ? 'mkdir' : 'create')
    }
    return node
  }
  resize(node, size) {
    if (node.children) fail('EISDIR')
    if (!Number.isSafeInteger(size) || size < 0) fail('EFBIG')
    const delta = size - node.data.length
    if (this.total + delta > this.capacity) fail('ENOSPC')
    if (!delta) return
    const data = Buffer.alloc(size)
    node.data.copy(data)
    node.data = data
    this.total += delta
  }
  write(node, data, offset = 0, truncate = false) {
    if (node.children) fail('EISDIR')
    const end = offset + data.length
    this.resize(node, truncate ? end : Math.max(end, node.data.length))
    node.data.set(data, offset)
    node.mtime = Date.now()
    node.version++
    if (node.linked) this.emit(node, 'write')
  }
  release(node) {
    if (!node.linked && !node.refs) {
      this.total -= node.data.length
      this.count--
    }
  }
  remove(parent, name, directory) {
    const node = lookup(parent, component(name))
    if (directory !== !!node.children) fail(directory ? 'ENOTDIR' : 'EISDIR')
    if (node.children?.size) fail('ENOTEMPTY')
    parent.children.delete(name)
    parent.version++
    parent.mtime = Date.now()
    node.linked = false
    this.release(node)
    this.emit(node, 'unlink')
  }
  rename(parent, before, target, after) {
    const node = lookup(parent, component(before))
    if (!target.children) fail('ENOTDIR')
    if (!target.linked) fail('ENOENT')
    const oldPath = pathOf(node)
    const dest = target.children.get(component(after))
    if (node === dest) return
    for (let p = target; p; p = p.parent) if (p === node) fail('EINVAL')
    if (dest) this.remove(target, after, !!node.children)
    parent.children.delete(before)
    target.children.set(after, node)
    node.parent = target
    node.name = after
    parent.version++
    target.version++
    parent.mtime = target.mtime = Date.now()
    this.emit(node, 'rename', oldPath)
  }
}

export class MemoryFs {
  constructor(files = {}) {
    storage.set(this, new Tree())
    const populate = (dir, record) => {
      if (!record || typeof record !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(record))) {
        throw TypeError('Expected a file map, with string or Uint8Array values')
      }
      for (const [key, value] of Object.entries(record)) {
        const path = dir + '/' + key.replace(/^\//, '')
        if (typeof value === 'string' || value instanceof Uint8Array) {
          const parent = path.slice(0, path.lastIndexOf('/'))
          if (parent) this.mkdir(parent, { recursive: true })
          this.writeFile(path, value)
        } else {
          this.mkdir(path, { recursive: true })
          populate(path, value)
        }
      }
    }
    populate('', files)
  }
  onChange(listener) {
    if (typeof listener !== 'function') throw TypeError('Expected a change listener')
    const handlers = tree(this).listeners
    handlers.add(listener)
    return () => handlers.delete(listener)
  }
  #resolve(path) { return parts(path).reduce(lookup, tree(this).root) }
  #parent(path) {
    const names = parts(path)
    if (!names.length) fail('EBUSY')
    const name = names.pop()
    return [names.reduce(lookup, tree(this).root), name]
  }
  readFile(path) {
    const node = this.#resolve(path)
    if (node.children) fail('EISDIR')
    return Buffer.from(node.data)
  }
  readText(path) { return this.readFile(path).toString('utf8') }
  writeFile(path, value) {
    const [parent, name] = this.#parent(path)
    const fs = tree(this)
    const data = bytes(value)
    const existing = parent.children?.get(name)
    if (fs.total + data.length - (existing?.data.length || 0) > fs.capacity) fail('ENOSPC')
    fs.write(existing || fs.create(parent, name, false, 0o644), data, 0, true)
  }
  writeText(path, value) { this.writeFile(path, value) }
  mkdir(path, { recursive = false } = {}) {
    const fs = tree(this)
    const names = parts(path)
    let node = fs.root
    for (const [i, name] of names.entries()) {
      const child = node.children.get(name)
      if (child && !child.children) fail('ENOTDIR')
      if (!recursive && i < names.length - 1 && !child) fail('ENOENT')
      if (child && !recursive && i === names.length - 1) fail('EEXIST')
      node = child || fs.create(node, name, true, 0o755)
    }
  }
  readdir(path = '/') {
    const node = this.#resolve(path)
    if (!node.children) fail('ENOTDIR')
    return [...node.children.keys()]
  }
  unlink(path) { tree(this).remove(...this.#parent(path), false) }
  rmdir(path) { tree(this).remove(...this.#parent(path), true) }
  rename(from, to) { tree(this).rename(...this.#parent(from), ...this.#parent(to)) }
}
