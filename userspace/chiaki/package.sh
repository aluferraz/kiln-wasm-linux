#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
sh userspace/chiaki/build.sh
sh userspace/build.sh
mkdir -p web/public/guest
python3 userspace/chiaki/sources.py
# Include the corresponding upstream source checkout with its pinned submodules.
COPYFILE_DISABLE=1 tar --exclude=.git -czf build/chiaki/source.tar.gz userspace/chiaki web/chiaki.html web/chiaki.js web/remote.js build/chiaki/dependencies build/chiaki/src
mv build/chiaki/source.tar.gz web/public/guest/chiaki-source.tar.gz
