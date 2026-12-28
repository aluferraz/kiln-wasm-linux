#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
commit=2dc59bc784d3e6fbc11ae085bd62d301e9d44a94
hash=3c0ee3657f71b5cb8e0d95f2061965dd57fb633b6f1855428e5c233b1056df1c
if ! echo "$hash  build/linux.tar.gz" | shasum -a 256 -c - 2>/dev/null; then
  curl -fsSL --retry 3 "https://codeload.github.com/tombl/linux/tar.gz/$commit" -o build/linux.tar.gz.part
  echo "$hash  build/linux.tar.gz.part" | shasum -a 256 -c -
  mv build/linux.tar.gz.part build/linux.tar.gz
fi
docker build -t kiln-kbuild:llvm19 kernel
out=$(mktemp -d "$PWD/build/kernel.XXXXXXXX")
runtime=()
if [[ -f arm64/a64.wasm ]]; then
  runtime=(-v "$PWD/arm64/a64.wasm:/a64.wasm:ro")
fi
docker run --rm --network none ${runtime[@]+"${runtime[@]}"} -e JOBS="${JOBS:-8}" \
  -v "$PWD/build/linux.tar.gz:/src.tar.gz:ro" -v "$out:/out" kiln-kbuild:llvm19
mv "$out/vmlinux.wasm" "$out/linux.config" build/
rmdir "$out"
node kernel/check.mjs
