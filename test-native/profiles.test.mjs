import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createKernel } from '../native.mjs'

function cli(...args) {
  const r = spawnSync(process.execPath, ['native-cli.mjs', '--distro', 'none', ...args], {
    cwd: new URL('../', import.meta.url), timeout: 90000, encoding: 'utf8',
  })
  assert.ifError(r.error)
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}

test('profile and CPU limits fail before boot', async () => {
  for (const options of [{cpus:0}, {cpus:9}, {profile:'unknown'}, {mem:255}, {profile:'dev',mem:1023}]) {
    await assert.rejects(createKernel(options), /Expected/)
  }
})

test('two online CPUs and optional package adapter', () => {
  const output = cli('--cpus','2','--profile','base','--packages','--run',
    'cat /sys/devices/system/cpu/online; ip -4 addr show dev eth0')
  assert.match(output, /^0-1\n/)
  assert.match(output, /192\.0\.2\.2\/24/)
})

test('developer image includes Python', {
  skip: !existsSync(new URL('../build/dev.cpio',import.meta.url)),
}, () => {
  assert.match(cli('--profile','dev','--no-net','--run','python3 --version'), /^Python 3\./)
})

test('raw ext4 disk survives reopening and rejects conflicting access', async t => {
  const dir = await mkdtemp(join(tmpdir(),'kiln-test-'))
  t.after(() => rm(dir,{force:true,recursive:true}))
  const data = join(dir,'disk.img')
  const vm = await createKernel({tty:false,data,distro:'none'})
  try {
    assert.equal(vm.stats().diskBytes, 128 * 1024 * 1024)
    await assert.rejects(createKernel({data,distro:'none'}), /locked/)
    const r = await vm.exec('/bin/sh',['-ec','echo root > /root/example; echo home > /home/example; echo overlay > /etc/example'])
    assert.equal(r.exitCode,0,r.stderr)
    await vm.sync()
  } finally { await vm.stop() }
  assert.equal((await stat(data)).size,128 * 1024 * 1024)
  assert.equal(cli('--data',data,'--run','cat /root/example /home/example /etc/example'),'root\nhome\noverlay\n')
  assert.ok(!existsSync(data + '.lock'))
  const invalid = join(dir,'invalid.img')
  await writeFile(invalid, 'unchanged')
  await assert.rejects(createKernel({data:invalid,distro:'none'}), /128 MiB/)
  assert.equal(await readFile(invalid,'utf8'),'unchanged')
  assert.ok(!existsSync(invalid + '.lock'))
})
