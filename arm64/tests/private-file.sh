#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d "$PWD/build/private-file.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
docker run --rm --network none --entrypoint clang \
  -v "$PWD/arm64/tests:/src:ro" -v "$tmp:/out" kiln-arm64-build:llvm22 \
  -Wall -Werror -fuse-ld=lld -O2 -static /src/private-file.c -o /out/probe
cat >"$tmp/probe.mjs" <<'JS'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createKernel,writeGuestFile} from '../../index.mjs'
const vm=await createKernel({tty:false,distro:'debian',mem:768})
try {
  await writeGuestFile(vm,'/tmp/probe',await readFile(process.argv[2]))
  assert.equal((await vm.exec('/bin/chmod',['755','/tmp/probe'])).exitCode,0)
  for(const mode of ['0','1']){
    const env={KILN_PRIVATE_FILE_MAP:mode,KILN_CACHE_MIB:'1'}
    const probe=await vm.exec('/tmp/probe',[],{env})
    assert.equal(probe.exitCode,0,probe.stderr)
    assert.match(probe.stdout,new RegExp('mode='+mode+', COW'))
    console.log(probe.stdout.trim())
    const cmd=await vm.exec('/bin/sh',['-ec','grep -q debian /etc/os-release; uname -m'],{env})
    assert.equal(cmd.exitCode,0,cmd.stderr)
    assert.equal(cmd.stdout.trim(),'aarch64')
  }
  if(process.env.BENCH==='1'){
    const sparseMs={0:[],1:[]}
    let ref
    for(const mode of ['0','1','1','0']){
      const env={KILN_PRIVATE_FILE_MAP:mode,KILN_CACHE_MIB:'32',KILN_JIT_CACHE:'desktop'}
      const start=performance.now()
      const r=await vm.exec('/tmp/probe',['sparse'],{env})
      sparseMs[mode].push(Math.round(performance.now()-start))
      assert.equal(r.exitCode,0,r.stderr)
      ref??=r.stdout
      assert.equal(r.stdout,ref)
      assert.match(r.stdout,/^sparse /)
    }
    console.log(JSON.stringify({workload:ref.trim(),sparseMs}))
  }
} finally {await vm.stop()}
JS
node "$tmp/probe.mjs" "$tmp/probe"
