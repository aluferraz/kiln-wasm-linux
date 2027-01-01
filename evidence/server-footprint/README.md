# Kiln Desktop Node footprint

Mac ARM64, Apple M3 Max, Node 24.16.0, 2026-12-30. Each row is one independent process with two real Linux 7.1.5-kiln guests, each configured for one virtual CPU, a 512 MiB guest RAM ceiling, a private temporary overlay, no TTY and no networking. The first guest stays live throughout the second boot. Each guest reported 99 MiB of kernel linear memory at the end of the paired idle interval. Browser display, WebRTC, GPU, networking and a control plane are outside these numbers.

| Node settings | First shell ms | First mapped XTerm ms | Idle RSS with one guest MiB | Idle RSS with two guests MiB | Two guest CPU % of one core |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Default](dedicated-workers.json) | 3608 | 8356 | 1242 | 2294 | 0.64 |
| [JSPI](jspi.json) | 818 | 5156 | 874 | 1323 | 1.38 |
| [JSPI, 1 MiB semi-space](jspi-small-young.json) | 627 | 4646 | 498 | 1093 | 0.77 |
| [JSPI, optimize for size](jspi-size.json) | 1395 | 6817 | 467 | 746 | 1.57 |
| [JSPI, both flags](jspi-compact.json) | 905 | 5092 | 464 | 734 | 2.61 |

Idle RSS is the entire Node process including worker threads at the end of five seconds of idle time following 1.5 seconds of settling. CPU is process user plus system time divided by elapsed wall time, including an RSS sampler every 200 ms. There are no in-guest probes during idle. The XTerm test polls the real bspwm tree approximately every 400 ms for a shown terminal and a nonempty rectangle. It cannot establish first pixel presentation or input latency. CPU and RSS vary with garbage collection, compression, host load and process age. Treat these single runs as a screening comparison. Do not extrapolate linearly to many users.

All five trials verified concurrent guest command submission, checking distinct values at the same paths on both writable overlays and both tmpfs mounts, checking a calculation, and exercising the surviving guest after stopping its peer. These checks cover basic isolation only. An unused VM may leave cached memory after stop. Shutdown samples were taken 500 ms after the final stop.

## Reproduce

Use a built checkout with the Kiln OS root image, init archive and matching kernel. Run sequentially in distinct Node processes on the same host from the repository root.

```sh
node tools/server-footprint.mjs > dedicated-workers.json
node --experimental-wasm-jspi tools/server-footprint.mjs > jspi.json
node --experimental-wasm-jspi --max-semi-space-size=1 tools/server-footprint.mjs > jspi-small-young.json
node --experimental-wasm-jspi --optimize-for-size tools/server-footprint.mjs > jspi-size.json
node --experimental-wasm-jspi --max-semi-space-size=1 --optimize-for-size tools/server-footprint.mjs > jspi-compact.json
```

Check the recorded host.jspiAPI field. The host's Node 22.22.3 accepted the JSPI flag but lacked the necessary APIs.
