#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
p=build/portable
mkdir -p "$p/modules"
docker run --rm --network none -v "$PWD/server/checkpoint/portable:/src:ro" --entrypoint bash kiln-arm64-build:llvm22 -ec '
clang --target=wasm32 -matomics -mbulk-memory -Oz -nostdlib -Wl,--no-entry,--strip-all,--import-memory,--shared-memory,--max-memory=4294967296,--export-table /src/activate.c -o /tmp/r; cat /tmp/r' >"$p/activate"
node server/checkpoint/portable/build.mjs --activate
