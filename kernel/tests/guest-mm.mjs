import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

// Exercise the supplied kernel without modifying the browser distribution.
const kernel = pathToFileURL(resolve(process.argv[3])).href
let selected = false
registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '../../public/guest/vmlinux.wasm') return next(specifier, context)
    selected = true
    return {url: kernel, shortCircuit: true}
  }
})
const {bootMachine, consoleDevice, entropyDevice} = await import('../../web/.lowland/machine/index.ts')
const initcpio = Buffer.concat([await readFile('build/init.cpio'), await readFile(process.argv[2])])
let input, output = '', sent = false
const consolePort = consoleDevice(
  new ReadableStream({start(c) { input = c }}),
  new WritableStream({write(bytes) {
    output += Buffer.from(bytes).toString()
    if (!sent && output.includes('kiln# ')) {
      sent = true
      input.enqueue(Buffer.from('/check-mm; exit\n'))
    }
  }})
)
const deadline = setTimeout(() => {
  console.error('Guest MM timeout', output)
  process.exit(124)
}, 30000)
const vm = await bootMachine({
  cpus: 1, maxPages: 384 * 16, args: ['quiet'], initcpio,
  plugins: [consolePort, entropyDevice()]
})
try {
  await vm.closed
  assert.ok(selected, 'Requested kernel was not selected')
  assert.match(output, /^30000000-70000000 rw-p /m, output)
  assert.match(output, /^guest-mm-test PASS$/m, output)
  assert.doesNotMatch(output, /FAILED|Kernel panic|WARNING:|BUG:/, output)
  console.log(output.trim())
} finally {
  clearTimeout(deadline)
  vm.close()
}
