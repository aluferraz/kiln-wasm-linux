use crate::desktop::Desktop;
use bytes::Bytes;
use std::{
    ffi::c_void,
    fs, io,
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering::*},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixListener,
    sync::{Notify, mpsc},
};
use webrtc::{
    media::Sample, rtp_transceiver::rtp_codec::RTCRtpCodecCapability,
    track::track_local::track_local_static_sample::TrackLocalStaticSample,
};

const WIDTH: usize = 1024;
const HEIGHT: usize = 640;
unsafe extern "C" {
    fn kiln_encoder_new() -> *mut c_void;
    fn kiln_encoder_free(enc: *mut c_void);
    fn kiln_encode(enc: *mut c_void, pixels: *const u8, key: i32, out: *mut *const u8) -> usize;
}
struct Encoder(*mut c_void);
impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe { kiln_encoder_free(self.0) }
    }
}
impl Encoder {
    fn encode(&mut self, pixels: &[u8], key: bool) -> Option<Bytes> {
        if pixels.len() != WIDTH * HEIGHT * 4 {
            return None;
        }
        let mut ptr = std::ptr::null();
        // C owns the frame until the next encode. Copy before releasing this call.
        let len = unsafe { kiln_encode(self.0, pixels.as_ptr(), key as i32, &mut ptr) };
        if ptr.is_null() || len == 0 {
            return None;
        }
        Some(Bytes::copy_from_slice(unsafe {
            std::slice::from_raw_parts(ptr, len)
        }))
    }
}
pub struct Video {
    pub track: Arc<TrackLocalStaticSample>,
    pub frames: AtomicU64,
    pub input: mpsc::Sender<[u8; 12]>,
    pub attached: AtomicBool,
    pub painted: AtomicBool,
    key: AtomicBool,
    pixels: Mutex<Vec<u8>>,
    change: Arc<Notify>,
    pub dir: PathBuf,
}
impl Drop for Video {
    fn drop(&mut self) {
        self.change.notify_one();
        for name in ["input", "output", "sessions"] {
            let _ = fs::remove_file(self.dir.join(name));
        }
        let _ = fs::remove_dir(&self.dir);
    }
}
impl Video {
    pub fn browser_visible(&self) -> bool {
        let frame = self.pixels.lock().unwrap();
        // Chromium changes the document title before the compositor presents it.
        frame
            .chunks_exact(4)
            .step_by(8)
            .filter(|p| p[..3] == [209, 233, 175])
            .take(1000)
            .count()
            == 1000
    }
    pub fn terminal_visible(&self) -> bool {
        let frame = self.pixels.lock().unwrap();
        let mut count = 0;
        for y in 74..150 {
            for x in 24..360 {
                let i = (y * WIDTH + x) * 4;
                if frame[i + 2] > 140 && frame[i + 1] > 64 && frame[i] < 190 {
                    count += 1
                }
            }
        }
        count > 40
    }
    pub fn refresh(&self) {
        self.key.store(true, Release);
        self.change.notify_one()
    }
    pub fn new() -> io::Result<(Self, UnixListener, UnixListener, mpsc::Receiver<[u8; 12]>)> {
        let dir = PathBuf::from("/tmp").join(format!("kiln-{}", crate::token()));
        fs::DirBuilder::new().mode(0o700).create(&dir)?;
        let output = UnixListener::bind(dir.join("output"))?;
        let input = UnixListener::bind(dir.join("input"))?;
        let (tx, rx) = mpsc::channel(512);
        let track = Arc::new(TrackLocalStaticSample::new(
            RTCRtpCodecCapability {
                mime_type: "video/VP8".into(),
                clock_rate: 90000,
                ..Default::default()
            },
            "desktop".into(),
            "kiln".into(),
        ));
        Ok((
            Self {
                track,
                dir,
                frames: AtomicU64::new(0),
                input: tx,
                attached: false.into(),
                painted: false.into(),
                key: false.into(),
                pixels: Mutex::new(vec![0; WIDTH * HEIGHT * 4]),
                change: Arc::new(Notify::new()),
            },
            output,
            input,
            rx,
        ))
    }
    pub fn start(
        &self,
        weak: Weak<Desktop>,
        output: UnixListener,
        input: UnixListener,
        mut rx: mpsc::Receiver<[u8; 12]>,
        fps: u64,
    ) {
        let x = weak.clone();
        tokio::spawn(async move {
            let Ok(Ok((mut socket, _))) =
                tokio::time::timeout(Duration::from_secs(90), input.accept()).await
            else {
                return;
            };
            if let Some(d) = x.upgrade() {
                d.video.attached.store(true, Release)
            }
            while let Some(packet) = rx.recv().await {
                if socket.write_all(&packet).await.is_err() {
                    break;
                }
            }
            if let Some(d) = x.upgrade() {
                d.video.attached.store(false, Release)
            }
        });
        let x = weak.clone();
        tokio::spawn(async move {
            if let Err(e) = capture(x.clone(), output).await {
                if let Some(d) = x.upgrade() {
                    d.video.painted.store(false, Release);
                    eprintln!("display: {e}")
                }
            }
        });
        let tick = self.change.clone();
        let interval = Duration::from_millis(1000 / fps);
        let handle = tokio::runtime::Handle::current();
        std::thread::spawn(move || {
            let mut encoder = None;
            loop {
                handle.block_on(tick.notified());
                let Some(d) = weak.upgrade() else { break };
                let v = &d.video;
                if d.viewers() == 0 {
                    encoder = None;
                    continue;
                }
                if !v.painted.load(Acquire) {
                    continue;
                }
                if encoder.is_none() {
                    let raw = unsafe { kiln_encoder_new() };
                    if raw.is_null() {
                        eprintln!("VP8 setup failed");
                        return;
                    }
                    encoder = Some(Encoder(raw));
                }
                let key = v.key.swap(false, AcqRel);
                let data = encoder
                    .as_mut()
                    .unwrap()
                    .encode(&v.pixels.lock().unwrap(), key);
                if let Some(data) = data {
                    let _ = handle.block_on(v.track.write_sample(&Sample {
                        data,
                        duration: interval,
                        ..Default::default()
                    }));
                    v.frames.fetch_add(1, Relaxed);
                }
                drop(d);
                std::thread::sleep(interval);
            }
        });
    }
}
async fn capture(d: Weak<Desktop>, socket: UnixListener) -> io::Result<()> {
    let (mut stream, _) = tokio::time::timeout(Duration::from_secs(90), socket.accept()).await??;
    if stream.read_u32_le().await? != WIDTH as u32 || stream.read_u32_le().await? != HEIGHT as u32 {
        return Err(io::Error::other("unexpected dimensions"));
    }
    let mut buf = Vec::new();
    loop {
        let x = stream.read_u32_le().await? as usize;
        let y = stream.read_u32_le().await? as usize;
        let w = stream.read_u32_le().await? as usize;
        let h = stream.read_u32_le().await? as usize;
        if w == 0 || h == 0 || x + w > WIDTH || y + h > HEIGHT {
            return Err(io::Error::other("invalid XDamage"));
        }
        buf.resize(w * h * 4, 0);
        stream.read_exact(&mut buf).await?;
        let Some(d) = d.upgrade() else { break };
        let mut pixels = d.video.pixels.lock().unwrap();
        for (row, line) in buf.chunks_exact(w * 4).enumerate() {
            let at = 4 * ((row + y) * WIDTH + x);
            pixels[at..at + line.len()].copy_from_slice(line);
        }
        if w * h == WIDTH * HEIGHT {
            d.video.painted.store(true, Release);
        }
        d.video.change.notify_one();
    }
    Ok(())
}
