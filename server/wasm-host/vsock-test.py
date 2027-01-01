#!/usr/bin/env python3
"""Verify scanout, XTest keys, and independent sessiond streams in one Linux VM."""
import concurrent.futures
import os
from pathlib import Path
import socket
import struct
import subprocess
import tempfile
import threading
import time


def words(*values):
    return struct.pack(f"<{len(values)}I", *values)


def receive(sock, count):
    data = sock.recv(count, socket.MSG_WAITALL)
    if len(data) != count:
        raise EOFError(f"received {len(data)} of {count} bytes")
    return data


def execute(path, command, stdin=b""):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(25)
        client.connect(path)
        data = words(0, 80, 24, 0) + b"/root\0/bin/sh\0-c\0" + command.encode() + b"\0"
        client.sendall(words(1, len(data)) + data)
        output = bytearray()
        while True:
            kind, length = struct.unpack("<II", receive(client, 8))
            assert length <= 65536
            body = receive(client, length)
            if kind == 6:
                for offset in range(0, len(stdin), 16384):
                    chunk = stdin[offset:offset + 16384]
                    client.sendall(words(2, len(chunk)) + chunk)
                client.sendall(words(3, 0))
            elif kind == 7:
                output.extend(body)
            elif kind == 9:
                assert body == words(0, 0), (command, body, output[:100])
                return output
            else:
                raise RuntimeError((command, kind, body[:100]))


def drain(display):
    try:
        while display.recv(65536):
            pass
    except OSError:
        pass


def check(vm, listeners, path):
    for sock in listeners:
        sock.settimeout(60)
    with listeners[0].accept()[0] as keyboard, listeners[1].accept()[0] as display:
        display.settimeout(30)
        assert receive(display, 24) == words(1024, 640, 0, 0, 1024, 640)
        assert len(receive(display, 1024 * 640 * 4)) == 2621440
        threading.Thread(target=drain, args=(display,), daemon=True).start()
        print("Received 1024x640 XDamage frame", flush=True)
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results = pool.map(lambda cmd: execute(path, cmd), [
                "hello; /nix/bin/jq -r .system /nix/manifest.json",
                "head -c 524288 /dev/zero",
            ])
            assert next(results) == b"Hello, world!\naarch64-linux\n"
            assert next(results) == bytes(524288)
        print("Concurrent ARM64 Nix program and 512 KiB output passed", flush=True)
        assert execute(path, "wc -c", bytes(1048576)).strip() == b"1048576"
        print("Guest accepted 1 MiB of framed stdin", flush=True)
        # Xterm runs in /root/work. Check the effect of XTest input via
        # an independent process, without echoing the command to hvc0.
        execute(path, "i=0; until DISPLAY=:0 xwininfo -root -tree | grep -Eq "
                      "'Kiln / terminal.*[0-9]{3}x[0-9]{3}'; do "
                      "i=$((i+1)); [ $i -lt 100 ] || exit 1; sleep 0.1; done")
        time.sleep(0.5)
        for key in [*map(ord, 'touch kilnkey'), 0xff0d]:
            keyboard.sendall(words(3, key, 1, 3, key, 0))
        execute(path, "i=0; until test -f /root/work/kilnkey; do "
                      "i=$((i+1)); [ $i -lt 100 ] || exit 1; sleep 0.1; done")
        print("XTest typed a command into the guest terminal", flush=True)
        vm.communicate(b"exit\n", timeout=20)
        assert vm.returncode == 0, vm.returncode


def main():
    root = Path(__file__).resolve().parents[2]
    host = root / "build/wasm-host/target/release/kiln-wasm-host"
    args = [host, "build/kiln.cpio", "--disk", "build/workstation.erofs",
            "--disk", "build/nix/packages.erofs", "--append",
            "kiln.distro=kiln-desktop kiln.nix=1 kiln.sessions=1"]
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        path = tmp + "/sessions"
        env = dict(os.environ, KILN_SESSIONS_SOCKET=path)
        with socket.socket(socket.AF_UNIX) as keyboard, socket.socket(socket.AF_UNIX) as display:
            for name, sock in [("INPUT", keyboard), ("DISPLAY", display)]:
                env[f"KILN_{name}_SOCKET"] = tmp + "/" + name
                sock.bind(tmp + "/" + name)
                sock.listen(1)
            with subprocess.Popen(args, cwd=root, env=env, stdin=subprocess.PIPE) as vm:
                try:
                    check(vm, [keyboard, display], path)
                finally:
                    if vm.poll() is None:
                        vm.kill()
            assert not os.path.exists(path)


if __name__ == "__main__":
    main()
