// Run the real Linux kernel with a fresh virtio-vsock device. Test the
// browser-side scanout independently of the readPixels result in the guest.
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
  page.on('console', (msg) => console.log(msg.text().slice(-500)))
  page.on('pageerror', (e) => console.error(e))
  await page.route('**/gl-test.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>GL guest test</title>',
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    }),
  )
  if (process.env.GL_INIT)
    await page.route('**/guest/init.cpio', (route) =>
      route.fulfill({ path: resolve(process.env.GL_INIT) }),
    )
  await page.goto(server.resolvedUrls.local[0] + 'gl-test.html')
  const output = await page.evaluate(async (profile) => {
    const { createKernel } = await import('/kernel.js')
    const { vsockDevice } = await import('/.lowland/machine/index.ts')
    const { displayDevice } = await import('/display.js')
    const { listenGL } = await import('/gl.js')
    const device = vsockDevice(),
      frames = []
    const listener = listenGL(device, ({ width, height, rgba }) => {
      const i = (width * (height / 2) + width / 2) * 4
      frames.push([width, height, ...rgba.slice(i, i + 4)])
    })
    let text = ''
    const decoder = new TextDecoder()
    const vm = await createKernel({
      profile,
      plugins: [device, displayDevice(() => {})],
      onOutput: (b) => {
        text += decoder.decode(b)
      },
    }).catch((e) => {
      console.log(text)
      throw e
    })
    try {
      text = ''
      const cmd = ['base', 'dev'].includes(profile)
        ? 'gl-demo'
        : profile === 'alpine'
          ? 'gl-demo-arm64'
          : 'gl-demo-gnu'
      // The glibc executable uses Debian's upstream loader. Prove its
      // discovery path by removing access to the manifest for one launch.
      if (cmd === 'gl-demo-gnu') {
        await vm.write(
          'VK_DRIVER_FILES=/missing VK_ICD_FILENAMES=/missing vk-demo-gnu; echo DISCOVERY=$?\n',
        )
      }
      await vm.write(
        cmd +
          ' && ' +
          cmd +
          ' --desktop && ' +
          cmd.replace('gl-demo', 'vk-demo') +
          ' 37 && ' +
          cmd.replace('gl-demo', 'va-demo') +
          '; echo RESULT=$?\n',
      )
      for (let i = 0; i < 400 && !/RESULT=\d+/.test(text); i++)
        await new Promise((r) => setTimeout(r, 50))
      return { text, frames }
    } finally {
      listener.close()
      await vm.stop()
    }
  }, process.env.GL_PROFILE || 'base')
  console.log(output)
  assert.match(output.text, /GLES readback passed/)
  assert.match(output.text, /Desktop GL readback passed/)
  assert.match(output.text, /SPIR-V verified 256 values, first 259 last 455689/)
  if (['debian', 'ubuntu'].includes(process.env.GL_PROFILE)) assert.match(output.text, /DISCOVERY=1/)
  assert.match(output.text, /VP8 and VP9 decode verified/)
  assert.match(output.text, /RESULT=0/)
  assert.deepEqual(output.frames, Array(2).fill([640, 400, 255, 102, 51, 255]))
} finally {
  await browser?.close()
  await server.close()
}
