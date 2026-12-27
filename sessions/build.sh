#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/extra/usr/bin
docker run --rm -v "$PWD/sessions:/src:ro" -v "$PWD/build/extra/usr/bin:/out" --entrypoint bash kiln-arm64-build:llvm22 -ec '
  clang --target=wasm32 -matomics -mbulk-memory -msimd128 -O2 -isystem /cross/include -nostdlib \
    -Wl,--import-memory,--shared-memory,--max-memory=4294967296,--export-table,--table-base=2 \
    /cross/lib/crt1.o /src/agent.c /cross/lib/libc.a /usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a -o /out/sessiond
  chmod 755 /out/sessiond'
