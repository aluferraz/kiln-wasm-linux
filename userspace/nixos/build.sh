#!/usr/bin/env bash
# Run after building Kiln's Wasm tools and initramfs.
set -euo pipefail
cd "$(dirname "$0")/../.."
test -s build/kiln.cpio && test -s arm64/a64.wasm || {
  echo 'Run npm run arm64 and npm run kiln-os first.' >&2; exit 1;
}
out=build/nixos-trim
bash kernel/disk.sh
userspace/nixos/kernel.sh
userspace/nixos/build-system.sh "$out"
userspace/nixos/pack.sh "$out"
cp build/nixos-kernel/vmlinux.wasm "$out/"
userspace/nixos/initrd.sh "$out"
userspace/nixos/initrd.sh "$out" task
if [[ ${KILN_BASE_ONLY:-0} != 1 ]]; then
  userspace/nixos/initrd.sh "$out" app
  OUT=build/nixos-apps userspace/nixos/packages.sh "$@"
  userspace/nixos/pack.sh build/nixos-apps
fi
bash server/build.sh
