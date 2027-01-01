#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=${1:-build/nixos}
top=
if [ -f "$out/toplevel" ]; then
top=$(cat "$out/toplevel")
[[ $top =~ ^/nix/store/[0-9a-z]{32}-nixos-system-[a-zA-Z0-9._+-]+$ ]]
fi
trap 'rm -f "$out/store.erofs.tmp"' EXIT
docker run --rm -i --platform linux/arm64 -e TOP="$top" alpine:3.24 sh -ec '
  apk add -q erofs-utils >&2
  mkdir /layer; cd /layer; tar -xf -
  if [ -n "$TOP" ]; then test -x ".$TOP/init"; else test -d nix/store/.kiln-bin; fi
  mkfs.erofs --quiet -T0 --all-root -U00000000-0000-4000-8000-000000000010 -x-1 -b4096 /disk nix/store >&2
  cat /disk
' <"$out/closure.tar" >"$out/store.erofs.tmp"
mv "$out/store.erofs.tmp" "$out/store.erofs"
python3 userspace/nix/chunk.py --compress "$out/store.erofs" "$out/store" >"$out/image.json"
