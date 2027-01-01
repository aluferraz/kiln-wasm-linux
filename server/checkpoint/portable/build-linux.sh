#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
mkdir -p build/live
docker run --rm -v "$PWD/server/wasm-host:/src:ro" -v "$PWD/build/live:/out" \
  -w /src -e CARGO_TARGET_DIR=/out/target -e CARGO_HOME=/out/cargo \
  rust:1.95-slim-trixie@sha256:e14e87345b4d5964ddcc3491d27ee046a0f23820f340c3c1e24da6880141f7c0 \
  sh -ec 'apt-get update -qq; apt-get install -y -qq gcc libc6-dev; cargo build --release --locked -j6'
