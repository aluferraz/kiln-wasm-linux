#!/bin/sh
# Native ARM64 test. Replace only the vsock transport with a FIFO. The real
# compositor dispatches input to a fullscreen GTK Wayland client.
set -eu
COPYFILE_DISABLE=1 tar -C "$(dirname "$0")" -cf - input.c launch | docker run -i --rm --network none kiln-ubuntu-gui:compiler sh -ec '
cd /tmp
tar xf -
mkdir -p /run/kiln-gnome
gcc -shared -fPIC -O2 -Wall -Wextra -Werror -DKILN_INPUT_TEST input.c -o /run/kiln-gnome/input.so -ldl
mkfifo -m666 /tmp/kiln-input
sh launch --no-x11 >/tmp/log 2>&1 &
exec 3<>/tmp/kiln-input
sleep 3
grep -E "canvas input|virtual devices|CRITICAL|error|Using" /tmp/log | tail -12
test -S /run/user/1000/wayland-0

runuser -u ubuntu -- env XDG_RUNTIME_DIR=/run/user/1000 GDK_BACKEND=wayland python3 -u -c "import gi
gi.require_version(\"Gtk\",\"3.0\")
from gi.repository import Gtk,Gdk
w=Gtk.Window()
w.add_events(Gdk.EventMask.ALL_EVENTS_MASK)
w.connect(\"button-press-event\",lambda w,e:print(e.get_coords(),e.button))
w.connect(\"key-press-event\",lambda w,e:print(e.keyval))
w.fullscreen()
w.show_all()
Gtk.main()" >/tmp/mouse 2>&1 &
sleep 3
python3 -c "import os,struct,time
for op,a,b in [(1,30,50),(1,525,300),(2,1,1),(2,1,0),(1,423,505),(2,1,1),(2,1,0),(1,525,300),(2,1,1),(2,1,0),(3,97,1),(3,97,0),(3,65507,1),(3,115,1),(3,115,0),(3,65507,0)]:
 os.write(3,struct.pack(\"III\",op,a,b))
 time.sleep(.1)"
sleep 2
cat /tmp/mouse
grep -Fx "(423.0, 505.0) 1" /tmp/mouse
grep -Fx "(525.0, 300.0) 1" /tmp/mouse
for key in 97 65507 115; do grep -Fx "$key" /tmp/mouse; done
'
