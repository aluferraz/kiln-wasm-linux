#!/usr/bin/env python3
"""Publish a running offline OpenCode guest or benchmark parallel Wasm restores.

    python3 server/checkpoint/portable/test.py save
    python3 server/checkpoint/portable/test.py load --users 4

The image contains a live loopback credential. Keep all outputs private.
"""

import argparse
import hashlib
import json
import os
import re
import secrets
import selectors
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

if __package__:
    from . import guest
else:
    import guest

ROOT = Path(__file__).resolve().parents[3]
WORK = Path(os.environ.get("KILN_TEST_DIR", ROOT / "build/portable")).absolute()
HOST = Path(
    os.environ.get(
        "KILN_TEST_HOST", ROOT / "build/wasm-host/target/release/kiln-wasm-host"
    )
).resolve()
SNAPSHOT = WORK / "snapshot"
MODULES = WORK / "modules"
clock = time.monotonic


def ms(start):
    return round((clock() - start) * 1000, 2)


def emit(event, **data):
    print(json.dumps(dict(event=event, **data), sort_keys=True), flush=True)


def write_report(name, data):
    path = WORK / name
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    tmp.replace(path)


@contextmanager
def launch(mode, logname, source=SNAPSHOT, target=None):
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(WORK),
        "KILN_WASM_COMPACT": "1",
        "KILN_KERNEL": str(WORK / "kernel.wasm"),
        "KILN_WASM_CACHE": str(WORK / "cache"),
        "KILN_WASM_PORTABLE": str(source),
        "KILN_PORTABLE_MODE": mode,
        "KILN_PORTABLE_MODULES": str(MODULES),
        "KILN_WASM_CACHE_STATS": "1",
    }
    if target is not None:
        env["KILN_REPUBLISH"] = str(target)
    argv = [
        HOST,
        WORK / "init.cpio",
        "--disk",
        "build/workstation.erofs",
        "--mem",
        "2048",
        "--append",
        "kiln.distro=kiln-agent",
    ]
    log = WORK / (logname + ".stderr")
    with (
        log.open("wb") as err,
        subprocess.Popen(
            argv,
            cwd=ROOT,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=err,
        ) as vm,
    ):
        try:
            yield vm
        except Exception:
            emit("worker_error", pid=vm.pid, stderr=str(log), status=vm.poll())
            raise
        finally:
            if vm.poll() is None:
                vm.kill()
                vm.wait()
            if logname.startswith("client-"):
                log.unlink(missing_ok=True)


def exchange(vm, command, marker, timeout=180, stamps=None):
    if vm.stdin is None:
        raise RuntimeError("missing guest command channel")
    if command:
        vm.stdin.write(command)
        vm.stdin.flush()
    end = clock() + timeout
    buf = bytearray()
    with selectors.DefaultSelector() as selector:
        selector.register(vm.stdout, selectors.EVENT_READ)
        while selector.select(max(0, end - clock())):
            part = os.read(vm.stdout.fileno(), 65536)
            if not part:
                raise RuntimeError(f"Guest stopped before {marker!r}")
            buf.extend(part)
            if b"OC_FAILURE=" in buf or b"OC_CLIENT_FAILED" in buf:
                raise RuntimeError(
                    "activation failed: "
                    + str(
                        fields(buf.decode(errors="ignore").replace("\r", "")).get(
                            "FAILURE", "exec"
                        )
                    )
                )

            if stamps:
                start, phases = stamps
                for key in ("SEEDED", "AFTER", "RANDOM", "GENERATION", "AUTH"):
                    if key not in phases and b"OC_" + key.encode() in buf:
                        phases[key] = ms(start)
            if len(buf) > 2**20:
                raise RuntimeError("Guest console overflow")
            if marker in buf:
                return buf.decode(errors="replace").replace("\r", "")
    # Never include raw console data or the entropy submission in errors.
    raise TimeoutError(f"Missing {marker!r} after {timeout}s")


def fields(text):
    return dict(re.findall(r"^OC_([A-Z]+)=([A-Za-z0-9]+)$", text, re.MULTILINE))


def data(text, kind):
    response = text.split(kind + "_BEGIN\n", 1)[1].split("\n" + kind + "_END", 1)[0]
    return json.loads(response)["data"]


def finish(vm):
    vm.stdin.close()
    vm.stdin = None
    vm.communicate(timeout=90)
    if vm.returncode:
        raise RuntimeError(f"Publication failed with status {vm.returncode}")


def publish():
    if SNAPSHOT.exists():
        raise FileExistsError(SNAPSHOT)
    wasm = (WORK / "activate").read_bytes()
    start = clock()
    baseline = WORK / "baseline"
    if baseline.exists():
        raise FileExistsError(baseline)
    with launch("save", "save", baseline) as vm:
        exchange(vm, None, b"kiln# ")
        shell = ms(start)
        emit("shell", ms=shell, pid=vm.pid)
        exchange(vm, b"/run/busybox stty -echo && echo STAGE$((40+2))\n", b"STAGE42")
        log = exchange(vm, guest.START.encode(), b"OC_CHECK42", 720)
        emit("service_checked")
        source = fields(log)
        if (
            len(re.findall(r"^OC_AUTH=200$", log, re.MULTILINE)) != 4
            or source["UNAUTH"] != "401"
            or data(log, "LIST") != []
            or int(source["THREADS"]) < 2
            or not re.fullmatch("[0-9a-f]{32}", source["GENERATION"])
        ):
            raise RuntimeError(
                "OpenCode startup, authentication or empty database check failed"
            )
        # Kernel threads have no executable. Every live user process must
        # be running through a64, including the shell replacing init.
        state = exchange(
            vm,
            b"""echo SHELL_PID=$$
for exe in /proc/[0-9]*/exe; do
  [ -e "$exe" ] || continue
  if [ "$exe" -ef /usr/bin/a64 ]; then echo ARM64=$exe; else echo OTHER=$exe; fi
done
echo MAPPED$((40+2))
""",
            b"MAPPED42",
        )
        arm = set(re.findall(r"^ARM64=/proc/(\d+)/exe$", state, re.MULTILINE))
        if (
            "SHELL_PID=1" not in state.splitlines()
            or not {"1", source["PID"]} <= arm
            or "OTHER=" in state
        ):
            raise RuntimeError("Expected only ARM64 guest processes at publication")

        ready = ms(start)
        emit("source_ready", ms=ready, source=source)
        time.sleep(0.25)
        capture = clock()
        finish(vm)
        elapsed = ms(capture)
    # Restore once at publish time, so deferred JIT and worker setup can
    # settle. Never serve a user's request from this intermediate machine.
    with launch("load", "prime", baseline, SNAPSHOT) as vm:
        exchange(vm, guest.stage(wasm), b"STAGE42")
        time.sleep(10)
        for _ in range(3):
            exchange(vm, b"health\n", b"OC_AUTH=200")
        exchange(vm, guest.PARK, b"OC_PARKED")
        time.sleep(0.05)
        capture = clock()
        finish(vm)
        elapsed += ms(capture)
    size = sum(p.stat().st_size for p in SNAPSHOT.rglob("*") if p.is_file())
    if not size:
        raise RuntimeError("Host wrote no snapshot files")
    result = {
        "source": source,
        "shellMs": shell,
        "sourceReadyMs": ready,
        "captureMs": elapsed,
        "totalMs": ms(start),
        "snapshotBytes": size,
        "snapshot": str(SNAPSHOT),
        "modules": str(MODULES),
        "sourceExited": True,
    }
    write_report("ready.json", result)
    emit("published", **result)


def check_probe(text, source, before, label):
    info = fields(text)
    if (
        info.get("AUTH") != "200"
        or info.get("BEFORE") != before
        or info.get("AFTER") != label
        or int(info["THREADS"]) < 2
        or not re.fullmatch("[0-9a-f]{32}", info["RANDOM"])
        or any(info[k] != source[k] for k in ("PID", "GENERATION"))
    ):
        raise RuntimeError(f"Restored service or filesystem mismatch for {label}")
    return info


def worker(index, source, barrier):
    label = "user" + str(index) + secrets.token_hex(6)
    try:
        barrier.wait()
        start = clock()
        with launch("load", f"load-{index}") as vm:
            phases = {}
            log = exchange(
                vm, guest.restore(label), b"OC_AUTH=200", stamps=(start, phases)
            )
            ready = ms(start)
            log += "\n" + exchange(vm, guest.mark(label), b"OC_PROBE42")
            status = Path(f"/proc/{vm.pid}/status")
            if status.exists():
                rss = int(re.search(r"VmRSS:\s+(\d+)", status.read_text())[1])
            else:
                rss = int(
                    subprocess.check_output(["ps", "-p", str(vm.pid), "-o", "rss="])
                )
            info = check_probe(log, source, "absent", label)
            if "OC_SEEDED" not in log.splitlines():
                raise RuntimeError("Missing Linux reseed confirmation")
            emit("restored", worker=index, readyMs=ready, phasesMs=phases, pid=vm.pid)
            barrier.wait()
            write = clock()
            created = data(exchange(vm, guest.create(label), b"CREATE_END"), "CREATE")
            create_ms = ms(write)
            if created["title"] != label:
                raise RuntimeError("Session creation mismatch")
            # Check only after *every* user has mutated the guest filesystem
            # and service database. Keep all guests alive through verification.
            barrier.wait()
            check = clock()
            log = exchange(vm, guest.verify(label), b"OC_PROBE42")
            rows = data(log, "LIST")
            again = check_probe(log, source, label, label)
            if (
                len(rows) != 1
                or rows[0]["title"] != label
                or rows[0]["id"] != created["id"]
                or again["RANDOM"] == info["RANDOM"]
            ):
                raise RuntimeError("Session isolation or entropy check failed")
            result = {
                "worker": index,
                "workerRssKiB": rss,
                "hostPid": vm.pid,
                "guestPid": int(info["PID"]),
                "threads": int(info["THREADS"]),
                "readyMs": ready,
                "phasesMs": phases,
                "createMs": create_ms,
                "verifyMs": ms(check),
                "totalMs": ms(start),
                "randomDigest": hashlib.sha256(info["RANDOM"].encode()).hexdigest(),
                "label": label,
                "sessionId": created["id"],
            }
            barrier.wait()
            return result
    except BaseException:
        barrier.abort()
        raise


def benchmark(users):
    source = json.loads((WORK / "ready.json").read_text())["source"]
    start = clock()
    barrier = threading.Barrier(users, timeout=240)
    with ThreadPoolExecutor(max_workers=users) as pool:
        futures = [pool.submit(worker, i, source, barrier) for i in range(users)]
        errors = [error for f in futures if (error := f.exception()) is not None]
        if errors:
            raise next(
                (e for e in errors if not isinstance(e, threading.BrokenBarrierError)),
                errors[0],
            )
        results = [f.result() for f in futures]
    digests = {r["randomDigest"] for r in results}
    if len(digests) != users:
        raise RuntimeError("Restored guests repeated the first random sample")
    for path in WORK.glob("load-*.json"):
        prior = json.loads(path.read_text())
        if any(r["randomDigest"] in digests for r in prior["workers"]):
            raise RuntimeError("A previous run produced the same random sample")
    row = {
        "users": users,
        "workers": results,
        "wallMs": ms(start),
        "isolated": True,
        "slowestReadyMs": max(r["readyMs"] for r in results),
    }
    write_report(f"load-{users}.json", row)
    emit("verified", **row)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["save", "load"])
    parser.add_argument("--users", type=int, choices=[1, 2, 4], default=1)
    args = parser.parse_args()
    os.umask(0o077)
    WORK.mkdir(parents=True, exist_ok=True)
    if args.mode == "save":
        publish()
    else:
        benchmark(args.users)
