"""Operator-side API. Each context owns one isolated, disposable OpenCode VM."""

import json
import re
import secrets
import select
import subprocess
import threading
import time
from contextlib import AbstractContextManager
from pathlib import Path


class OpenCode(AbstractContextManager):
    """Keep a single guest for the lifetime of a trusted user's interaction."""

    def __init__(self, version, method="demand"):
        if not re.fullmatch("[a-zA-Z0-9_-]{1,48}", version) or method not in (
            "lazy",
            "demand",
            "eager",
        ):
            raise ValueError("invalid snapshot or method")
        self.command = [
            str(Path(__file__).resolve().with_name("run")),
            "restore",
            version,
            secrets.token_hex(16),
            method,
        ]
        self.lock = threading.Lock()
        self.process = None

    def __enter__(self):
        if self.process is not None:
            raise RuntimeError("context already open")
        start = time.monotonic()
        self.process = subprocess.Popen(
            self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE
        )
        try:
            self.ready = self._exchange(None, "ready")
            self.startup_ms = round((time.monotonic() - start) * 1000, 2)
            return self
        except BaseException:
            self.close()
            raise

    def _exchange(self, line, expected):
        with self.lock:
            if self.process is None:
                raise RuntimeError("closed guest")
            if line is not None:
                self.process.stdin.write(line.encode() + b"\n")
                self.process.stdin.flush()
            if not select.select([self.process.stdout], [], [], 150)[0]:
                raise TimeoutError(f"OpenCode {expected} timeout")
            raw = self.process.stdout.readline()
            if not raw:
                raise RuntimeError(f"worker exited while waiting for {expected}")
            response = json.loads(raw)
            if response.get("event") != expected:
                raise RuntimeError("out-of-order response")
            return response

    def sessions(self):
        return self._exchange("list", "sessions")["sessions"]

    def create(self, title):
        if not re.fullmatch("[a-zA-Z0-9 ._-]{1,96}", title) or title.strip() != title:
            raise ValueError("expected a short ASCII session title")
        return self._exchange("new " + title, "created")["id"]

    def memory_kib(self):
        return self._exchange("sample", "sample")["memoryKiB"]

    def close(self):
        with self.lock:
            if self.process is None:
                return
            proc, self.process = self.process, None
            try:
                proc.stdin.close()
                proc.wait(timeout=8)
            except (BrokenPipeError, subprocess.TimeoutExpired):
                proc.terminate()
                proc.wait(timeout=10)
            finally:
                proc.stdout.close()

    def __exit__(self, *args):
        self.close()
