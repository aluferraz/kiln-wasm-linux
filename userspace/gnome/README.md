# GNOME diagnostic path

This experiment launches Ubuntu's GNOME Shell 51.0 and Mutter as a Wayland compositor. It is incomplete. The working Ubuntu desktop uses JWM and WebGPU. The GNOME path has no automatic substitution of another desktop.

After building the ARM64 toolchain, run `sh userspace/gnome/build.sh`, rebuild the base initramfs and browser assets, then run `KILN_URL=http://127.0.0.1:4173/ node userspace/gnome/probe.mjs` against a Kiln server. This exercises the opt-in gnome=1 boot argument with disposable guest storage. The probe checks for GPU draws and saves a frame for manual inspection. It is expected to fail until GNOME Shell finishes initialization.

The launcher starts the system and session buses and logind, then runs the compositor as ubuntu. Its library search path selects Kiln's EGL and GLES driver for the guest compositor. Native platform windows are unsupported by this device. The driver provides a surfaceless context with GL framebuffer objects, including the virtual monitor. WebGL samples the virtual framebuffer via a GPU blit on flush. The input library connects a Clutter virtual keyboard and pointer to vsock 4293. `sh userspace/gnome/test-input.sh` tests GNOME input in an isolated native ARM64 container with a FIFO standing in for vsock. Build the test container with `docker build --target compiler -t kiln-ubuntu-gui:compiler -f userspace/ubuntu-gui/Dockerfile userspace`.

The Linux guest created a Wayland socket and an Apple Metal-backed browser context. A four-CPU run then reported a kernel RCU stall. A one-CPU run reached the notification and screencast services but did not deliver a shell frame. A standalone guest EGL probe validates rendering, not GNOME readiness. Check /run/desktop.log and browser diagnostics when debugging.
