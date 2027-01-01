import { constants, createReadStream, readSync, writeSync, fsyncSync } from 'node:fs'
import { open, link, unlink, symlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createGunzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'

const capacity = 128 * 1024 * 1024
const flags = constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK

async function createDisk(path) {
  const temp = path + '.' + randomUUID()
  const fd = await open(temp, 'wx', 0o600)
  try {
    // Keep unallocated ext4 blocks as holes. Never materialize a full
    // private disk in memory or write a disk's worth of zeros on first use.
    const zero = Buffer.alloc(4096)
    let offset = 0
    await pipeline(createReadStream(new URL('./build/data.img.gz', import.meta.url)),
      createGunzip({chunkSize: 65536}), async chunks => {
        for await (const chunk of chunks) {
          if (offset + chunk.length > capacity) throw Error('Oversized disk template')
          for (let pos = 0; pos < chunk.length; pos += zero.length) {
            const page = chunk.subarray(pos, pos + zero.length)
            if (!page.equals(zero.subarray(0, page.length))) {
              const written = await fd.write(page, 0, page.length, offset)
              if (written.bytesWritten !== page.length) throw Error('Short disk write')
            }
            offset += page.length
          }
        }
      })
    if (offset !== capacity) throw Error('Incomplete disk template')
    await fd.truncate(capacity)
    await fd.sync()
    // Publish without replacing an image created by another process.
    await link(temp, path)
  } finally {
    await fd.close()
    await unlink(temp)
  }
}

export async function openDisk(path) {
  if (typeof path !== 'string' || !path) throw Error('--data requires a disk image path')
  const lock = path + '.lock'
  try {
    await symlink(String(process.pid), lock)
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('Disk is locked: ' + lock)
    throw error
  }
  let file, closing, attached = false
  function close() {
    return closing ??= (async () => {
      try {
        if (attached) await file.sync()
      } finally {
        try { await file?.close() } finally { await unlink(lock) }
      }
    })()
  }
  try {
    try {
      file = await open(path, flags)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      await createDisk(path)
      file = await open(path, flags)
    }
    const stat = await file.stat()
    if (!stat.isFile() || stat.size !== capacity || stat.nlink !== 1) {
      throw Error('Expected a 128 MiB disk file with no hard links')
    }
    const sb = Buffer.alloc(1024)
    await file.read(sb, 0, sb.length, 1024)
    if (sb.readUInt16LE(56) !== 0xef53 || sb.readUInt32LE(24) !== 2 ||
        sb.readUInt32LE(4) !== capacity / 4096 || !(sb.readUInt32LE(92) & 4)) {
      throw Error('Expected a journaled ext4 image with 4096-byte blocks')
    }
    attached = true
    const { fd } = file
    return {
      capacity,
      read(offset, target) { return readSync(fd, target, 0, target.length, offset) },
      write(offset, bytes) { return writeSync(fd, bytes, 0, bytes.length, offset) },
      flush() { fsyncSync(fd) },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
