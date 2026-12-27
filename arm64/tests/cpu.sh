#!/bin/sh
# Freestanding wasm32 CPU smoke test. Needs LLVM, wasm-ld, and Node.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -R core/*.c core/*.h core/build.sh core/private "$tmp/"
cp core/test/smoke.c "$tmp/"
if [ -d core/build ]; then
    mkdir "$tmp/build"
    for a in core/build/arm64emu-user-*.tar.gz; do
        if [ -f "$a" ]; then cp "$a" "$tmp/build/"; fi
    done
fi
cd "$tmp"
export CC="${WASM_CC:-clang}" AR="${WASM_AR:-llvm-ar}"
export CFLAGS="--target=wasm32 -ffreestanding -O2 -mbulk-memory -matomics -msimd128"
sh build.sh
$CC $CFLAGS -Iprivate -I. -Ibuild/src/core -c smoke.c -o smoke.o
"${WASM_LD:-wasm-ld}" --no-entry --export=main smoke.o build/libarm64.a -o smoke.wasm
node -e '
const bytes = require("node:fs").readFileSync("smoke.wasm");
const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
const status = instance.exports.main();
if (status) throw new Error("ARM64 CPU smoke failed at check " + status);
console.log("ARM64 Wasm CPU passed");
'
