import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { bootMachine, consoleDevice, entropyDevice } from '../web/.lowland/machine/index.ts'
import { displayDevice } from '../web/display.js'

test('virtio-gpu presents writes to the Linux framebuffer across page boundaries', { timeout: 45000 }, async t => {
  let input, sent = false, output = ''
  const frames = []
  const display = displayDevice(({ width, height, rgba }) => {
    frames.push({ width, height, pixels: [...rgba.subarray(4092, 4100)] })
  })
  const consolePort = consoleDevice(
    new ReadableStream({ start(c) { input = c } }),
    new WritableStream({
      write(bytes) {
        output += Buffer.from(bytes).toString()
        if (sent || !output.includes('kiln# ')) return
        sent = true
        const command = [
          'cat /sys/class/graphics/fb0/name',
          'cat /sys/class/graphics/fb0/virtual_size',
          "printf '\\001\\002\\003\\000\\004\\005\\006\\000' | dd of=/dev/fb0 bs=4 seek=1023 conv=notrunc",
          'sleep 0.3',
          'exit'
        ]
        input.enqueue(Buffer.from(command.join('\n') + '\n'))
      }
    })
  )
  const machine = await bootMachine({
    cpus: 1, maxPages: 4096, args: ['quiet'],
    plugins: [consolePort, entropyDevice(), display],
    initcpio: readFile(new URL('../build/init.cpio', import.meta.url))
  })
  t.after(() => machine.close())
  t.signal.addEventListener('abort', () => machine.close())
  await machine.closed
  assert.match(output, /virtio_gpudrmfb/)
  assert.match(output, /800,600/)
  assert.deepEqual(frames.at(-1), { width: 800, height: 600, pixels: [3, 2, 1, 255, 6, 5, 4, 255] })
})
