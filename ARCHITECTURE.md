# Architecture

## Linux and memory

Linux 7.1.5 is compiled to wasm32 with Clang and wasm-ld. The kernel's 4 KiB page tables and demand allocation run in WebAssembly. Lowland maps CPU workers and device queues to the host. Kernel patches add a private Linux-backed 1 GiB process arena, 4 KiB page growth accounting, boot argument handling and a bounded direct-map allocator for vmalloc. The kernel can grow physical WebAssembly memory in 64 KiB units.

The guest ARM64 layer uses a second four-level translation scheme. Syscall 254 walks 512-entry Sv48-format tables in a separate COW mapping. Logical page numbers index Linux VMAs. The runtime checks page permissions, keeps a writeback cache for private pages and uses Linux shared mappings for shared transfers. Private dirty pages are flushed before fork. This is software translation within a wasm32 kernel. [ARM64 internals](arm64/README.md) and [kernel tests](kernel/tests/README.md) describe the split.

## Instruction execution

The boot binary is a WebAssembly kernel. Native Wasm programs run directly. Linux binfmt_misc opens ELF64 AArch64 images through a Wasm loader which prepares the Linux ABI stack and interpreter specified by PT_INTERP. That ELF dynamic linker loads guest shared libraries. The CPU execution path is mandatory dynamic recompilation.

The host compiler emits a Wasm module for each new basic block. The direct integer paths and imported operation-specific helpers all execute in compiled Wasm. Each worker's module cache is local to its user memory. Memory faults, invalidations, branch targets and scheduler budgets end a block. The old interpreter fetch/decode loop is not linked. The JIT never receives kernel memory as a compiler import.

## Storage and processes

The Wasm initramfs sets up the console, selected disk, network, special filesystems and optional host shares. Read-only uncompressed EROFS distro images use OverlayFS upper layers. The writable 128 MiB ext4 image lives in IndexedDB or a Node file. A Web Lock or sidecar lock prevents concurrent writers. Recovery boots skip saved overlays. Signed Lowland packages supply Base and Dev utilities. Alpine, Debian and Ubuntu run upstream ARM64 packages.

Interactive tabs use separate HVC consoles. PTYs and independent command streams use a Linux [vsock service](sessions/README.md). The same virtual socket transport has separate ports for graphics and device protocols. The SDK supports runtime [9P mounts](network/9p.md) for memory shares and virtio-fs for CLI paths.

## Network and display

Linux runs its own virtual Ethernet, IPv4, TCP and UDP stack. The default browser NIC maps names to a virtual peer at 198.18.0.1. It accepts HTTP on port 80 and reconstructs a credential-free HTTPS Fetch request from the target name and path. Browser DNS, certificate validation and CORS apply. The host streams decoded responses back with chunked framing and cancels when the guest disconnects. The Touch console inherits a transient APT configuration and a PATH adapter for curl. Node retains its separate opt-in direct sockets and Wisp transports. See [networking](network/README.md).

Linux DRM supports a virtio-gpu scanout and framebuffer writes. EGL, GL and GLES guest libraries submit operations to WebGL 2. The Vulkan compute ICD translates guest SPIR-V via Naga to WebGPU. VA-API decoding uses browser WebCodecs. The X11 profile runs Xvfb, twm, xterm and xclock, with XDamage scanout to /dev/fb0 and input over vsock. [Device details](web/README.md) and [driver coverage](graphics/README.md) describe what is available.

## Remote Play

The [installed client](userspace/chiaki/README.md) runs the direct LAN transport of libchiaki in a disposable ARM64 guest process. Its stdin carries pairing data or controller input. Framed stdout delivers session state, keys and compressed media for WebCodecs. Pairings live in a tab-local map. The Tailscale relay has optional per-user, address-specific discovery grants. The host does not run a native streaming client.

The chiaki profile has its own Debian overlay. An Xvfb display with GLX and guest Mesa softpipe runs the Linux executable from the official ARM64 AppImage. The X11 bridge feeds the browser framebuffer and forwards input. The guest does not use the separate library client. See [the build instructions](userspace/chiaki-gui/README.md).

R21 adds an optional Linux Qt build with link-time wrappers around Chiaki session initialization, startup and finalization. The session uses Chiaki's media callbacks to pass compressed H.264 and Opus over virtio-vsock to WebCodecs. A texture_external WebGPU shader presents video. Browser controls travel in the reverse direction. The software-rendered X11 interface remains available during streaming. See [the output integration](userspace/chiaki-accel/README.md).

## R22 • Qt menus

The accelerated Linux profile uses an offscreen Qt window with a custom QPaintDevice. Qt handles layout, focus and interaction. Kiln serializes its drawing operations over vsock 4296. The browser replays commands on an accelerated Canvas 2D surface, retaining content outside each damaged region. Keyboard, pointer and wheel events return in guest logical pixels. The drawing surface is 1280×800. WebGPU gameplay continues on its own canvas. See userspace/chiaki-accel/README.md for modes and limits.

Executed ARM64 JIT blocks are packed in groups of 128 into shared Wasm instances. Only recorded helper-call indices are relocated. Each worker checks serial numbers and full block tags when compiling and bounds resident groups to 512. Stale entries are invalidated on group eviction. The server can serve a precompressed read-only image with gzip, preserving uncompressed access for other clients.

## R23–24 • Installed networking and static files

The signed Chrome IWA opens connected Direct Sockets. The Android package uses the embedded browser's private native messaging API and the same device's outbound sockets. Each path pins a console selected in the initial form. No LAN broadcast, DNS service, incoming listener or auxiliary peer is needed. Guest TCP and UDP are handled by the existing virtual network and the on-device adapter. Ordinary static pages boot with no console network. Legacy server installations retain their explicit relay option.

The loader accepts versioned image indexes and fetches 2 MiB raw extents by content hash. It issues up to six requests in parallel, deduplicates concurrent reads, validates stored sizes and SHA-256 digests, and bounds decompression. Sequential access enables limited read-ahead. The LRU holds at most 96 MiB by default. Large source and developer assets use 8 MiB parts. See STATIC.md.

## Ubuntu graphical profile and browser defaults

The ubuntu-gui profile is a separate Ubuntu 26.10 ARM64 EROFS with its own overlay under /data/ubuntu-gui. The browser starts the Wasm kernel, existing ARM64 JIT and Xvfb in the guest. A JWM session and xterm run under UID 1000. The root administration terminal remains separate. The original software 1024×640 screen travels over guest vsock 4291. Subsequent updates send only the bounding rectangle reported by XDamage, containing 32-bit BGRX pixels. The browser validates the rectangle and converts it to RGBA. XTest on port 4290 handles input.

The UI reads navigator.hardwareConcurrency, halves it and rounds down to reserve CPU capacity for the host. The selectable range is one to eight, with two as the fallback. URL and manual overrides take precedence. Browser Fetch starts without probing a backend, including on static hosting. A network error fails the individual request. The guest remains usable offline. Installed console applications retain their direct transport.

## Hardware window composition

The Ubuntu X11 guest uses XComposite manual redirection and sends independently damaged window pixmaps, wallpaper, shape and stacking information to the browser over vsock 4292. The WebGPU compositor confirms a hardware adapter before redirection begins. Each layer has a persistent GPU texture. The shader samples BGRX pixels and combines clipped rectangles into the canvas in stacking order. This accelerates window composition. Xvfb still handles application X11 drawing. The older XDamage reader is used when setup fails or the compositor disconnects, and is marked as software.

The experimental GNOME launcher uses a separate surfaceless EGL context with a virtual monitor. See userspace/gnome/README.md. A 4 GiB virtual address reservation budget allows SpiderMonkey to reserve its large code region alongside the other mappings. The private physical backing limit remains 1 GiB per ARM64 process.

The ubuntu-iso profile exposes the official ARM64 ISO's minimal and standard SquashFS extents as separate read-only virtio disks. Kiln checks requested chunks locally and mounts standard above minimal under a per-profile overlay. A tmpfs holds runtime sockets. See [media and session design](userspace/canonical/README.md).

R30 uses the signed-release media index to stage immutable 2 MiB objects. A build downloads missing media. The browser accesses only filesystem blocks requested by the real Linux drivers, plus bounded read-ahead. Both the normal and local-file paths verify the same hashes.

R31 uses a per-worker all-JIT compiler. A cache miss batches same-page successor blocks into one module. A short speculative window is followed by compaction of executed blocks. Actual execution still requires the instruction bytes, page generation and remaining budget to match. A ticket gate orders threads sharing the software address space, with a private futex for each outstanding slot. A leaf-table cache avoids the full page walk for nearby addresses and drops references before freeing tables.

Mutter's surfaceless WebGL renderer upgrades legacy Cogl shaders to GLSL ES 3.00 for uniform loop bounds. The browser sends a fixed Files action to GNOME via the existing Clutter transport. The guest makes a FileManager1 ShowFolders request for the Ubuntu home directory. The reverse channel only conveys Nautilus shown and unmanaged events. The test waits for a subsequent GL presentation. This is a trusted guest integration, not attestation.

R31 dispatch revision. A per-worker Wasm table connects ARM64 translation directly to the generated functions. The host owns slot installation and eviction, and only the guest runtime follows validated successor links. See [runtime invariants](arm64/README.md#direct-wasm-dispatch). The probe and ordinary launch use the same real application and compositor.

## ARM64 fork and managed desktop

The kernel checks the exact translator bytes against a digest fixed at kernel build time before allowing the runtime to copy an address space with sibling threads. Other Wasm programs retain the private clone restriction. The cooperative path holds the guest execution gate across page writeback and snapshot, and orders the musl thread, signal, malloc and memory extent locks across the clone continuation. The child repairs its thread list, signal, futex, CPU and translated-code state before returning to the caller. See arm64/README.md for limitations.

The [GDM option](userspace/gdm/README.md) boots systemd as PID 1, uses Ubuntu's gdm-autologin PAM stack on a guest VT, and starts the Ubuntu user session via its user manager. GDM and the faster direct launcher are mutually exclusive. Both select Mutter's headless virtual monitor. The application uses a separate Wayland EGL client. GTK issues GLES commands via its own GPU channel. WebGL 2 reads the rendered pixels back for a guest Wayland SHM surface. The compositor then presents it. This adds a full-frame round trip and is not a shared GPU texture.

## Measurement path

The command-line profiling harness attaches only to the test browser it launches. A kernel opt-in records TID transitions, wakeups and slow Wasm ABI calls in a bounded shared-memory ring, read by the browser without a guest process. VM operation counters distinguish whole pages and shorter accesses. Window, D-Bus and keyboard acknowledgments pass through the existing input channel. The host correlates worker lifecycle events, compiler work, graphics streams, disk verification, scheduler events and final pixel transitions using the browser clock. See [the profiler guide](PROFILING.md) for collection boundaries and overhead.

In the pinned ARM64 case the kernel caches one leaf table's virtual address per memory context. The fast path retains the leaf PTE read and validation on every access. Creation and exec invalidate the hint. Tiny transfers use a 32-byte stack buffer. No shared user data or page permissions are cached.

### Managed seat startup and first-tier linking

Cold AArch64 blocks link their own operands and selected Wasm intrinsics
to straight-line modules cached per instruction count in each worker.
The compiler retains immutable instruction words until compaction and
rebinds the hot table to optimized batches. It still builds new modules
during compaction. The browser observes GDM startup passively on HVC0,
then listens for WebGL and input events and displays the first frame.

## Multiplexed Linux execution

The scheduler remains in the compiled Linux kernel. On browsers with
JSPI and asynchronous atomic waits, a machine starts one dedicated
worker per virtual CPU for boot, interrupts and idle. It sends other
tasks round-robin to a bounded set of workers called lanes. Each task
keeps its own kernel instance, stack globals, user context, entry point,
signal callbacks and indirect table. Linux determines whether an
address space is shared or privately copied. This does not turn the
private fork copy into lazy copy-on-write.

A kernel wait can suspend through a JSPI entry point. JS host frames
that re-enter user code are paired with a new promising entry and
suspending import, including signal handlers. Syscalls remain direct
Wasm imports. Atomics.waitAsync uses Linux's original wait address,
expected value, timeout and atomic notifications. An already pending
interrupt at cpu_relax yields a host task to prevent a busy poll
from starving the waker. Bootstrap and exec completion use separate
handshakes. A guest exit only retires that task. Closing the machine
terminates its workers.

The kernel module and memory travel to each lane once. Each lane has
a bounded cache of compiled modules (256 entries, 6 MiB of input
bytes, plus engine storage) and one canonical translator identity.
Compiled library blocks can be reused by other processes on that lane.
No mutable guest state is shared through these caches. See
[ARM64 details](arm64/README.md). There is no persistent or global cache
shared across machines. An engine without JSPI or waitAsync, or a
WebKit version with unsafe shared-memory growth, retains dedicated
workers and the same mandatory ARM64 JIT.

The `lanes` URL option selects 1 through 8 lanes. The default is twice
the virtual CPU count capped at eight. Zero selects dedicated workers.
The host adapts the pinned upstream worker and boot code at build time
in `web/mux-build.mjs`. Rebuild with the matching kernel and runtime.

## Lomiri virtual seat

See [the Touch profile](userspace/touch/README.md). A private X server supplies
a portrait monitor and XTest events. Mir renders the system UI with its own
EGL context and WebGL commands over vsock. Separate app contexts present
Wayland shared-memory buffers for Mir to composite. Both follow the real
guest's draw operations. A hardware WebGL context with no draw calls never
counts as a usable desktop. The browser verifies 512 KiB disk parts and
keeps a bounded LRU of expanded data.

The ARM64 translator's optional KILN_PRIVATE_FILE_MAP path rebinds a
contiguous backing range through Sv48 operation 9. It is restricted to the
authorized translator, regular read-only descriptors and immutable EROFS
or SquashFS data. Linux resolves backing faults and COW. The translator
still checks guest permissions and generation tags. Unavailable slots,
mutable files or unsupported layouts use the existing copy path. This
optimization is enabled for the Touch session only.

## Kiln OS

The two profile names select one immutable EROFS block device. A small
initramfs binds versioned entry points into the volatile guest /run,
mounts a shared upper layer and starts the session service. The initial
interactive console and X terminal shells execute Wasm BusyBox. Alpine
programs including OpenCode use the ARM64 JIT. The Node SDK opens one
read-only image file and reads requested sectors. The browser fetches
hash-checked chunks and bounds the read cache. The kernel uses streaming
Wasm compilation. User-code JIT caches live within a session.

The browser disk uses a distinct origin-scoped database and exclusive
Web Lock. A sparse template seeds the ext4 journal. A bounded dirty
page path serializes reads and writes. Import populates the inactive
generation and flips the active range in an IndexedDB transaction. A
failed import retains the original range.

Desktop starts a local Xvfb build without DRI, GLX or a TCP listener.
BSPWM manages the windows. A small Xlib panel handles launch actions
and workspaces. XComposite publishes stacking order, damage and shapes.
The browser keeps a texture per window, submits instanced draws and
forwards input over vsock to XTest. Desktop and Agent retain Browser
Fetch and have no Internet relay client. The OpenCode client and its
private API run inside the same Linux guest with a new per-launch
password and loopback port. The launcher checks the authenticated
endpoint before starting the client to avoid its short readiness timeout.

## Rust server • 2026-12-31

The [Rust supervisor](server/broker/src/main.rs) owns authentication,
per-identity leases and WebRTC. Each worker runs the [Rust Wasmtime
host](server/wasm-host/README.md) in a separate process. The kernel
runs directly in Wasm. ARM64 ELFs use the guest translator, with the host
linking straight-line Wasm JIT templates to per-task operands. Immutable
templates and exact matches for program images can be reused. Guest state
and mutable imports remain private. Kernel compilation misses trigger
a single re-exec before opening the user's disk to release compiler memory.

The [pool](server/broker/src/pool.rs) suspends each fresh guest once
the desired framebuffer or shell appears. Each ready process goes to
one identity at most. File locks follow the ext4 inode through promotion
from a random spare name to a digest of the authenticated identity. The
pool replaces consumed spares up to the configured capacity. SIGSTOP
and SIGCONT park and resume live guests. Process termination releases
memory. This is separate from the [early boot image](server/checkpoint/README.md)
and the Wasmtime compilation cache. No multithreaded process is forked.

Linux virtio-vsock connects the XTest input, XDamage stream and sessiond
to private Unix sockets. The broker encodes a changed 1024 × 640 screen
once per machine using libvpx and shares the VP8 track. A data channel
handles control and a restricted MCP endpoint forwards checks to the
guest's upstream Rust Qwen driver. Identity and policy precede VM lookup.
The browser only receives a video track and the signaling/control interface.

Large anonymous PROT_NONE reservations use checked sparse intervals in
the ARM translator. Chromium can reserve large virtual address ranges
without allocating gigabytes of backing. Real subranges retain normal
permission and page accounting. The [Nix disk](userspace/nix/README.md)
supplies store paths, shared dynamic loader and libraries independently
of the Alpine EROFS root and optional writable ext4 drive.

## NixOS and disposable functions

The [generation](userspace/nixos/SYSTEM.md) exports an ARM64 system
closure plus independently replaceable application layers. An EROFS disk
index maps sectors to 64 KiB SHA-256-addressed blocks. An optional overlay
combines system and application stores without a writable upper layer.
Kernel code can be file-mapped by many Wasmtime hosts. Each process owns
its memory, stack, JIT operand tables, vsock endpoints and device queues.

The [task broker](server/TASKS.md) consumes a frozen spare or starts one
guest on demand. A lease holds admission capacity and exclusive identity
through child reaping. The guest receives argv and pipes over vsock.
A small binary state file can cross the boundary through session pipes.
Alternatively a private control socket binds a previously empty virtio
disk to an exclusively locked host file exactly once. No user-supplied path
or shell string enters the broker's process launcher. Full systemd console
sessions instead retain their assigned guest until idle eviction.

## Initialized application images
The [publisher](server/checkpoint/apps/README.md) streams the ARM64
register file, signal and mapping metadata and nonzero process pages over
a private session during publication. It combines adjacent mappings and
writes a page-aligned EROFS file. The matching build-pinned translator
creates private VMAs backed by the immutable file. Linux faults pages
on demand and keeps mutations local to the invoking guest. A new Wasm
PID 1 mounts the stores and snapshot, then serves sessions directly.
KILN_WARM=0 uses no reserve. The optional preparation process compiles
host artifacts and exits before admission. User sessions never return to
the pool. Rebuild the kernel when the translator changes.

## Server process checkpoints
The [live profile](server/checkpoint/live/README.md) captures a Linux
Wasmtime host process with CRIU. The template includes the guest kernel,
ARM64 JIT, live application threads, synchronization, loopback and open
files. Only a reaped source allows a generation to become ready. Restore
uses a separate container per caller, matching process IDs in a fresh
namespace, independent control pipes, a read-only checkpoint volume and
new entropy supplied to the restored guest kernel. The operator can use
a Python context, a line protocol or the guest console. No worker pool
or host-level OpenCode service participates. The optional demand pager
keeps untouched pages on disk after the instance becomes responsive.

## Portable OpenCode profile

The [portable profile](server/checkpoint/portable/README.md) saves the
state of Wasm execution. A single-CPU barrier waits for the idle CPU and
all live guest workers to park. Binaryen instrumentation spills Wasm
continuations into guest memory. The host unwinds across nested syscall
and user-call boundaries, records mutable globals, wait and entry arguments,
clock and packed device queue state, and writes sparse linear memories.
Threads of one guest process share one address-space file. On restore
the host instantiates modules before mapping memory, reconstructs the
same worker relationships, and rewinds the calls. ARM64 JIT table misses
trigger recompilation. The release excludes OS thread stacks, host handles
and compiled native modules. The earlier CRIU implementation is separate.

The publisher restores a baseline once to allow the service to settle.
It then checkpoints an idle guest-local TCP connection. An activation
client compiled to Wasm blocks on fresh input. It reseeds the guest kernel
and sends the authenticated request only after restoration. The caller
measures the actual returned HTTP status before making any session writes.
