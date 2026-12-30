#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p build/extra/opt/kiln-os
docker build --platform linux/arm64 --target runtime -t kiln-os:3.24 -f userspace/kiln/Dockerfile userspace
id=$(docker create --platform linux/arm64 kiln-os:3.24)
trap 'docker rm "$id" >/dev/null; rm -f build/kiln.erofs.part' EXIT
docker export "$id" | docker run --rm -i alpine:3.24 sh -ec '
  apk add -q erofs-utils >&2
  mkdir /fs
  cd /fs
  tar -xpf -
  rm -f .dockerenv etc/hostname etc/hosts etc/resolv.conf
  mkdir -p usr/bin proc sys dev run root/work
  touch usr/bin/a64 run/busybox etc/hosts etc/resolv.conf
  mkfs.erofs --quiet -T0 -U00000000-0000-4000-8000-000000000004 -x-1 -b4096 /disk . >&2
  cat /disk
' >build/kiln.erofs.part
mv build/kiln.erofs.part build/kiln.erofs
bash userspace/kiln/panel.sh
