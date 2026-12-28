#!/bin/sh
set -eu
mkdir -p /src
cd /src
curl -fsSL --retry 3 'https://archive.ubuntu.com/ubuntu/pool/universe/j/jwm/jwm_2.4.6.orig.tar.gz' -o /tmp/jwm.tar.gz
echo 'adfdfc6c866852e970145ace58d6adbe3e4722c9413a90b22f8560620391ac7a  /tmp/jwm.tar.gz' | sha256sum -c -
tar xzf /tmp/jwm.tar.gz --strip-components=1
# Fast browsers can enqueue both halves of a click before the X server
# schedules the WM. Preserve the corresponding ButtonRelease on the tray.
test "$(grep -c 'DiscardButtonEvents();' src/tray.c)" -eq 1
sed -i '/DiscardButtonEvents();/d' src/tray.c
autopoint -f
aclocal -I m4
autoconf
autoheader
cp /usr/share/misc/config.guess /usr/share/misc/config.sub .
cp /usr/share/automake-*/install-sh /usr/share/automake-*/compile /usr/share/automake-*/missing .
touch config.rpath
./configure --disable-cairo --disable-pango --disable-rsvg --disable-nls
make -j6
install -m755 src/jwm /usr/local/bin/kiln-jwm
/usr/local/bin/kiln-jwm -v
