#!/usr/bin/env python3
"""Stage an immutable single-host-platform release, excluding all user state."""
from pathlib import Path
import argparse
import hashlib
import json
import platform
import shutil
import subprocess

repo = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('directory', type=Path)
parser.add_argument('--verify', action='store_true')
args = parser.parse_args()
out = args.directory.resolve()

def digest(file):
    h = hashlib.sha256()
    with file.open('rb') as f:
        for part in iter(lambda: f.read(1024*1024), b''):
            h.update(part)
    return h.hexdigest()

if not args.verify:
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    files = {
        'bin/kiln-broker': 'build/pool/target/release/kiln-broker',
        'bin/kiln-wasm-host': 'build/wasm-host/target/release/kiln-wasm-host',
        'licenses/xterm': 'web/node_modules/@xterm/xterm/LICENSE',
        'licenses/arm64': 'arm64/core/LICENSE',
        'licenses/arm64-notice': 'arm64/core/NOTICE',
        'licenses/Qwen-sources.md': 'userspace/qwen/SOURCES.md',
        'licenses/wasmtime.lock': 'server/wasm-host/Cargo.lock',
        'licenses/broker.lock': 'server/broker/Cargo.lock',
    }
    prefix=Path(subprocess.check_output(['pkg-config','--variable=prefix','vpx'],text=True).strip())
    for source in [prefix/'LICENSE',prefix/'share/doc/libvpx-dev/copyright']:
        if source.is_file():
            files['licenses/libvpx']=source
            break
    for path in ['web/public/guest/vmlinux.wasm','build/kiln.cpio','build/data.img.gz',
                 'build/workstation.erofs','build/nix/packages.erofs','build/nix/manifest.json']:
        files[path]=path
    for dest,src in files.items():
        path=out/dest
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(repo/src,path)
    launcher=out/'run'
    launcher.write_text('''#!/bin/sh
set -eu
cd "$(dirname "$0")"
export KILN_HOST_BIN="$PWD/bin/kiln-wasm-host"
export KILN_STATE="${KILN_STATE:-$PWD/state}"
exec "$PWD/bin/kiln-broker"
''')
    launcher.chmod(0o755)
    manifest={'platform':platform.system(),'arch':platform.machine(),
              'sha256':{f:digest(out/f) for f in [*files,'run']}}
    (out/'release.json').write_text(json.dumps(manifest,indent=2)+'\n')
else:
    manifest=json.loads((out/'release.json').read_text())
    for name,expected in manifest['sha256'].items():
        path=out/name
        if out not in path.resolve().parents or path.is_symlink() or digest(path)!=expected:
            raise SystemExit('Invalid release artifact '+name)
print(out,manifest['platform'],manifest['arch'],len(manifest['sha256']),'files')
