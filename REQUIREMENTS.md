# Behavioral baseline

R1 through R6 were reviewed in the first transfer. R7 through R11 were reviewed separately. These are independent acceptance contracts. A test of a subset does not close the parent requirement.

| ID | Contract and acceptance condition |
|---|---|
| R1 | A local Linux shell runs on a kernel compiled directly to WebAssembly and executes unmodified ARM64 binaries through Linux memory management. Verify build target, executable architecture and real process behavior together. |
| R2 | CLI selects Alpine by default with networking, Debian or a minimal offline-capable BusyBox system. Accept custom image locations. Ctrl-] ends the session. |
| R3 | Run a guest shell command under a selected working directory, preserve both byte streams and return exit status or 128 plus signal. Launch error returns 125. Deadline returns 124. Delayed console input reaches the shell. |
| R4 | Ephemeral sessions start fresh. Durable state survives reopening per distribution. Support portable data images, read-only or writable directory sharing, memory limits, localhost port forwarding and network disablement. |
| R5 | Node and browser JS support independent guest lifecycle, byte subscriptions, input, resizing, sync, metrics and a single terminal exit result. Base guest needs no network once provisioned. |
| R6 | Execute argv without host shell expansion. Honor cwd, environment, input, user and encoding. Distinguish ordinary failure, signal and failed launch. Concurrent processes must retain separate output and see shared files. |
| R7 | Browser offers interactive sessions, graphical desktop, diagnostics, reset, durable state by default and export. Verify recovery after reload. |
| R8 | Independent process sessions expose a resizable PTY with kill and hangup, or byte-preserving Web Streams pipes. Support flow control and lifecycle events. |
| R9 | Absolute guest paths support binary reads and atomic replacement, retaining file permissions. Sync before durable shutdown. Reject invalid paths and unavailable files. |
| R10 | Capture and resume running state, with optional stop, disk and device compatibility checks and CPU topology validation. Reject incompatible restores. |
| R11 | Guest services, host integrations, networking, graphics, audio, device and communication channels interoperate with corresponding clients. |
| Q1 | Local engineering gate. Protect host input boundaries, restrict bindings to loopback, enforce resource limits, test recovery after child death and reject concurrent persistent owners. |
| Q2 | Local measurement target. Median cold CLI lifecycle below 1 second on this machine and at least 30 verified 1-worker-equivalent binary round trips per second in aggregate with 6 workers. Report tails separately. |
| Q3 | Require exact observable equality for all comparable differential cases. Unsupported features remain open even when all applicable cases match. |

## Additional acceptance contracts

- R12 requires direct Wasm kernel execution with Linux MMU mappings, real unmodified ARM64 ELF execution, and verified isolation across fork. Test kernel page faults and copy-on-write separately from the interpreter's page cache.
- R13 requires WebGPU compute and render commands from the guest, hardware-adapter identification, known arithmetic results, and verification that a Linux framebuffer write reaches the browser. Broader 3D API compatibility remains tracked under R11.
