#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=${1:-build/nixos}
mode=${2:-init}
[[ $mode == init || $mode == task ]] || exit 2
test -s "$out/toplevel"
docker run --rm -i --platform linux/arm64 \
  -v "$PWD/userspace/nixos:/startup:ro" -e MODE="$mode" -v "$(cd "$out" && pwd)/toplevel:/generation:ro" \
  alpine:3.24 sh -ec '
  apk add -q cpio gzip >&2
  mkdir /image; cd /image
  gzip -dc | cpio -id --quiet bin/busybox usr/bin/a64 usr/bin/sessiond
  if [ "$MODE" = task ]; then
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
