#!/bin/bash
set -eu
cd /linux
export ARCH=wasm PATH=/usr/lib/llvm-19/bin:$PATH KBUILD_BUILD_USER=kiln KBUILD_BUILD_HOST=wasm
export KBUILD_BUILD_TIMESTAMP="2026-12-27 00:00:00 UTC" KBUILD_BUILD_VERSION=2
patch -p1 < /mmu.patch
patch -p1 < /guest-mm.patch
patch -p1 < /display.patch
patch -p1 < /io-input.patch
patch -p1 < /fork.patch
# Fail closed when building a standalone kernel without the translator.
python3 - <<'RUNTIME' > arch/wasm/kernel/kiln-runtime.h
import hashlib, pathlib
path = pathlib.Path('/a64.wasm')
data = path.read_bytes() if path.is_file() else b''
# An older build may have left a pre-locking a64.wasm on disk.
# The private continuation is named in the unstripped linker output.
if b'kiln_clone' not in data:
    data = b''
print('#define KILN_RUNTIME_SIZE', len(data))
print('static const u8 kiln_runtime_sha256[32] = {',
      ','.join(map(str, hashlib.sha256(data).digest())), '};')
RUNTIME
bash /process.sh
bash /profile.sh
cp /guest-mm.c arch/wasm/kernel/guest-mm.c
make defconfig
scripts/config --disable BINFMT_ELF --disable COREDUMP --enable TMPFS --enable TMPFS_XATTR --enable ADVISE_SYSCALLS --disable WASM_OPT --enable BINFMT_MISC --enable INOTIFY_USER --enable IP_PNP_DHCP --set-str LOCALVERSION "-kiln"
bash /gpu.sh
bash /features.sh
bash /camera.sh
make olddefconfig
make -j"${JOBS:-12}" vmlinux.wasm
