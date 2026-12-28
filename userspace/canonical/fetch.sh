#!/bin/sh
# Only the official ARM64 Desktop release. Check both the signed manifest and
# the pinned image digest, even when resuming a previous download.
set -eu
cd "$(dirname "$0")/../.."
mkdir -p build/canonical
cd build/canonical
source=https://cdimage.ubuntu.com/releases/26.10/release
image=ubuntu-26.10-desktop-arm64.iso
key=843938DF228D22F7B3742BC0D94AA3F0EFE21092
expected=9242a38c47eb53a5beb153c249d4843e4366f8955e9b972663e4ab7989311e9f
curl -fsSL --retry 3 "$source/SHA256SUMS" -o SHA256SUMS
curl -fsSL --retry 3 "$source/SHA256SUMS.gpg" -o SHA256SUMS.gpg
curl -fsSL --retry 3 "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x$key" -o cdkey.asc
gpg --batch --yes --dearmor -o cdkey.gpg cdkey.asc
gpgv --keyring ./cdkey.gpg --status-fd 1 SHA256SUMS.gpg SHA256SUMS >verification
grep -Fq "VALIDSIG $key " verification
grep -Fxq "$expected *$image" SHA256SUMS
if [ ! -f "$image" ]; then
    curl -fLSs --retry 3 -C - "$source/$image" -o "$image.part"
    echo "$expected  $image.part" | shasum -a 256 -c -
    mv "$image.part" "$image"
else
    echo "$expected  $image" | shasum -a 256 -c -
fi
