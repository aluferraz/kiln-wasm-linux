# Ubuntu Touch profile for Kiln

Open `/?distro=ubuntu-touch` on the Kiln site. The browser loads signed-package
Ubuntu 26.10 ARM64 userspace from a chunked EROFS disk. The profile uses
Lomiri, QtMir, Mir, Suru icons and the Ubuntu Touch apps from the Ubuntu
archive. This is an experimental Kiln integration, independent of any phone
manufacturer or official UBports device image. The kernel is Kiln Linux
compiled to Wasm. ARM64 code uses the JIT, including application code.

The dock contains Settings, Terminal, Calculator and File Manager. Tap a dock
icon or use the browser's **Apps** button to start an installed application.
The expand button requests fullscreen. The close button hides the display
and shows the local console. Normal launches retain files on the writable
disk. Add `&data=0` for a temporary session, or `&net=0` for offline use after
the required image data is available. Two guest CPUs are the automatic
maximum. An explicit `cpus` setting overrides that choice.

## Install packages

Close the display with × to reach the **kiln#** administrative console. The
Terminal app runs as the unprivileged Ubuntu user. The browser needs access
to the remote endpoints. No Kiln networking service is required.

```sh
apt update && apt install -y hello
hello
curl -fsSL https://api.github.com/zen
```

The first update retrieves the signed ARM64 indexes for main and universe
including the updates and security suites. It can take minutes together
with installation. Check free space with `df -h /` before larger installs.
Files persist in the current browser origin unless `data=0` was selected.
The `http://` URLs in APT output describe the internal guest connection.
The browser uses HTTPS to the mirror. Ubuntu's keyring and package hash
checks remain active. See [networking](../../network/README.md) for curl
limitations and [validation](../../tools/static-network.md) for the tests.

## Build and verify

Follow the main repository setup on a host with Docker ARM64 support.
The standard image pipeline includes the touch profile. To rebuild just
this image and refresh an existing prepared workspace, run

```sh
npm run touch
npm run userspace
npm run build
npm run serve
```

In another terminal, run these tests with a hardware WebGL 2 capable Chrome.

```sh
KILN_URL=http://127.0.0.1:4173 npm run test:touch
KILN_TEST_CALCULATOR=1 KILN_MIR_BACKEND=webgl node web/mir.test.mjs
BENCH=1 bash arm64/tests/private-file.sh
```

The first test runs the complete browser guest with a 412 × 888 viewport.
It checks wallpaper, dock pixels, the GTK-independent Qt client renderer,
an actual rendered keypad and the response to a digit. It saves captures
of the calculation for visual verification. The native Docker test isolates
the two graphics drivers from guest execution. The last test exercises
private file mapping, eviction, COW and executable remaps in Debian.

To run the browser workload on an Android Virtual Device, open a blank tab
in a dedicated Chromium test session and forward its debugging socket to a
local port. Use a reachable HTTPS Kiln URL in the following example.

```sh
export ANDROID_SERIAL=emulator-5588
adb -s "$ANDROID_SERIAL" forward tcp:19588 localabstract:chrome_devtools_remote
KILN_AVD_PORT=19588 KILN_URL=https://your-kiln-host/ KILN_EVIDENCE=build/touch/avd node web/touch.test.mjs
adb -s "$ANDROID_SERIAL" forward --remove tcp:19588
```

## Runtime

The virtual seat uses Xvfb at 360 × 720 for XIDs and XTest input. The
Lomiri shell runs under the ubuntu account using the mirserver QPA plugin.
A dedicated EGL driver forwards GLES to browser WebGL 2 over AF_VSOCK.
Wayland apps have their own EGL contexts and return completed pixels through
sealed shared-memory buffers. Android uses a final WebGL readback to avoid
an emulator graphics-process crash when copying an offscreen canvas.
The browser never draws replacement launcher icons or responds to arithmetic
on the guest's behalf.

The image sets a portrait device description, skips the phone language
wizard, selects staged mode and enables the nested pointer. The desktop
launcher's POSIX backend runs apps on the user bus without a systemd user
manager. The session bus excludes cellular, call-history and connectivity
service activation. Browser networking remains separately configurable.
The build precompiles QML with the matching Qt libraries and keeps the QML
and JS caches. Guest files and settings from the prewarm session are excluded.
The build resizes the distribution wallpaper to the display height and turns
off unused X server GLX loading. The default desktop and apps continue to
use WebGL.

Only one pointer is forwarded. Multi-touch, phone radio services, a complete
mobile keyboard, screen rotation, suspend/resume and the full app ecosystem
have not been established. The console is administrative. This profile is
for trusted images. Inspect `/run/desktop.log`, `/run/touch-x.log` and
`/run/touch-apps.log` from the console. See the repository benchmarks for
actual startup times.
