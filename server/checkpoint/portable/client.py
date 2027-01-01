"""Direct operator interface for a private, disposable OpenCode Wasm guest."""

import argparse
import os
import re
import secrets
import select
import sys
from contextlib import contextmanager

if __package__:
    from . import test as runtime
else:
    import test as runtime


class OpenCode:
    def __init__(self, vm, ready_ms):
        self.vm = vm
        self.ready_ms = ready_ms

    def sessions(self):
        text = runtime.exchange(self.vm, b"sessions\n", b"LIST_END")
        return runtime.data(text, "LIST")

    def create(self, title):
        if not re.fullmatch("[A-Za-z0-9 ._-]{1,96}", title) or title.strip() != title:
            raise ValueError("expected a short ASCII session title")
        text = runtime.exchange(self.vm, f"create '{title}'\n".encode(), b"CREATE_END")
        session = runtime.data(text, "CREATE")
        if session["title"] != title:
            raise RuntimeError("unexpected session")
        return session["id"]

    def console(self):
        # Local, trusted guest root. The CLI targets the restored loopback API.
        self.vm.stdin.write(b"""PS1='kiln# '; oc() { OPENCODE_PASSWORD="$nonce" OPENCODE_SERVER_PASSWORD="$nonce" /opt/opencode/bin/opencode "$@" --server "http://127.0.0.1:$port" 3>&-; }
""")
        self.vm.stdin.flush()
        while True:
            for fd in select.select([self.vm.stdout.fileno(), 0], [], [])[0]:
                chunk = os.read(fd, 4096)
                if not chunk:
                    return
                while chunk:
                    chunk = chunk[
                        os.write(1 if fd else self.vm.stdin.fileno(), chunk) :
                    ]


@contextmanager
def restore():
    start = runtime.clock()
    with runtime.launch("load", "client-" + secrets.token_hex(8)) as vm:
        response = runtime.exchange(
            vm, runtime.guest.restore("Client"), b"OC_AUTH=200", timeout=30
        )
        if "OC_SEEDED" not in response.splitlines():
            raise RuntimeError("restore did not reseed")
        yield OpenCode(vm, runtime.ms(start))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["console", "list", "prepare"])
    args = parser.parse_args()
    os.umask(0o077)
    with restore() as app:
        print(f"OpenCode authenticated in {app.ready_ms} ms", file=sys.stderr)
        if args.command == "console":
            app.console()
        if args.command == "list":
            print(app.sessions())
