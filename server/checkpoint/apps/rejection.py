"""Unsupported state must not replace a known-good published image."""

import os
import subprocess
import sys
import tempfile
from pathlib import Path

publish = Path(__file__).with_name("publish.py")
with tempfile.TemporaryDirectory() as d:
    root = Path(d)
    target = root / "app.img"
    target.write_bytes(b"previous")
    for case, setup in [
        ("open file", "held=open('/etc/passwd')"),
        (
            "active thread",
            "import threading; threading.Thread(target=threading.Event().wait, daemon=True).start()",
        ),
    ]:
        script = root / "handler.py"
        script.write_text(setup + "\ninput()\n")
        result = subprocess.run(
            [sys.executable, publish, target, script], capture_output=True, timeout=60
        )
        assert (
            result.returncode and b"application has unsupported state" in result.stderr
        ), result.stderr
        assert target.read_bytes() == b"previous"
        print(case, "rejected")
    source = Path(os.environ["KILN_APP_IMAGE"])
    target.write_bytes(source.read_bytes()[:-512])
    Path(str(target) + ".json").write_bytes(Path(str(source) + ".json").read_bytes())
    result = subprocess.run(
        ["build/pool/target/release/kiln-broker"],
        env=dict(
            os.environ, KILN_APP_IMAGE=str(target), KILN_ENGINE="task", KILN_STATE=d
        ),
        capture_output=True,
        timeout=5,
    )
    assert result.returncode and b"incompatible image" in result.stderr, result.stderr
    print("damaged image rejected")
