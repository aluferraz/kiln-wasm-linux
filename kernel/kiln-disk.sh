#!/bin/sh
# Kiln browser template only. The downloadable backup remains a raw ext4 disk.
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
out=$(mktemp build/kiln-data.img.gz.XXXXXX)
trap 'rm -f "$out"' EXIT
docker run --rm -i alpine:3.22 sh -eu >"$out" <<'BUILD'
apk add -q e2fsprogs python3 >&2
truncate -s 1G data.img
mkfs.ext4 -q -F -m 0 -b 4096 -E lazy_itable_init=0,lazy_journal_init=0 data.img
e2fsck -fn data.img >&2
# Only populated 16 KiB pages cross the network or the gzip decoder.
python3 - <<'PY'
import gzip,struct,sys
page=16384
zero=bytes(page)
records=[]
with open("data.img","rb") as fs:
    for offset in range(0,1<<30,page):
        data=fs.read(page)
        assert len(data)==page
        if data!=zero:
            records.append(struct.pack("<I",offset)+data)
assert 0<len(records)<=512, "unexpected template size"
with gzip.GzipFile(fileobj=sys.stdout.buffer,mode='wb',mtime=0) as out:
    out.write(struct.pack("<8sIII",b"KILNPG01",1<<30,page,len(records)))
    out.writelines(records)
print("Kiln disk template:",len(records),"nonzero pages",file=sys.stderr)
PY
BUILD
chmod 644 "$out"
mv "$out" build/kiln-data.img.gz
