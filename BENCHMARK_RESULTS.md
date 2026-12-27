# Direct Wasm measurements · 2026-12-27

Apple silicon Mac, Node 22.22.3, Chrome, Linux 7.1.5-kiln and BusyBox wasm32. These measurements supersede the legacy container and v86 results.

| Workload | Samples | Median | Tail observation |
|---|---:|---:|---:|
| Browser navigation through Tailscale redirect to guest root identity | 5 | 859 ms | 1,129 ms |
| Node CLI startup, guest command and disposal | 5 after warmup | 1,898 ms | 2,411 ms |
| Command in an existing Wasm guest | 50 after warmup | 370 ms | 384 ms at p95 |

Browser runs used a new Chrome context per launch on the hosting Mac. Another client or network can differ. The test also checked architecture, shell arithmetic, guest file access and the served kernel digest. The earlier five-boot run before the last frontend rebuild had an 856 ms median.

The CLI executes a private shell protocol, including temporary files and base64 conversion. That overhead is included in both Node series. Two clients sharing the serialized channel completed 22 verified binary round trips totaling 91,487 bytes in 10.83 seconds. No child kills occurred in that short sample. The CLI and throughput targets remain unmet. This is not a sustained load certification.

See [raw results](evidence/wasm/). Reproduce via npm run bench, npm run warm and SECONDS_TO_RUN=10 WORKERS=2 npm run stress. For browser timings run RUNS=5 node tools/browser-smoke.mjs with KILN_URL set to your deployment.
