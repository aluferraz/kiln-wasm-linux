import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'

const image = await readFile(new URL('../build/vmlinux.wasm', import.meta.url))
const config = await readFile(new URL('../build/linux.config', import.meta.url), 'utf8')
for (const flag of ['CONFIG_WASM','CONFIG_CGROUPS','CONFIG_NAMESPACES','CONFIG_USERFAULTFD','CONFIG_FANOTIFY','CONFIG_TUN','CONFIG_9P_FS','CONFIG_BLK_DEV_LOOP','CONFIG_VIRTIO_INPUT','CONFIG_SND_VIRTIO','CONFIG_KILN_CAMERA','CONFIG_BT_HCIVHCI','CONFIG_USBIP_VHCI_HCD','CONFIG_DRM_VIRTIO_GPU','CONFIG_FB_DEVICE','CONFIG_VIRTIO_VSOCKETS','CONFIG_MMU','CONFIG_PAGE_SIZE_4KB','CONFIG_BINFMT_MISC', 'CONFIG_LD_IS_WASMLD', 'CONFIG_VIRTIO_CONSOLE']) {
  assert.ok(config.split('\n').includes(flag+'=y'),flag)
}
const kernel = await WebAssembly.compile(image)
const names = WebAssembly.Module.exports(kernel).filter(x=>x.kind==='function').map(x=>x.name)
for (const name of ['boot','syscall','trigger_irq']) assert.ok(names.includes(name),name)
for (const name of ['.linux.sections','.linux.initramfs']) {
  assert.equal(WebAssembly.Module.customSections(kernel,name).length,1,name)
}
console.log(JSON.stringify({bytes:image.length,sha256:createHash('sha256').update(image).digest('hex'),exports:names}))
