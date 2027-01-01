#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
test -f build/qwen/guest/SHA256SUMS || bash userspace/qwen/build.sh
(cd build/qwen/guest && shasum -a 256 -c SHA256SUMS)
if ! docker image inspect kiln-os:3.24 >/dev/null 2>&1; then
  docker build --platform linux/arm64 --target runtime -t kiln-os:3.24 -f userspace/kiln/Dockerfile userspace
fi
docker build --platform linux/arm64 -t kiln-browser:3.24 userspace/browser
id=$(docker create --platform linux/arm64 kiln-browser:3.24)
out=$(mktemp build/workstation.XXXXXXXX)
trap 'docker rm "$id" >/dev/null; rm -f "$out"' EXIT
docker export "$id" | docker run --rm -i --platform linux/arm64 \
  -v "$PWD/build/qwen/guest:/driver:ro" -v "$PWD/server/guest:/apps:ro" alpine:3.24 sh -ec '
  apk add -q erofs-utils >&2
  mkdir /fs; cd /fs; tar -xpf -
  rm -f .dockerenv etc/hostname etc/hosts etc/resolv.conf
  mkdir -p usr/bin proc sys dev run root/work opt/kiln-browser qwen
  cp -R /driver/. qwen/
  cp /apps/* opt/kiln-browser/
  chmod 755 opt/kiln-browser/chromium qwen/qwen qwen/qwen-cua-driver
  chown -R root:root qwen opt/kiln-browser
  touch usr/bin/a64 run/busybox etc/hosts etc/resolv.conf
  mkfs.erofs --quiet -T0 -U00000000-0000-4000-8000-000000000006 -x-1 -b4096 /disk . >&2
  cat /disk
' >"$out"
mv "$out" build/workstation.erofs
