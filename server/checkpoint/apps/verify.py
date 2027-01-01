"""Compare published Python state against ordinary Python in the same guest."""

import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time

binary = Path(
    os.getenv("KILN_TEST_BIN", "build/pool/target/release/kiln-broker")
).resolve()
base = Path(__file__).resolve().parent
registry = json.loads((base / "functions.json").read_text())
registry["control"] = {
    "workspace": "temporary",
    "argv": ["python3", "-I", "-S", "-c", (base / "handler.py").read_text()],
}
registry["disk"] = {"workspace": "private", "argv": registry["python"]["argv"]}

with tempfile.TemporaryDirectory() as d:
    root = Path(d).resolve()
    config = root / "functions.json"
    config.write_text(json.dumps(registry))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = dict(
        os.environ,
        PORT=str(port),
        KILN_ENGINE="task",
        KILN_FUNCTIONS=str(config),
        KILN_STATE=str(root / "state"),
        KILN_WARM="0",
        KILN_PERSIST="1",
    )
    proc = subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL)
    try:
        end = time.monotonic() + 25
        while time.monotonic() < end:
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
            try:
                c.request("GET", "/")
                res = c.getresponse()
                cookie = res.getheader("set-cookie").split(";")[0]
                res.read()
                break
            except ConnectionError:
                if proc.poll() is not None:
                    raise RuntimeError("broker exited")
                time.sleep(0.05)
        else:
            raise TimeoutError("broker not ready")
        times = {}
        generation = None
        seen = set()
        templates = set()
        for name in [
            "python",
            "control",
            "python",
            "control",
            "disk",
            "python",
            "control",
        ]:
            t = time.monotonic()
            c.request(
                "POST",
                "/invoke",
                json.dumps(dict(function=name, stdin='{"value":21}')),
                {"Cookie": cookie, "Content-Type": "application/json"},
            )
            response = c.getresponse()
            data = response.read()
            times.setdefault(name, []).append(round((time.monotonic() - t) * 1000, 2))
            assert response.status == 200, data[:300]
            r = json.loads(data)
            assert not r["warm"] and r["exitCode"] == 0, r
            out = json.loads(r["stdout"])
            assert out["value"] == 42 and out["nonce"] not in seen
            seen.add(out["nonce"])
            if name == "control":
                assert out["template"] not in templates
            else:
                if generation is None:
                    generation = out["template"]
                assert generation == out["template"]
            templates.add(out["template"])
        print(
            json.dumps(dict(httpMs=times, nonces=len(seen), templates=len(templates)))
        )
    finally:
        proc.terminate()
        proc.wait(timeout=10)
