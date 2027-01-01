#!/bin/bash
# Snapshot runtime, with no process checkpoint libraries. Requires existing
# server guest images and the compiler used by npm run arm64.
set -euo pipefail
cd "$(dirname "$0")/../../.."
test -s build/kiln.cpio && test -s build/workstation.erofs && test -s web/public/guest/vmlinux.wasm
test ! -e build/portable/snapshot || { echo "Preserve the existing generation first. Move build/portable to a private location." >&2; exit 1; }
npm install --ignore-scripts --no-save --no-package-lock binaryen@134.0.0
node server/checkpoint/portable/build.mjs
server/checkpoint/portable/initrd.sh
server/checkpoint/portable/activate.sh
bash server/wasm-host/build.sh
