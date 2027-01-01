# Behavioral baseline

R1 through R6 were reviewed in the first transfer. R7 through R11 were reviewed separately. These are independent acceptance contracts. A test of a subset does not close the parent requirement.

| ID | Contract and acceptance condition |
|---|---|
| R1 | A local Linux shell runs on a kernel compiled directly to WebAssembly and executes unmodified ARM64 binaries through Linux memory management. Verify build target, executable architecture and real process behavior together. |
| R2 | CLI selects Alpine by default with networking, Debian or a minimal offline-capable BusyBox system. Accept custom image locations. Ctrl-] ends the session. |
| R3 | Run a guest shell command under a selected working directory, preserve both byte streams and return exit status or 128 plus signal. Launch error returns 125. Deadline returns 124. Delayed console input reaches the shell. |
| R4 | Ephemeral sessions start fresh. Durable state survives reopening per distribution. Support portable data images, read-only or writable directory sharing, memory limits, localhost port forwarding and network disablement. |
| R5 | Node and browser JS support independent guest lifecycle, byte subscriptions, input, resizing, sync, metrics and a single terminal exit result. Base guest needs no network once provisioned. |
| R6 | Execute argv without host shell expansion. Honor cwd, environment, input, user and encoding. Distinguish ordinary failure, signal and failed launch. Concurrent processes must retain separate output and see shared files. |
| R7 | Browser offers interactive sessions, graphical desktop, diagnostics, reset, durable state by default and export. Verify recovery after reload. |
| R8 | Independent process sessions expose a resizable PTY with kill and hangup, or byte-preserving Web Streams pipes. Support flow control and lifecycle events. |
| R9 | Absolute guest paths support binary reads and atomic replacement, retaining file permissions. Sync before durable shutdown. Reject invalid paths and unavailable files. |
| R10 | Capture and resume running state, with optional stop, disk and device compatibility checks and CPU topology validation. Reject incompatible restores. |
| R11 | Guest services, host integrations, networking, graphics, audio, device and communication channels interoperate with corresponding clients. |
| Q1 | Local engineering gate. Protect host input boundaries, restrict bindings to loopback, enforce resource limits, test recovery after child death and reject concurrent persistent owners. |
| Q2 | Local measurement target. Median cold CLI lifecycle below 1 second on this machine and at least 30 verified 1-worker-equivalent binary round trips per second in aggregate with 6 workers. Report tails separately. |
| Q3 | Require exact observable equality for all comparable differential cases. Unsupported features remain open even when all applicable cases match. |

## Additional acceptance contracts

- R12 requires direct Wasm kernel execution with Linux MMU mappings, real unmodified ARM64 ELF execution, and verified isolation across fork. Test kernel page faults and copy-on-write separately from the interpreter's page cache.
- R13 requires WebGPU compute and render commands from the guest, hardware-adapter identification, known arithmetic results, and verification that a Linux framebuffer write reaches the browser. Broader 3D API compatibility remains tracked under R11.

## JIT and application acceptance

- R14 requires first-use compilation for all ARM64 execution. Reject a disabled JIT. Verify the required compiler import, absence of the old fetch loop and interpreter symbols, and results from cold and hot programs.
- R15 requires separate Node and browser network checks with DHCP, DNS, public TCP/UDP, Wisp and a private authenticated deployment. Reject access to local and reserved destinations via the public relay.
- R16 requires Ubuntu 26.10 running systemd as PID 1 with an active multi-user.target. Check the service manager directly.
- R17 requires independent PTYs and pipes, nine web terminals, real X11 clients, evdev, sound, capture, serial and explicitly authorized peripheral adapters. Record simulated-device coverage separately.
- R18 requires guest GL and GLES programs with shader execution and pixel readback, a Vulkan loader and SPIR-V compute, and VA-API decoding on WebCodecs. Record any API subsets.
- R19 requires a browser running the ARM64 Chiaki-ng library in Kiln Linux to discover and pair multiple individually addressed PS4 and PS5 systems, present live video and audio, and relay controller input. Verify a real session separately from synthetic decoder tests.
- R20 requires the unmodified upstream ARM64 Chiaki-ng desktop binary installed on guest Debian. Verify a useful rendered Qt window and input in the browser before accepting the GUI. A separate client built on libchiaki does not satisfy this requirement.

- R21 requires the Linux Chiaki-ng Qt application to deliver its live media through browser hardware graphics with controller input. Separate the 720p60 generated workload from end-to-end play on a paired console.

- R22 requires hardware-assisted browser rendering of the actual Chiaki-ng Qt menu, including a complete toolbar and usable pointer and keyboard navigation. Measure from page load to visible controls and separately check manual-host navigation without pairing.

- R23 requires a direct on-device connection to the selected private console without a second peer, proxy or signaling service. Verify real console discovery separately from pairing and gameplay.
- R24 requires static hosting with assets below 25 MiB each, concurrent verified downloads and on-demand read-only Linux images. Exercise the Qt guest without a WebSocket endpoint.

- R25 requires a separate Ubuntu graphical profile, real desktop applications, mouse and keyboard including Backspace, and an independently accessible administrative console.
- R26 requires automatic browser CPU sizing with a manual override, Internet as the default on connected hosts, and explicit offline operation.

- R27 requires per-window hardware composition in the Ubuntu desktop, with GPU selection verified in a browser against live guest windows, damage, stacking, move and close. Label any software fallback.
- R28 requires the Ubuntu GNOME Shell / Mutter Wayland session itself to use an accelerated driver and produce a visible interactive desktop.

R29 • Mount verified Canonical Ubuntu Desktop 26.10 ARM64 media in the browser, preserve changes over reload, run its GNOME Shell on the guest GPU path, and verify input and timed Nautilus open/close. The Kiln Wasm kernel remains in use.

R30 • Kiln fetches the official Ubuntu Desktop ARM64 content without any manual download or file dialog. Verify integrity, bounded concurrent reads, and persistence across reloads. Preserve an explicit local-file mode.

R31 • Measure ARM64 JIT performance with real Linux commands. Exercise consecutive Files open and close cycles from the browser through the Ubuntu session. Report failures even when frames or windows appear. The current engineering targets are 30 seconds to a second compositor frame, 2 seconds to open and 1 second to close.

R32 • Support coherent private fork from a live multithreaded ARM64 process, including user memory, TLS, process bookkeeping and child exec. Preserve the existing guard for unrelated Wasm modules.
R33 • Nautilus uses GTK's actual GL renderer. Require a hardware WebGL context, guest application draws and visible window transitions independently of the shell renderer.
R34 • Boot the installed Ubuntu display manager and systemd session. Require GDM, a UID 1000 user manager, the Ubuntu GNOME target, Shell service, Wayland socket and displayed frames before accepting managed login. The R31 timing limits still apply.

R35 • Correlate input, guest scheduling, kernel operations, worker and JIT timing, application and compositor rendering, and pixel checks. Retain raw data and a readable report, disclose loss and profiling overhead, and test changes against a control.

R36 • Use the trace to identify a measurable cost, verify a focused optimization with identical workloads, and compare whole-application results independently from microbenchmark timings.

R37 • Exercise GDM with the normal persistent disk and default network on a narrow touch viewport. Distinguish service startup, graphics, input and visible output. Report hardware context creation failures.

R38 • Multiplex blocked Linux tasks without sharing TLS or stacks. Preserve fork, signals, exec and message handling, and verify a single lane and dedicated fallback.

R39 • Reuse straight-line ARM64 instruction sequences and relocatable compiled library code with per-instance bindings. Verify code changes and relocation. Keep all execution JIT compiled.

R40 • Promote blocks using observed recurrence and reuse, bound code caches and compare browser memory and graphics on Mac and Android.

R41 • Offer a distinct browser profile for the Ubuntu Touch Lomiri phone
shell with a portrait display, real launcher icons and packaged ARM64 apps.

R42 • Run the original Calculator through accelerated Mir and Wayland.
Verify a dock tap, rendered keypad and arithmetic with Chrome on the Mac
and in an Android emulator using the tailnet URL.

R43 • Reduce cold-start work while preserving JIT execution and writable
overlay semantics. Record measured desktop readiness and input visibility.

R44 • Ordinary browser sessions must default to a direct JavaScript Fetch
bridge on static hosting. Keep server socket transports separate. Preserve
offline operation. On macOS and Android AVD, compare guest curl output
to the actual HTTPS response, update signed Ubuntu Touch indexes, install a
previously missing ARM64 package with apt, verify dpkg status and run it.
Reject any WebSocket or Kiln relay attempt. This replaces the ordinary
browser relay and Wisp portions of R15 and the hosted default in R26.

R45 • Boot one custom ARM64 Alpine image in a graphical tiling session
and an independent development console. Share overlay changes across both
modes without changing the legacy disk. Verify the separate 1 GiB ext4
disk, export, import, offline boot, reset and recovery after an invalid import.

R46 • Composite guest X11 layers using WebGPU or WebGL 2. Support
workspaces, panel shortcuts, a phone seat and text input. Measure
first visible terminal, second terminal, file manager and workspace changes.
Targets are under 2 s to the console, 5 s to the graphical terminal,
100 ms to a new terminal, 500 ms to Files, 256 MiB idle guest use and
30 MiB of assets through desktop boot.

R47 • Deliver development tools and the official OpenCode CLI. Test
Git history, Python, Node, SQLite, a compiled C program, the OpenCode
command line and interactive prompt. Report provider and tool-use
validation independently from application startup.

R48 • Run the actual Wasm Linux kernel and ARM64 JIT on a Rust server.
Verify process, signal, fork, memory and filesystem behavior. Exercise
Chromium rendering and Qwen screenshot, keyboard and pointer input.

R49 • Launch one machine per authorized identity, stream Linux X11 damage
via WebRTC and permit an exclusive browser takeover. Reject agent input
while a human controls the seat. Verify live video and handoff over the tailnet.

R50 • Measure cold start, compilation cache reuse, preboot assignment and
same-identity resume independently. Reuse no user state across identities.
Enforce bounded capacity, idle reclamation and private storage. Investigate
portable checkpoints and explicitly disclose any unpreserved runtime state.

R51 • Build and verify a portable read-only Linux ARM64 Nix closure. Share
it across sessions with independent writable overlays. Stage a portable
server release with a verified artifact manifest and no user state.

R52 • Boot a pinned ARM64 NixOS generation through Kiln Wasm. Require systemd
as PID 1, active multi-user.target, zero failed units and read-only packages.

R53 • Share indexed immutable package layers across VMs and identical
chunks across releases. Verify content and cap decompressed cache.

R54 • Run one operator-defined function per fresh guest. Bind personal
state only after authentication, serialize same-user invocations, release
resources at completion, and verify private data across worker replacement
and broker restart. Bound request, response, duration and worker count.
Measure warm, reserve miss, and application startup separately.

R55 • Capture initialized Python before user input, restore into new
Linux workers without a warm reserve, check generation consistency, reject
unsupported live state and verify per-invocation randomness.

R56 • Measure startup, latency and per-process memory for 1, 2 and 4
simultaneous identities. Check OpenCode separately and distinguish live
suspension from an independent restore.

R57 • Publish a multithreaded OpenCode guest to disk and confirm the
source process is dead. With zero reserved guests, restore independent
instances for 1, 2 and 4 simultaneous users. Verify authenticated access,
distinct writable state and a clean subsequent restore. Report process
restore separately from authenticated latency and per-user memory.

R58 • Snapshot one running multithreaded Wasm Linux OpenCode instance
without OS process capture. Restore the same files on macOS and Linux
ARM64 with no live parent, no privileged runtime or pool, and fresh guest
entropy. Measure through an authenticated HTTP 200 against the 500 ms
target, test independent writes at concurrency 1, 2 and 4, and report
first compilation and session creation separately.
