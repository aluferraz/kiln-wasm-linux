#!/usr/bin/env bash
# Export a set of Nixpkgs executables and their complete signed closures.
set -euo pipefail
umask 022
cd "$(dirname "$0")/../.."
out=${OUT:-build/nixos-apps}
if (( $# == 0 )); then set -- python3 jq ripgrep; fi
for name; do
  [[ $name =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ ]] || { echo "Invalid package attribute: $name" >&2; exit 2; }
done
source userspace/nixos/builder.sh
nix-instantiate --eval --strict --json --arg nixpkgs "$source_path" --argstr names "$*" -E '
  { nixpkgs, names }:
  let pkgs = import nixpkgs { system = "aarch64-linux"; config = {}; overlays = []; };
  in pkgs.lib.genAttrs (pkgs.lib.splitString " " names)
    (name: (pkgs.lib.getBin pkgs.${name}).outPath)
' > "$stage/roots.json"
roots=()
while IFS= read -r root; do roots+=("$root"); done < <(
  node -p 'Object.values(JSON.parse(require("fs").readFileSync(process.argv[1]))).join("\n")' "$stage/roots.json"
)
(( ${#roots[@]} > 0 ))
builder_nix() { docker exec "$builder" nix --extra-experimental-features nix-command "$@"; }
builder_nix copy --from https://cache.nixos.org "${roots[@]}"
builder_nix store verify --recursive --sigs-needed 1 "${roots[@]}"
builder_nix path-info --json --json-format 1 --recursive "${roots[@]}" > "$stage/paths.json"
docker exec "$builder" bash -euo pipefail -c '
  cd /
  mkdir nix/store/.kiln-bin
  for root; do
    count=0
    for exe in "$root"/bin/*; do
      [[ -f $exe && -x $exe ]] || continue
      ln -s "$exe" nix/store/.kiln-bin/
      count=$((count+1))
    done
    (( count > 0 )) || { echo "No executables in $root/bin" >&2; exit 1; }
  done
  { echo nix/store/.kiln-bin; nix-store -qR "$@" | cut -c2-; } | LC_ALL=C sort -u |
    tar --sort=name --numeric-owner --owner=0 --group=0 --mtime=@1 -cf - -T -
' -- "${roots[@]}" > "$stage/closure.tar"
nix-instantiate --eval --strict --json userspace/nixos/licenses.nix \
  --arg nixpkgs "$source_path" --argstr pathFile "$(cd "$stage" && pwd)/paths.json" > "$stage/licenses.json"
node userspace/nixos/manifest.mjs "$stage" "$ref" "$image" packages
mv "$stage/manifest.json" "$stage/closure.tar" "$out/"
cat "$stage/roots.json"
echo
