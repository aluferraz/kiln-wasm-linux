"""Measure fresh Wasmtime processes from spawn through a real BusyBox shell."""
import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import tempfile
import time

HOST = "build/wasm-host/target/release/kiln-wasm-host"


def run(directory, mode):
    env = dict(os.environ, KILN_WASM_CACHE="off" if mode == "disabled" else directory,
               KILN_WASM_CACHE_STATS="1")
    output = bytearray()
    start = time.monotonic()
    with subprocess.Popen([HOST, "build/kiln.cpio"], env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as child:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)

                def wait_for(marker):
                    while marker not in output:
                        left = 30 - (time.monotonic() - start)
                        if left <= 0 or not selector.select(left):
                            raise TimeoutError(output[-500:])
                        chunk = os.read(child.stdout.fileno(), 8192)
                        if not chunk:
                            raise RuntimeError(output[-500:])
                        output.extend(chunk)
                    return round(1000 * (time.monotonic() - start), 2)

                shell = wait_for(b"kiln# ")
                child.stdin.write(b"uname -s; cat /proc/sys/kernel/random/boot_id; echo CHECK$((3+4))\n")
                child.stdin.flush()
                command = wait_for(b"CHECK7")
                output.extend(child.communicate(b"poweroff -f\n", timeout=10)[0])
        finally:
            if child.poll() is None:
                child.kill()
        if child.returncode:
            raise RuntimeError(output[-500:])

    identity = re.search(rb"\nLinux\r?\n([a-f0-9-]{36})\r?\nCHECK7", output)
    assert identity, output[-500:]
    reports = [json.loads(line) for line in output.splitlines()
               if line.startswith(b'{"') and b'kiln_module_cache' in line]
    # Cold Cranelift compilation now re-execs the host before disk attach.
    # The first kernel report belongs to a separate compiler lifetime.
    kernels, total = reports[:-1], reports[-1]
    assert len(kernels) == (2 if mode == "populate" else 1), reports
    assert all(r["kiln_module_cache"] == "kernel" for r in kernels)
    kernel = kernels[0]
    if len(kernels) == 2:
        assert kernel["misses"] == 1 and kernels[1]["hits"] == 1
        total["misses"] += kernel["misses"]
    assert kernel["kiln_module_cache"] == "kernel" and total["kiln_module_cache"] == "exit"
    if mode == "reuse":
        assert kernel["hits"] == 1 and total["hits"] >= 2 and total["misses"] == 0
    elif mode == "populate":
        assert total["misses"] >= 2 and kernel["hits"] == 0
    else:
        assert total["misses"] == total["hits"] == 0
    size = sum(f.stat().st_size for f in Path(directory).rglob("*") if f.is_file())
    row = dict(mode=mode, shellMs=shell, commandMs=command, kernelMs=round(sum(r["kernel_ms"] for r in kernels), 2),
               hits=total["hits"], misses=total["misses"], cacheBytes=size,
               bootId=identity.group(1).decode(), exit=child.returncode)
    print(json.dumps(row), flush=True)
    return row["bootId"]


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        modes = ["disabled", "populate", "reuse", "reuse", "reuse", "disabled"]
        ids = [run(directory, mode) for mode in modes]
        assert len(set(ids)) == len(ids), "Guest boot ID repeated"
