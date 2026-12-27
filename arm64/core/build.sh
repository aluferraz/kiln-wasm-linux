#!/bin/sh
set -eu
cd "$(dirname "$0")"
rev=90fe88ca71794d29eecddc4b8925d68b79a2c342
sha=366021212b4f68b34e724092f1b1f7f14d7ee88ed1f9a74471779e693050d7e7
archive=build/arm64emu-user-$rev.tar.gz
mkdir -p build
if [ ! -f "$archive" ]; then
    url=https://codeload.github.com/sylirre/arm64emu-user/tar.gz/$rev
    if command -v curl >/dev/null; then
        curl -fsSL --retry 3 "$url" -o "$archive.tmp"
    else
        wget -O "$archive.tmp" "$url"
    fi
    mv "$archive.tmp" "$archive"
fi
if command -v sha256sum >/dev/null; then
    echo "$sha  $archive" | sha256sum -c -
else
    echo "$sha  $archive" | shasum -a 256 -c -
fi
tar -xzf "$archive" -C build --strip-components=1 "arm64emu-user-$rev/src/core"
src=build/src/core
# Keep upstream license, reset and condition utilities. Drop the fetch loop,
# file-based profiling and per-instruction diagnostics from the Wasm build.
{
    echo '/* Modified for Wasm: removed diagnostic and profiling code. */'
    sed -n '1,26p;120,154p' "$src/cpu.c" | sed '/step_debug/d; /stdlib.h/d'
} > build/cpu.c
python3 lower.py
if [ -z "${AR:-}" ]; then
    if command -v llvm-ar >/dev/null; then AR=llvm-ar; else AR=ar; fi
fi
for unit in build/cpu.c build/integer.c "$src/sysreg.c" build/vector.c bridge.c multiply.c; do
    obj=build/$(basename "$unit" .c).o
    ${CC:-clang} -Iprivate -I. -I"$src" ${CFLAGS:-} -U__SIZEOF_INT128__ \
        -DA64_FMA_DERIVE_FORCE -fno-math-errno -c "$unit" -o "$obj"
done
rm -f build/libarm64.a
$AR rcs build/libarm64.a build/cpu.o build/integer.o build/sysreg.o build/vector.o build/bridge.o build/multiply.o
