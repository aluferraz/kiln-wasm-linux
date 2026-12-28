# Kiln Linux and Files profiling

The default application does not start the collector. Use a clean Chromium context with the same screen size, guest CPU count, memory, network, guest filesystem and active services in each run. The benchmark uses 3072 MiB, a disposable overlay, no guest network and the published ISO chunks. Run one guest at a time. The user-visible latency thresholds apply to the **control**. Sampling adds substantial overhead.

From the repository root after building and starting the site, use `KILN_URL=http://127.0.0.1:4173/ KILN_CPUS=1 node tools/profile-desktop.mjs` to run both passes and generate the report in a new build directory. Set `KILN_GDM=1` to profile the managed login. For separate control over each pass, run the following commands. The acceptance test returns nonzero when thresholds fail. Keep the resulting files even then.

```sh
export KILN_URL=http://127.0.0.1:4173/
export KILN_CPUS=1
mkdir -p build/run
KILN_EVIDENCE=build/run/control node userspace/gnome/files.mjs >build/run/control.log 2>&1
KILN_TRACE=1 KILN_CPU_PROFILE=1 KILN_EVIDENCE=build/run/profile node userspace/gnome/files.mjs >build/run/profile.log 2>&1
node tools/trace-report.mjs build/run/profile
node tools/trace-view.mjs build/run/profile build/run/control.log
```

Set `KILN_GDM=1` for a separately measured systemd session. The harness checks service states once **after** timing, and obtains systemd boot and critical-chain output then. Repeated systemctl and runuser probes can themselves consume significant guest time. Set `KILN_CONTENT=1` to capture subsequent redraws. An open means a visible window, not a fully enumerated directory.

## Outputs

* Open index.html locally for a phase selector, the control comparison, the scheduling distribution and the command and memory counters. The HTML embeds the summarized data and performs no network requests.
* Import timeline.json as Chrome trace-event JSON in Perfetto. Each Linux CPU is a lane. The switch-out identifies the task and its prior scheduling state. A run-queue duration starts at a wakeup or a runnable switch-out. Zoom out to locate navigation, the second frame, each Files click, input delivery, GTK swap, Mutter window signals and the observed pixel transitions.
* cpu-profile.json is an optional set of sampled stacks and one-second counts captured with the Chrome DevTools Protocol. Samples are requested at 20 ms and checkpointed about every 10 s. They are not CPU seconds. A task parked in Wasm can appear in a stack. The classifier marks recognizable waits and unknown leaves, and cannot identify every blocked frame. Exiting workers can lose a profile window. Check failures and lostWindows.
* events.ndjson is the source event stream. A Linux switch batch contains [epoch ms, kind, tid, tgid, CPU, auxiliary, value]. Kind 1 means switch out (next tid, previous task state), 2 means wakeup (waker tid), 3 means a Linux Wasm ABI syscall taking at least 1 ms (number, elapsed ms). The memory counters report [count, elapsed microseconds, transfers below 4096 bytes, errors] per operation. No user memory, raw files, syscall arguments, keyboard values or shell commands are recorded. Process names and activity timings can still be sensitive.
* summary.json contains derived totals and quality counters. The kernel exports a 32,768-record ring only populated for profiled boots. The reader polls every 200 ms, checks publication sequences and reports overwrites. The collector uses the browser's high-resolution time origin. Tiny clock differences between worker isolates can invert adjacent stamps. The report keeps per-CPU scheduling order, counts those corrections and exposes unmatched transitions.

## Interpretation

Scheduled time includes host suspension, JIT work and kernel time. Slow-call events include blocked time. JIT compilation, GL dispatch, readback and Linux time overlap and must not be summed. GL reads time the blocking API call, not the GPU's hardware execution units. Stream send time ends when the host accepts the write. It does not measure the subsequent guest copy or compositor processing. The memory syscall timer uses the kernel's 5 microsecond clock and can include preemption. Aggregates are bucketed by completion, so a partial bucket at a phase boundary may be attributed to a neighboring phase. Exact program-cache matches are counted on JavaScript lookups. Hot Wasm table hits do not enter the JavaScript compiler. V8 profiling can change this workload substantially. Do not rank improvements from one capture alone.

## Reproduce the memory comparison

Preserve a copy of each kernel built against the same translator. Start the local Kiln server with matching assets. Run `KILN_URL=http://127.0.0.1:4173/ node tools/page-bench.mjs path/to/before.wasm path/to/after.wasm`. This uses four fresh contexts in ABBA order. Each executes a freestanding workload compiled for Linux ARM64, with three measured passes of 262,144 integer loads per mapping type after warmup. A real fork verifies shared write visibility and private isolation. Browser routing selects the two kernel builds. This microbenchmark isolates one cost and cannot stand in for the desktop test.

To bound a diagnostic GDM run, use `KILN_BOOT_LIMIT_MS=300000`. If no second panel frame is observed, the test fails and closes the collector. The report shows the last scheduled tasks as unfinished when their switch-out is missing. A running interval can include host-side descheduling. A kernel RCU warning alone cannot determine why a worker stopped making progress.

## Captures from the tailnet

* [Direct session, updated kernel](evidence/ubuntu-iso/trace/reports/fastprofile.html) and [raw capture](evidence/ubuntu-iso/trace/fastprofile.tar.gz)
* [Direct session, reference kernel](evidence/ubuntu-iso/trace/reports/measured.html) and [raw capture](evidence/ubuntu-iso/trace/measured.tar.gz)
* [GDM startup stall](evidence/ubuntu-iso/trace/reports/gdm.html) and [raw capture](evidence/ubuntu-iso/trace/gdm.tar.gz)
* [GDM compiler breakdown](evidence/ubuntu-iso/trace/reports/stages.html) and [raw capture](evidence/ubuntu-iso/trace/stages.tar.gz)

Only the two direct-session captures contain CDP CPU samples. The two managed startup traces have the kernel, JIT and browser events without stack sampling. The last run splits time building a group into binary packing, WebAssembly.Module construction and WebAssembly.Instance construction. These substeps are included in compileMs. The timer records elapsed time across each JavaScript call. It cannot tell whether V8 was executing, collecting garbage or descheduled inside that call. CPU labels on Linux lanes refer to guest virtual CPUs. The names on worker lanes are creation-time labels and can differ from Linux comm after exec.
