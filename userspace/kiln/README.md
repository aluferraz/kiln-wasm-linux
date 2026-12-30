# Kiln OS

Kiln OS is a custom Alpine Linux 3.24 ARM64 environment for the Kiln Wasm
kernel. It is independent of Omarchy. One image boots as either a console
or a Linux X11 desktop.

| Browser URL | Session |
| --- | --- |
| `/?distro=kiln-agent` | Console in `/root/work`, one virtual CPU by default |
| `/?distro=kiln-desktop` | BSPWM desktop, up to two virtual CPUs by default |
| `/?distro=kiln-desktop&layout=phone` | Force the narrow 480 × 640 desktop |
| `/?distro=kiln-desktop&layout=wide` | Force the wide 1024 × 640 desktop |

Select a profile to change modes. The current Linux machine shuts down.
The two Kiln OS modes share the same 1 GiB ext4 disk within one browser
origin. Files in the overlay persist, while /tmp, /run and processes do
not survive restart. Use `&data=0` for a temporary session or `&safe=1` to
boot a temporary upper layer with the previous disk under /data. Backup,
restore and reset affect both modes. Other profiles retain their original
128 MiB disk. The two raw backup sizes are not interchangeable. Import
requires enough storage for the previous and incoming populated pages
until the transaction commits.

## Desktop

BSPWM tiles real Linux windows. On a narrow screen, tap **Keys** to invoke
the phone keyboard. Physical keyboards work with the canvas focused.
The panel opens terminals, Yazi, Neovim, htop and OpenCode. On phones
use **Apps** for the full list. Use the panel's numbered buttons to
switch workspaces. The panel clock uses UTC.

| Shortcut | Action |
| --- | --- |
| Alt + Enter | New terminal |
| Alt + 1–4 | Focus workspace |
| Alt + Shift + 1–4 | Move focused window to workspace |
| Alt + Space | Toggle floating |
| Alt + F, E, M or O | Files, editor, monitor or OpenCode |
| Alt + Q | Close focused window |
| Alt + T or click the K | Cycle palette for wallpaper, panel, focused border and new terminals |

Some browsers or host systems reserve keyboard shortcuts. X11 clients
draw with their usual CPU paths. WebGPU or WebGL 2 composites the resulting
textures, and XDamage scanout is the fallback. A software scanout is
identified in the UI. The X server only listens inside the guest. Use
trusted projects and tools. Both modes use an administrative account.

## Development tools

The read-only image includes Bash, Git, ripgrep, fd, jq, fzf, tmux, Yazi,
Neovim, Python, pip, uv, Node.js, npm, pnpm, TypeScript, SQLite, GCC, Clang,
Make, Ninja, CMake and language servers for TypeScript, Python and Bash.
The browser reads hash-verified 256 KiB chunks as Linux requests them.
Installing a tool in the image does not guarantee every command or
dependency will work under the ARM64 JIT. Network access is particularly
limited for package managers and Git remotes. Use the browser's supported
[Fetch mode](../../network/README.md) or explicit Node networking when
working from the CLI. Pass `&net=0` to disable the guest network.

```sh
cd /root/work
git init
echo 'print(19 + 23)' > main.py
rg print
python3 main.py
node -e 'console.log(19+23)'
echo 'select 19+23;' | sqlite3
```

## Experimental OpenCode

Try `/?distro=kiln-agent&cpus=2` for OpenCode. That configuration
accepted keyboard input and opened the command menu on Mac. A
single-CPU retry lost the connection. Allow several minutes for the
first prompt and expect long pauses, even on a fast Mac.

The guest includes the official OpenCode 2.7.0 ARM64 musl executable.
Run `opencode --version` or `opencode --help` to check the binary. The
`opencode` and `opencode run` launchers start the program's own API on
guest loopback, wait for authenticated readiness, run its client, then
stop the API process. Its password is random per invocation. No service
on the static host participates. Explicit server or standalone flags
are forwarded to OpenCode unchanged. Cold startup can take minutes.

For an OpenAI-compatible endpoint, run the following from a trusted Agent
shell, replacing the example URL and model ID with your provider's values.

```sh
kiln-provider https://your-provider.example/v1 model-id
read -rs -p 'Provider key ' KILN_API_KEY
export KILN_API_KEY
opencode
unset KILN_API_KEY
```

The helper saves a provider description under /run for this boot and
uses an isolated XDG config directory. It does not save the key. Enter
the key only into a trusted guest. Programs launched from that shell can
read inherited variables. Project-specific OpenCode settings can override
global configuration. Never embed keys in static files or URLs.

In Fetch mode, the guest sends HTTP only to its in-memory virtual NIC.
The browser connects directly to the requested HTTPS provider. The
endpoint has to allow the site's origin, request headers and streaming
through CORS. Redirects, WebSocket provider transports and direct guest
TLS cannot use this bridge. Authenticated generation and tool calling
require a compatible provider and have not been validated.

## Build and test

Start from the repository [setup](../../README.md). On a provisioned tree
with the existing kernel, ARM64 runtime and Docker ARM64 support, use

```sh
npm run kiln-os
node --test userspace/kiln/test.mjs web/kiln-os.test.mjs web/kiln-storage.test.mjs
npm run cloudfront
npm run serve
```

Serve the static export over HTTPS or localhost with the response headers
in [STATIC.md](../../STATIC.md). Test on a dedicated origin. The test
writes a temporary test repository into the test guest's persistent disk.

```sh
KILN_URL=https://your-static-test-host/ npm run test:kiln-os
KILN_AVD_PORT=19588 KILN_REQUIRE_GPU=1 KILN_URL=https://your-static-test-host/ npm run test:kiln-os
```

The second command requires a dedicated foreground Chromium test tab
and a forwarded AVD DevTools port. The test uses an independent browser
context on desktop. Set KILN_EVIDENCE to select a result directory.

For a terminal-only local VM, use
`node cli.mjs --distro kiln-agent --run 'rg --version'`.
The Node console has no graphical viewer and retains its own disk API.

To inspect installed package versions and license declarations run
`python3 userspace/kiln/inventory.py` after building. The command only
reads the local Docker image with container networking disabled.
