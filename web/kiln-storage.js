// The Linux block device is a raw 1 GiB disk. Its small gzip template is
// KILNPG01 + little-endian u32 capacity, page size, count + (offset,page)*.
// Both persistent profiles use this disk. Its database never holds data for
// legacy profiles. Inactive offsets stage a replacement without exposing
// partially imported pages after quota failure, cancellation or a tab crash.
export const kilnSize = 1024 ** 3
const pageSize = 16384
const empty = new Uint8Array(pageSize)
const batch = 64
const range = base => IDBKeyRange.bound(base, base + kilnSize, false, true)

function checkPage(page) {
  if (!(page instanceof Uint8Array) || page.byteLength !== pageSize) throw Error('Invalid Kiln disk page')
  return page
}
function validate(first) {
  const page = checkPage(first ?? empty)
  const sb = new DataView(page.buffer, page.byteOffset + 1024)
  if (sb.getUint16(56, true) !== 0xef53 || sb.getUint32(24, true) !== 2 ||
      sb.getUint32(4, true) !== kilnSize / 4096 || !(sb.getUint32(92, true) & 4) ||
      ((sb.getUint32(96, true) & 128) && sb.getUint32(336, true))) {
    throw Error('Expected a 1 GiB journaled ext4 image with 4096-byte blocks')
  }
}
function nonzero(page) {
  const words = new Uint32Array(page.buffer, page.byteOffset, pageSize / 4)
  for (const n of words) if (n) return true
  return false
}

export async function decodeTemplate(stream) {
  const parts = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > 20 + 512 * (4 + pageSize)) throw Error('Oversized Kiln disk template')
    parts.push(chunk)
  }
  const data = await new Blob(parts).arrayBuffer()
  const view = new DataView(data)
  if (size < 20 || new TextDecoder().decode(new Uint8Array(data, 0, 8)) !== 'KILNPG01' ||
      view.getUint32(8, true) !== kilnSize || view.getUint32(12, true) !== pageSize ||
      size !== 20 + view.getUint32(16, true) * (pageSize + 4)) throw Error('Invalid Kiln disk template')
  const pages = new Map()
  let previous = -1
  for (let i = 20; i < size; i += pageSize + 4) {
    const pos = view.getUint32(i, true)
    if (pos % pageSize || pos >= kilnSize || pos <= previous) throw Error('Invalid Kiln template offset')
    previous = pos
    pages.set(pos, new Uint8Array(data, i + 4, pageSize).slice())
  }
  validate(pages.get(0))
  return pages
}

async function template() {
  const response = await fetch(new URL('./guest/kiln-data.img.gz', document.baseURI))
  if (!response.ok) throw Error('Kiln disk template missing (HTTP ' + response.status + ')')
  return decodeTemplate(response.headers.get('Content-Encoding') === 'gzip'
    ? response.body : response.body.pipeThrough(new DecompressionStream('gzip')))
}

async function active(db, transaction) {
  const [base, count] = await transaction(db, 'readonly', store => [store.get('active'), store.count()])
  if (!count) return undefined
  if (base !== 0 && base !== kilnSize) throw Error('Invalid Kiln disk metadata')
  return base
}

// Stage writes in 1 MiB batches. IndexedDB commits the generation change
// and retirement of the old generation together in the final transaction.
export async function importKiln(db, transaction, file) {
  if (file instanceof ArrayBuffer) file = new Uint8Array(file)
  const blob = file instanceof Blob
  if ((blob ? file.size : file instanceof Uint8Array ? file.length : -1) !== kilnSize)
    throw Error('Expected a 1 GiB disk image')
  const source = blob ? file.stream() : [file]
  const current = await active(db, transaction)
  const next = current === 0 ? kilnSize : 0
  const page = new Uint8Array(pageSize)
  let offset = 0
  let writes = []
  async function commit() {
    if (!writes.length) return
    await transaction(db, 'readwrite', store => {
      for (const [pos, bytes] of writes) store.put(bytes, next + pos)
    })
    writes = []
  }
  // A fresh database needs a valid fallback if the tab closes mid-import.
  if (current === undefined) {
    const original = await template()
    await transaction(db, 'readwrite', store => {
      for (const [pos, bytes] of original) store.put(bytes, kilnSize + pos)
      store.put(kilnSize, 'active')
    })
  }
  await transaction(db, 'readwrite', store => { store.delete(range(next)) })
  try {
    for await (const chunk of source) {
      if (offset + chunk.length > kilnSize) throw Error('Oversized Kiln disk image')
      for (let i = 0; i < chunk.length;) {
        const at = offset % pageSize
        const n = Math.min(pageSize - at, chunk.length - i)
        page.set(chunk.subarray(i, i + n), at)
        offset += n
        i += n
        if (offset % pageSize) continue
        if (offset === pageSize) validate(page)
        if (nonzero(page)) writes.push([offset - pageSize, page.slice()])
        if (writes.length === batch) await commit()
      }
    }
    if (offset !== kilnSize) throw Error('Incomplete Kiln disk image')
    await commit()
    await transaction(db, 'readwrite', store => {
      store.put(next, 'active')
      store.delete(range(kilnSize - next))
    })
  } catch (error) {
    await transaction(db, 'readwrite', store => { store.delete(range(next)) }).catch(() => {})
    throw error
  }
}

// A single zero-filled Blob can represent every gap. No 1 GiB Uint8Array
// is allocated. Only populated pages are fetched from IndexedDB.
async function backup(entries) {
  const unit = new Blob([new Uint8Array(1024 ** 2)])
  let offset = 0
  const parts = []
  // Freeze at most one batch of adjacent populated pages at a time.
  // This avoids both a disk-sized buffer and 65,536 separate Blob handles.
  let populated = []
  function freeze() {
    if (!populated.length) return
    parts.push(new Blob(populated))
    populated = []
  }
  function pad(end) {
    while (end - offset >= unit.size) { parts.push(unit); offset += unit.size }
    if (offset < end) parts.push(unit.slice(0, end - offset))
    offset = end
  }
  for await (const [pos, bytes] of entries) {
    if (!Number.isSafeInteger(pos) || pos < offset || pos >= kilnSize || pos % pageSize)
      throw Error('Invalid Kiln disk offset')
    if (pos !== offset || populated.length === batch) freeze()
    pad(pos)
    populated.push(checkPage(bytes))
    offset += pageSize
  }
  freeze()
  pad(kilnSize)
  return new Blob(parts, {type:'application/octet-stream'})
}

export async function openKiln(lock, transaction) {
  const db = lock?.db
  const cache = new Map()
  let base = db ? await active(db, transaction) : undefined
  if (base === undefined) {
    const pages = await template()
    base = 0
    if (db) await transaction(db, 'readwrite', store => {
      store.put(base, 'active')
      for (const [pos, page] of pages) store.put(page, pos)
    })
    for (const [pos, page] of pages) remember(pos, page)
  } else {
    // Clean up inactive records if the document died during an import.
    const [first, staged] = await transaction(db, 'readonly', store =>
      [store.get(base), store.count(range(kilnSize - base))])
    validate(first)
    if (staged) await transaction(db, 'readwrite', store => { store.delete(range(kilnSize - base)) })
  }

  function remember(pos, page) {
    if (!db && page === empty) return cache.delete(pos)
    cache.delete(pos)
    cache.set(pos, page)
    if (db && cache.size > 512) cache.delete(cache.keys().next().value)
  }

  async function* entries() {
    if (!db) {
      for (const pos of [...cache.keys()].sort((a, b) => a - b)) yield [pos, cache.get(pos)]
      return
    }
    let start = base
    while (start < base + kilnSize) {
      const bounds = IDBKeyRange.bound(start, base + kilnSize, false, true)
      const [keys, pages] = await transaction(db, 'readonly', store =>
        [store.getAllKeys(bounds, batch), store.getAll(bounds, batch)])
      for (let i = 0; i < keys.length; i++) yield [keys[i] - base, pages[i]]
      if (keys.length < batch) break
      start = keys.at(-1) + pageSize
    }
  }

  let pending = Promise.resolve(), closing, failure
  function enqueue(action) {
    if (closing) return Promise.reject(Error('Disk closed'))
    const job = pending.then(() => {
      if (failure) throw failure
      return action()
    })
    pending = job.then(() => {}, error => { failure ??= error })
    return job
  }

  function transfer(offset, segments, write) {
    const length = segments.reduce((n, s) => n + s.length, 0)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + length > kilnSize)
      throw Error('Disk access out of bounds')
    return enqueue(async () => {
      if (!length) return 0
      const pages = new Map(), missing = []
      const end = offset + length
      for (let pos = offset - offset % pageSize; pos < end; pos += pageSize) {
        if (write && offset <= pos && pos + pageSize <= end) pages.set(pos, new Uint8Array(pageSize))
        else if (cache.has(pos)) pages.set(pos, cache.get(pos))
        else if (!db) pages.set(pos, empty)
        else missing.push(pos)
      }
      if (missing.length) {
        const found = await transaction(db, 'readonly', store => missing.map(pos => store.get(base + pos)))
        for (let i = 0; i < found.length; i++)
          pages.set(missing[i], found[i] === undefined ? empty : checkPage(found[i]))
      }
      if (write) for (const [pos, page] of pages) {
        if (pos < offset || pos + pageSize > end) pages.set(pos, page.slice())
      }
      for (const segment of segments) {
        for (let i = 0; i < segment.length;) {
          const at = offset % pageSize
          const n = Math.min(pageSize - at, segment.length - i)
          const page = pages.get(offset - at)
          if (write) page.set(segment.subarray(i, i + n), at)
          else segment.set(page.subarray(at, at + n), i)
          offset += n
          i += n
        }
      }
      if (write) {
        for (const [pos, page] of pages) if (!nonzero(page)) pages.set(pos, empty)
        if (db) await transaction(db, 'readwrite', store => {
          for (const [pos, page] of pages) {
            if (page === empty) store.delete(base + pos)
            else store.put(page, base + pos)
          }
        })
      }
      for (const [pos, page] of pages) remember(pos, page)
      return length
    })
  }

  return {
    capacity: kilnSize,
    read: (offset, data) => transfer(offset, [data], false),
    readv: (offset, segments) => transfer(offset, segments, false),
    write: (offset, data) => transfer(offset, [data], true),
    writev: (offset, segments) => transfer(offset, segments, true),
    flush: () => enqueue(() => {}),
    export: () => enqueue(() => backup(entries())),
    close() {
      return closing ??= pending.then(async () => {
        await lock?.close()
        if (failure) throw failure
      })
    },
  }
}
