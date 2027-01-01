use crate::desktop::Desktop;
use crate::{
    Config,
    terminal::{Console, Link},
    token,
};
use serde_json::{Value, json};
use std::sync::atomic::Ordering::Acquire;
use std::{
    collections::HashMap,
    env, fs, io,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};
struct Sockets(PathBuf);
impl Drop for Sockets {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
struct Machine {
    sockets: Option<Sockets>,
    desktop: Option<Arc<Desktop>>,
    console_ready: bool,
    console: Option<Arc<Console>>,
    child: Child,
    tx: mpsc::SyncSender<Value>,
    rx: mpsc::Receiver<Value>,
    epoch: u64,
    ready: bool,
    started: Instant,
    inactive: Option<Instant>,
    sleeping: Option<Instant>,
    closing: Option<Instant>,
    scratch: Option<PathBuf>,
    preload: bool,
    preloading: bool,
    frozen: bool,
}
impl Machine {
    fn launch(c: &Config, disk: Option<PathBuf>, spare: bool) -> io::Result<Self> {
        let task = c.boot["task"] == true;
        let sockets = if task {
            use std::os::unix::fs::DirBuilderExt;
            let dir = PathBuf::from(format!("/tmp/kt-{}", token()));
            fs::DirBuilder::new().mode(0o700).create(&dir)?;
            Some(Sockets(dir))
        } else {
            None
        };
        let desktop = if c.graphical {
            Some(Desktop::create(
                c.boot["ip"].as_str().unwrap().parse().unwrap(),
                c.boot["fps"].as_u64().unwrap(),
            )?)
        } else {
            None
        };
        let mut command = {
            let mut cmd = Command::new(
                env::var_os("KILN_HOST_BIN")
                    .unwrap_or_else(|| "build/wasm-host/target/release/kiln-wasm-host".into()),
            );
            if c.boot["nixos"] == true {
                let root = PathBuf::from(c.boot["nixosDir"].as_str().unwrap());
                cmd.arg(root.join(if task && c.boot["appImage"].is_string() {
                    "app.cpio"
                } else if task {
                    "task.cpio"
                } else {
                    "init.cpio"
                }))
                .arg("--disk")
                .arg(root.join("store"));
                if let Some(s) = &sockets {
                    cmd.args(["--append", "kiln.sessions=1 quiet"]);
                    if c.persist {
                        cmd.arg("--late-data")
                            .arg(s.0.join("bind"))
                            .args(["--append", "kiln.late=1"]);
                    }
                } else {
                    cmd.args([
                        "--append",
                        "systemd.getty_auto=0 systemd.show_status=0 quiet",
                    ]);
                }
                let apps = c.boot["apps"].as_str().unwrap();
                if !apps.is_empty() {
                    cmd.arg("--disk")
                        .arg(apps)
                        .args(["--append", "kiln.apps=1"]);
                }
                if task && let Some(path) = c.boot["appImage"].as_str() {
                    cmd.arg("--disk")
                        .arg(path)
                        .args(["--append", "kiln.snapshot=1"]);
                }
            } else {
                cmd.args([
                    "build/kiln.cpio",
                    "--disk",
                    "build/workstation.erofs",
                    "--append",
                    if c.graphical {
                        "kiln.distro=kiln-desktop kiln.sessions=1"
                    } else {
                        "kiln.distro=kiln-agent"
                    },
                ]);

                if c.boot["nix"] == true {
                    cmd.args([
                        "--disk",
                        "build/nix/packages.erofs",
                        "--append",
                        "kiln.nix=1",
                    ]);
                }
            }
            cmd.arg("--mem").arg(c.boot["mem"].to_string());
            if let Some(path) = &disk {
                cmd.arg("--data").arg(path);
            }
            cmd
        };
        command.env_clear();
        if let Some(s) = &sockets {
            command.env("KILN_SESSIONS_SOCKET", s.0.join("agent"));
        }
        for name in [
            "KILN_CHUNK_STORE",
            "KILN_CHUNK_CACHE_MIB",
            "KILN_INDEX_SHA256",
            "KILN_IMAGE_STATS",
        ] {
            if let Some(v) = env::var_os(name) {
                command.env(name, v);
            }
        }
        if c.boot["nixos"] == true {
            command.env(
                "KILN_KERNEL",
                PathBuf::from(c.boot["nixosDir"].as_str().unwrap()).join("vmlinux.wasm"),
            );
            command.env("KILN_WASM_COMPACT", c.boot["compact"].as_str().unwrap());
            if c.boot["checkpoint"] == true {
                command.env("KILN_WASM_CHECKPOINT", c.dir.join("checkpoint"));
            }
        }
        if let Some(d) = &desktop {
            command
                .env("KILN_DISPLAY_SOCKET", d.video.dir.join("output"))
                .env("KILN_INPUT_SOCKET", d.video.dir.join("input"))
                .env("KILN_SESSIONS_SOCKET", d.video.dir.join("sessions"));
        }
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::process::CommandExt;
            let supervisor = std::process::id();
            // A broker failure must not leave a stopped guest holding its disk.
            unsafe {
                command.pre_exec(move || {
                    if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0
                        || libc::getppid() != supervisor as i32
                    {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }
        let mut child = command
            .env("PATH", env::var_os("PATH").unwrap_or_default())
            .env("LANG", "C.UTF-8")
            .env("KILN_WASM_CACHE", c.dir.join("compiled"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()?;
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, inputs) = mpsc::sync_channel::<Value>(5);
        let (events, rx) = mpsc::channel();
        let console = Some(Console::wire(
            stdin,
            stdout,
            inputs,
            events,
            c.boot["nixos"] == true,
        ));
        let m = Self {
            sockets,
            desktop,
            console_ready: false,
            console,
            child,
            tx,
            rx,
            epoch: 0,
            ready: false,
            started: Instant::now(),
            inactive: None,
            sleeping: None,
            closing: None,
            scratch: if spare { disk } else { None },
            preload: spare && c.preload,
            preloading: false,
            frozen: false,
        };
        Ok(m)
    }
    fn signal(&self, sig: i32) -> bool {
        // The child is held unreaped while the pool mutex protects its PID.
        unsafe { libc::kill(self.child.id() as libc::pid_t, sig) == 0 }
    }
    fn stop(&mut self) {
        if self.closing.is_some() {
            return;
        }
        if self.sleeping.take().is_some() || self.frozen {
            self.signal(libc::SIGCONT);
        }
        self.closing = Some(Instant::now());
        if self.tx.try_send(json!({"stop":true})).is_err() {
            self.signal(libc::SIGTERM);
        }
    }
    fn update(&mut self, c: &Config) -> bool {
        if matches!(self.child.try_wait(), Ok(Some(_))) {
            if let Some(f) = &self.scratch {
                let _ = fs::remove_file(f);
            }
            return false;
        }
        for msg in self.rx.try_iter() {
            if msg["ready"] == true {
                self.console_ready = true;
                self.ready = !c.graphical;
                if !c.graphical {
                    eprintln!("console ready in {} ms", self.started.elapsed().as_millis());
                }
            }
        }
        if let Some(d) = &self.desktop {
            let bytes = if self.sleeping.is_some() {
                0
            } else {
                rss(self.child.id())
            };
            d.rss
                .store((bytes >> 20) as u32, std::sync::atomic::Ordering::Relaxed);
            if self.preloading
                && d.agent.browser_state() == "Chromium ready"
                && d.video.browser_visible()
            {
                self.ready = true;
                self.preloading = false;
                eprintln!(
                    "browser painted in {} ms",
                    self.started.elapsed().as_millis()
                );
            }
            if !self.ready
                && !self.preloading
                && self.console_ready
                && d.video.attached.load(Acquire)
                && d.video.painted.load(Acquire)
                && d.video.terminal_visible()
            {
                if self.preload {
                    self.preloading = true;
                    let d = d.clone();
                    tokio::spawn(async move {
                        if d.agent.launch().await.is_err() {
                            d.dead.store(true, std::sync::atomic::Ordering::Release);
                        }
                    });
                } else {
                    self.ready = true;
                }
                eprintln!(
                    "desktop ready in {} ms, {} KiB",
                    self.started.elapsed().as_millis(),
                    bytes / 1024
                );
            }
            if d.occupied() {
                self.inactive = None
            } else if self.epoch > 0 && self.inactive.is_none() {
                self.inactive = Some(Instant::now())
            }
            if d.dead.load(Acquire) {
                self.stop()
            }
        } else if let Some(ref con) = self.console {
            if con.active.load(std::sync::atomic::Ordering::Acquire) {
                self.inactive = None
            } else if self.epoch > 0 && self.inactive.is_none() {
                self.inactive = Some(Instant::now())
            }
        }
        if let Some(t) = self.closing {
            if t.elapsed() > Duration::from_secs(13) {
                let _ = self.child.kill();
            }
        } else if !self.ready
            && self.started.elapsed() > Duration::from_secs(if self.preloading { 240 } else { 120 })
        {
            self.stop();
        } else if let Some(t) = self.sleeping {
            if t.elapsed() >= c.park {
                self.stop()
            }
        } else if self.inactive.is_some_and(|t| t.elapsed() >= c.idle) {
            if c.park.is_zero() {
                self.stop()
            } else if self.signal(libc::SIGSTOP) {
                self.sleeping = Some(Instant::now());
            }
        }
        true
    }
}
pub struct Pool {
    config: Arc<Config>,
    users: HashMap<String, Machine>,
    tasks: std::collections::HashSet<String>,
    spares: Vec<Machine>,
    retry: Instant,
    shutdown: bool,
}
impl Pool {
    pub fn new(config: Arc<Config>) -> Self {
        Self {
            config,
            users: HashMap::new(),
            tasks: Default::default(),
            spares: vec![],
            retry: Instant::now(),
            shutdown: false,
        }
    }
    pub fn stopping(&mut self) {
        self.shutdown = true;
        for m in self.spares.iter_mut().chain(self.users.values_mut()) {
            m.stop()
        }
    }
    pub fn len(&self) -> usize {
        self.tasks.len() + self.users.len() + self.spares.len()
    }
    pub fn counts(&self, user: &str) -> Value {
        json!({"parked":u8::from(self.users.get(user).is_some_and(|m|m.sleeping.is_some())),
        "warm":self.spares.iter().filter(|m|m.ready).count()})
    }
    pub fn tick(&mut self) {
        let c = &self.config;
        self.users.retain(|_, m| m.update(c));
        let prior = self.spares.len();
        self.spares.retain_mut(|m| m.update(c));
        // A preboot is single use. Freeze only after all guest devices
        // and the requested screen are ready. No identities are shared.
        for s in &mut self.spares {
            if s.ready && !s.frozen && s.closing.is_none() {
                s.frozen = s.signal(libc::SIGSTOP);
            }
        }
        if self.spares.len() < prior {
            self.retry = self.retry.max(Instant::now() + Duration::from_secs(5));
        }
        if !self.shutdown
            && self.len() < c.limit
            && self.spares.len() < c.warm
            && Instant::now() >= self.retry
        {
            let disk = (c.persist && c.boot["task"] != true)
                .then(|| c.dir.join(format!(".spare-{}.img", token())));
            match Machine::launch(c, disk, true) {
                Ok(m) => self.spares.push(m),
                Err(e) => {
                    eprintln!("preboot failed: {e}");
                    self.retry = Instant::now() + Duration::from_secs(10);
                }
            }
        }
    }
    pub fn desktop(&mut self, key: String, allow: bool) -> Option<(Arc<Desktop>, &'static str)> {
        let m = self.machine(key, allow)?;
        if m.closing.is_some() || (!allow && m.sleeping.is_some()) {
            return None;
        }
        let mode = if m.sleeping.is_some() {
            "resume"
        } else if m.epoch != 0 {
            "join"
        } else if m.ready {
            "warm"
        } else {
            "cold"
        };
        if m.sleeping.take().is_some() && !m.signal(libc::SIGCONT) {
            return None;
        }
        m.epoch += 1;
        m.inactive = None;
        Some((m.desktop.clone()?, mode))
    }
    pub fn terminal(&mut self, key: String) -> Option<Link> {
        let m = self.machine(key, true)?;
        if m.closing.is_some() {
            return None;
        }
        let console = m.console.clone()?;
        if console
            .active
            .swap(true, std::sync::atomic::Ordering::AcqRel)
        {
            return None;
        }
        let link = Link {
            console,
            tx: m.tx.clone(),
            mode: if m.sleeping.is_some() {
                "resume"
            } else if m.epoch != 0 {
                "join"
            } else if m.ready {
                "warm"
            } else {
                "cold"
            },
        };
        if m.sleeping.take().is_some() && !m.signal(libc::SIGCONT) {
            return None;
        }
        m.epoch += 1;
        m.inactive = None;
        Some(link)
    }
    fn machine(&mut self, key: String, allocate: bool) -> Option<&mut Machine> {
        if self.shutdown {
            return None;
        }
        if self.users.contains_key(&key) {
            return self.users.get_mut(&key);
        }
        if !allocate {
            return None;
        }
        let disk = self
            .config
            .persist
            .then(|| self.config.dir.join(format!("{key}.img")));
        let exists = disk.as_ref().is_some_and(|p| p.exists());
        let slot = self
            .spares
            .iter()
            .position(|m| m.ready && m.closing.is_none())
            .or_else(|| {
                self.spares.iter().position(|m| {
                    m.closing.is_none() && m.scratch.as_ref().is_none_or(|p| p.is_file())
                })
            });
        let machine = if let Some(i) = slot.filter(|_| !exists) {
            let m = &mut self.spares[i];
            if let (Some(src), Some(dst)) = (&m.scratch, &disk) {
                // Same inode and already-open descriptor. No copying, no replacement.
                fs::hard_link(src, dst).ok()?;
                if fs::remove_file(src).is_err() {
                    // Do not reassign an inode after publishing a tenant path.
                    m.stop();
                    return None;
                }
                m.scratch = None;
            }
            if m.frozen && !m.signal(libc::SIGCONT) {
                m.stop();
                return None;
            }
            m.frozen = false;
            self.spares.swap_remove(i)
        } else {
            if self.len() >= self.config.limit {
                self.retry = Instant::now() + Duration::from_secs(8);
                if let Some(m) = self.spares.last_mut() {
                    m.stop()
                } else if let Some(m) = self
                    .users
                    .values_mut()
                    .filter(|m| m.sleeping.is_some())
                    .min_by_key(|m| m.sleeping)
                {
                    m.stop()
                }
                return None;
            }
            Machine::launch(&self.config, disk, false).ok()?
        };
        self.users.insert(key.clone(), machine);
        self.users.get_mut(&key)
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn rss(pid: u32) -> u64 {
    let mut info = std::mem::MaybeUninit::<libc::proc_taskinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_taskinfo>() as i32;
    // macOS fills a complete task record on a successful full-size read.
    unsafe {
        if libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTASKINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        ) == size
        {
            info.assume_init().pti_resident_size
        } else {
            0
        }
    }
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn rss(pid: u32) -> u64 {
    fs::read_to_string(format!("/proc/{pid}/status"))
        .ok()
        .and_then(|s| {
            s.lines().find_map(|l| {
                l.strip_prefix("VmRSS:")?
                    .split_whitespace()
                    .next()?
                    .parse::<u64>()
                    .ok()
            })
        })
        .unwrap_or(0)
        * 1024
}

// A checked-out guest can only be destroyed, never returned to the reserve.
pub struct Task {
    pool: Arc<std::sync::Mutex<Pool>>,
    key: String,
    machine: Machine,
    pub warm: bool,
}
impl Task {
    pub fn take(app: &crate::App, key: String) -> Option<Self> {
        let mut p = app.pool.lock().unwrap();
        if p.shutdown || p.tasks.contains(&key) {
            return None;
        }
        let mut m = if let Some(i) = p
            .spares
            .iter()
            .position(|m| m.ready && m.closing.is_none())
            .or_else(|| p.spares.iter().position(|m| m.closing.is_none()))
        {
            p.spares.swap_remove(i)
        } else {
            if p.len() >= p.config.limit {
                return None;
            }
            Machine::launch(&p.config, None, false)
                .map_err(|e| eprintln!("task launch: {e}"))
                .ok()?
        };
        let warm = m.ready;
        if m.frozen {
            m.signal(libc::SIGCONT);
            m.frozen = false;
        }
        p.tasks.insert(key.clone());
        Some(Self {
            pool: app.pool.clone(),
            key,
            machine: m,
            warm,
        })
    }
    pub async fn ready(&mut self, c: &Config) -> Result<PathBuf, String> {
        loop {
            if !self.machine.update(c) {
                return Err("Guest failed to boot".into());
            }
            if self.machine.ready {
                return Ok(self.machine.sockets.as_ref().unwrap().0.clone());
            }
            tokio::time::sleep(Duration::from_millis(3)).await;
        }
    }
    pub fn pid(&self) -> u32 {
        self.machine.child.id()
    }
    pub fn resident(&self) -> u64 {
        rss(self.machine.child.id())
    }
}
impl Drop for Task {
    fn drop(&mut self) {
        let _ = self.machine.child.kill();
        let _ = self.machine.child.wait();
        self.pool.lock().unwrap().tasks.remove(&self.key);
    }
}
