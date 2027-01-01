"""Seal or check a portable guest release before use. Run from repository root."""

import argparse
import hashlib
import json
import os
import subprocess
import tempfile
from pathlib import Path

base = Path("build/portable")
disk = Path("build/workstation.erofs")
manifest = base / "release.json"


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def files():
    parts = [
        disk,
        base / "kernel.wasm",
        base / "init.cpio",
        base / "ready.json",
        base / "snapshot/state.json",
        base / "snapshot/kernel.mem",
    ]
    parts.extend(sorted((base / "modules").glob("*.wasm")))
    parts.extend(sorted((base / "snapshot").glob("user*.mem")))
    for item in parts:
        if item.is_symlink() or not item.is_file():
            raise ValueError(f"not a regular release file: {item}")
    return parts


def seal():
    result = {str(f): digest(f) for f in files()}
    with manifest.open("x") as out:
        json.dump(result, out, indent=2)
        out.write("\n")
    print("Trusted manifest SHA-256", digest(manifest))


def verify():
    expected = json.loads(manifest.read_text())
    paths = files()
    if set(expected) != {str(f) for f in paths}:
        raise ValueError("incomplete or extra snapshot files")
    for f in paths:
        if digest(f) != expected[str(f)]:
            raise ValueError(f"mismatch: {f}")
    print("Verified", len(paths), "files")
    return paths


def pack(destination):
    paths = verify()
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        archive = Path(tmp) / "guest.tar.zst"
        with (
            archive.open("xb") as out,
            subprocess.Popen(
                ["tar", "-cf", "-", manifest, *paths],
                stdout=subprocess.PIPE,
                env=dict(os.environ, COPYFILE_DISABLE="1"),
            ) as tar,
        ):
            subprocess.run(
                ["zstd", "-T3", "-3", "-q", "-c"],
                stdin=tar.stdout,
                stdout=out,
                check=True,
            )
            if tar.wait():
                raise RuntimeError("archive creation failed")
        os.link(archive, destination)
    print(destination, destination.stat().st_size, digest(destination))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["seal", "verify", "pack"])
    parser.add_argument(
        "--output", type=Path, default=Path("build/opencode-wasm.tar.zst")
    )
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == "seal":
        seal()
    elif args.command == "verify":
        verify()
    else:
        pack(args.output)
