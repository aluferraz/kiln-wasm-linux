#!/usr/bin/env python3
"""Benchmark restored Python HTTP calls with no prestarted Linux workers.

Run from the repository root with KILN_NIXOS_DIR, KILN_APPS and KILN_APP_IMAGE
set. KILN_TEST_BIN overrides the broker. RSS includes shared pages per process.
"""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import itertools
import json
import os
from pathlib import Path
import secrets
import socket
from statistics import median
import subprocess
import tempfile
import threading
import time

HOST = "site.example"
FUNCTIONS = {
    "python": {
        "workspace": "temporary",
        "argv": ["/usr/bin/a64", "--kiln-resume", "/snapshot/app"],
    }
}


def rss(pid):
    """Sample the broker and its direct worker children in one ps invocation."""
    output = subprocess.check_output(["ps", "-axo", "pid=,ppid=,rss="], text=True)
    broker = 0
    workers = []
    for row in output.splitlines():
        child, parent, kib = map(int, row.split())
        if child == pid:
            broker = kib * 1024
        elif parent == pid:
            workers.append(kib * 1024)
    if not broker:
        raise RuntimeError("broker missing from ps")
    return broker, workers


def benchmark(process, port, secret):
    def request(user, payload=None):
        headers = {
            "Host": HOST,
            "X-Kiln-User": user,
            "X-Kiln-Gateway": secret,
            "Content-Type": "application/json",
        }
        body = (
            None
            if payload is None
            else json.dumps({"function": "python", "stdin": json.dumps(payload) + "\n"})
        )
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        start = time.perf_counter()
        try:
            if body is None:
                connection.request("GET", "/pool", headers=headers)
            else:
                connection.request("POST", "/invoke", body, headers)
            response = connection.getresponse()
            raw = response.read()
            end = time.perf_counter()
            if response.status != 200:
                raise RuntimeError(f"HTTP {response.status}: {raw[:300]!r}")
            return json.loads(raw), start, end
        finally:
            connection.close()

    deadline = time.monotonic() + 30
    while True:
        if process.poll() is not None:
            raise RuntimeError(f"broker exited with {process.returncode}")
        try:
            status, _, _ = request("probe")
            break
        except ConnectionError:
            if time.monotonic() > deadline:
                raise TimeoutError("broker did not start")
            time.sleep(0.05)
    if status["warm"]:
        raise RuntimeError("unexpected warm reserve")

    numbers = itertools.count(1)
    nonces = set()
    template = None

    def batch(count, hold=0, mib=0):
        nonlocal template
        barrier = threading.Barrier(count + 1, timeout=10)

        def invoke(value):
            barrier.wait()
            result = request(
                f"user{value}", {"value": value, "hold_ms": hold, "mib": mib}
            )
            return value, result

        samples = []
        with ThreadPoolExecutor(max_workers=count) as pool:
            calls = [pool.submit(invoke, next(numbers)) for _ in range(count)]
            barrier.wait()
            while hold and not any(call.done() for call in calls):
                broker, workers = rss(process.pid)
                if len(workers) == count and min(workers) > 0:
                    samples.append((broker, workers))
                time.sleep(0.025)

        requests = []
        starts, ends = [], []
        for call in calls:
            value, (reply, start, end) = call.result()
            if reply["warm"] is not False or reply["exitCode"] != 0:
                raise RuntimeError(f"unexpected worker result: {str(reply)[:300]}")
            output = json.loads(reply["stdout"])
            if output["value"] != 2 * value:
                raise ValueError(f"wrong result for user{value}")
            for key in ("nonce", "template"):
                if not isinstance(output[key], str) or not output[key]:
                    raise ValueError(f"missing {key} token")
            if template is None:
                template = output["template"]
            if template != output["template"] or output["nonce"] in nonces:
                raise ValueError("template changed or invocation nonce repeated")
            nonces.add(output["nonce"])
            starts.append(start)
            ends.append(end)
            requests.append(
                dict(
                    httpMs=round((end - start) * 1000, 3),
                    timingUs=reply.get("timingUs"),
                    workerRssBytes=reply.get("workerRssBytes"),
                )
            )

        elapsed = max(ends) - min(starts)
        result = dict(
            concurrency=count,
            wallMs=round(elapsed * 1000, 3),
            callsPerSecond=round(count / elapsed, 2),
            requests=requests,
        )
        if hold:
            if not samples:
                raise RuntimeError(f"no simultaneous RSS samples for {count} workers")
            broker, workers = max(samples, key=lambda pair: sum(pair[1]))
            result.update(
                holdMs=hold,
                mibPerWorker=mib,
                simultaneousSamples=len(samples),
                peakWorkersRssBytes=sum(workers),
                workerRssAtPeakBytes=workers,
                brokerRssAtWorkerPeakBytes=broker,
                peakBrokerRssBytes=max(b for b, _ in samples),
                medianWorkersRssBytes=median(sum(w) for _, w in samples),
            )
        return result

    def series(count, repeats):
        batches = [batch(count) for _ in range(repeats)]
        return dict(
            concurrency=count,
            batches=batches,
            medianHttpMs=median(r["httpMs"] for b in batches for r in b["requests"]),
            medianCallsPerSecond=median(b["callsPerSecond"] for b in batches),
        )

    levels = (1, 2, 4)
    idle, workers = rss(process.pid)
    if workers:
        raise RuntimeError("unexpected live worker before first request")
    report = dict(
        warmReserve=0,
        persistent=False,
        idleBrokerRssBytes=idle,
        startupMs=round(1000 * (time.monotonic() - process.started), 2),
    )
    report["firstFreshState"] = batch(1)
    report["unloaded"] = series(1, 6)
    report["concurrent"] = [series(n, 3) for n in levels]
    report["memory"] = [batch(n, 500, mib) for n in levels for mib in (0, 8)]
    report["templateSha256"] = hashlib.sha256(template.encode()).hexdigest()
    report["uniqueNonces"] = len(nonces)
    report["finalBrokerRssBytes"], workers = rss(process.pid)
    if workers:
        raise RuntimeError("workers still alive after final response")
    return report


def main():
    secret = secrets.token_hex(32)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        registry = root / "functions.json"
        registry.write_text(json.dumps(FUNCTIONS))
        env = dict(
            os.environ,
            PORT=str(port),
            KILN_STATE=str(root / "state"),
            KILN_ENGINE="task",
            KILN_FUNCTIONS=str(registry),
            KILN_WARM="0",
            KILN_PERSIST="0",
            KILN_CAPACITY="4",
            KILN_ORIGIN="https://" + HOST,
            KILN_GATEWAY_SECRET=secret,
            KILN_TIMEOUT_MS="45000",
        )
        binary = env.get("KILN_TEST_BIN", "build/pool/target/release/kiln-broker")
        started = time.monotonic()
        process = subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL)
        try:
            process.started = started
            report = benchmark(process, port, secret)
        finally:
            process.terminate()
            try:
                process.wait(timeout=20)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
