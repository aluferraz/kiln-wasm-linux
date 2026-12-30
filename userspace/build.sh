#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
sha=eec79fa846cb08edfd8438115a109cd4d46464364c342b9d60b59ce4a2b6d655
image="$PWD/build/rootfs-$sha.erofs"
if [ ! -f "$image" ]; then
  curl -fLSs --retry 3 "https://low.land/rootfs-$sha.erofs" -o "$image.part"
  mv "$image.part" "$image"
fi
profile=${PROFILE:-base}
case "$profile" in
  base) output=build/init.cpio ;;
  kiln) output=build/kiln.cpio ;;
  dev) output=build/dev.cpio ;;
  *) echo 'PROFILE must be base, dev or kiln' >&2; exit 1 ;;
esac
output=${OUTPUT:-$output}
mkdir -p build/extra build/wasmapk
work=$(mktemp -d "$PWD/build/cpio.XXXXXX")
trap 'rm -rf "$work"' EXIT
cp userspace/base.sha256 "$work/checksums"
if [ "$profile" = dev ]; then cat userspace/dev.sha256 >> "$work/checksums"; fi
while read -r hash file; do
  if [ ! -f "build/wasmapk/$file" ]; then
    curl -fLSs --retry 3 "https://assets.low.land/apk/wasm32/$file" -o "$work/$file"
    mv "$work/$file" "build/wasmapk/$file"
  fi
  cp "build/wasmapk/$file" "$work/"
done < "$work/checksums"
docker run --rm -i -v "$image:/site:ro" -v "$PWD/userspace:/userspace:ro" \
  -v "$work:/packages:ro" -v "$PWD/build/extra:/extra:ro" \
  -e SHA="$sha" -e BOOT_PROFILE="$profile" alpine:3.23 sh -eu > "$work/output" <<'BUILD'
set -o pipefail
echo "$SHA  /site" | sha256sum -c - >&2
apk add -q erofs-utils cpio gzip >&2
fsck.erofs --extract=/tmp/root /site >&2
cd /packages
sha256sum -c checksums >&2
# Lowland signs its index, not individual APKs. Only accept the locked files.
apk --root /tmp/root --arch wasm32 --no-network --no-scripts --allow-untrusted \
  --repositories-file /dev/null add /packages/*.apk >&2
cd /tmp/root
sed -i 's/><Q1.*//' etc/apk/world
rm -f var/log/apk.log sbin/site-init sbin/install-lowland
cp /userspace/init init
cp /userspace/install-tool /tmp/root/etc/kiln-install-tool
cp /userspace/mounts.sh etc/kiln-mounts.sh
mkdir -p opt/kiln-fetch
cp /userspace/fetch-curl opt/kiln-fetch/curl
cp /userspace/fetch-apt.conf opt/kiln-fetch/apt.conf
cp /userspace/fetch-ubuntu.sources opt/kiln-fetch/ubuntu.sources
chmod 755 opt/kiln-fetch/curl
chmod 755 init
mkdir -p home data
chmod 700 root
echo 'root:x:0:0:root:/root:/bin/sh' > etc/passwd
echo 'root:x:0:' > etc/group
echo '127.0.0.1 localhost kiln' > etc/hosts
echo 'nameserver 192.0.2.1' > etc/resolv.conf
ln -s /proc/mounts etc/mtab
cp -a /extra/. .
mkdir -p opt/kiln-os
cp /userspace/kiln/bin/* opt/kiln-os/
chmod 755 opt/kiln-os/*
if [ -x usr/bin/a64 ] && [ ! -e bin/a64 ]; then ln -s ../usr/bin/a64 bin/a64; fi
if [ "$BOOT_PROFILE" = kiln ]; then
  # Linux switches into the Alpine EROFS root. Don't ship other profiles,
  # build tools, or the developer archives in the early boot image.
  test -x opt/kiln-os/kiln-panel
  test -x usr/bin/a64
  rm -rf bin/apk bin/jq bin/make bin/lua lib/*.a lib/pkgconfig usr/include include share/info \
    opt/gdm opt/gnome usr/bin/kiln-chiaki usr/share/kiln-gl sbin/mke2fs
  for file in opt/arm64/*; do
    [ "$file" = opt/arm64/gl ] || rm -rf "$file"
  done
fi
find . -exec touch -h -d @0 {} +
find . | LC_ALL=C sort | cpio --quiet --reproducible --owner=0:0 -o -H newc | gzip -n -1
BUILD
mv "$work/output" "$output"
