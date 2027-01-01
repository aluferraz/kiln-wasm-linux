# Publish an initialized Python process

Kiln captures an ARM64 Linux process at a cooperative boundary. CPython
has initialized, imported its dependencies and run the top of the script
when the first read on fd 0 stops publication. Each invocation starts a
fresh Wasm Linux guest, sets up a new vsock session and resumes that read
with the caller's input. The publisher does not start or retain a pool.

## Reproduce

Use the [server prerequisites](../../TASKS.md) from the repository root.
Rebuild the translator **before** compiling the kernel. The latter pins its
bytes to authorize private file mappings.

```sh
npm run arm64
npm run kiln-os
npm --prefix web ci
userspace/nixos/build.sh python3 jq ripgrep
export KILN_NIXOS_DIR=build/nixos-trim KILN_APPS=build/nixos-apps/store
export KILN_APP_IMAGE=build/python.erofs
python3 server/checkpoint/apps/publish.py "$KILN_APP_IMAGE"
python3 server/checkpoint/apps/rejection.py
python3 userspace/nixos/bundle.py --system "$KILN_NIXOS_DIR" --apps "$KILN_APPS" \
  --snapshot "$KILN_APP_IMAGE" build/python-release
python3 userspace/nixos/bundle.py --verify build/python-release
export KILN_TEST_BIN="$PWD/build/python-release/run"
python3 server/checkpoint/apps/verify.py
python3 server/app-bench.py
build/python-release/run
```

Open http://127.0.0.1:14175/ and submit `{"value":21}`. The handler doubles
the number. A repeated template marker demonstrates that initialization
ran once. New nonces come from guest os.urandom after resume. Press Ctrl-C
to stop. The launcher selects the snapshot registry and defaults to zero
reserved workers. The app profile needs the two indexed Nix stores.
Its third disk is the immutable checkpoint, and a private ext4 workspace,
if selected, binds to the fourth disk. Use private, state or temporary
workspaces as described in [the broker guide](../../TASKS.md).

The demonstration script supports optional hold_ms and mib fields. It
flushes stdout then calls os._exit to skip interpreter destruction. Programs
that depend on finalizers or buffered writes should exit normally.
Pass a second positional argument to publish.py for your own script.
The launcher uses Python -I -S -c and the complete start packet must fit
in 64 KiB. The supplied tests assume the example contract.

## Publication rules

* Use a trusted, single-threaded bootstrap in a clean environment. Finish
  imports and priming before reading stdin. Close all extra files. Avoid
  background tasks, timers, pending signals, subprocesses, shared mappings
  and external resources. Reserve stdout for the response after restore.
* The saved CPU has already stepped past the read instruction. The loader
  supplies new pipes, restores registers, heap bounds, signal dispositions,
  TLS and sparse mappings, then dispatches the read before resuming JIT code.
  It does not restore Linux PID identity, device state, file descriptions,
  a complete kernel, native threads or program-created filesystem changes.
  The supported path is a checkpoint-aware handler, not arbitrary processes.
* Never initialize with user data, keys or credentials. The file contains
  process memory in plaintext, including Python's existing hash secret,
  initialized globals and any cached pseudorandom state. Use fresh system
  entropy and rebuild application-specific identity, timers and connections
  after restore. Do not distribute these files to untrusted users.
* Publish a new version in a new directory. Authenticate the manifest
  separately and keep its parent and image files immutable. The broker
  checks the app, kernel, initrd and both Nix indexes on startup. Hashes
  detect accidental mixing and corruption. They cannot authenticate an
  attacker-controlled manifest. The image is bound to its runtime generation.
* The optional pre-admission guest populates the local Wasmtime cache and
  early Linux checkpoint, then exits before the listener opens. It does
  not run the handler. KILN_PREPARE=0 disables this at the cost of a slower
  first call. Compiled native caches stay local. The host binaries must
  match the destination system. The application checkpoint is a shared
  EROFS file, separate from both the early kernel checkpoint and those caches.

## Measurements

The [benchmark](../../app-bench.py) requires zero live children at first
admission and after the last request. It checks fresh output and nonce
uniqueness for 42 HTTP calls. It reports time to readiness, first request,
serial and simultaneous requests, sampled worker RSS and broker memory.
RSS counts shared code and mapped files in each process. It does not
measure unique physical memory or a hard upper bound.

For OpenCode build the separate workstation image as in the Rust server
guide, then run `python3 server/checkpoint/opencode-test.py --concurrent-python`
with the test environment above. This exercises independent Python restores
while an authenticated OpenCode server is running in another Wasm guest.
SIGSTOP and SIGCONT retain that same OpenCode host process. A disk-backed
OpenCode restore would also need its Bun threads, sockets, descriptors and
synchronization state. The [portable Wasm profile](../portable/README.md) supports this separately.
