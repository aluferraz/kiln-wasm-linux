#!/usr/bin/env bash
set -euo pipefail
umask 022
cd "$(dirname "$0")/../.."
mkdir -p build/nix
stage=$(mktemp -d "$PWD/build/nix/stage.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/bin"
ref='github:NixOS/nixpkgs/b6018f87da91d19d0ab4cf979885689b469cdd41?narHash=sha256-twXPFqFsrrY5r28Zh7Homgcp2gUMBgQ6WDS98Q/3xFI%3D'
cache=https://cache.nixos.org
# Evaluate the Linux outputs explicitly, including jq's separate bin output.
nix eval --json "$ref#legacyPackages.aarch64-linux" --apply \
  'p: { hello = p.hello.outPath; jq = p.jq.bin.outPath; }' > "$stage/roots.json"
hello=$(node -p "require(process.argv[1]).hello" "$stage/roots.json")
jq=$(node -p "require(process.argv[1]).jq" "$stage/roots.json")
nix copy --from "$cache" "$hello" "$jq"
nix store verify --recursive --sigs-needed 1 "$hello" "$jq"
nix path-info --json --json-format 1 --recursive "$hello" "$jq" > "$stage/paths.json"
ln -s "$hello/bin/hello" "$stage/bin/hello"
ln -s "$jq/bin/jq" "$stage/bin/jq"
# Exclude local store registration timestamps and retain NAR identities.
node - "$stage" "$ref" "$cache" <<'JS'
const fs = require('node:fs')
const [, , stage, nixpkgs, cache] = process.argv
const roots = require(stage + '/roots.json')
const paths = require(stage + '/paths.json')
const closure = Object.keys(paths).sort().map(path => {
  const {narHash, narSize, references} = paths[path]
  return {path, narHash, narSize, references: references.sort()}
})
const manifest = {system: 'aarch64-linux', nixpkgs, cache, roots, closure}
fs.writeFileSync(stage + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n')
fs.writeFileSync(stage + '/files', closure.map(({path}) => path.slice('/nix/'.length) + '\n').join(''))
JS

# Stream only closure members into Linux. Preserve absolute store symlinks.
export COPYFILE_DISABLE=1
files=()
while IFS= read -r file; do files+=("$file"); done < "$stage/files"
tar -cf - -C "$stage" bin manifest.json -C /nix "${files[@]}" |
  docker run --rm -i --platform linux/arm64 \
    alpine@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 sh -ec '
      apk add -q erofs-utils=1.8.10-r1 >&2
      mkdir /layer /check
      tar -xpf - -C /layer
      mkfs.erofs --quiet --all-root -T0 -U00000000-0000-4000-8000-000000000002 -x-1 -b4096 /disk /layer >&2
      fsck.erofs --extract=/check/nix /disk >&2
      test "$(chroot /check /nix/bin/hello)" = "Hello, world!"
      test "$(chroot /check /nix/bin/jq -n "21 * 2")" = 42
      cat /disk
    ' > "$stage/packages.erofs"
(cd "$stage" && shasum -a 256 packages.erofs manifest.json > SHA256SUMS)
mv "$stage/packages.erofs" "$stage/manifest.json" "$stage/SHA256SUMS" build/nix/
cat build/nix/SHA256SUMS
