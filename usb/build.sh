#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build/extra/usr/bin
docker run --rm --network none --entrypoint clang \
  -v "$PWD/usb:/usb:ro" -v "$PWD/build/extra/usr/bin:/out" \
  kiln-arm64-build:llvm22 --target=wasm32 -matomics -mbulk-memory -msimd128 \
  -O2 -isystem /cross/include -nostdlib -Wall -Wextra -Werror \
  -Wl,--import-memory,--shared-memory,--max-memory=4294967296,--export-table \
  /cross/lib/crt1.o /usb/guest.c /cross/lib/libc.a \
  /usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a \
  -o /out/kiln-usb
chmod 755 build/extra/usr/bin/kiln-usb
