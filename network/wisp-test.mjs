// Real Wisp v2 client/server interoperability. Bind only an ephemeral
// loopback port, accept one unpredictable path, and tear it down after use.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { createKernel } from '../native.mjs'
const { server: wisp } = createRequire(new URL('../web/package.json', import.meta.url))('@mercuryworkshop/wisp-js/server')
const server = createServer()
const path = '/' + crypto.randomUUID() + '/'
server.on('upgrade', (req, socket, head) => {
  if (req.url !== path || req.headers['sec-websocket-protocol'] !== 'wisp-v2') return socket.destroy()
  wisp.routeRequest(req, socket, head)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let vm
try {
  const endpoint = 'ws://127.0.0.1:' + server.address().port + path
  vm = await createKernel({ network: { wisp: endpoint }, tty: false })
  const result = await vm.exec('/bin/curl', ['-fsS', '--max-time', '20', 'https://example.com/'])
  assert.equal(result.exitCode, 0, result.stderr)
  assert.match(result.stdout, /Example Domain/)
  console.log('Wisp v2 guest DNS and HTTPS passed')
  if (process.env.KILN_URL) {
    const { chromium } = createRequire(new URL('../web/package.json', import.meta.url))('playwright')
    const browser = await chromium.launch(process.platform === 'darwin' ? { channel: 'chrome' } : {})
    try {
      const page = await browser.newPage()
      page.on('pageerror', error => console.error(error.message))
      page.once('dialog', dialog => dialog.accept())
      const url = new URL(process.env.KILN_URL)
      url.searchParams.set('wisp', endpoint)
      await page.goto(url.href)
      await page.locator('#stop:enabled').waitFor()
      assert.equal(await page.inputValue('#network'), 'wisp')
      await page.click('#terminal')
      await page.keyboard.type('curl -fsS https://example.com/ | grep -q "Example Domain" && echo wisp-$((5*7))')
      await page.keyboard.press('Enter')
      await page.locator('.xterm-rows').getByText('wisp-35').first().waitFor({ state: 'attached' })
      console.log('Wisp v2 browser DNS and HTTPS passed')
    } finally { await browser.close() }
  }
} finally {
  await vm?.stop()
  server.close()
}
