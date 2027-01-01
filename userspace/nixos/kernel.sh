#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test -s arm64/a64.wasm
echo '3c0ee3657f71b5cb8e0d95f2061965dd57fb633b6f1855428e5c233b1056df1c  build/linux.tar.gz' | shasum -a 256 -c -
mkdir -p build/nixos-kernel
docker build -t kiln-kbuild:nixos kernel
docker run --rm --network none -e KILN_MINIMAL=1 -e JOBS="${JOBS:-8}" \
  -v "$PWD/arm64/a64.wasm:/a64.wasm:ro" -v "$PWD/build/linux.tar.gz:/src.tar.gz:ro" \
  -v "$PWD/build/nixos-kernel:/out" kiln-kbuild:nixos
for config in MMU CGROUPS EXT4_FS EROFS_FS VIRTIO_BLK VIRTIO_CONSOLE BINFMT_MISC; do
  grep -q "^CONFIG_${config}=y$" build/nixos-kernel/linux.config
done
