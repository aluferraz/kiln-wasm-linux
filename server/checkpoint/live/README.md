# Historical Linux process checkpoint experiment

Use the [portable Wasm profile](../portable/README.md) for new deployments. It requires no CRIU.

This profile checkpoints the **Linux process running Wasmtime**, including
all worker threads, stacks, Wasm memory, JIT state, Linux guest loopback,
OpenCode's database and its open file descriptors. The guest still runs
the Kiln Wasm kernel and ARM64 application translator. The checkpoint
also contains native state. It requires the same trusted host build and a
compatible Linux environment. This is a separate server profile from the
[portable application format](../apps/README.md) and the WebRTC broker.

## Local operation

Tested on Apple silicon using OrbStack's ARM64 Linux Docker runtime. From
the repository root build the [workstation](../../README.md) with the
ordinary Kiln toolchain. You need the deployed Wasm kernel, build/kiln.cpio,
build/workstation.erofs and the kiln-arm64-build:llvm22 toolchain image.
The controller uses Python 3 on the operator machine. Docker performs
the Linux build. Allocate adequate disk and memory for the concurrent
guest count. Each container is capped at 4 GiB with 2 GiB configured guest RAM.

```sh
live=server/checkpoint/live
"$live/build.sh"
"$live/run" dump myrelease
"$live/run" console myrelease Operator demand
```

The dump command checks that the real OpenCode service accepts authentication,
rejects anonymous access and has no sessions before capture. CRIU terminates
the publisher's process tree. Only a confirmed SIGKILL and reaped PID allow
the publisher to rename ready.json into place. The command exits and the
source container is removed. Use a new version name for each generation.
The files live under the version directory in the local Docker volume
kiln-opencode. Set KILN_LIVE_VOLUME to choose a separate volume. Leave
the exact same assets in place for restore.

In the operator console, enter `sessions`, `create 'My project'`, then
`sessions` again. These are guest shell functions that call the actual
OpenCode API. The `oc` function attaches the packaged CLI to the running
service inside the VM. The console uses line-oriented stdin. Ctrl-C ends
the container. No external model or Internet connectivity is configured.
The tested actions cover authentication, session creation and retrieval,
not a model inference or full-screen TUI workflow.

Each restore creates a separate disposable computer. Multiple operators can
run the restore command simultaneously. The first response reports the
restored process and authenticated readiness. Further input is one command
per line. Closing stdin or sending stop releases the instance.

```sh
printf 'new First project\nlist\nsample\nstop\n' | "$live/run" restore myrelease Alice demand
python3 -B "$live/verify.py" myrelease
python3 -B "$live/bench.py" myrelease --users 1 2 4 --method demand
```

Use the operator-side Python client for one application session per caller.

```python
from server.checkpoint.live.client import OpenCode
with OpenCode("myrelease") as vm:
    session_id = vm.create("Review changes")
    print(vm.sessions(), vm.memory_kib())
```

Use one context per caller and close it on disconnect. Titles accept
1–96 ASCII letters, digits, spaces, periods, underscores and hyphens.
Labels are diagnostic, never an authentication mechanism. Restored writes
do not persist to the shared checkpoint. There is no warm pool or surviving
parent VM. Keep the context open for subsequent actions in that session.

## Restore methods and timing

* eager loads the saved process memory before execution.
* lazy uses Debian CRIU's standard lazy-pages daemon, which can fill
  untouched pages in the background.
* demand uses the same Debian CRIU dump and restore, with a locally built
  pager that keeps untouched pages on disk. See Dockerfile.demand for
  the narrowly scoped change to the GPL CRIU dependency. It waits for
  page faults and wakes a waiting fault on EAGAIN during a mapping
  change. Without the wake, a guest thread could stall indefinitely.
  The pager stays alive for the instance lifetime. Use eager if the host
  does not support userfaultfd. Do not mix or replace local CRIU versions
  under an existing checkpoint.

The benchmark launches 1, 2 and 4 new processes with separate PID,
mount and network namespaces. Each gets private console pipes and a
read-only view of the same snapshot. All members of a batch must reach
the original OpenCode PID and generation, return distinct fresh nonces,
create sessions with distinct IDs, and see only their own marker and
session after all writes complete. The checked session title is submitted
to the real OpenCode HTTP service on guest loopback.

criuMs times process restoration including starting a pager when used.
authenticatedMs includes controller compatibility checks, restore,
reseed, marker check and authenticated health response. launchToResponseMs
also includes Docker startup and the operator client round trip. PSS
proportionally allocates shared process pages. meanNamespacePssMiB includes
the controller and pager, measured after session checks and a three-second
wait. This excludes Docker infrastructure, kernel memory, persistent files
and filesystem cache. No test promises cold physical disk access. The
operating system can cache the checkpoint files.

## Operational and security limits

Only run this profile on a dedicated, trusted Linux worker. The controller
uses CHECKPOINT_RESTORE, SYS_PTRACE, SYS_ADMIN, SYS_RESOURCE, SYS_TIME
and NET_ADMIN with Docker's seccomp profile disabled in this container.
CRIU needs process and namespace operations including restoring clock
offsets. The Wasmtime process runs as UID 65534 with no effective
capabilities and no new privileges. The controller verifies UID and
effective capabilities after restore. No guest networking beyond loopback
or host filesystem sharing is configured. The Docker socket stays outside
the container. Never pass through arbitrary Docker options, client images
or snapshot paths. Limit concurrent admissions and harden the deployment
before making this available to untrusted tenants.

The checkpoint contains plaintext memory, executable native code and
the guest-local OpenCode password. Never publish it, load an untrusted
checkpoint, put user credentials in the template, or expose the cloned
loopback listener. Keep storage private and encrypted at rest. The guest
kernel receives 64 fresh bytes from the controller and a successful
RNDRESEEDCRNG before use. Already initialized user-space secrets, cached
randomness, boot ID and process identities can still repeat across restores.
The one internal password is shared across isolated network namespaces.
No authentication for external clients is provided by the Python API.
Treat the operator console as guest root access.

Keep the snapshot directory immutable. The launcher checks host binary,
kernel and initrd digests, CRIU and host kernel versions, architecture,
and workstation file size and modification time. These compatibility
checks do not authenticate the image. The runtime does not recreate a
stale snapshot. Publish a new version after updating any dependencies.
Use a dedicated trusted machine with a compatible CPU. Browser Wasm,
Darwin processes and unrelated Linux versions cannot load these files.
