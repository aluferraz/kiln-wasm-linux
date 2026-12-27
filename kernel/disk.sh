#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
docker run --rm -i alpine:3.22 sh -eu > build/data.img.gz.part <<'BUILD'
apk add -q e2fsprogs gzip >&2
truncate -s 128M data.img
mkfs.ext4 -q -F -b 4096 -E lazy_itable_init=0,lazy_journal_init=0 data.img
gzip -n -c data.img
BUILD
mv build/data.img.gz.part build/data.img.gz
