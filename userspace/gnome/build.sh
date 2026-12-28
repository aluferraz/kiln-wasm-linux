#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
mkdir -p build/extra/opt/gnome
cp userspace/gnome/launch build/extra/opt/gnome/launch
docker run --rm --network none --entrypoint clang -v "$PWD/userspace/gnome:/src:ro" \
  -v "$PWD/build/extra/opt/gnome:/dest" kiln-arm64-build:llvm22 \
  -fuse-ld=lld -shared -fPIC -O2 -Wall -Wextra -Werror /src/input.c -o /dest/input.so -ldl
