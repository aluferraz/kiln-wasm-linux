// Exercise the actual Rust MCP server solely through Kiln's guest stdin/stdout.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = join(root, 'build', 'qwen')
const proof = randomBytes(8).toString('hex')
const marker = '/tmp/kiln-qwen-' + proof
const call = (id, name, args = {}) => ({
  id, method: 'tools/call', params: { name, arguments: { scope: 'desktop', ...args } }
})
const input = [
  { id: 1, method: 'initialize', params: {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kiln-test', version: '1.0.0' }
  } },
  { method: 'notifications/initialized' },
  call(2, 'get_screenshot'),
  call(3, 'type_text', { text: 'echo ' + proof + ' > ' + marker }),
  call(4, 'press_key', { key: 'Return' }),
  call(5, 'get_screenshot'),
  // Click the Kiln panel's "+ Terminal" button on the standard 1024x640 desktop.
  call(6, 'click', { x: 350, y: 22 })
].map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n'

// Count real xterm processes independently of the driver's delivery reports.
const command = `
set -eu
terminals() { set -- $(/run/busybox pidof xterm || :); echo "$#"; }
for i in $(/run/busybox seq 1 200); do
    [ "$(terminals)" -ge 1 ] && break
    /run/busybox sleep .1
done
before=$(terminals)
test "$before" -ge 1
/qwen/qwen mcp --direct
for i in $(/run/busybox seq 1 100); do
    [ -f ${marker} ] && [ "$(terminals)" -gt "$before" ] && break
    /run/busybox sleep .1
done
echo "xterm $before $(terminals)"
/run/busybox cat ${marker}`
const start = performance.now()
const run = spawnSync(process.execPath, [
  'cli.mjs', '--distro', 'kiln-desktop', '--no-net', '--mem', '1536',
  '--mount', join(dir, 'guest') + ':/qwen:ro', '--timeout', '180', '--input', input, '--run', command
], { cwd: root, encoding: 'utf8', timeout: 200000, maxBuffer: 8 * 1024 * 1024 })
const elapsed = Math.round(performance.now() - start)
if (run.error) throw run.error
if (run.stderr) process.stderr.write(run.stderr)
writeFileSync(join(dir, 'test.log'), run.stdout + run.stderr)
const responses = new Map()
const messages = run.stdout.trim().split(/\r?\n/)
for (const line of messages.filter(value => value.startsWith('{'))) {
  const { id, result, error } = JSON.parse(line)
  assert(!error, JSON.stringify(error))
  assert(!result?.isError, JSON.stringify(result?.structuredContent))
  assert(!responses.has(id), 'duplicate response ' + id)
  responses.set(id, result)
}
assert.equal(run.status, 0, 'Kiln exited unsuccessfully, inspect build/qwen/test.log')
assert.equal(responses.get(1)?.serverInfo?.version, '0.33.3')
for (const id of [3, 4, 6]) assert.equal(responses.get(id)?.structuredContent?.sent, true, 'delivery ' + id)
for (const [id, label] of [[2, 'before'], [5, 'after']]) {
  const image = responses.get(id)?.content.find(item => item.type === 'image')
  assert.equal(image?.mimeType, 'image/png')
  const bytes = Buffer.from(image.data, 'base64')
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(bytes.readUInt32BE(16), 1024)
  assert.equal(bytes.readUInt32BE(20), 640)
  writeFileSync(join(dir, label + '.png'), bytes)
}
assert(messages.includes(proof), 'xterm did not execute the typed proof')
const counts = messages.find(line => line.startsWith('xterm '))?.split(' ').slice(1).map(Number)
assert(counts && counts[0] === 1 && counts[1] === 2, 'panel click failed to open a new xterm: ' + counts)
const summary = { driver: responses.get(1).serverInfo, ms: elapsed, proof, terminals: counts }
writeFileSync(join(dir, 'test.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(summary)
