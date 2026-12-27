import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { packYUYV } from './camera.js'

const rgba = new Uint8Array(320 * 240 * 4)
rgba.set([0,0,0,255, 255,255,255,255, 255,0,0,255, 255,0,0,255])
const bytes = new Uint8Array(320 * 240 * 2)
packYUYV(rgba, bytes)
assert.deepEqual([...bytes.slice(0,8)], [16,128,235,128,82,90,82,240])

const server = await createServer({ root: import.meta.dirname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
let browser
try {
  browser = await chromium.launch({
    ...(existsSync('/Applications/Google Chrome.app') ? { channel: 'chrome' } : {}),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  const page = await browser.newPage()
  page.on('pageerror', error => console.error(error))
  page.on('console', message => console.log(message.text().slice(-700)))
  await page.route('**/camera-test.html', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Camera test</title>',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  }))
  if (process.env.CAMERA_KERNEL) {
    await page.route('**/guest/vmlinux.wasm', route => route.fulfill({
      path: resolve(process.env.CAMERA_KERNEL), contentType: 'application/wasm',
    }))
  }
  await page.goto(server.resolvedUrls.local[0] + 'camera-test.html')
  const results = await page.evaluate(async () => {
    const { createKernel } = await import('/kernel.js')
    const { cameraDevice } = await import('/camera.js')
    const changes = [], tracks = []
    const media = navigator.mediaDevices
    const get = media.getUserMedia.bind(media)
    media.getUserMedia = async constraints => {
      if (constraints.audio !== false) throw Error('Unexpected audio request')
      const stream = await get(constraints)
      tracks.push(...stream.getTracks())
      return stream
    }
    const camera = cameraDevice({ onChange: state => changes.push(state) })
    const decoder = new TextDecoder()
    let output = ''
    const vm = await createKernel({ plugins: [camera.plugin], onOutput: data => { output += decoder.decode(data) } })
    async function command(script) {
      output = ''
      await vm.write(script + '; echo STATUS=$?\n')
      const timeout = performance.now() + 15000
      while (!/STATUS=\d+/.test(output)) {
        if (performance.now() > timeout) throw Error('Timed out: ' + output.slice(-800))
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      return output
    }
    const read = 'dd if=/dev/video0 of=/tmp/camera bs=153600 count=3'
    try {
      const off = await command('cat /sys/class/video4linux/video0/name; ' + read)
      if (tracks.length) throw Error('Guest triggered a media request')
      await camera.enable()
      const stream = await command(read + ' && wc -c /tmp/camera && for i in 0 1 2; do dd if=/tmp/camera bs=153600 skip=$i count=1 2>/dev/null | sha256sum; done')
      camera.disable()
      const disabled = await command(read)
      await camera.enable()
      const resumed = await command(read + ' && wc -c /tmp/camera')
      return { off, stream, disabled, resumed, changes, states: await vm.stop().then(() => tracks.map(track => track.readyState)) }
    } finally {
      camera.close()
      await vm.stop()
    }
  })
  console.log(results)
  assert.match(results.off, /Kiln browser camera/)
  assert.match(results.off, /STATUS=[1-9]/)
  assert.match(results.stream, /460800/)
  assert.equal(new Set(results.stream.match(/[0-9a-f]{64}/g)).size, 3)
  assert.match(results.disabled, /STATUS=[1-9]/)
  assert.match(results.resumed, /460800/)
  assert.deepEqual(results.states, ['ended', 'ended'])
  assert.deepEqual(results.changes, [true, false, true, false])
} finally {
  await browser?.close()
  await server.close()
}
