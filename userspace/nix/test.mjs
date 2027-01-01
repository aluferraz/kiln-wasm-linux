import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import test from 'node:test'
import {createKernel} from '../../native.mjs'

const dir = fileURLToPath(new URL('../../build/nix/', import.meta.url))
const image = join(dir, 'packages.erofs')
const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))

async function shell(guest, script) {
  const result = await guest.exec('/bin/sh', ['-ec', script], {timeout: 30000})
  assert.equal(result.exitCode, 0, result.stderr + result.stdout)
  return result.stdout
}

test('Two Kiln guests share one immutable Nix closure across different disk layouts',
  {timeout: 180000}, async t => {
    const tmp = await mkdtemp(join(dir, 'test-'))
    const data = join(tmp, 'disk.img')
    const options = {distro: 'kiln-agent', tty: false}
    let first, second, reboot
    t.after(async () => {
      await Promise.all([first?.stop(), second?.stop(), reboot?.stop()])
      await rm(tmp, {recursive: true, force: true})
    })
    first = await createKernel({...options, nix: true})
    second = await createKernel({...options, nix: image, data})
    await shell(second, 'echo 73 >/root/private-value; sync')
    await Promise.all([first, second].map(async (guest, index) => {
      const output = await shell(guest, `
        grep ' /nix erofs ro,' /proc/mounts
        command -v hello
        command -v jq
        hello
        /nix/bin/jq --version
        /nix/bin/jq -r '.roots.hello, .roots.jq, (.closure | length)' /nix/manifest.json
        if touch /nix/store/write-test 2>&1; then exit 1; fi
      `)
      const [mount, ...lines] = output.trim().split('\n')
      assert.ok(mount.startsWith(index ? '/dev/vdc ' : '/dev/vdb '), mount)
      assert.match(lines.pop(), /Read-only file system/)
      assert.deepEqual(lines, ['/nix/bin/hello', '/nix/bin/jq', 'Hello, world!', 'jq-1.8.1',
        manifest.roots.hello, manifest.roots.jq, String(manifest.closure.length)])
      t.diagnostic(output)
    }))
    await shell(first, 'test ! -e /root/private-value')
    await second.stop()
    second = undefined
    reboot = await createKernel({...options, data})
    assert.equal(await shell(reboot, 'test ! -e /nix/bin/hello; cat /root/private-value'), '73\n')
  })
