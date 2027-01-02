//! Only the background runtime owns credentials or performs daemon I/O.
use crate::{Command, Event, field, rows};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Request,
    body::{Bytes, Incoming},
    client::conn::http1,
};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use std::{
    env, fs,
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use tokio::{
    net::UnixStream,
    sync::mpsc::{self, UnboundedSender},
    time::timeout,
};
type Result<T> = std::result::Result<T, String>;
type Sink = std::sync::Arc<dyn Fn(Event) + Send + Sync>;
pub const OFFLINE: &str = "The daemon is offline. Start capcomd and try again.";
const WAIT: Duration = Duration::from_secs(15);

pub fn arg(name: &str) -> Option<String> {
    env::args()
        .skip_while(|s| s != name)
        .nth(1)
        .filter(|s| !s.is_empty())
}
fn var(k: &str) -> Option<String> {
    env::var(k).ok().filter(|s| !s.is_empty())
}
fn expand(path: String) -> PathBuf {
    if let Some(p) = path.strip_prefix("~/") {
        PathBuf::from(env::var_os("HOME").unwrap_or_default()).join(p)
    } else {
        path.into()
    }
}
#[derive(Clone)]
pub struct Connection {
    socket: PathBuf,
    token_file: PathBuf,
    isolated: bool,
}
/// A picture's path that is a web page on this Mac, with when it was put there: "page:1700#/a/index.html".
pub const PAGE: &str = "page:";
/// What a page looks like, as Quick Look draws it: its styles and pictures, none of its scripts' reach.
async fn page(file: &str) -> Result<Vec<u8>> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let next = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("capcomd-page-{}-{next}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(err)?;
    let (to, from) = (dir.clone(), file.to_owned());
    let mut child = std::process::Command::new("/usr/bin/qlmanage")
        .args(["-t", "-s", "1280", "-o"])
        .arg(&to)
        .arg(from)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(err)?;
    // A page that never settles isn't waited for.
    let drawn = timeout(Duration::from_secs(15), async {
        while matches!(child.try_wait(), Ok(None)) {
            tokio::time::sleep(Duration::from_millis(60)).await
        }
    })
    .await;
    if drawn.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let name = std::path::Path::new(file).file_name().unwrap_or_default();
    let bytes = std::fs::read(dir.join(format!("{}.png", name.to_string_lossy())));
    let _ = std::fs::remove_dir_all(&dir);
    drawn.map_err(|_| "The page took too long to draw")?;
    bytes.map_err(err)
}
impl Connection {
    pub fn new() -> Self {
        let home = var("CAPCOMD_HOME").map(expand);
        let socket = arg("-capcomd.socketPath");
        let token = arg("-capcomd.tokenPath");
        let isolated = socket.is_some()
            || token.is_some()
            || arg("-capcomd.backdrop").is_some()
            || arg("-capcomd.deskControl").is_some()
            || arg("--verify-desktop").is_some();
        if isolated {
            return Self {
                socket: socket.map(expand).expect("test socket required"),
                token_file: token.map(expand).expect("test token path required"),
                isolated,
            };
        }
        let dir = home.unwrap_or_else(|| expand("~/.capcomd".into()));
        Self {
            socket: var("CAPCOMD_HARNESS_SOCKET")
                .map(expand)
                .unwrap_or_else(|| dir.join("harness.sock")),
            token_file: dir.join("app-token"),
            isolated,
        }
    }
    pub fn preferences(&self) -> PathBuf {
        self.token_file.with_file_name("desktop.json")
    }
    fn token(&self) -> Result<String> {
        if !self.isolated
            && let Some(t) = var("CAPCOMD_TOKEN")
        {
            return Ok(t);
        }
        fs::read_to_string(&self.token_file)
            .ok()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .ok_or("Connect this Mac to capcomd.".into())
    }
    pub fn check_login_connection(&self) -> Result<()> {
        if self.isolated
            || ["CAPCOMD_HOME", "CAPCOMD_TOKEN", "CAPCOMD_HARNESS_SOCKET"]
                .iter()
                .any(|k| var(k).is_some())
        {
            return Err("Automatic sign-in is unavailable for an overridden connection.".into());
        }
        Ok(())
    }

    fn login(&self, provider: &str, place: &str) -> Result<()> {
        self.check_login_connection()?;
        if !matches!(provider, "claude" | "codex" | "fx" | "env")
            || !matches!(place, "docker" | "boxd")
        {
            return Err("Unknown account or sandbox.".into());
        }
        let task = match provider {
            "env" => format!("env build --sandbox {place}"),
            _ => format!("auth login {provider} --sandbox {place}"),
        };
        // The script contains no credentials. The provider CLI handles sign-in
        // in an interactive login shell, and the daemon reports the result.
        use std::os::unix::fs::DirBuilderExt;
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_err(err)?
            .as_nanos();
        let dir = env::temp_dir().join(format!("capcomd-login-{}-{nonce}", std::process::id()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(err)?;
        let path = dir.join(if provider == "env" {
            "Set up.command"
        } else {
            "Sign in.command"
        });
        let launch = || -> Result<()> {
            let mut script = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o700)
                .open(&path)
                .map_err(err)?;
            writeln!(
                script,
                r#"#!/bin/zsh -l
/bin/rm -f -- "$0"
/bin/rmdir -- "$0:h"
capcomd {task}
rc=$?
if (( rc == 0 )); then
    echo 'Done. You can close this window.'
else
    echo "That failed (exit $rc)."
fi
exit $rc"#
            )
            .map_err(err)?;
            drop(script);
            if !std::process::Command::new("/usr/bin/open")
                .args(["-a", "Terminal"])
                .arg(&path)
                .status()
                .map_err(err)?
                .success()
            {
                return Err("Could not open Terminal.".into());
            }
            Ok(())
        };
        let result = launch();
        if result.is_err() {
            let _ = fs::remove_file(path);
            let _ = fs::remove_dir(dir);
        }
        result
    }
    fn setup(&self, install: bool, login: bool) -> Result<()> {
        if self.isolated
            || var("CAPCOMD_TOKEN").is_some()
            || var("CAPCOMD_HARNESS_SOCKET").is_some()
        {
            return Err("Pairing is disabled for an overridden connection.".into());
        }
        let mut candidates: Vec<_> = var("CAPCOMD_CLI").map(expand).into_iter().collect();
        candidates
            .extend(["/opt/homebrew/bin/capcomd", "/usr/local/bin/capcomd"].map(PathBuf::from));
        if let Some(dir) = var("CAPCOMD_INSTALL_DIR") {
            candidates.push(expand(dir).join("capcomd"))
        }
        if let Some(dir) = var("NPM_CONFIG_PREFIX").or_else(|| var("npm_config_prefix")) {
            candidates.push(expand(dir).join("bin/capcomd"))
        }
        candidates.extend(
            [
                "~/.capcomd/bin/capcomd",
                "~/.bun/bin/capcomd",
                "~/.npm-global/bin/capcomd",
                "~/.local/bin/capcomd",
            ]
            .map(|p| expand(p.into())),
        );
        let cli = candidates
            .into_iter()
            .find(|p| p.is_file())
            .unwrap_or_else(|| PathBuf::from("capcomd"));
        // A Finder launch does not inherit the shell PATH. Include the CLI's
        // directory so a Homebrew or Bun installation can find its runtime.
        let mut parts = vec![
            expand("~/.bun/bin".into()),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ];
        if let Some(dir) = cli.parent().filter(|p| p.is_absolute()) {
            parts.insert(0, dir.into());
        }
        parts.extend(
            env::split_paths(&env::var_os("PATH").unwrap_or_default()).filter(|p| p.is_absolute()),
        );
        let mut cmd = std::process::Command::new(cli);
        cmd.env("PATH", env::join_paths(parts).map_err(err)?);
        if install {
            cmd.args(["service", "install", "--json"]);
            if !login {
                cmd.arg("--no-login");
            }
        } else {
            cmd.args(["clients", "pair", "--app", "mac-app", "--json"]);
        }
        let output = cmd
            .current_dir(env::var_os("HOME").unwrap_or_default())
            .output()
            .map_err(|_| "Install the capcomd CLI, then try again.")?;
        if !output.status.success() {
            return Err("capcomd could not complete setup. Check the CLI and try again.".into());
        }
        if !install {
            let data: Value = serde_json::from_slice(&output.stdout)
                .map_err(|_| "Unexpected pairing response")?;
            let token = field(&data, "token");
            if data["ok"] != true || !token.starts_with("cch_") {
                return Err("No app token returned".into());
            }
            save(&self.token_file, token.as_bytes())?;
        }
        Ok(())
    }
    async fn request(
        &self,
        path: &str,
        payload: Option<(&'static str, &Value)>,
    ) -> Result<Incoming> {
        let payload = payload.map(|(method, value)| {
            let body = if value.is_null() {
                (Bytes::new(), "")
            } else {
                (Bytes::from(value.to_string()), "application/json")
            };
            (method, body.0, body.1)
        });
        self.call(path, payload).await
    }
    /// The app reads a file itself: it is the one the user gave it to. A folder is only pointed at.
    async fn attach(&self, path: PathBuf, folder: bool) -> Result<Value> {
        if folder {
            let at = serde_json::json!({"path":path});
            return self.json("files/local", Some(("POST", &at))).await;
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let to = format!("files?name={}", crate::seg(&name));
        let bytes = tokio::task::spawn_blocking(move || std::fs::read(path))
            .await
            .map_err(err)?
            .map_err(|_| "Can't be read")?;
        let sent = async {
            let body = ("POST", Bytes::from(bytes), "application/octet-stream");
            decode(self.call(&to, Some(body)).await?).await
        };
        timeout(Duration::from_secs(120), sent)
            .await
            .map_err(|_| "Took too long")?
    }
    async fn call(
        &self,
        path: &str,
        payload: Option<(&'static str, Bytes, &'static str)>,
    ) -> Result<Incoming> {
        if self.isolated && path.starts_with(crate::CLOUD) {
            return Err("Cloud sign-in is unavailable in an isolated test session.".into());
        }
        let token = self.token()?;
        let stream = UnixStream::connect(&self.socket)
            .await
            .map_err(|_| OFFLINE)?;
        let (mut tx, conn) = http1::handshake(TokioIo::new(stream)).await.map_err(err)?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        let mut req = Request::builder()
            .uri(format!("/v1/{path}"))
            .header("Host", "localhost")
            .header("Authorization", format!("Bearer {token}"));
        let mut body = Bytes::new();
        if let Some((method, bytes, kind)) = payload {
            let key = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            req = req.method(method).header(
                "Idempotency-Key",
                format!("desk-{}-{key}", std::process::id()),
            );
            if !kind.is_empty() {
                body = bytes;
                req = req.header("Content-Type", kind);
            }
        }
        let response = tx
            .send_request(req.body(Full::new(body)).map_err(err)?)
            .await
            .map_err(err)?;
        let status = response.status();
        if status.is_success() {
            return Ok(response.into_body());
        }
        if status.as_u16() == 401 {
            return Err("The app token was refused. Pair this Mac again.".into());
        }
        let value = decode(response.into_body()).await.unwrap_or_default();
        Err(value["message"]
            .as_str()
            .unwrap_or(status.canonical_reason().unwrap_or("Request failed"))
            .to_owned())
    }
    async fn media_bytes(&self, path: &str) -> Result<Bytes> {
        // One of the user's own, not sent yet.
        if path.starts_with('/') {
            let path = path.to_owned();
            return tokio::task::spawn_blocking(move || std::fs::read(path))
                .await
                .map_err(err)?
                .map(Bytes::from)
                .map_err(err);
        }
        let most = if path.starts_with("files/") {
            crate::files::MOST_BYTES as usize
        } else {
            5 * 1024 * 1024
        };
        timeout(WAIT, async {
            let body = self.request(path, None).await?;
            Ok::<_, String>(
                Limited::new(body, most)
                    .collect()
                    .await
                    .map_err(err)?
                    .to_bytes(),
            )
        })
        .await
        .map_err(|_| "Media request timed out")?
    }
    async fn preview(&self, path: &str, sharp: bool) -> Result<rune::Pixels> {
        let bytes = match path.strip_prefix(PAGE).and_then(|p| p.split_once('#')) {
            Some((_, file)) => page(file).await?.into(),
            None => self.media_bytes(path).await?,
        };
        let (wide, high) = if sharp { (3200, 2400) } else { (1280, 960) };
        tokio::task::spawn_blocking(move || {
            let limits = rune::image::ImageLimits::new()
                .with_max_source_pixels(60_000_000)
                .with_max_source_alloc(256 * 1024 * 1024)
                .with_max_pixels(u64::from(wide * high))
                .with_first_frame_only(true);
            let (w, h, rgba) =
                rune::image::raster_rgba_contain(&bytes, wide, high, limits).map_err(err)?;
            let pixels = rune::Pixels::new();
            pixels.set(w, h, rgba);
            Ok(pixels)
        })
        .await
        .map_err(err)?
    }
    async fn json(&self, path: &str, payload: Option<(&'static str, &Value)>) -> Result<Value> {
        timeout(
            if path == "runs" && payload.is_some() {
                Duration::from_secs(120)
            } else {
                WAIT
            },
            async { decode(self.request(path, payload).await?).await },
        )
        .await
        .map_err(|_| "Timed out waiting for capcomd")?
    }
    // A fresh lifecycle connection replays the entire current snapshot, including
    // pending approvals. Never merge an incomplete snapshot into a previous one.
    async fn feed(
        &self,
        id: &str,
        live: bool,
        thread: bool,
        sink: &Sink,
        slots: &std::sync::Arc<tokio::sync::Semaphore>,
    ) -> Result<bool> {
        let mut path = format!(
            "streams/{}/events?feed=lifecycle&activity=1",
            crate::seg(id)
        );
        if thread {
            path.push_str("&thread=1&internal=1")
        }
        let mut permit = Some(slots.acquire().await.map_err(err)?);
        let mut body = timeout(WAIT, self.request(&path, None))
            .await
            .map_err(|_| "Feed timeout")??;
        let mut buf = Vec::new();
        let mut approvals = Vec::new();
        while let Some(chunk) = timeout(Duration::from_secs(45), body.frame())
            .await
            .map_err(|_| "Feed stalled")?
        {
            if let Ok(bytes) = chunk.map_err(err)?.into_data() {
                buf.extend_from_slice(&bytes);
            }
            if buf.len() > 8 * 1024 * 1024 {
                return Err("Oversized lifecycle event".into());
            }
            while let Some(end) = buf.windows(2).position(|w| w == b"\n\n") {
                let frame = String::from_utf8_lossy(&buf[..end]);
                let read = |prefix: &str| {
                    frame
                        .lines()
                        .find_map(|l| l.strip_prefix(prefix))
                        .unwrap_or("")
                        .trim()
                };
                let name = read("event:");
                if !name.is_empty() {
                    let data: Value = serde_json::from_str(read("data:")).map_err(err)?;
                    match name {
                        "agent.thread_item_changed" if thread => {
                            sink(Event::Item(id.into(), data["data"]["item"].clone()))
                        }
                        "run.completed" | "run.failed" | "run.cancelled" => {
                            sink(Event::Notice(id.into(), crate::notices::Kind::Finished))
                        }
                        "agent.paused" if data["data"]["result"]["limit"] == "quota" => {
                            sink(Event::Notice(id.into(), crate::notices::Kind::Limit))
                        }
                        "snapshot.approvals" => approvals = rows(&data["approvals"]).to_vec(),
                        "snapshot.end" => {
                            permit.take();
                            let pending = approvals.iter().any(|v| v["status"] == "pending");
                            sink(Event::Approvals(id.into(), std::mem::take(&mut approvals)));
                            if !thread && !live && !pending {
                                return Ok(false);
                            }
                        }
                        "approval.requested" | "approval.decided" => return Ok(true),
                        _ => (),
                    }
                }
                buf.drain(..end + 2);
            }
        }
        Err("Stream closed".into())
    }
}
pub fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(err)?;
    let result = file.write_all(bytes).and_then(|()| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result.map_err(err)
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
async fn decode(body: Incoming) -> Result<Value> {
    let bytes = Limited::new(body, 32 * 1024 * 1024)
        .collect()
        .await
        .map_err(err)?
        .to_bytes();
    if bytes.is_empty() {
        Ok(Value::Null)
    } else {
        serde_json::from_slice(&bytes).map_err(err)
    }
}
pub fn start(
    conn: Connection,
    send: impl Fn(Event) + Send + Sync + 'static,
) -> UnboundedSender<Command> {
    let (tx, rx) = mpsc::unbounded_channel();
    let sink: Sink = std::sync::Arc::new(send);
    std::thread::spawn(move || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(dispatch(conn, sink, rx));
    });
    tx
}

async fn dispatch(conn: Connection, sink: Sink, mut rx: mpsc::UnboundedReceiver<Command>) {
    let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(6));
    let mut timer = tokio::time::interval(Duration::from_secs(2));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut feeds =
        std::collections::HashMap::<(String, bool, bool), tokio::task::JoinHandle<()>>::new();
    loop {
        let command = tokio::select! {
            item=rx.recv()=>match item{Some(c)=>c,None=>break},
            _=timer.tick()=>{sink(Event::Refresh);continue}
        };
        match command {
            Command::Watch(ids) => {
                feeds.retain(|id, job| {
                    if ids.contains(id) {
                        true
                    } else {
                        job.abort();
                        false
                    }
                });
                for (id, live, thread) in ids {
                    feeds.entry((id.clone(), live, thread)).or_insert_with(|| {
                        let (c, out, slots) = (conn.clone(), sink.clone(), slots.clone());
                        tokio::spawn(async move {
                            loop {
                                // Reconnect promptly after a decision, even on an idle run.
                                let delay = match c.feed(&id, live, thread, &out, &slots).await {
                                    Err(_) => 3000,
                                    Ok(true) => 100,
                                    Ok(false) => 60000,
                                };
                                tokio::time::sleep(Duration::from_millis(delay)).await;
                            }
                        })
                    });
                }
            }
            Command::Clip(path, audio) => {
                let (conn, out, slots) = (conn.clone(), sink.clone(), slots.clone());
                tokio::spawn(async move {
                    let Ok(_permit) = slots.acquire().await else {
                        return;
                    };
                    let res = conn
                        .media_bytes(&path)
                        .await
                        .and_then(|bytes| media_stream(&bytes, audio));
                    out(Event::Clip(path, audio, res))
                });
            }
            Command::HideNavigation(side, stamp) => {
                let out = sink.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    out(Event::HideNavigation(side, stamp))
                });
            }
            Command::Hold(stamp) => {
                let out = sink.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(550)).await;
                    out(Event::Held(stamp))
                });
            }
            Command::Shut => {
                let out = sink.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    out(Event::Shut)
                });
            }
            Command::Attach(key, path, folder) => {
                let (conn, out) = (conn.clone(), sink.clone());
                tokio::spawn(
                    async move { out(Event::Attached(key, conn.attach(path, folder).await)) },
                );
            }
            Command::Keep(path, to) => {
                let (conn, out) = (conn.clone(), sink.clone());
                tokio::spawn(async move {
                    let saved = match conn.media_bytes(&path).await {
                        Ok(bytes) => tokio::task::spawn_blocking(move || std::fs::write(to, bytes))
                            .await
                            .map_err(err)
                            .and_then(|r| r.map_err(err)),
                        Err(e) => Err(e),
                    };
                    if let Err(e) = saved {
                        out(Event::Error(format!("Couldn't save the picture: {e}")))
                    }
                });
            }
            Command::Preview(path, sharp) => {
                let (conn, out, slots) = (conn.clone(), sink.clone(), slots.clone());
                tokio::spawn(async move {
                    let Ok(_permit) = slots.acquire().await else {
                        return;
                    };
                    let res = conn.preview(&path, sharp).await;
                    out(Event::Preview(path, sharp, res))
                });
            }
            Command::Get(q) => {
                let (conn, sink, slots) = (conn.clone(), sink.clone(), slots.clone());
                tokio::spawn(async move {
                    let Ok(_permit) = slots.acquire().await else {
                        return;
                    };
                    let result = match &q {
                        crate::Query::Slice(p)
                            if p.contains("/attachments/")
                                || p.starts_with("files/")
                                || p.starts_with('/') =>
                        {
                            conn.media_bytes(p).await.map(|b| lines(&b))
                        }
                        _ => conn.json(&q.path(), None).await,
                    };
                    sink(Event::Data(q, result));
                });
            }
            Command::Post(action, path, value) => {
                let (c, send) = (conn.clone(), sink.clone());
                tokio::spawn(async move {
                    let method = match action {
                        crate::Action::Rename if value.is_null() => "DELETE",
                        crate::Action::Disconnect => "DELETE",
                        crate::Action::Rename | crate::Action::Profile(..) | crate::Action::Key => {
                            "PUT"
                        }
                        crate::Action::Sandbox(_) => "PATCH",
                        _ => "POST",
                    };
                    let request = c.json(&path, Some((method, &value)));
                    tokio::pin!(request);
                    let result = tokio::select! {
                        result=&mut request=>result,
                        _=tokio::time::sleep(Duration::from_secs(4)), if path=="runs"=>{send(Event::SlowStart);request.await}
                    };
                    send(Event::Posted(action, result));
                });
            }
            Command::Call(call, method, path, value) => {
                let (c, out) = (conn.clone(), sink.clone());
                tokio::spawn(async move {
                    let result = c.json(&path, Some((method, &value))).await;
                    out(Event::Called(call, result))
                });
            }
            Command::Login(provider, place) => {
                let (c, out) = (conn.clone(), sink.clone());
                tokio::task::spawn_blocking(move || out(Event::Login(c.login(provider, place))));
            }
            Command::Setup(install, login) => {
                let (c, out) = (conn.clone(), sink.clone());
                tokio::task::spawn_blocking(move || out(Event::Setup(c.setup(install, login))));
            }
            Command::Save(prefs) => {
                if let Err(e) = save(&conn.preferences(), &prefs) {
                    sink(Event::Error(e))
                }
            }
        }
    }
}

// Use bytes from the authenticated, size-limited endpoint. Do not hand a
// file path, playlist URL, or daemon credentials to the system player.
pub(crate) fn media_stream(bytes: &[u8], audio: bool) -> Result<rune::MediaStream> {
    let (mime, ext) = if bytes.get(4..8) == Some(b"ftyp") {
        if audio {
            ("audio/mp4", "m4a")
        } else if bytes.get(8..12) == Some(b"qt  ") {
            ("video/quicktime", "mov")
        } else {
            ("video/mp4", "mp4")
        }
    } else if audio && bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        ("audio/wav", "wav")
    } else if audio && (bytes.starts_with(b"ID3") || matches!(bytes, [255, 224..=255, ..])) {
        ("audio/mpeg", "mp3")
    } else if audio && bytes.starts_with(b"fLaC") {
        ("audio/flac", "flac")
    } else {
        return Err("Unsupported recording. Use MP4, MOV, M4A, MP3, FLAC or WAV.".into());
    };
    Ok(rune::MediaStream::from_bytes(bytes.into(), mime, ext))
}

/// A text served whole, as the lines the viewer reads.
fn lines(bytes: &[u8]) -> Value {
    let text = String::from_utf8_lossy(bytes);
    let all: Vec<_> = text
        .lines()
        .map(|l| serde_json::json!({"text":l}))
        .collect();
    serde_json::json!({"total":all.len(),"lines":all})
}
