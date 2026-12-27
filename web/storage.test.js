import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {createServer} from 'vite'

// Serve only the SDK on a fresh origin so the UI cannot take the disk lock.
const server = await createServer({appType:'custom', server:{host:'127.0.0.1', port:0, hmr:false}})
server.middlewares.use('/storage-test.html', (_, res) => {
  res.setHeader('Content-Type', 'text/html')
  res.setHeader('Cross-Origin-Opener-Policy','same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp')
  res.end('<!doctype html><title>Disk test</title><link rel="icon" href="data:,">')
})
let browser
try {
  await server.listen()
  browser = await chromium.launch(existsSync('/Applications/Google Chrome.app') ? {channel:'chrome'} : {})
  const context = await browser.newContext()
  const errors = []
  async function tab() {
    const p = await context.newPage()
    if (process.env.KILN_TEST_INIT) await p.route('**/guest/init.cpio', route =>
      route.fulfill({path:process.env.KILN_TEST_INIT, contentType:'application/octet-stream'}))
    p.on('requestfailed', r => console.error(r.url(),r.failure()))
    p.on('console', m => { if (m.type() === 'error') console.error(m.text()) })
    p.on('pageerror', e => errors.push(e.message))
    await p.goto(server.resolvedUrls.local[0] + 'storage-test.html')
    await p.evaluate(async () => {
      window.disk = await import('./storage.js')
      window.sdk = await import('./kernel.js')
      window.start = async (storage = 'persistent') => {
        const decoder = new TextDecoder()
        window.log = ''
        try {
          window.vm = await sdk.createKernel({
            storage,
            timeout:15000,
            onOutput: bytes => { window.log += decoder.decode(bytes, {stream:true}) },
          })
        } catch (error) {
          throw Error(error.message + '\n' + window.log.slice(-1300))
        }
      }
      window.command = async (cmd, expected) => {
        window.log = ''
        await vm.write(cmd + '\r')
        for (let i = 0; i < 200; i++) {
          if (window.log.includes(expected) && window.log.endsWith('kiln# ')) return
          await new Promise(resolve => setTimeout(resolve, 50))
        }
        throw Error('Expected ' + expected + ' in ' + window.log)
      }
    })
    return p
  }
  const a = await tab()
  const b = await tab()
  await a.evaluate(async () => {
    const raw = await disk.openDisk('persistent')
    const n = await raw.writev(16383, [Uint8Array.of(3,4), Uint8Array.of(5,6)])
    if (n !== 4) throw Error('Short write')
    await raw.close()
  })
  await assert.rejects(b.evaluate(() => sdk.importDisk(new Uint8Array(10))), /128 MiB/)
  await assert.rejects(b.evaluate(() => sdk.importDisk(new Uint8Array(disk.diskSize))), /ext4/)
  assert.deepEqual(await b.evaluate(async () => [...(await sdk.exportDisk()).slice(16383,16387)]), [3,4,5,6])
  await b.evaluate(() => sdk.resetDisk())
  console.log('Raw cross-page writes and invalid import rejection passed')
  await a.evaluate(() => start())
  await assert.rejects(b.evaluate(() => start()), /already in use/)
  await assert.rejects(b.evaluate(() => sdk.resetDisk()), /already in use/)
  await a.evaluate(async () => {
    await command('echo 49 > /root/n; echo 1 > /home/n; echo 2 > /data/n; sync; echo done-$((2+2))','done-4')
    await vm.sync()
    window.backup = await vm.exportDisk()
    await vm.stop()
  })
  await b.evaluate(async () => {
    await start()
    await command('echo sum-$(( $(cat /root/n) + $(cat /home/n) + $(cat /data/n) ))','sum-52')
    await command('echo 71 > /root/n; sync; echo wrote-$(cat /root/n)','wrote-71')
    await vm.sync()
  })
  await b.close() // Simulate closing the document without calling vm.stop().
  await a.evaluate(async () => {
    await start()
    await command('echo recovered-$(cat /root/n)','recovered-71')
    await vm.stop()
    await sdk.resetDisk()
    await start()
    await command('test -e /root/n || echo fresh-$((1+2))','fresh-3')
    await vm.stop()
    await sdk.importDisk(backup)
    await start()
    await command('echo restored-$(cat /root/n)','restored-49')
    await vm.stop()
    await start('memory')
    await command('test -e /root/n || echo memory-$((2+3))','memory-5')
    await vm.stop()
  })
  assert.deepEqual(errors, [])
  console.log('Persistent mounts, lock, reopen, tab loss after sync, reset, restore and RAM disk passed')
} finally {
  await browser?.close()
  await server.close()
}
