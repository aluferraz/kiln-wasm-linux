#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
mkdir -p build/extra/opt/arm64
docker run --rm --platform linux/arm64 -v "$PWD/arm64/tests:/src:ro" -v "$PWD/build/extra/opt/arm64:/out" alpine:3.24 sh -ec '
apk add -q gcc musl-dev
gcc -Wall -static -O2 -pthread /src/thread.c -o /out/threads
gcc -Wall -static -O2 -pthread /src/fork.c -o /out/fork
gcc -Wall -static -O2 /src/share.c -o /out/share
'
