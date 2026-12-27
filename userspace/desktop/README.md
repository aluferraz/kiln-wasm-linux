# Debian X11 desktop

Run `bash userspace/desktop/build.sh` to build the optional ARM64 Debian 13 EROFS image. It uses the same pinned Debian base as the command-line profile. Build the standard kernel, translator and initramfs as well. Launch the desktop profile in the browser to view its display.

The guest starts Xvfb on display `:0` with TCP disabled, then launches twm, xclock and xterm. The initial shell is available while X11 starts. The first launch can take a few minutes with the ARM translator. Check `/run/desktop.log` and `/run/kiln-x11/*.log` for details. Use the root window menu to start more applications. X clients run as the local guest user, and all local processes with access to the X server are trusted.

The ARM64 helper asks Xlib for the root window in BGRX format and writes it to the guest Linux framebuffer. XDamage coalesces repaints. Pointer coordinates, mouse buttons and keysyms travel over a guest-initiated AF_VSOCK connection to port 4290 and are applied using XTest. A headless VM can still use `kiln-x11 capture /tmp/frame.bgrx` to save the 800×600 image. The capture command requires a new file. Other commands include `kiln-x11 ready`, `kiln-x11 move 120 90`, `kiln-x11 click 1`, and `kiln-x11 key Return`.

Run `node --test userspace/test-desktop.mjs` for the display and input check. Set `KILN_SCREEN_DUMP` to a filename to save the 800×600 RGBA scanout. The check waits for xterm and xclock, injects keyboard and mouse events, and verifies that the terminal's rendered text changes. It needs no host X server.

The independent Ubuntu check, `node --test userspace/test-systemd.mjs`, boots Ubuntu's real systemd and checks the local root shell and multi-user target. The shell service exists only in the guest's temporary runtime directory. Reaching that target does not guarantee every service started successfully.
