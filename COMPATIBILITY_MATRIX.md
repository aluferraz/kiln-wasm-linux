# Direct Wasm compatibility · 2026-12-27

Both entry points run the same locally compiled Linux kernel. The released reference SDK was exercised separately in an offline Node 26 environment. The four comparable shell cases matched. The SDK harness reported four differences across 14 probes. The full results are in [evidence/wasm](evidence/wasm/wasm-sdk-final.json).

| ID | Current behavior | Open items |
|---|---|---|
| R1 | Verified direct kernel compilation, Wasm exports, live printk, Linux syscalls and shell in Chrome and Node | NOMMU, Linux Wasm user programs only. uname reports wasm, while the reference exposes aarch64. |
| R2 | Offline BusyBox, interactive input and Ctrl-] | No distro selection beyond none, custom images or package manager |
| R3 | Shell, separate streams, exit status, deadline, input, cwd and CLI signal status tested | Reference CLI lacks --run in the published version. Comparison used SDK adapter. |
| R4 | Memory-backed initramfs and adjustable Node guest memory | No persistent disks, host mounts or network forwarding |
| R5 | Console bytes, resize, metrics, stop and exit on both hosts | Node sync in command mode only |
| R6 | Node argv, environment, cwd, input, encoding and missing executable rejection verified | Root only, commands serialized, signal-derived statuses indistinguishable from ordinary exit codes |
| R7 | Interactive terminal, quick commands, stop and restart on desktop and mobile | No graphical desktop, multiple windows, export or persistence |
| R8 | Controlling console via hvc0 | No independent spawn or detachable pipe sessions |
| R9 | Binary read, write, replacement and permissions verified in Node | Published reference package lacks these helper exports |
| R10 | Fresh boot and restart | No memory checkpoint or restore |
| R11 | Virtio console and entropy | No device or network parity |
| Q1–Q3 | 8 Node tests, Chrome integration and deployed browser verification passed | Performance, long-term reliability and parity gates remain open |
