#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/extra/usr/bin
docker run --rm --platform linux/arm64 --entrypoint bash \
  -v "$PWD/bluetooth:/src:ro" -v "$PWD/build/extra:/dest" \
  kiln-arm64-build:llvm22 -eu -c '
  for app in ble-host ble-test; do
    clang --target=wasm32 -matomics -mbulk-memory -msimd128 -isystem /cross/include -O2 -Wall -Werror \
      -nostdlib -Wl,--import-memory,--shared-memory,--max-memory=4294967296,--export-table \
      /cross/lib/crt1.o "/src/$app.c" /cross/lib/libc.a \
      /usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a -o "/dest/usr/bin/$app"
    chmod 755 "/dest/usr/bin/$app"
  done'
