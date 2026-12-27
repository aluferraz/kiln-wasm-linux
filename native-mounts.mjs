import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileSystemDevice, FSError } from './web/.lowland/machine/index.ts'
import { NodeFS } from './web/.lowland/node/fs.ts'

// NodeFS confines lookups to a stable host tree. Restrict writable operations
// further so host links and special devices cannot become data channels.
class Directory extends NodeFS {
  // Keep guest renames out of the gap between inspection and open/setattr.
  #pending = Promise.resolve()
  #serial(operation) {
    const result = this.#pending.then(operation)
    this.#pending = result.then(() => {}, () => {})
    return result
  }

  async #check(node) {
    const {mode, nlink} = await super.getattr(node)
    const type = mode & 0o170000
    if (type === 0o040000 || (type === 0o100000 && nlink === 1)) return
    throw new FSError('EPERM')
  }

  async open(node, flags) {
    return this.#serial(async () => {
      await this.#check(node)
      return super.open(node, flags)
    })
  }

  async create(parent, name, flags, context) {
    // CREATE must not open an existing hard link, even after a racing rename.
    return super.create(parent, name, flags | 0x80, { ...context, mode: context.mode & 0o777 })
  }

  async setattr(node, changes, handle) {
    if (changes.uid !== undefined || changes.gid !== undefined || (changes.mode & 0o6000)) {
      throw new FSError('EPERM')
    }
    return this.#serial(async () => {
      await this.#check(node)
      return super.setattr(node, changes, handle)
    })
  }

  async rename(...args) {
    return this.#serial(() => super.rename(...args))
  }

  async symlink() { throw new FSError('EPERM') }
}

const contains = (parent, child) => parent === child || child.startsWith(parent + '/')
const overlaps = (a, b) => contains(a,b) || contains(b,a)
const reserved = ['/dev','/proc','/sys','/run','/data','/lower','/system']

export async function prepareMounts(mounts, data) {
  if (!Array.isArray(mounts) || mounts.length > 8) throw Error('Expected up to eight --mount entries')
  const shares = []
  const args = []
  for (const spec of mounts) {
    if (typeof spec !== 'string' || /[\x00-\x1f\x7f]/.test(spec)) throw Error('Invalid --mount')
    const match = /^(\/[^:]*):(\/[^:]+)(:ro)?$/.exec(spec)
    if (!match) throw Error('Expected --mount /host:/guest[:ro]')
    const [,source,guest,ro] = match
    if (guest.split('/').slice(1).some(part => !part || part === '.' || part === '..') ||
        reserved.some(dir => contains(dir,guest)) ||
        ['/bin','/sbin','/usr','/lib','/etc','/root','/tmp','/home'].includes(guest)) {
      throw Error('Invalid or reserved guest mount path: ' + guest)
    }
    if (source.split('/').includes('..') || !(await lstat(resolve(source))).isDirectory()) {
      throw Error('Mount source must be a directory without traversal or a final symlink')
    }
    const host = await realpath(source)
    if (host === '/' || !(await stat(host)).isDirectory()) throw Error('Invalid host mount directory')
    if (shares.some(s => overlaps(s.guest,guest) || overlaps(s.host,host))) {
      throw Error('Mount paths must not overlap')
    }
    if (data) {
      const image = join(await realpath(dirname(resolve(data))),basename(data))
      if (contains(host,image)) throw Error('Keep the data disk outside mounted directories')
    }
    const tag = 'kiln' + shares.length
    shares.push({ host, guest, tag, readOnly: !!ro })
    args.push('kiln.mount=' + tag + ',' + (ro ? 'ro' : 'rw') + ',' + Buffer.from(guest).toString('base64'))
  }
  if (args.join(' ').length > 768) throw Error('Guest mount paths exceed boot argument space')
  const devices = shares.map(({host, readOnly, tag}) =>
    fileSystemDevice(new Directory(host,{readOnly}), {tag, cache:false}))
  return { args, devices, tags: shares.map(s => s.tag) }
}
