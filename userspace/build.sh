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
docker run --rm -i -v "$image:/site:ro" -v "$PWD/userspace/init:/startup:ro" \
  -e SHA="$sha" alpine:3.22 sh -eu > build/init.cpio.part <<'BUILD'
echo "$SHA  /site" | sha256sum -c - >&2
apk add -q erofs-utils cpio >&2
fsck.erofs --extract=/tmp/site /site >&2
cd /tmp/site
echo '8485b5cdc0144edaeda960758fb6ab9d4ae61b36f9f694352b82445ebb7b8576  bin/busybox' | sha256sum -c - >&2
mkdir /tmp/root
find bin sbin usr/bin usr/sbin -type l | while read -r f; do
  test "$(readlink -f "$f")" = /tmp/site/bin/busybox
  mkdir -p "/tmp/root/${f%/*}"
  ln -s "$(readlink "$f")" "/tmp/root/$f"
done
cp bin/busybox /tmp/root/bin/
cd /tmp/root
cp /startup init
chmod 755 init bin/busybox
mkdir dev proc sys run etc home mnt var tmp root
chmod 1777 tmp
chmod 700 root
echo 'root:x:0:0:root:/root:/bin/sh' > etc/passwd
echo 'root:x:0:' > etc/group
echo '127.0.0.1 localhost kiln' > etc/hosts
ln -s /proc/mounts etc/mtab
find . -exec touch -h -d @0 {} +
find . | LC_ALL=C sort | cpio --quiet --reproducible -o -H newc
BUILD
mv build/init.cpio.part build/init.cpio
