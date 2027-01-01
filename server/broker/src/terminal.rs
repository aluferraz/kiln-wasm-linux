use crate::App;
use axum::body::Bytes;
use axum::{
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    io::{Read, Write},
    process::{ChildStdin, ChildStdout},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use tokio::sync::broadcast;

pub struct Console {
    pub active: AtomicBool,
    pub closed: AtomicBool,
    events: broadcast::Sender<Bytes>,
    history: Mutex<VecDeque<u8>>,
}
pub struct Link {
    pub console: Arc<Console>,
    pub tx: mpsc::SyncSender<Value>,
    pub mode: &'static str,
}
impl Drop for Link {
    fn drop(&mut self) {
        self.console.active.store(false, Ordering::Release)
    }
}

impl Console {
    pub fn wire(
        mut stdin: ChildStdin,
        mut stdout: ChildStdout,
        inputs: mpsc::Receiver<Value>,
        events: mpsc::Sender<Value>,
        nixos: bool,
    ) -> Arc<Self> {
        let output = Arc::new(Self {
            active: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            events: broadcast::channel(128).0,
            history: Mutex::new(VecDeque::new()),
        });
        let view = output.clone();
        thread::spawn(move || {
            for v in inputs {
                if let Some(text) = v.as_str() {
                    if stdin.write_all(text.as_bytes()).is_err() {
                        break;
                    }
                } else {
                    let _ = stdin.write_all(if nixos {
                        b"\x03\n/run/busybox sync; /run/busybox poweroff -f\n"
                    } else {
                        b"\x03\nexit\n"
                    });
                    break;
                }
            }
        });
        thread::spawn(move || {
            let mut buf = [0; 4096];
            let mut ready = false;
            while let Ok(n) = stdout.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let mut h = view.history.lock().unwrap();
                h.extend(&buf[..n]);
                while h.len() > 65536 {
                    h.pop_front();
                }
                let _ = view.events.send(Bytes::copy_from_slice(&buf[..n]));
                if !ready && h.make_contiguous().ends_with(b"kiln# ") {
                    ready = true;
                    let _ = events.send(json!({"ready":true}));
                }
            }
            view.closed.store(true, Ordering::Release);
            let _ = view.events.send(Bytes::new());
        });
        output
    }
}
async fn pump(mut socket: WebSocket, link: Link) {
    let (history, mut rx) = {
        let mut h = link.console.history.lock().unwrap();
        (
            Bytes::copy_from_slice(h.make_contiguous()),
            link.console.events.subscribe(),
        )
    };
    if !history.is_empty() && socket.send(Message::Binary(history)).await.is_err() {
        return;
    }
    let mut tick = tokio::time::interval(Duration::from_secs(10));
    let mut last = std::time::Instant::now();
    loop {
        tokio::select! {
            received=socket.recv()=>{
                match received{
                    Some(Ok(Message::Text(s)))=>if link.tx.try_send(Value::String(s.to_string())).is_err(){break},
                    Some(Ok(Message::Ping(_)|Message::Pong(_)))=>{},
                    _=>break
                }
                last=std::time::Instant::now();
            }
            data=rx.recv()=>{
                let Ok(data)=data else{break};
                if data.is_empty()||!matches!(tokio::time::timeout(Duration::from_secs(5),socket.send(Message::Binary(data))).await,Ok(Ok(()))){break}
            }
            _=tick.tick()=>{
                if last.elapsed().as_secs()>35||link.console.closed.load(Ordering::Acquire)||socket.send(Message::Ping(Bytes::new())).await.is_err(){break}
            }
        }
    }
}
pub async fn upgrade(State(app): State<App>, h: HeaderMap, ws: WebSocketUpgrade) -> Response {
    if app.config.boot["task"] == true
        || !app.config.console
        || crate::head(&h, "host") != Some(&app.config.host)
        || crate::head(&h, "origin") != Some(&app.config.origin)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some((key, _)) = app.user(&h, false) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let Some(link) = app.pool.lock().unwrap().terminal(key) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let mode = link.mode;
    let mut result = ws
        .max_message_size(16384)
        .max_frame_size(16384)
        .on_upgrade(move |socket| pump(socket, link));
    result
        .headers_mut()
        .insert("x-kiln-start", mode.parse().unwrap());
    result
}
