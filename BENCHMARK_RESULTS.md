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

The original application test is distinct from R19. The first browser build loaded an 850 MiB guest image and launched /opt/chiaki/usr/bin/chiaki. A two-CPU trial showed only the X11 background for over six minutes. Kernel checks passed with a 1 GiB backing range in a 384 MiB guest. The reservation is sparse.

After generating the font and QML caches, Chrome showed Chiaki-ng content after about 8.5 minutes in a local diagnostic run (two guest CPUs, 2048 MiB, temporary overlay, 8192 translated blocks and 4096 tags per worker). The screenshot is in evidence/chiaki/linux-gui.png. Observed the empty title bar several minutes before the first populated screen. The tailnet run reached Linux in 13.57 seconds and produced a blank framed window after 353.7 seconds. A screenshot size threshold incorrectly counted the title as app content. The test now excludes window edges. The final deployment uses the diagnostic cache sizes without instrumentation. These measurements give no evidence of interactive frame rate.

## R20 UDP
Chrome on the authenticated tailnet URL ran the original ARM64 chiaki-cli discover against 255.255.255.255. It reported PS5 standby in 650 ms including CLI startup after guest boot. No wake or registration was requested. A separate local WebSocket to UDP echo run sent 3000 packets of 1200 bytes in batches of five every 5 ms. All returned, 9.62 Mbps payload, p50 0.66 ms, p95 1.14 ms, p99 1.75 ms. The load test redirects the socket destination to local loopback and excludes the browser, Tailscale and console.

## R21 • 720p60 generated media

The Chrome harness using the deployed HTTPS kernel and Chiaki Debian image received 180 of 180 generated frames through the ARM64 probe over vsock. It submitted 180 decoded textures to the Apple WebGPU device, scheduled 144000 audio samples per channel and returned Cross to the probe. The producer submitted 2295639 bytes of framed data including its size prefix over approximately 2.985 seconds. The first-to-last GPU submission interval yielded 61.43 fps because the first decoder output lagged input. The source rate was 60 fps. GPU submission is not a display refresh measurement. The test uses local playback modules with the deployed guest. See evidence/chiaki/webgpu-test.log and webgpu-test.png.

The initial cold run dropped 21 frames and missed input. Focus, a readiness handshake, bounded queuing and GPU warmup fixed those issues in the recorded run. An intermediate desktop trial dropped one frame. The benchmark excludes live transport, decryption, session initiation, physical gamepad and actual gameplay. The browser accepted prefer-hardware decoding and reported a non-fallback Apple Metal adapter. Hardware decoder use is not independently confirmed.

## R22 • Accelerated Qt menu

Fresh Chrome sessions on the Mac using the deployed Tailscale HTTPS URL and temporary guest storage. Two CPUs, 2048 MiB, no saved accounts. The last acceptance run reported Apple M3 Max via ANGLE Metal with hardware Canvas 2D enabled. A prior test also verified GPU compositing and rasterization. Timings include navigation, download and guest startup. These are individual measurements, not guarantees for other devices.

| Check | Elapsed |
| --- | ---: |
| Linux shell after navigation | 6.882 s |
| Visible Qt toolbar after navigation | 58.475 s |
| Click to manual-host form title | 4.605 s |
| Focus, type a test IPv4 address and see field content | 1.849 s |
| Back to toolbar | 1.385 s |

Two other compressed-image runs reached the toolbar in 58.95 and 58.96 s. The old 8.5-minute X11 measurement was local and only showed a partial frame. A local R22 toolbar check took 51.94 s. Gzip reduced the 1,151,897,600-byte guest image to 449,908,693 bytes. Only the final acceptance run checked both the exact dialog title region and toolbar text region. Earlier pixel checks could incorrectly count the discovered console row or the active Add button. See evidence/chiaki/qt-menu.log and qt-input.png.

Mobile layout check in Chrome on the Mac, 394 × 740 CSS pixels with touch emulation and temporary storage. Local two-CPU run reached the Qt canvas in 49.6 s. The deployed HTTPS eight-CPU run reported Linux ready at 6.9 s, detected the application process and displayed the Qt canvas at 55.9 s. Both passed touch switching between the menu and terminal. No physical Android timing was measured.

## R23–24 • Direct Chrome and static-only checks

Chrome 159.0.8154.113 installed the signed local IWA in a temporary profile. The guest booted in 2333 ms. A visible Qt toolbar was verified at 55487 ms after submitting the console form. Chrome's direct UDP events recorded a PS5 standby response and the test observed no WebSocket. No wake, pairing or streaming occurred. The Android emulator separately received a standby reply from the guest Linux CLI.

The original compressed Chiaki disk was 449908693 bytes. The new index has 550 independently addressable extents totaling 439017652 encoded bytes. The first read-ahead algorithm transferred 381481812 chunk bytes by the menu. The tuned static acceptance run needed 19655554 chunk bytes at Linux readiness (1970 ms) and 238319885 chunk bytes at Qt visibility (52070 ms). These counts include repeat chunk requests and exclude JS, Wasm, initial RAM filesystem and the manifest. Peak concurrent requests were six. No missing assets or WebSockets were detected. The entire all-profile static tree was 957308200 bytes. Largest asset was 14375610 bytes.

## Ubuntu Desktop • 2026-12-28

Chrome reported 16 logical processors. The browser UI selected eight vCPUs and 2048 MiB of guest RAM. A local disposable guest showed a ready shell at 2.438 seconds and a visible desktop with terminal at 15.994 seconds. Xfe opened after another 11.644 seconds from clicking Files. The first Tailscale run measured 2.897 seconds to Linux, 17.845 seconds to the desktop and 12.443 seconds for Files. These are single-run launch measurements on the Mac. They do not measure frame rate or physical phone performance.
The final Tailscale rerun measured 2.883 seconds to the shell and 16.870 seconds to xterm with the JWM panel visible. Click to launcher pixels took 62 ms. Click to the first file manager window took 11.835 seconds. See evidence/ubuntu-gui/.

## R27–28 • Ubuntu window graphics, 2026-12-28

Chrome on the Mac selected the Apple Metal 3 hardware adapter. The final Tailscale run reported 2.912 s to Linux, 18.048 s to the JWM panel and terminal, 66 ms to the launcher menu, 12.696 s for Xfe to open and 825 ms to close. Another Tailscale run measured 12.675 s and 622 ms. The local run measured 11.684 s and 623 ms. There is no demonstrated file-manager launch speedup. The tests use temporary filesystems, and the accelerated integration test copies the texture in test code to validate pixels.

The terminal drag test requested a 160-pixel move and measured 160.43 guest pixels after viewport scaling, with three visible layers, 13 additional GPU submissions and 1,945,584 additional uploaded bytes over the test interval. This includes unrelated changes such as cursor blinking. Xvfb may send redundant damage on movement.

The independent surfaceless ARM64 EGL test drew to a 1024×640 offscreen framebuffer and reported its expected center pixel in the guest and browser ([255,102,51,255] RGBA). The GNOME Shell process connected to Metal through WebGL 2 and initialized a virtual monitor but produced no verified desktop frame in the eight-minute diagnostic window. See evidence/gpu-windows.

### Official Ubuntu 26.10 ARM64 media, Chrome, Apple M3 Max

Two disposable browser boots with two virtual CPUs reached the SDK shell in 1.984 and 2.262 seconds (2 GiB configured, local File, excluding verification of the full download). Both surfaceless guest EGL probes produced the expected center RGBA [255,102,51,255] via ANGLE Metal. The probe uses its own surface. Neither result measures GNOME readiness. The static distribution smoke test opened Chiaki-ng's Qt view in 57.578 s with zero missing files and six simultaneous requests. These results are from a development machine under concurrent load.

Before GL command pipelining, Chrome with 3072 MiB on this Mac showed the first cursor-only frame at 474.537 s on one CPU and 518.127 s on two CPUs with worker profiling active. The next captured frames at 675.133 s and 610.401 s showed a partial panel and clock. The pointer position changed. Another motion on one CPU produced no frame within 1000 ms. GNOME is unusable at these timings. Concurrent processes, profiling and different initramfs revisions prevent attributing the difference solely to CPU count. The updated driver completed a separate 129-draw EGL test with correct center and edge colors, without establishing a desktop speedup.

The two-CPU run presented a third frame at 656.556 s. [Single-CPU panel screenshot](evidence/ubuntu-iso/partial-panel.png). The final static build regression reached Qt in 58.606 s. [Site checks](evidence/ubuntu-iso/site.txt) and [GL probe](evidence/ubuntu-iso/egl.txt).

### Automatic media and revised ARM64 compiler

Chrome on Apple M3 Max, two virtual CPUs. Automatic media with a clean browser context requested 40 distinct chunks through a save and reload test, with up to 11 concurrent requests. This is a shell and persistence workload. Loading GNOME and apps fetches additional content.

The compiler now batches blocks and uses the execution gate and page caches described in ARCHITECTURE.md. Measured on the same Wasm kernel with real Debian ARM64 executables, five new processes per command. The baseline used revision 16fdca5 of the translator and recompiler. Concurrent browser workloads were running, so results are indicative. Run `node tools/desktop-bench.mjs`. [Raw baseline](evidence/ubuntu-iso/before.jsonl) and [updated samples](evidence/ubuntu-iso/after.jsonl).

| Command | Earlier median ms | Updated median ms |
| --- | ---: | ---: |
| id -u | 781 | 408 |
| seq 1 10000 | 676 | 341 |
| dpkg-query -W libc6 | 1219 | 643 |
| sha256sum /usr/bin/dpkg | 814 | 519 |

The earlier automatic launcher with generic Mesa probes exceeded 300 seconds waiting for a window in one test. With incompatible Vulkan probing skipped, the browser recorded [two actual open and close cycles](evidence/ubuntu-iso/interactive.txt). First launch began at 46.505 s during GNOME startup and was shown at 266.765 s. The next open took 58.402 s. Mutter reported closure 4.779 s and 3.530 s after Ctrl+W. [Home](evidence/ubuntu-iso/nautilus.png), [closed](evidence/ubuntu-iso/nautilus-closed.png), [second window](evidence/ubuntu-iso/nautilus-repeat.png). These timings precede the D-Bus shortcut.

With FileManager1 activation and no preloading, time to a second frame was 209.080 s. The two window shown events took about 74 and 17 seconds. Close events took about 6 and 3 seconds. Screenshots exposed a timing race. The test now requires a presentation after each window signal.

The preloaded service run reached a second compositor frame in 202.485 seconds. Mutter signaled open in 55.642 s and 21.146 s and close in 5.899 s and 3.620 s. A subsequent check found that even after waiting for a flush following the window event, an initial dock repaint could be mistaken for a fully displayed window. Treat these results as event timings only. The visual acceptance test now checks the central 320 × 224 area of the desktop in addition to the signal and frame number.

### Deployed tailnet visual acceptance

Tested on Chrome, Apple M3 Max, 2 guest CPUs, disposable overlay, guest network off. The browser loaded the release over Tailscale with no file selection. A first frame can contain only a pointer. The measured second frame showed a GNOME panel. Both cycles used Apps → Files, Ctrl+W, lifecycle signals and a check for actual changes in the center of the screen. Open means the window is visible. Loading the directory can take longer. The strict test exited with a failed startup assertion. Neither open nor close met its latency target.

| Observation | Time |
| --- | ---: |
| Shell | 2.868 s |
| [Second GNOME frame](evidence/ubuntu-iso/live/panel.png) | 185.786 s |
| [First window](evidence/ubuntu-iso/live/files-0.png) | 42.810 s |
| [First close](evidence/ubuntu-iso/live/closed-0.png) | 13.083 s |
| [Second window](evidence/ubuntu-iso/live/files-1.png) | 16.893 s |
| [Second close](evidence/ubuntu-iso/live/closed-1.png) | 4.672 s |

[Full visual test log](evidence/ubuntu-iso/live/browser.log.txt). The prior 610.401 s second-frame measurement was a profiled run with local ISO selection. The approximately 70% reduction is an observed difference across builds and conditions, not a controlled estimate for the JIT alone.

### Direct block dispatch, 2026-12-28

The local Chrome runs used two guest CPUs, 3072 MiB, disposable storage, automatic media and the existing central-pixel checks. Numbers are seconds. Runs overlapped other tests and the baseline and enlarged-cache experiments included compiler instrumentation. Use these for direction, not isolated estimates of each change.

| Trial | Second frame | First open | First close | Reopen | Close again |
| --- | ---: | ---: | ---: | ---: | ---: |
| 8e0ebc1 baseline | 192.80 | 65.67 | 8.42 | 19.29 | 4.82 |
| Direct Wasm table | 184.25 | 53.42 | 4.84 | 18.12 | 2.55 |
| Larger compiled cache | 141.40 | 49.22 | 3.32 | 11.78 | 1.46 |
| Validated successor links | 132.47 | 46.23 | 3.01 | 10.07 | 1.56 |
| Main-thread desktop cache | 118.23 | 41.87 | 2.55 | 10.28 | 1.20 |
| Resident scalar access | 109.71 | 40.36 | 2.87 | 8.54 | 1.59 |

[Stage measurements](evidence/ubuntu-iso/dispatch/stages.txt). Every trial missed the acceptance targets. One baseline worker had made over 1.36 billion dispatch calls and spent 56.9 seconds building and compacting code by the end of the second cycle. With direct dispatch, cached entries no longer cross JavaScript. The renderer process reached approximately 7.5 million KiB RSS in one desktop run. This includes browser, kernel, user processes and JIT storage.

The Debian compute comparison ran three iterations per command with the same kernel. The baseline used the 8e0ebc1 JavaScript compiler and initramfs, the candidate used desktop cache mode before the final scalar change. Median milliseconds went from 4535 to 3148 for a 100,000-number awk sum, 3320 to 2956 for reverse sorting 50,000 integers, and 21598 to 17045 for a 50,000-iteration shell loop. [Raw timings](evidence/ubuntu-iso/dispatch/compute.txt). Reproduce the workload with `node tools/desktop-bench.mjs --compute`.

The final HTTPS tailnet run, without parallel GNOME trials, reached its second compositor frame in 102.833 seconds. The previous release took 185.786 seconds. This is a 44.6% decrease in this comparison. Host load and caches can affect timings. The browser connected to ANGLE Metal. The screenshots confirm visible windows and their disappearance. The window contents were still loading at capture time.

| Cycle | Visible window | Desktop restored |
| --- | ---: | ---: |
| First | [33.971 s](evidence/ubuntu-iso/dispatch/files-0.png) | [7.747 s](evidence/ubuntu-iso/dispatch/closed-0.png) |
| Second | [9.278 s](evidence/ubuntu-iso/dispatch/files-1.png) | [1.021 s](evidence/ubuntu-iso/dispatch/closed-1.png) |

[Visual test log](evidence/ubuntu-iso/dispatch/visual.txt). The latency test failed. The two cycles executed with no page exceptions. Storage and corrupt download checks also passed on the deployed URL.

### GTK client and fork release

Chrome on Apple M3 Max over the HTTPS tailnet site. The guest used automatic Ubuntu 26.10 media, 3072 MiB memory, a disposable overlay and guest networking off. Hardware draw counters come from the application WebGL 2 context independently of Mutter. Tests used the real Home directory and Ctrl+W. [Live browser log](evidence/ubuntu-iso/gtk/tailnet/browser.txt).

| Direct launcher, one guest CPU | Seconds |
| --- | ---: |
| Linux console | 2.879 |
| [Second GNOME frame](evidence/ubuntu-iso/gtk/tailnet/panel.png) | 140.162 |
| [First window](evidence/ubuntu-iso/gtk/tailnet/files-0.png) | 32.216 |
| [First close](evidence/ubuntu-iso/gtk/tailnet/closed-0.png) | 3.425 |
| [Reopen](evidence/ubuntu-iso/gtk/tailnet/files-1.png) | 8.300 |
| [Second close](evidence/ubuntu-iso/gtk/tailnet/closed-1.png) | 2.840 |

The single-CPU run used no concurrent Kiln sessions. It failed the speed gate. The first visible window was still populating. The two-CPU run with concurrent workloads reached its second frame at 126.394 seconds but timed out waiting for Files. [Two-CPU log](evidence/ubuntu-iso/gtk/parallel-run.txt). A local two-CPU diagnostic requested Files during startup and captured a [populated Home window](evidence/ubuntu-iso/gtk/local-home.png) with a [subsequent close](evidence/ubuntu-iso/gtk/local-close.png). The runs have different CPU counts and host loads from the older release, and they exercise a new GTK driver and threaded fork. Do not treat the desktop timing changes as an isolated JIT comparison.

The tailnet browser completed the [multithreaded fork fixture](evidence/ubuntu-iso/gtk/browser-fork.log) in 495 ms for the entire workload, including ten forks and five execs. The dirty-page clone and pthread fixture took 343 ms. Separately the native Wayland driver compatibility check recorded a 940 × 600 frame followed by 957 × 608, with 43 and 81 cumulative draw calls. These are not GNOME launch times.

The first isolated one-CPU GDM retry reached graphical.target after 48.666 s and started Mutter on Metal, but colord spent 82.802 s of CPU time and timed out. With two CPUs and bounded startup attempts, graphical.target took 34.268 s and the kernel again reported an RCU stall. These are system initialization times, not desktop readiness. The experimental managed boot now masks the unavailable color-management and power-device services in the guest's transient systemd configuration.

### Instrumented Linux and GTK runs

[Interactive report](evidence/ubuntu-iso/trace/reports/fastprofile.html) · [Trace archive](evidence/ubuntu-iso/trace/fastprofile.tar.gz) · [Earlier profile](evidence/ubuntu-iso/trace/reports/measured.html). Runs were sequential over the tailnet in fresh Chrome contexts on the M3 Max, one virtual CPU, automatic Ubuntu media, disposable data, no guest networking. No GDM or service polling during these direct-session timings. Open requires a real Mutter shown event, a newer frame and changed central pixels. A folder listing can finish later. The strict test failed.

| Build and mode | Panel | Open | Close | Reopen | Close again |
| --- | ---: | ---: | ---: | ---: | ---: |
| Reference control | 114.321 s | 55.503 s | 1.133 s | 9.521 s | 1.644 s |
| Reference profiled | 167.510 s | 34.143 s | 7.587 s | 9.053 s | 3.393 s |
| Leaf cache control | 142.517 s | 26.723 s | 2.598 s | 6.314 s | 3.073 s |
| Leaf cache profiled | 160.158 s | 37.480 s | 7.042 s | 6.532 s | 3.246 s |

The panel-plus-open sum moved from 169.824 to 169.240 seconds without profiling. The data do not support claiming a material reduction in time to Files. Enabling tracing and stack sampling coincided with a 12.4% longer panel time on the newer build. Individual phase differences include normal variation and readiness of the preloaded application. Do not subtract a fixed overhead percentage.

On the newer profiled run, input reached GNOME about 75 ms after click dispatch. FileManager1 was called another 4 ms later. The GTK GPU context appeared at 25.33 s after the test started opening Files. The D-Bus reply came at 27.75 s, first GTK swap at 30.38 s, and the pixel test passed at 37.48 s. Browser readback calls summed to 5.22 ms. Nautilus and Shell were scheduled for 19.32 s and 11.91 s. JIT generation was 9.57 s across workers. These measures overlap. The second open spent much less time compiling (0.35 s) and still required 4.19 million subpage memory loads. The first close spent 4.95 s scheduled in Shell, and the second spent 2.39 s there. See PROFILING.md for timing boundaries.

The matched [memory microbenchmark](evidence/ubuntu-iso/trace/page-bench.txt) used fresh browsers in ABBA order with the same ARM64 translator and 262,144 scalar reads per pass. Six samples per kernel after warmup. Shared median 151.335 → 91.393 ms, about 40% lower. Private median 3.530 → 3.545 ms. Every guest confirmed both sharing and isolation across fork. The retained kernel change optimizes the measured memory primitive. A separate 24-test burst, kernel sibling guard and JIT fork fixture passed.

The passive two-CPU GDM boot [trace](evidence/ubuntu-iso/trace/reports/gdm.html) recorded graphical.target at 38.998 seconds and the first Linux RCU warning at 131.527 seconds. It timed out without a second frame. CPU 0 had no recorded switch-out for its last 193.469 seconds. This interval is right-censored and excluded from the paired scheduling totals. Worker compilation averaged 0.046 ms per group during the first 20 seconds. In the 140–160 s window, the 145 groups averaged 132.49 ms each. The follow-up [stage trace](evidence/ubuntu-iso/trace/reports/stages.html) measured the WebAssembly constructors separately and reproduced the slowdown without the earlier service polling. The initial uninstrumented GDM check also timed out after 660 seconds with no verified managed desktop.

The [second managed trace](evidence/ubuntu-iso/trace/reports/stages.html) reached graphical.target at 38.281 s and recorded a scheduler warning at 140.377 s. The bounded test timed out waiting for a second desktop frame. From 140–160 s the 141 new groups spent 19,903.87 ms total in the compilation wrapper. WebAssembly.Module construction accounted for 19,892.17 ms, WebAssembly.Instance for 4.38 ms, and packing for 1.53 ms. Individual module calls lasted as long as 297.11 ms in that interval. These are summed worker wall times. They do not establish which browser-internal operation, memory-pressure event or scheduling delay caused the regression.

The profiled direct session recorded 100,156 task switches, 62,629 wakeups, and no detected kernel ring loss. Stack sampling reported 3 failures and 123 lost collection windows. V8 samples are incomplete. See the [collection guide](PROFILING.md) for clock corrections, missing intervals, coverage limits and reproducible commands. One memory load returned a negative result during the profiled boot. The counters do not identify its caller or errno, and no causal connection to the stall has been established.

### Linked blocks and managed login

A Chrome run on the Mac through the tailnet with two guest CPUs, temporary
storage and guest networking disabled reached graphical.target at 17.121 s
of guest userspace time. The second compositor frame arrived at 143.076 s
from navigation. Nautilus appeared in 17.486 s and 2.828 s and closed in
1.790 s and 0.974 s. GDM, the user manager, GNOME's Ubuntu session target
and Shell reported active afterward. The speed gate failed. The first
visible window can be empty and the background and icons are incomplete.
See [run log](evidence/ubuntu-iso/managed/disposable/run.log).

### Android 14 ARM64 AVD over tailnet HTTPS

The test used a read-only wb_phone instance with 8192 MiB, six emulator
cores, host graphics, default persistent storage, Internet and two guest
CPUs. Chrome 113 stopped on an unavailable Promise.withResolvers.
Chromium 162.0.8246.0 (Android_Arm64 snapshot 1783409) reached systemd
startup in 31.468 guest seconds. The observer first saw hardware WebGL
at 135.068 s and input readiness by 140.265 s from navigation. At 205.979 s
the renderer RSS was 4,556,432 KiB with zero frames, followed by a page
crash. Android libc reported mmap failure in PID 5870. Guest process
checks ran during boot, so this was a diagnostic run. The earlier
phone-sized desktop Chrome test also crashed without a second frame.
No usable Android desktop or Files times. See [observer](evidence/ubuntu-iso/managed/avd/observer.log)
and [Android crash](evidence/ubuntu-iso/managed/avd/crash.txt).

## Browser task multiplexing and JIT reuse

Mac Chrome ran Debian ARM64 on two guest CPUs. Each trial opens a new
browser and times launching real /usr/bin/cat processes sequentially and
exchanging a distinct byte with each. After a 750 ms settle it samples the
largest renderer's RSS. It then concurrently exchanges another byte and
checks EOF and exit status for every process. Dedicated and pooled modes
use the same JIT and kernel. Order was dedicated, pooled, pooled, dedicated.
Each cell is the mean of two trials. RSS includes shared pages. These
are small samples without confidence intervals.

| Workload | Mode | Host workers | Live RSS MiB | Launch ms | Wake and exit ms |
|---|---|---:|---:|---:|---:|
| 12 local | dedicated | 65 | 898.41 | 528.5 | 62.5 |
| 12 local | pooled | 6 | 720.57 | 214 | 68 |
| 24 HTTPS tailnet | dedicated | 89 | 1163.55 | 1154.5 | 82.5 |
| 24 HTTPS tailnet | pooled | 6 | 839.04 | 424.5 | 113.5 |

With 24 clients, pooling lowered live renderer RSS by 27.9% and time
to launch by 63.2%. Wake and exit cost rose by 31 ms. This workload
isolates the worker policy. It does not estimate desktop latency.
Run `KILN_URL=http://127.0.0.1:4173/ KILN_CLIENTS=24 node tools/lane-bench.mjs`.
[12-client samples](evidence/ubuntu-iso/lanes/bench.ndjson)
and [24-client samples](evidence/ubuntu-iso/lanes/bench24.ndjson).

### Ubuntu GNOME through GDM

Both Mac HTTPS trials completed the two visible Files cycles, followed
by successful checks of GDM, the user manager, the Ubuntu session target,
GNOME Shell and Wayland. Both failed the speed gate. Times are seconds.
The panel column measures the second compositor frame from navigation.
The window gate checks the guest lifecycle, changed center pixels and
hardware GTK draw activity. Folder contents can still be missing there.

| Profile | Peak renderer GiB | Panel | Open 1 | Close 1 | Open 2 | Close 2 |
|---|---:|---:|---:|---:|---:|---:|
| [Persistent, Internet](evidence/ubuntu-iso/lanes/mac-persistent/measurements.txt) | 4.34 | 343.87 | 49.07 | 32.23 | 16.40 | 5.46 |
| [Temporary, offline](evidence/ubuntu-iso/lanes/mac-temporary/measurements.txt) | 7.94 | 204.36 | 13.62 | 1.14 | 3.62 | 1.62 |

The persistent run peaked at 317 active tasks on six workers. It was a
diagnostic run with sampling, guest log checks and other tests overlapping.
Its 4.34 GiB peak compares with 6.57 GiB for an earlier crashing persistent
run. Workload duration, memory compression and host load differed. The
temporary run used the follow-up wait recheck patch. It used more RAM than
the persistent trial. An earlier temporary run in this document reached
the panel in 143.08 seconds. Performance has regressed on that comparison.

The original AVD reached exactly 65,530 mappings, the emulator's limit.
A smaller cache reduced the count but still crashed with a 509 GiB
virtual footprint. The first multiplexed run peaked at 36 renderer
threads, 8,849 mappings and 4.49 GiB RSS. It timed out after ten minutes
without a frame. The next run reached a black first frame. An unrelated
app backgrounded Chromium during that run, so data collection was split
and the observer was stopped after the stall. Later testing used the
same AVD and a reloaded tab. See the [evidence directory](evidence/ubuntu-iso/lanes).

### Final AVD run

Android 14 ARM64, 8 GiB read-only phone AVD, host graphics, Chromium
162.0.8246.0, two guest CPUs and four scheduling workers. The tailnet
GDM URL used Internet and persistent storage. Android used the compact
session. The foreground run reused the test tab after reload. The previous
attempt suffered a Chromium GPU process crash and the first frame was
black. The successful run displayed the GNOME panel, Home window and
desktop after closing. No claim is made about a physical Android device.

| Event | Measured seconds |
|---|---:|
| WebGL observed | 66.45 |
| First frame observed | 248.16 |
| Second frame observed | 253.31 |
| First Files open / close | 136.39 / 13.71 |
| Second Files open / close | 22.63 / 33.92 |

Startup steps were sampled approximately every five seconds. Files
timing used browser input, compositor events and pixel changes. The
[GTK capture](evidence/ubuntu-iso/lanes/avd-current/home-loading.png)
shows Home still loading. The page's separate WebGPU framebuffer probe
overwrote the WebGL label in the screenshot. The subsequent UI change
preserves the compositor status. [GTK renderer and cycle log](evidence/ubuntu-iso/lanes/avd-current/files.txt).

The initial observer sampled through the panel. Additional samples
started about 331 seconds after navigation, leaving a gap during the
first launch. Observed peaks across these intervals were 40 renderer
threads and 20,656 virtual mappings. Files samples peaked at 6.30 GiB
RSS and 6.92 GiB combined RSS and swap. Peaks need not coincide and
RSS includes shared pages. This desktop is still memory-intensive.
[Startup samples](evidence/ubuntu-iso/lanes/avd-current/android-memory.ndjson)
and [application samples](evidence/ubuntu-iso/lanes/avd-current/files-memory.ndjson).

A local experiment exporting a Wasm table for lazy function wrappers
reached 197.5 s and 7.21 GiB on a temporary Mac session, but first
open took 18.61 s versus 13.62 s in the deployed test. Differences
in delivery and host load confound that comparison. Kept the export
path exercised on both the Mac and AVD.

## Ubuntu Touch phone profile

The deployed tailnet page ran the Linux Wasm kernel and Ubuntu 26.10 ARM64
binaries through Kiln's JIT. The Mac used Chrome in a 412 × 888 touch
viewport. Android used Chromium on an Android 14 ARM64 phone AVD with
8 GiB, six emulator cores and host graphics. Kiln used two guest CPUs,
persistent disk and Internet mode in both. The Mac browser context was
fresh. Android reused its testing tab, disk and browser cache. The last
change to suppress terminal autofocus during boot was applied after
the Android test.

| Diagnostic in seconds | Mac Chrome | Android AVD |
|---|---:|---:|
| Console controls enabled | 2.40 | 6.51 |
| Wallpaper and dock visible | 41.99 | 95.71 |
| Calculator from dock tap | 24.02 | 28.11 |
| First digit visible after tap | 0.73 | 1.56 |

[Mac timings](evidence/ubuntu-touch/mac/results.json) and
[AVD timings](evidence/ubuntu-touch/android/results.json) are individual
runs. The shell check samples wallpaper and icon pixels. The app check
requires visible keypad labels, an orange equals key and positive client
draw counts. The first digit check polls the result area at 50 ms
intervals. The final arithmetic result was verified visually. Both
graphics paths reported Apple Metal, through the emulator's GLES
translator on Android.

Earlier Mac and AVD runs took 66.61 and 122.49 seconds to the dock.
A repeat on Mac took 46.97 seconds. The newer build sized the distribution
wallpaper for the portrait screen, omitted hardware-only session services
and increased the shell page cache. Caches, host load and test order varied.
These measurements do not isolate each change. No run met a 30-second
startup target. See [comparison data](evidence/ubuntu-touch/comparison).

In separate local trials, removing unused Xvfb GLX loading reduced the
number of unique 4 KiB blocks read before the desktop from 110,894
(433.2 MiB) to 62,252 (243.2 MiB). The final disk had 59,012 such blocks
(230.5 MiB) in a local trial. The deployed Mac test requested about 145 MiB
of distinct compressed disk chunks to the dock. Chunk response counters
include cache hits and are not wire traffic measurements. The guest's
private-mapping microbenchmark dropped from 243 ms to 191.5 ms on average
for 16 sparse mappings. Small command startup was little changed. See
[guest tests](evidence/ubuntu-touch/comparison/sparse.log).

## Ubuntu Touch Browser Fetch • 2026-12-29

| Run | Package | curl | Index update | apt install | End to end |
| --- | --- | ---: | ---: | ---: | ---: |
| [Mac Chrome, static localhost](evidence/browser-fetch/mac.json) | hello | 0.39 s | 70.68 s | 89.39 s | 164.26 s |
| [Android AVD, static localhost](evidence/browser-fetch/android.json) | hello | 1.86 s | 126.91 s | 138.68 s | 272.79 s |
| [Android AVD, reused disk](evidence/browser-fetch/universe.json) | figlet | 2.62 s | 49.07 s | 180.78 s | 238.50 s |
| [Mac Chrome, HTTPS tailnet](evidence/browser-fetch/tailnet.json) | hello | 0.69 s | 53.94 s | 103.56 s | 162.55 s |

Single live runs under variable host load, including simultaneous Mac and
Android work. Totals include loading the application, verification, execution
and disk sync. The new-disk updates retrieved 16.7 MB of signed Ubuntu
indexes. curl times include starting the guest process. These are elapsed
times for the whole commands. They do not isolate network latency or
desktop readiness. The Universe run used a preceding build and reused
the disk after installing hello. The fresh Mac and AVD runs used the final
runtime and matching static headers. The tailnet hostname was redacted.
See the [reproduction instructions](tools/static-network.md).

## Kiln OS • 2026-12-30

Cold launches on the Apple M3 Max. Each row is a single end-to-end run.
The Mac was the HTTPS tailnet client as well as the host. Android ran
Chromium under an ARM64 emulator using the Mac GPU. Both static runs
used the final CloudFront export with no network backend.

| Browser | Agent shell | Desktop shell | Tiled terminal | Enter to file verification | Presentation |
| --- | ---: | ---: | ---: | ---: | --- |
| [Mac Chrome](evidence/kiln-os/mac/results.json) | 1.20 s | 1.14 s | 4.67 s | 103 ms | WebGPU, Apple Metal |
| [Android AVD](evidence/kiln-os/android/results.json) | 2.07 s | 2.05 s | 7.17 s | 143 ms | WebGL 2, emulator host GPU |
| [Mac over HTTPS](evidence/kiln-os/tailnet.json) | 1.35 s | 1.27 s | 4.96 s | 331 ms | WebGPU, Apple Metal |

The Agent check committed a Git file, then checked the worktree, object
and commit again after switching to Desktop. Enter timing includes
starting a separate process to verify the file created by the X terminal.
The AVD also received text via the on-page mobile input adapter.

An independent [Mac pixel test](evidence/kiln-os/visual/measurements.json)
on an empty temporary session measured 4.56 s to the first terminal,
1.61 s to a second terminal, 249 ms to close it, 2.90 s to Files pixels
and 40 ms to switch workspace. Guest free reported 81,456 KiB used.
That excludes the browser, driver and host JIT memory. The sum of
encoded resource sizes at first text was 30,161,211 bytes (28.76 MiB).
The persistence tests include reading Git data during graphical boot
and load more. These sizes do not measure wire bytes or indicate an
entire distribution download.

On the Mac, an early OpenCode test showed the actual [OpenCode
prompt](evidence/kiln-os/opencode.png) after approximately 352 seconds.
This includes guest-local service startup and the TUI, with 10-second
sampling. Its CLI-only version check took around 28 seconds. Provider
inference is excluded. The [browser API check](evidence/kiln-os/browser-api.log)
read the public model list and ran Git, Node and GCC without a relay.

The 352 s OpenCode result describes one visible prompt. In the
[separate offline retry](evidence/kiln-os/opencode-retry.json), the
service opened its loopback port at 79.3 s and the authenticated probe
succeeded at 80.8 s. The TUI reported a lost connection. The client
test hit its 540 s prompt deadline at 620.8 s total. There were no
external transport attempts. The prompt screenshot alone does not
establish durable client connectivity.

A [two-CPU Mac run](evidence/kiln-os/opencode-two-cpus.json) on the same
export completed the interactive checks. OpenCode's log showed nine
event-stream connection timeouts followed by a successful connection.
We typed a draft at 300 s, observed it at 326 s and saw the command
palette at 399 s. [Draft](evidence/kiln-os/opencode-draft.png) ·
[Commands](evidence/kiln-os/opencode-commands.png). No prompt was sent
to a model. These are observed elapsed times under concurrent load
with periodic in-guest diagnostics. A separate JIT experiment using
a larger helper-thread cache did not eliminate event connection failures
and was excluded from the release.

## Rust server • 2026-12-31

Apple M3 Max, macOS, Chrome client on the hosting Mac. Tailnet tests
negotiated an actual Tailscale IPv4 ICE candidate over HTTPS signaling.
Each time below is an observed sample, with different start conditions.
Preboot times exclude off-path preparation. Connection-to-pixel tests
start immediately before pressing Connect. They include signaling,
video decode and the matching frame, with no remote-device WAN latency.

| Workload | Time |
| --- | ---: |
| [Cold existing user disk to terminal pixels](evidence/rust-server/desktop/cold-and-resume.json) | 5,648 ms |
| [Clean prebooted desktop over the tailnet](evidence/rust-server/desktop/preboot.json) | 198 ms |
| [Returning user on port 4175](evidence/rust-server/desktop/cold-and-resume.json) | 99 ms |
| [Two clean local identities](evidence/rust-server/desktop/isolated.json) | 175 and 119 ms |
| [Preloaded Chromium, local, then resumed](evidence/rust-server/chromium/preloaded.json) | 169 and 85 ms |
| [Prebooted console, local, then resumed](evidence/rust-server/terminal/result.json) | 58 and 47 ms |
| [Cached fresh Wasmtime BusyBox shell](evidence/rust-server/cache-final.jsonl) | 168.87–169.55 ms |
| Same fresh shell without compiled-code cache | 827.03 and 832.48 ms |

Preloading Chromium took 34.02 s before the local connection test.
Without preload, [the direct Rust host](evidence/rust-server/qa/final-apps.json)
read the page's computed title at 29.19 s. [The tailnet test](evidence/rust-server/chromium/timings.json)
sampled actual page pixels at 42.93 s after starting the viewer, including
a launch delay and 8-second polling. A later frame showed the complete
Qwen and human text. The test deliberately waited after input. Its total
elapsed time is not a typing-latency estimate.

[Two live viewers on separate Rust machines](evidence/rust-server/isolation.json)
used 69,760 KiB broker RSS and 372,256 + 296,432 KiB worker RSS, or
721 MiB combined. With both Qwen drivers active the sum was 1,019 MiB.
Both worker processes exited after the test's short idle policy. The
[earlier Node comparison](evidence/server-footprint/node-processes.json)
used 1,184,384 KiB for two live desktops including the broker. The Rust
sample was about 38% lower. Versions, process layout and mounts differ.
Summed RSS double counts shared pages and excludes browser clients.
The [Rust single-worker check](evidence/rust-server/qa/final-apps.json)
used 280,560 KiB at xterm and 1,859,616 KiB with Chromium and Qwen.
VM memory limits exclude host compilation, JIT, worker and graphics costs.

The [early JS checkpoint](evidence/rust-server/early-checkpoint.jsonl)
is about 0.75 MiB and precedes the Linux scheduler. No meaningful shell
speedup was established from restoring it. The measured interactive
speedup came from preboot and live process suspension. Earlier
[Wasmtime feasibility](server/rust-probe/README.md) numbers measure
an isolated loop and predate the full Rust host.

## NixOS request profile on Apple silicon

[Raw measurements](evidence/nixos/) use one warm worker and capacity two.
The release uses 96 MiB guest RAM for tasks. Local HTTP includes admission,
guest work, persistence and child disposal. The harness waits for a spare
outside timed warm samples.

| Workload | Result |
|---|---|
| Read fresh boot ID, 10 warm calls | 5.83 ms median |
| Increment persistent state, 10 warm calls | 20.99 ms median, 80.34 ms maximum |
| Last warm worker RSS, identity / state | 97.6 / 96.7 MiB |
| Read private ext4 file | 132.36 ms |
| Start packaged Python and double an integer | 1,725 ms, 160.6 MiB host RSS |
| Persistent counter after broker restart with reserve disabled and compiled cache retained | 247.49 ms |
| Chrome on tailnet, warmed click to output | 32–69 ms for four clicks |
| Immediate burst, two reserve misses | 424 and 476 ms click to output |
| Full 128 MiB NixOS boot, cold userspace code cache | 15.118 s to prompt, 16.213 s through system checks |
| Tailnet full console while still booting / same shell reconnect | 9.635 s / 42 ms to history |

The 64 MiB task suite also passed before the final mapping optimization.
Full systemd was degraded at 64 MiB. Use 128 MiB for that profile.
Mapped kernel vs compressed cache alone, ten alternating runs each with
no optional applications, reduced median prompt time from 202.28 to
182.19 ms and RSS from 107568 to 98536 KiB. The initial compile remains
expensive. The deployed task service first reached readiness in 1.38 s.
The 98,512 byte early checkpoint took about 3 ms to restore. In a separate
base shell test the warm median was 149.45 ms with restore vs 141.11 ms
without. The fast path depends on reserving an already running guest.

Full boot read 284,245 encoded bytes of the optional image by first input
and 7,168,570 through the application tests. The installed release including
both native binaries and both indexed images measured 239,596,531 bytes.
These are usage samples. RSS counts shared pages and can exceed guest RAM.

## Python application snapshot, zero warm workers

[Apple silicon measurements](evidence/app-snapshot/python.json) include
HTTP, fresh Wasmtime process, Wasm Linux boot, ARM64 restore, handler and
worker disposal. Broker startup with a new cache took 1,220 ms and its
first HTTP request took 300 ms. Both initial and final worker counts were
zero. The broker alone was 4.0 MiB RSS at readiness. Each latency row
uses three batches. Memory rows use separate overlapping 500 ms holds.

| Concurrent users | Median HTTP | Median calls/s | Peak sampled RSS per worker | With 8 MiB extra |
|---|---:|---:|---:|---:|
| 1 | 226 ms | 4.43 | 90.2 MiB | 98.5 MiB |
| 2 | 232 ms | 8.59 | 90.3 MiB | 99.0 MiB |
| 4 | 236 ms | 16.68 | 91.1 MiB | 99.2 MiB |

Per-worker memory divides simultaneous peak aggregate RSS by worker count.
Shared pages count repeatedly. A [paired run](evidence/app-snapshot/comparison.json)
using the same script and a disk-capable guest measured median 253 ms
for restored Python vs 1,864 ms for ordinary Python, three requests each.
The demo flushes stdout and exits directly. Complete CPython shutdown
took the earlier zero-reserve median to 438 ms. The snapshot occupies
14,589,952 bytes. Chrome on the private tailnet measured 417, 601 and 476
ms from click through visible output. These are short samples, not SLAs.

[OpenCode](evidence/app-snapshot/opencode.json) reached the authenticated
API with seven threads, stayed live during [42 separate Python restores](evidence/app-snapshot/alongside.json),
and answered after a 520 ms host pause. Resume through authenticated probe
and thread recount took 195 ms. The same process remained resident.

## OpenCode 2.7.0 with the source VM killed

[Publication evidence](evidence/opencode-restore/publication.json) records
75.31 s for guest and service initialization including repeated probes,
a 247 ms dump and 1,038,683,185 bytes of checkpoint files before the ready
manifest. The publisher was killed and reaped. The source container exited.
No guest was reserved. The shared workstation EROFS image is separate.

On this Apple silicon Mac with OrbStack Linux ARM64 each row is one
concurrent batch. Times are medians across users within the batch.
Process time includes CRIU and pager setup. Launch time includes Docker
startup, compatibility and entropy checks, a guest marker write, and a
successful authenticated OpenCode HTTP response. Memory is mean settled
PSS across each user's whole PID namespace, including the controller
and pager, three seconds after session checks.

| Paging | Users | Process ms | Launch to authenticated response ms | MiB per user |
|---|---:|---:|---:|---:|
| [Demand](evidence/opencode-restore/final-demand.json) | 1 | 23.8 | 4416 | 308.5 |
| Demand | 2 | 23.4 | 3050 | 298.7 |
| Demand | 4 | 21.7 | 3129 | 295.6 |
| [Eager](evidence/opencode-restore/final-eager.json) | 1 | 414.9 | 2720 | 1062.6 |
| Eager | 2 | 221.2 | 2144 | 1048.7 |
| Eager | 4 | 236.8 | 2158 | 1045.0 |
| [Standard lazy](evidence/opencode-restore/final-lazy.json) | 1 | 24.5 | 1941 | 1057.3 |
| Standard lazy | 2 | 20.7 | 2368 | 1049.1 |
| Standard lazy | 4 | 25.9 | 2763 | 1047.6 |

All four demand-mode callers were authenticated within 3.71 s. Settled
PSS for Wasmtime alone was 276 MiB per user. Standard lazy paging loaded
most memory in the background. On-demand recovery avoids that copy.
The samples include host scheduling and a potentially hot filesystem
cache. They exclude Docker engine overhead and kernel memory. These are
short tests, not capacity or tail-latency estimates. Additional priming
of the source endpoint did not reliably improve first response time.

## Portable Wasm OpenCode, no CRIU or warm workers

The same macOS ARM64 generation was transferred to Linux ARM64 on the
same Apple silicon Mac. Source and priming hosts exited. Each timing
starts before spawning a new Rust host and ends on authenticated HTTP
200 from the restored guest OpenCode server. The tests use compiled
module files on each destination. No other copy of the guest is needed.

| Local guest storage | Repeats below 500 ms | Median | p95 | One-time setup |
|---|---:|---:|---:|---:|
| [macOS](evidence/portable/latency.json) | 20/20 | 274 ms | 337 ms | 1.03 s after rebuilding the host |
| [Linux volume](evidence/portable/linux-local.json) | 20/20 | 314 ms | 419 ms | 3.31 s after extraction |

A [second Mac batch](evidence/portable/mac-repeat.json) also passed 20/20.
[Linux reading through Mac bind mounts](evidence/portable/linux-bind.json)
passed 19/20, with a 511 ms outlier. A separate bind-mount check took
549 ms. First compilation on Linux took 2.64 s in the bind-mounted test.
Deployment setup and container launch are outside the request measurements.
There is no guarantee for a cold filesystem cache or every run.

| Simultaneous users | Slowest macOS ready | Mean worker RSS | Slowest Linux volume ready | Mean worker RSS |
|---:|---:|---:|---:|---:|
| 1 | 334 ms | 214 MiB | 314 ms | 239 MiB |
| 2 | 295 ms | 215 MiB | 309 ms | 174 MiB |
| 4 | 351 ms | 215 MiB | 361 ms | 176 MiB |

[Raw results](evidence/portable/) cover one batch at each level, with eight
live OpenCode threads per restored worker. RSS sampled after the marker
check counts shared pages repeatedly. Each guest created and listed its
own session and saw no other caller's marker. Session creation was a
separate multi-second operation. No model provider was used. The deployed
snapshot is 896,738,471 logical bytes, including sparse regions. The
private archive with the workstation disk and Wasm modules is 1,091,208,683
bytes. Publication is offline work. A second end-to-end build took 85.9 s
and restored to an authenticated response in 280 ms.
