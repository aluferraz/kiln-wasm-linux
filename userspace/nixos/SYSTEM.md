# Rebuilding the ARM64 NixOS generation

Use Bash, Node.js, Nix and Docker with Linux ARM64 support. Run from the
repository root. The reference builder ran on Apple silicon with Nix 2.34.0.
The build fetches Nixpkgs on the host and imports that source into a
disposable Linux container. It leaves the host Nix configuration and
profiles alone. Network access is needed for the pinned Nixpkgs source,
the builder image and Nix's binary cache.

```sh
userspace/nixos/build-system.sh
(cd build/nixos && shasum -a 256 -c ../../userspace/nixos/SYSTEM.sha256)
userspace/nixos/pack.sh build/nixos
# The initrd step requires build/kiln.cpio from the Kiln OS build.
userspace/nixos/initrd.sh build/nixos
```

The system build accepts an output directory as its first argument or
through `OUT`. It creates a one-line `toplevel`, a normalized `closure.tar`
with absolute store symlinks preserved, and `manifest.json`. The reference
generation contains 261 paths totaling 369,818,288 bytes in NAR format.
The archive and EROFS sizes differ from the NAR size.

## Boot and services

`default.nix` evaluates NixOS 26.11's `config.system.build.toplevel` for
`aarch64-linux`. The NixOS container option omits the kernel, bootloader
and initrd. Kiln provides the kernel and first stage. The generated
`init` runs NixOS activation and starts systemd 262.2. The VM uses a fresh
writable `/etc` on every boot. A custom activation snippet copies the
generated symlink tree, discards the metadata for the direct `mtab`
symlink and installs `/etc/static`. Userborn manages accounts. Revisit
that snippet before adding entries with special modes or ownership.

The default profile uses static devices. It omits udev, D-Bus, logind,
nscd, host network setup, fontconfig and kernel module loading. The
authenticated-user services and interactive package manager are unnecessary
for this single-console VM. The console is an **unauthenticated root
shell** on hvc0 intended for a trusted local operator. Kiln supplies
BusyBox for this shell. The generation supplies Bash, coreutils,
systemctl, GNU Hello and other tools in `/run/current-system/sw/bin`.
The shell can be ready while systemd is still completing startup. Use
`systemctl is-system-running --wait` for a settled state.

For comparison, `TRIM=false userspace/nixos/build-system.sh build/nixos-full`
builds the original 26.11 profile with D-Bus, logind and additional services.
Keep these generations in separate output directories. Neither profile
enables the Nix daemon or in-guest rebuilds.

## Optional application pack

```sh
userspace/nixos/packages.sh python3 jq ripgrep
(cd build/nixos-apps && shasum -a 256 -c ../../userspace/nixos/PACKAGES.sha256)
userspace/nixos/pack.sh build/nixos-apps
```

With no arguments the pack builder uses the same three packages. Acceptable
arguments are top-level Nixpkgs attributes such as `hello` and `jq`.
Set `OUT` for other packs. Use a separate directory from the generation.
The script selects each package's binary output, retrieves its complete
closure from the signed cache, verifies it recursively, and links executable
files from the selected outputs into `/nix/store/.kiln-bin`. Conflicting
executable names fail the build. For the reference pack this yields
Python 3.14.11, jq 1.8.2 and ripgrep 15.2.0 in 28 paths totaling
251,504,792 NAR bytes. The first stage combines the two immutable stores
when the application disk is attached and requested.

## Source and license metadata

The [Nixpkgs revision](https://github.com/NixOS/nixpkgs/tree/32495c760d5d963a175b0048d9447612acc3574f)
comes from the official nixos-26.11 branch. `builder.sh` pins both its
source NAR hash and the Docker digest of nixos/nix 2.34.0. The manifests
record those pins, closure roots, references, NAR hashes and sizes.
The system manifest also includes the SHA-256 of the NixOS expression.

`licenses.nix` queries the same revision's package license declarations.
`declaration.match` is `output` for an exact path match and
`related-package` for a variant whose upstream package declaration is
provided as a lead. A null declaration means no match. The reference
system has 125 exact matches and six related matches. The remaining
130 paths include generated units, activation files and wrappers. The
application pack has 27 exact matches and one related match. These are
package-level declarations and may omit component licenses, exceptions,
source obligations and notices. Review the actual sources and licenses
before redistributing binaries.

## Graphical profile feasibility

At this pin, the ARM64 Nix cache advertised xorg-server 21.1.25, xinit
1.4.4, xauth 1.1.5, xterm 414 and Chromium 159.0.8154.112. Only evaluation
and cache metadata were checked for those outputs. A separate graphical
generation would need a display and input backend, fonts, suitable session
services and an unprivileged account for Chromium. Test Chromium's sandbox
and memory use in the VM before claiming support. These applications are
outside the reference pack.
