# Qwen desktop control inside Kiln

Build [QwenLM/open-computer-use](https://github.com/QwenLM/open-computer-use/tree/cua-driver-rs-v0.33.3/packages/cua-driver) 0.33.3 for Linux ARM64 with Alpine's musl toolchain. Docker compiles the upstream Rust driver. Kiln executes the binary inside its guest against the guest X11 display. No display socket, login profile, model credentials or writable host directory is shared.

From the repository root, with the Kiln kernel and `kiln-desktop` image built, run

```sh
userspace/qwen/build.sh
node userspace/qwen/test.mjs
```

The build needs Docker with Linux ARM64 support, HTTPS access to the upstream archives, Alpine and crates.io, and host `curl`, `shasum` and `tar` with xz support. Set `CARGO_BUILD_JOBS` to limit compilation concurrency. The guest test uses no network. Build outputs are local under `build/qwen/guest`. The build verifies upstream source hashes, uses the upstream Cargo lockfile and records the resolved Alpine packages. The Alpine package repository is live, so this does not guarantee byte-identical builds. Review the included licenses, Cargo dependency inventory and upstream notices before distributing binaries.

## MCP

Mount only the prepared directory read-only in the standard 1024×640 desktop. Use an ephemeral guest during testing. Start `/qwen/qwen mcp --direct` with pipes in that guest. The wrapper sets `DISPLAY=:0`, exposes the matching libXi from the bundle and disables driver telemetry and update checks. The MCP process expects one JSON-RPC message per line. For a standalone example that returns a base64 PNG, run

```sh
node cli.mjs --distro kiln-desktop --mem 1536 --no-net \
  --mount "$PWD/build/qwen/guest:/qwen:ro" --timeout 180 \
  --run '/qwen/qwen mcp --direct' --input '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"kiln","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_screenshot","arguments":{"scope":"desktop"}}}
' >build/qwen/screenshot.ndjson
```

For interactive control, keep the MCP process and pipes open. Wait for the initialization response before sending the initialized notification. Use the same session for `get_screenshot` and coordinate actions. Check `result.isError`, then read the `image` content item's `data` and `mimeType`. Check the observed image before choosing coordinates. Calls use these `tools/call` parameters

```json
{"name":"click","arguments":{"scope":"desktop","x":350,"y":22}}
{"name":"type_text","arguments":{"scope":"desktop","text":"pwd"}}
{"name":"press_key","arguments":{"scope":"desktop","key":"Return"}}
```

The regression test writes two guest PNGs, JSON measurements and a transcript under `build/qwen/`. It checks a random marker created by pressing Return in xterm, then verifies that clicking the panel's terminal button launches another xterm. A driver-reported sent event alone is insufficient. The regular Kiln Xvfb guest lacks an AT-SPI session bus, so expect a driver warning about its optional accessibility listener. This test covers X11 pixel and input operations only. The driver can type commands in a guest root shell. Keep the channel private and limit guest mounts to files you trust it to read.
