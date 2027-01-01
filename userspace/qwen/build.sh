#!/bin/sh
# Build the upstream standalone X11 MCP binary for the Alpine ARM64 guest.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
dir=$(CDPATH= cd -- "$here/../.." && pwd)/build/qwen
mkdir -p "$dir"
cd "$dir"
work=$(mktemp -d "$dir/.build.XXXXXX")
trap 'rm -rf "$work"' EXIT
fetch() {
    if ! [ -r "$1" ] || ! printf '%s  %s\n' "$2" "$1" | shasum -a 256 -c - >/dev/null; then
        curl --retry 3 --proto '=https' --proto-redir '=https' -fLsS "$3" -o "$work/$1"
        printf '%s  %s\n' "$2" "$work/$1" | shasum -a 256 -c -
        mv "$work/$1" "$1"
    fi
}
fetch src.tar.gz d0b52ba7995439514e08c3010e4d48b858f520bee1e4c733af564f0ac169ba03 \
    https://codeload.github.com/QwenLM/open-computer-use/tar.gz/refs/tags/cua-driver-rs-v0.33.3
fetch libXi.tar.xz ddd6057b89a91903bc2f884d55c8467440906945e482c36547260dff28661afc \
    https://www.x.org/releases/individual/lib/libXi-1.8.4.tar.xz
mkdir -p "$work/src" "$work/guest/licenses"
tar -xzf src.tar.gz --strip-components=1 -C "$work/src"
tar -xJOf libXi.tar.xz libXi-1.8.4/COPYING > "$work/guest/licenses/libXi-COPYING"
cp "$work/src/LICENSE" "$work/src/NOTICE" "$work/guest/licenses/"
cp "$work/src/packages/cua-driver/typescript/LICENSE.md" "$work/guest/licenses/MIT-Cua"
cp "$work/src/packages/cua-driver/rust/Cargo.lock" "$work/guest/licenses/"
cp "$here/SOURCES.md" "$work/guest/licenses/"
cp "$here/qwen" "$work/guest/"
docker run --rm --platform linux/arm64 -v "$work/src:/src:ro" -v "$here:/scripts:ro" -v "$work/guest:/out" \
    -e "CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-8}" \
    alpine@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf sh /scripts/compile.sh
(cd "$work/guest" && shasum -a 256 qwen qwen-cua-driver libXi.so.6 > SHA256SUMS)
mkdir -p guest
cp -R "$work/guest/." guest/
cat guest/SHA256SUMS
