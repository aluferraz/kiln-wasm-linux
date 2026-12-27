import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createKernel } from '../native.mjs'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'kiln-share-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const source = join(dir,'source tree')
  const out = join(dir,'output')
  const secret = join(dir,'outside')
  await mkdir(source)
  await mkdir(out)
  await writeFile(secret,'private')
  await writeFile(join(source,'file'),'shared')
  await symlink(secret,join(out,'symlink'))
  await link(secret,join(out,'hardlink'))
  return {dir,source,out,secret}
}

test('virtiofs read/write, host-side read-only enforcement and containment', async t => {
  const {source,out,secret} = await fixture(t)
  const r = spawnSync(process.execPath, ['native-cli.mjs','--distro','none',
    '--mount',source + ':/src tree:ro','--mount',out + ':/work','--cwd','/work','--run',`
      cat "/src tree/file" > result || exit 2
      echo ' works' >> result || exit 3
      mount -t virtiofs -o rw kiln0 /mnt || exit 4
      mount -o remount,rw /mnt || exit 10
      grep -q 'kiln0 /mnt virtiofs rw' /proc/mounts || exit 11
      if echo overwrite > /mnt/file; then exit 5; fi
      if touch "/src tree/create"; then exit 6; fi
      if cat symlink || cat hardlink; then exit 7; fi
      if echo overwrite > hardlink; then exit 8; fi
      if ln -s /etc/passwd newlink; then exit 9; fi
      cat result
    `],{cwd:new URL('../',import.meta.url), encoding:'utf8', timeout:60000})
  assert.ifError(r.error)
  assert.equal(r.status,0,r.stderr)
  assert.equal(r.stdout,'shared works\n')
  assert.equal(await readFile(join(out,'result'),'utf8'),'shared works\n')
  assert.equal(await readFile(join(source,'file'),'utf8'),'shared')
  assert.equal(await readFile(secret,'utf8'),'private')
})

test('invalid, overlapping and reserved shares fail before boot', async t => {
  const {source,out,dir,secret} = await fixture(t)
  for (const mounts of [
    ['relative:/dst'], ['/:/dst'], [source+':/proc/guest'], [source+':/a/../dst'],
    [source+':/dst:rw'],[secret+':/guest'],[source+':/dst',out+':/dst/sub'],
    [dir+':/first',out+':/second'], [source+':/dst\nquiet'],
  ]) await assert.rejects(createKernel({mounts}),/mount|directory/i)
  await assert.rejects(createKernel({mounts:[dir+':/dst'],data:join(dir,'disk.img')}),/outside mounted/)
})
