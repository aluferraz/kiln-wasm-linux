#!/usr/bin/env python3
"""Publish a sector-aligned disk as an indexed, sparse Kiln image.

Ship index.bin via a trusted channel or pin its indexSha256. The chunks
directory can be populated separately and reused across image revisions.
Publishing replaces only the index and retains chunks for existing readers.
For index-only releases, publish with --shared-store PATH and set
KILN_CHUNK_STORE to the same chunk directory on the host.

"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import struct
import tempfile
import zlib

BLOCK = 65536
MAX_BYTES = 1 << 39  # Matches the reader's 512 GiB limit.
HOLE = bytes(32)


def publish(source, directory, compress=False, shared_store=None):
    directory.mkdir(parents=True, exist_ok=True)
    chunks = shared_store if shared_store is not None else directory / "chunks"
    chunks.mkdir(parents=True, exist_ok=True)
    seen = {}
    stored = added = holes = compressed = 0
    full = hashlib.sha256()
    index = bytearray(b"KILNIMG2" if compress else b"KILNIMG1")
    with source.open("rb") as image:
        length = os.fstat(image.fileno()).st_size
        if not length or length % 512:
            raise ValueError("expected a nonempty image with whole 512-byte sectors")
        if length > MAX_BYTES:
            raise ValueError("image exceeds 512 GiB")
        index.extend(struct.pack("<Q", length))
        while True:
            data = image.read(BLOCK)
            if not data:
                break
            full.update(data)
            if data == bytes(len(data)):
                holes += 1
                index.extend(HOLE)
                if compress:
                    index.append(0)
                continue
            digest = hashlib.sha256(data).digest()
            index.extend(digest)
            if digest in seen:
                if compress:
                    index.append(seen[digest])
                continue
            encoded = zlib.compress(data) if compress else data
            use_zlib = len(encoded) < len(data)
            seen[digest] = use_zlib
            if compress:
                index.append(use_zlib)
            if use_zlib:
                compressed += 1
                data = encoded
            stored += len(data)
            key = digest.hex()
            target = chunks / key[:2] / (key[2:] + (".z" if use_zlib else ""))
            if replace_if_changed(target, data):
                added += len(data)
        if image.tell() != length:
            raise ValueError("image size changed while chunking")
    replace_if_changed(directory / "index.bin", index)
    return dict(imageBytes=length, imageSha256=full.hexdigest(),
                indexBytes=len(index), indexSha256=hashlib.sha256(index).hexdigest(),
                blockBytes=BLOCK, uniqueChunks=len(seen), holes=holes,
                compressedChunks=compressed, storedBytes=stored, addedBytes=added)


def replace_if_changed(path, data):
    if path.is_file() and path.stat().st_size == len(data) and path.read_bytes() == data:
        return False
    path.parent.mkdir(exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.close()
            os.replace(tmp.name, path)
            return True
        finally:
            Path(tmp.name).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--compress", action="store_true",
                        help="use KILNIMG2 and store smaller zlib chunks when possible")
    parser.add_argument("--shared-store", type=Path,
                        help="place blobs in a shared KILN_CHUNK_STORE directory")
    args = parser.parse_args()
    print(json.dumps(publish(args.image, args.directory, args.compress, args.shared_store), indent=2))
