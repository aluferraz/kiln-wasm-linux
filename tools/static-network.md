# Test file-only Ubuntu Touch networking

Use a fresh test origin containing Kiln's static export. Serve its HTML,
scripts, Wasm, manifests and chunks with the isolation headers in
`web/pages.mjs`. Use HTTPS or a loopback address. The harness does not
start a server. The target must have the static marker and the benchmark
VM hook. No network or disk overrides are added to the guest URL.

These tests **install software** into the test guest's persistent disk.
Use a dedicated blank AVD browser profile and an unmodified image. No disk
is erased. A Mac run uses a fresh, isolated Chrome context. On an AVD the
installed package persists across runs. Use a fresh origin or select a
different uninstalled package when repeating the AVD test.

```sh
KILN_URL=http://127.0.0.1:4173/ KILN_EVIDENCE=build/nettest/mac \
  node tools/static-network.mjs
```

For an Android emulator, open a foreground `about:blank` tab in Chromium
or the exact test URL. Substitute your emulator serial and HTTPS site.

```sh
adb -s emulator-5588 forward tcp:19588 localabstract:chrome_devtools_remote
KILN_URL=https://your-static-host/ KILN_AVD_PORT=19588 \
  KILN_EVIDENCE=build/nettest/avd node tools/static-network.mjs
adb -s emulator-5588 forward --remove tcp:19588
```

The harness checks `?distro=ubuntu-touch` with the normal guest PATH,
the default Fetch mode and persistent storage. It records the program
selected by `command -v curl`. It verifies a guest `curl -fsSL` response
against the bytes received by Chrome from the same direct cross-origin
request, checks CORS and rejects WebSocket attempts and relay routes.
It checks that `hello` is absent, runs `apt-get update` and
`apt install -y hello`, observes repository metadata and a package archive,
verifies the package status and architecture with dpkg, runs the newly
installed program and syncs the disk.

Use `KILN_CURL_URL` to choose a small public CORS-enabled HTTPS text
endpoint that returns HTTP 200 without redirects. The default is
`https://api.github.com/zen`. Each APT command has a 15-minute timeout
adjustable with `KILN_APT_TIMEOUT_MS`. The accepted APT origin defaults
to `https://mirrors.sdu.edu.cn` or the static site itself. Override the
expected mirror origin with `KILN_APT_ORIGIN`.

For another test package provide all three variables, for example
`KILN_TEST_PACKAGE=tree KILN_TEST_RUN='["tree","--version"]' KILN_TEST_EXPECT='tree v'`.
Only use commands and URLs safe for inclusion in a test log.

`events.ndjson` contains guest output chunks and browser response events.
`summary.json` is updated after each command and periodically during long
commands. Review responses and errors alongside the exit status. A passing
test covers these commands and public endpoints only. General TCP or UDP
access and desktop rendering are separate tests.
