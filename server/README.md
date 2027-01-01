# Kiln Rust server

The broker handles HTTPS-origin checks behind a local gateway, machine
assignment, WebRTC, input arbitration, and guest automation. Each machine
has its own Wasmtime host process, Linux Wasm memory, ARM64 JIT, X11
session and writable filesystem. The Rust runtime requires no Node process,
native host browser or container daemon. The viewer uses browser JavaScript.
The separate static Kiln page still runs its VM on the user's device.

The separate [OpenCode host checkpoint profile](checkpoint/live/README.md)
requires Linux Docker and CRIU. It restores an entire running server from disk
with no reserved guest. The desktop broker below is independent of that profile.

## Quick start

On the matching host platform, extract a trusted release into a user-owned
directory, then run `./run`. Open `http://127.0.0.1:14175/`. Click
**Connect**, then **Take control**. Use **Release control** before allowing
Qwen actions. Multiple viewers can join the same identity. Only one can
send input at a time. Disconnect to leave the seat. Stopping the machine
ends every viewer's session for that user.

Localhost uses a random HttpOnly SameSite cookie. Use separate fresh
browser profiles to try two users. The localhost mode is for development.
For a shell-only service run `KILN_ENGINE=console ./run`. The terminal
uses a WebSocket and xterm.js. The graphical service uses VP8 over WebRTC
with a reliable data channel for control. It has no STUN or TURN service.
Clients must be able to reach the configured ICE address over UDP.

**Trust boundary.** Run this release on trusted private networks with
trusted users. The guest shell is administrative. The guest has no
network adapter. The real Chromium package is launched as nobody on an
offline scratchpad with its browser sandbox and GPU rasterization disabled.
Do not attach network access, secrets, host files or untrusted pages.
Qwen provides screenshot and input automation through its Linux X11
driver. There is no hosted model, accessibility bus, or Chromium extension.
The guest desktop and broker are experimental. Apply OS resource isolation
and quotas before exposing this to mutually untrusted tenants.

## Build and move

Prepare the standard Kiln toolchain and images as described in the
[repository guide](../README.md). The build also uses a C compiler,
pkg-config, libvpx development files, Rust 1.95+, Python 3 and Nix.
Docker builds the ARM64 userspace packages. Rust embeds the viewer assets
including xterm.js from web/node_modules. From the repository root:

```sh
npm run setup
npm run remote:setup
npm run remote
# To stage a release in a new directory
python3 server/bundle.py build/kiln-release
python3 server/bundle.py --verify build/kiln-release
KILN_STATE="$HOME/.kiln-state" build/kiln-release/run
```

Stop the previous server before reusing its port or state directory. For a
programmatic deployment use the last command with the environment below.
Build again for another server OS or CPU. A matching native libvpx runtime
may be required on systems that do not provide a static library.
The [release manifest](../evidence/rust-server/release.json) records the
exact hashes of the measured Mac build. A local checksum manifest detects
corruption. Establish trust in the release separately.

The bundle includes the two executables, Linux Wasm and initramfs, the
workstation EROFS image, a sparse-disk seed, and a [Nix closure](../userspace/nix/README.md)
with its own manifest. Alpine is the base. The extra read-only disk
provides `/nix/store` and `/nix/bin`. Use full paths such as
`/nix/bin/jq` when Alpine also provides that command. To change packages,
build a new closure and ship its image and manifest together. Roll the
release after draining old machines. Root files and compiled code caches
are distinct from user disk images. Never ship live state, guest disks,
credential files or Wasmtime cache contents with the bundle.

## Startup and footprint

1. Wasmtime caches compiled modules in a private directory. Each boot gets
   new memory, clock initialization, devices, RNG seed and boot ID. On a
   cold kernel compilation the host re-execs before opening the data disk
   to release compiler allocations.
2. The broker boots a bounded number of anonymous machines before requests.
   It waits for the terminal, input and actual pixels. Optionally it waits
   for Chromium's JS title and rendered page. Then it suspends the process.
3. The first eligible identity gets exclusive ownership of that process.
   The new disk is promoted without copying by linking its current inode
   and removing the spare name. A spare is used once. No process containing
   user state returns to the pool. Existing disks use a fresh boot after eviction.
4. After the last viewer leaves, the guest is parked after a grace period.
   Reconnecting the same identity wakes its process. This retains the
   actual shell, browser and in-memory state. It also retains RAM.
5. Park expiry, capacity pressure, explicit stop or shutdown retires the
   process. Persistent files survive. Running processes do not survive
   termination. An interrupted shutdown can require ext4 recovery. A busy
   pool can return 503 while a previous session drains.

There is no portable post-boot RAM snapshot or cloning of live Wasmtime
stacks. The [early checkpoint experiment](checkpoint/README.md) measured
a much earlier boundary on the optional JS host. Sharing already-running
guest state between users would also duplicate random state, credentials
and device connections. Kiln preboots independently for each slot.

| Variable | Default | Meaning |
| --- | --- | --- |
| PORT | 14175 | Loopback-only HTTP listener |
| KILN_ENGINE | desktop | desktop or console |
| KILN_CAPACITY | 2 | Hard limit on simultaneous workers including spares and parked workers |
| KILN_WARM | 1 | Single-use, ready spares. Choose 0 to minimize idle RAM |
| KILN_PRELOAD_CHROMIUM | 0 | Set to 1 for expensive browser-ready spares |
| KILN_IDLE_SECONDS | 45 | Time without a viewer before parking |
| KILN_PARK_SECONDS | 180 | Time to keep a parked process, 0 to retire immediately |
| KILN_MEM | 2048 desktop, 512 console | Virtual guest limit in MiB. Host RSS can exceed it |
| KILN_FPS | 15 | Maximum damage-driven video frame rate |
| KILN_NIX | 1 | Mount the additional read-only package disk |
| KILN_PERSIST | 1 with HTTPS, 0 locally | One private sparse ext4 image per identity |
| KILN_STATE | release/state | Private writable directory. Use a stable absolute path in deployments |

Keep state on a local filesystem supporting file locks and hard links.
Only one broker may manage a state directory. Use separate state directories
for the legacy JS host and Rust. Stop the owner cleanly before copying an
image. Running users can consume CPU and grow host memory well beyond
their guest RAM. Size concurrency using measured full-browser usage.
Suspension uses Unix SIGSTOP and SIGCONT. After a hard broker crash check
for orphaned workers, especially stopped processes on macOS, before
restarting. Never treat a paused process as a durable backup.

## Identity and remote access

For private Tailscale Serve configure `KILN_ORIGIN` to the exact HTTPS
origin including port, `KILN_USERS` to an allowlist of comma-separated
Tailscale login names, and `KILN_ICE_IP` to the server's Tailscale IPv4
address. Bind Serve to the same HTTPS port and forward only to the local
broker, e.g. `tailscale serve --bg --https=4175 http://127.0.0.1:14175`.
The broker trusts Serve to set the user header. Never use Funnel. Local
processes that can connect to this port must be trusted.

On a website use a trusted reverse proxy on this machine. Configure an
exact HTTPS origin, routable ICE IP and a random `KILN_GATEWAY_SECRET` of
at least 32 bytes. The gateway must authenticate users, remove any
incoming identity headers, inject its secret as `X-Kiln-Gateway` and a
stable user ID as `X-Kiln-User`, preserve Host and forward WebSocket
upgrades. Never send the secret to the browser. Use tenant-qualified IDs,
e.g. `org42:acct27`, from the server's login records. Keep the broker
unreachable from the Internet. Use an independent origin for each deployment.

The [Qwen adapter](broker/AGENT.md) exposes a restricted JSON-RPC
endpoint at POST /mcp for an active graphical seat. It accepts
initialize, tools/list and tools/call. A human controller excludes
automation until release. A request already in flight must finish first.
Check the returned image or guest state before repeating an input.
Qwen actions can control a Linux root shell and require the same
authorization as interactive input.

## Verification

Use test identities only. The live checks can type into the focused
window. Set KILN_URL to the test origin, KILN_EVIDENCE to a dedicated
output directory, and run each test in the appropriate fresh session.

```sh
CARGO_TARGET_DIR="$PWD/build/pool/target" cargo test --locked --release --manifest-path server/broker/Cargo.toml
python3 server/wasm-host/smoke.py base arm64 desktop
python3 server/wasm-host/data-test.py
python3 server/wasm-host/vsock-test.py
python3 server/wasm-host/apps-test.py
python3 server/checkpoint/verify-rust.py
node server/isolation.mjs
node server/live.mjs
node server/chromium-live.mjs
node server/pool-live.mjs
```

The pool test assumes a spare, a short idle delay and a nonzero park
period. Use `server/terminal-live.mjs` with the console service. Use
`server/preload-live.mjs` with a new identity and a ready browser spare.
See [test evidence](../evidence/rust-server/) for the recorded samples.
