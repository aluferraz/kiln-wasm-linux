import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { get } from 'node:http'
import { buffer } from 'node:stream/consumers'
import { gzipSync, gunzipSync } from 'node:zlib'

test('guest image negotiates gzip without changing the decoded bytes', { timeout: 10000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-compression-'))
  const image = join(dir, 'web/dist/guest/chiaki.erofs')
  const raw = Buffer.from('guest image'.repeat(512))
  const gzip = gzipSync(raw)
  await mkdir(join(dir, 'web/dist/guest'), { recursive: true })
  await copyFile(new URL('../serve.mjs', import.meta.url), join(dir, 'serve.mjs'))
  await writeFile(image, raw)
  await writeFile(image + '.gz', gzip)
  const server = spawn(process.execPath, ['serve.mjs'], {
    cwd: dir, env: { PORT: '0', KILN_HOST: 'test.local' }, stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'exit')
      server.kill()
      await closed
    }
    await rm(dir, { recursive: true, force: true })
  })
  const [ready] = await once(server.stdout, 'data')
  const url = ready.toString().trim().split(' ').pop() + '/guest/chiaki.erofs?version=1'
  async function check(accept, encoding, method = 'GET') {
    const headers = { host: 'test.local' }
    if (accept !== undefined) headers['accept-encoding'] = accept
    const [res] = await once(get(url, { headers, method, agent: false }), 'response')
    const body = await buffer(res)
    assert.equal(res.headers.vary, 'Accept-Encoding')
    assert.equal(res.statusCode, encoding === null ? 406 : 200, accept)
    if (encoding === null) return
    assert.equal(res.headers['content-encoding'], encoding, accept)
    assert.equal(res.headers['content-type'], 'application/octet-stream')
    assert.equal(Number(res.headers['content-length']), encoding ? gzip.length : raw.length)
    if (method === 'HEAD') assert.equal(body.length, 0)
    else assert.deepEqual(encoding ? gunzipSync(body) : body, raw)
  }
  await check('br, GZip, deflate', 'gzip')
  await check('gzip', 'gzip', 'HEAD')
  await check('*;q=0.5', 'gzip')
  await check('gzip;q=0.8, identity;q=0.5', 'gzip')
  for (const accept of [undefined, '', 'br', 'gzip;q=0, *', 'identity;q=1, gzip;q=0.3'])
    await check(accept, undefined)
  await check('*;q=0', null)
  await utimes(image + '.gz', 1, 1)
  await check('gzip', undefined)
  await rm(image + '.gz')
  await check('gzip', undefined)
  await check('gzip, identity;q=0', null)
  await symlink(join(dir, 'serve.mjs'), image + '.gz')
  await check('gzip', undefined)
})
