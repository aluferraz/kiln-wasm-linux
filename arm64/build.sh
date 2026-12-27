#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/extra/{usr/bin,usr/share/licenses/a64,opt/arm64/bin,lib}
docker build -t kiln-arm64-build:llvm22 arm64
docker run --rm -v "$PWD/arm64:/work" kiln-arm64-build:llvm22
root=build/extra
cp arm64/a64.wasm "$root/usr/bin/a64"
cp arm64/core/build/webgpu "$root/usr/bin/webgpu"
chmod 755 "$root/usr/bin/webgpu"
cp arm64/core/build/mmcheck "$root/opt/arm64/mmcheck"
cp arm64/core/build/hot "$root/opt/arm64/hot"
chmod 755 "$root/opt/arm64/mmcheck"
cp arm64/core/LICENSE arm64/core/NOTICE arm64/musl.COPYRIGHT "$root/usr/share/licenses/a64/"
image=alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
docker run --rm --platform linux/arm64 "$image" tar -cf - lib/ld-musl-aarch64.so.1 bin/busybox > build/alpine-bin.tar
tar -xf build/alpine-bin.tar -C "$root" lib/ld-musl-aarch64.so.1
tar -xf build/alpine-bin.tar -C "$root/opt/arm64" --strip-components=1 bin/busybox
docker run --rm --platform linux/arm64 "$image" sh -ec 'apk add -q busybox-static >&2; cat /bin/busybox.static' > "$root/opt/arm64/bin/busybox"
chmod 755 "$root/usr/bin/a64" "$root/opt/arm64/bin/busybox"
(cd "$root" && shasum -a 256 -c - <<'DIGEST'
eac0e3eeb1c5b03b70c2d46cb1bdb94477ed2a61d561213722341eda688ce231  opt/arm64/bin/busybox
da988cc7d4ab9d83f1798f6e92cf4aa0ba5b0b8fd2bae5f1c7bd3f882a569c81  opt/arm64/busybox
42fb025bc758b76e60e7b3b0fcdcfab93b6ba1694b363244c2e8e6f51847e28c  lib/ld-musl-aarch64.so.1
DIGEST
)
