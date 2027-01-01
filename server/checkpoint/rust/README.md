# Early Linux checkpoint for the Rust host

Run from the project root after building the guest.

```sh
bash server/wasm-host/build.sh
KILN_WASM_CHECKPOINT="$PWD/build/private-early" build/wasm-host/target/release/kiln-wasm-host build/kiln.cpio
python3 server/checkpoint/rust/verify.py
```

The environment variable opts in. Give it an absolute host-owned directory outside guest mounts and untrusted paths. The host creates it with mode 0700. Files contain trusted Linux state. The SHA-256 checksum catches corruption but cannot authenticate a malicious replacement. Stop using the affected directory if its ownership is compromised. Remove a damaged file to regenerate it.

The first process runs the kernel's exported `boot()` while holding the first worker launch. No worker thread, guest application, device queue or connection is captured. The main instance has returned from Wasm and has no pending continuation. A temporary early scheduler clock origin is cleared before serialization. Linux receives 64 fresh bytes of bootloader randomness **after** capture and on every restore, before the worker starts. Each process opens its own devices.

A file contains a 32-byte input key, twelve little-endian 32-bit words (memory page count, initrd offset, task, four worker arguments, five globals), changed 4 KiB blocks with 32-bit byte addresses, and a 32-byte SHA-256 trailer. The input key binds the format version, kernel Wasm with extra exports, flattened device tree, padded initrd and memory limit. Full unmodified initrd blocks come from the matching input file. Restoring recreates Wasmtime stores and memory, skips `boot()`, applies the saved changes and starts the worker. Keep the original kernel and initrd available. The Rust format is separate from the JS host format. Changes to the boot ABI, table mutations, clock layout or early imports require review.

The verification script compares separate empty code caches and five alternating warm runs of each variant. It times process launch to the shell prompt and samples process RSS with `ps` at the prompt. It checks a clean guest file system, fresh boot IDs and UUIDs, plausible uptime, changed arguments, memory and initrd, rejection of damaged files, and transfer of the checkpoint to a new directory with compiled code caching disabled. Running Linux initialization and userspace still takes most of the time.

## Example measurement

On an Apple Silicon host with the 4.5 MiB Kiln initrd, the checkpoint occupied 98,512 bytes. The median restore phase took 6.26 ms including hashing, disk read, validation, memory reconstruction and reseeding. It excludes Wasm preparation and compilation.

| Mode | First prompt with empty code cache | Median warm prompt | Median warm RSS at prompt |
| --- | ---: | ---: | ---: |
| Ordinary boot | 1,015.97 ms | 170.21 ms | 151,952 KiB |
| Capture first, then restore | 1,022.68 ms | 178.05 ms | 149,568 KiB |

In this run the host released boot inputs before worker launch and used slightly less resident memory at the prompt. End-to-end shell startup was slower. Copying the file to a new directory and rebuilding all code with caching disabled succeeded on the same machine. Cross-architecture transfer remains untested.
