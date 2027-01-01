"""Launch fresh containers together, then hold all guests through isolated writes."""

import argparse
import json
import secrets
import select
import statistics
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RUN = Path(__file__).resolve().with_name("run")


def receive(p, event):
    if not select.select([p.stdout], [], [], 150)[0]:
        raise TimeoutError(event)
    line = p.stdout.readline()
    if not line:
        raise RuntimeError(f"worker exited during {event}")
    data = json.loads(line)
    if data["event"] != event:
        raise RuntimeError("out of order")
    return data


def batch(name, n, method):
    workers = []
    labels = [secrets.token_hex(8) for _ in range(n)]

    def ready(pair):
        p, t = pair
        result = receive(p, "ready")
        result["launchToResponseMs"] = round(1000 * (time.monotonic() - t), 2)
        return result

    def all_send(line, event):
        for p, _ in workers:
            p.stdin.write((line + "\n").encode())
            p.stdin.flush()
        return [receive(p, event) for p, _ in workers]

    def require(ok):
        if not ok:
            raise RuntimeError("restored user or snapshot mismatch")

    try:
        for label in labels:
            start = time.monotonic()
            p = subprocess.Popen(
                [RUN, "restore", name, label, method],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
            )
            workers.append((p, start))
        with ThreadPoolExecutor(n) as pool:
            results = list(pool.map(ready, workers))
        wall = round(1000 * (time.monotonic() - workers[0][1]), 2)
        require(len({r["guest"]["GENERATION"] for r in results}) == 1)
        require(len({r["guest"]["RANDOM"] for r in results}) == n)
        created = all_send("create", "created")
        require(len({r["id"] for r in created}) == n)
        checks = all_send("check", "checked")
        for label, r, c in zip(labels, created, checks):
            require(label == r["title"] == c["title"] and r["id"] == c["id"])
        # Allow CRIU background page-in, sampling all workers while they coexist.
        time.sleep(3)
        samples = all_send("sample", "sample")
        for r, c, s in zip(results, checks, samples):
            r["guestThreads"] = int(r.pop("guest")["THREADS"])
            r["checkedKiB"] = c["memoryKiB"]
            r["settledKiB"] = s["memoryKiB"]
        return {
            "users": n,
            "method": method,
            "allAuthenticatedMs": wall,
            "medianLaunchMs": statistics.median(
                r["launchToResponseMs"] for r in results
            ),
            "meanSettledPssMiB": round(
                statistics.mean(s["memoryKiB"]["Pss"] for s in samples) / 1024, 2
            ),
            "meanNamespacePssMiB": round(
                statistics.mean(s["namespacePssKiB"] for s in samples) / 1024, 2
            ),
            "isolatedSessions": len(checks),
            "workers": results,
        }
    finally:
        for p, _ in workers:
            p.stdin.close()
        for p, _ in workers:
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                p.terminate()
                p.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument(
        "--users", type=int, nargs="+", default=[1, 2, 4], choices=range(1, 9)
    )
    parser.add_argument(
        "--method", choices=["lazy", "eager", "demand"], default="demand"
    )
    args = parser.parse_args()
    runs = []
    for n in args.users:
        runs.append(batch(args.name, n, args.method))
        print("verified", n, "restores", file=sys.stderr)
    print(json.dumps({"warmPool": 0, "runs": runs}, indent=2))
