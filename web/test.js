import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { chromium } from 'playwright'
import { preview } from 'vite'

const server = await preview({build:{outDir:process.env.KILN_TEST_DIST || 'dist'}, preview: {host: '127.0.0.1', port: 0}})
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
  async function command(input, expected) {
    await page.locator('#terminal').click()
    await page.keyboard.type(input)
    await page.keyboard.press('Enter')
    await wait(expected)
  }
  const accept = () => page.once('dialog', dialog => dialog.accept())
  async function ready() {
    await page.locator('#stop:enabled').waitFor()
    await wait('uid=0(root)')
  }
  const output = page.locator('.xterm-rows')
  const wait = text => output.getByText(text, {exact: false}).first().waitFor({state:'attached'})
  await wait('uid=0(root)')
  await page.keyboard.type('echo 37 > /tmp/kiln; expr $(cat /tmp/kiln) + 5')
  await page.keyboard.press('Enter')
  await wait('42')
  await page.getByText('uname -a', {exact:true}).click()
  await wait('Linux kiln 7.1.5-kiln')
  await command('echo 39 > /root/persist; sync; echo stored-$(cat /root/persist)', 'stored-39')
  const download = page.waitForEvent('download')
  await page.click('#export')
  const image = await download
  const path = await image.path()
  assert.equal(statSync(path).size, 128 * 1024 * 1024)
  page.once('dialog', dialog => dialog.dismiss())
  await page.click('#reset')
  await wait('stored-39')
  accept()
  await page.click('#reset')
  await ready()
  await command('test -f /root/persist || echo reset-$((7+2))', 'reset-9')
  accept()
  await page.setInputFiles('#image', path)
  await ready()
  await command('echo restored-$(cat /root/persist)', 'restored-39')
  await image.delete()
  console.log('Local disk export, reset cancellation, reset and import passed')
  accept()
  await page.selectOption('#cpus','2')
  await ready()
  await command('cat /sys/devices/system/cpu/online','0-1')
  accept()
  await page.selectOption('#cpus','1')
  await ready()
  for (const profile of ['alpine','debian']) {
    accept()
    await page.selectOption('#profile', profile)
    await ready()
    await command('cat /etc/os-release | grep ^ID=; uname -m', 'ID='+profile)
    await wait('aarch64')
    await command('echo 23 >/root/number; sync; echo ok-$((17+6))', 'ok-23')
    accept()
    await page.click('#restart')
    await ready()
    await command('echo saved-$(cat /root/number)', 'saved-23')
    console.log('ARM64 guest, pipeline and persisted reboot passed',profile)
  }
  accept()
  await page.selectOption('#profile','base')
  await ready()
  page.once('dialog', dialog => dialog.dismiss())
  await page.selectOption('#profile', 'dev')
  assert.equal(await page.inputValue('#profile'), 'base')
  accept()
  await page.selectOption('#profile', 'dev')
  await ready()
  await command('python3 --version; git --version', 'git version')
  await wait('Python 3')
  await command('echo shared-$(cat /root/persist)', 'shared-39')
  console.log('Dev profile switch, Python/Git and shared disk passed')
  page.once('dialog', dialog => dialog.accept())
  await page.click('#stop')
  await wait('Machine stopped.')
  await page.setViewportSize({width:390,height:844})
  await page.click('#restart')
  await wait('uid=0(root)')
  await page.keyboard.type('test -f /tmp/kiln || echo fresh-$((2+6))')
  await page.keyboard.press('Enter')
  await wait('fresh-8')
  await command('echo mobile-$(cat /root/persist)', 'mobile-39')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  page.once('dialog', dialog => dialog.accept())
  await page.click('#stop')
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
    await expect('Linux version 7.1.5-kiln')
    await expect('KILN_READY')
    await expect('kiln# ')
    let subscribed = ''
    const unsubscribe = vm.onOutput(chunk => { subscribed += decoder.decode(chunk) })
    vm.resize(95, 33)
    await vm.write(new TextEncoder().encode('uname -m; stty size; echo value-$((4+2))\r'))
    await expect('value-6')
    if (!subscribed.includes('wasm') || !subscribed.includes('33 95')) throw Error(subscribed)
    unsubscribe()
    await vm.write('echo next-$((31+3))\r')
    await expect('next-34')
    if (subscribed.includes('next-34')) throw Error('Listener remained subscribed')
    const stats = vm.stats()
    if (!(stats.bytesIn > 0 && stats.bytesOut > 0 && stats.memoryBytes > 0)) throw Error('Missing metrics')
    await vm.stop()
    await vm.stop()
    let rejected = false
    try { await vm.write('x') } catch { rejected = true }
    return [await vm.exited, rejected, stats]
  })
  console.log('Kernel boot, wasm architecture, tty size and stream subscriptions passed', result.pop())
  assert.deepEqual(result, [{kind:'halt',code:0},true])
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  await server.close()
}
