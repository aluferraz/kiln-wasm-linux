#!/usr/bin/env python3
"""Drive the guest hvc0, verify output, and require a clean Linux shutdown."""
import json
import os
from pathlib import Path
import re
import select
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
BIN = ROOT / "build/wasm-host/target/release/kiln-wasm-host"
PROMPT = b"kiln# "


def check(mode):
    args = [BIN, "build/init.cpio" if mode == "arm64" else "build/kiln.cpio"]
    if mode == "desktop":
        args.extend(["--disk", "build/workstation.erofs", "--disk", "build/nix/packages.erofs",
                     "--append", "kiln.distro=kiln-desktop", "--append", "kiln.nix=1"])
    start = time.monotonic()
    with subprocess.Popen(args, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as vm:
        def read(command=None):
            if command:
                vm.stdin.write((command + "\n").encode())
                vm.stdin.flush()
            output = bytearray()
            while not output.endswith(PROMPT):
                timeout = 90 - (time.monotonic() - start)
                if timeout <= 0 or not select.select([vm.stdout], [], [], timeout)[0]:
                    raise TimeoutError(output.decode(errors="replace"))
                chunk = os.read(vm.stdout.fileno(), 16384)
                if not chunk:
                    raise RuntimeError(f"lost console: {output!r}")
                output.extend(chunk)
            value = output[:-len(PROMPT)].decode(errors="replace").replace("\r", "")
            print(value, end="", flush=True)
            return value

        def require(body, expression):
            if not re.search(expression, body, re.M):
                raise RuntimeError(f"{expression} absent from {body!r}")

        try:
            boot = read()
            ready = time.monotonic()
            require(boot, r"^KILN_READY$")
            require(read("uname -a"), r"^Linux kiln \S+-kiln .* (wasm|aarch64) GNU/Linux$")
            require(read("id"), r"^uid=0\(root\)")
            require(read("printf 'Kiln test' | wc -c"), r"^\s*9$")
            if mode == "arm64":
                hot = read("KILN_JIT_STATS=1 /opt/arm64/hot")
                require(hot, "^748b1260ef498e34$")
                require(hot, r"^kiln jit blocks=[1-9]\d* retired=8000\d+$")
                require(read("/opt/arm64/busybox uname -m"), "^aarch64$")
                require(read("/opt/arm64/mmcheck"), "demand paging, eviction and fork isolation passed")
                require(read("/opt/arm64/threads"), "total=4000 mutex=4000 tls=99,21,24")
                require(read("/opt/arm64/share"), "shared anonymous and file mappings passed")
                require(read("/opt/arm64/fork"), "child pthread and exec passed")
            if mode == "desktop":
                require(boot, "^KILN_NIX_READY$")
                require(read("hello"), "^Hello, world!$")
                require(read("uname -m"), "^aarch64$")
                while True:
                    tree = read("xwininfo -root -tree")
                    if re.search(r'"Kiln / terminal".*\d{3}x\d{3}', tree):
                        break
                    time.sleep(1)
                require(tree, '"Kiln panel"')
                require(tree, '"bspwm"')
            rss = int(subprocess.check_output(["ps", "-o", "rss=", "-p", str(vm.pid)]))
            output, _ = vm.communicate(b"exit\n", timeout=20)
            if vm.returncode != 0:
                raise RuntimeError(f"unclean shutdown {vm.returncode} {output!r}")
            print(json.dumps(dict(mode=mode, promptMs=round((ready-start)*1000),
                                  totalMs=round((time.monotonic()-start)*1000),
                                  beforeExitRssKiB=rss, status=vm.returncode)), flush=True)
        finally:
            if vm.poll() is None:
                vm.kill()


if __name__ == "__main__":
    for mode in sys.argv[1:] or ["base", "arm64"]:
        if mode not in ["base", "arm64", "desktop"]:
            raise SystemExit("usage: smoke.py [base|arm64|desktop] ...")
        check(mode)
