//! Local Unix socket transport for guest X11 input and scanout clients
//! and host-initiated sessions to the guest supervisor on port 4279.
use super::*;
use packed::{Queue, Segment};
use std::{
    collections::{HashMap, VecDeque},
    net::Shutdown,
    os::unix::net::UnixStream,
};
pub const FEATURES: u64 = (1 << 32) | (1 << 34);
pub const CONFIG: [u8; 8] = 3u64.to_le_bytes();
const SESSION: u32 = 4279;
const INPUT: u32 = 4290;
const DISPLAY: u32 = 4291;
const CREDIT: u32 = 256 * 1024;
const HEADER: usize = 44;
const REQUEST: u16 = 1;
const RESPONSE: u16 = 2;
const RST: u16 = 3;
const RW: u16 = 5;
const CREDIT_UPDATE: u16 = 6;
const CREDIT_REQUEST: u16 = 7;

pub enum Input {
    Accept(UnixStream, mpsc::Sender<()>),
    Data(Chunk),
}
pub struct Chunk {
    local: u32,
    generation: u64,
    data: Vec<u8>,
    done: mpsc::Sender<()>,
}
struct Connection {
    generation: u64,
    pending: Option<Chunk>,
    connected: bool,
    port: u32,
    stream: UnixStream,
    forwarded: u32,
    sent: u32,
    available: u32,
}
impl Drop for Connection {
    fn drop(&mut self) {
        let _ = self.stream.shutdown(Shutdown::Both);
    }
}
#[derive(Default)]
pub struct Device {
    pub queues: [Option<Queue>; 3],
    connections: HashMap<u32, Connection>,
    generation: u64,
    rx: VecDeque<Vec<u8>>,
}
pub fn device<'a>(c: &'a C, d: u32) -> Option<&'a Mutex<Device>> {
    let b = &c.data().machine.boot;
    b.vsock.as_ref().filter(|_| d as usize == b.disks.len() + 1)
}
fn packet(local: u32, peer: u32, op: u16, forwarded: u32, data: &[u8]) -> Vec<u8> {
    let mut p = Vec::with_capacity(HEADER + data.len());
    p.extend(2u64.to_le_bytes());
    p.extend(CONFIG);
    p.extend(local.to_le_bytes());
    p.extend(peer.to_le_bytes());
    p.extend((data.len() as u32).to_le_bytes());
    p.extend(1u16.to_le_bytes());
    p.extend(op.to_le_bytes());
    p.extend(0u32.to_le_bytes());
    p.extend(CREDIT.to_le_bytes());
    p.extend(forwarded.to_le_bytes());
    p.extend(data);
    p
}
fn read_input(local: u32, mut stream: UnixStream, tx: mpsc::Sender<Event>, generation: u64) {
    // At most one outstanding read. The guest's advertised credit window
    // gates the next read even if the host UI floods motion events.
    // Leave space for the header in Linux's RX buffer.
    let mut buf = [0u8; 2048];
    loop {
        let n = match stream.read(&mut buf) {
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            result => result.unwrap_or_default(),
        };
        let (done, wait) = mpsc::channel();
        if tx
            .send(Event::Vsock(Input::Data(Chunk {
                local,
                generation,
                data: buf[..n].to_vec(),
                done,
            })))
            .is_err()
            || n == 0
            || wait.recv().is_err()
        {
            break;
        }
    }
}
impl Device {
    pub fn configured() -> Option<Mutex<Self>> {
        [
            "KILN_INPUT_SOCKET",
            "KILN_DISPLAY_SOCKET",
            "KILN_SESSIONS_SOCKET",
        ]
        .iter()
        .any(|v| std::env::var_os(v).is_some())
        .then(Mutex::default)
    }
    pub fn reset(&mut self) {
        let generation = self.generation.wrapping_add(1);
        *self = Self {
            generation,
            ..Self::default()
        }
    }
    fn add(
        &mut self,
        local: u32,
        peer: u32,
        available: u32,
        stream: UnixStream,
        tx: &mpsc::Sender<Event>,
    ) -> std::io::Result<()> {
        stream.set_write_timeout(Some(Duration::from_secs(1)))?;
        self.generation = self.generation.wrapping_add(1);
        let generation = self.generation;
        if local != DISPLAY {
            let stream = stream.try_clone()?;
            let tx = tx.clone();
            thread::Builder::new()
                .name("kiln-vsock".into())
                .spawn(move || read_input(local, stream, tx, generation))?;
        }
        self.connections.insert(
            local,
            Connection {
                port: peer,
                stream,
                forwarded: 0,
                sent: 0,
                available,
                generation,
                pending: None,
                connected: local == INPUT || local == DISPLAY,
            },
        );
        Ok(())
    }
    fn accept(&mut self, stream: UnixStream, tx: &mpsc::Sender<Event>) {
        // Keep one independent reader per session, bounded across the VM.
        if self.connections.len() >= 128 {
            return;
        }
        let mut local = (1 << 30) | (self.generation as u32 & 0x3fff_ffff);
        while self.connections.contains_key(&local) {
            local += 1;
        }
        if self.add(local, SESSION, 0, stream, tx).is_ok() {
            self.rx.push_back(packet(local, SESSION, REQUEST, 0, &[]));
        }
    }
    fn connect(
        &mut self,
        local: u32,
        peer: u32,
        available: u32,
        tx: &mpsc::Sender<Event>,
    ) -> std::io::Result<()> {
        let var = if local == INPUT {
            "KILN_INPUT_SOCKET"
        } else {
            "KILN_DISPLAY_SOCKET"
        };
        let path = std::env::var_os(var).ok_or(std::io::ErrorKind::NotFound)?;
        self.add(local, peer, available, UnixStream::connect(path)?, tx)
    }
    fn request(&mut self, m: &Machine, chain: &[Segment]) -> Result<u32> {
        let mut bytes = Vec::new();
        for s in chain {
            ensure!(
                !s.writable && bytes.len() + s.len as usize <= HEADER + 65536,
                "invalid vsock transmit buffer"
            );
            bytes.extend(m.memory.read(s.addr, s.len)?);
        }
        ensure!(bytes.len() >= HEADER, "short vsock header");
        let field =
            |offset: usize| u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap());
        ensure!(
            bytes[..8] == CONFIG
                && bytes[8..16] == 2u64.to_le_bytes()
                && field(24) as usize == bytes.len() - HEADER,
            "invalid vsock header"
        );
        let peer = field(16);
        let local = field(20);
        let op = u16::from_le_bytes(bytes[30..32].try_into().unwrap());
        let data = &bytes[HEADER..];
        let available = field(36);
        let peer_fwd = field(40);
        let valid = bytes[28..30] == 1u16.to_le_bytes();
        let reset = || packet(local, peer, RST, 0, &[]);
        if op == REQUEST {
            if valid
                && matches!(local, INPUT | DISPLAY)
                && !self.connections.contains_key(&local)
                && self.connect(local, peer, available, &m.tx).is_ok()
            {
                self.rx.push_back(packet(local, peer, RESPONSE, 0, &[]));
            } else {
                self.rx.push_back(reset())
            }
            return Ok(0);
        }
        let Some(conn) = self
            .connections
            .get_mut(&local)
            .filter(|c| valid && c.port == peer)
        else {
            if op != RST {
                self.rx.push_back(reset())
            }
            return Ok(0);
        };
        conn.available = available.saturating_sub(conn.sent.wrapping_sub(peer_fwd));
        match op {
            RESPONSE if !conn.connected => {
                conn.connected = true;
            }
            CREDIT_UPDATE => {}
            CREDIT_REQUEST => {
                self.rx
                    .push_back(packet(local, peer, CREDIT_UPDATE, conn.forwarded, &[]))
            }
            RW if conn.connected && local != INPUT && conn.stream.write_all(data).is_ok() => {
                let prev = conn.forwarded;
                conn.forwarded = prev.wrapping_add(data.len() as u32);
                if prev / (CREDIT / 4) != conn.forwarded / (CREDIT / 4) {
                    self.rx
                        .push_back(packet(local, peer, CREDIT_UPDATE, conn.forwarded, &[]))
                }
            }
            _ => {
                if op != RST {
                    self.rx.push_back(reset())
                }
                self.connections.remove(&local);
            }
        }
        Ok(0)
    }
    fn deliver_input(&mut self) {
        self.connections.retain(|&local, conn| {
            let Some(event) = &mut conn.pending else {
                return true;
            };
            if !conn.connected {
                return true;
            }
            if event.data.is_empty() {
                self.rx
                    .push_back(packet(local, conn.port, RST, conn.forwarded, &[]));
                return false;
            }
            let n = event.data.len().min(conn.available as usize);
            if n == 0 {
                return true;
            }
            self.rx.push_back(packet(
                local,
                conn.port,
                RW,
                conn.forwarded,
                &event.data[..n],
            ));
            conn.sent = conn.sent.wrapping_add(n as u32);
            conn.available -= n as u32;
            event.data.drain(..n);
            if event.data.is_empty() {
                let _ = event.done.send(());
                conn.pending = None;
            }
            true
        });
    }
    fn run(&mut self, m: &Machine) -> Result<[Option<u32>; 2]> {
        let mut tx = None;
        if let Some(mut q) = self.queues[1].take() {
            tx = q.pump(&m.memory, usize::MAX, |chain| self.request(m, chain))?;
            self.queues[1] = Some(q);
        }
        self.deliver_input();
        ensure!(self.rx.len() <= 4096, "excessive pending vsock replies");
        let mut rx = None;
        if let Some(q) = &mut self.queues[0] {
            rx = q.pump(&m.memory, self.rx.len(), |chain| {
                let data = self.rx.pop_front().unwrap();
                let mut rest = &data[..];
                for s in chain {
                    ensure!(s.writable, "invalid vsock receive descriptor");
                    let n = rest.len().min(s.len as usize);
                    m.memory.write(s.addr, &rest[..n])?;
                    rest = &rest[n..];
                    if rest.is_empty() {
                        break;
                    }
                }
                ensure!(rest.is_empty(), "short vsock receive buffer");
                Ok(data.len() as u32)
            })?;
        }
        Ok([tx, rx])
    }
}
pub fn pump(mut ctx: impl AsContextMut<Data = State>) -> Result<()> {
    let mut c = ctx.as_context_mut();
    let m = &c.data().machine;
    let irqs = m.boot.vsock.as_ref().unwrap().lock().unwrap().run(m)?;
    for id in irqs.into_iter().flatten() {
        irq(&mut c, id)?
    }
    Ok(())
}
pub fn handle(s: &mut Store<State>, input: Input) -> Result<()> {
    {
        let mut dev = s
            .data()
            .machine
            .boot
            .vsock
            .as_ref()
            .unwrap()
            .lock()
            .unwrap();
        match input {
            Input::Accept(stream, ack) => {
                dev.accept(stream, &s.data().machine.tx);
                let _ = ack.send(());
            }
            Input::Data(chunk) => {
                if let Some(conn) = dev
                    .connections
                    .get_mut(&chunk.local)
                    .filter(|c| c.generation == chunk.generation)
                {
                    conn.pending = Some(chunk);
                } else {
                    return Ok(());
                }
            }
        }
    }
    pump(s)
}

pub struct Listener(std::path::PathBuf);
impl Drop for Listener {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
pub fn listen(tx: &mpsc::Sender<Event>) -> Result<Option<Listener>> {
    use std::os::unix::{fs::PermissionsExt, net::UnixListener};
    let Some(path) = std::env::var_os("KILN_SESSIONS_SOCKET") else {
        return Ok(None);
    };
    let path = std::path::PathBuf::from(path);
    let listener = UnixListener::bind(&path)?;
    let guard = Listener(path);
    std::fs::set_permissions(&guard.0, std::fs::Permissions::from_mode(0o600))?;
    let tx = tx.clone();
    thread::Builder::new()
        .name("kiln-sessions".into())
        .spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { break };
                let (ack, wait) = mpsc::channel();
                if tx.send(Event::Vsock(Input::Accept(stream, ack))).is_err()
                    || wait.recv().is_err()
                {
                    break;
                }
            }
        })?;
    Ok(Some(guard))
}
