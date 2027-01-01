//! Read-only Kiln images. The trusted index pins SHA-256 for each 64 KiB
//! block, with an all-zero digest denoting a hole. Keep the index in memory
//! so replacing it on disk cannot change a running guest's view.
//! KILNIMG2 appends a byte per digest (0 raw, 1 zlib). Only compressed
//! chunks have a .z suffix, so both versions can share the same directory.
use flate2::{Decompress, FlushDecompress, Status};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs::File,
    io::{self, Error, ErrorKind, Read},
    path::PathBuf,
    sync::Mutex,
};

const BLOCK: usize = 65536;
const HEADER: usize = 16;
const HASH: usize = 32;

pub struct Image {
    chunks: PathBuf,
    len: u64,
    index: Vec<u8>,
    stride: usize,
    index_sha256: String,
    cache_limit: usize,
    cache: Mutex<Cache>,
}

#[derive(Default)]
struct Cache {
    entries: VecDeque<([u8; HASH], Vec<u8>)>,
    requested: u64,
    loaded: u64,
    encoded: u64,
    misses: u64,
    hits: u64,
    holes: u64,
    errors: u64,
}

fn invalid(message: &str) -> Error {
    Error::new(ErrorKind::InvalidData, message)
}

fn setting(key: &str) -> io::Result<Option<String>> {
    std::env::var_os(key)
        .map(|value| {
            value
                .into_string()
                .map_err(|_| invalid("expected UTF-8 for Kiln image setting"))
        })
        .transpose()
}

// A single digest pins the only indexed disk. For multiple indexed disks
// use a JSON object mapping each exact disk directory argument to its digest.
fn verify_index(path: &str, pins: &str, actual: &str) -> io::Result<()> {
    let map: Value;
    let expected = if pins.trim_start().starts_with('{') {
        map = serde_json::from_str(pins)?;
        map.get(path)
            .and_then(Value::as_str)
            .ok_or_else(|| invalid("missing KILN_INDEX_SHA256 pin"))?
    } else {
        pins
    };
    if !expected.eq_ignore_ascii_case(actual) {
        return Err(invalid("Kiln index SHA-256 mismatch"));
    }
    Ok(())
}

impl Image {
    pub fn open(path: &str) -> io::Result<Self> {
        let store = std::env::var_os("KILN_CHUNK_STORE").map(PathBuf::from);
        let cache = setting("KILN_CHUNK_CACHE_MIB")?;
        let pins = setting("KILN_INDEX_SHA256")?;
        Self::configured(path, store, cache.as_deref(), pins.as_deref())
    }

    fn configured(
        path: &str,
        store: Option<PathBuf>,
        cache: Option<&str>,
        pins: Option<&str>,
    ) -> io::Result<Self> {
        let mib = cache
            .unwrap_or("2")
            .parse::<usize>()
            .ok()
            .filter(|n| *n <= 64)
            .ok_or_else(|| invalid("expected KILN_CHUNK_CACHE_MIB between 0 and 64"))?;
        if store.as_ref().is_some_and(|dir| dir.as_os_str().is_empty()) {
            return Err(invalid("empty KILN_CHUNK_STORE"));
        }
        let dir = PathBuf::from(path);
        let mut file = File::open(dir.join("index.bin"))?;
        let mut header = [0; HEADER];
        file.read_exact(&mut header)?;
        let len = u64::from_le_bytes(header[8..].try_into().unwrap());
        let stride = match &header[..8] {
            b"KILNIMG1" => HASH,
            b"KILNIMG2" => HASH + 1,
            _ => return Err(invalid("unknown Kiln image version")),
        };
        // Limit the in-memory index to 264 MiB plus header.
        let size = HEADER as u64 + len.div_ceil(BLOCK as u64) * stride as u64;
        if len == 0 || !len.is_multiple_of(512) || size != file.metadata()?.len() || len > 1 << 39 {
            return Err(invalid("invalid Kiln image header or index size"));
        }
        let mut index = vec![0; size as usize];
        index[..HEADER].copy_from_slice(&header);
        file.read_exact(&mut index[HEADER..])?;
        if stride > HASH
            && index[HEADER..]
                .chunks_exact(stride)
                .any(|entry| entry[HASH] > 1 || (entry[HASH] == 1 && entry[..HASH] == [0; HASH]))
        {
            return Err(invalid("invalid Kiln chunk encoding"));
        }
        let index_sha256 = format!("{:x}", Sha256::digest(&index));
        if let Some(pins) = pins {
            verify_index(path, pins, &index_sha256)?;
        }
        Ok(Self {
            stride,
            chunks: store.unwrap_or_else(|| dir.join("chunks")),
            len,
            cache_limit: mib * 1024 * 1024 / BLOCK,
            index_sha256,
            index,
            cache: Mutex::default(),
        })
    }

    pub fn len(&self) -> u64 {
        self.len
    }

    fn load(&self, hash: &[u8; HASH], size: usize, compressed: bool) -> io::Result<(Vec<u8>, u64)> {
        let mut key = hash.iter().fold(String::with_capacity(64), |mut key, b| {
            use std::fmt::Write;
            write!(key, "{b:02x}").unwrap();
            key
        });
        if compressed {
            key.push_str(".z");
        }
        let mut file = File::open(self.chunks.join(&key[..2]).join(&key[2..]))?;
        let meta = file.metadata()?;
        let encoded = meta.len();
        if !meta.is_file()
            || if compressed {
                encoded == 0 || encoded >= size as u64
            } else {
                encoded != size as u64
            }
        {
            return Err(invalid("invalid Kiln chunk size or file type"));
        }
        let mut bytes = vec![0; size];
        if compressed {
            // Fixed output buffer bounds expansion. Reject truncated streams,
            // trailing input, and output lengths inconsistent with the index.
            let mut input = vec![0; encoded as usize];
            file.read_exact(&mut input)?;
            let mut decoder = Decompress::new(true);
            let status = decoder
                .decompress(&input, &mut bytes, FlushDecompress::Finish)
                .map_err(|_| invalid("invalid Kiln zlib chunk"))?;
            if status != Status::StreamEnd
                || decoder.total_in() != encoded
                || decoder.total_out() != size as u64
            {
                return Err(invalid("invalid Kiln zlib chunk length"));
            }
        } else {
            file.read_exact(&mut bytes)?;
        }
        if Sha256::digest(&bytes)[..] != hash[..] {
            return Err(invalid("Kiln chunk SHA-256 mismatch"));
        }
        Ok((bytes, encoded))
    }

    pub fn read_exact_at(&self, mut buf: &mut [u8], mut offset: u64) -> io::Result<()> {
        if offset > self.len || buf.len() as u64 > self.len - offset {
            return Err(ErrorKind::UnexpectedEof.into());
        }
        let mut cache = self.cache.lock().unwrap();
        cache.requested += buf.len() as u64;
        while !buf.is_empty() {
            let block = offset / BLOCK as u64;
            let base = block * BLOCK as u64;
            let size = (self.len - base).min(BLOCK as u64) as usize;
            let start = (offset - base) as usize;
            let n = buf.len().min(size - start);
            let pos = HEADER + block as usize * self.stride;
            let hash: &[u8; HASH] = self.index[pos..pos + HASH].try_into().unwrap();
            if hash == &[0; HASH] {
                buf[..n].fill(0);
                cache.holes += 1;
            } else {
                // Include length so a cached full block never substitutes
                // for a malformed last (short) block with the same digest.
                if let Some(i) = cache
                    .entries
                    .iter()
                    .position(|(h, b)| h == hash && b.len() == size)
                {
                    let entry = cache.entries.remove(i).unwrap();
                    buf[..n].copy_from_slice(&entry.1[start..start + n]);
                    cache.entries.push_front(entry);
                    cache.hits += 1;
                } else {
                    let compressed = self.stride > HASH && self.index[pos + HASH] == 1;
                    let (bytes, encoded) = self
                        .load(hash, size, compressed)
                        .inspect_err(|_| cache.errors += 1)?;
                    cache.encoded += encoded;
                    cache.loaded += size as u64;
                    cache.misses += 1;
                    buf[..n].copy_from_slice(&bytes[start..start + n]);
                    if self.cache_limit > 0 {
                        if cache.entries.len() == self.cache_limit {
                            cache.entries.pop_back();
                        }
                        cache.entries.push_front((*hash, bytes));
                    }
                }
            }
            buf = &mut buf[n..];
            offset += n as u64;
        }
        Ok(())
    }

    pub fn stats(&self) -> Value {
        let cache = self.cache.lock().unwrap();
        json!({
            "imageBytes": self.len,
            "indexSha256": self.index_sha256,
            "requestedBytes": cache.requested,
            "loadedBytes": cache.loaded,
            "encodedBytes": cache.encoded,
            "loadedChunks": cache.misses,
            "cacheHits": cache.hits,
            "holes": cache.holes,
            "residentChunks": cache.entries.len(),
            "cacheLimitChunks": self.cache_limit,
            "errors": cache.errors,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, process::Command};

    fn publish_image(
        source: &std::path::Path,
        dir: &std::path::Path,
        compress: bool,
        shared: Option<&std::path::Path>,
    ) -> io::Result<Value> {
        let mut cmd = Command::new("python3");
        cmd.arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../userspace/nix/chunk.py"
        ));
        if compress {
            cmd.arg("--compress");
        }
        if let Some(store) = shared {
            cmd.arg("--shared-store").arg(store);
        }
        let out = cmd.arg(source).arg(dir).output()?;
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        Ok(serde_json::from_slice(&out.stdout)?)
    }

    #[test]
    fn shared_releases_reuse_blobs_and_pin_indices() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("kiln-shared-{}", std::process::id()));
        fs::create_dir(&root)?;
        let store = root.join("blobs");
        let source = root.join("source");
        let first = root.join("first");
        let second = root.join("second");
        let mut data = vec![53; BLOCK];
        fs::write(&source, &data)?;
        let initial = publish_image(&source, &first, true, Some(&store))?;
        let hash = format!("{:x}", Sha256::digest(&data));
        let chunk = store.join(&hash[..2]).join(&hash[2..]).with_extension("z");
        let modified = fs::metadata(&chunk)?.modified()?;
        data.resize(2 * BLOCK, 53);
        fs::write(&source, &data)?;
        let next = publish_image(&source, &second, true, Some(&store))?;
        assert_ne!(next["indexSha256"], initial["indexSha256"]);
        assert_eq!(next["addedBytes"], 0);
        assert_eq!(fs::metadata(chunk)?.modified()?, modified);
        assert_eq!(fs::read_dir(&first)?.count(), 1);
        assert_eq!(fs::read_dir(&second)?.count(), 1);
        let path = second.to_str().unwrap();
        let pins = json!({(path):next["indexSha256"]}).to_string();
        let open = |cache, pins| Image::configured(path, Some(store.clone()), cache, pins);
        assert!(open(None, initial["indexSha256"].as_str()).is_err());
        assert!(open(None, Some("{}")).is_err());
        assert!(open(Some("65"), None).is_err());
        assert!(open(Some("-1"), None).is_err());
        assert_eq!(open(None, Some(&pins))?.stats()["cacheLimitChunks"], 32);
        assert_eq!(open(Some("64"), None)?.stats()["cacheLimitChunks"], 1024);
        for (mib, loads, resident) in [("0", 2, 0), ("1", 1, 1)] {
            let image = open(Some(mib), next["indexSha256"].as_str())?;
            let mut buf = vec![0; 2 * BLOCK];
            image.read_exact_at(&mut buf, 0)?;
            assert_eq!(buf, data);
            assert_eq!(image.stats()["loadedChunks"], loads);
            assert_eq!(image.stats()["residentChunks"], resident);
        }
        fs::remove_dir_all(root)
    }

    #[test]
    fn compressed_image_validates_stream_and_raw_digest() -> io::Result<()> {
        use flate2::{Compression, write::ZlibEncoder};
        use std::io::Write;
        let root = std::env::temp_dir().join(format!("kiln-zlib-{}", std::process::id()));
        fs::create_dir(&root)?;
        let source = root.join("test.img");
        let dir = root.join("layer");
        let mut data = vec![0u8; 3 * BLOCK];
        data[..BLOCK].fill(17);
        data[2 * BLOCK..].fill(17);
        // Incompressible short final block exercises mixed encodings.
        for n in 0u8..16 {
            data.extend(Sha256::digest([n]));
        }
        fs::write(&source, &data)?;
        let stats = publish_image(&source, &dir, true, None)?;
        assert_eq!(stats["compressedChunks"], 1);
        assert_eq!(stats["uniqueChunks"], 2);
        let open = || Image::configured(dir.to_str().unwrap(), None, None, None);
        let image = open()?;
        let mut buf = vec![1; data.len()];
        image.read_exact_at(&mut buf, 0)?;
        assert_eq!(buf, data);
        assert_eq!(image.stats()["encodedBytes"], stats["storedBytes"]);
        assert_eq!(image.stats()["loadedBytes"], BLOCK + 512);
        assert_eq!(image.stats()["cacheHits"], 1);
        let digest = format!("{:x}", Sha256::digest(&data[..BLOCK]));
        let chunk = dir
            .join("chunks")
            .join(&digest[..2])
            .join(&digest[2..])
            .with_extension("z");
        let mut encoded = fs::read(&chunk)?;
        encoded.push(0);
        fs::write(&chunk, &encoded)?;
        assert!(open()?.read_exact_at(&mut buf[..1], 0).is_err());
        fs::write(&chunk, &encoded[..encoded.len() - 2])?;
        assert!(open()?.read_exact_at(&mut buf[..1], 0).is_err());
        for len in [BLOCK - 1, BLOCK, BLOCK + 1] {
            let mut stream = ZlibEncoder::new(Vec::new(), Compression::default());
            stream.write_all(&vec![42; len])?;
            fs::write(&chunk, stream.finish()?)?;
            assert!(open()?.read_exact_at(&mut buf[..1], 0).is_err());
        }
        let index_path = dir.join("index.bin");
        let mut index = fs::read(&index_path)?;
        index[HEADER + HASH] = 2;
        fs::write(index_path, index)?;
        assert!(open().is_err());
        fs::remove_dir_all(root)
    }

    #[test]
    fn published_image_reads_only_requested_chunks() -> io::Result<()> {
        let root = std::env::temp_dir().join(format!("kiln-lazy-{}", std::process::id()));
        fs::create_dir(&root)?;
        let source = root.join("test.img");
        let dir = root.join("layer");
        let mut data = vec![0u8; 3 * BLOCK + 512];
        data[..BLOCK].fill(17);
        data[2 * BLOCK..3 * BLOCK].fill(17);
        data[3 * BLOCK..].fill(23);
        fs::write(&source, &data)?;
        let publish = || publish_image(&source, &dir, false, None);
        let stats = publish()?;
        assert_eq!(stats["uniqueChunks"], 2);
        assert_eq!(stats["addedBytes"], BLOCK + 512);
        assert_eq!(stats["holes"], 1);
        assert_eq!(publish()?["addedBytes"], 0);

        // No tail chunk on disk at open. It must not be touched until requested.
        let digest = format!("{:x}", Sha256::digest(&data[3 * BLOCK..]));
        let tail = dir.join("chunks").join(&digest[..2]).join(&digest[2..]);
        fs::remove_file(&tail)?;
        let image = Image::configured(dir.to_str().unwrap(), None, None, None)?;
        assert_eq!(image.stats()["loadedBytes"], 0);
        assert_eq!(image.stats()["indexSha256"], stats["indexSha256"]);
        let mut buf = vec![1; BLOCK + 1024];
        image.read_exact_at(&mut buf, (BLOCK - 512) as u64)?;
        assert_eq!(buf, data[BLOCK - 512..2 * BLOCK + 512]);
        assert_eq!(image.stats()["loadedBytes"], BLOCK);
        assert_eq!(image.stats()["cacheHits"], 1);
        let read_tail = || image.read_exact_at(&mut [0; 512], 3 * BLOCK as u64);
        assert_eq!(read_tail().unwrap_err().kind(), ErrorKind::NotFound);
        fs::write(&tail, [1; 512])?;
        assert_eq!(read_tail().unwrap_err().kind(), ErrorKind::InvalidData);
        fs::write(&tail, [23; 513])?;
        assert_eq!(read_tail().unwrap_err().kind(), ErrorKind::InvalidData);
        assert_eq!(image.stats()["errors"], 3);
        assert_eq!(publish()?["addedBytes"], 512);
        buf.resize(data.len(), 0);
        image.read_exact_at(&mut buf, 0)?;
        assert_eq!(buf, data);
        assert!(image.read_exact_at(&mut buf, 1).is_err());
        assert!(image.read_exact_at(&mut buf, u64::MAX).is_err());

        // A sparse image over 4 GiB wide, without creating gigabytes of fixture data.
        let index_path = dir.join("index.bin");
        let mut index = fs::read(&index_path)?;
        let len = (1u64 << 32) + 512;
        index[8..16].copy_from_slice(&len.to_le_bytes());
        let tail_hash = index.split_off(HEADER + 3 * HASH);
        index.resize(HEADER + 65536 * HASH, 0);
        index.extend(tail_hash);
        fs::write(&index_path, &index)?;
        let large = Image::configured(dir.to_str().unwrap(), None, None, None)?;
        assert_eq!(large.len(), len);
        large.read_exact_at(&mut buf[..1024], len - 1024)?;
        assert_eq!(&buf[..512], &[0; 512]);
        assert_eq!(&buf[512..1024], &[23; 512]);
        assert_eq!(large.stats()["loadedBytes"], 512);
        fs::write(&index_path, &index[..index.len() - 1])?;
        assert!(Image::configured(dir.to_str().unwrap(), None, None, None).is_err());
        fs::remove_dir_all(root)
    }
}
