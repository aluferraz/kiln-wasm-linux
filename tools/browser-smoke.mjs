import { chromium } from '../web/node_modules/playwright/index.mjs'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
const browser = await chromium.launch(
  existsSync('/Applications/Google Chrome.app') ? { channel: 'chrome' } : {},
)
try {
  const page = await browser.newPage()
  page.on('pageerror', (e) => console.error(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text().slice(0, 200))
  })
  const url = 'http://127.0.0.1:' + (process.env.PORT || 4173)
  const start = performance.now()
  assert.equal((await page.request.get(url + '/healthz')).status(), 200)
  assert.equal((await page.request.get(url + '/package.json')).status(), 404)
  await page.goto(url)
  const terminal = page.locator('.xterm-rows')
  await terminal
    .getByText('uid=0(root)', { exact: false })
    .first()
    .waitFor({ state: 'attached', timeout: 50000 })
  console.log('Login in ms:', Math.round(performance.now() - start))
  await page.keyboard.type('echo result-$((271+53))')
  await page.keyboard.press('Enter')
  await terminal
    .getByText('result-324', { exact: false })
    .first()
    .waitFor({ state: 'attached' })
  console.log('Shell arithmetic passed')
  await page.click('#stop')
} finally {
  await browser.close()
}
