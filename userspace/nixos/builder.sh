# Shared by build-system.sh and packages.sh. Caller sets out.
mkdir -p "$out"
stage=$(mktemp -d "$out/.system.XXXXXXXX")
builder=
cleanup() {
  if [[ -n $builder ]]; then docker rm -f "$builder" >/dev/null || true; fi
  rm -rf "$stage"
}
trap cleanup EXIT

revision=32495c760d5d963a175b0048d9447612acc3574f
ref="github:NixOS/nixpkgs/$revision?narHash=sha256-nQAwnpTmcUIDa69zhFZA75nCjxIBDa08l4Eq1ZQAhQ0%3D"
image=nixos/nix@sha256:b9c9611c8530fa8049a1215b20638536e1e71dcaf85212e47845112caf3adeea
source_path=$(nix --extra-experimental-features 'nix-command flakes' flake prefetch --json "$ref" |
  node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).storePath')
builder=$(docker run -d --platform linux/arm64 "$image" sleep infinity)
