import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { MemoryFs, createKernel } from '../index.mjs'

test('memory tree isolates byte storage and rejects invalid paths and cycles', () => {
  const data = Buffer.from([0, 1, 255])
  const fs = new MemoryFs({ 'a/b/c': data, other: { hello: 'こんにちは' } })
  data.fill(1)
  fs.readFile('/a/b/c').fill(2)
  assert.deepEqual(fs.readFile('/a/b/c'), Buffer.from([0, 1, 255]))
  assert.equal(fs.readText('/other/hello'), 'こんにちは')
  assert.throws(() => fs.rename('/a', '/a/b/a'), /EINVAL/)
  assert.throws(() => fs.writeText('/a/../../etc/passwd', 'bad'), /EINVAL/)
  assert.throws(() => fs.unlink('/a/b'), /EISDIR/)
  assert.throws(() => fs.rmdir('/a/b'), /ENOTEMPTY/)
  fs.rename('/a/b/c', '/c')
  fs.rmdir('/a/b')
  assert.deepEqual(fs.readdir('/a'), [])
})

test('boot 9P mappings preserve interactive hvc0 and support independent SDK commands', { timeout: 65000 }, async t => {
  const input = randomBytes(196608)
  const fs = new MemoryFs({ msg: 'abc', bytes: input })
  const events = []
  const unsubscribe = fs.onChange(event => events.push(event))
  let transcript = ''
  const vm = await createKernel({
    mounts: { '/mnt/a': fs, '/mnt/b': { 'msg.txt': 'sample' } },
    onOutput: b => { transcript += b.toString() },
  })
  t.after(() => vm.stop())
  const result = await vm.exec('/bin/sh', ['-ec', `
    grep -q ' /mnt/a 9p ' /proc/mounts
    cat /mnt/a/msg /mnt/b/msg.txt
    mkdir /mnt/a/nested
    cp /mnt/a/bytes /mnt/a/tmp
    mv /mnt/a/tmp /mnt/a/nested/out
    printf guest > /mnt/a/result
    rm /mnt/a/bytes
  `])
  assert.equal(result.exitCode, 0, result.stderr)
  assert.equal(result.stdout, 'abcsample')
  assert.deepEqual(fs.readFile('/nested/out'), input)
  assert.equal(fs.readText('/result'), 'guest')
  assert.ok(events.some(e => e.type === 'write' && e.path === '/result'))
  assert.ok(events.some(e => e.type === 'rename' && e.path === '/nested/out'))
  assert.ok(events.some(e => e.type === 'unlink' && e.path === '/bytes'))
  unsubscribe()
  const count = events.length
  fs.writeText('/msg', 'xyz')
  assert.equal((await vm.exec('cat', ['/mnt/a/msg'])).stdout, 'xyz')
  assert.equal(events.length, count)
  await vm.write('echo console-$((7*6))\n')
  for (let i = 0; i < 100 && !transcript.includes('console-42'); i++) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.match(transcript, /console-42/)
  assert.doesNotMatch(transcript, /KILN_CHANNEL|abcsample|kmem0/)
})

test('runtime mount, read-only server enforcement, channel reuse and path checks', { timeout: 60000 }, async t => {
  const vm = await createKernel({ tty: false })
  t.after(() => vm.stop())
  const fs = new MemoryFs({ 'msg.txt': 'private' })
  const ro = await vm.mount('/work area', fs, { readOnly: true })
  await assert.rejects(vm.mount('/work area/sub', {}), /overlap/)
  await assert.rejects(vm.mount('/sys/private', {}), /Invalid guest mount/)
  await assert.rejects(vm.mount('/mnt/../etc', {}), /Invalid guest mount/)
  const result = await vm.exec('/bin/sh', ['-ec', `
    cat '/work area/msg.txt'
    mount -o remount,rw '/work area'
    if echo overwrite >'/work area/msg.txt'; then exit 2; fi
    if touch '/work area/new'; then exit 3; fi
  `])
  assert.equal(result.exitCode, 0, result.stderr)
  assert.equal(result.stdout, 'private')
  assert.equal(fs.readText('/msg.txt'), 'private')
  await Promise.all([ro.unmount(), ro.unmount()])
  assert.notEqual((await vm.exec('cat', ['/work area/msg.txt'])).exitCode, 0)
  const work = await vm.mount('/work area', fs)
  assert.equal((await vm.exec('/bin/sh', ['-ec', "echo OK >> '/work area/msg.txt'"])).exitCode, 0)
  assert.equal(fs.readText('/msg.txt'), 'privateOK\n')
  await work.unmount()
  await vm.exec('ln', ['-s', '/tmp', '/mnt/symlink'])
  await assert.rejects(vm.mount('/mnt/symlink/share', {}), /9P mount failed/)
})
