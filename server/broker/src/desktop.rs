use crate::{agent::Agent, media::Video};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    io,
    net::{IpAddr, Ipv4Addr},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering::*},
    },
    time::{Duration, Instant},
};
use tokio::time::{sleep, timeout};
use webrtc::{
    api::{
        APIBuilder, interceptor_registry::register_default_interceptors, media_engine::MediaEngine,
        setting_engine::SettingEngine,
    },
    data_channel::{RTCDataChannel, data_channel_state::RTCDataChannelState},
    ice::network_type::NetworkType,
    interceptor::registry::Registry,
    peer_connection::{
        RTCPeerConnection, peer_connection_state::RTCPeerConnectionState as Status,
        sdp::session_description::RTCSessionDescription,
    },
};
type Error = Box<dyn std::error::Error + Send + Sync>;
#[derive(Default)]
struct Seat {
    owner: Option<u64>,
    held: BTreeSet<(u32, u32)>,
    peers: HashMap<u64, (Arc<RTCPeerConnection>, Option<Arc<RTCDataChannel>>)>,
    serial: u64,
    busy: bool,
}
pub struct Desktop {
    pub video: Video,
    seat: Mutex<Seat>,
    addr: Ipv4Addr,
    pub agent: Agent,
    pub rss: AtomicU32,
    pub dead: AtomicBool,
}
fn clean(sdp: &str) -> Result<String, Error> {
    if sdp.len() > 48000
        || sdp.contains('\0')
        || sdp
            .lines()
            .filter(|l| l.starts_with("m="))
            .map(|l| l.split(' ').next().unwrap())
            .collect::<Vec<_>>()
            != ["m=video", "m=application"]
    {
        return Err("bad offer".into());
    }
    let lines = sdp
        .lines()
        .filter(|l| {
            ![
                "a=candidate:",
                "a=remote-candidates:",
                "a=end-of-candidates",
            ]
            .iter()
            .any(|k| l.to_ascii_lowercase().starts_with(k))
        })
        .collect::<Vec<_>>();
    Ok(lines.join("\r\n") + "\r\n")
}
pub fn valid(op: u32, a: u32, b: u32) -> bool {
    match op {
        1 => a < 1024 && b < 640,
        2 => (1..=5).contains(&a) && b <= 1,
        3 => (1..=65535).contains(&a) && b <= 1,
        _ => false,
    }
}
impl Desktop {
    pub fn create(ip: Ipv4Addr, fps: u64) -> io::Result<Arc<Self>> {
        let (video, out, input, rx) = Video::new()?;
        let agent = Agent::new(video.dir.join("sessions"));
        let d = Arc::new(Self {
            video,
            agent,
            seat: Mutex::default(),
            addr: ip,
            rss: 0.into(),
            dead: false.into(),
        });
        d.video.start(Arc::downgrade(&d), out, input, rx, fps);
        let weak = Arc::downgrade(&d);
        tokio::spawn(async move {
            loop {
                sleep(Duration::from_secs(3)).await;
                let Some(d) = weak.upgrade() else { return };
                if d.viewers() > 0 {
                    d.notify().await
                }
            }
        });
        Ok(d)
    }
    pub fn viewers(&self) -> usize {
        self.seat.lock().unwrap().peers.len()
    }
    pub fn occupied(&self) -> bool {
        let seat = self.seat.lock().unwrap();
        !seat.peers.is_empty() || seat.busy
    }
    fn packet(&self, op: u32, a: u32, b: u32) {
        let mut p = [0; 12];
        p[..4].copy_from_slice(&op.to_le_bytes());
        p[4..8].copy_from_slice(&a.to_le_bytes());
        p[8..].copy_from_slice(&b.to_le_bytes());
        let _ = self.video.input.try_send(p);
    }
    fn release(&self, seat: &mut Seat, id: u64) {
        if seat.owner == Some(id) {
            seat.owner = None;
            for (op, k) in std::mem::take(&mut seat.held) {
                self.packet(op, k, 0)
            }
        }
    }
    fn remove(&self, id: u64) {
        let mut s = self.seat.lock().unwrap();
        self.release(&mut s, id);
        if let Some((pc, _)) = s.peers.remove(&id) {
            tokio::spawn(async move {
                let _ = pc.close().await;
            });
        }
        self.video.refresh()
    }
    async fn notify(&self) {
        let messages = {
            let s = self.seat.lock().unwrap();
            let available = self.video.attached.load(Acquire) && self.video.painted.load(Acquire);
            s.peers.iter().filter_map(|(&id,(_,dc))|{
        let channel=dc.as_ref()?;
        if channel.ready_state()!=RTCDataChannelState::Open{return None}
        let msg=json!({"state":if available{"Running"}else{"Booting"},"mode":match s.owner{None=>"watch",Some(w)if w==id=>"control",_=>"busy"},
          "agent":s.busy,"browser":self.agent.browser_state(),"qwen":available,"input":available,
          "viewers":s.peers.len(),"rss":self.rss.load(Relaxed),"frames":self.video.frames.load(Relaxed)});
        Some((channel.clone(),msg.to_string()))
      }).collect::<Vec<_>>()
        };
        for (dc, m) in messages {
            let _ = timeout(Duration::from_secs(1), dc.send_text(m)).await;
        }
    }
    pub async fn mcp(&self, method: &str, params: Value) -> Result<Value, String> {
        {
            let mut s = self.seat.lock().unwrap();
            if s.owner.is_some()
                || s.busy
                || s.peers.is_empty()
                || !self.video.painted.load(Acquire)
            {
                return Err("no available agent session".into());
            }
            s.busy = true
        }
        self.notify().await;
        let result = self.agent.mcp(method, params).await;
        self.seat.lock().unwrap().busy = false;
        self.notify().await;
        result
    }
    async fn control(&self, id: u64, m: Value) -> Result<(), String> {
        let ty = m["type"].as_str().unwrap_or("");
        {
            let mut seat = self.seat.lock().unwrap();
            if !seat.peers.contains_key(&id) {
                return Ok(());
            }
            match ty {
                "take"
                    if seat.owner.is_none() && !seat.busy && self.video.attached.load(Acquire) =>
                {
                    seat.owner = Some(id)
                }
                "release" => self.release(&mut seat, id),
                "input" if seat.owner == Some(id) => {
                    let nums = [&m["op"], &m["a"], &m["b"]]
                        .map(|v| v.as_u64().and_then(|x| u32::try_from(x).ok()));
                    if let [Some(op), Some(a), Some(b)] = nums {
                        if valid(op, a, b) {
                            if op != 1 {
                                if b == 1 {
                                    if seat.held.len() >= 36 {
                                        return Ok(());
                                    }
                                    seat.held.insert((op, a));
                                } else {
                                    seat.held.remove(&(op, a));
                                }
                            }
                            self.packet(op, a, b)
                        }
                    }
                    return Ok(());
                }
                "refresh" => {
                    self.video.refresh();
                    return Ok(());
                }
                "stop" if seat.owner == Some(id) => {
                    self.dead.store(true, Release);
                    return Ok(());
                }
                "launch" if seat.owner == Some(id) => {}
                "inspect" | "type" => {}
                _ => return Err("Control unavailable".into()),
            }
        }
        if ty == "launch" {
            self.agent.launch().await?
        }
        if ty == "inspect" || ty == "type" {
            let params = if ty == "inspect" {
                json!({"name":"get_screenshot","arguments":{"scope":"desktop"}})
            } else {
                let text = m["text"].as_str().ok_or("Expected text")?;
                if text.is_empty() || text.len() > 800 || text.chars().any(char::is_control) {
                    return Err("Expected plain text".into());
                }
                json!({"name":"type_text","arguments":{"scope":"desktop","text":text}})
            };
            let r = self.mcp("tools/call", params).await?;
            if r["isError"] == true
                || (ty == "inspect"
                    && !r["content"].as_array().is_some_and(|a| {
                        a.iter()
                            .any(|x| x["type"] == "image" && x["data"].is_string())
                    }))
            {
                return Err("Qwen action failed".into());
            }
            let dc = self
                .seat
                .lock()
                .unwrap()
                .peers
                .get(&id)
                .and_then(|p| p.1.clone());
            if let Some(dc) = dc {
                let _=dc.send_text(json!({"notice":if ty=="inspect"{"Qwen captured the guest desktop"}else{"Qwen sent the text"}}).to_string()).await;
            }
            return Ok(());
        }
        self.notify().await;
        Ok(())
    }
    pub async fn connect(self: Arc<Self>, sdp: &str) -> Result<String, Error> {
        let offer = RTCSessionDescription::offer(clean(sdp)?)?;
        let ip = IpAddr::V4(self.addr);
        let mut settings = SettingEngine::default();
        settings.set_network_types(vec![NetworkType::Udp4]);
        settings.set_include_loopback_candidate(ip.is_loopback());
        settings.set_ip_filter(Box::new(move |candidate| candidate == ip));
        let mut media = MediaEngine::default();
        media.register_default_codecs()?;
        let registry = register_default_interceptors(Registry::new(), &mut media)?;
        let api = APIBuilder::new()
            .with_setting_engine(settings)
            .with_media_engine(media)
            .with_interceptor_registry(registry)
            .build();
        let pc = Arc::new(api.new_peer_connection(Default::default()).await?);
        let id = {
            let mut s = self.seat.lock().unwrap();
            if s.peers.len() >= 3 {
                return Err("viewer limit".into());
            }
            s.serial += 1;
            let id = s.serial;
            s.peers.insert(id, (pc.clone(), None));
            id
        };
        let weak = Arc::downgrade(&self);
        pc.on_peer_connection_state_change(Box::new(move |state| {
            let d = weak.upgrade();
            Box::pin(async move {
                if let Some(d) = d {
                    if matches!(
                        state,
                        Status::Failed | Status::Closed | Status::Disconnected
                    ) {
                        d.remove(id);
                        d.notify().await
                    }
                }
            })
        }));
        let weak = Arc::downgrade(&self);
        pc.on_data_channel(Box::new(move |dc| {
            let weak = weak.clone();
            Box::pin(async move {
                if dc.label() != "seat" {
                    return;
                }
                if let Some(d) = weak.upgrade() {
                    let mut s = d.seat.lock().unwrap();
                    let Some((_, slot)) = s.peers.get_mut(&id) else {
                        return;
                    };
                    if slot.is_some() {
                        return;
                    }
                    *slot = Some(dc.clone());
                }
                let w = weak.clone();
                dc.on_open(Box::new(move || {
                    Box::pin(async move {
                        if let Some(d) = w.upgrade() {
                            d.video.refresh();
                            d.notify().await;
                            sleep(Duration::from_millis(450)).await;
                            d.video.refresh()
                        }
                    })
                }));
                let w = weak.clone();
                dc.on_close(Box::new(move || {
                    let d = w.upgrade();
                    Box::pin(async move {
                        if let Some(d) = d {
                            d.remove(id);
                            d.notify().await
                        }
                    })
                }));
                let limit = Arc::new(Mutex::new((Instant::now(), 0usize)));
                let reply = Arc::downgrade(&dc);
                dc.on_message(Box::new(move |msg| {
                    let d = weak.upgrade();
                    let reply = reply.upgrade();
                    let limit = limit.clone();
                    Box::pin(async move {
                        let Some(d) = d else { return };
                        {
                            let mut q = limit.lock().unwrap();
                            if q.0.elapsed().as_secs() >= 1 {
                                *q = (Instant::now(), 0)
                            }
                            q.1 += 1;
                            if msg.data.len() > 1024 || q.1 > 400 || !msg.is_string {
                                d.remove(id);
                                return;
                            }
                        }
                        if let Ok(m) = serde_json::from_slice(&msg.data) {
                            if let Err(e) = d.control(id, m).await {
                                if let Some(dc) = reply {
                                    let _ = dc.send_text(json!({"error":e}).to_string()).await;
                                }
                            }
                        }
                    })
                }));
            })
        }));
        let weak = Arc::downgrade(&self);
        tokio::spawn(async move {
            sleep(Duration::from_secs(20)).await;
            if let Some(d) = weak.upgrade() {
                let fail = d.seat.lock().unwrap().peers.get(&id).is_some_and(|x| {
                    x.1.as_ref()
                        .is_none_or(|dc| dc.ready_state() != RTCDataChannelState::Open)
                });
                if fail {
                    d.remove(id)
                }
            }
        });
        let result = self.negotiate(pc, offer).await;
        if result.is_err() {
            self.remove(id);
        }
        result
    }
    async fn negotiate(
        self: &Arc<Self>,
        pc: Arc<RTCPeerConnection>,
        offer: RTCSessionDescription,
    ) -> Result<String, Error> {
        let tx = pc.add_track(self.video.track.clone()).await?;
        pc.set_remote_description(offer).await?;
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            while let Ok((packets, _)) = tx.read_rtcp().await {
                if let Some(d) = weak.upgrade() {
                    if packets.iter().any(|p|p.as_any().is::<webrtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication>()){d.video.refresh()}
                } else {
                    break;
                }
            }
        });
        let answer = pc.create_answer(None).await?;
        let mut gather = pc.gathering_complete_promise().await;
        pc.set_local_description(answer).await?;
        timeout(Duration::from_secs(3), gather.recv()).await?;
        let answer = pc.local_description().await.ok_or("missing local SDP")?.sdp;
        if !answer.lines().any(|l| {
            l.starts_with("a=candidate:")
                && l.split_whitespace().nth(4) == Some(&self.addr.to_string())
        }) {
            return Err("no route to viewer".into());
        }
        Ok(answer)
    }
}
impl Drop for Desktop {
    fn drop(&mut self) {
        for (_, (pc, _)) in self.seat.get_mut().unwrap().peers.drain() {
            tokio::spawn(async move {
                let _ = pc.close().await;
            });
        }
    }
}
