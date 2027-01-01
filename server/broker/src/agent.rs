//! Host-to-guest sessiond pipes, matching sessions/agent.c. The only executable
//! names and argv below are constants. Client data travels as JSON on stdin.
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex as StdMutex,
        atomic::{AtomicU8, Ordering::SeqCst},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    sync::Mutex,
    task::AbortHandle,
    time::{sleep, timeout},
};

const FRAME: usize = 65536;
const MAX_JSON: usize = 6 << 20;
const TOOLS: &[&str] = &[
    "get_screen_size",
    "get_screenshot",
    "get_desktop_state",
    "click",
    "type_text",
    "press_key",
    "scroll",
    "move_mouse",
];

enum Program {
    Driver,
    Chromium,
    WindowTree,
}
impl Program {
    fn start(&self) -> Vec<u8> {
        let (env, args) = match self {
            Self::Driver => (0, "/qwen/qwen\0mcp\0--direct\0"),
            Self::Chromium => (0, "/opt/kiln-browser/chromium\0"),
            Self::WindowTree => (1, "DISPLAY=:0\0/usr/bin/xwininfo\0-root\0-tree\0"),
        };
        let mut start: Vec<_> = [0u32, 80, 24, env]
            .into_iter()
            .flat_map(u32::to_le_bytes)
            .collect();
        start.extend(b"/root\0");
        start.extend(args.as_bytes());
        start
    }
}

struct Session(UnixStream);

fn closed(_: std::io::Error) -> String {
    "Guest session closed".into()
}

impl Session {
    async fn open(path: &Path, program: Program) -> Result<Self, String> {
        // Only retry connecting. Never replay an action after sending START.
        let mut attempts = 0;
        let mut session = loop {
            match UnixStream::connect(path).await {
                Ok(socket) => break Self(socket),
                Err(_) if attempts < 5 => {
                    attempts += 1;
                    sleep(Duration::from_millis(50)).await;
                }
                Err(_) => return Err("Guest session unavailable".into()),
            }
        };
        session.send(1, &program.start()).await?;
        let (kind, data) = session.read().await?;
        if kind != 6 || data.len() != 4 {
            return Err("Guest program did not start".into());
        }
        Ok(session)
    }

    async fn send(&mut self, kind: u32, data: &[u8]) -> Result<(), String> {
        if data.len() > FRAME {
            return Err("Guest packet too large".into());
        }
        let mut packet = Vec::with_capacity(data.len() + 8);
        packet.extend(kind.to_le_bytes());
        packet.extend((data.len() as u32).to_le_bytes());
        packet.extend(data);
        self.0.write_all(&packet).await.map_err(closed)
    }

    async fn read(&mut self) -> Result<(u32, Vec<u8>), String> {
        let kind = self.0.read_u32_le().await.map_err(closed)?;
        let len = self.0.read_u32_le().await.map_err(closed)? as usize;
        if len > FRAME {
            return Err("Guest packet too large".into());
        }
        let mut bytes = vec![0; len];
        self.0.read_exact(&mut bytes).await.map_err(closed)?;
        if kind == 10 {
            return Err("Guest launch failed".into());
        }
        Ok((kind, bytes))
    }

    async fn send_json(&mut self, value: Value) -> Result<(), String> {
        let mut bytes = value.to_string().into_bytes();
        bytes.push(b'\n');
        for chunk in bytes.chunks(16384) {
            self.send(2, chunk).await?;
        }
        Ok(())
    }

    // Discard stderr, require clean exit for xwininfo and drain Chromium
    // continuously. Closing a session makes sessiond kill its process group.
    async fn finish(mut self, capture: bool) -> Result<Vec<u8>, String> {
        let mut stdout = Vec::new();
        loop {
            let (kind, data) = self.read().await?;
            match kind {
                7 if capture => {
                    if stdout.len() + data.len() > 1024 * 1024 {
                        return Err("Guest window tree too large".into());
                    }
                    stdout.extend(data);
                }
                7 | 8 => (),
                9 if data == [0; 8] => return Ok(stdout),
                _ => return Err("Guest process failed".into()),
            }
        }
    }
}

struct Driver {
    session: Session,
    seq: u64,
    pending: Vec<u8>,
}
impl Driver {
    async fn start(path: &Path) -> Result<Self, String> {
        let mut driver = Self {
            session: Session::open(path, Program::Driver).await?,
            seq: 0,
            pending: Vec::new(),
        };
        driver
            .request(
                "initialize",
                json!({
                    "protocolVersion":"2025-06-18","capabilities":{},
                    "clientInfo":{"name":"kiln","version":"1"}
                }),
            )
            .await?;
        driver
            .session
            .send_json(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await?;
        Ok(driver)
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.seq += 1;
        self.session
            .send_json(json!({"jsonrpc":"2.0","id":self.seq,"method":method,"params":params}))
            .await?;
        // sessiond frame boundaries and UTF-8 / JSON line boundaries are
        // independent. Preserve trailing notifications across requests.
        let mut scanned = 0;
        loop {
            if let Some(delta) = self.pending[scanned..].iter().position(|&b| b == b'\n') {
                let end = scanned + delta;
                let reply: Value = serde_json::from_slice(&self.pending[..end])
                    .map_err(|_| "Malformed Qwen reply")?;
                self.pending.drain(..=end);
                scanned = 0;
                if reply["id"] != self.seq {
                    continue;
                }
                if reply["jsonrpc"] != "2.0" || !reply["error"].is_null() {
                    return Err("Qwen rejected the request".into());
                }
                return reply
                    .get("result")
                    .cloned()
                    .ok_or_else(|| "Missing Qwen result".into());
            }
            scanned = self.pending.len();
            let (kind, chunk) = self.session.read().await?;
            match kind {
                7 if self.pending.len() + chunk.len() <= MAX_JSON => self.pending.extend(chunk),
                8 => (),
                _ => return Err("Qwen exited or returned too much output".into()),
            }
        }
    }
}

#[derive(Default)]
struct Slot {
    driver: Option<Driver>,
    idle: Option<AbortHandle>,
}
impl Drop for Slot {
    fn drop(&mut self) {
        if let Some(task) = self.idle.take() {
            task.abort()
        }
    }
}

const IDLE: u8 = 0;
const STARTING: u8 = 1;
const LOADING: u8 = 2;
const READY: u8 = 3;
struct Browser(Arc<AtomicU8>);
impl Drop for Browser {
    fn drop(&mut self) {
        self.0.store(IDLE, SeqCst);
    }
}
fn window_state(tree: &str) -> Option<u8> {
    if tree.match_indices("Kiln notes ").any(|(i, s)| {
        tree.as_bytes()
            .get(i + s.len())
            .is_some_and(u8::is_ascii_digit)
    }) {
        Some(READY)
    } else if tree.contains("Chromium-browser") {
        Some(LOADING)
    } else {
        None
    }
}
async fn poll_browser(path: PathBuf, state: &Browser) {
    sleep(Duration::from_secs(12)).await;
    loop {
        let query = async {
            let mut proc = Session::open(&path, Program::WindowTree).await?;
            proc.send(3, &[]).await?;
            proc.finish(true).await
        };
        if let Ok(Ok(bytes)) = timeout(Duration::from_secs(8), query).await
            && let Some(status) = window_state(&String::from_utf8_lossy(&bytes))
        {
            state.0.store(status, SeqCst);
            if status == READY {
                std::future::pending::<()>().await;
            }
        }
        sleep(Duration::from_secs(8)).await;
    }
}

pub struct Agent {
    path: PathBuf,
    driver: Arc<Mutex<Slot>>,
    browser: Arc<AtomicU8>,
    monitor: StdMutex<Option<AbortHandle>>,
}
impl Agent {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            driver: Arc::default(),
            browser: Arc::default(),
            monitor: StdMutex::default(),
        }
    }

    pub fn browser_state(&self) -> String {
        match self.browser.load(SeqCst) {
            STARTING => "Starting Chromium…",
            LOADING => "Loading page…",
            READY => "Chromium ready",
            _ => "Launch Chromium",
        }
        .into()
    }

    pub async fn launch(&self) -> Result<(), String> {
        self.browser
            .compare_exchange(IDLE, STARTING, SeqCst, SeqCst)
            .map_err(|_| "Browser unavailable")?;
        let state = Browser(self.browser.clone());
        let process = timeout(Duration::from_secs(30), async {
            let mut app = Session::open(&self.path, Program::Chromium).await?;
            app.send(3, &[]).await?;
            Ok::<_, String>(app)
        })
        .await
        .map_err(|_| "Browser launch timed out")??;
        let path = self.path.clone();
        let task = tokio::spawn(async move {
            tokio::select! {
                _ = process.finish(false) => (),
                _ = poll_browser(path,&state) => (),
            }
        });
        *self.monitor.lock().unwrap() = Some(task.abort_handle());
        Ok(())
    }

    pub async fn mcp(&self, method: &str, mut params: Value) -> Result<Value, String> {
        if method != "tools/list"
            && (method != "tools/call"
                || !params["name"].as_str().is_some_and(|n| TOOLS.contains(&n)))
        {
            return Err("Invalid tool".into());
        }
        if params.is_null() {
            params = json!({})
        }
        if !params.is_object() || params.to_string().len() > 16384 {
            return Err("Invalid parameters".into());
        }
        let mut slot = self.driver.try_lock().map_err(|_| "Driver busy")?;
        if let Some(task) = slot.idle.take() {
            task.abort()
        }
        // Take ownership across awaits so cancellation cannot leave a partial
        // frame or a timed-out input command on a reusable session.
        let mut driver = match slot.driver.take() {
            Some(driver) => driver,
            None => timeout(Duration::from_secs(45), Driver::start(&self.path))
                .await
                .map_err(|_| "Qwen startup timed out")??,
        };
        let mut result = timeout(Duration::from_secs(45), driver.request(method, params))
            .await
            .map_err(|_| "Qwen timed out")??;
        if method == "tools/list" {
            result
                .get_mut("tools")
                .and_then(Value::as_array_mut)
                .ok_or("Malformed tools list")?
                .retain(|tool| tool["name"].as_str().is_some_and(|n| TOOLS.contains(&n)));
        }
        slot.driver = Some(driver);
        let weak = Arc::downgrade(&self.driver);
        let timer = tokio::spawn(async move {
            sleep(Duration::from_secs(25)).await;
            if let Some(slot) = weak.upgrade()
                && let Ok(mut guard) = slot.try_lock()
            {
                guard.driver.take();
            }
        });
        slot.idle = Some(timer.abort_handle());
        Ok(result)
    }
}
impl Drop for Agent {
    fn drop(&mut self) {
        if let Some(task) = self.monitor.get_mut().unwrap().take() {
            task.abort()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argv_and_display_match_sessiond() {
        let body = Program::WindowTree.start();
        assert_eq!(
            &body[..16],
            &[0, 0, 0, 0, 80, 0, 0, 0, 24, 0, 0, 0, 1, 0, 0, 0]
        );
        assert_eq!(
            &body[16..],
            b"/root\0DISPLAY=:0\0/usr/bin/xwininfo\0-root\0-tree\0"
        );
        assert_eq!(
            &Program::Chromium.start()[16..],
            b"/root\0/opt/kiln-browser/chromium\0"
        );
        assert_eq!(window_state("Chromium-browser"), Some(LOADING));
        assert_eq!(
            window_state("Kiln notes 42 - Chromium-browser"),
            Some(READY)
        );
        assert_eq!(window_state("Kiln notes unavailable"), None);
    }

    #[tokio::test]
    async fn rejected_calls_never_touch_socket() {
        fn send_sync<T: Send + Sync>() {}
        send_sync::<Agent>();
        let agent = Agent::new("/no-session".into());
        for (method, params) in [
            ("initialize", json!({})),
            ("tools/call", json!({"name":"exec"})),
            ("tools/call", json!({"name":"click\n"})),
            ("tools/call", json!({})),
        ] {
            assert_eq!(agent.mcp(method, params).await.unwrap_err(), "Invalid tool");
        }
        assert_eq!(
            agent
                .mcp("tools/list", json!(["invalid"]))
                .await
                .unwrap_err(),
            "Invalid parameters"
        );
    }

    #[tokio::test]
    async fn rejects_oversized_or_short_frames() {
        let (a, mut b) = UnixStream::pair().unwrap();
        b.write_u32_le(7).await.unwrap();
        b.write_u32_le(65537).await.unwrap();
        assert_eq!(
            Session(a).read().await.unwrap_err(),
            "Guest packet too large"
        );
        let (a, mut b) = UnixStream::pair().unwrap();
        b.write_u32_le(7).await.unwrap();
        b.write_u32_le(16).await.unwrap();
        b.write_all(b"bad").await.unwrap();
        drop(b);
        assert!(Session(a).read().await.is_err());
    }

    #[tokio::test]
    async fn fragmented_json_and_filtered_tools() {
        let (client, peer) = UnixStream::pair().unwrap();
        let agent = Agent::new("/unused".into());
        agent.driver.lock().await.driver = Some(Driver {
            session: Session(client),
            seq: 1,
            pending: vec![],
        });
        let server = async move {
            let mut peer = Session(peer);
            let (kind, body) = peer.read().await.unwrap();
            assert_eq!(kind, 2);
            let request: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(request["method"], "tools/list");
            assert_eq!(request["id"], 2);
            peer.send(8, b"ignored stderr").await.unwrap();
            peer.send(7, b"{\"jsonrpc\":\"2.0\",\"method\":\"notification\"}\n")
                .await
                .unwrap();
            let reply=json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"click","description":"é"},{"name":"exec"}]}}).to_string()+"\n";
            let split = reply.find('é').unwrap() + 1;
            peer.send(7, &reply.as_bytes()[..split]).await.unwrap();
            peer.send(7, &reply.as_bytes()[split..]).await.unwrap();
        };
        let (result, ()) = tokio::join!(agent.mcp("tools/list", Value::Null), server);
        assert_eq!(
            result.unwrap(),
            json!({"tools":[{"name":"click","description":"é"}]})
        );
    }

    // Opt in only against an isolated workstation launched for this test.
    #[tokio::test]
    #[ignore = "requires KILN_TEST_SESSION pointing to a dedicated, running guest"]
    async fn live_workstation_mcp() {
        let agent = Agent::new(std::env::var_os("KILN_TEST_SESSION").unwrap().into());
        let list = agent.mcp("tools/list", json!({})).await.unwrap();
        let tools = list["tools"].as_array().unwrap();
        assert!(
            tools
                .iter()
                .all(|t| TOOLS.contains(&t["name"].as_str().unwrap()))
        );
        assert!(tools.iter().any(|t| t["name"] == "get_screenshot"));
        let inspect = agent
            .mcp(
                "tools/call",
                json!({"name":"get_screenshot","arguments":{"scope":"desktop"}}),
            )
            .await
            .unwrap();
        assert_ne!(inspect["isError"], true);
        let image = inspect["content"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["type"] == "image")
            .unwrap();
        assert!(!image["data"].as_str().unwrap().is_empty());
    }
}

pub async fn execute(path: &Path, cwd: &str, args: &[&str], input: &str) -> Result<Value, String> {
    let (out, err, exit, signal) = pipe(path, cwd, args, input.as_bytes()).await?;
    Ok(
        json!({"stdout":String::from_utf8_lossy(&out),"stderr":String::from_utf8_lossy(&err),"exitCode":exit,"signal":signal}),
    )
}
pub async fn pipe(
    path: &Path,
    cwd: &str,
    args: &[&str],
    input: &[u8],
) -> Result<(Vec<u8>, Vec<u8>, i32, u32), String> {
    let mut start: Vec<_> = [0u32, 80, 24, 1]
        .into_iter()
        .flat_map(u32::to_le_bytes)
        .collect();
    for field in [cwd, "HOME=/work"].into_iter().chain(args.iter().copied()) {
        start.extend(field.as_bytes());
        start.push(0);
    }
    let mut s = Session(UnixStream::connect(path).await.map_err(closed)?);
    // Queue EOF with START. A short-lived program can exit before a
    // separate write following READY, leaving its result unread.
    let mut batch = Vec::with_capacity(start.len() + input.len() + 24);
    for (kind, bytes) in [(1u32, start.as_slice()), (2, input), (3, &[][..])] {
        if kind == 2 && bytes.is_empty() {
            continue;
        }
        if bytes.len() > FRAME {
            return Err("Guest frame too large".into());
        }
        batch.extend(kind.to_le_bytes());
        batch.extend((bytes.len() as u32).to_le_bytes());
        batch.extend(bytes);
    }
    s.0.write_all(&batch).await.map_err(closed)?;
    let (kind, pid) = s.read().await?;
    if kind != 6 || pid.len() != 4 {
        return Err("Guest task failed to start".into());
    }
    let mut out = Vec::new();
    let mut err = Vec::new();
    loop {
        let (k, b) = s.read().await?;
        if out.len() + err.len() + b.len() > 1048584 {
            return Err("Output limit exceeded".into());
        }
        match k {
            7 => out.extend(b),
            8 => err.extend(b),
            9 if b.len() == 8 => {
                return Ok((
                    out,
                    err,
                    i32::from_le_bytes(b[..4].try_into().unwrap()),
                    u32::from_le_bytes(b[4..].try_into().unwrap()),
                ));
            }
            _ => return Err("Unexpected guest frame".into()),
        }
    }
}
