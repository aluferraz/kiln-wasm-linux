#!/usr/bin/env python3
"""Probe guest-local OpenCode readiness and live Linux task counts."""

import argparse
import json
import os
from pathlib import Path
import re
import selectors
import signal
import subprocess
import time

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / "build/oc-snap"

# The launcher supplies the Kiln execution flags and disables model fetches,
# updates and file watching. Keep the random credential inside Linux. The
# service uses stdin lifetime in --stdio mode, so hold its FIFO open.
START = r"""
umask 077
b=/run/busybox
nonce=$($b dd if=/dev/urandom bs=32 count=1 2>/dev/null | $b base64)
[ "${#nonce}" = 44 ] || exit 1
export OPENCODE_PASSWORD="$nonce" OPENCODE_SERVER_PASSWORD="$nonce"
unset nonce
$b mkfifo /run/oc-in || exit 1
exec 3<>/run/oc-in
opencode serve --stdio --hostname 127.0.0.1 --port 0 <&3 3>&- >/run/oc-ready 2>/run/oc-err &
pid=$!
echo OC_PID=$pid
threads() { kill -0 "$pid" || exit 1; set -- /proc/$pid/task/*; [ -d "$1" ] || exit 1; echo OC_THREADS=$#; }
while ! [ -s /run/oc-ready ]; do threads; $b sleep 2; done
port=$($b sed -n 's/^{"url":"http:\/\/127\.0\.0\.1:\([0-9]*\)"}$/\1/p' /run/oc-ready)
case "$port" in *[!0-9]*|'') exit 1 ;; esac
[ "$port" -gt 0 ] && [ "$port" -le 65535 ] || exit 1
echo OC_PORT=$port
url=http://127.0.0.1:$port/api/info
probe() {
  printf 'user = "opencode:%s"\n' "$OPENCODE_PASSWORD" | /run/curl -q --config - --noproxy '*' --max-time 180 -sS -o /dev/null -w "OC_$1=%{http_code}\n" "$url"
}
probe AUTH
/run/curl -q --noproxy '*' --max-time 30 -sS -o /dev/null -w 'OC_UNAUTH=%{http_code}\n' "$url"
threads
$b grep -E '^(Name|State|Threads|VmRSS):' /proc/$pid/status
echo OC_CHECK$((20+22))
"""


def wait_for(vm, marker, seconds):
    deadline = time.monotonic() + seconds
    output = bytearray()
    with selectors.DefaultSelector() as sel:
        sel.register(vm.stdout, selectors.EVENT_READ)
        while sel.select(max(0, deadline - time.monotonic())):
            chunk = os.read(vm.stdout.fileno(), 8192)
            if not chunk:
                raise RuntimeError(
                    f"Guest exited before {marker!r}. Last output {output[-500:]!r}"
                )
            output.extend(chunk)
            if marker in output:
                return output.decode(errors="replace").replace("\r", "")
    raise TimeoutError(f"Timed out before {marker!r}. Last output {output[-500:]!r}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--hold", type=int, default=0, help="Keep the healthy VM alive for N seconds"
    )
    parser.add_argument(
        "--concurrent-python",
        action="store_true",
        help="run zero-reserve restores while OpenCode serves on a separate VM",
    )
    opts = parser.parse_args()
    WORK.mkdir(exist_ok=True, mode=0o700)
    # No inherited credentials, private disk, host mounts, or network bridge.
    env = dict(
        PATH="/usr/bin:/bin",
        HOME=str(WORK),
        KILN_WASM_COMPACT="1",
        KILN_WASM_CACHE=str(WORK / "cache"),
    )
    command = [
        "build/wasm-host/target/release/kiln-wasm-host",
        "build/kiln.cpio",
        "--disk",
        "build/workstation.erofs",
        "--mem",
        "2048",
        "--append",
        "kiln.distro=kiln-agent",
    ]
    start = time.monotonic()
    with subprocess.Popen(
        command,
        cwd=ROOT,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    ) as vm:
        try:
            wait_for(vm, b"kiln# ", 60)
            vm.stdin.write(START.encode())
            vm.stdin.flush()
            output = wait_for(vm, b"OC_CHECK42", 720)

            def values(key):
                matches = re.findall(rf"^{key}=(\d+)$", output, re.M)
                if not matches:
                    raise AssertionError(f"Missing {key}")
                return list(map(int, matches))

            counts = values("OC_THREADS")
            status = re.search(r"^Threads:\s+(\d+)$", output, re.M)
            if not status or int(status[1]) != counts[-1]:
                raise AssertionError(
                    "Thread counts differ between task directory and status"
                )
            result = dict(
                seconds=round(time.monotonic() - start, 3),
                pid=values("OC_PID")[0],
                port=values("OC_PORT")[0],
                authenticated=values("OC_AUTH")[0],
                anonymous=values("OC_UNAUTH")[0],
                maxSampledThreads=max(counts),
                liveThreads=counts[-1],
                singleThreadAtProbe=counts[-1] == 1,
            )
            if result["authenticated"] != 200 or result["anonymous"] not in (401, 403):
                raise AssertionError(
                    "Unexpected guest-local OpenCode authentication response"
                )
            if opts.concurrent_python:
                with (WORK / "concurrent.json").open("w") as out:
                    subprocess.run(
                        ["python3", "server/app-bench.py"],
                        cwd=ROOT,
                        stdout=out,
                        check=True,
                        timeout=240,
                    )
                result["concurrentPythonRestores"] = json.loads(
                    (WORK / "concurrent.json").read_text()
                )["uniqueNonces"]
            # Live control only. SIGCONT resumes this exact host, retaining all
            # of its guest threads, memory, credentials and open sockets.
            stopped = time.monotonic()
            vm.send_signal(signal.SIGSTOP)
            try:
                time.sleep(0.5)
                state = subprocess.check_output(
                    ["ps", "-p", str(vm.pid), "-o", "stat="]
                )
                if not state.strip().startswith(b"T"):
                    raise AssertionError(f"Host failed to stop: {state!r}")
            finally:
                resumed = time.monotonic()
                vm.send_signal(signal.SIGCONT)
            vm.stdin.write(b"probe RESUME; threads; echo OC_CONT$((20+22))\n")
            vm.stdin.flush()
            output = wait_for(vm, b"OC_CONT42", 200)
            result.update(
                stoppedMs=round(1000 * (resumed - stopped), 2),
                resumeToProbeMs=round(1000 * (time.monotonic() - resumed), 2),
                resumedAuth=values("OC_RESUME")[0],
                resumedThreads=values("OC_THREADS")[0],
            )
            if result["resumedAuth"] != 200:
                raise AssertionError(f"Unhealthy OpenCode after SIGCONT: {result}")
            print(json.dumps(result), flush=True)
            if opts.hold > 0:
                time.sleep(opts.hold)
            vm.communicate(b"kill $pid; exit\n", timeout=20)
            if vm.returncode:
                raise RuntimeError(f"Host exited with status {vm.returncode}")
        finally:
            if vm.poll() is None:
                vm.kill()
                vm.wait()


if __name__ == "__main__":
    main()
