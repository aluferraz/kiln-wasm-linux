// HTTP, identity, scheduling, disk ownership and worker lifecycle are in Rust.
mod agent;
mod desktop;
mod media;
mod pool;
mod tasks;
mod terminal;
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use fs2::FileExt;
use pool::Pool;
use rand::RngCore;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    net::Ipv4Addr,
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use subtle::ConstantTimeEq;
use tokio::time::{sleep, timeout};

fn token() -> String {
    let mut bytes = [0; 24];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|v| format!("{v:02x}")).collect()
}
fn hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}
fn var(name: &str, def: &str) -> String {
    env::var(name).unwrap_or_else(|_| def.into())
}
fn int(name: &str, def: usize, low: usize, high: usize) -> usize {
    let n = var(name, &def.to_string())
        .parse()
        .expect("invalid numeric setting");
    assert!((low..=high).contains(&n), "invalid {name}");
    n
}
enum Auth {
    Local,
    Site(String),
    Tail(Vec<String>),
}
struct Config {
    console: bool,
    preload: bool,
    graphical: bool,
    dir: PathBuf,
    auth: Auth,
    origin: String,
    host: String,

    persist: bool,
    limit: usize,
    warm: usize,

    idle: Duration,
    park: Duration,
    boot: Value,
}
impl Config {
    fn new(port: u16) -> Self {
        let local = format!("http://127.0.0.1:{port}");
        let origin = var("KILN_ORIGIN", &local);
        let parsed = origin.parse::<Uri>().expect("invalid origin");
        let host = parsed.authority().expect("origin missing host").to_string();
        let secret = var("KILN_GATEWAY_SECRET", "");
        let auth = if origin == local {
            assert!(secret.is_empty());
            Auth::Local
        } else {
            assert_eq!(origin, format!("https://{host}"));
            if secret.is_empty() {
                assert!(parsed.host().unwrap().ends_with(".ts.net"));
                let users: Vec<String> = var("KILN_USERS", "")
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect();
                assert!(!users.is_empty());
                Auth::Tail(users)
            } else {
                assert!(secret.len() >= 32);
                Auth::Site(secret)
            }
        };
        let engine = var("KILN_ENGINE", "desktop");
        let graphical = engine == "desktop";
        let task = engine == "task";
        let nixos = task || engine == "nixos";
        let console = match engine.as_str() {
            "console" | "rust" | "task" | "nixos" => true,
            "desktop" => false,
            _ => panic!("Expected task, nixos, console or desktop"),
        };
        let ip = var(
            "KILN_ICE_IP",
            if console || origin == local {
                "127.0.0.1"
            } else {
                ""
            },
        )
        .parse::<Ipv4Addr>()
        .expect("missing IPv4 ICE address");
        let dir = std::path::absolute(var(
            "KILN_STATE",
            if task {
                "build/remote/tasks"
            } else if nixos {
                "build/remote/nixos-disks"
            } else {
                "build/remote/rust-disks"
            },
        ))
        .unwrap();

        let persist = var(
            "KILN_PERSIST",
            if origin == local && !task { "0" } else { "1" },
        ) == "1";
        let limit = int("KILN_CAPACITY", 2, 1, 128);
        let app_image = env::var("KILN_APP_IMAGE").ok();
        if let Some(path) = &app_image {
            assert!(task, "KILN_APP_IMAGE requires task engine");
            tasks::validate_image(path);
        }
        let boot = json!({
            "ip":ip, "fps":int("KILN_FPS",15,1,30),
            "mem":int("KILN_MEM",if task{96}else if nixos{128}else if graphical{2048}else{512},if task{64}else if nixos{80}else{256},4095),
            "nix":var("KILN_NIX","1")=="1",
            "rssMiB":int("KILN_TASK_RSS_MIB",512,64,16384),"timeout":int("KILN_TIMEOUT_MS",10000,100,300000),"task":task,"functions":if task {tasks::registry()}else{Value::Null},"nixos":nixos, "nixosDir":var("KILN_NIXOS_DIR","build/nixos"),
            "appImage":app_image,"apps":var("KILN_APPS",""), "compact":var("KILN_COMPACT","1"),
            "checkpoint":var("KILN_CHECKPOINT","1")=="1"
        });
        Self {
            dir,
            console,
            preload: graphical && var("KILN_PRELOAD_CHROMIUM", "0") == "1",
            graphical,
            auth,
            origin,
            host,

            persist,
            limit,
            warm: int("KILN_WARM", 1, 0, limit),

            idle: Duration::from_secs(int("KILN_IDLE_SECONDS", 45, 3, 3600) as u64),
            park: Duration::from_secs(int("KILN_PARK_SECONDS", 180, 0, 86400) as u64),
            boot,
        }
    }
}
#[derive(Clone)]
struct App {
    config: Arc<Config>,
    pool: Arc<Mutex<Pool>>,
    cookies: Arc<Mutex<std::collections::VecDeque<String>>>,
}
fn head<'a>(h: &'a HeaderMap, k: &str) -> Option<&'a str> {
    let mut values = h.get_all(k).iter();
    let v = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(v)
}
impl App {
    fn user(&self, h: &HeaderMap, issue: bool) -> Option<(String, Option<String>)> {
        let id = match &self.config.auth {
            Auth::Local => {
                let mut cookies = self.cookies.lock().unwrap();
                let cookie = head(h, "cookie").and_then(|v| {
                    v.split(';')
                        .find_map(|kv| kv.trim().strip_prefix("kilnLocal="))
                });
                if let Some(k) = cookie.filter(|k| cookies.iter().any(|s| s == k)) {
                    return Some((hash(k), None));
                }
                if !issue {
                    return None;
                }
                let k = token();
                if cookies.len() >= 256 {
                    cookies.pop_front();
                }
                cookies.push_back(k.clone());
                return Some((hash(&k), Some(k)));
            }
            Auth::Tail(users) => {
                let id = head(h, "tailscale-user-login")?;
                if !users.iter().any(|s| s == id) {
                    return None;
                }
                id.to_owned()
            }
            Auth::Site(secret) => {
                let id = head(h, "x-kiln-user")?;
                let key = head(h, "x-kiln-gateway")?;
                if id.is_empty()
                    || id.len() > 128
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._:@-".contains(&b))
                    || !bool::from(secret.as_bytes().ct_eq(key.as_bytes()))
                {
                    return None;
                }
                format!("site/{id}")
            }
        };
        Some((hash(&id), None))
    }
}
async fn route(
    State(app): State<App>,
    method: Method,
    uri: Uri,
    h: HeaderMap,
    body: Bytes,
) -> Response {
    let cfg = &app.config;
    let path = uri.path();
    if head(&h, "host") != Some(&cfg.host) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if method == Method::GET && path == "/healthz" {
        return "ready\n".into_response();
    }
    let Some((key, cookie)) = app.user(&h, method == Method::GET && path == "/") else {
        return StatusCode::FORBIDDEN.into_response();
    };
    if method == Method::GET {
        let (mime, bytes) = match path {
            "/" if cfg.boot["task"] == true => (
                "text/html; charset=utf-8",
                include_str!("../../public/task.html"),
            ),
            "/task.js" if cfg.boot["task"] == true => {
                ("text/javascript", include_str!("../../public/task.js"))
            }
            "/functions" if cfg.boot["task"] == true => {
                return Json(
                    cfg.boot["functions"]
                        .as_object()
                        .unwrap()
                        .keys()
                        .collect::<Vec<_>>(),
                )
                .into_response();
            }
            "/" if cfg.boot["nixos"] == true => (
                "text/html; charset=utf-8",
                include_str!("../../public/nixos.html"),
            ),
            "/" if cfg.console => (
                "text/html; charset=utf-8",
                include_str!("../../public/terminal.html"),
            ),
            "/terminal.js" if cfg.console => {
                ("text/javascript", include_str!("../../public/terminal.js"))
            }
            "/xterm.mjs" if cfg.console => (
                "text/javascript",
                include_str!("../../../web/node_modules/@xterm/xterm/lib/xterm.mjs"),
            ),
            "/xterm.css" if cfg.console => (
                "text/css",
                include_str!("../../../web/node_modules/@xterm/xterm/css/xterm.css"),
            ),
            "/" => (
                "text/html; charset=utf-8",
                include_str!("../../public/index.html"),
            ),
            "/style.css" => ("text/css", include_str!("../../public/style.css")),
            "/viewer.js" => ("text/javascript", include_str!("../../public/viewer.js")),
            "/favicon.ico" => return StatusCode::NO_CONTENT.into_response(),
            "/pool" => return Json(app.pool.lock().unwrap().counts(&key)).into_response(),
            _ => return StatusCode::NOT_FOUND.into_response(),
        };
        let mut res=([("content-type",mime),("cache-control","no-store"),("referrer-policy","no-referrer"),("x-content-type-options","nosniff"),("content-security-policy","default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")],bytes).into_response();
        if let Some(v) = cookie {
            res.headers_mut().insert(
                "set-cookie",
                format!("kilnLocal={v}; Path=/; HttpOnly; SameSite=Strict")
                    .parse()
                    .unwrap(),
            );
        }
        return res;
    }
    if cfg.boot["task"] == true && method == Method::POST && path == "/invoke" {
        if (h.contains_key("origin") && head(&h, "origin") != Some(&cfg.origin))
            || head(&h, "content-type").and_then(|v| v.split(';').next())
                != Some("application/json")
        {
            return StatusCode::FORBIDDEN.into_response();
        }
        return tasks::invoke(app, key, body).await;
    }
    if cfg.console || method != Method::POST {
        return StatusCode::NOT_FOUND.into_response();
    }
    let local = head(&h, "origin") == Some(&cfg.origin);
    if !local && (path != "/mcp" || h.contains_key("origin")) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let content = head(&h, "content-type")
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("");
    let mut rpc_id = Value::Null;
    let msg = match (path, content) {
        ("/offer", "application/sdp") => {
            let Ok(sdp) = std::str::from_utf8(&body) else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            if !sdp.starts_with("v=0")
                || !sdp.contains("m=video ")
                || !sdp.contains("m=application ")
            {
                return StatusCode::BAD_REQUEST.into_response();
            }
            json!({"sdp":sdp})
        }
        ("/mcp", "application/json") if body.len() <= 16384 => {
            let Ok(req) = serde_json::from_slice::<Value>(&body) else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            if req["jsonrpc"] != "2.0" {
                return StatusCode::BAD_REQUEST.into_response();
            }
            rpc_id = req["id"].clone();
            match req["method"].as_str().unwrap_or(""){
                "initialize"=>return Json(json!({"jsonrpc":"2.0","id":rpc_id,"result":{"protocolVersion":"2025-06-18","serverInfo":{"name":"kiln-qwen","version":"1"},"capabilities":{"tools":{}}}})).into_response(),
                "ping"=>return Json(json!({"jsonrpc":"2.0","id":rpc_id,"result":{}})).into_response(),
                s if s.starts_with("notifications/")=>return StatusCode::ACCEPTED.into_response(),
                "tools/call"|"tools/list"=>json!({"rpc":req}),
                _=>return Json(json!({"jsonrpc":"2.0","id":rpc_id,"error":{"code":-32601,"message":"Unsupported method"}})).into_response()
            }
        }
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    if cfg.graphical {
        let machine = if path == "/offer" {
            // A full pool can be draining an expired lease. Never retry a
            // control call: only waiting for a seat is side-effect free.
            let mut machine = None;
            for i in 0..24 {
                if i > 0 {
                    sleep(Duration::from_millis(100)).await;
                }
                machine = app.pool.lock().unwrap().desktop(key.clone(), true);
                if machine.is_some() {
                    break;
                }
            }
            machine
        } else {
            app.pool.lock().unwrap().desktop(key, false)
        };
        if path == "/mcp" {
            let mut r = None;
            if let Some((desktop, _)) = machine {
                let rpc = &msg["rpc"];
                let method = rpc["method"].as_str().unwrap().to_owned();
                let params = rpc["params"].clone();
                r = tokio::spawn(async move { desktop.mcp(&method, params).await })
                    .await
                    .ok()
                    .and_then(Result::ok);
            }
            return Json(if let Some(value)=r{json!({"jsonrpc":"2.0","id":rpc_id,"result":value})}
                else{json!({"jsonrpc":"2.0","id":rpc_id,"error":{"code":-32000,"message":"Desktop unavailable, under manual control or busy. Do not retry input blindly."}})}).into_response();
        }
        if let Some((d, kind)) = machine {
            match timeout(
                Duration::from_secs(10),
                d.connect(msg["sdp"].as_str().unwrap()),
            )
            .await
            {
                Ok(Ok(sdp)) => {
                    return (
                        [
                            ("x-kiln-start", kind),
                            ("content-type", "application/sdp"),
                            ("cache-control", "no-store"),
                        ],
                        sdp,
                    )
                        .into_response();
                }
                Ok(Err(e)) => eprintln!("WebRTC negotiation: {e}"),
                _ => eprintln!("WebRTC deadline"),
            }
        }
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    StatusCode::NOT_FOUND.into_response()
}
#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> std::io::Result<()> {
    let port = int("PORT", 14175, 1024, 65535) as u16;
    let cfg = Arc::new(Config::new(port));
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&cfg.dir)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(cfg.dir.join(".broker"))?;
    FileExt::try_lock_exclusive(&lock)?;
    let pool = Arc::new(Mutex::new(Pool::new(cfg.clone())));
    let app = App {
        config: cfg.clone(),
        pool: pool.clone(),
        cookies: Arc::default(),
    };
    // Compile the kernel and prime the early checkpoint before admission.
    // Never bind a user, invoke a handler or retain the preparatory guest.
    if cfg.boot["appImage"].is_string() && cfg.warm == 0 && var("KILN_PREPARE", "1") == "1" {
        let mut guest = pool::Task::take(&app, token())
            .ok_or_else(|| std::io::Error::other("preparation launch failed"))?;
        timeout(Duration::from_secs(60), guest.ready(&cfg))
            .await
            .map_err(|_| std::io::Error::other("preparation timeout"))?
            .map_err(std::io::Error::other)?;
        drop(guest);
    }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let router = Router::new()
        .route("/tty", axum::routing::get(terminal::upgrade))
        .fallback(route)
        .layer(DefaultBodyLimit::max(48000))
        .with_state(app);
    let workers = pool.clone();
    let tick_ms = if cfg.boot["task"] == true { 25 } else { 150 };
    tokio::spawn(async move {
        loop {
            workers.lock().unwrap().tick();
            sleep(Duration::from_millis(tick_ms)).await
        }
    });
    println!("Kiln Rust broker {}", cfg.origin);
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let draining = pool.clone();
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            tokio::select! {_=term.recv()=>{},_=tokio::signal::ctrl_c()=>{}}
            draining.lock().unwrap().stopping()
        })
        .await?;
    while pool.lock().unwrap().len() > 0 {
        sleep(Duration::from_millis(100)).await
    }
    Ok(())
}

#[cfg(test)]
mod admission_tests {
    use super::*;
    fn site() -> App {
        let cfg = Arc::new(Config {
            auth: Auth::Site("s".repeat(32)),
            origin: "https://site.example".into(),
            host: "site.example".into(),
            console: false,
            graphical: true,
            preload: false,
            dir: PathBuf::new(),
            persist: false,
            limit: 2,
            warm: 0,
            idle: Duration::from_secs(3),
            park: Duration::ZERO,
            boot: Value::Null,
        });
        App {
            config: cfg.clone(),
            pool: Arc::new(Mutex::new(Pool::new(cfg))),
            cookies: Arc::default(),
        }
    }
    #[test]
    fn authenticated_identity_is_stable_and_distinct() {
        let site = site();
        let mut h = HeaderMap::new();
        h.insert("x-kiln-user", "alice".parse().unwrap());
        assert!(site.user(&h, true).is_none());
        h.insert("x-kiln-gateway", "s".repeat(32).parse().unwrap());
        let key = site.user(&h, false).unwrap().0;
        assert_eq!(key, site.user(&h, true).unwrap().0);
        h.insert("x-kiln-user", "bob".parse().unwrap());
        assert_ne!(key, site.user(&h, false).unwrap().0);
        h.append("x-kiln-user", "alice".parse().unwrap());
        assert!(site.user(&h, false).is_none());
        h.insert("x-kiln-user", "../guest".parse().unwrap());
        assert!(site.user(&h, false).is_none());
    }
    #[test]
    fn input_coordinates_are_bounded() {
        assert!(desktop::valid(1, 1023, 639));
        assert!(!desktop::valid(1, 1024, 0));
        assert!(!desktop::valid(1, 0, 640));
        assert!(desktop::valid(2, 1, 1));
        assert!(!desktop::valid(2, 0, 1));
        assert!(!desktop::valid(2, 6, 1));
        assert!(!desktop::valid(3, 0, 0));
        assert!(!desktop::valid(3, 65536, 1));
        assert!(!desktop::valid(3, 80, 2));
        assert!(!desktop::valid(4, 1, 1));
    }
    #[tokio::test]
    async fn wrong_origin_cannot_allocate() {
        let site = site();
        let mut h = HeaderMap::new();
        h.insert("host", "site.example".parse().unwrap());
        h.insert("origin", "https://other.example".parse().unwrap());
        h.insert("x-kiln-user", "alice".parse().unwrap());
        h.insert("x-kiln-gateway", "s".repeat(32).parse().unwrap());
        for endpoint in ["/offer", "/mcp"] {
            let res = route(
                State(site.clone()),
                Method::POST,
                endpoint.parse().unwrap(),
                h.clone(),
                Bytes::new(),
            )
            .await;
            assert_eq!(res.status(), StatusCode::FORBIDDEN)
        }
        assert_eq!(site.pool.lock().unwrap().len(), 0)
    }
}
