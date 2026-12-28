# Ubuntu 26.10 desktop

Open `/?distro=ubuntu-gui` on the Kiln site or select **Ubuntu 26.10 · Desktop**. The existing Ubuntu shell profile remains separate. The desktop boots the same Wasm Linux kernel and runs distribution ARM64 binaries through Kiln's JIT. Docker is used only for building.

The image installs the Ubuntu Desktop metapackage with required dependencies, including GNOME Shell. The active session runs JWM under Xvfb. GNOME Shell, GDM, a graphical systemd login and the complete recommended application set are outside this session. The guest's X server does not listen on TCP. The browser receives an initial scanout and bounded changed regions over vsock 4291. The XTest input channel uses vsock 4290. GUI processes run as ubuntu. The separate Kiln console runs as root for administration. All guest software shares the same trust boundary.

The top panel provides a launcher, file manager, terminal, window list, two workspaces and clock. The menu includes an editor, image viewer, calculator and process monitor. Use the expand button for fullscreen and the close button to switch to the serial console. **Show Ubuntu desktop** returns to the session. Files under /home/ubuntu are on the profile's overlay when persistence is enabled. The shared 128 MiB writable disk has limited space for package downloads. Use trusted software and export your data before resetting the disk.

## Build and verify

With the normal Kiln prerequisites and kernel built, run:

```sh
bash userspace/ubuntu-gui/build.sh
npm run userspace
npm run pages
npm run serve
# In another terminal
npm run test:ubuntu-gui
```

The desktop launcher uses a checksum-pinned build of JWM with Xft. Ubuntu's stock JWM starts a helper thread. A subsequent fork failed with EOPNOTSUPP because the Wasm kernel cannot safely snapshot an address space shared with other workers. The Xft build avoids that extra thread. Source is included under /usr/local/share/src in the guest. Logs are in /run/desktop.log and /run/kiln-x11/. Ubuntu packages are drawn from the configured repositories at build time and may change.
