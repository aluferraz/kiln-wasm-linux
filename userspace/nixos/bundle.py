#!/usr/bin/env python3
"""Stage a host-platform task/NixOS release with only reachable store chunks.

Use --verify DEST after transfer. Authenticate release.json separately.
The mutable state directory is created by the broker, never copied here.
"""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import shutil
import struct
import tempfile
import zlib

ROOT = Path(__file__).resolve().parents[2]
BLOCK = 65536


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            sha.update(chunk)
    return sha.hexdigest()


def copy(source, target, executable=False):
    if source.is_symlink() or not source.is_file():
        raise ValueError(f"expected regular file: {source}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
    target.chmod(0o755 if executable else 0o644)


def stage_image(source, dest, disk):
    """Read only indexed blobs. Never copy stale revisions from a chunks tree."""
    target = dest / disk / "index.bin"
    copy(source / "index.bin", target)
    index = target.read_bytes()
    magic, length = struct.unpack_from("<8sQ", index)
    stride = {b"KILNIMG1": 32, b"KILNIMG2": 33}.get(magic)
    count = (length + BLOCK - 1) // BLOCK
    if (not stride or not 0 < length <= 1 << 39 or length % 512
            or len(index) != 16 + stride * count):
        raise ValueError(f"invalid index: {source}")
    for i in range(count):
        start = 16 + i * stride
        key = index[start:start + 32]
        compressed = index[start + 32] if stride == 33 else 0
        if compressed > 1 or (compressed and key == bytes(32)):
            raise ValueError(f"invalid chunk encoding at block {i}")
        if key == bytes(32):
            continue
        name = key.hex()
        path = Path("chunks") / name[:2] / (name[2:] + (".z" if compressed else ""))
        file = dest / path
        if not file.exists():
            copy(source / path, file)
        size = min(BLOCK, length - i * BLOCK)
        if file.stat().st_size > size - compressed:
            raise ValueError(f"oversized chunk: {path}")
        raw = file.read_bytes()
        if compressed:
            decoder = zlib.decompressobj()
            raw = decoder.decompress(raw, size + 1)
            if not decoder.eof or decoder.unused_data:
                raise ValueError(f"invalid compressed chunk: {path}")
        if len(raw) != size or hashlib.sha256(raw).digest() != key:
            raise ValueError(f"invalid chunk: {path}")
    return digest(target)


def stage(dest, system, apps, snapshot):
    for project, program in [("pool", "kiln-broker"), ("wasm-host", "kiln-wasm-host")]:
        copy(ROOT / "build" / project / "target/release" / program, dest / "bin" / program, True)
    for name in ["init.cpio", "task.cpio", "vmlinux.wasm"]:
        copy(system / name, dest / "build/nixos" / name)
    copy(ROOT / "build/data.img.gz", dest / "build/data.img.gz")
    pins = {"build/nixos/store": stage_image(system / "store", dest, "build/nixos/store")}
    if apps:
        pins["build/apps"] = stage_image(apps, dest, "build/apps")
    extra = ""
    if snapshot:
        if not apps:
            raise ValueError("snapshot requires --apps")
        manifest = json.loads(Path(str(snapshot)+".json").read_text())
        expected = dict(kernel=digest(system/"vmlinux.wasm"), initrd=digest(system/"app.cpio"),
                        image=digest(snapshot), system=pins["build/nixos/store"], apps=pins["build/apps"])
        if any(manifest.get(k) != v for k,v in expected.items()):
            raise ValueError("snapshot does not match runtime")
        copy(system/"app.cpio", dest/"build/nixos/app.cpio")
        copy(snapshot, dest/"build/app.erofs")
        copy(Path(str(snapshot)+".json"), dest/"build/app.erofs.json")
        copy(ROOT/"server/checkpoint/apps/functions.json", dest/"functions.json")
        extra = """if [ "$KILN_ENGINE" = task ]; then
  export KILN_APP_IMAGE="$PWD/build/app.erofs"
  export KILN_FUNCTIONS="${KILN_FUNCTIONS:-$PWD/functions.json}"
  export KILN_WARM="${KILN_WARM:-0}"
fi"""
    run = dest / "run"
    run.write_text(f'''#!/bin/sh
set -eu
CDPATH='' cd -P "$(dirname "$0")"
export KILN_ENGINE="${{KILN_ENGINE:-task}}"
case "$KILN_ENGINE" in task|nixos) ;; *) echo "Expected task or nixos" >&2; exit 2 ;; esac
export KILN_HOST_BIN="$PWD/bin/kiln-wasm-host"
export KILN_NIXOS_DIR=build/nixos
export KILN_APPS="{('build/apps' if apps else '')}"
export KILN_CHUNK_STORE="$PWD/chunks"
export KILN_INDEX_SHA256='{json.dumps(pins, separators=(',', ':'))}'
export KILN_STATE="${{KILN_STATE:-$PWD/state/$KILN_ENGINE}}"
{extra}
exec "$PWD/bin/kiln-broker" "$@"
''')
    run.chmod(0o755)
    files = {str(p.relative_to(dest)): digest(p) for p in sorted(dest.rglob("*")) if p.is_file()}
    manifest = dict(platform=platform.system(), arch=platform.machine(), sha256=files)
    (dest / "release.json").write_text(json.dumps(manifest, indent=2) + "\n")


def verify(dest):
    manifest = json.loads((dest / "release.json").read_text())
    files = manifest["sha256"]
    chunks = size = stored = 0
    for name, expected in files.items():
        path = dest / name
        if (dest not in path.resolve().parents or path.is_symlink()
                or not path.is_file() or digest(path) != expected):
            raise ValueError(f"invalid release artifact: {name}")
        size += path.stat().st_size
        if name.startswith("chunks/"):
            chunks += 1
            stored += path.stat().st_size
    print(json.dumps(dict(platform=manifest["platform"], arch=manifest["arch"],
                          files=len(files), chunks=chunks, storedBytes=stored,
                          releaseBytes=size + (dest / "release.json").stat().st_size,
                          manifestSha256=digest(dest / "release.json")), indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--system", type=Path, default=ROOT / "build/nixos-trim")
    parser.add_argument("--apps", type=Path, help="optional app store directory containing index.bin")
    parser.add_argument("--snapshot", type=Path, help="published Python EROFS image")
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("dest", type=Path)
    args = parser.parse_args()
    dest = args.dest.resolve()
    if args.verify:
        verify(dest)
        return
    if dest.exists():
        parser.error("choose a new destination to avoid overwriting release or user state")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        staged = Path(tmp) / "release"
        staged.mkdir(mode=0o700)
        stage(staged, args.system, args.apps, args.snapshot)
        staged.rename(dest)
    verify(dest)


if __name__ == "__main__":
    main()
