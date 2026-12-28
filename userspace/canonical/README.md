# Ubuntu Desktop installation media in Kiln

Experimental. Kiln boots its own Linux WebAssembly kernel and uses Canonical's Ubuntu Desktop 26.10 ARM64 file systems for userspace. It does not run the ISO bootloader, installer, Canonical kernel or GDM. The profile never substitutes another window manager for GNOME. The system console is usable while GNOME starts. A working GNOME session is still unverified.

## Run

After the normal Kiln build, run `sh userspace/canonical/fetch.sh` from the repository. The script needs curl, GnuPG, gpgv and shasum. It verifies the signed release checksums and the complete ISO. Alternatively download [Canonical's ARM64 desktop image](https://cdimage.ubuntu.com/releases/26.10/release/ubuntu-26.10-desktop-arm64.iso). The exact release matters. The checked-in index can be regenerated with `node userspace/canonical/index.mjs`.

Start the Kiln site and open `/?distro=ubuntu-iso`. Select `build/canonical/ubuntu-26.10-desktop-arm64.iso` on the browsing device. Reloading requires selecting the ISO again. The site reads the file locally, checking each 2 MiB extent touched against the pinned index. Unused ISO regions are never read by the browser. The two SquashFS layers remain read-only. Writes go to a separate directory on Kiln's shared 128 MiB ext4 disk. Use `&data=0` for a disposable guest or `&safe=1` for recovery. This disk is too small for large package installs.

Kiln sets up an account with UID 1000 and a locked password, starts D-Bus and logind directly, and requests GNOME Shell in Ubuntu mode using a headless Wayland virtual monitor. The login and desktop services differ from a normal installation. The guest has no screen recording backend. Apps → GNOME log shows startup errors. The CPU default follows browser concurrency up to two for this profile. Explicit overrides still work. GNOME startup is heavy even on an M3 Max.

## Validation

Run these from the project root with an existing local server and the verified ISO. The first test uses a temporary browser context and verifies persistence. The second uses Vite and checks ISO corruption handling, the overlay, GNOME and Nautilus executables, and an independent EGL draw. Only the final test requires an actual compositor draw. Its screenshot needs manual review for shell readiness.

```sh
export KILN_URL=http://127.0.0.1:4173/
export KILN_ISO="$PWD/build/canonical/ubuntu-26.10-desktop-arm64.iso"
node userspace/canonical/test.mjs
node web/surfaceless.test.mjs
node userspace/gnome/probe.mjs
```
