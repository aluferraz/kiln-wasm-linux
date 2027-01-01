# Guest desktop actions

The Rust broker uses one `Agent` per workstation. It connects to the host's
private `KILN_SESSIONS_SOCKET`, which forwards a separate stream to guest
Linux port 4279 for each program. The [socket guide](../wasm-host/VSOCK.md)
covers listener setup. Use a separate mode-0700 socket directory per VM.
Anyone with access to this socket can start guest processes as root.

Only three program invocations are available to this broker component.

* `/qwen/qwen mcp --direct` handles desktop automation. Requests travel as
  JSON lines on guest stdin. The driver initializes on demand and its
  session closes after 25 seconds idle.
* `/opt/kiln-browser/chromium` starts the offline guest browser. The
  launcher runs it as an unprivileged user on the workstation display.
* `DISPLAY=:0 /usr/bin/xwininfo -root -tree` checks for the Chromium window
  and the sample page's numbered title. A successful launch alone leaves
  the UI in the starting state. Closing the process resets the launch button.

The seat controls manual and agent exclusivity. This component accepts
only `tools/list` and `tools/call`. The list and call paths both restrict
tools to screen size, screenshots, desktop state, click, typing, keys,
scrolling and pointer movement. The guest may expose a subset.
Client text remains JSON data throughout. The broker never appends it to
a command line. Each Qwen startup and call has a 45-second timeout.
A cancelled or timed-out operation drops its session. Check desktop state
before retrying input because a lost reply can follow a successful action.

Run protocol checks from the repo root with the broker build prerequisites.

```sh
cargo test --locked --manifest-path server/broker/Cargo.toml agent::tests
```

For the optional live test, start a dedicated offline workstation with
`--mem 3072 --append kiln.distro=kiln-desktop --append kiln.sessions=1`.
Set `KILN_TEST_SESSION` to that guest's session socket after X11 is ready.
The test reads the tool list and requests an actual screenshot. Run it
only against an isolated test guest.

```sh
cargo test --locked --manifest-path server/broker/Cargo.toml live_workstation_mcp -- --ignored
```
