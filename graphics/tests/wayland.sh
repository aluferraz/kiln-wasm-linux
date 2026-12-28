#!/bin/sh
# Native ARM64 compatibility check only. The container has no network.
# Carry the same driver stream as vsock over Docker stdin/stdout.
set -eu
exec 3<&0
python3 /test/wayland-relay.py <&3 &
exec >/dev/stderr
sh /gnome/launch --mode=ubuntu --no-x11 >/tmp/session.log 2>&1 &
for attempt in $(seq 1 200); do
    [ ! -S /run/user/1000/wayland-0 ] || break
    sleep .1
done
export XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 XDG_SESSION_TYPE=wayland
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus XDG_CURRENT_DESKTOP=ubuntu:GNOME
timeout 20 runuser -u ubuntu -- env LD_LIBRARY_PATH=/driver GDK_BACKEND=wayland GSK_DEBUG=renderer \
  GDK_DISABLE=vulkan GSK_RENDERER=gl GTK_A11Y=none GIO_USE_VFS=local nautilus --new-window /home/ubuntu
