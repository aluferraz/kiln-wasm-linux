import {blockDevice} from './.lowland/machine/index.ts'

export const distributions = ['alpine', 'debian', 'ubuntu','ubuntu-touch','ubuntu-gui', 'desktop','chiaki','toolbox','kiln-agent','kiln-desktop']
export const isKilnOS = profile => profile==='kiln-agent'||profile==='kiln-desktop'
export const imageName = profile => isKilnOS(profile)?'kiln':profile

// A read-only EROFS device is enumerated after the optional writable disk.
// Kernel-side overlayfs puts changes in the corresponding distro's upperdir.
export function distroDevice(image) {
  if (!(image instanceof Uint8Array) || image.length % 512 ||
      image.length < 4096 || new DataView(image.buffer,image.byteOffset).getUint32(1024,true)!==0xe0f5e1e2) {
    throw Error('Invalid EROFS root image')
  }
  return blockDevice({
    capacity: image.length,
    read(offset, target) {
      if (offset<0 || offset+target.byteLength>image.length) throw RangeError('Disk read out of bounds')
      target.set(image.subarray(offset,offset+target.byteLength))
      return target.byteLength
    }
  })
}
