#!/usr/bin/env python3
"""Boot the NixOS systemd generation and exercise its read-only app layer."""
import argparse
import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]


def read_until(vm, marker, timeout=120):
    deadline = time.monotonic() + timeout
    output = bytearray()
    with selectors.DefaultSelector() as selector:
        selector.register(vm.stdout, selectors.EVENT_READ)
        while selector.select(max(0, deadline - time.monotonic())):
            data = os.read(vm.stdout.fileno(), 8192)
            if not data:
                raise RuntimeError(f"VM closed before {marker!r}, status {vm.poll()}")
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
            output.extend(data)
            if marker in output:
                return output.decode(errors="replace").replace("\r", "")
    raise TimeoutError(f"Missing {marker!r} after {timeout}s")


def check(vm, command, *expected):
    # The terminal echoes input. Construct markers in the guest so echo
    # alone can never satisfy a check, even when long commands wrap.
    line = r"printf '\nCHECK_%s\n' START; " + command + r"""; printf '\nCHECK_%s_%s\n' "$?" END"""
    vm.stdin.write((line + "\n").encode())
    vm.stdin.flush()
    response = read_until(vm, b"_END\r\n", 60)
    _, start, output = response.partition("\nCHECK_START\n")
    if not start or "\nCHECK_0_END\n" not in output:
        raise AssertionError(f"Guest command failed: {command}")
    for item in expected:
        if item not in output.splitlines():
            raise AssertionError(f"Missing {item!r} from {command}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--system", type=Path, default=ROOT / "build/nixos-trim")
    parser.add_argument("--apps", type=Path, default=ROOT / "build/nixos-apps/store")
    parser.add_argument("--mem", type=int, default=128, help="guest memory in MiB")
    parser.add_argument("--stats", action="store_true", help="report image and Wasm cache statistics")
    args = parser.parse_args()
    system = args.system.resolve()
    top = (system / "toplevel").read_text().strip()
    env = dict(os.environ, KILN_KERNEL=str(system / "vmlinux.wasm"), KILN_WASM_COMPACT="1")
    if args.stats:
        env.update(KILN_IMAGE_STATS="1", KILN_WASM_CACHE_STATS="1")
    command = [
        ROOT / "build/wasm-host/target/release/kiln-wasm-host", system / "init.cpio",
        "--disk", system / "store", "--disk", args.apps.resolve(), "--mem", str(args.mem),
        "--append", "systemd.getty_auto=0 systemd.show_status=1 kiln.apps=1",
    ]
    start = time.monotonic()
    with subprocess.Popen(command, cwd=ROOT, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as vm:
        try:
            read_until(vm, b"kiln# ")
            prompt = time.monotonic() - start
            rss = int(subprocess.check_output(["ps", "-p", str(vm.pid), "-o", "rss="]))
            check(vm, "systemctl is-system-running --wait && systemctl --failed --no-pager"
                  " && systemctl is-active multi-user.target", "running", "0 loaded units listed.", "active")
            settled = time.monotonic() - start
            check(vm, "uname -m && cat /proc/1/comm /etc/os-release && readlink /run/current-system",
                  "aarch64", "systemd", "ID=nixos", 'VERSION_ID="26.11"', top)
            check(vm, "hello && command -v python3 && python3 -c 'print(6*7)'"
                  " && jq -M -n '21+22' && echo kiln-apps | rg --color never '^kiln-apps$'",
                  "Hello, world!", "/nix/store/.kiln-bin/python3", "42", "43", "kiln-apps")
            check(vm, "! LC_ALL=C touch /nix/store/.kiln-test-write",
                  "touch: cannot touch '/nix/store/.kiln-test-write': Read-only file system")
            tail = vm.communicate(b"/run/busybox poweroff -f\n", timeout=20)[0]
            sys.stdout.buffer.write(tail)
            if vm.returncode != 0:
                raise RuntimeError(f"Host exited with status {vm.returncode}")
        finally:
            if vm.poll() is None:
                vm.kill()
                vm.wait()

    summary = dict(promptSeconds=round(prompt, 3), systemCheckedSeconds=round(settled, 3),
                   hostRssAtPromptKiB=rss, guestMiB=args.mem, failedUnits=0)
    if args.stats:
        images = [json.loads(line) for line in re.findall(rb"KILN_IMAGE_STATS exit (\{[^\n]+\})", tail)]
        if len(images) != 2 or any(image["errors"] for image in images):
            raise AssertionError(f"Missing or erroneous final disk statistics: {images}")
        summary["images"] = images
    print("KILN_NIXOS_TEST", json.dumps(summary, sort_keys=True))


if __name__ == "__main__":
    main()
