import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { blockDevice, bootMachine, consoleDevice, entropyDevice } from '../web/.lowland/machine/index.ts'

const asset = name => readFile(new URL('../build/' + name, import.meta.url))

function disk(bytes, writable = false) {
  return blockDevice({
    capacity: bytes.length,
    read(offset, target) {
      target.set(bytes.subarray(offset, offset + target.length))
      return target.length
    },
    write: writable ? (offset, source) => {
      bytes.set(source, offset)
      return source.length
    } : undefined
  })
}

for (const distro of ['alpine', 'debian']) {
  test(distro + ' ARM64 shell and persistent root', { timeout: 90000 }, async t => {
    const image = await asset(distro + '.erofs')
    const data = gunzipSync(await asset('data.img.gz'))
    const initcpio = await asset(process.env.KILN_TEST_INIT || 'init.cpio')
    async function run(command, persistent) {
      let input, output = '', sent = false
      const port = consoleDevice(
        new ReadableStream({ start(controller) { input = controller } }),
        new WritableStream({ write(bytes) {
          output += Buffer.from(bytes).toString()
          if (!sent && output.includes('kiln# ')) {
            sent = true
            input.enqueue(Buffer.from(command + '; exit\n'))
          }
        } })
      )
      const plugins = [port, entropyDevice()]
      const args = ['quiet', 'kiln.distro=' + distro]
      if (persistent) {
        plugins.push(disk(data, true))
        args.push('kiln.persistent=1')
      }
      plugins.push(disk(image))
      const vm = await bootMachine({ cpus: 1, args, plugins, initcpio })
      const stop = () => vm.close()
      t.signal.addEventListener('abort', stop)
      try {
        await vm.closed
      } finally {
        t.signal.removeEventListener('abort', stop)
        stop()
      }
      assert.ok(sent, output)
      return output.replaceAll('\r', '')
    }
    const info = await run('cat /etc/os-release; uname -m', false)
    assert.ok(info.includes('\nID=' + distro + '\n'), info)
    assert.ok(info.includes('\naarch64\n'), info)
    await run('echo saved >/root/example; sync', true)
    assert.match(await run('cat /root/example', true), /\nsaved\n/)
  })
}
