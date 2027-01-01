#!/usr/bin/env bash
# Build on Linux even when the caller runs Nix on macOS. Only the fixed
# nixpkgs source crosses from the host store into the disposable builder.
set -euo pipefail
umask 022
cd "$(dirname "$0")/../.."
out=${1:-${OUT:-build/nixos}}
trim=${TRIM:-true}
[[ $trim == true || $trim == false ]] || { echo 'TRIM must be true or false' >&2; exit 2; }
source userspace/nixos/builder.sh
nix-store --export "$source_path" | docker exec -i "$builder" nix-store --import >&2
docker cp userspace/nixos/default.nix "$builder:/default.nix"
docker exec "$builder" nix-build /default.nix --arg nixpkgs "$source_path" \
  --argstr revision "$revision" --arg trim "$trim" -o /result -j 6 > "$stage/toplevel"
docker exec "$builder" bash -euo pipefail -c '
  test "$(cat /result/system)" = aarch64-linux
  test -x /result/init
  test -x /result/activate
  test ! -e /result/kernel
  test ! -e /result/initrd
  test -f /result/etc/systemd/system/multi-user.target.wants/kiln-console.service
  test "$(/result/sw/bin/hello)" = "Hello, world!"
  /result/systemd/lib/systemd/systemd --version >&2
  nix --extra-experimental-features nix-command path-info -Sh /result >&2
  cd /
  nix-store -qR /result | cut -c2- | LC_ALL=C sort |
    tar --sort=name --numeric-owner --owner=0 --group=0 --mtime=@1 -cf - -T -
' > "$stage/closure.tar"
docker exec "$builder" nix --extra-experimental-features nix-command path-info \
  --json --json-format 1 --recursive /result > "$stage/paths.json"
docker cp "$stage/paths.json" "$builder:/paths.json"
docker cp userspace/nixos/licenses.nix "$builder:/licenses.nix"
docker exec "$builder" nix-instantiate --eval --strict --json /licenses.nix \
  --arg nixpkgs "$source_path" --argstr pathFile /paths.json > "$stage/licenses.json"
node userspace/nixos/manifest.mjs "$stage" "$ref" "$image"
mv "$stage/toplevel" "$stage/closure.tar" "$stage/manifest.json" "$out/"
cat "$out/toplevel"
