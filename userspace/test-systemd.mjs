// Opt-in distro integration test. The console service is installed only
// into tmpfs for the Ubuntu systemd profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { distroDevice } from '../web/distro.js'
import { bootMachine, entropyDevice, consoleDevice, vsockDevice } from '../web/.lowland/machine/index.ts'

test('Ubuntu runs systemd as PID 1 and serves its local console', { timeout: 600000 }, async t => {
  const asset = file => readFile(new URL('../build/' + file, import.meta.url))
  const initcpio = await asset(process.env.KILN_TEST_INIT || 'init.cpio')
  let reader, sent = false, log = ''
  const ready = Promise.withResolvers()
  const console = consoleDevice(
    new ReadableStream({ start(c) { reader = c } }),
    new WritableStream({ write(data) {
      const text = Buffer.from(data).toString()
      if (process.env.KILN_BOOT_LOG) process.stdout.write(text)
      log += text.replace(/\x1b\[[0-9;]*m/g, '')
      if (!sent && log.includes('kiln# ')) {
        sent = true
        reader.enqueue(Buffer.from('read -r name </proc/1/comm; echo "KILN_PID1=$name"; while ! systemctl is-active --quiet multi-user.target; do /run/busybox sleep 10; done; echo KILN_TARGET_UP\n'))
      }
      if (log.includes('KILN_PID1=systemd') && /\nKILN_TARGET_UP\r?\n/.test(log))
        ready.resolve()
      if (/Kernel panic|KILN_DISK_FAILED/.test(log))
        ready.reject(Error(log.slice(-2000)))
    } }))
  const vm = await bootMachine({cpus:1, maxPages:1536*16, initcpio,
    args:['quiet','kiln.distro=ubuntu','kiln.systemd=1'],
    plugins:[console, entropyDevice(), vsockDevice(), distroDevice(await asset('ubuntu.erofs'))]})
  const stop = () => vm.close()
  t.signal.addEventListener('abort', stop)
  try {
    await Promise.race([ready.promise, vm.closed.then(() => { throw Error(log.slice(-2000)) })])
    assert.match(log,/systemd [0-9]+.*running in system mode/)
  } finally {
    t.signal.removeEventListener('abort', stop)
    stop()
  }
})
