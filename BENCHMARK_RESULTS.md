# Linux Wasm, MMU and WebGPU measurements

Tested on Apple silicon macOS with Node 22.22.3 and Chrome, 2026-12-27. The same Mac hosted the site and ran the isolated browser contexts. The live client requested the original HTTP address, followed its HTTPS redirect and booted a real kernel. Network time from other machines can differ.

| Workload | Samples | Median | Slowest |
|---|---:|---:|---:|
| Browser Base navigation to root identity | 5 | 1,371 ms | 1,383 ms |
| CLI lifecycle including invocation and disposal | 5 plus discarded warmup | 2,217 ms | 2,397 ms |

The CLI completed 0.445 fresh invocations per second. The browser and CLI both missed the one-second median target. Single profile switches on the live site reached a shell in 1,151 ms for Alpine, 2,327 ms for Debian and 2,103 ms for Dev. Each profile retained a test file across reboot. These individual timings are illustrative.

Chrome reported Apple Metal 3 with isFallbackAdapter false. GPU vector addition and rectangular matrix multiplication matched CPU calculations. Readback of a 313×209 Mandelbrot render gave 1,472 colors. A second test exercised the guest AF_VSOCK client, AArch64 memory test, Linux DRM output and WebGPU canvas. These are functional GPU checks. No GPU speedup claim is made.

See [current evidence](evidence/linux/) for samples and logs. Earlier evidence directories reflect different builds. Reproduce using npm run bench, npm run warm, npm run test:gpu and RUNS=5 node tools/browser-smoke.mjs.

Fifty repeated commands on one guest measured 392 ms median and 411 ms p95. In a separate 26.18-second run, two submitters completed 43 verified payloads totaling 364,308 bytes, including recovery after two child deaths. The command channel serialized the requests. This yielded 1.64 payloads per second. Neither the 30/s goal nor a long-duration soak is satisfied.
