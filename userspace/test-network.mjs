// Explicit live test. The normal offline suite never needs the package origin.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { bootMachine, consoleDevice, entropyDevice } from '../web/.lowland/machine/index.ts'
import { packageNetwork } from '../web/network.js'

test('Linux verifies the package index and installs patch through the restricted adapter', { timeout: 45000 }, async t => {
  const network = packageNetwork()
  t.after(() => network.close())
  const transcript = []
  const commands = [
    'apk update && apk add patch && patch --version',
    "curl -so /dev/null -w 'external=%{http_code}\\n' http://example.org/",
    "curl -so /dev/null -w 'post=%{http_code}\\n' -X POST http://assets.low.land/apk/wasm32/Packages.adb",
    "curl -so /dev/null -w 'path=%{http_code}\\n' http://assets.low.land/other",
    'exit'
  ]
  let input, ready = false
  const consolePort = consoleDevice(
    new ReadableStream({ start(controller) { input = controller } }),
    new WritableStream({ write(bytes) {
      transcript.push(Buffer.from(bytes))
      if (!ready && Buffer.concat(transcript).includes('kiln# ')) {
        ready = true
        input.enqueue(Buffer.from(commands.join('\n') + '\n'))
      }
    } })
  )
  const machine = await bootMachine({
    cpus: 1, args: ['quiet'],
    initcpio: readFile(new URL('../build/init.cpio', import.meta.url)),
    plugins: [consolePort, entropyDevice(), network.plugin]
  })
  t.after(() => machine.close())
  t.signal.addEventListener('abort', () => machine.close())
  await machine.closed
  const output = Buffer.concat(transcript).toString()
  assert.match(output, /Installing patch /)
  assert.match(output, /GNU patch \d/)
  assert.doesNotMatch(output, /RTNETLINK|UNTRUSTED/)
  for (const label of ['external', 'post', 'path']) assert.ok(output.includes(label + '=403'), output)
})
