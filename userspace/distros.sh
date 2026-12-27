#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
id=
trap 'if [[ -n $id ]]; then docker rm "$id" >/dev/null; fi' EXIT
for name in alpine debian; do
  ref=$(node --input-type=module -e "import {images} from './container/images.mjs';console.log(images.$name)")
  id=$(docker create --platform linux/arm64 "$ref")
  docker export "$id" | docker run --rm -i alpine:3.23 sh -ec '
    apk add -q erofs-utils >&2
    mkdir /rootfs
    cd /rootfs
    tar -xpf -
    rm -f .dockerenv etc/hostname etc/hosts etc/resolv.conf
    mkdir -p usr/bin proc sys dev run
    touch usr/bin/a64 run/busybox etc/hostname etc/hosts etc/resolv.conf
    mkfs.erofs --quiet -T0 -U00000000-0000-4000-8000-000000000001 -x-1 -b4096 /disk . >&2
    cat /disk
  ' > "build/$name.erofs.part"
  docker rm "$id" >/dev/null
  id=
  mv "build/$name.erofs.part" "build/$name.erofs"
done
