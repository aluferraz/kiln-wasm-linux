# Kiln CLI checks

Run from the project root on macOS or Linux with Node.js 22. No packages are required.

```sh
node --test tools/validation.test.mjs
REFERENCE_CLI=/absolute/path/to/executable node tools/diff.mjs
node tools/bench.mjs
BENCH_RUNS=20 REFERENCE_CLI=/absolute/path/to/executable node tools/bench.mjs --reference
```

The executable must accept the same arguments as `node cli.mjs`. The harness passes arguments directly, removes `REFERENCE_CLI` from both child environments, and observes only stdout, stderr, exit status, signal and elapsed time. Use a trusted executable in a controlled environment. Children inherit the working directory and remaining environment. The harness does not enforce guest isolation. Tests use temporary local fixtures and require no external executable.

## Differential checks

All five cases use `--distro none --no-net --run`. The R2 smoke case runs `true`. The R3 cases exercise multiline Unicode, separate streams with exit 23, working directory, and a one-second timeout. These cases compare CLI behavior only. They do not establish network isolation or prove either implementation correct.

Stdout is a JSON array of discrepancies. Each task contains only the requirement ID, argv inputs, expected and actual observations, and host platform, architecture and Node version. Comparison uses exact UTF-8 text, including trailing newlines. Reports show known fixture output verbatim and replace unfamiliar text with byte count and an equality flag. Exit 0 means all cases matched, 1 means a difference was observed, and 2 indicates a harness failure. A harness deadline of 30 seconds per invocation and a combined output cap of 64 KiB are distinct from CLI timeout handling.

## Benchmark

The benchmark measures sequential process startup through stream closure for a command printing `kiln`. Each measured invocation must exit successfully and produce the expected stdout. The default is one discarded warmup followed by ten samples per executable. With `--reference` the two programs alternate which runs first in each round. JSON includes individual wall times, nearest-rank p50 and p95 in milliseconds, and completed runs per second based on total measured time. This measures end-to-end latency and sequential throughput, including process launch and any adapter cost. Compare results on the same host under similar load. Use more samples for tail latency.

## SDK profiles

The public release available for validation lacked a CLI command flag. To run the same shell subset, copy only `sdk-shell.mjs` into the separate test environment beside an installed SDK. Point REFERENCE_CLI at an executable wrapper invoking `node sdk-shell.mjs MODULE_NAME "$@"` inside that environment. Run `node tools/diff.mjs --sdk-shell` for the four supported cases. The adapter rejects CLI deadline options. Check timeout directly against the interactive CLI, including the process status.

For the SDK suite, copy only `probe.mjs` beside that SDK. The reference wrapper should run `node probe.mjs MODULE_NAME` without arguments from the host. Run `REFERENCE_CLI=/absolute/wrapper node tools/sdk-diff.mjs`. The local probe defaults to the implementation module. A missing API is recorded as a difference. Do not use a failing comparison as a successful parity gate. The tool expects a trusted harness, and its result filters cover the provided fixed fixtures only.

Run `SECONDS_TO_RUN=90 WORKERS=6 npm run stress` for bounded concurrent stdin, stdout and stderr validation with random binary data and periodic guest child death. Up to 16 workers are supported. This creates real guest processes. Use a dedicated test host for extended runs.

Run `node tools/browser-smoke.mjs` with the static server running, after installing the web project and Chrome or Playwright Chromium. It checks HTTP health, source exclusion, Linux login and guest arithmetic.
