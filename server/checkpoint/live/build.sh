#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
mkdir -p build/live
for file in build/kiln.cpio build/workstation.erofs web/public/guest/vmlinux.wasm; do
  test -s "$file" || { echo "Missing $file. Build Kiln and the server workstation first." >&2; exit 1; }
done
docker build -t kiln-cr:probe - <server/checkpoint/live/Dockerfile
docker build -t kiln-cr:demand - <server/checkpoint/live/Dockerfile.demand
docker run --rm -v "$PWD/server/wasm-host:/src:ro" -v "$PWD/build/live:/out" -w /src \
  -e CARGO_TARGET_DIR=/out/target -e CARGO_HOME=/out/cargo \
  rust:1.95-slim-trixie@sha256:e14e87345b4d5964ddcc3491d27ee046a0f23820f340c3c1e24da6880141f7c0 \
  sh -ec 'apt-get update -qq; apt-get install -y -qq gcc libc6-dev; cargo build --release --locked -j6'
docker run --rm --network none -v "$PWD/server/checkpoint/live:/src:ro" --entrypoint bash \
  kiln-arm64-build:llvm22 -ec 'clang --target=wasm32 -matomics -mbulk-memory -Oz -nostdlib \
  -Wl,--no-entry,--strip-all,--import-memory,--shared-memory,--max-memory=4294967296,--export-table \
  /src/reseed.c -o /tmp/r; cat /tmp/r' > build/live/reseed
