"""Exercise late attachment across two fresh VMs, including stale probe pages."""
import fcntl
import os
from pathlib import Path
import signal
import select
import shutil
import socket
import subprocess
import tempfile
import time

HOST = os.environ.get("KILN_TEST_HOST", "build/wasm-host/target/release/kiln-wasm-host")


def attach(address, request):
    with socket.socket(socket.AF_UNIX) as peer:
        peer.settimeout(5)
        peer.connect(str(address))
        peer.sendall(request)
        with peer.makefile("rb") as reply:
            return reply.readline(100)


def boot(root, fresh):
    address = root / "bind.sock"
    image = root / "person.img"
    args = [HOST, "build/kiln.cpio", "--disk", "build/kiln.erofs",
            "--append", "kiln.distro=kiln-agent", "--late-data", str(address)]
    dev = "vdb" if fresh else "vdc"
    if not fresh:
        # A valid ext4 inode already attached read-only must never become
        # the new writable disk, even if its path is otherwise canonical.
        reserved = root / "readonly.img"
        shutil.copyfile(image, reserved)
        args += ["--disk", str(reserved)]
    with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT) as vm:
        def console(cmd=None):
            if cmd:
                vm.stdin.write(cmd.encode() + b"\n")
                vm.stdin.flush()
            end = time.monotonic() + 30
            output = bytearray()
            while not output.endswith(b"kiln# "):
                if not select.select([vm.stdout], [], [], max(0, end - time.monotonic()))[0]:
                    raise TimeoutError(output[-800:])
                chunk = os.read(vm.stdout.fileno(), 4096)
                assert chunk, output[-800:]
                output.extend(chunk)
            return output.replace(b"\r", b"")

        try:
            assert b"KILN_READY" in console()
            assert address.stat().st_mode & 0o777 == 0o600
            out = console(f"cat /sys/block/{dev}/size")
            assert b"\n262144\n" in out, out
            out = console(f"busybox dd if=/dev/{dev} bs=4096 count=1 2>/dev/null | busybox od -x")
            assert b"0000000 0000 0000" in out, out
            for request in (b"relative\n", b"/bad\xff\n", b"\n", b"/tmp/../no\n",
                            f"{image}\nextra\n".encode(), f"{root}/missing/img\n".encode()):
                assert attach(address, request) == b"ERR\n"
            if not fresh:
                assert attach(address, f"{reserved}\n".encode()) == b"ERR\n"
                alias = root / "alias"
                alias.symlink_to(image)
                assert attach(address, f"{alias}\n".encode()) == b"ERR\n"
                alias.unlink()
                os.link(image, alias)
                assert attach(address, f"{alias}\n".encode()) == b"ERR\n"
                alias.unlink()
                alias.symlink_to(root)
                assert attach(address, f"{alias}/person.img\n".encode()) == b"ERR\n"
                with image.open("rb") as other:
                    fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    assert attach(address, f"{image}\n".encode()) == b"ERR\n"
            if fresh:
                assert not image.exists()
            os.kill(vm.pid, signal.SIGSTOP)
            os.waitpid(vm.pid, os.WUNTRACED)
            os.kill(vm.pid, signal.SIGCONT)
            assert attach(address, f"{image}\n".encode()) == b"OK\n"
            with image.open("rb") as other:
                try:
                    fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    raise AssertionError("missing exclusive lock")
                except BlockingIOError:
                    pass
            try:
                attach(address, f"{root}/other.img\n".encode())
                raise AssertionError("listener still open")
            except (ConnectionRefusedError, FileNotFoundError):
                pass
            out = console(f"mkdir -p /tmp/d; busybox mount -t ext4 /dev/{dev} /tmp/d && echo MOUNT$((1+2))")
            assert b"\nMOUNT3\n" in out, out
            if fresh:
                out = console("echo saved$((13+4)) > /tmp/d/probe; sync")
            out = console("cat /tmp/d/probe")
            assert b"\nsaved17\n" in out, out
            assert b"\nDONE4\n" in console("busybox umount /tmp/d && echo DONE$((2+2))")
            vm.communicate(b"exit\n", timeout=10)
            assert vm.returncode == 0 and not address.exists()
            print("late ext4", "created" if fresh else "restored", "and cleanly unmounted")
        finally:
            if vm.poll() is None:
                vm.kill()


with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    boot(root, True)
    boot(root, False)
