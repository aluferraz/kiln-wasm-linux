#!/bin/sh
# Runs only in the disposable build container.
set -eu
apk add --no-cache rust cargo build-base linux-headers libx11-dev libxi-dev=1.8.4-r0 libxtst-dev libxext-dev cmake pkgconf perl clang lld
cd /src/packages/cua-driver/rust
export CARGO_TARGET_DIR=/target CARGO_HOME=/target/cargo
export RUSTFLAGS='-C target-feature=-crt-static -C link-arg=-fuse-ld=lld'
export CARGO_PROFILE_RELEASE_OPT_LEVEL=1 CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=debuginfo
cargo build --locked --release -p cua-driver --bin qwen-cua-driver
readelf -l /target/release/qwen-cua-driver | grep /lib/ld-musl-aarch64.so.1
readelf -d /target/release/qwen-cua-driver | grep NEEDED
cp /target/release/qwen-cua-driver /out/
cp -L /usr/lib/libXi.so.6 /out/
apk info -v > /out/licenses/alpine-build-packages.txt
cargo tree --locked --offline -p cua-driver -e normal --prefix none --format '{p} {l}' | sort -u > /out/licenses/crates.txt
# Preserve notices from downloaded crates, including build dependencies.
mkdir -p /out/licenses/crates
for crate in "$CARGO_HOME"/registry/src/*/*; do
    for notice in "$crate"/LICENSE* "$crate"/COPYING* "$crate"/NOTICE* "$crate"/UNLICENSE*; do
        [ -f "$notice" ] || continue
        cp "$notice" "/out/licenses/crates/${crate##*/}-${notice##*/}"
    done
done
