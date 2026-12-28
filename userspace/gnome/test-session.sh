#!/bin/sh
# Reproduce the ISO's missing system activation helper in a disposable
# ARM64 Ubuntu container. Check GTK window registration, not just a PID.
set -eu
docker run --rm --network none -v "$(cd "$(dirname "$0")" && pwd):/src:ro" \
  kiln-ubuntu-gui:compiler sh -ec '
    rm -f /usr/lib/dbus-1.0/dbus-daemon-launch-helper
    mkdir -p /run/kiln-gnome
    gcc -shared -fPIC -O2 -Wall -Wextra -Werror -DKILN_INPUT_TEST /src/input.c -o /run/kiln-gnome/input.so -ldl
    gcc -shared -fPIC -O2 -Wall -Wextra -Werror /src/idle.c -o /run/kiln-gnome/idle.so -ldl
    mkfifo -m666 /tmp/kiln-input
    sh /src/launch --mode=ubuntu --no-x11 >/tmp/desktop.log 2>&1 &
    exec 3<>/tmp/kiln-input
    trap "cat /tmp/desktop.log" EXIT
    for i in $(seq 1 100); do
        [ ! -S /run/user/1000/bus ] || break
        sleep .1
    done
    gdbus wait --system --timeout 10 org.freedesktop.PolicyKit1
    gdbus wait --system --timeout 10 org.freedesktop.UPower
    desktop() {
        runuser -u ubuntu -- env XDG_RUNTIME_DIR=/run/user/1000 gdbus "$@"
    }
    desktop wait --session --timeout 15 org.gnome.Shell
    for cycle in 1 2; do
    python3 -c "import os,struct; os.write(3,struct.pack(\"III\",4,0,0))"
    for i in $(seq 1 50); do
        if desktop introspect --session --dest org.gnome.Nautilus \
            --object-path /org/gnome/Nautilus/window | grep -E "node [0-9]+"; then
            if [ "$(grep -Fc "Nautilus window +" /tmp/desktop.log)" -ge "$cycle" ]; then
                python3 -c "import os,struct,time
for sym,state in [(65507,1),(119,1),(119,0),(65507,0)]:
 os.write(3,struct.pack(\"III\",3,sym,state))
 time.sleep(.05)"
                for step in $(seq 1 50); do
                    if [ "$(grep -Fc "Nautilus window -" /tmp/desktop.log)" -ge "$cycle" ]; then
                        echo "Nautilus shown and closed via Ctrl+W"
                        continue 3
                    fi
                    sleep .2
                done
                exit 1
            fi
        fi
        sleep .2
    done
    exit 1
    done
    trap - EXIT
'
