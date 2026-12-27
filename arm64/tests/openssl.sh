#!/bin/sh
# Run inside an ARM64 distro with its stock OpenSSL package. Compare the
# published AES-128 single-block example (FIPS 197) and "abc" SHA vectors.
set -eu
unset OPENSSL_armcap
openssl version -a
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
for pair in \
  sha1:a9993e364706816aba3e25717850c26c9cd0d89d \
  sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad \
  sha512:ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f
do
  name=${pair%%:*}
  result=$(printf abc | openssl dgst "-$name")
  test "${result##* }" = "${pair#*:}"
  echo "$name passed"
done
printf '\000\021\042\063\104\125\146\167\210\231\252\273\314\335\356\377' >"$dir/plain"
printf '\151\304\340\330\152\173\004\060\330\315\267\200\160\264\305\132' >"$dir/expected"
key=000102030405060708090a0b0c0d0e0f
openssl enc -aes-128-ecb -nosalt -nopad -K "$key" -in "$dir/plain" -out "$dir/cipher"
cmp "$dir/expected" "$dir/cipher"
openssl enc -d -aes-128-ecb -nosalt -nopad -K "$key" -in "$dir/cipher" -out "$dir/result"
cmp "$dir/plain" "$dir/result"
echo 'AES-128 encrypt and decrypt passed'
