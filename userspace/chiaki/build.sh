#!/bin/sh
# Build the headless LAN client independently of the root filesystem.
set -eu
cd "$(dirname "$0")/../.."
work="$PWD/build/chiaki"
dest="$PWD/build/extra/usr/bin"
mkdir -p "$work" "$dest"
revision=f30da0aaeb96fc0026cc03683153f682352e7d7c
if [ ! -d "$work/src/.git" ]; then
    git clone --branch v1.10.1 --depth 1 https://github.com/chiaki-ng/chiaki-ng "$work/src"
fi
if [ "$(git -C "$work/src" rev-parse HEAD)" != "$revision" ]; then
    echo "Expected chiaki-ng v1.10.1 ($revision) in $work/src" >&2
    exit 1
fi
git -C "$work/src" submodule update --init --depth 1 --jobs 4 -- \
    third-party/nanopb third-party/jerasure third-party/gf-complete third-party/curl

# musl lacks pthread_clockjoin_np. Use Chiaki's monotonic condition-variable
# fallback for Bionic, overlaying only this translation unit in the container.
sed 's/defined(__ANDROID__)/defined(__ANDROID__) || !defined(__GLIBC__)/g' \
    "$work/src/lib/src/thread.c" > "$work/musl-thread.c"

docker build --platform linux/arm64 -t kiln-chiaki-builder userspace/chiaki
docker run --rm -i --platform linux/arm64 --network none -w /work \
    -v "$work:/work" -v "$work/musl-thread.c:/work/src/lib/src/thread.c:ro" \
    -v "$PWD/userspace/chiaki:/client:ro" kiln-chiaki-builder sh <<'BUILD'
set -eu
cmake -G Ninja -S src -B obj -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_BUILD_TYPE=Release \
    -DCHIAKI_ENABLE_TESTS=OFF -DCHIAKI_ENABLE_CLI=OFF -DCHIAKI_ENABLE_GUI=OFF \
    -DCHIAKI_ENABLE_STEAM_SHORTCUT=OFF -DCHIAKI_ENABLE_STEAMDECK_NATIVE=OFF \
    -DCHIAKI_ENABLE_SETSU=OFF -DCHIAKI_ENABLE_SPEEX=OFF -DCHIAKI_LIB_ENABLE_OPUS=OFF \
    -DCHIAKI_ENABLE_FFMPEG_DECODER=OFF -DCHIAKI_ENABLE_PI_DECODER=OFF \
    -DCMAKE_C_FLAGS="-ffunction-sections -fdata-sections" -DBUILD_SHARED_LIBS=OFF
cmake --build obj --target chiaki-lib --parallel 8
cc -O2 -Wall -static -Wl,--gc-sections -s -pthread \
    -Iobj/lib/include -Isrc/lib/include -Isrc/third-party/curl/include \
    /client/client.c obj/lib/libchiaki.a obj/third-party/nanopb/libprotobuf-nanopb.a \
    obj/third-party/libjerasure.a obj/third-party/libgf_complete.a \
    obj/third-party/curl/lib/libcurl.a -lminiupnpc -ljson-c -levent -lssl -lcrypto -lz -lm -o kiln-chiaki
file kiln-chiaki | grep -E 'ARM aarch64.*(statically|static-pie) linked'
BUILD
install -m 755 "$work/kiln-chiaki" "$dest/kiln-chiaki"
