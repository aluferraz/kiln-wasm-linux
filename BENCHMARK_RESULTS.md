# JIT-only Linux measurements · 2026-12-27

Apple silicon Mac, Node 22.22.3 and Chrome. The hosting Mac was also the browser client for the private HTTPS measurements. Other workloads were running. Results include host overhead.

| Workload | Samples | Median | Tail |
|---|---:|---:|---:|
| Browser Base navigation to guest root identity over Tailscale | 3 | 2,369 ms | 2,425 ms maximum |
| Fresh Base CLI invocation through shutdown | 5 plus warmup | 2,506 ms | 3,219 ms maximum |
| Command over vsock in a running Base guest | 50 plus warmup | 125 ms | 183 ms p95 |

A deterministic ARM64 integer loop ran through six compiled basic blocks, retiring 8,000,074 instructions. The guest invocation took 122 ms including process creation and I/O. Its 64-bit output was 748b1260ef498e34. The build has no interpreter mode for a same-version A/B comparison. See [JIT test results](evidence/jit/opt-jit.json).

An independent boot test confirmed that systemd was PID 1 and that multi-user.target was active. That test took 241.5 seconds. This does not certify every service. Cold execution of large applications is expensive because all code is compiled before first use. An npm version query exceeded the 350-second retest deadline. The subsecond cold boot and 30 commands per second goals remain unmet.

The browser GPU test reported Apple Metal 3 with isFallbackAdapter false. Compute results matched CPU calculations. Framebuffer, EGL, GLES and GL readback, Vulkan SPIR-V compute, and VP8 and VP9 frame checks were functional tests. No relative GPU performance claim is made.

See [measurements](evidence/jit/), [hardware and CPU runtime tests](evidence/wasm/arm64-runtimes.log), and [open issues](BLOCKERS.md). The measurements span validation builds in the same run, including the final cache optimization. Reproduce with npm run bench, npm run warm, node tools/jit-verify.mjs and RUNS=3 node tools/browser-smoke.mjs.

The last bounded stress run used two submitters for 12.3 seconds, verified 67 binary transfers totaling 897,600 bytes and recovered from two child process kills. This is 5.45 transfers/second. The Node exec queue orders calls, while spawn supports independent sessions.

## R19 • 2026-12-27

Two Chrome status checks over the authenticated HTTPS tailnet deployment took 1,955 ms and 2,171 ms from clicking Check status to guest shutdown and UI reactivation. The second used UDP push and checked the discovery reply. Both included booting the 384 MiB, two-CPU Wasm Linux guest and running ARM64 libchiaki. These measurements do not measure gameplay latency or sustained frame rate.
