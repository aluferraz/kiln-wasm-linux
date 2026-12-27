// Synthetic WebUSB only. Replace the browser API on this isolated page before
// importing the bridge, so no chooser or hardware can be accessed.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { describe, transfer } from './usb-protocol.js'

const alt = { alternateSetting: 0, interfaceClass: 255, interfaceSubclass: 255, interfaceProtocol: 255,
  endpoints: [{ direction: 'in', type: 'bulk', endpointNumber: 1, packetSize: 64 },
    { direction: 'out', type: 'bulk', endpointNumber: 2, packetSize: 64 }] }
const iface = { interfaceNumber: 0, alternate: alt, alternates: [alt] }
const config = { configurationValue: 1, interfaces: [iface] }
const fake = { vendorId: 0x0403, productId: 0x6001, deviceClass: 0,
  deviceVersionMajor: 6, deviceVersionMinor: 0, deviceVersionSubminor: 0,
  configuration: config, configurations: [config] }
const profile = process.env.USB_MODEL || 'ft232r'
assert.ok(['ft232r', 'cp2102', 'ch340'].includes(profile))
if (profile === 'cp2102') {
  fake.vendorId = 0x10c4
  fake.productId = 0xea60
}
if (profile === 'ch340') {
  fake.vendorId = 0x1a86
  fake.productId = 0x7523
  alt.endpoints.push({ direction: 'in', type: 'interrupt', endpointNumber: 3, packetSize: 8 })
}
for (const kind of [1, 3, 8, 11, 14, 224]) {
  const blocked = structuredClone(fake)
  blocked.configuration.interfaces[0].alternate.interfaceClass = kind
  assert.throws(() => describe(blocked), /vendor-specific/)
}
const model = describe(fake)
assert.equal((await transfer({ model, device: fake, configured: true }, 0, false, 0,
  new DataView(Uint8Array.of(0x40,0x91,0,0,0,0,0,0).buffer))).status, -32)
assert.equal((await transfer({ model, device: fake, configured: true }, 7, true, 512)).status, -32)

const server = await createServer({ root: import.meta.dirname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
let browser
try {
  browser = await chromium.launch(existsSync('/Applications/Google Chrome.app') ? { channel: 'chrome' } : {})
  const page = await browser.newPage()
  page.on('pageerror', error => console.error(error))
  page.on('console', msg => console.log(msg.text().slice(-1000)))
  await page.route('**/usb-test.html', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><button>Connect</button>',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  }))
  if (process.env.USB_INIT) {
    await page.route('**/guest/init.cpio', route => route.fulfill({ path: resolve(process.env.USB_INIT) }))
  }
  await page.goto(server.resolvedUrls.local[0] + 'usb-test.html')
  await page.evaluate(async device => {
    const usb = new EventTarget()
    Object.defineProperty(navigator, 'usb', { value: usb })
    const sent = [], calls = []
    let waiting = [], interrupt = []
    usb.requestDevice = async options => {
      if (!navigator.userActivation.isActive || options.filters[0].classCode !== 255) throw Error('Unsolicited USB request')
      calls.push('request')
      return device
    }
    Object.assign(device, {
      async open() { this.opened = true; calls.push('open') },
      async claimInterface(id) { calls.push('claim:' + id) },
      async releaseInterface(id) { calls.push('release:' + id) },
      async close() {
        this.opened = false
        calls.push('close')
        for (const resolve of [...waiting, ...interrupt]) resolve({ status: 'stall' })
        waiting = []
      },
      async controlTransferOut({request}, data) { calls.push('control:' + request); return { status:'ok', bytesWritten:data?.length || 0 } },
      async controlTransferIn({request}, length) {
        calls.push('control:' + request)
        const bytes = new Uint8Array(length)
        bytes[0] = request === 255 ? 2 : request === 0x5f ? 0x30 : request === 10 ? 16 : 0xb0
        if (device.vendorId === 0x0403 && request === 5) bytes[1] = 0x60 // FTDI THRE | TEMT
        return { status:'ok', data:new DataView(bytes.buffer) }
      },
      async transferIn(ep) {
        calls.push('in:' + ep)
        if (ep === 3) return new Promise(resolve => interrupt.push(resolve))
        if (ep !== 1) throw Error('Wrong endpoint')
        return new Promise(resolve => waiting.push(resolve))
      },
      async transferOut(ep, data) {
        calls.push('out:' + ep)
        if (ep !== 2) throw Error('Wrong endpoint')
        sent.push(...data)
        waiting.shift()?.({ status: 'ok', data: new DataView(Uint8Array.of(1, 96, 85,83,66,45,73,78).buffer, device.vendorId===0x0403 ? 0 : 2) })
        return { status: 'ok', bytesWritten: data.length }
      },
    })
    const { usbBridge } = await import('/usb.js')
    const { createKernel } = await import('/kernel.js')
    const { vsockDevice } = await import('/.lowland/machine/index.ts')
    const vsock = vsockDevice()
    const bridge = usbBridge(vsock)
    let output = ''
    const decoder = new TextDecoder()
    const vm = await createKernel({ args:['kiln.hardware=1'], plugins:[vsock], onOutput: bytes => { output += decoder.decode(bytes) } })
    async function command(script) {
      output = ''
      await vm.write(script + '; echo STATUS=$?\n')
      const start = performance.now()
      while (!/STATUS=\d+/.test(output)) {
        if (performance.now() - start > 15000) throw Error('Timed out: ' + output.slice(-800) + ' ' + JSON.stringify(calls.slice(-40)))
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      return output
    }
    if (calls.length) throw Error('USB opened automatically')
    if (!(await command("ps | grep '[k]iln-usb' | grep -v grep")).includes('STATUS=0')) {
      throw Error('Missing kiln-usb helper. Rebuild the guest image.')
    }
    document.querySelector('button').onclick = () => {
      window.connected = bridge.connect().catch(async error => {
        console.log(await command('cat /run/usb.log; dmesg | tail -18'))
        throw error
      })
    }
    Object.assign(window, { command, bridge, vm, sent, calls })
  }, fake)
  await page.click('button')
  const result = await page.evaluate(async () => {
    await window.connected
    const attached = await command('sleep 1; cat /sys/devices/platform/vhci_hcd.0/status | head -3; ls -l /dev/ttyUSB*; dmesg | tail -9')
    const received = await command('exec 4<>/dev/ttyUSB0; stty raw -echo <&4; printf USB-OUT >&4; dd bs=6 count=1 <&4; exec 4>&-')
    await bridge.disconnect()
    const detached = await command('sleep 1; test ! -c /dev/ttyUSB0')
    await vm.stop()
    return { attached, received, detached, sent, calls }
  })
  assert.match(result.attached, /ch341|ftdi_sio|cp210x/)
  assert.match(result.attached, /ttyUSB0/)
  assert.match(result.received, /USB-IN/)
  assert.equal(Buffer.from(result.sent).toString(), 'USB-OUT')
  assert.match(result.detached, /STATUS=0/)
  assert.ok(result.calls.includes('claim:0') && result.calls.includes('release:0') && result.calls.includes('close'))
  console.log(profile, 'synthetic WebUSB, Linux VHCI driver, bidirectional serial traffic and detach passed')
} finally {
  await browser?.close()
  await server.close()
}
