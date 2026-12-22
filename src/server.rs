//! Serves the screen and passes messages between it and the engine. Only this computer can reach it,
//! and only a window that was opened by the launcher: every request needs a secret cookie.

use std::convert::Infallible;
use std::io;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::{self, HeaderName, HeaderValue};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::Response;
use axum::serve::ListenerExt;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use bytes::Bytes;
use futures_util::{StreamExt, stream};
use hmac::{Hmac, KeyInit, Mac};
use reqwest::Url;
use rust_embed::Embed;
use serde_json::{Value, json};
use sha2::Sha256;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::time::{Instant, MissedTickBehavior, interval_at, sleep, timeout};

use crate::engine::Engine;
use crate::files::{is_text, mime_of, safe_path};
use crate::host::{Host, on_disk};
use crate::programs;
use crate::providers::ModelError;

/// The screen. The parts of the JavaScript engine that Rust replaces stay out.
#[derive(Embed)]
#[folder = "app/"]
#[exclude = "engine/engine.js"]
#[exclude = "engine/providers/*"]
struct App;

const PAGE_RULES: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' data: blob:; frame-src 'self'; manifest-src 'self'; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PREVIEW_RULES: &str = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock";
const SAMPLE_RULES: &str = "sandbox allow-scripts allow-forms allow-modals allow-popups";
const FILE_RULES: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
const MAX_BODY: usize = 90 * 1024 * 1024;
const PLAIN: &str = "text/plain; charset=utf-8";
const JSON: &str = "application/json";

struct Shared {
    engine: Arc<Engine>,
    port: u16,
    token: String,
    secret: [u8; 32],
    /// How many windows are open.
    screens: watch::Sender<usize>,
    stop: watch::Sender<bool>,
}

pub struct Server {
    pub engine: Arc<Engine>,
    pub port: u16,
    /// Opens the app. It holds the secret, so it is only for the window.
    pub url: String,
    shared: Arc<Shared>,
    task: JoinHandle<()>,
}

fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system has random numbers");
    bytes
}
/// Compares without telling through its speed how much was right.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && std::hint::black_box(a.bytes().zip(b.bytes()).fold(0, |all, (x, y)| all | (x ^ y))) == 0
}

impl Server {
    pub fn start(listener: TcpListener, host: Host) -> io::Result<Self> {
        let port = listener.local_addr()?.port();
        let engine = Engine::new(host);
        engine.start();
        let shared =
            Arc::new(Shared { engine: engine.clone(), port, token: URL_SAFE_NO_PAD.encode(random::<24>()), secret: random(), screens: watch::Sender::new(0), stop: watch::Sender::new(false) });
        let url = format!("http://127.0.0.1:{port}/?t={}", shared.token);
        let app = Router::new().fallback(answer).with_state(shared.clone());
        let mut stop = shared.stop.subscribe();
        // Small pieces of text have to leave at once.
        let listener = listener.tap_io(|io| drop(io.set_nodelay(true)));
        let task = tokio::spawn(async move {
            let ended = axum::serve(listener, app).with_graceful_shutdown(async move { drop(stop.wait_for(|s| *s).await) }).await;
            if let Err(e) = ended {
                crate::log::error(&format!("The server ended: {e}"));
            }
        });
        Ok(Server { engine, port, url, shared, task })
    }
    /// Comes back when no window has been open for this long and nothing is being worked on.
    pub async fn idle(&self, after: Duration) {
        let mut screens = self.shared.screens.subscribe();
        loop {
            let _ = screens.wait_for(|n| *n == 0).await;
            tokio::select! {
                _ = screens.wait_for(|n| *n > 0) => {}
                () = sleep(after) => if !self.engine.is_busy() { return },
            }
        }
    }
    /// Stops everything that is being worked on, saves it, and ends all connections.
    pub async fn close(mut self) {
        self.engine.stop_all();
        let saved = async {
            while self.engine.is_busy() {
                sleep(Duration::from_millis(10)).await;
            }
        };
        let _ = timeout(Duration::from_secs(3), saved).await;
        self.shared.stop.send_replace(true);
        if timeout(Duration::from_secs(1), &mut self.task).await.is_err() {
            self.task.abort();
        }
    }
}

/* ---------- Answers ---------- */

type Extra<'a> = &'a [(HeaderName, &'a str)];

fn send(code: StatusCode, body: impl Into<Body>, kind: &str, extra: Extra) -> Response {
    let mut res = Response::new(body.into());
    *res.status_mut() = code;
    let always = [(header::CONTENT_TYPE, kind), (header::X_CONTENT_TYPE_OPTIONS, "nosniff"), (header::REFERRER_POLICY, "no-referrer")];
    for (name, value) in always.iter().chain(extra).filter(|(_, v)| !v.is_empty()) {
        if let Ok(value) = HeaderValue::from_str(value) {
            res.headers_mut().insert(name.clone(), value);
        }
    }
    res
}
fn no(code: StatusCode, why: impl Into<Body>) -> Response {
    send(code, why, PLAIN, &[])
}
fn not_found() -> Response {
    no(StatusCode::NOT_FOUND, "Not found.")
}
fn as_json(code: StatusCode, value: &Value, extra: Extra) -> Response {
    send(code, value.to_string(), JSON, extra)
}
fn refuse(code: StatusCode, why: &str) -> Response {
    as_json(code, &json!({ "error": why }), &[])
}
fn typed(name: &str) -> String {
    if is_text(name) { format!("{}; charset=utf-8", mime_of(name)) } else { mime_of(name).into() }
}

/// Undoes %20 and the like. Nothing when that gives no proper text.
fn decoded(text: &str) -> Option<String> {
    let (mut out, mut bytes) = (Vec::with_capacity(text.len()), text.bytes());
    while let Some(b) = bytes.next() {
        out.push(if b == b'%' {
            let mut digit = || char::from(bytes.next()?).to_digit(16);
            u8::try_from(digit()? * 16 + digit()?).ok()?
        } else {
            b
        });
    }
    String::from_utf8(out).ok()
}
/// Letters, digits and a few signs stay, everything else is written as %XX.
fn encoded(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

impl Shared {
    /// The pass that opens the files of one conversation in the preview, and nothing else.
    fn pass(&self, id: &str) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.secret).expect("any length is fine");
        mac.update(id.as_bytes());
        let mut pass = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        pass.truncate(32);
        pass
    }
    fn preview(&self, id: &str) -> String {
        format!("/preview/{}/{id}/", self.pass(id))
    }
    fn is_ours(&self, host: &str) -> bool {
        host.strip_prefix("127.0.0.1:").or_else(|| host.strip_prefix("localhost:")).is_some_and(|p| p == self.port.to_string())
    }
    /// Is this a window that the launcher opened, and is it this page that asks?
    fn may_enter(&self, headers: &HeaderMap) -> Result<(), &'static str> {
        let text = |name| headers.get(name).map(|v: &HeaderValue| v.to_str().unwrap_or("?"));
        let name = format!("strum_{}=", self.port);
        let cookie = text(header::COOKIE).unwrap_or_default().split(';').find_map(|c| c.trim_start().strip_prefix(&name)).unwrap_or_default();
        if !same(cookie, &self.token) {
            return Err("Open Strum with its launcher, so that this window gets access.");
        }
        let site = text(HeaderName::from_static("sec-fetch-site")).is_none_or(|s| matches!(s, "" | "same-origin" | "none"));
        let origin = text(header::ORIGIN).is_none_or(|o| o.is_empty() || self.is_ours(o.strip_prefix("http://").unwrap_or(o)));
        if site && origin { Ok(()) } else { Err("Not from here.") }
    }
}

async fn answer(State(app): State<Arc<Shared>>, req: Request) -> Response {
    let host = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or_default();
    if !app.is_ours(host) {
        return no(StatusCode::MISDIRECTED_REQUEST, "Wrong address.");
    }
    // The same rules for "..", "." and "\" as in a browser.
    let target = req.uri().path_and_query().map_or("/", |p| p.as_str());
    let url = Url::parse("http://strum").and_then(|u| u.join(target));
    let Some((url, path)) = url.ok().and_then(|u| decoded(u.path()).map(|p| (u, p))) else { return no(StatusCode::BAD_REQUEST, "Bad address.") };
    let asked = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());

    // Results shown in the preview frame. They get no cookie and cannot reach anything else here:
    // the address itself is the pass, and it opens the files of one conversation only.
    if let Some(rest) = path.strip_prefix("/preview/") {
        return preview(&app, rest).await;
    }
    // The sample's finished page. It is part of the app and holds nothing private, so it needs no pass.
    if path.starts_with("/sample/result/") {
        let Some(file) = App::get(&path[1..]) else { return not_found() };
        return send(StatusCode::OK, file.data, &typed(&path), &[(header::CONTENT_SECURITY_POLICY, SAMPLE_RULES), (header::CACHE_CONTROL, "no-cache"), (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")]);
    }
    // The launcher opens /?t=SECRET once. That sets the cookie and hides the secret again.
    if path == "/"
        && let Some(t) = asked("t")
    {
        if !same(&t, &app.token) {
            return no(StatusCode::FORBIDDEN, "This link is no longer valid. Start Strum again.");
        }
        let cookie = format!("strum_{}={}; HttpOnly; SameSite=Strict; Path=/", app.port, app.token);
        return send(StatusCode::FOUND, Body::empty(), "", &[(header::LOCATION, "/"), (header::SET_COOKIE, &cookie)]);
    }
    if let Err(why) = app.may_enter(req.headers()) {
        return no(StatusCode::FORBIDDEN, why);
    }
    if path == "/api/events" {
        return events(&app);
    }
    if let Some(command) = path.strip_prefix("/api/") {
        let command = format!("{} {command}", req.method());
        return api(app, command, asked("id").or_else(|| asked("job")).unwrap_or_default(), req).await;
    }
    if let Some(rest) = path.strip_prefix("/files/") {
        return file(&app, rest, asked("save").is_some()).await;
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return no(StatusCode::METHOD_NOT_ALLOWED, "No.");
    }
    screen(&path)
}

/// One file of the app itself.
fn screen(path: &str) -> Response {
    let name = path.trim_matches('/');
    let name = if name.is_empty() { "index.html" } else { name };
    let Some(file) = App::get(name).filter(|_| !name.contains("..")) else { return not_found() };
    let kind = match name.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    };
    // This tells the page that there is an engine behind it.
    let body = if name.ends_with(".html") { Bytes::from(String::from_utf8_lossy(&file.data).replacen("<html ", "<html data-host=\"server\" ", 1)) } else { Bytes::from(file.data.into_owned()) };
    let keep = if name.ends_with(".woff2") { "max-age=31536000" } else { "no-cache" };
    send(StatusCode::OK, body, kind, &[(header::CACHE_CONTROL, keep), (header::CONTENT_SECURITY_POLICY, PAGE_RULES)])
}

async fn read(app: &Shared, id: &str, name: &str) -> Option<Vec<u8>> {
    let (host, id, name) = (app.engine.host.clone(), id.to_string(), name.to_string());
    on_disk(move || host.read_file(&id, &name)).await.ok()
}
/// What the conversation says about a file: its type.
async fn kind_of(app: &Shared, id: &str, name: &str) -> Result<Option<String>, ModelError> {
    app.engine.session(id, |s| s.files.get(name).map(|f| f.get("mime").and_then(Value::as_str).unwrap_or_default().to_string())).await
}

async fn preview(app: &Shared, rest: &str) -> Response {
    let mut parts = rest.splitn(3, '/');
    let (pass, id, name) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
    if !same(pass, &app.pass(id)) {
        return not_found();
    }
    let name = safe_path(if name.is_empty() { "index.html" } else { name });
    let Some(bytes) = read(app, id, &name).await else { return not_found() };
    let mime = kind_of(app, id, &name).await.ok().flatten().filter(|m| m.starts_with("image/")).unwrap_or_else(|| typed(&name));
    send(StatusCode::OK, bytes, &mime, &[(header::CONTENT_SECURITY_POLICY, PREVIEW_RULES), (header::CACHE_CONTROL, "no-store"), (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")])
}

/// A file as it is, never as a page that could run.
async fn file(app: &Shared, rest: &str, save: bool) -> Response {
    let (id, name) = rest.split_once('/').unwrap_or((rest, ""));
    let mime = match kind_of(app, id, name).await {
        Ok(Some(mime)) => mime,
        Ok(None) => return not_found(),
        Err(e) => return no(StatusCode::INTERNAL_SERVER_ERROR, e.message),
    };
    let Some(bytes) = read(app, id, name).await else { return not_found() };
    let shown = ["image/", "audio/", "video/"].iter().any(|k| mime.starts_with(k)) || mime.ends_with("pdf");
    let attached = if save { format!("attachment; filename*=UTF-8''{}", encoded(name.rsplit('/').next().unwrap_or(name))) } else { String::new() };
    send(StatusCode::OK, bytes, if shown { &mime } else { PLAIN }, &[(header::CACHE_CONTROL, "no-cache"), (header::CONTENT_SECURITY_POLICY, FILE_RULES), (header::CONTENT_DISPOSITION, &attached)])
}

/* ---------- Events ---------- */

/// Counts one open window for as long as its stream lives.
struct Seat(Arc<Shared>);
impl Seat {
    fn take(app: &Arc<Shared>) -> Self {
        app.screens.send_modify(|n| *n += 1);
        Seat(app.clone())
    }
}
impl Drop for Seat {
    fn drop(&mut self) {
        self.0.screens.send_modify(|n| *n -= 1);
    }
}

fn events(app: &Arc<Shared>) -> Response {
    let (first, news) = app.engine.listen();
    let mut beat = interval_at(Instant::now() + Duration::from_secs(20), Duration::from_secs(20));
    beat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let rest = stream::unfold((news, beat, app.stop.subscribe(), Seat::take(app)), |(mut news, mut beat, mut stop, seat)| async move {
        let out = tokio::select! {
            biased;
            _ = stop.wait_for(|s| *s) => return None,
            line = news.recv() => {
                // Whatever is waiting goes out together.
                let mut out = format!("data: {}\n\n", line?);
                while out.len() < 256 * 1024 && let Ok(line) = news.try_recv() {
                    out += &format!("data: {line}\n\n");
                }
                out
            }
            _ = beat.tick() => ": still here\n\n".into(),
        };
        Some((out, (news, beat, stop, seat)))
    });
    let all = stream::once(async move { format!("data: {first}\n\n") }).chain(rest).map(|text| Ok::<_, Infallible>(Bytes::from(text)));
    send(StatusCode::OK, Body::from_stream(all), "text/event-stream", &[(header::CACHE_CONTROL, "no-store")])
}

/* ---------- Commands ---------- */

const GETS: [&str; 3] = ["GET state", "GET session", "GET others"];
const POSTS: [&str; 11] = ["POST run", "POST stop", "POST redo", "POST rename", "POST remove", "POST key", "POST check", "POST setup", "POST settings", "POST rankings", "POST reveal"];

async fn api(app: Arc<Shared>, command: String, asked: String, req: Request) -> Response {
    let post = POSTS.contains(&command.as_str());
    if !post && !GETS.contains(&command.as_str()) {
        return refuse(StatusCode::NOT_FOUND, "No such command.");
    }
    let mut body = json!({});
    if post {
        if !req.headers().get(header::CONTENT_TYPE).is_some_and(|t| t.as_bytes().starts_with(JSON.as_bytes())) {
            return refuse(StatusCode::UNSUPPORTED_MEDIA_TYPE, "JSON only.");
        }
        // Too much is still read to the end, but not kept. Otherwise the window would only see a broken connection.
        let (mut all, mut size, mut data) = (Vec::new(), 0, req.into_body().into_data_stream());
        while let Some(piece) = data.next().await {
            let Ok(piece) = piece else { return refuse(StatusCode::BAD_REQUEST, "The request was cut off.") };
            size += piece.len();
            if size > MAX_BODY {
                all = Vec::new();
            } else {
                all.extend_from_slice(&piece);
            }
        }
        if size > MAX_BODY {
            return refuse(StatusCode::PAYLOAD_TOO_LARGE, "The attached files are too big. The limit is about 60 MB.");
        }
        if !all.is_empty() {
            let Ok(sent) = serde_json::from_slice(&all) else { return refuse(StatusCode::BAD_REQUEST, "That is not proper JSON.") };
            body = sent;
        }
    }
    // A task of its own finishes even if the window is closed in the middle of it.
    match tokio::spawn(async move { command_for(&app, &command, body, &asked).await }).await {
        Ok(Ok(value)) => as_json(StatusCode::OK, &value, &[(header::CACHE_CONTROL, "no-store")]),
        Ok(Err(e)) => refuse(StatusCode::BAD_REQUEST, &e.message),
        Err(_) => refuse(StatusCode::INTERNAL_SERVER_ERROR, "Something went wrong inside Strum. The file log.txt in the folder .strum says more."),
    }
}

async fn command_for(app: &Shared, command: &str, mut body: Value, asked: &str) -> Result<Value, ModelError> {
    let engine = &app.engine;
    let text = |name: &str| body[name].as_str().unwrap_or_default().to_string();
    let bad = |e: serde_json::Error| ModelError::other(format!("This request is not right: {e}"));
    let folder = |id: String| async move {
        let custom = engine.save_to();
        engine.session(&id, |s| engine.host.folder_for(&s.id, &s.title, s.created_at, &custom)).await
    };
    Ok(match command {
        "GET state" => engine.state(),
        "GET others" => json!(engine.others(asked)),
        "GET session" => {
            let folder = folder(asked.into()).await?;
            let mut s = engine.session(asked, |s| serde_json::to_value(s)).await?.map_err(bad)?;
            s["preview"] = json!(app.preview(asked));
            s["folder"] = json!(folder.to_string_lossy());
            s
        }
        "POST run" => {
            let at = engine.run(serde_json::from_value(body.take()).map_err(bad)?).await?;
            json!({ "sessionId": at.session_id, "runId": at.run_id, "preview": app.preview(&at.session_id) })
        }
        "POST redo" => json!(engine.redo(serde_json::from_value(body.take()).map_err(bad)?).await?),
        "POST stop" => {
            engine.stop(&text("runId"));
            json!({})
        }
        "POST rename" => {
            engine.rename(&text("id"), &text("title")).await?;
            json!({})
        }
        "POST remove" => {
            engine.remove(&text("id")).await?;
            json!({})
        }
        "POST key" => json!({ "status": engine.set_key(&text("id"), &text("key")).await? }),
        "POST check" => json!({ "status": engine.check_connection(&text("id"), true).await? }),
        "POST setup" => json!({ "cmd": engine.setup(&text("id"), &text("step"))? }),
        "POST settings" => {
            engine.set_settings(body.as_object().cloned().unwrap_or_default()).await?;
            json!({})
        }
        "POST rankings" => engine.refresh_rankings().await?,
        _ => {
            let dir = folder(text("id")).await?;
            std::fs::create_dir_all(&dir)?;
            programs::reveal(&dir)?;
            json!({ "dir": dir.to_string_lossy() })
        }
    })
}
