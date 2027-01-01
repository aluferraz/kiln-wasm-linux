#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=${1:-build/nixos}
mode=${2:-init}
[[ $mode == init || $mode == task || $mode == app ]] || exit 2
test -s "$out/toplevel"
mounts=(-v "$PWD/arm64/a64.wasm:/translator:ro")
if [[ $mode == app ]]; then
  userspace/nixos/app-init.sh
  mounts+=(-v "$PWD/build/app-init:/app-init:ro")
fi
docker run "${mounts[@]}" --rm -i --platform linux/arm64 \
  -v "$PWD/userspace/nixos:/startup:ro" -e MODE="$mode" -v "$(cd "$out" && pwd)/toplevel:/generation:ro" \
  alpine:3.24 sh -ec '
  apk add -q cpio gzip >&2
  mkdir /image; cd /image
  gzip -dc | cpio -id --quiet bin/busybox usr/bin/a64 usr/bin/sessiond
  cp /translator usr/bin/a64; chmod 755 usr/bin/a64
  if [ "$MODE" = app ]; then
    rm -f usr/bin/sessiond
    cp /app-init init
    cp /startup/attach attach
    chmod 755 attach
  elif [ "$MODE" = task ]; then
    mv usr/bin/sessiond sessiond
    cp /startup/attach attach
    chmod 755 attach
    cp /startup/task-init init
  else
    rm -f usr/bin/sessiond
    cp /startup/init init
  fi
  chmod 755 init
  cp /generation toplevel
  mkdir -p sbin usr/sbin dev
  for cmd in mkdir mount ln cat cp chmod poweroff switch_root; do ln -s busybox bin/$cmd; done
  find . -exec touch -h -d @0 {} +
  find . |LC_ALL=C sort|cpio --quiet --reproducible --owner=0:0 -o -H newc|gzip -9n
' <build/kiln.cpio >"$out/$mode.cpio.tmp"
mv "$out/$mode.cpio.tmp" "$out/$mode.cpio"
