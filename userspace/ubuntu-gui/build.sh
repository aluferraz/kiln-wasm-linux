#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p build
docker build --platform linux/arm64 -t kiln-ubuntu:26.10 -f userspace/ubuntu.Dockerfile userspace
docker build --platform linux/arm64 -t kiln-ubuntu-desktop:26.10 -f userspace/ubuntu-gui/Dockerfile userspace
id=$(docker create --platform linux/arm64 kiln-ubuntu-desktop:26.10)
trap 'docker rm "$id" >/dev/null' EXIT
docker export "$id" | docker run --rm -i alpine:3.23 sh -ec '
    apk add -q erofs-utils >&2
    mkdir /rootfs
    cd /rootfs
    tar -xpf -
    rm -f .dockerenv etc/hostname etc/hosts etc/resolv.conf
    mkdir -p usr/bin proc sys dev run
    touch usr/bin/a64 run/busybox etc/hostname etc/hosts etc/resolv.conf
    mkfs.erofs --quiet -T0 -U00000000-0000-4000-8000-000000000002 -x-1 -b4096 /disk . >&2
    cat /disk
  ' > build/ubuntu-gui.erofs.part
mv build/ubuntu-gui.erofs.part build/ubuntu-gui.erofs
