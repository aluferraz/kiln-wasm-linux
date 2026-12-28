#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
mkdir -p build/extra/opt/gnome
if [ -f userspace/gdm/setup ]; then mkdir -p build/extra/opt/gdm; install -m755 userspace/gdm/setup build/extra/opt/gdm/setup; fi
cp userspace/gnome/launch build/extra/opt/gnome/launch
docker run --rm --network none --entrypoint clang -v "$PWD/userspace/gnome:/src:ro" \
  -v "$PWD/build/extra/opt/gnome:/dest" kiln-arm64-build:llvm22 \
  -fuse-ld=lld -shared -fPIC -O2 -Wall -Wextra -Werror /src/input.c -o /dest/input.so -ldl
docker run --rm --network none --entrypoint clang -v "$PWD/userspace/gnome:/src:ro" \
  -v "$PWD/build/extra/opt/gnome:/dest" kiln-arm64-build:llvm22 \
  -fuse-ld=lld -shared -fPIC -O2 -Wall -Wextra -Werror /src/idle.c -o /dest/idle.so -ldl
# The Ubuntu ISO ships dbus-broker for systemd, while the direct headless
# launcher needs a session daemon. Isolate its version-matched private ABI.
docker build --platform linux/arm64 -t kiln-ubuntu:26.10 -f userspace/ubuntu.Dockerfile userspace
docker run --rm --network none -v "$PWD/build/extra/opt/gnome:/dest" kiln-ubuntu:26.10 sh -ec '
  cp /usr/bin/dbus-daemon /dest/dbus-service
  cp -L /usr/lib/aarch64-linux-gnu/libdbus-1.so.3 /dest/
  cp /usr/share/doc/dbus-daemon/copyright /dest/dbus-copyright'
cat >build/extra/opt/gnome/dbus-daemon <<'WRAPPER'
#!/bin/sh
export LD_LIBRARY_PATH=/run/kiln-gnome
exec /run/kiln-gnome/dbus-service "$@"
WRAPPER
chmod 755 build/extra/opt/gnome/dbus-daemon
