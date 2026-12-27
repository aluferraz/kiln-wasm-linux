#!/bin/bash
set -eu
cd /linux
export ARCH=wasm PATH=/usr/lib/llvm-19/bin:$PATH KBUILD_BUILD_USER=kiln KBUILD_BUILD_HOST=wasm
export KBUILD_BUILD_TIMESTAMP="2026-12-27 00:00:00 UTC" KBUILD_BUILD_VERSION=2
patch -p1 < /mmu.patch
patch -p1 < /guest-mm.patch
patch -p1 < /display.patch
patch -p1 < /io-input.patch
bash /process.sh
cp /guest-mm.c arch/wasm/kernel/guest-mm.c
make defconfig
scripts/config --disable BINFMT_ELF --disable COREDUMP --enable TMPFS --enable TMPFS_XATTR --enable ADVISE_SYSCALLS --disable WASM_OPT --enable BINFMT_MISC --enable INOTIFY_USER --enable IP_PNP_DHCP --set-str LOCALVERSION "-kiln"
bash /gpu.sh
bash /features.sh
bash /camera.sh
make olddefconfig
make -j"${JOBS:-12}" vmlinux.wasm
