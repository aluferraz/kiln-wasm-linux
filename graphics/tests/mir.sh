#!/bin/bash
set -eu
if [ "$UID" = 0 ]; then
    exec 3<&0
    python3 /test/wayland-relay.py <&3 &
    exec >&2
    mkdir -p /run/dbus
    dbus-uuidgen --ensure
    dbus-daemon --system --fork
    install -d -m700 -o ubuntu -g ubuntu /run/user/1000
    exec runuser -u ubuntu -- dbus-run-session -- bash /test/mir.sh
fi
export XDG_RUNTIME_DIR=/run/user/1000 XDG_CURRENT_DESKTOP=Lomiri XDG_SESSION_TYPE=wayland XDG_SESSION_DESKTOP=lomiri
export GRID_UNIT_PX=8 NATIVE_ORIENTATION=Portrait QT_WAYLAND_FORCE_DPI=96
export LOMIRI_RUNNING_IN_VM=1 UITK_ICON_THEME=suru QML_NO_TOUCH_COMPRESSION=1 QT_AUTO_SCREEN_SCALE_FACTOR=0
export LANG=C.UTF-8 MIR_SERVER_CONSOLE_PROVIDER=none WAYLAND_DISPLAY=wayland-0
mkdir -p "$HOME/.config/lomiri"
touch "$HOME/.config/lomiri/wizard-has-run"
gsettings set com.lomiri.Shell usage-mode Staged
gsettings set com.lomiri.Shell.Launcher items "['application:///lomiri-filemanager-app.desktop','application:///lomiri-calculator-app.desktop','application:///lomiri-terminal-app.desktop','application:///lomiri-system-settings.desktop']"
export DISPLAY=:89 MIR_SERVER_X11_OUTPUT=360x720
Xvfb :89 -screen 0 360x720x24 -nolisten tcp -noreset >/tmp/xlog 2>&1 &
sleep .3
printf '%s' "$DBUS_SESSION_BUS_ADDRESS" >"$XDG_RUNTIME_DIR/guest-bus"
ulimit -c 0
exec env QSG_RENDER_LOOP=basic QSG_INFO=1 QT_QPA_PLATFORM=mirserver KILN_MIR_TRACE=1 LD_LIBRARY_PATH=/driver lomiri --mode=full-shell
