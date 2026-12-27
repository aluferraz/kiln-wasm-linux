#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if [ ! -f core/build/src/core/cpu.h ]; then
    # Fetch and build in isolation so the test never replaces a Wasm archive.
    mkdir -p "$tmp/core"
    cp -R core/build.sh core/lower.py core/*.c core/*.h core/private "$tmp/core/"
    CC="${HOST_CC:-cc}" CFLAGS=-O1 sh "$tmp/core/build.sh"
    headers="$tmp/core/build/src/core"
else
    headers=core/build/src/core
fi
${HOST_CC:-cc} -std=c11 -O1 -Wall -Wextra -Wno-unused-parameter \
    ${HOST_CFLAGS:-} -Icore -I"$headers" pages.c tests/pages.c -o "$tmp/pages"
"$tmp/pages"
