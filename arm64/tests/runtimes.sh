#!/bin/sh
# Run in an ARM64 Alpine root with python3, nodejs and npm
# installed from the distro. No downloads are performed by these checks.
set -eu
python3 -V
python3 - <<'PY'
import json, os
sample = [os.uname().machine, sum(i*i for i in range(1000))]
assert json.loads(json.dumps(sample)) == ['aarch64',332833500]
print(json.dumps(sample))
PY
node --version
node -e '
const assert = require("node:assert/strict");
const squares = [1, 2, 3].map(n => n * n);
assert.equal(process.arch, "arm64");
assert.equal(process.platform, "linux");
assert.deepEqual(squares, [1, 4, 9]);
console.log(process.arch, process.platform, squares);
'
npm --version
