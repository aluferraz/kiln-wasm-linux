#!/bin/bash
set -eu
cd /linux
export ARCH=wasm PATH=/usr/lib/llvm-19/bin:$PATH KBUILD_BUILD_USER=kiln KBUILD_BUILD_HOST=wasm
export KBUILD_BUILD_TIMESTAMP="2026-12-26 00:00:00 UTC" KBUILD_BUILD_VERSION=1
make defconfig
scripts/config --disable WASM_OPT --enable INOTIFY_USER --enable IP_PNP_DHCP --set-str LOCALVERSION "-kiln"
make olddefconfig
make -j"${JOBS:-12}" vmlinux.wasm
