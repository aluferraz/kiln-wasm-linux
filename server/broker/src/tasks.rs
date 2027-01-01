//! Operator-selected guest entrypoints. No client input reaches a host shell.
use super::*;
use crate::{agent::execute, pool::Task};
use std::time::Instant;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
};

pub fn registry() -> Value {
    let v: Value = match env::var_os("KILN_FUNCTIONS") {
        Some(p) => serde_json::from_slice(&fs::read(p).expect("read function registry"))
            .expect("function registry JSON"),
        None => json!({
            "identity":{"workspace":"temporary","argv":["/run/busybox","cat","/proc/sys/kernel/random/boot_id"]},
            "read":{"workspace":"readonly","argv":["/run/busybox","cat","count"]},
            "echo":{"workspace":"temporary","argv":["/run/busybox","cat"]},
            "counter":{"workspace":"state","argv":["/run/busybox","sh","-ec","n=0; if test -s state; then read -r n <state; fi; echo $((n+1)) >state; echo $((n+1))"]},
            "disk-counter":["/run/busybox","sh","-ec","n=0; if test -f count; then read -r n < count; fi; echo $((n+1)) >count; echo $((n+1))"]
        }),
    };
    let map = v.as_object().expect("expected function map");
    assert!(!map.is_empty());
    for (name, spec) in map {
        if let Some(obj) = spec.as_object() {
            assert!(
                obj.len() == 2
                    && matches!(
                        spec["workspace"].as_str(),
                        Some("readonly" | "private" | "temporary" | "state")
                    )
            );
        }
        let args = spec
            .get("argv")
            .unwrap_or(spec)
            .as_array()
            .expect("expected guest argv");
        assert!(
            !name.is_empty()
                && name.len() <= 64
                && args.len() < 2048
                && args
                    .first()
                    .and_then(Value::as_str)
                    .is_some_and(|v| !v.is_empty())
        );
        assert!(
            args.iter()
                .map(|a| {
                    let s = a.as_str().expect("expected guest argument");
                    assert!(!s.contains('\0'));
                    s.len() + 1
                })
                .sum::<usize>()
                < 64000
        );
    }
    v
}
async fn run(
    mut guest: Task,
    c: &Config,
    key: &str,
    spec: &Value,
    input: &str,
    start: Instant,
) -> Result<Value, String> {
    let args: Vec<_> = spec
        .get("argv")
        .unwrap_or(spec)
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    let mode = spec["workspace"].as_str().unwrap_or("private");
    let bind = c.persist && matches!(mode, "private" | "readonly");
    let state = c.dir.join(format!("{key}.state"));
    let dir = guest.ready(c).await?;
    let ready = start.elapsed().as_micros();
    let agent = dir.join("agent");
    if bind {
        let mut sock = UnixStream::connect(dir.join("bind"))
            .await
            .map_err(|_| "Disk unavailable")?;
        let path = c.dir.join(format!("{key}.img"));
        let filename = path.to_str().ok_or("Invalid state path")?;
        if filename.contains('\n') {
            return Err("Invalid state path".into());
        }
        sock.write_all(format!("{filename}\n").as_bytes())
            .await
            .map_err(|_| "Disk bind failed")?;
        let mut ok = [0; 3];
        sock.read_exact(&mut ok)
            .await
            .map_err(|_| "Disk bind failed")?;
        if &ok != b"OK\n"
            || execute(&agent, "/", &["/run/attach", mode], "").await?["exitCode"] != 0
        {
            return Err("Disk mount failed".into());
        }
    }
    if mode == "state" {
        let bytes = match fs::read(&state) {
            Ok(b) if c.persist => b,
            Ok(_) => vec![],
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
            Err(_) => return Err("Failed to read state".into()),
        };
        let restored =
            agent::pipe(&agent, "/work", &["/run/busybox", "tee", "state"], &bytes).await?;
        if restored.0 != bytes || restored.2 != 0 {
            return Err("Failed to restore state".into());
        }
    }
    let bound = start.elapsed().as_micros();
    let mut result = execute(&agent, "/work", &args, input).await?;
    let done = start.elapsed().as_micros();
    if bind
        && execute(&agent, "/", &["/run/busybox", "umount", "/work"], "").await?["exitCode"] != 0
    {
        return Err("Disk unmount failed".into());
    }
    if mode == "state" && c.persist && result["exitCode"] == 0 {
        let (bytes, _, code, _) =
            agent::pipe(&agent, "/work", &["/run/busybox", "cat", "state"], &[]).await?;
        if code != 0 || bytes.len() > 65536 {
            return Err("Invalid state or over 64 KiB".into());
        }
        save(&state, &bytes).map_err(|_| "State write failed")?;
    }
    result["workerRssBytes"] = guest.resident().into();
    result["warm"] = guest.warm.into();
    drop(guest);
    result["timingUs"] = json!({"ready":ready,"bind":bound-ready,"execute":done-bound,"dispose":start.elapsed().as_micros()-done,"total":start.elapsed().as_micros()});
    Ok(result)
}
pub async fn invoke(app: App, key: String, body: Bytes) -> Response {
    let start = Instant::now();
    let Ok(Value::Object(msg)) = serde_json::from_slice(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if msg
        .keys()
        .any(|s| !matches!(s.as_str(), "function" | "stdin"))
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let input = match msg.get("stdin") {
        None => "",
        Some(Value::String(s)) => s,
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let Some(spec) = msg
        .get("function")
        .and_then(Value::as_str)
        .and_then(|n| app.config.boot["functions"].get(n))
    else {
        return StatusCode::BAD_REQUEST.into_response();
    };

    let Some(guest) = Task::take(&app, key.clone()) else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let pid = guest.pid();
    let ceiling = app.config.boot["rssMiB"].as_u64().unwrap() << 20;
    let request = timeout(
        Duration::from_millis(app.config.boot["timeout"].as_u64().unwrap()),
        run(guest, &app.config, &key, spec, input, start),
    );
    tokio::pin!(request);
    let mut sample = tokio::time::interval(Duration::from_millis(25));
    let result = loop {
        tokio::select! {
            outcome=&mut request=>break outcome,
            _=sample.tick()=>if pool::rss(pid)>ceiling{
                return (StatusCode::SERVICE_UNAVAILABLE,"Worker memory budget exceeded").into_response();
            }
        }
    };
    match result {
        Ok(Ok(v)) => ([("cache-control", "no-store")], Json(v)).into_response(),
        Ok(Err(e)) => {
            eprintln!("invocation: {e}");
            (StatusCode::BAD_GATEWAY, e).into_response()
        }
        Err(_) => StatusCode::GATEWAY_TIMEOUT.into_response(),
    }
}

// Rename is the commit point. The lease serializes writers per identity.
fn save(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    let tmp = path.with_extension(token());
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&tmp, path)?;
        fs::File::open(path.parent().unwrap())?.sync_all()
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

// Images contain executable guest state. The operator supplies a trusted,
// immutable release including this manifest. Reject mixed generations.
pub fn validate_image(path: &str) {
    use std::path::Path;
    let dir = PathBuf::from(var("KILN_NIXOS_DIR", "build/nixos"));
    let apps = PathBuf::from(env::var_os("KILN_APPS").expect("missing application store"));
    let manifest: Value =
        serde_json::from_slice(&fs::read(format!("{path}.json")).expect("read app manifest"))
            .expect("invalid app manifest");
    assert_eq!(manifest["format"], "KILNAP02");
    for (name, file) in [
        ("kernel", dir.join("vmlinux.wasm")),
        ("initrd", dir.join("app.cpio")),
        ("system", dir.join("store/index.bin")),
        ("apps", apps.join("index.bin")),
        ("image", Path::new(path).to_owned()),
    ] {
        let mut input = fs::File::open(file).expect("missing release file");
        let mut digest = Sha256::new();
        std::io::copy(&mut input, &mut digest).expect("hash release file");
        assert_eq!(
            manifest[name],
            format!("{:x}", digest.finalize()),
            "incompatible {name}"
        );
    }
}
