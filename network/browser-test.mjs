// Explicit live test. Run against serve.mjs with KILN_NETWORK=1.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../web/package.json', import.meta.url))('playwright')
const browser = await chromium.launch(existsSync('/Applications/Google Chrome.app') ? { channel: 'chrome' } : {})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('dialog', dialog => dialog.accept())
  await page.goto(process.env.KILN_URL || 'http://127.0.0.1:4173/')
  const rows = page.locator('.xterm-rows')
  const wait = text => rows.getByText(text, { exact: false }).first().waitFor({ state: 'attached', timeout: 45000 })
  const ready = () => page.locator('#stop:enabled').waitFor({ timeout: 45000 })
  try {
    await ready()
    assert.equal(await page.inputValue('#network'), 'offline')
    await page.selectOption('#network', 'internet')
    for (const profile of (process.env.KILN_PROFILES || 'base,alpine,debian').split(',')) {
      await ready()
      if (await page.inputValue('#profile') !== profile) {
        await page.selectOption('#profile', profile)
        await ready()
      }
      await wait('uid=0(root)')
      await page.click('#terminal')
      await page.keyboard.type('cat /proc/net/pnp; curl -fsS --max-time 25 https://example.com/ | grep -q "Example Domain" && echo https-$((6*7))')
      await page.keyboard.press('Enter')
      await wait('#PROTO: DHCP')
      await wait('https-42')
      if (profile === 'base') {
        await page.keyboard.type('nslookup -type=A example.com 1.1.1.1 && echo udp-$((5*9))')
        await page.keyboard.press('Enter')
        await wait('udp-45')
      }
      console.log('Browser guest DHCP, DNS and HTTPS passed:', profile)
    }
    await page.selectOption('#network', 'offline')
    await ready()
    await page.click('#terminal')
    await page.keyboard.type('test ! -d /sys/class/net/eth0 && echo offline-$((7*7))')
    await page.keyboard.press('Enter')
    await wait('offline-49')
    assert.deepEqual(errors, [])
  } catch (error) {
    console.error(await rows.innerText(), errors)
    throw error
  }
} finally {
  await browser.close()
}
