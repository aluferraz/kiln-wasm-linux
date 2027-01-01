"""Capture an initialized ARM64 application at the first read from stdin."""

import hashlib
import json
import os
from pathlib import Path
import select
import socket
import struct
import subprocess
import sys
import tempfile
import time

root = Path(os.getenv("KILN_NIXOS_DIR", "build/nixos-trim"))
apps = Path(os.getenv("KILN_APPS", "build/nixos-apps/store"))
host = os.getenv("KILN_HOST_BIN", "build/wasm-host/target/release/kiln-wasm-host")
output = Path(sys.argv[1])
script = (
    Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).with_name("handler.py")
)
program = "/nix/store/.kiln-bin/python3"
cmd = [
    host,
    root / "task.cpio",
    "--disk",
    root / "store",
    "--disk",
    apps,
    "--mem",
    "128",
    "--append",
    "kiln.sessions=1 kiln.apps=1 quiet",
]
output.parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(dir="/tmp") as d:
    endpoint = d + "/session"
    env = dict(
        os.environ,
        KILN_KERNEL=str(root / "vmlinux.wasm"),
        KILN_SESSIONS_SOCKET=endpoint,
        KILN_WASM_COMPACT="1",
    )
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
    try:
        deadline = time.monotonic() + 30
        log = b""
        while not log.endswith(b"kiln# "):
            if (
                time.monotonic() > deadline
                or not select.select([proc.stdout], [], [], 30)[0]
            ):
                raise TimeoutError(log[-500:])
            chunk = os.read(proc.stdout.fileno(), 4096)
            if not chunk:
                raise RuntimeError(log[-500:])
            log = (log + chunk)[-4096:]
        with socket.socket(socket.AF_UNIX) as sock:
            sock.settimeout(60)
            sock.connect(endpoint)
            args = [
                "/work",
                "HOME=/work",
                "/usr/bin/a64",
                "--kiln-save",
                program,
                "-I",
                "-S",
                "-c",
                script.read_text(),
            ]
            start = (
                struct.pack("<4I", 0, 80, 24, 1)
                + b"\0".join(v.encode() for v in args)
                + b"\0"
            )
            if len(start) > 65536:
                raise ValueError("bootstrap script too large")
            sock.sendall(struct.pack("<II", 1, len(start)) + start)
            data = bytearray()
            with sock.makefile("rb") as reader:
                while True:
                    kind, size = struct.unpack("<II", reader.read(8))
                    if size > 65536:
                        raise ValueError("invalid session frame")
                    payload = reader.read(size)
                    if kind == 7:
                        data.extend(payload)
                    elif kind == 8:
                        sys.stderr.buffer.write(payload)
                    elif kind == 9 and payload == bytes(8):
                        break
                    elif kind != 6:
                        raise RuntimeError((kind, payload[:80]))
                    if len(data) > 128 << 20:
                        raise ValueError("image too large")
    finally:
        proc.kill()
        proc.wait()
if not data.startswith(b"KILNAP02"):
    raise ValueError("no checkpoint or unexpected stdout during initialization")
header_size, count = struct.unpack_from("<II", data, 8)
if count or not 4096 < header_size <= len(data):
    raise ValueError("invalid checkpoint header")
header = data[:header_size]
pos = header_size
runs = []
pages = bytearray()
while True:
    address, flags, length = struct.unpack_from("<QII", data, pos)
    pos += 16
    if not address:
        if length or flags or pos != len(data):
            raise ValueError("invalid checkpoint terminator")
        break
    if length not in (0, 4096) or address % 4096 or flags & ~23:
        raise ValueError("invalid memory page")
    if not length:
        flags |= 32
    if runs and runs[-1][0] + runs[-1][2] == address and runs[-1][1] == flags:
        runs[-1][2] += 4096
    else:
        runs.append([address, flags, 4096])
    pages.extend(data[pos : pos + length])
    pos += length
struct.pack_into("<I", header, 12, len(runs))
for run in runs:
    header.extend(struct.pack("<QII", *run))
header.extend(bytes(-len(header) % 4096))
with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
    folder = Path(tmp)
    (folder / "app").write_bytes(header + pages)
    image = folder / "disk"
    with image.open("wb") as out:
        subprocess.run(
            [
                "docker",
                "run",
                "--rm",
                "-v",
                str(folder.resolve()) + ":/input:ro",
                "alpine:3.24",
                "sh",
                "-ec",
                "apk add -q erofs-utils >&2; mkdir /payload; cp /input/app /payload/app; "
                "mkfs.erofs --quiet -T0 -x-1 /image /payload >&2; cat /image",
            ],
            stdout=out,
            check=True,
        )
    image.chmod(0o600)
    os.replace(image, output)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


manifest = {
    "format": "KILNAP02",
    "source": digest(script),
    "image": digest(output),
    "kernel": digest(root / "vmlinux.wasm"),
    "initrd": digest(root / "app.cpio"),
    "system": digest(root / "store/index.bin"),
    "apps": digest(apps / "index.bin"),
    "ranges": len(runs),
    "bytes": output.stat().st_size,
}
Path(str(output) + ".json").write_text(json.dumps(manifest, indent=2) + "\n")
print(json.dumps(manifest))
