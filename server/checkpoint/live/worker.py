"""One offline Linux PID namespace per source or restored Wasmtime host."""

import base64
import hashlib
import json
import os
import re
import select
import signal
import subprocess
import sys
import time
from pathlib import Path

import guest

clock = time.monotonic


def ms(start):
    return round((clock() - start) * 1000, 2)


def read(fd, marker, timeout=120, stamps=None):
    end = clock() + timeout
    buf = bytearray()
    while clock() < end:
        if not select.select([fd], [], [], min(1, max(0, end - clock())))[0]:
            continue
        chunk = os.read(fd, 65536)
        if not chunk:
            break
        buf.extend(chunk)
        if stamps is not None:
            for k in ("SEEDED", "AFTER", "RANDOM", "GENERATION", "AUTH"):
                if k not in stamps[1] and b"OC_" + k.encode() in buf:
                    stamps[1][k] = ms(stamps[0])
        if len(buf) > 2**20:
            raise RuntimeError("guest output overflow")
        if marker in buf:
            return buf.decode(errors="replace").replace("\r", "")
    raise RuntimeError(f"missing guest completion {marker!r}")


def fields(text):
    return dict(re.findall(r"^OC_([A-Z]+)=([A-Za-z0-9]+)$", text, re.MULTILINE))


def api_result(text, kind):
    payload = text.split(kind + "_BEGIN\n", 1)[1].split("\n" + kind + "_END", 1)[0]
    return json.loads(payload)["data"]


def criu(*args, pass_fds=()):
    p = subprocess.run(
        ["criu", *args, "-D", str(root), "-W", "/tmp", "-o", "cr.log", "--shell-job"],
        pass_fds=pass_fds,
        check=False,
    )
    if p.returncode:
        log = Path("/tmp/cr.log").read_text().splitlines()
        print("\n".join(log[-15:]), file=sys.stderr)
        raise RuntimeError("CRIU failed")


def fingerprint():
    return {
        "machine": os.uname().machine,
        "kernel": os.uname().release,
        "criu": subprocess.check_output(["criu", "--version"], text=True).strip(),
        "host": hashlib.sha256(Path("/host").read_bytes()).hexdigest(),
        "diskSize": Path("/disk").stat().st_size,
        "diskModified": Path("/disk").stat().st_mtime_ns,
        "initrd": hashlib.sha256(Path("/initrd").read_bytes()).hexdigest(),
        "wasm": hashlib.sha256(Path("/kernel").read_bytes()).hexdigest(),
    }


def publish():
    start = clock()
    root.mkdir(mode=0o700)
    Path("/tmp/cache").mkdir(mode=0o700)
    os.chown("/tmp/cache", 65534, 65534)
    env = {
        "PATH": "/bin:/usr/bin",
        "KILN_WASM_COMPACT": "1",
        "KILN_KERNEL": "/kernel",
        "KILN_WASM_MMAP": "off",
        "KILN_WASM_CACHE": "/tmp/cache",
        "RAYON_NUM_THREADS": "3",
    }
    # Leave low PID slots free for CRIU in each fresh namespace.
    for _ in range(32):
        subprocess.run(["true"], check=True)
    p = subprocess.Popen(
        [
            "setpriv",
            "--reuid=65534",
            "--regid=65534",
            "--clear-groups",
            "--bounding-set=-all",
            "--no-new-privs",
            "/host",
            "/initrd",
            "--disk",
            "/disk",
            "--mem",
            "2048",
            "--append",
            "kiln.distro=kiln-agent",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        env=env,
    )
    try:
        src, dst = p.stdout.fileno(), p.stdin.fileno()
        read(src, b"kiln# ")
        wasm = base64.b64encode(Path("/reseed").read_bytes()).decode()
        cmd = f"echo {wasm} | /run/busybox base64 -d >/run/seed; /run/busybox chmod 700 /run/seed; /run/busybox stty -echo; echo TTY=$?; echo STAGE$((40+2))\n"
        os.write(dst, cmd.encode())
        stage = read(src, b"STAGE42")
        if "TTY=0" not in stage:
            raise RuntimeError("guest echo still enabled")
        os.write(dst, guest.START.encode())
        log = read(src, b"OC_CHECK42", 720)
        info = fields(log)
        if (
            len(re.findall(r"^OC_AUTH=200$", log, re.MULTILINE)) != 4
            or info.get("AUTH") != "200"
            or info.get("UNAUTH") != "401"
            or int(info["THREADS"]) < 2
            or api_result(log, "LIST") != []
            or len(info["GENERATION"]) != 32
        ):
            raise RuntimeError("source health or empty database check failed")
        ready = ms(start)
        meta = {
            "fingerprint": fingerprint(),
            "source": info,
            "pid": p.pid,
            "initializationMs": ready,
            "pipes": [os.readlink(f"/proc/self/fd/{fd}") for fd in [src, dst]],
        }
        time.sleep(0.35)
        begin = clock()
        criu("dump", "-t", str(p.pid))
        if p.wait(timeout=8) != -signal.SIGKILL or Path(f"/proc/{p.pid}").exists():
            raise RuntimeError("source still running")
        meta.update(
            sourceKilled=True,
            dumpMs=ms(begin),
            bytes=sum(f.stat().st_size for f in root.iterdir()),
        )
        (root / "ready.tmp").write_text(json.dumps(meta))
        (root / "ready.tmp").rename(root / "ready.json")
        print(json.dumps(meta))
    finally:
        p.kill()
        p.wait()


mode, name = sys.argv[1:3]
if not re.fullmatch("[a-zA-Z0-9_-]{1,48}", name):
    raise ValueError("bad image name")
root = Path("/store") / name
if mode == "dump":
    publish()


def usage(pid):
    fields = {}
    for line in Path(f"/proc/{pid}/smaps_rollup").read_text().splitlines():
        if ":" in line:
            key, val = line.split(":", 1)
            if key in ("Rss", "Pss", "Private_Dirty", "Private_Clean"):
                fields[key] = int(val.strip().split()[0])
    return fields


def total_pss():
    # PID namespace includes only this controller, the restored host and
    # (when running) CRIU's pager. A completed pager may exit mid-sample.
    total = 0
    for entry in Path("/proc").iterdir():
        if entry.name.isdecimal():
            try:
                total += usage(entry.name)["Pss"]
            except (FileNotFoundError, ProcessLookupError):
                pass
    return total


def emit(**report):
    print(json.dumps(report), flush=True)


def restore(label, method):
    lazy = method != "eager"
    guest.probe(label)
    start = clock()
    meta = json.loads((root / "ready.json").read_text())
    if not meta["sourceKilled"] or meta["fingerprint"] != fingerprint():
        raise RuntimeError("snapshot requires its matching host and completed dump")
    outs, ins = meta["pipes"]
    src, o = os.pipe()
    i, dst = os.pipe()
    # Host descriptors and the metadata volume are private to this launch.
    # The CRIU image directory itself stays read-only even with lazy paging.
    begin = clock()
    if lazy:
        subprocess.run(
            [
                "kiln-pager" if method == "demand" else "criu",
                "lazy-pages",
                "-D",
                str(root),
                "-W",
                "/tmp",
                "-o",
                "lazy.log",
                "-d",
            ],
            check=True,
        )
    criu(
        "restore",
        *(["--lazy-pages"] if lazy else []),
        "-d",
        "--pidfile",
        "/tmp/pid",
        "--inherit-fd",
        f"fd[{i}]:{ins}",
        "--inherit-fd",
        f"fd[{o}]:{outs}",
        pass_fds=(i, o),
    )
    elapsed = ms(begin)
    os.close(o)
    os.close(i)
    pid = int(Path("/tmp/pid").read_text())
    status = Path(f"/proc/{pid}/status").read_text()
    if not re.search(r"^Uid:\s+65534\s", status, re.MULTILINE) or not re.search(
        r"^CapEff:\s+0+$", status, re.MULTILINE
    ):
        raise RuntimeError("unexpected worker privileges")
    os.write(dst, base64.b64encode(os.urandom(64)) + b" " + label.encode() + b"\n")
    milestones = {}
    log = read(src, b"OC_PROBE42", stamps=(start, milestones))
    ready = ms(start)
    data = fields(log)
    if (
        "OC_SEEDED" not in log
        or data.get("AUTH") != "200"
        or data.get("BEFORE") != "absent"
        or data.get("AFTER") != label
        or int(data["THREADS"]) < 2
        or any(meta["source"][k] != data[k] for k in ["PID", "GENERATION"])
    ):
        raise RuntimeError("restored guest failed identity, entropy or HTTP checks")
    emit(
        event="ready",
        criuMs=elapsed,
        authenticatedMs=ready,
        milestones=milestones,
        pid=pid,
        guest=data,
        memoryKiB=usage(pid),
        lazy=lazy,
    )
    if mode == "console":
        # Trusted operator console only. The CLI attaches to the restored
        # guest-local service. Do not print the inherited loopback password.
        os.write(
            dst,
            b"""PS1='kiln# '; oc() { OPENCODE_PASSWORD="$nonce" OPENCODE_SERVER_PASSWORD="$nonce" /opt/opencode/bin/opencode "$@" --server "http://127.0.0.1:$port" 3>&-; }
""",
        )
        while True:
            incoming = select.select([src, 0], [], [])[0]
            for fd in incoming:
                payload = os.read(fd, 4096)
                if not payload:
                    return
                target = 1 if fd == src else dst
                while payload:
                    payload = payload[os.write(target, payload) :]
    for line in sys.stdin:
        command = line.strip()
        if command == "stop":
            break
        if command == "sample":
            emit(event="sample", memoryKiB=usage(pid), namespacePssKiB=total_pss())
        elif command == "create":
            os.write(dst, f"create {label}\n".encode())
            result = api_result(read(src, b"CREATE_END"), "CREATE")
            if result["title"] != label:
                raise RuntimeError("session title mismatch")
            emit(event="created", title=label, id=result["id"])
        elif command == "check":
            os.write(dst, b"sessions\n")
            rows = api_result(read(src, b"LIST_END"), "LIST")
            os.write(dst, guest.probe(label).encode())
            again = fields(read(src, b"OC_PROBE42"))
            if (
                len(rows) != 1
                or rows[0]["title"] != label
                or again.get("BEFORE") != label
                or again.get("AUTH") != "200"
                or again.get("GENERATION") != data["GENERATION"]
            ):
                raise RuntimeError("cross-user isolation check failed")
            emit(event="checked", title=label, id=rows[0]["id"], memoryKiB=usage(pid))
        elif command.startswith("new "):
            title = command[4:]
            if not re.fullmatch(r"[A-Za-z0-9 ._-]{1,96}", title):
                raise ValueError("invalid session title")
            os.write(dst, f"create '{title}'\n".encode())
            result = api_result(read(src, b"CREATE_END"), "CREATE")
            if result["title"] != title:
                raise RuntimeError("session title mismatch")
            emit(event="created", title=title, id=result["id"])
        elif command == "list":
            os.write(dst, b"sessions\n")
            emit(event="sessions", sessions=api_result(read(src, b"LIST_END"), "LIST"))
        else:
            raise ValueError("unknown operation")
    os.kill(pid, signal.SIGKILL)


if mode in ("restore", "console"):
    restore(sys.argv[3], sys.argv[4])
