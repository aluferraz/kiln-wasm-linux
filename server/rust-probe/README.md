# Kiln Wasmtime feasibility test

Historical experiment. The [current server](../README.md) boots Linux directly using [the production host implementation](../wasm-host/README.md). The missing imports below describe this earlier probe only.

This is an isolated Rust host experiment. No server routes, guest runtime, kernel configuration or production boot paths are changed. **It does not boot Linux.** The ABI test deliberately leaves absent imports unresolved and reports the first linker failure along with the full missing-import inventory.

## Run

Use a trusted built checkout with the current kernel, matching Kiln initramfs, translator and ARM64 hot fixture. Rust 1.95, Cargo, Node 24.16.0, a Unix-style `ps` reporting RSS in KiB and an ARM64 or x86-64 host are needed. Cargo's first build downloads the locked dependencies. Use a shell with Node 24.16.0 on PATH, or set NODE_JSPI to that binary.

```sh
server/rust-probe/run.sh
```

The runner keeps Cargo downloads, binaries and emitted intermediate modules in build/rust-probe. It writes the four measurements under evidence/server-footprint. Wasmtime 48.0.12 is Apache-2.0 WITH LLVM-exception. Cargo.lock fixes transitive versions. The probe does not use WASI or native guest execution.

## What ran

- emit.mjs verifies that the kernel embeds the current translator's digest and that the same translator is in the Kiln initramfs. It records SHA-256 digests, reads the ARM64 test ELF's entry point, extracts the register initialization and arithmetic loop, and calls Kiln's real block compiler. Any instruction requiring a host helper fails this test.
- Rust compiles vmlinux.wasm and the ARM64 runtime with Cranelift, checks 64 cloned handles per module against the same executable text, creates shared memories, and attempts genuine instantiation. Kernel imports include working clocks and native atomic waits. The Linux scheduler, user-mode handoff, virtio, syscall bridge and dynamic block installation are incomplete. No kernel boot, syscall, terminal, task scheduling or graphics was exercised.
- Two independently generated Wasm blocks are linked to each of 64 fresh stores, each with its own 64 KiB register memory. Seven stores run the 11-instruction prefix and four-instruction loop for 2,000,000 iterations apiece. Every result must equal `748b1260ef498e34`, and the next store must still hold zero. This is a CPU microbenchmark. The final ARM64 write and exit instructions are excluded.
- The split variant compiles the large modules in short-lived child processes. Wasmtime deserialization accepts only direct output from the trusted executable itself through a private pipe. Never feed externally supplied native cache data into that interface. Compilation time is included. The child processes have exited before parent RSS is sampled.
- The Node control loads the same modules and executes the same tiny JIT workload in one process without task workers. The JSPI flag enables the API, but these synchronous arithmetic blocks never call it. V8 can defer native code generation, so module creation timings differ in scope.

## Measurements

Apple M3 Max on macOS. One process per configuration. Median loop time includes the first invocation in seven samples. RSS is an endpoint measurement after the arithmetic workloads, with the modules and stores still reachable. It excludes any transient compiler children and is not an estimate of per-VM memory.

| Configuration | Kernel compile and load | Time to create 64 block pairs | Median arithmetic | Parent RSS |
| --- | ---: | ---: | ---: | ---: |
| [Rust in process](../../evidence/server-footprint/rust-in-process.json) | 869.41 ms | 0.77 ms | 5.14 ms | 464.9 MiB |
| [Rust split compiler](../../evidence/server-footprint/rust-split.json) | 874.02 ms | 0.71 ms | 5.12 ms | 70.3 MiB |
| [Node control](../../evidence/server-footprint/rust-node-control.json) | 9.63 ms | 1.22 ms | 6.44 ms | 71.4 MiB |

Both Rust runs reached 38 unresolved kernel imports and four unresolved translator imports. A full server comparison requires the remaining host ABI and equivalent desktop workloads. The compiler process could isolate transient compiler allocations from a long-lived service. These measurements do not establish a lower total peak or a per-desktop memory saving.
