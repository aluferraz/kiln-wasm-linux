import {kilnSize,openKiln,importKiln} from './kiln-storage.js'

// A raw 128 MiB ext4 disk. IndexedDB stores independently replaceable 16 KiB
// pages. Missing pages are zeroes. Imports replace the disk in one transaction.
export const diskSize = 128 * 1024 * 1024
const pageSize = 16 * 1024
const name = 'kiln-data-128-v1'
const kilnName = 'kiln-data-1024-v1'
export function diskSizeFor(profile) {
  return profile === 'kiln-agent' || profile === 'kiln-desktop' ? kilnSize : diskSize
}

const empty = new Uint8Array(pageSize)
function validate(pages) {
  const sb = new DataView((pages.get(0) ?? empty).buffer, 1024)
  if (sb.getUint16(56, true) !== 0xef53 || sb.getUint32(24, true) !== 2 ||
      sb.getUint32(4, true) !== diskSize / 4096 || !(sb.getUint32(92, true) & 4)) {
    throw Error('Expected a journaled ext4 image with 4096-byte blocks')
  }
  return pages
}

function raw(pages) {
  const image = new Uint8Array(diskSize)
  for (const [offset, page] of pages) image.set(page, offset)
  return image
}

// Stream a sparse image one page at a time. Keep neither a full-sized
// template nor views into a large backing buffer in the running session.
async function sparse(stream) {
  const pages = new Map()
  const page = new Uint8Array(pageSize)
  const words = new Uint32Array(page.buffer)
  let pos = 0
  for await (const chunk of stream) {
    if (pos + chunk.length > diskSize) throw Error('Expected a 128 MiB disk image')
    for (let i = 0; i < chunk.length;) {
      const at = pos % pageSize
      const n = Math.min(pageSize - at, chunk.length - i)
      page.set(chunk.subarray(i, i + n), at)
      pos += n
      i += n
      if (pos % pageSize === 0) {
        for (let j = 0; j < words.length; j++) {
          if (!words[j]) continue
          pages.set(pos - pageSize, page.slice())
          break
        }
      }
    }
  }
  if (pos !== diskSize) throw Error('Expected a 128 MiB disk image')
  return validate(pages)
}

async function template() {
  const response = await fetch(new URL('./guest/data.img.gz', document.baseURI))
  if (!response.ok) throw Error('Disk template missing (HTTP ' + response.status + ')')
  // Vite sets Content-Encoding for .gz, some static hosts serve the raw gzip.
  return sparse(response.headers.get('Content-Encoding') === 'gzip'
    ? response.body
    : response.body.pipeThrough(new DecompressionStream('gzip')))
}

function database(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('pages')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transaction(db, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pages', mode, {durability:'strict'})
    tx.onabort = () => reject(tx.error || Error('Disk transaction aborted'))
    try {
      const requests = run(tx.objectStore('pages'))
      tx.oncomplete = () => resolve(requests?.map(req => req.result))
    } catch (error) {
      tx.abort()
      reject(error)
    }
  })
}

// Keep the Web Lock for the complete device lifetime, including the last
// transaction. The browser also releases it if the owning document dies.
async function exclusive(nameOverride = name) {
  if (!navigator.locks || !globalThis.indexedDB) throw Error('Persistent storage is unavailable')
  const acquired = Promise.withResolvers()
  const release = Promise.withResolvers()
  const end = navigator.locks.request(nameOverride, {ifAvailable:true}, async lock => {
    if (!lock) throw Error('Disk is already in use. Stop the other session first.')
    const db = await database(nameOverride)
    acquired.resolve(db)
    await release.promise
    db.close()
  })
  end.catch(acquired.reject)
  const db = await acquired.promise
  return {db, close() { release.resolve(); return end }}
}

async function replace(db, image) {
  await transaction(db, 'readwrite', store => {
    store.clear()
    if (!image) return
    store.put(diskSize, 'size')
    for (const [pos, page] of image) store.put(page, pos)
  })
}

async function load(db) {
  const [keys, pages] = await transaction(db, 'readonly', store => [store.getAllKeys(), store.getAll()])
  if (!keys.length) {
    const image = await template()
    await replace(db, image)
    return image
  }
  if (pages[keys.indexOf('size')] !== diskSize) throw Error('Invalid disk metadata')
  const image = new Map()
  for (const [i, pos] of keys.entries()) {
    if (pos === 'size') continue
    if (!Number.isInteger(pos) || pos < 0 || pos >= diskSize || pos % pageSize ||
        !(pages[i] instanceof Uint8Array) || pages[i].length !== pageSize) {
      throw Error('Invalid disk page')
    }
    image.set(pos, pages[i])
  }
  return validate(image)
}

async function offline(fn, dbName = name) {
  const lock = await exclusive(dbName)
  try { return await fn(lock.db) }
  finally { await lock.close() }
}

export function resetDisk(profile) {
  if (diskSizeFor(profile) === kilnSize) return offline(db => replace(db), kilnName)
  return offline(db => replace(db))
}

export async function importDisk(data, profile) {
  if (diskSizeFor(profile) === kilnSize) return offline(db => importKiln(db, transaction, data), kilnName)
  if (data instanceof Blob) {
    if (data.size !== diskSize) throw Error('Expected a 128 MiB disk image')
    const image = await sparse(data.stream())
    return offline(db => replace(db, image))
  }
  if (data instanceof ArrayBuffer) data = new Uint8Array(data)
  if (!(data instanceof Uint8Array) || data.length !== diskSize) throw Error('Expected a 128 MiB disk image')
  const image = await sparse([data.slice()])
  return offline(db => replace(db, image))
}

export async function exportDisk(profile) {
  if (diskSizeFor(profile) === kilnSize) {
    const disk = await openDisk('persistent', profile)
    try { return await disk.export() }
    finally { await disk.close() }
  }
  return offline(load).then(raw)
}

export async function openDisk(mode, profile) {
  if (!['persistent','memory'].includes(mode)) throw Error('Unknown storage mode')
  if (diskSizeFor(profile) === kilnSize) {
    const lock = mode === 'persistent' ? await exclusive(kilnName) : null
    try { return await openKiln(lock, transaction) }
    catch (error) { await lock?.close(); throw error }
  }
  const lock = mode === 'persistent' ? await exclusive() : null
  let image
  try { image = lock ? await load(lock.db) : await template() }
  catch (error) { await lock?.close(); throw error }

  let pending = Promise.resolve()
  let closing
  let failure
  function check(offset, length) {
    if (closing) throw Error('Disk closed')
    if (failure) throw failure
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + length > diskSize) {
      throw Error('Disk access out of bounds')
    }
  }

  // Serialize writes and acknowledge only after durable commit. A single
  // virtio write request is atomic across all its pages. On a failed commit,
  // stop accepting requests until reopen so we cannot export uncommitted data.
  function writev(offset, segments) {
    const length = segments.reduce((n, segment) => n + segment.length, 0)
    check(offset, length)
    if (!length) return 0
    // Copy each affected page once, retaining an immutable version until
    // its own transaction finishes, even if another write overlaps it.
    const pages = new Map()
    for (const segment of segments) {
      for (let i = 0; i < segment.length;) {
        const at = offset % pageSize
        const pos = offset - at
        const n = Math.min(pageSize - at, segment.length - i)
        if (!pages.has(pos)) pages.set(pos, (image.get(pos) ?? empty).slice())
        pages.get(pos).set(segment.subarray(i, i + n), at)
        offset += n
        i += n
      }
    }
    for (const [pos, page] of pages) image.set(pos, page)
    if (!lock) return length
    pending = pending.then(() => transaction(lock.db, 'readwrite', store => {
      for (const [pos, page] of pages) store.put(page, pos)
    }))
    return pending.then(() => length, error => { failure = error; throw error })
  }

  return {
    capacity: diskSize,
    read(offset, target) {
      check(offset, target.length)
      for (let i = 0; i < target.length;) {
        const at = offset % pageSize
        const n = Math.min(pageSize - at, target.length - i)
        target.set((image.get(offset - at) ?? empty).subarray(at, at + n), i)
        offset += n
        i += n
      }
      return target.length
    },
    write(offset, segment) { return writev(offset, [segment]) },
    writev,
    flush() { return pending },
    async export() {
      check(0, 0)
      const copy = raw(image)
      await pending
      return copy
    },
    close() {
      return closing ??= pending.finally(() => lock?.close())
    },
  }
}
