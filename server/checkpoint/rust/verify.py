"""Boot real Rust Linux guests, measuring cold and warm code caches separately."""
import json
import os
from pathlib import Path
import re
import selectors
import statistics
import subprocess
import tempfile
import time

HOST = os.environ.get("KILN_TEST_HOST", "build/wasm-host/target/release/kiln-wasm-host")
UUID = rb"[a-f0-9-]{36}"


def boot(env, mode, *args, initrd="build/kiln.cpio"):
    start = time.monotonic()
    output = bytearray()
    with subprocess.Popen([HOST, initrd, *args], env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as child:
        try:
            with selectors.DefaultSelector() as sel:
                sel.register(child.stdout, selectors.EVENT_READ)
                while b"kiln# " not in output:
                    remaining = 60 - (time.monotonic() - start)
                    if remaining <= 0 or not sel.select(remaining):
                        raise TimeoutError(output[-500:])
                    data = os.read(child.stdout.fileno(), 8192)
                    if not data:
                        raise RuntimeError(output[-500:])
                    output.extend(data)
            shell = round(1000 * (time.monotonic() - start), 2)
            rss = int(subprocess.check_output(["ps", "-o", "rss=", "-p", str(child.pid)]))
            output.extend(child.communicate(
                b"test ! -e /tmp/probe && echo CLEAN$((4+3))\n"
                b"echo guest >/tmp/probe && cat /tmp/probe\n"
                b"cat /proc/sys/kernel/random/boot_id /proc/sys/kernel/random/uuid /proc/uptime\n"
                b"poweroff -f\n", timeout=15)[0])
        finally:
            if child.poll() is None:
                child.kill()
    out = output.replace(b"\r", b"")
    assert child.returncode == 0 and b"\nCLEAN7\n" in out and b"\nguest\n" in out, out[-1200:]
    identity = re.search(rb"\n(" + UUID + rb")\n(" + UUID + rb")\n([0-9.]+) ", out)
    assert identity and 0 <= float(identity[3]) < 60, out[-1000:]
    reports = [json.loads(line) for line in out.splitlines() if line.startswith(b'{"kiln_')
               or line.startswith(b'{"bytes":') and b'kiln_checkpoint' in line]
    snapshots = [r for r in reports if "kiln_checkpoint" in r]
    assert [r["kiln_checkpoint"] for r in snapshots] == ([] if mode == "normal" else [mode])
    row = dict(mode=mode, shellMs=shell, rssKiB=rss, bootId=identity[1].decode(),
               randomUuid=identity[2].decode(), uptime=float(identity[3]))
    if snapshots:
        row.update(checkpointMs=round(snapshots[0]["ms"], 3), size=snapshots[0]["bytes"])
    print(json.dumps(row), flush=True)
    return row


with tempfile.TemporaryDirectory() as root:
    directory = Path(root, "early")
    normal = dict(os.environ, KILN_WASM_CACHE=str(Path(root, "cache")))
    normal.pop("KILN_WASM_CHECKPOINT", None)
    enabled = dict(normal, KILN_WASM_CHECKPOINT=str(directory),
                   KILN_WASM_CACHE=str(Path(root, "checkpoint-cache")))
    # Each variant has distinct Wasm exports. Warm each independently.
    rows = [boot(normal, "normal"), boot(enabled, "captured")]
    image, = directory.glob("*.kcp")
    original = image.read_bytes()
    assert len(original) == rows[1]["size"] and image.stat().st_mode & 0o077 == 0
    for _ in range(5):
        rows.extend([boot(enabled, "restored"), boot(normal, "normal")])
    assert image.read_bytes() == original
    for mode in ("normal", "restored"):
        times = [r["shellMs"] for r in rows[2:] if r["mode"] == mode]
        rss = [r["rssKiB"] for r in rows[2:] if r["mode"] == mode]
        print(json.dumps(dict(mode=mode, warmMedianShellMs=statistics.median(times),
                              warmMedianRssKiB=statistics.median(rss))))
    rows.append(boot(enabled, "captured", "--append", "kiln.changed=1"))
    rows.append(boot(enabled, "captured", "--mem", "384"))
    padded = Path(root, "padded.cpio")
    padded.write_bytes(Path("build/kiln.cpio").read_bytes() + bytes(512))
    rows.append(boot(enabled, "captured", initrd=padded))
    assert len(list(directory.glob("*.kcp"))) == 4
    # Copy only the portable file into a fresh directory and rebuild code
    # from Wasm without the native module cache.
    copied = Path(root, "copied")
    copied.mkdir(mode=0o700)
    (copied / image.name).write_bytes(original)
    rows.append(boot(dict(enabled, KILN_WASM_CHECKPOINT=str(copied),
                          KILN_WASM_CACHE="off"), "restored"))
    assert len({r[k] for r in rows for k in ("bootId", "randomUuid")}) == len(rows) * 2
    for damaged in (original[:-1], original[:-1] + bytes([original[-1] ^ 1])):
        image.write_bytes(damaged)
        result = subprocess.run([HOST, "build/kiln.cpio"], env=enabled, capture_output=True, timeout=15)
        assert result.returncode and b"invalid checkpoint" in result.stderr, result.stderr[-500:]
