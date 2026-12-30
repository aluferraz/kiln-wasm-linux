#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p build/touch/context
if [[ "${REUSE_BASE:-0}" != 1 ]]; then
  docker build --platform linux/arm64 -t kiln-ubuntu:26.10 -f userspace/ubuntu.Dockerfile userspace
  docker build --platform linux/arm64 --target compiler -t kiln-ubuntu-gui:compiler -f userspace/ubuntu-gui/Dockerfile userspace
  docker build --platform linux/arm64 -t kiln-touch:base userspace/touch
fi
docker build --platform linux/arm64 -f userspace/touch/Launcher -t kiln-touch:launcher userspace/touch
bash graphics/mir-build.sh
bash graphics/mir-app-build.sh
cp userspace/touch/{touch-session,touch-user,90-kiln.gschema.override,Runtime,kiln.yaml,prewarm} userspace/desktop/bridge.c userspace/ubuntu-gui/scanout.c userspace/gnome/frame-map.c build/touch/context/
cp -R build/touch/egl build/touch/app-egl build/touch/context/
docker build --platform linux/arm64 -t kiln-touch:runtime -f build/touch/context/Runtime build/touch/context
id=$(docker create --network none kiln-touch:runtime)
trap 'docker rm -f "$id" >/dev/null' EXIT
docker export "$id" | docker run --rm -i alpine:3.23 sh -ec '
  apk add -q erofs-utils >&2
  mkdir /rootfs; cd /rootfs; tar -xpf -
  rm -f .dockerenv etc/hostname etc/hosts etc/resolv.conf
  mkdir -p usr/bin proc sys dev run
  touch usr/bin/a64 run/busybox etc/hostname etc/hosts etc/resolv.conf
  mkfs.erofs --quiet -T1700000000 -U00000000-0000-4000-8000-000000000003 -x-1 -b4096 /disk . >&2
  cat /disk
' >build/ubuntu-touch.erofs.part
mv build/ubuntu-touch.erofs.part build/ubuntu-touch.erofs
node userspace/touch/stage.mjs
