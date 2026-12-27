# Compatibility

The comparison target was the released npm SDK 0.3.0-261211-8c60aa6. Documentation on the default branch also describes newer functionality. No percentage of overall parity can be inferred from a small sample.

| ID | Verified | Gap |
|---|---|---|
| R1 | Node ran real ARM64 Linux programs. Chrome booted Linux 6.8.12 using v86 Wasm. | Neither directly compiles a Linux kernel to Wasm. Browser guest is i686. |
| R2 | Alpine, BusyBox, Debian shells, Ctrl-] handling, isolated local images | Custom ext4/EROFS and URL distros absent. fetchDistro returns a selector. |
| R3 | Four SDK shell workloads matched byte-for-byte. Separate interactive timeout status 124 observed on released CLI. Local cwd, timeout, signal and failure handling tested. | Released CLI lacks --run. No full flag-level match claimed. |
| R4 | Offline loopback, read-only bind, HTTP forward, persistent reopen, exclusion lock | Docker storage format and networking differ. No exchange of disks. |
| R5 | Console, input, exit, stop, Node resize, sync and basic statistics | Browser lacks Node exec and several control APIs. No kernel metrics or shared kernel binary. |
| R6 | Exact status, null signal fields, Unicode environment, pipes, missing executable, working directory and concurrency probes | User identities, shell tools and limits depend on image. |
| R7 | Browser terminal, command buttons, session reset, manual save/restore/delete | No full desktop, automatic filesystem persistence, multiple desktop windows or export. |
| R8 | PTY resize, pipe streams, signal and exit tests | No detachable sessions. Signal reporting for streaming commands uses shell status. |
| R9 | In-guest state across calls matched. Binary transfer and file mode persistence passed locally. | Published SDK lacks the two standalone helper exports. No cross-version comparison possible there. |
| R10 | Browser memory checkpoint restored file content in Chromium | No Node snapshots, SMP, disk topology verification or reference snapshot compatibility. |
| R11 | Docker bind mounts, localhost port mapping, browser serial console | No equivalent guest service bridge, graphics stack, audio, hardware, tunnel or peripheral integrations. |
| Q1–Q3 | Automated tests, stress run, SDK and timing evidence | No exhaustive security assurance, sustained multi-hour run or native Wasm parity. Cold target missed. |
