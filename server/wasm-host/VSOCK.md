# Local display and session sockets

Set any of the following environment variables to enable the Rust host's
virtio-vsock device. Use Unix socket paths in a fresh, private directory
(mode 0700) per guest. The host uses CID 2 and Linux uses CID 3.

| Variable | Who listens | Guest connection | Wire format |
|---|---|---|---|
| `KILN_DISPLAY_SOCKET` | Frontend | Guest connects to host port 4291 | Width and height, then repeated x, y, width, height and tightly packed BGRX pixels |
| `KILN_INPUT_SOCKET` | Frontend | Guest connects to host port 4290 | Repeated event, a, b triples as in `server/seat.mjs` |
| `KILN_SESSIONS_SOCKET` | Rust host | Host connects to guest port 4279 | One raw `sessions/agent.c` stream per accepted socket |

All fields in the first two formats are little-endian u32 values except the
pixel bytes. Create the frontend's listeners **before** boot. Pass
`--append kiln.distro=kiln-desktop` for the X11 desktop. The guest falls back
to XDamage scanout when the compositor port is unavailable. Keep reading
scanout even with no connected viewer. A stalled Unix write can delay the
guest and a one-second write timeout can disconnect that stream.

For command execution pass `--append kiln.sessions=1`. Connect once Linux
reports `KILN_READY`. If the guest supervisor is still starting, retry a
connection that closes before the startup response. Access grants control
of a guest root shell. The host binds a new session socket with mode 0600
and removes it on normal exit. Send a FIN **frame** to finish process
stdin and leave the connection open to read stdout, stderr and status.
The device supports 128 connections including input and display. A virtio
reset tears down all streams. No TCP endpoints are exposed.

After building the host, Kiln initramfs, workstation and Nix layer, run
`python3 server/wasm-host/vsock-test.py`. It verifies a full screen update,
independent commands, bulk transfers in both directions and a command
typed via XTest into the guest terminal.
