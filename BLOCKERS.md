# Remaining gaps

- Linux is now compiled directly to Wasm. The chosen port provides NOMMU and runs Linux Wasm binaries. Running arbitrary ARM64 binaries with full MMU behavior requires additional architecture work. The default CLI and web UI both use this same port.
- The guest is a disposable offline BusyBox environment. No Alpine/Debian loader, live snapshot, host mount, desktop, GPU, hardware, network or persistent disk layer. The prior v86 checkpoints cannot be loaded. The archived container utility has separate storage.
- Node command mode is serialized and cannot expose independent process streams or distinguish a signal from a shell exit of the same numeric status. See COMPATIBILITY_MATRIX.md for the differential results.
- The web host requires cross-origin isolated shared memory and HTTPS off loopback. The current Tailscale proxy and HTTP redirect were verified from the host. The launch jobs were submitted for this login session. No reboot guarantee.
- Performance goals, long-duration validation, hostile guest isolation and full redistribution review are open. This is a working local Linux Wasm system with partial reference compatibility.
