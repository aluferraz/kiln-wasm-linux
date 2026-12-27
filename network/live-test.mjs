// Explicit public Internet tests. All package operations use ephemeral disks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKernel } from '../native.mjs'

for (const distro of (process.env.KILN_DISTROS || 'none,alpine,debian,ubuntu').split(',')) {
  test('live IPv4 on ' + distro, { timeout: 90000 }, async t => {
    const vm = await createKernel({ tty: false, network: true, distro })
    t.after(() => vm.stop())
    t.signal.addEventListener('abort', () => vm.stop())
    const run = async script => {
      const response = await vm.exec('/bin/sh', ['-ec', script])
      assert.equal(response.exitCode, 0, response.stderr)
      return response.stdout
    }
    assert.match(await run('cat /proc/net/pnp'), /#PROTO: DHCP/)
    const curl = distro === 'none' ? '/bin/curl' : '/run/curl'
    assert.match(await run(curl + ' -fsS --max-time 25 https://example.com/'), /Example Domain/)
    if (distro === 'none') {
      assert.match(await run('nslookup -type=A example.com 1.1.1.1'), /example\.com/)
    } else if (distro === 'alpine') {
      assert.match(await run('nslookup -type=A example.com'), /example\.com/)
    } else {
      assert.match(await run('getent ahostsv4 example.com'), /STREAM/)
    }
  })
}
