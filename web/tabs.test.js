import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const server = await createServer({ root: import.meta.dirname, server: { host: '127.0.0.1', port: 0 } })
await server.listen()
let browser
try {
  browser = await chromium.launch(
    existsSync('/Applications/Google Chrome.app') ? { channel: 'chrome' } : {},
  )
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e)
    errors.push(e.message)
  })
  page.on('dialog', (d) => d.accept())
  await page.goto(server.resolvedUrls.local[0])
  const active = page.locator('.console-screen:visible .xterm-rows')
  async function wait(text) {
    try {
      await active
        .getByText(text, { exact: false })
        .first()
        .waitFor({ state: 'attached', timeout: 15000 })
    } catch (e) {
      console.log((await page.locator('body').innerText()).slice(-1500))
      throw e
    }
  }
  async function command(cmd, result) {
    await page.keyboard.type(cmd)
    await page.keyboard.press('Enter')
    await wait(result)
  }
  await wait('uid=0(root)')
  if (process.env.GL_PROFILE) {
    await page.selectOption('#profile', process.env.GL_PROFILE)
    await page.locator('#stop:enabled').waitFor()
    await wait('uid=0(root)')
  }
  assert.equal(await page.getByRole('tab').count(), 9)
  await page.locator('#terminal').click()
  await command('echo 178 > /tmp/tabs-value; export TAB=first; tty', '/dev/')
  for (let i = 1; i <= 8; i++) {
    if (i % 2) await page.keyboard.press('Alt+' + (i + 1))
    else await page.click('#console-tab-' + i)
    assert.equal(await page.locator('#console-tab-' + i).getAttribute('aria-selected'), 'true')
    await command('tty; echo tab-$(( $(cat /tmp/tabs-value) + ' + i + ' ))', 'tab-' + (178 + i))
    await wait('/dev/hvc' + i)
  }
  await command('export TAB=last; echo last-$((40+2))', 'last-42')
  await page.keyboard.press('Alt+1')
  await command('echo current-$TAB', 'current-first')
  await page.keyboard.press('Alt+9')
  await command('echo current-$TAB', 'current-last')
  await page.setViewportSize({ width: 900, height: 720 })
  await page.waitForTimeout(300)
  const [cols, rows] = (await page.locator('#size').textContent()).split(' × ')
  await command('stty size', rows + ' ' + cols)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(200)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.click('#restart')
  await page.locator('#stop:enabled').waitFor()
  await wait('uid=0(root)')
  assert.equal(await page.locator('#console-tab-0').getAttribute('aria-selected'), 'true')
  assert.deepEqual(errors, [])
  console.log('Nine Linux shells, shared files, isolated environment, hotkeys, resize and reboot passed')
} finally {
  await browser?.close()
  await server.close()
}
