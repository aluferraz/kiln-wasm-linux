#!/usr/bin/env python3
"""Offline test of the guest Chromium page controlled through the guest Qwen MCP driver."""
import base64
import json
import os
from pathlib import Path
import re
import select
import runpy
import socket
import struct
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
protocol = runpy.run_path(str(Path(__file__).with_name("vsock-test.py")))
execute = protocol["execute"]
receive = protocol["receive"]
words = protocol["words"]


class GuestProcess:
    def __init__(self, path, *argv):
        self.client = socket.socket(socket.AF_UNIX)
        self.client.settimeout(90)
        self.client.connect(path)
        self.pending = bytearray()
        data = words(0, 80, 24, 0) + b"/root\0" + b"".join(s.encode() + b"\0" for s in argv)
        self.send(1, data)
        self.read(6)

    def send(self, kind, data=b""):
        self.client.sendall(words(kind, len(data)) + data)

    def read(self, expected):
        while True:
            kind, length = struct.unpack("<II", receive(self.client, 8))
            if length > 65536:
                raise ValueError("excessive frame size")
            data = receive(self.client, length)
            if kind == expected:
                return data
            if kind != 8:
                raise RuntimeError((kind, data[:150]))
            print("Guest stderr", data[:180].decode(errors="replace"), flush=True)

    def rpc(self, method, ident=None, **params):
        message = dict(jsonrpc="2.0", method=method, params=params)
        if ident is not None:
            message["id"] = ident
        self.send(2, json.dumps(message).encode() + b"\n")
        if ident is None:
            return
        while b"\n" not in self.pending:
            self.pending.extend(self.read(7))
            if len(self.pending) > 6 << 20:
                raise ValueError("excessive Qwen response")
        line, _, self.pending = self.pending.partition(b"\n")
        reply = json.loads(line)
        assert reply.get("id") == ident and "error" not in reply, str(reply)[:200]
        result = reply["result"]
        assert not result.get("isError"), str(result)[:200]
        return result

    def call(self, ident, name, **args):
        return self.rpc("tools/call", ident, name=name, arguments=dict(scope="desktop", **args))


def check(vm, path):
    start = time.monotonic()

    def mark(stage):
        rss = int(subprocess.check_output(["ps", "-o", "rss=", "-p", str(vm.pid)]))
        print(json.dumps(dict(stage=stage, elapsedMs=round((time.monotonic()-start)*1000),
                              rssKiB=rss)), flush=True)

    def wait_title(pattern):
        while time.monotonic() - start < 200:
            tree = execute(path, "DISPLAY=:0 xwininfo -root -tree").decode()
            match = re.search(pattern, tree)
            if match:
                return match
            time.sleep(1)
        raise TimeoutError("window title never matched " + pattern)

    # Wait for the console and verify the guest is offline before launching.
    output = b""
    while not output.endswith(b"kiln# "):
        if not select.select([vm.stdout], [], [], 30)[0]:
            raise TimeoutError("no console")
        data = os.read(vm.stdout.fileno(), 8192)
        if not data:
            raise EOFError(output)
        output += data
    time.sleep(.5)
    execute(path, 'test ! -e /sys/class/net/eth0')
    wait_title(r'"Kiln / terminal".*\d{3}x\d{3}')
    mark("xterm")
    browser = GuestProcess(path, "/opt/kiln-browser/chromium")
    browser.send(3)
    match = wait_title(r'"Kiln notes 0".*?(\d+)x(\d+)\+(\d+)\+(\d+)')
    print(match.group(), flush=True)
    mark("Chromium local page")
    w, h, x, y = map(int, match.groups())
    driver = GuestProcess(path, "/qwen/qwen", "mcp", "--direct")
    result = driver.rpc("initialize", 1, protocolVersion="2025-06-18", capabilities={},
                        clientInfo={"name": "kiln", "version": "1"})
    print(result["serverInfo"], flush=True)
    driver.rpc("notifications/initialized")

    def capture(ident, name):
        screenshot = driver.call(ident, "get_screenshot")
        item = next(v for v in screenshot["content"] if v["type"] == "image")
        assert item["mimeType"] == "image/png"
        png = base64.b64decode(item["data"], validate=True)
        assert png.startswith(b"\x89PNG\r\n\x1a\n") and struct.unpack(">II", png[16:24]) == (1024, 640)
        (ROOT / "build/wasm-host" / name).write_bytes(png)
        return png

    before = capture(2, "guest.png")
    mark("Qwen X11 screenshot")
    driver.call(3, "click", x=x+w//2, y=y+h//2)
    text = "Rust guest input"
    driver.call(4, "type_text", text=text)
    wait_title(f'"Kiln notes {len(text)}"')
    mark("Verified Chromium input via title")
    after = capture(5, "guest-after.png")
    assert after != before
    driver.send(3)
    driver.client.close()
    browser.client.close()
    vm.communicate(b"exit\n", timeout=30)
    assert vm.returncode == 0, vm.returncode


def main():
    args = ["build/wasm-host/target/release/kiln-wasm-host", "build/kiln.cpio",
            "--disk", "build/workstation.erofs", "--mem", "2048",
            "--append", "kiln.distro=kiln-desktop kiln.sessions=1"]
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        path = tmp + "/sessions"
        env = dict(os.environ, KILN_SESSIONS_SOCKET=path)
        with subprocess.Popen(args, cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as vm:
            try:
                check(vm, path)
            finally:
                if vm.poll() is None:
                    vm.kill()


if __name__ == "__main__":
    main()
