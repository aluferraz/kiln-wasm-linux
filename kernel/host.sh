#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
commit=2d78b2e2e68d6eaf2b3ebfd138e242bfec2a7edd
dir=build/wasm-distro
if [ ! -d "$dir/.git" ]; then
  git init -q "$dir"
  git -C "$dir" fetch -q --depth 1 https://github.com/tombl/distro.git "$commit"
  git -C "$dir" checkout -q --detach FETCH_HEAD
fi
if [ "$(git -C "$dir" rev-parse HEAD)" != "$commit" ]; then
  echo "Unexpected Lowland checkout in $dir" >&2
  exit 1
fi
git -C "$dir" diff --exit-code HEAD -- packages/lowland/src
