# One Linux guest per request

Use the task profile for short functions. It starts a small Wasm init,
mounts the NixOS generation and optional applications, then waits for one
request. The interactive profile runs NixOS activation and systemd instead.
Both use the same ARM64 store and Wasm kernel. Neither needs Node at runtime.

## Build

Use a trusted machine with Nix, Docker supporting Linux ARM64, the usual
[Kiln tools](../README.md) and [Rust server dependencies](README.md).
From the repository root after Kiln setup, run the following.

```sh
npm run arm64
npm run kiln-os
npm --prefix web ci
userspace/nixos/build.sh python3 jq ripgrep
python3 userspace/nixos/test.py --stats
python3 userspace/nixos/bundle.py --apps build/nixos-apps/store build/functions
python3 userspace/nixos/bundle.py --verify build/functions
KILN_TEST_BIN="$PWD/build/functions/run" python3 server/task-test.py
build/functions/run
```

Open http://127.0.0.1:14175/ and run counter twice. Use Ctrl-C to stop.
For the full console, use `KILN_ENGINE=nixos build/functions/run`.
Use `KILN_BASE_ONLY=1` during the build and omit `--apps` for a smaller
release. The example tests require the three applications. See the
[generation recipe](../userspace/nixos/SYSTEM.md) for pinned inputs and
license metadata. Authenticate release.json before relying on its hashes.
The native launcher and host must match the destination platform.

## Plug in functions

Set KILN_FUNCTIONS to an absolute path to operator-owned JSON before
starting the broker. This replaces the demo registry. Changes take effect
on restart. The client names a function and supplies UTF-8 standard input.
Only configured guest executables and arguments can run through this API.

```json
{
  "double": {"workspace":"temporary","argv":["python3","-c","import sys; print(2*int(sys.stdin.read()))"]},
  "remember": {"workspace":"state","argv":["/run/busybox","tee","state"]},
  "recall": {"workspace":"state","argv":["/run/busybox","cat","state"]},
  "list": {"workspace":"readonly","argv":["/run/busybox","ls","-la"]},
  "write": ["/run/busybox","tee","notes"]
}
```

```sh
base=http://127.0.0.1:14175
jar=$(mktemp)
curl -fsS -c "$jar" "$base/" >/dev/null
curl -fsS -b "$jar" -H 'Content-Type: application/json' \
  -d '{"function":"double","stdin":"21"}' "$base/invoke"
rm "$jar"
```

GET /functions lists names. POST /invoke returns stdout, stderr, exitCode,
signal, warm, workerRssBytes and timingUs. Output decodes as UTF-8 with
replacement. A nonzero program exit still produces HTTP 200. Expect 400 for
unknown names, 403 for authentication or origin failure, 413 above 48,000
request bytes, 429 on capacity or same-user contention, 502 on guest
failure or output above 1 MiB, 503 on sampled memory excess and 504 on
deadline. Avoid automatically replaying side effects after lost replies.

| Workspace | What survives in /work |
|---|---|
| temporary | Nothing. No user disk is opened. |
| state | One binary file named state, up to 65,536 bytes, shared by this user's state functions. Replaced atomically on successful exit. |
| private or bare argv | A sparse 128 MiB ext4 disk with synchronous writes. Failed calls can leave writes. |
| readonly | The same private disk mounted read-only for trusted handlers. Guest root has administrative privileges. |

When KILN_PERSIST=0 every workspace is volatile. Read-only mount policy
requires persistence. Each call sets HOME and cwd to /work. No other guest
state survives. A worker that times out or loses the connection is
discarded. A crash during commit can leave the outcome unknown.

## Capacity and identity

Use the [gateway or private Tailscale configuration](README.md#identity-and-remote-access)
with a stable tenant-qualified user ID. ICE is unnecessary here. Loopback
cookies only identify a browser until the broker restarts. Keep the state
directory owner-only, outside the web root. One broker holds its lock.
Use separate directories for independently deployed applications. A single
user has at most one concurrent invocation per broker. The service does
not implement cross-host coordination, garbage collection of user files,
or subscription quotas. Limit admission and aggregate storage at the site.

KILN_CAPACITY defaults to two including KILN_WARM (one). A spare is
frozen before user assignment, consumed once and replenished. KILN_WARM=0
removes idle guests. For bursts adjust reserve and capacity together.
KILN_MEM bounds guest RAM in MiB (96 task, 128 interactive). Wasmtime
grows committed memory on demand. Host RSS also includes generated code,
stacks, mappings and cache. KILN_TASK_RSS_MIB (512) samples during active
invocations every 25 ms. This can overshoot and excludes idle preparation.
KILN_TIMEOUT_MS defaults to 10000. Use OS resource controls for hard
limits and isolate the host before exposing any untrusted workload.
Run only trusted functions. There is no guest network adapter here.

The early [checkpoint](checkpoint/rust/README.md) captures the kernel
before worker startup. KILN_CHECKPOINT=0 disables it. A full booted process
is held in RAM only for spares and interactive resumes. The broker shares
an immutable compiled kernel file across workers, validated against the
kernel bytes and Wasmtime compatibility key. Old kernel directories under
compiled require manual retention management. Never edit the mapped
files or allow untrusted writers to the cache or any parent.

The bundle shares a single chunks directory across all guests. For
separate releases publish each EROFS image with
`python3 userspace/nix/chunk.py --compress --shared-store DIR IMAGE INDEX_DIR`
and set KILN_CHUNK_STORE to DIR when invoking the broker directly with
KILN_ENGINE=task, KILN_NIXOS_DIR pointing at a system with store/index.bin
and KILN_APPS at the optional index directory. Set KILN_INDEX_SHA256 to
a JSON map from exact disk arguments to trusted index hashes. The bundle
launcher sets these variables for its own packaged images.
Only identical aligned 64 KiB chunks deduplicate across repacked images.
KILN_CHUNK_CACHE_MIB bounds decompressed cache per image per worker
(default two, zero disables it). Packages must already be published on
the server. A guest touches chunks on demand without a Nix daemon.
