# Runtime design

## Node

An ES module translates explicit session options into Docker argument arrays. The daemon supplies an ARM64 Linux process environment and a writable container layer. It owns the actual kernel. A small static Go program inside the guest launches commands directly or creates pseudoterminals. The terminal runs in its own session. Size changes target its controlling terminal, and process-group signals reach children. A random per-execution suffix on stderr carries the wait status for buffered commands. The wrapper removes it before exposing bytes. This framing assumes a cooperative guest. A hostile guest with process access can tamper with it.

Construction validates options, reserves any lock, checks image and configuration identity, provisions new containers, starts the guest and optionally attaches a console. A launch failure attempts cleanup. Closing shares a single promise across callers and rejects new work. Console termination also closes the machine. Detached program failures leave the guest available. An aborted buffered exec can stop the whole machine. Use separate machines where fault domains matter.

A canonical data directory and distribution determine a stable container name. An atomic directory creation reserves that pair. Reopening checks that the container is stopped and its label matches configuration. Files and installed packages live in the Docker writable layer. No schema migrations apply. Changing the directory, daemon, mounts, memory, network, or built-in image changes identity or prevents reuse. There is no automatic upgrade of an older helper inside persisted guests. Back up important files separately. Stopping a persistent guest stops all its processes. Unexpected host death may leave a lock and a running guest. Inspect the labeled containers and stop only the affected guest before removing its empty lock directory.

Guest absolute paths are passed as positional arguments. A file write uses a sibling temporary file, restores existing mode and renames it. Concurrent replacements are last-writer-wins. This gives atomic visibility on a normal Linux filesystem, without transaction isolation or a power-loss guarantee. Use sync explicitly. Browser snapshots and Docker data are unrelated formats.

## Browser

The loopback HTTP process serves a realpath-bounded static build. It runs no guest code. The document has a content security policy. The worker loads local v86 Wasm and boots a 128 MiB x86 machine with Linux and an embedded Buildroot filesystem. The UI displays serial bytes via xterm.js. IndexedDB transactions protect one manually saved memory checkpoint per origin and emulator version. A fresh guest is disposable. Only load trusted snapshots. The browser and Docker engines cannot exchange disks or checkpoints.

## Deployment boundary

The Node runtime requires a trusted local Docker daemon, trusted guest workloads and an ARM64 execution environment. Docker is privileged infrastructure. Supplying a host directory intentionally grants guest access. Keep secrets, sockets and credential directories outside mounts. The browser target has no server-side command bridge. Its static bundle is intended for private local use pending redistribution review. The CI workflow builds and tests on native Linux ARM64 and headless Chromium. It does not publish binaries or deploy remotely.
