#!/bin/sh
# This test boots the same JIT-only runtime that is installed in the guest.
set -eu
cd "$(dirname "$0")/../.."
node --test test-native/jit.test.mjs
