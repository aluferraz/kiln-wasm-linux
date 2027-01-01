"""Guest-only OpenCode setup and the post-checkpoint protocol."""

import base64
import runpy
import secrets
from pathlib import Path

LIVE = Path(__file__).resolve().parents[1] / "live"
commands = runpy.run_path(str(LIVE / "guest.py"))
probe = commands["probe"]
START, delimiter, _ = commands["START"].partition("\nresume() {")
if not delimiter:
    raise RuntimeError("Unrecognized live guest protocol")
START += "\necho OC_CHECK$((20+22))\n"

# The shell is PID 1. A foreground client holds an open, idle TCP connection
# and blocks on its inherited console until a fresh host supplies entropy.
PARK = rb"""
auth=$(printf 'opencode:%s' "$nonce" | $b base64)
printf '%s\nGET /api/info HTTP/1.1\r\nHost: 127.0.0.1:%s\r\nAuthorization: Basic %s\r\nConnection: close\r\n\r\n' "$port" "$port" "$auth" >/run/request
unset auth
/run/activate || echo OC_CLIENT_FAILED
"""


def stage(wasm):
    if not wasm.startswith(b"\0asm"):
        raise ValueError("Expected compiled client")
    encoded = base64.b64encode(wasm).decode("ascii")
    lines = ["/run/busybox stty -echo", ": >/run/b64"]
    for i in range(0, len(encoded), 480):
        lines.append("echo " + encoded[i : i + 480] + " >>/run/b64")
    lines.append(
        "/run/busybox base64 -d /run/b64 >/run/activate && /run/busybox chmod 700 /run/activate && echo STAGE$((40+2))"
    )
    return ("\n".join(lines) + "\n").encode()


def restore(label):
    probe(label)
    return secrets.token_hex(64).encode() + b"\n"


def mark(label):
    probe(label)
    return f"identity; echo OC_BEFORE=$(if [ -e /tmp/oc-branch ]; then echo present; else echo absent; fi); echo {label} >/tmp/oc-branch; read -r x </tmp/oc-branch; echo OC_AFTER=$x; echo OC_RANDOM=$(token); echo OC_PROBE$((20+22))\n".encode()


def create(label):
    probe(label)
    return f"create {label}\n".encode()


def verify(label):
    return ("sessions\n" + probe(label)).encode()
