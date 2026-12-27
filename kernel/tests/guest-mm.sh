#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d "$PWD/build/guest-mm-test.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
docker run --rm --network none --entrypoint /bin/bash \
  -v "$PWD/kernel/tests:/src:ro" -v "$tmp:/out" -w /out kiln-kbuild:llvm19 -ec '
    export PATH=/usr/lib/llvm-19/bin:$PATH
    clang --target=wasm32 -nostdlib -ffreestanding -O2 -mbulk-memory -matomics \
      -Wl,--export=_start,--import-memory,--shared-memory,--max-memory=4294967296,--export-table \
      -o check-mm /src/guest-mm.c
    chmod +x check-mm
    echo check-mm | cpio --quiet -o -H newc | gzip -1 >test.cpio.gz
  '
node kernel/tests/guest-mm.mjs "$tmp/test.cpio.gz" "${1:-build/vmlinux.wasm}"
