#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p build/chiaki
app=build/chiaki/chiaki.AppImage
if [ ! -f "$app" ]; then
  curl -fLsS --retry 3 https://github.com/chiaki-ng/chiaki-ng/releases/download/v1.10.1/chiaki-ng.AppImage_arm64 -o "$app.tmp"
  mv "$app.tmp" "$app"
fi
echo "e5d50f615f286e5ef8d6351ecc3710712a80d84bde6b7aacbe9941b87e5d9674  $app" | shasum -a 256 -c -
docker build --platform linux/arm64 -t kiln-desktop:trixie userspace/desktop
docker build --platform linux/arm64 -t kiln-gui:trixie userspace/chiaki-gui
image=kiln-gui:trixie
if [ "${ACCEL:-0}" = 1 ]; then
  docker build --platform linux/arm64 -t kiln-chiaki-qt userspace/chiaki-accel
  bash userspace/chiaki-accel/compile-host.sh
  docker build --platform linux/arm64 -t kiln-chiaki-runtime -f userspace/chiaki-accel/runtime.Dockerfile userspace/chiaki-accel
  image=kiln-chiaki-runtime
  mkdir -p web/public/guest
  COPYFILE_DISABLE=1 tar --exclude=.git -czf build/chiaki/qt-source.tar.gz userspace/chiaki-accel userspace/chiaki-gui userspace/desktop web/qt-menu.js web/xinput.js web/playback.js web/remote.js web/main.js web/index.html web/style.css build/chiaki/src
  mv build/chiaki/qt-source.tar.gz web/public/guest/chiaki-qt-source.tar.gz
fi
id=$(docker run -d --platform linux/arm64 --network none "$image" sleep infinity)
trap 'docker rm -f "$id" >/dev/null' EXIT
docker cp "$app" "$id:/tmp/app"
docker exec -w /opt "$id" sh -ec 'chmod +x /tmp/app; /tmp/app --appimage-extract >/dev/null; mv squashfs-root chiaki; tail -1 /usr/local/bin/desktop'
if [ "${ACCEL:-0}" = 1 ]; then
  docker cp build/chiaki/qt-obj/gui/chiaki "$id:/opt/chiaki-webgpu"
  docker exec "$id" sh -ec 'cp /usr/local/bin/chiaki-ng /usr/local/bin/chiaki-stock
    sed -i "s|exec /opt/chiaki/usr/bin/chiaki|export KILN_WEBGPU=1 KILN_MENU=1 QT_QPA_PLATFORM=offscreen QT_QPA_OFFSCREEN_NO_GLX=1 SDL_AUDIODRIVER=dummy; exec /opt/chiaki-webgpu|" /usr/local/bin/chiaki-ng
    sed -i "s|/opt/chiaki-cache|/tmp/stock-cache|" /usr/local/bin/chiaki-stock
    cp /usr/local/bin/desktop /usr/local/bin/stock-desktop
    sed -i "s/chiaki-ng --opengl/chiaki-stock --opengl/" /usr/local/bin/stock-desktop
    printf "%s\n" "#!/run/busybox sh" "/run/busybox mkdir -p /run/kiln-x11" "exec chiaki-ng --opengl >/run/kiln-x11/chiaki.log 2>&1" >/usr/local/bin/desktop'
fi
# Precompile the application's Qt resources on the target distro. Only keep
# QML cache files, never runtime settings or user state from the build.
docker exec "$id" sh -ec '
  Xvfb :0 -screen 0 800x600x24 -nolisten tcp -noreset +extension GLX -extension MIT-SHM >/tmp/server.log 2>&1 &
  server=$!
  sleep 1
  KILN_CACHE_BUILD=1 chiaki-ng --opengl >/tmp/app.log 2>&1 &
  app=$!
  sleep 4
  kill -0 "$app" || { tail /tmp/app.log; exit 1; }
  if grep -q "Unsupported image format" /tmp/app.log; then tail /tmp/app.log; exit 1; fi
  kill -9 "$app" "$server" 2>/dev/null || true
  if [ -x /opt/chiaki-webgpu ]; then test -s /tmp/kiln-menu.json; fi
  test -n "$(find /opt/chiaki-cache -name "*.qmlc" -print -quit)"
  rm -rf /root/.config /root/.local /root/.cache
'
docker export "$id" | docker run --rm -i alpine:3.23 sh -ec '
apk add -q erofs-utils >&2
mkdir /rootfs; cd /rootfs; tar -xpf -
rm -rf ./tmp; mkdir -m 1777 tmp
rm -f .dockerenv etc/hostname etc/hosts etc/resolv.conf
mkdir -p usr/bin proc sys dev run
touch usr/bin/a64 run/busybox etc/hostname etc/hosts etc/resolv.conf
mkfs.erofs --quiet -T0 -x-1 -b4096 /disk . >&2
cat /disk' >build/chiaki.erofs.part
mv build/chiaki.erofs.part build/chiaki.erofs
