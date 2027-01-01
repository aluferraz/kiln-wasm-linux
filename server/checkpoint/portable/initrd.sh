#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
mkdir -p build/portable
python3 - <<'PY'
import gzip
from pathlib import Path

# Replace only the Kiln console handoff. The startup shell must exec the
# ARM64 shell in place so no blocked Wasm BusyBox parent survives capture.
old = b"    setsid cttyhack chroot /system /run/busybox sh -c 'cd /root/work; exec /run/busybox sh -i'"
new = b"    exec chroot /system /bin/sh -c 'cd /root/work && exec /bin/sh -i'"
with gzip.open("build/kiln.cpio") as source:
    archive = source.read()
# The unchecksummed newc format lets us preserve all offsets and metadata.
if not archive.startswith(b"070701") or archive.count(old) != 1 or len(new) > len(old):
    raise SystemExit("Unexpected Kiln console startup or initramfs format")
out = Path("build/portable/init.cpio")
out.with_suffix(".tmp").write_bytes(gzip.compress(archive.replace(old, new.ljust(len(old))), mtime=0))
out.with_suffix(".tmp").replace(out)
PY
