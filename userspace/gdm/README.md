# Ubuntu GDM boot experiment

Use `/?distro=ubuntu-iso&gdm=1&data=0&cpus=1` for a disposable guest. Omit
`gdm=1` to use the direct compositor launcher. The GDM path never starts the
direct launcher. The local console is available separately on hvc0.

Rebuild the GNOME files with `sh userspace/gnome/build.sh`, then rebuild
the initramfs and browser assets. Use a matching kernel and ARM64 translator.
Run the acceptance probe against a local Kiln server from the repository root.

```sh
KILN_URL=http://127.0.0.1:4173/ KILN_CPUS=1 node userspace/gdm/probe.mjs
```

Set `KILN_ISO` to the verified Ubuntu 26.10 ARM64 ISO to test local media.
The probe can load isolated browser assets with `KILN_TEST_INIT` and
`KILN_TEST_KERNEL`. It requires an active GDM service, the systemd user
manager for UID 1000, the Ubuntu GNOME session target, its Shell service, the Wayland socket
and at least two compositor frames. It saves a screenshot under
`build/gdm`. A successful systemd boot alone does not pass the probe.

## How it works

The initramfs mounts the stock Ubuntu layers and sets up the same locked
ubuntu account as the direct launcher. It then starts Ubuntu's systemd as
PID 1 with graphical.target. GDM uses the distribution's automatic login
PAM stack and Ubuntu Wayland session. This mode skips an interactive password
prompt. The Shell unit requests Mutter's virtual monitor with Kiln input and
surfaceless EGL. When the GTK driver is installed, D-Bus activation of Files
uses a separate service with Wayland EGL. Both units point Glycin at an
empty decoder directory to avoid blocking on sandbox setup. Images requiring
Glycin, including some wallpaper or thumbnail content, may be missing.

The setup script uses transient mounts and unit overrides. It limits the
system startup services to avoid installer tasks, snap mounts and network
configuration. Udev coldplugs DRM devices so that logind can assign the
virtual GPU to seat0. The GNOME user target retains its distribution dependencies.
Ubuntu's dbus-daemon runs with systemd socket activation because the ISO
broker cannot drop audit capabilities here. The GDM service compiles the
distribution greeter defaults with runuser because setpriv also fails while
changing capabilities. UPower and colord are masked in /run for this virtual
seat. The guest lacks monitor calibration and battery-device support.
Their activation otherwise timed out during login. If PipeWire fails to create a
data loop, the session continues without automatically restarting audio.

Inspect the boot stages from the guest console.

```sh
systemctl status gdm --no-pager
loginctl show-seat seat0
loginctl list-sessions
journalctl -b -u gdm -u user@1000.service --no-pager -n 40
/run/busybox tail -60 /run/desktop.log
```

## Checking the persistent launch path

The normal GDM link uses `/?distro=ubuntu-iso&gdm=1`. A systemd startup
time in the terminal only reports service startup. The page observes
console output, Mutter's hardware WebGL context, the input socket and the
first compositor frame independently. The browser switches to the desktop
on the first frame. None of these signals prove Files finished loading.

Use the following browser test against a running site. It creates a fresh
browser context with persistent storage enabled and the default network.
It uses Chrome's touch and narrow viewport settings on the test host.
It does not simulate Android memory pressure or a mobile GPU.

```sh
KILN_URL=http://127.0.0.1:4173 KILN_MOBILE=1 KILN_DEFAULTS=1 KILN_GDM=1 \
  node userspace/gnome/files.mjs
```

The virtual seat disables the unavailable power profile daemon, PipeWire
and desktop portal services for both storage modes. Desktop capture,
portal-based applications and PipeWire audio can be unavailable. GNOME
uses a runtime defaults database with user settings taking precedence.
The disposable profile additionally skips indexing, migrations and
accessibility hooks. The default disk is preserved when reloading.

## Android Virtual Device observation

Start an ARM64 AVD with hardware graphics, use a dedicated browser tab and
open the GDM URL. The following command attaches to that exact URL in the
emulator browser. Use a test AVD with no personal tabs or notifications.
It saves whole-screen captures when startup stages change. The JSON lines
include time since navigation, visible frames and Android sandbox process
IDs with RSS in KiB. Those processes can include spare renderers. RSS
includes shared pages and cannot be summed as unique memory usage.

```sh
ANDROID_SERIAL=emulator-5574 KILN_URL='https://your-host/?distro=ubuntu-iso&gdm=1' \
  node userspace/gnome/avd.mjs
```

This checks for visible compositor output only. It cannot establish Files
latency, a completed login or success on a physical device.
