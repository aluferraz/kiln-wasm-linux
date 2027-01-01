#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if ! docker image inspect kiln-os:3.24 >/dev/null 2>&1; then
  docker build --platform linux/arm64 --target runtime -t kiln-os:3.24 -f userspace/kiln/Dockerfile userspace
fi
mkdir -p build/browser
docker build --platform linux/arm64 --progress=plain -t kiln-browser:3.24 userspace/browser
id=$(docker create --platform linux/arm64 kiln-browser:3.24)
trap 'docker rm "$id" >/dev/null; rm -f build/browser.erofs.part' EXIT
docker export "$id" | docker run --rm -i alpine:3.24 sh -ec '
  apk add -q erofs-utils >&2
  mkdir /fs
  cd /fs
  tar -xpf -
  rm -f .dockerenv etc/hostname etc/hosts etc/resolv.conf
  mkdir -p usr/bin proc sys dev run root/work
  touch usr/bin/a64 run/busybox etc/hosts etc/resolv.conf
  mkfs.erofs --quiet -T0 -U00000000-0000-4000-8000-000000000005 -x-1 -b4096 /disk . >&2
  cat /disk
' >build/browser.erofs.part
mv build/browser.erofs.part build/browser.erofs
