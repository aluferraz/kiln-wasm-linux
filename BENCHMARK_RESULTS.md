# Local performance

Captured on Apple silicon macOS ARM64, Node 22.22.3, Docker 29.8.2 via OrbStack, local cached images. Observations are workload-specific. The host was shared. No claim of statistical significance.

| Workload | Samples | Median | p95 | Sequential completions/s |
|---|---:|---:|---:|---:|
| Kiln BusyBox CLI, fresh machine | 10 | 2541 ms | 3277 ms | 0.376 |
| Published SDK through isolated Node 26 Docker adapter | 10 | 2234 ms | 2650 ms | 0.455 |
| Kiln BusyBox exec in a running guest | 50 | 40.2 ms | 51.9 ms | 24.16 |

One warmup was discarded per program. The paired run alternated order. It measures start to termination, including Docker, host process and adapter overhead. The reference package lacked the requested command mode, so this cannot isolate kernel startup or measure a native CLI speed ratio. Each operation prints a checked string. Reproduce with npm run bench, the optional adapter described in tools/README.md and npm run warm. [Paired samples](evidence/latest.json) and [warm measurements](evidence/warm.json).

The one-second median goal was missed. Earlier samples with a previous helper build varied substantially. A single Docker run alone took 2.45 seconds during investigation. Reusing an open session avoids repeated provisioning. The standalone browser smoke check took 1.86 seconds from HTTP checks to root identity output in Chrome. That is a single observation.

## Concurrent stress

Six clients shared a 128 MiB offline guest. Each sent random bytes, checked the full echoed buffer and an independent argument on stderr, and periodically killed a guest child. Initial 90.03-second run verified 7,493 payloads (242,000,632 bytes) and 371 SIGKILL outcomes, 83.23 payloads/s. After the Go toolchain and cancellation changes, a 30.03-second repeat verified 3,576 payloads (113,186,642 bytes) and 174 SIGKILL outcomes, 119.09 payloads/s. Both exceeded the 30/s aggregate engineering goal. Neither was a long-duration soak. [Initial run](evidence/stress.json) and [repeat](evidence/recheck.json).
