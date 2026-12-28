import test from 'node:test'
import assert from 'node:assert/strict'
import {createKernel} from '../native.mjs'

test('wasm guest launches both static and dynamically linked ARM64 BusyBox', {timeout:60000}, async t=>{
  const vm=await createKernel({tty:false})
  t.after(()=>vm.stop())
  const result=await vm.exec('sh',['-ec',`
    uname -m
    /opt/arm64/bin/busybox uname -m
    /opt/arm64/busybox uname -m
    /opt/arm64/busybox sh -ec 'printf abcd | wc -c; cat /proc/version'
  `])
  assert.equal(result.exitCode,0,result.stderr)
  assert.match(result.stdout,/^wasm\naarch64\naarch64\n\s*4\nLinux version 7\.1\.5-kiln/)
})
for(const distro of ['alpine','debian']){
  test(distro+' runs its ARM64 programs on the Wasm kernel',{timeout:60000},async t=>{
    const vm=await createKernel({tty:false,distro})
    t.after(()=>vm.stop())
    const r=await vm.exec('/bin/sh',['-c','uname -m; cat /etc/os-release; echo value | wc -c; echo diagnostic >&2; exit 33'])
    assert.equal(r.exitCode,33,r.stderr)
    assert.match(r.stdout,/^aarch64\n/)
    assert.ok(r.stdout.includes('ID='+distro+'\n'))
    assert.match(r.stdout,/\n\s*6\n$/)
    assert.match(r.stderr,/diagnostic/)
  })
}

test('ARM64 working set exceeds the page cache and survives fork',{timeout:60000},async t=>{
  const vm=await createKernel({tty:false})
  t.after(()=>vm.stop())
  const maps=await vm.exec('/opt/arm64/busybox',['cat','/proc/self/maps'])
  assert.match(maps.stdout,/30000000-70000000 rw-p/)
  const result=await vm.exec('/opt/arm64/mmcheck')
  assert.equal(result.exitCode,0,result.stderr)
  assert.match(result.stdout,/Changed branch destination and executable remap passed/)
  assert.match(result.stdout,/demand paging, eviction and fork isolation passed/)
})
