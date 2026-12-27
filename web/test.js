import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'
import { preview } from 'vite'

const server = await preview({preview: {host: '127.0.0.1', port: 0}})
let browser
try {
  const useChrome = existsSync('/Applications/Google Chrome.app')
  browser = await chromium.launch(useChrome ? {channel: 'chrome'} : {})
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (new URL(request.url()).origin !== new URL(server.resolvedUrls.local[0]).origin) errors.push(request.url())
  })
  await page.goto(server.resolvedUrls.local[0])
  const output = page.locator('.xterm-rows')
  const wait = text => output.getByText(text, {exact: false}).first().waitFor({state:'attached'})
  await wait('uid=0(root)')
  await page.keyboard.type('echo 37 > /tmp/kiln; expr $(cat /tmp/kiln) + 5')
  await page.keyboard.press('Enter')
  await wait('42')
  await page.getByText('uname -a', {exact:true}).click()
  await wait('Linux kiln 6.8.12')
  await page.click('#save')
  await page.getByText(/Saved locally/).waitFor()
  page.once('dialog', dialog => dialog.dismiss())
  await page.click('#save')
  await page.reload()
  await wait('uid=0(root)')
  await page.getByText(/Saved locally/).waitFor()
  page.once('dialog', dialog => dialog.accept())
  await page.click('#stop')
  await wait('Machine stopped.')
  await page.setViewportSize({width:390,height:844})
  await page.click('#restart')
  await wait('uid=0(root)')
  await page.keyboard.type('test -f /tmp/kiln || echo fresh-$((2+6))')
  await page.keyboard.press('Enter')
  await wait('fresh-8')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  page.once('dialog', dialog => dialog.dismiss())
  await page.click('#restore')
  await wait('fresh-8')
  page.once('dialog', dialog => dialog.accept())
  await page.click('#restore')
  await wait('Checkpoint restored.')
  await page.keyboard.type('echo check-$(cat /tmp/kiln)')
  await page.keyboard.press('Enter')
  await wait('check-37')
  page.once('dialog', dialog => dialog.accept())
  await page.click('#forget')
  await page.getByText('No local save').waitFor()
  assert(await page.isDisabled('#restore'))
  page.once('dialog', dialog => dialog.accept())
  await page.click('#stop')
  console.log('Checkpoint save, reload, cancellation, restore and forget passed')
  console.log('Console boot, keyboard input, command buttons, stop and fresh mobile restart passed')
  const result = await page.evaluate(async () => {
    const {createKernel} = await import('./kernel.js')
    const decoder = new TextDecoder()
    let log = ''
    const collect = chunk => {
      if (!(chunk instanceof Uint8Array)) throw Error('Expected output bytes')
      log += decoder.decode(chunk)
    }
    async function expect(str) {
      for (let i=0; i<200; i++) {
        if (log.includes(str)) return
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      throw Error('Missing ' + str + ' in ' + log)
    }
    const vm = await createKernel({onOutput: collect})
    await expect('~% ')
    await vm.write(new TextEncoder().encode('echo 19 > /tmp/data; echo saved-$((4+2))\r'))
    await expect('saved-6')
    const snapshot = await vm.snapshot()
    await vm.stop()
    await vm.stop()
    let rejected = false
    try { await vm.write('x') } catch { rejected = true }
    const restored = await createKernel({snapshot})
    const unsubscribe = restored.onOutput(collect)
    await restored.write('echo restored-$(cat /tmp/data)\r')
    await expect('restored-19')
    unsubscribe()
    await restored.stop()
    return [await vm.exited, await restored.exited, rejected, snapshot.byteLength]
  })
  console.log('Snapshot restored from', result.pop(), 'bytes')
  assert.deepEqual(result, [{kind:'halt',code:0},{kind:'halt',code:0},true])
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  await server.close()
}
