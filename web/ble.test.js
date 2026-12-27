import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'
const server = await createServer({ root: import.meta.dirname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
let browser
try {
  browser = await chromium.launch(
    existsSync('/Applications/Google Chrome.app') ? { channel: 'chrome' } : {},
  )
  const page = await browser.newPage()
  page.on('console', (m) => console.log(m.text().slice(-1200)))
  page.on('pageerror', (e) => console.error(e))
  await page.route('**/ble-test.html', (r) =>
    r.fulfill({
      body: '<!doctype html>',
      contentType: 'text/html',
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    }),
  )
  if (process.env.BLE_INIT)
    await page.route('**/guest/init.cpio', (r) => r.fulfill({ path: resolve(process.env.BLE_INIT) }))
  await page.goto(server.resolvedUrls.local[0] + 'ble-test.html')
  const result = await page.evaluate(async () => {
    const { createKernel } = await import('/kernel.js')
    const { vsockDevice } = await import('/.lowland/machine/index.ts')
    const { listenBLE } = await import('/ble.js')
    const device = vsockDevice()
    const chosen = new EventTarget()
    chosen.name = 'Synthetic Battery'
    let reads = 0,
      chosenCount = 0,
      written,
      stops = 0
    const level = Object.assign(new EventTarget(), {
      uuid: '00002a19-0000-1000-8000-00805f9b34fb',
      properties: { read: true, notify: true },
      async readValue() {
        reads++
        return new DataView(Uint8Array.of(73).buffer)
      },
      async startNotifications() {
        setTimeout(() => {
          level.value = new DataView(Uint8Array.of(71).buffer)
          level.dispatchEvent(new Event('characteristicvaluechanged'))
        }, 150)
      },
      async stopNotifications() {
        stops++
      },
    })
    const custom = {
      uuid: '923421de-0000-4000-8000-123456789abc',
      properties: { write: true },
      async writeValueWithResponse(bytes) {
        written = Array.from(bytes)
      },
    }
    chosen.gatt = {
      connected: false,
      async connect() {
        this.connected = true
        return this
      },
      disconnect() {
        this.connected = false
      },
      async getPrimaryServices() {
        return [
          {
            uuid: '0000180f-0000-1000-8000-00805f9b34fb',
            async getCharacteristics() {
              return [level, custom]
            },
          },
          {
            uuid: '000018ff-0000-1000-8000-00805f9b34fb',
            async getCharacteristics() {
              throw Error('Unapproved service queried')
            },
          },
        ]
      },
    }
    const ble = listenBLE(device, {
      requestDevice: async () => {
        chosenCount++
        return chosen
      },
      trace: (kind, op, p) => console.log(kind, op.toString(16), Array.from(p).join(',')),
    })
    const decoder = new TextDecoder()
    let log = ''
    const vm = await createKernel({
      args: ['kiln.hardware=1'],
      plugins: [device],
      onOutput: (b) => (log += decoder.decode(b)),
    })
    try {
      log = ''
      if (chosenCount !== 0) throw Error('Unexpected permission request at boot')
      await ble.connect()
      await vm.write(
        'cat /run/ble.log;ls /sys/class/bluetooth;ble-test --list && ble-test && ble-test --notify 2a19 && ble-test --write ' +
          custom.uuid +
          ' a408;echo BLE_STATUS=$?\n',
      )
      for (let i = 0; i < 320 && !/BLE_STATUS=\d+/.test(log); i++)
        await new Promise((r) => setTimeout(r, 50))
      await new Promise((r) => setTimeout(r, 500))
      ble.disconnect()
      return { log, reads, chosenCount, written, stops, connected: chosen.gatt.connected }
    } finally {
      ble.close()
      await vm.stop()
    }
  })
  console.log(result)
  assert.match(result.log, /BLE battery level 73%/)
  assert.match(result.log, /BLE_STATUS=0/)
  assert.match(result.log, /Service 180f/)
  assert.match(result.log, /Notification 47/)
  assert.equal(result.reads, 1)
  assert.equal(result.connected, false)
  assert.equal(result.chosenCount, 1)
  assert.equal(result.stops, 1)
  assert.deepEqual(result.written, [164, 8])
  assert.match(result.log, /GATT write acknowledged/)
  assert.match(result.log, /Web Bluetooth hci0/)
} finally {
  await browser?.close()
  await server.close()
}
