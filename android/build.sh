#!/bin/bash
# Build an arm64 APK signed for local sideloading. Keep the same private
# signing directory between builds to allow updates without losing app data.
set -eu
cd "$(dirname "$0")"
sdk=${ANDROID_HOME:-$HOME/Library/Android/sdk}
signer=$sdk/build-tools/36.0.0/apksigner
node prepare.mjs
./gradlew assembleRelease
keys=${KILN_ANDROID_SIGNING_DIR:-.signing}
umask 077
mkdir -p "$keys"
if [ ! -f "$keys/kiln.p12" ]; then
  openssl rand -hex 32 >"$keys/password"
  keytool -genkeypair -storetype PKCS12 -keystore "$keys/kiln.p12" \
    -storepass:file "$keys/password" -keyalg RSA -keysize 3072 \
    -alias kiln -validity 10000 -dname CN=KilnLocal
fi
"$signer" sign --ks "$keys/kiln.p12" --ks-pass "file:$keys/password" \
  --out build/Kiln.apk build/outputs/apk/release/Kiln-release-unsigned.apk
"$signer" verify build/Kiln.apk
shasum -a 256 build/Kiln.apk
