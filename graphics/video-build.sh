#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/gl/va build/extra
if ! test -f build/gl/va/usr/include/va/va.h; then
  docker run --rm --platform linux/arm64 -v "$PWD/build/gl/va:/out" debian:bookworm-slim sh -ec '
    cd /tmp
    apt-get update -qq
    apt-get download libva-dev libva2 libva-drm2 libdrm2 libvpx-dev libvpx7
    for f in *.deb; do dpkg-deb -x "$f" /out; done'
fi
node graphics/video-backend.mjs
docker run --rm --platform linux/arm64 --entrypoint bash \
  -v "$PWD/graphics:/src:ro" -v "$PWD/build/gl:/work" -v "$PWD/build/extra:/dest" \
  kiln-arm64-build:llvm22 -eu -c '
  W=/dest/usr
  A=/dest/opt/arm64/gl
  LIB=va/usr/lib/aarch64-linux-gnu
  flags="-std=c11 -O2 -Wall -Werror -I/work -I/work/va/usr/include -fno-stack-protector"
  clang -fuse-ld=lld $flags /src/encode.c -L$LIB -lvpx -o encoder
  LD_LIBRARY_PATH=$LIB ./encoder > frames.h
  for dst in "$W" "$A"; do
    mkdir -p "$dst"/{bin,lib,include,share/licenses/kiln-gl,share/kiln-gl}
    cp -r va/usr/include/va "$dst/include/"
    cp va/usr/share/doc/libva-dev/copyright "$dst/share/licenses/kiln-gl/va.copyright"
    cp /src/va-demo.c frames.h "$dst/share/kiln-gl/"
  done
  mkdir -p "$A/lib"/{dri,gnu}
  cp va/usr/share/doc/libdrm2/copyright "$A/share/licenses/kiln-gl/drm.copyright"
  cp -L "$LIB"/{libva.so.2,libva-drm.so.2,libdrm.so.2} "$A/lib/gnu/"
  wasm="--target=wasm32 -matomics -mbulk-memory -msimd128 -isystem /cross/include"
  clang $flags $wasm -c /src/video.c -o video.o
  llvm-ar rcs "$W/lib/libva.a" video.o
  ln -sf libva.a "$W/lib/libva-drm.a"
  clang $flags $wasm -nostdlib -Wl,--import-memory,--shared-memory,--max-memory=4294967296,--export-table \
    /cross/lib/crt1.o /src/va-demo.c -L"$W/lib" -lva-drm -lva /cross/lib/libc.a \
    /usr/lib/llvm-22/lib/clang/22/lib/wasi/libclang_rt.builtins-wasm32.a -o "$W/bin/va-demo"
  clang $flags -DVA_BACKEND -fuse-ld=lld -shared -nostdlib -fPIC -Wl,-Bsymbolic,-soname,kiln_drv_video.so /src/video.c -o "$A/lib/dri/kiln_drv_video.so"
  for file in kiln_drv_video.so libva.so libva-drm.so; do ln -sf dri/kiln_drv_video.so "$A/lib/$file"; done
  clang $flags -fuse-ld=lld /src/va-demo.c -L$LIB -lva-drm -lva \
    -Wl,--disable-new-dtags,-rpath,/opt/kiln-gl/lib/gnu -o "$A/bin/va-demo-gnu"
  chmod 755 "$A/bin/va-demo-gnu" "$W/bin/va-demo"
'
docker run --rm --platform linux/arm64 \
  -v "$PWD/graphics:/src:ro" -v "$PWD/build/extra/opt/arm64/gl:/gl" \
  alpine:3.22 sh -ec '
  apk add -q gcc musl-dev
  gcc -O2 -I/gl/include -I/gl/share/kiln-gl /src/va-demo.c -L/gl/lib -lva-drm -lva -o /gl/bin/va-demo-arm64
  chmod 755 /gl/bin/va-demo-arm64'
