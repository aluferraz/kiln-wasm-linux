use super::*;
use wasmparser::{Parser, Payload};

pub struct Boot {
    pub vsock: Option<Mutex<vsock::Device>>,
    pub disks: Vec<disk::Disk>,
    pub tree: Vec<u8>,
    pub root: Vec<u8>,
    pub initrd: Vec<u8>,
}

#[derive(Default)]
struct Fdt {
    data: Vec<u8>,
    strings: Vec<u8>,
}
impl Fdt {
    fn word(&mut self, v: u32) {
        self.data.extend(v.to_be_bytes());
    }
    fn bytes(&mut self, v: &[u8]) {
        self.data.extend(v);
        self.data.resize(self.data.len().next_multiple_of(4), 0)
    }
    fn node(&mut self, name: &str) {
        self.word(1);
        self.bytes(format!("{name}\0").as_bytes());
    }
    fn end(&mut self) {
        self.word(2)
    }
    fn prop(&mut self, name: &str, v: &[u8]) {
        self.word(3);
        self.word(v.len() as u32);
        self.word(self.strings.len() as u32);
        self.strings.extend(name.as_bytes());
        self.strings.push(0);
        self.bytes(v)
    }
    fn cell(&mut self, name: &str, x: u32) {
        self.prop(name, &x.to_be_bytes())
    }
    fn finish(mut self) -> Vec<u8> {
        self.word(9);
        let s = self.strings.len() as u32;
        let n = self.data.len() as u32;
        let mut result: Vec<u8> = [
            0xd00dfeed,
            56 + n + s,
            56,
            56 + n,
            40,
            17,
            16,
            0,
            s,
            n,
            0,
            0,
            0,
            0,
        ]
        .into_iter()
        .flat_map(u32::to_be_bytes)
        .collect();
        result.extend(self.data);
        result.extend(self.strings);
        result
    }
}

pub const FEATURES: u64 = (1 << 32) | (1 << 34) | 1;
pub const SIZE: [u8; 4] = [80, 0, 24, 0];
impl Boot {
    pub fn new(
        raw: &[u8],
        mut initrd: Vec<u8>,
        pages: u32,
        disks: Vec<disk::Disk>,
        mut cmdline: String,
        defer_seed: bool,
    ) -> Result<Self> {
        let mut sections = None;
        let mut root = None;
        for item in Parser::new(0).parse_all(raw) {
            if let Payload::CustomSection(section) = item? {
                match section.name() {
                    ".linux.sections" => {
                        sections = Some(serde_json::from_slice::<
                            serde_json::Map<String, serde_json::Value>,
                        >(section.data())?)
                    }
                    ".linux.initramfs" => root = Some(section.data().to_vec()),
                    _ => (),
                }
            }
        }
        initrd.resize(initrd.len().next_multiple_of(4), 0);
        let mut t = Fdt::default();
        t.node("");
        t.cell("#address-cells", 1);
        t.cell("#size-cells", 1);
        t.node("chosen");
        if !defer_seed {
            let mut seed = [0; 64];
            std::fs::File::open("/dev/urandom")?.read_exact(&mut seed)?;
            t.prop("rng-seed", &seed);
        }
        cmdline.push('\0');
        t.prop("bootargs", cmdline.as_bytes());
        t.cell("ncpus", 1);
        t.node("sections");
        for (key, value) in sections.ok_or_else(|| format_err!("missing sections"))? {
            let pair: [u32; 2] = serde_json::from_value(value)?;
            t.prop(
                &key,
                &pair
                    .into_iter()
                    .flat_map(u32::to_be_bytes)
                    .collect::<Vec<_>>(),
            )
        }
        t.end();
        t.end();
        t.node("aliases");
        t.end();
        t.node("memory");
        t.prop("device_type", b"memory\0");
        t.prop("reg", &((pages as u64) * 65536).to_be_bytes());
        t.end();
        t.node("reserved-memory");
        t.cell("#address-cells", 1);
        t.cell("#size-cells", 1);
        t.prop("ranges", &[]);
        t.end();
        t.node("virtio0");
        t.prop("compatible", b"virtio,wasm\0");
        t.cell("host-id", 0);
        t.cell("virtio-device-id", 3);
        t.prop("features", &FEATURES.to_be_bytes());
        t.prop("config", &SIZE);
        t.end();
        for (i, disk) in disks.iter().enumerate() {
            let id = (i + 1) as u32;
            t.node(&format!("virtio{id}"));
            t.prop("compatible", b"virtio,wasm\0");
            t.cell("host-id", id);
            t.cell("virtio-device-id", 2);
            t.prop("features", &disk.features().to_be_bytes());
            t.prop("config", &disk.config);
            t.end();
        }
        let vsock = vsock::Device::configured();
        if vsock.is_some() {
            let id = disks.len() as u32 + 1;
            t.node(&format!("virtio{id}"));
            t.prop("compatible", b"virtio,wasm\0");
            t.cell("host-id", id);
            t.cell("virtio-device-id", 19);
            t.prop("features", &vsock::FEATURES.to_be_bytes());
            t.prop("config", &vsock::CONFIG);
            t.end();
        }
        t.end();
        Ok(Self {
            vsock,
            disks,
            tree: t.finish(),
            root: root.ok_or_else(|| format_err!("missing initramfs"))?,
            initrd,
        })
    }
}
