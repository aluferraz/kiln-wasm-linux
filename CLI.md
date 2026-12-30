# Kiln on Node

After setup, run `node cli.mjs --distro none` to boot the offline Wasm guest.
Use **Ctrl-]** to disconnect and stop the guest, or type `exit` for an orderly
shell shutdown. Use `node cli.mjs --help` for all flags.

## Commands and resources

```sh
node cli.mjs --distro none --cpus 2 --mem 512 --run 'uname -a; pwd'
node cli.mjs --distro none --cwd /tmp --input hello --run 'cat'
node cli.mjs --distro none --timeout 30 --run 'sleep 60'
node cli.mjs --distro none --input $'pwd\nexit\n'
```

`--run` invokes `/bin/sh -c` and returns the guest shell status. The host
receives stdout and stderr separately after completion. Timeout seconds
include startup. Expiration returns 124 and a launch failure returns 125.
`--input` supplies command stdin or sends literal console keystrokes one
second after attachment. The last example uses Bash or Zsh quoting.

For `--distro none`, the default `--profile base` loads `build/init.cpio`.
The optional developer image includes Python, Git and OpenSSL.

```sh
PROFILE=dev bash userspace/build.sh
node cli.mjs --distro none --profile dev --run 'python3 --version'
```

| Profile | Default memory | Minimum memory |
| --- | ---: | ---: |
| base | 384 MiB | 256 MiB |
| dev | 1536 MiB | 1024 MiB |

Use `--mem` for up to 4095 MiB and `--cpus` for 1–8 virtual CPUs. The default
is one CPU. Node SDK options include `profile`, `cpus`, `mem`, `packages` and
`data`. Set `tty: false` for command execution.

## Package access

```sh
node cli.mjs --distro none --packages --run 'apk update'
```

The guest is offline by default. See [Internet, Wisp and port forwarding](network/README.md) for --net, --net-wisp and --forward. The --packages adapter permits GET and HEAD
requests to the Lowland wasm32 package index and APK files. The host uses
HTTPS for those requests. Combining `--no-net` with `--packages` is an error.

## Persistent disk

```sh
node cli.mjs --distro none --data ./disk.img --run 'echo saved > /root/example'
node cli.mjs --distro none --data ./disk.img --run 'cat /root/example'
```

The image is a raw 128 MiB ext4 disk compatible with browser import and
export. Kiln creates a missing image from `build/data.img.gz`. Use a separate
file per profile and distribution. The guest mounts the disk at `/data`,
persists `/root` and `/home`, and uses overlays for system directories such
as `/etc`, `/usr` and `/var`. Files in `/tmp` are temporary.

Stop the guest before copying or importing its disk. A sibling `.lock`
symlink records the owning process ID. If a crash leaves it behind, check
the PID with `readlink disk.img.lock` and verify that the disk is no longer
in use before removing the stale symlink.

## Share host directories

Use an absolute path on both sides of each `--mount`. A share is writable
by default. Add `:ro` to enforce read-only access on the host as well as in
the guest.

```sh
mkdir -p inputs results
node cli.mjs --mount "$PWD/inputs:/src:ro" --mount "$PWD/results:/out" \
  --run 'ls -la /src > /out/listing'
```

The SDK accepts the same strings in `mounts: ['/absolute/path:/src:ro']`.
The host must supply existing directories. Guest mount points are created
at boot. Keep host shares separate from the disk image. Use up to eight
non-overlapping shares with short guest paths such as `/src` and `/work`.
The host root, paths containing `..`, and guest system mount points are
reserved. Colons in paths are unsupported.

Choose dedicated directories whose contents the guest may access. Writable
shares make live changes to host files. Avoid concurrent host changes to the
directory structure. Lowland's Node adapter checks paths before filesystem
operations, and another host process could swap a directory between those
steps. Guest symlink creation and access to multiply linked file contents
are disabled. Existing symlinks resolve within the guest namespace.

## ARM64 distributions

Pass `--distro alpine` or `--distro debian` to run the corresponding ARM64 shell on the compiled Linux kernel. The CLI attaches a read-only EROFS base and a temporary overlay, or the persistent writable disk specified by --data. Each distro writes under a separate directory on the disk. Use --profile dev and --packages only with --distro none. The ARM64 profiles do not receive external repository access. See [the ABI limits](arm64/README.md).

## ARM64 images

Both profiles below boot the same Wasm kernel as Base. Each attaches a read-only image with a temporary upper layer unless --data is supplied.

```sh
node cli.mjs --distro alpine --run 'cat /etc/os-release; uname -m'
node cli.mjs --distro debian --run 'id; ls /usr/bin | wc -l'
```

The WebGPU device is provided by the browser UI, not the Node command line. See [graphics](web/GRAPHICS.md).

## Additional systems and features

- `--distro ubuntu` boots Ubuntu 26.10. Add `--systemd` for a real PID 1 service manager and a local tty. This mode has a long startup and cannot be combined with --run.
- `--distro desktop` boots Debian X11. For interactive graphics, use the browser.
- `--distro toolbox` boots Alpine 3.24 with packaged ARM64 Node, Python, OpenSSL and other tools. Cold compilation is expensive. npm remains unverified.
- `--safe` skips saved overlays and makes the disk available for repair. Keep a backup before modifying it.
- Timed input accepts a delay in braces. Example in Bash or Zsh: `node cli.mjs --input '{2}uname -a\n{1}exit\n'`.
- The SDK also supports [runtime 9P mounts](network/9p.md) and [independent pipes and PTYs](sessions/README.md). The CLI does not offer a switch to disable JIT.

## Kiln OS

Use `node cli.mjs --distro kiln-agent --run 'python3 --version'`. The Kiln
OS modes default to 2560 MiB virtual guest memory. The Node host serves
only requested sectors from the EROFS root and uses its existing optional
data image. The 1 GiB IndexedDB disk is specific to the browser. Use the
[web desktop](userspace/kiln/README.md) for graphical presentation.
