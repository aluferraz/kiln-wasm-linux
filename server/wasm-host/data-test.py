"""End-to-end private disk, lock, promotion and Nix mount checks."""
import os
from pathlib import Path
import selectors
import subprocess
import tempfile
import time

HOST = "build/wasm-host/target/release/kiln-wasm-host"


def command(image):
    return [HOST, "build/kiln.cpio", "--disk", "build/kiln.erofs",
            "--disk", "build/nix/packages.erofs", "--append", "kiln.distro=kiln-agent kiln.nix=1",
            "--data", str(image)]


def denied(image, message=b""):
    run = subprocess.run(command(image), input=b"exit\n", capture_output=True, timeout=20)
    assert run.returncode != 0 and message in run.stderr, run.stderr[-400:]


def boot(image, previous, promote=None):
    start = time.monotonic()
    output = bytearray()
    with subprocess.Popen(command(image), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT) as vm:
        try:
            with selectors.DefaultSelector() as sel:
                sel.register(vm.stdout, selectors.EVENT_READ)
                while b"kiln# " not in output:
                    left = 30 - (time.monotonic() - start)
                    if left <= 0 or not sel.select(left):
                        raise TimeoutError(output[-600:])
                    chunk = os.read(vm.stdout.fileno(), 8192)
                    if not chunk:
                        raise RuntimeError(output[-600:])
                    output.extend(chunk)
            assert all(m in output for m in [b"KILN_NIX_READY", b"KILN_DISK_READY", b"KILN_READY"])
            if promote:
                assert image.stat().st_size == 128 << 20
                assert image.stat().st_blocks * 512 < image.stat().st_size
                assert image.stat().st_mode & 0o077 == 0
                denied(image, b"cannot lock private data disk")
                os.link(image, promote)
                image.unlink()
                denied(promote, b"cannot lock private data disk")
                print("Exclusive lock follows promoted sparse disk")
            script = (b"/run/busybox grep ' /nix ' /proc/mounts\n"
                      b"/run/busybox touch /nix/store/kiln-write-test\n"
                      b"if test -f marker; then /run/busybox cat marker; else echo fresh$((2+3)); fi\n"
                      b"echo saved$((3+4)) > marker\n/run/busybox sync\nexit\n")
            output.extend(vm.communicate(script, timeout=20)[0])
        finally:
            if vm.poll() is None:
                vm.kill()
        assert vm.returncode == 0, output[-600:]
    assert b"/dev/vdc /nix erofs ro," in output and b"Read-only file system" in output, output[-900:]
    assert (b"saved7" if previous else b"fresh5") in output, output[-900:]
    print(image.name, "restored" if previous else "fresh", "overlay, read-only Nix mount, clean exit")


with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    first = root / "alice.img"
    boot(root / "warm.img", False, first)
    boot(root / "bob.img", False)
    boot(first, True)
    invalid = root / "invalid.img"
    invalid.write_bytes(b"preserve")
    denied(invalid, b"expected 128 MiB")
    assert invalid.read_bytes() == b"preserve"
    alias = root / "alias.img"
    alias.symlink_to(first)
    denied(alias)
    alias.unlink()
    os.link(first, alias)
    denied(alias, b"one link")
    alias.unlink()
    Path(str(first) + ".lock").symlink_to("123")
    denied(first, b"locked by another host")
    print("Rejected invalid, symlinked, hard-linked and externally locked images")
