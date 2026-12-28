#!/bin/bash
# Standalone glibc regression. Keep the static test program out of the image.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d "$PWD/build/setxid.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
docker run --rm --platform linux/arm64 --network none --entrypoint clang \
  -v "$PWD/arm64/tests:/src:ro" -v "$tmp:/out" kiln-arm64-build:llvm22 \
  -fuse-ld=lld -O2 -static -pthread /src/setxid.c -o /out/setxid
cat >"$tmp/check.mjs" <<'JS'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { createKernel, writeGuestFile } from '../../index.mjs'
const vm = await createKernel({tty:false, cpus:2})
try {
  await writeGuestFile(vm, '/tmp/setxid', await readFile(process.argv[2]))
  const r = await vm.exec('/bin/sh',['-ec','chmod 755 /tmp/setxid; exec /tmp/setxid'])
  assert.equal(r.exitCode, 0, r.stderr)
  assert.match(r.stdout, /updated both threads/)
  console.log(r.stdout.trim())
} finally { await vm.stop() }
JS
node "$tmp/check.mjs" "$tmp/setxid"
