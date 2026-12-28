#!/bin/bash
set -eu
cd /work
export PATH=/usr/lib/llvm-22/bin:$PATH
export CC=clang AR=llvm-ar CFLAGS="--target=wasm32 -matomics -mbulk-memory -msimd128 -O2 -isystem /cross/include"
if [ ! -f core/build/libarm64.a ] || [ "${REBUILD:-0}" = 1 ]; then sh core/build.sh; fi
clang $CFLAGS -Icore -Icore/build/src/core -Wall -Wextra -Wno-unused-parameter -nostdlib \
  -Wl,--import-memory,--shared-memory,--max-memory=4294967296,--export-table,--growable-table,-z,stack-size=4194304 \
  -Wl,--table-base=2,--undefined=lower /cross/lib/crt1.o jit.c threads.c signals.c descriptors.c pages.c loader.c abi.c process.c system.c socket.c vector.c core/build/libarm64.a /cross/lib/libc.a \
  /usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a -o a64.wasm
clang --target=aarch64-linux-gnu -static -nostdlib -fuse-ld=lld -fno-stack-protector -O2 tests/guest.c -o core/build/mmcheck
clang $CFLAGS -nostdlib -Wl,--import-memory,--shared-memory,--max-memory=4294967296,--export-table \
  /cross/lib/crt1.o webgpu.c /cross/lib/libc.a \
  /usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a -o core/build/webgpu
clang --target=aarch64-linux-gnu -static -nostdlib -fuse-ld=lld -fno-stack-protector -O2 tests/hot.c -o core/build/hot
