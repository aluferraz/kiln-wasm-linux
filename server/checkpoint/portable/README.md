# Portable OpenCode snapshots

This profile saves Kiln's running Linux guest as Wasm state. One host
process can exit completely before a new host restores the shell, the
OpenCode server, its seven or more ARM64 threads and its loopback sockets.
No CRIU, privileged container, native stack dump, resident worker or
checkpoint daemon is required. The operator still needs a Wasm engine
and the Kiln imports. The supplied host uses Rust and Wasmtime.

## Use a published generation

From the repository root with a trusted generation installed:

```sh
p=server/checkpoint/portable
bash server/wasm-host/build.sh
python3 -B "$p/release.py" verify
python3 -B "$p/client.py" prepare
python3 -B "$p/client.py" console
```

Preparation runs the post-restore authenticated check once to populate
the local compilation cache, then destroys the worker. No guest survives
the command. The console is a trusted operator shell. Try `sessions`,
`create 'First project'`, then `sessions`. The `oc` function passes the
local server address to the client. Input is line-oriented. Close stdin
to dispose of the machine. The shell runs as PID 1, so using exit may
produce a guest kernel panic. External model inference is not configured.
OpenCode is offline and the tested API is session management.

Use one context for each trusted caller. It owns a fresh VM until close.

```python
from server.checkpoint.portable.client import restore

with restore() as vm:
    print(vm.ready_ms)
    session = vm.create("Review changes")
    print(vm.sessions())
```

Each context has independent writable memory. Session changes disappear
on close. Never use a cloned guest's password, boot ID, session ID or
other application-generated value as host identity or authorization.
There is no multi-tenant gateway in this profile.

## Publish from scratch

Start with the Kiln kernel, initramfs, workstation and compiler from the
[server build](../../README.md). Use Node 22+, npm, Python, a Docker
builder for the tiny guest client, and the Rust host toolchain. Use a
fresh output directory for each publication. Preserve existing generations
outside build/portable before rebuilding.

```sh
p=server/checkpoint/portable
"$p/build.sh"
python3 -B "$p/test.py" save
python3 -B "$p/release.py" seal
python3 -B "$p/release.py" pack
```

Build time tools include Binaryen 134. The first publication runs until
OpenCode can authenticate, reject anonymous requests and report an empty
session list. All live userspace tasks at that point must use the adapted
ARM64 translator. A second publication pass restores the baseline, primes
the HTTP handler, stages a Wasm activation client, and freezes a new image
with a guest-local TCP connection. No request bytes for the activation
check are sent until a fresh guest receives 64 bytes of entropy. The
client mixes those into guest Linux, requests an immediate kernel RNG
reseed and then submits GET /api/info. It reports readiness only on an
HTTP 200 status line. A later request verifies session creation and listing.

The private archive build/opencode-wasm.tar.zst contains the immutable
workstation disk, kernel module, initramfs, instrumented user modules,
memory images, JSON metadata and SHA-256 manifest. Authenticate the archive
out of band and extract it into the matching repository layout. Verify the
manifest before serving. The host checks module and boot compatibility
at load, but disk configuration alone cannot detect a substituted disk
of the same length. Keep the whole generation immutable and owner-only.
Do not overwrite or truncate an inode that a guest might have mapped.
Transfer neither the native cache nor a local executable. Build the host
on the destination and use prepare there.

## Validation

```sh
p=server/checkpoint/portable
python3 -B "$p/latency.py" --runs 20
for n in 1 2 4; do python3 -B "$p/test.py" load --users "$n"; done
# Optional cross-OS validation on a Mac with a Linux Docker runtime
"$p/build-linux.sh"
for n in 1 2 4; do "$p/linux-test.sh" "$n"; done
```

The optional Linux runner uses a separate compiler cache and drops all
container capabilities. The test times each fresh host process through
the first authenticated response. It excludes Docker setup, compilation
cache preparation and publication. Memory samples use worker RSS after
checking the guest marker. RSS includes shared pages and excludes later
growth. Independent nonce, marker, process identity and session-list checks
run for each worker. The session write and list times are separate.

## Snapshot boundary

The kernel and eligible user modules use Binaryen's
[Asyncify](https://emscripten.org/docs/porting/asyncify.html) transformation.
See also [research on portable Wasm continuations](https://www.sciencedirect.com/science/article/pii/S1383762125002048).
A single-vCPU barrier collects all workers at kernel waits while the CPU
is idle. Each crossing of a syscall or user callback unwinds the inner
Wasm stack before unwinding the caller. The files contain linear memories,
mutable globals, wait arguments, queue positions and guest table indices.
Each address space is stored once. The loader instantiates all modules
before installing private mappings, restores the virtual clock and device
queues, and rewinds the nested calls. The JIT table starts with typed cache
misses. Each touched block recompiles locally. File-backed private mappings
are a host optimization. A copying fallback uses the same byte layout.

Only the tested single-CPU, read-only workstation and console configuration
is supported. Every resident executable needs a compatible transform.
BusyBox and curl use Wasm exception handling unsupported by this transform.
They can complete before capture. The profile uses a distribution ARM64
shell in place of a resident Wasm BusyBox shell. No external network,
vsock peers, writable host disks or GPU context is migrated. More complex
call nesting, signals in flight and non-quiescing guests can prevent capture.
Treat the artifact as trusted executable state with plaintext credentials.
The loopback password and some user-space randomness are cloned. Per-user
RNG reseeding cannot refresh all cached state. No browser or other-ISA
compatibility claim follows from the macOS to Linux ARM64 test.

### Test a transferred archive

The Linux local-storage fixture uses a separate Docker volume on the test
machine. Run install once with a fresh volume. It extracts the sealed
archive and checks every file, without access to the Mac compilation
cache. The Docker build image supplies the Python harness. The Rust host
is compiled for Linux by build-linux.sh.

```sh
p=server/checkpoint/portable
"$p/linux-local.sh" install
"$p/linux-local.sh" prepare
"$p/linux-local.sh" latency
"$p/linux-local.sh" 4
```

Use only your own trusted artifacts. The scripts do not install a
privileged service. Verify the archive digest against an authenticated
source before extraction. Linux-local time starts inside the container.
Tests on mounted Mac files can incur additional file-fault latency.
