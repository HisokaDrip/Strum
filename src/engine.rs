//! The engine: takes one request, decides who does what, runs the parts at the same time,
//! joins them, and keeps everything saved. It knows nothing about the screen.
//!
//! Everything that changes is in one place, Core, behind a lock that is held only for a moment and never while
//! waiting. Every change goes out to the screens under that same lock, so they see the changes in order.

use std::collections::{HashMap, HashSet};
use std::panic::AssertUnwindSafe;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Local, Utc};
use futures_util::stream::FuturesUnordered;
use futures_util::{FutureExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};

use crate::brief::{self, About, Attached};
use crate::catalog::{catalog, connection, is_picture_job, job};
use crate::files::{clean_svg, is_picture, is_text, mime_of, read_files, safe_path, sniff_picture};
use crate::host::{Host, from_base64, on_disk, random_id, to_base64};
use crate::js::{self, Num, clip, first, trim, truthy};
use crate::plan::{Plan, check_plan, plan_from_sketch, planner_prompt, read_json, sketch, solo};
use crate::programs;
use crate::providers::{Effort, File, Halves, Kind, ModelError, Out, Sink, Task, api, cli};
use crate::rankings::{DAY, Rankings, build_rankings, fetch_rankings};
use crate::re;
use crate::router::{Ask, Choice, Conn, Seat, choices, model_name_for, team};
use crate::runstate::{Event, FileInfo, Outcome, Part, PlanNote, Run, Session, Set, Status, Usage, reduce};
use crate::settings::Settings;

type Done = Result<(), ModelError>;

/// One line of the event stream, ready to send to every screen.
pub type Line = Arc<str>;

struct Job {
    /// Tells this job from an earlier one for the same run.
    number: u64,
    session: String,
    stop: watch::Sender<bool>,
    done: watch::Receiver<bool>,
    /// Text that waits to be sent together, so the screen stays smooth.
    buffer: Vec<(String, String)>,
    timer: bool,
}

struct Core {
    settings: Settings,
    keys: Map<String, Value>,
    connections: Vec<Conn>,
    /// One short line for each saved conversation, the newest first.
    sessions: Vec<Value>,
    rankings: Rankings,
    open: HashMap<String, Session>,
    live: HashMap<String, Job>,
    screens: Vec<UnboundedSender<Line>>,
    jobs: u64,
}

pub struct Engine {
    pub host: Arc<Host>,
    core: Mutex<Core>,
    /// One write at a time, and always of the newest state. A deleted conversation can therefore never come back.
    disk: Arc<tokio::sync::Mutex<()>>,
    checked: watch::Sender<bool>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Request {
    pub session_id: Option<String>,
    pub prompt: Value,
    pub attachments: Vec<Upload>,
    pub mode: Option<String>,
    pub priority: Option<String>,
}
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Upload {
    pub name: Option<String>,
    pub mime: Option<String>,
    pub base64: String,
}
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Redo {
    pub session_id: String,
    pub run_id: String,
    pub part_id: String,
    pub model: Option<String>,
}
/// Which run of which conversation.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub session_id: String,
    pub run_id: String,
}

/// What stays the same while a run is going.
struct Order {
    place: Place,
    prompt: String,
    mode: String,
    priority: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct State<'a> {
    settings: &'a Map<String, Value>,
    connections: &'a [Conn],
    rankings: &'a Rankings,
    team: Vec<Seat>,
    sessions: &'a [Value],
    folder: String,
    aa_key: bool,
}

pub fn now() -> i64 {
    Utc::now().timestamp_millis()
}
fn new_id() -> String {
    let mut n = now() as u64;
    let mut out = vec![];
    while n > 0 {
        out.push(b"0123456789abcdefghijklmnopqrstuvwxyz"[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default() + &random_id(6)
}
fn plain<T>(message: &str) -> Result<T, ModelError> {
    Err(ModelError::other(message))
}
fn gone() -> ModelError {
    ModelError::other("That conversation is gone.")
}
fn is_plan(conn: &str) -> bool {
    connection(conn).is_some_and(|c| c.is_plan())
}
fn is_build(job: &str) -> bool {
    matches!(job, "code" | "web")
}
/// {{file:NAME}} stands for a file in a text.
fn mark(file: &str) -> String {
    format!("{{{{file:{file}}}}}")
}
fn unique(list: impl Iterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    list.filter(|x| seen.insert(x.clone())).collect()
}

impl Core {
    fn emit(&mut self, message: &impl Serialize) {
        if self.screens.is_empty() {
            return;
        }
        match serde_json::to_string(message) {
            Ok(line) => {
                let line: Line = line.into();
                self.screens.retain(|s| s.send(line.clone()).is_ok());
            }
            Err(e) => crate::log::error(&format!("An event could not be sent: {e}")),
        }
    }
    fn ask<'a>(&'a self, priority: &'a str, av: bool, skip: Option<&'a HashSet<String>>) -> Ask<'a> {
        Ask { rankings: &self.rankings, connections: &self.connections, settings: &self.settings.0, priority, av, fallback: true, skip }
    }
    /// Everything the screen needs to draw itself, without secrets.
    fn state(&self, host: &Host) -> Value {
        json!({ "t": "state", "state": State {
            settings: &self.settings.0,
            connections: &self.connections,
            rankings: &self.rankings,
            team: team(&self.ask(self.settings.text("priority"), false, None)),
            sessions: &self.sessions,
            folder: host.output_home(self.settings.text("saveTo")).to_string_lossy().into_owned(),
            aa_key: self.keys.get("artificialanalysis").is_some_and(truthy),
        }})
    }
    fn conn(&mut self, id: &str) -> Option<&mut Conn> {
        self.connections.iter_mut().find(|c| c.id == id)
    }
    fn key(&self, id: &str) -> Option<String> {
        self.keys.get(id).and_then(Value::as_str).filter(|k| !k.is_empty()).map(String::from)
    }
    fn apply_off(&mut self) {
        for c in &mut self.connections {
            match (self.settings.is_off(&c.id), c.status.as_str()) {
                (true, "ready") => c.status = "off".into(),
                (false, "off") => c.status = "ready".into(),
                _ => {}
            }
        }
    }
    fn run(&mut self, at: &Place) -> Option<&mut Run> {
        self.open.get_mut(&at.session_id)?.runs.iter_mut().find(|r| r.id == at.run_id)
    }
    fn flush(&mut self, at: &Place) {
        let Some(job) = self.live.get_mut(&at.run_id) else { return };
        job.timer = false;
        for (id, text) in std::mem::take(&mut job.buffer) {
            self.tell(at, &Event::Text { id, text });
        }
    }
    fn tell(&mut self, at: &Place, e: &Event) {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Told<'a> {
            t: &'static str,
            session_id: &'a str,
            run_id: &'a str,
            e: &'a Event,
        }
        self.emit(&Told { t: "event", session_id: &at.session_id, run_id: &at.run_id, e });
    }
    fn tell_run(&mut self, at: &Place) {
        let Some(s) = self.open.get(&at.session_id) else { return };
        let Some(run) = s.runs.iter().find(|r| r.id == at.run_id) else { return };
        let message = json!({ "t": "run", "sessionId": s.id, "run": run, "files": s.files, "title": s.title });
        self.emit(&message);
    }
}

impl Engine {
    pub fn new(host: Host) -> Arc<Self> {
        let settings = Settings::load(host.load("settings"));
        let keys: Map<String, Value> = host.load("keys").unwrap_or_default();
        let set = |name: &str| host.env.get(name);
        let start = |c: &crate::catalog::Connection| {
            let id = c.id.clone();
            if c.is_plan() {
                return Conn { id, status: "checking".into(), detail: Some("Looking for it".into()), ..Conn::default() };
            }
            let saved = keys.get(&c.id).and_then(Value::as_str).filter(|k| !k.is_empty()).map(String::from);
            with_key(id, saved.clone().or_else(|| c.env.iter().find_map(|n| set(n))), saved.is_some(), "ready")
        };
        let mut core = Core {
            connections: catalog().connections.values().map(start).collect(),
            sessions: host.load("sessions").unwrap_or_default(),
            rankings: host.load("rankings").unwrap_or_else(|| build_rankings(None, None, None, now())),
            settings,
            keys,
            open: HashMap::new(),
            live: HashMap::new(),
            screens: vec![],
            jobs: 0,
        };
        core.apply_off();
        Arc::new(Engine { host: Arc::new(host), core: Mutex::new(core), disk: Arc::default(), checked: watch::Sender::new(false) })
    }

    /// Looks for the tools, tries the keys and gets today's scores, all in the background.
    pub fn start(self: &Arc<Self>) {
        let (ids, old) = self.with(|c| {
            let ids: Vec<String> = c.connections.iter().filter(|x| x.key.is_some() || is_plan(&x.id)).map(|x| x.id.clone()).collect();
            let checked = DateTime::parse_from_rfc3339(&c.rankings.checked).map_or(0, |d| d.timestamp_millis());
            (ids, c.settings.is_on("autoRank") && (!c.rankings.live || now() - checked > DAY))
        });
        let me = self.clone();
        tokio::spawn(async move {
            let all: FuturesUnordered<_> = ids.iter().map(|id| me.check_connection(id, is_plan(id))).collect();
            all.collect::<Vec<_>>().await;
            me.checked.send_replace(true);
            me.changed();
        });
        if old {
            let me = self.clone();
            // No internet is fine: the scores from last time are still there.
            tokio::spawn(async move { drop(me.refresh_rankings().await) });
        }
    }
    /// Waits until every connection was looked at once.
    pub async fn checked(&self) {
        let _ = self.checked.subscribe().wait_for(|done| *done).await;
    }

    fn with<T>(&self, f: impl FnOnce(&mut Core) -> T) -> T {
        f(&mut self.core.lock().unwrap_or_else(PoisonError::into_inner))
    }
    /// Writes to the disk in a thread of its own, one write after the other. A write that has begun is always finished.
    async fn disk<T: Send + 'static>(self: &Arc<Self>, f: impl FnOnce(&Engine) -> T + Send + 'static) -> T {
        let (one, me) = (self.disk.clone().lock_owned().await, self.clone());
        on_disk(move || {
            let _one = one;
            f(&me)
        })
        .await
    }

    /* ---------- The screen ---------- */

    /// The state now, and every event from now on.
    pub fn listen(&self) -> (Line, UnboundedReceiver<Line>) {
        self.with(|c| {
            let (send, receive) = unbounded_channel();
            c.screens.push(send);
            (c.state(&self.host).to_string().into(), receive)
        })
    }
    pub fn state(&self) -> Value {
        self.with(|c| c.state(&self.host)["state"].take())
    }
    fn changed(&self) {
        self.with(|c| {
            if !c.screens.is_empty() {
                let state = c.state(&self.host);
                c.emit(&state);
            }
        });
    }
    /// The folder for finished work that the person chose, if any.
    pub fn save_to(&self) -> String {
        self.with(|c| c.settings.text("saveTo").into())
    }
    /// Is anything still being worked on?
    pub fn is_busy(&self) -> bool {
        self.with(|c| !c.live.is_empty())
    }

    /* ---------- Connections, keys and settings ---------- */

    fn base(&self, id: &str) -> String {
        let own = self.host.env.get(&format!("STRUM_BASE_{}", id.to_uppercase()));
        own.or_else(|| connection(id)?.base.clone()).unwrap_or_default()
    }
    fn set_conn(&self, id: &str, change: impl FnOnce(&mut Conn)) {
        self.with(|c| {
            if let Some(conn) = c.conn(id) {
                change(conn);
            }
            c.apply_off();
        });
        self.changed();
    }
    /// Gives back the new status. "loud" also shows that it is being checked.
    pub async fn check_connection(&self, id: &str, loud: bool) -> Result<String, ModelError> {
        let Some(key) = self.with(|c| c.conn(id).map(|c| c.key.clone())) else { return plain("Unknown connection.") };
        if loud {
            self.set_conn(id, |c| (c.status, c.detail) = ("checking".into(), Some("Checking".into())));
        }
        if is_plan(id) {
            let r = cli::check_tool(id, &self.host).await;
            self.set_conn(id, |c| {
                c.installed = Some(r.path.is_some());
                c.status = if r.path.is_none() {
                    "missing"
                } else if r.ready {
                    "ready"
                } else {
                    "signin"
                }
                .into();
                c.detail = r.detail.or_else(|| Some("Not installed".into()));
                c.path = r.path.map(|p| p.to_string_lossy().into_owned());
                c.models = r.models;
            });
        } else if let Some(key) = &key {
            let r = api::check_key(id, &api::Door { key: key.clone(), base: self.base(id) }).await;
            self.set_conn(id, |c| {
                if c.key.as_ref() != Some(key) {
                    return; // It was replaced in the meantime.
                }
                (c.status, c.detail) = match r {
                    Ok(models) => {
                        c.models = models;
                        ("ready".into(), Some("The key works".into()))
                    }
                    // No internet is not the key's fault: leave it on.
                    Err(e) if matches!(e.kind, Kind::Network | Kind::Busy | Kind::Limit) => ("ready".into(), Some(e.message)),
                    Err(e) => ("problem".into(), Some(e.message)),
                };
            });
        } else {
            self.set_conn(id, |c| c.status = "missing".into());
        }
        Ok(self.with(|c| c.conn(id).map(|c| c.status.clone())).unwrap_or_default())
    }

    /// Opens a normal terminal window with the company's own install or sign-in command. Only commands from the catalogue can run.
    pub fn setup(&self, id: &str, step: &str) -> Result<String, ModelError> {
        let c = connection(id).filter(|c| c.is_plan());
        let (Some(c), Some(all)) = (
            c,
            c.and_then(|c| match step {
                "install" => Some(&c.install),
                "login" => Some(&c.login),
                _ => None,
            }),
        ) else {
            return plain("Unknown step.");
        };
        let system = if cfg!(windows) {
            "win32"
        } else if cfg!(target_os = "macos") {
            "darwin"
        } else {
            "linux"
        };
        let command = all.as_str().or_else(|| all[system].as_str()).filter(|c| !c.is_empty());
        let Some(command) = command else { return Err(ModelError::other(format!("Install {} from {}, then press Check again.", c.name, c.site))) };
        programs::terminal(command, &self.host.home).map_err(|_| ModelError::other(format!("Could not open a terminal window. Open one yourself and run: {command}")))?;
        Ok(command.into())
    }

    pub async fn set_key(self: &Arc<Self>, id: &str, key: &str) -> Result<String, ModelError> {
        let key = trim(key).to_string();
        let scores = id == "artificialanalysis";
        if !scores && connection(id).is_none_or(|c| c.is_plan()) {
            return plain("Unknown connection.");
        }
        self.with(|c| if key.is_empty() { drop(c.keys.shift_remove(id)) } else { drop(c.keys.insert(id.into(), json!(key))) });
        self.disk(|e| e.host.save("keys", &e.with(|c| c.keys.clone()))).await?;
        if scores {
            self.changed();
            if !key.is_empty() {
                self.refresh_rankings().await?;
            }
            return Ok("ready".into());
        }
        let saved = !key.is_empty();
        let used = Some(key).filter(|k| !k.is_empty()).or_else(|| connection(id)?.env.iter().find_map(|n| self.host.env.get(n)));
        let any = used.is_some();
        self.set_conn(id, |c| *c = with_key(id.into(), used, saved, "checking"));
        if any { self.check_connection(id, true).await } else { Ok("missing".into()) }
    }
    pub async fn set_settings(self: &Arc<Self>, patch: Map<String, Value>) -> Done {
        self.with(|c| c.settings.change(patch));
        self.disk(|e| e.host.save("settings", &e.with(|c| c.settings.0.clone()))).await?;
        self.with(Core::apply_off);
        self.changed();
        Ok(())
    }
    /// Gets today's scores. Tells which models are new.
    pub async fn refresh_rankings(self: &Arc<Self>) -> Result<Value, ModelError> {
        let key = self.with(|c| c.key("artificialanalysis"));
        let r = fetch_rankings(self.host.env.get("STRUM_SCORES").as_deref(), key.as_deref()).await;
        let picture_source = |r: &Rankings| r.jobs.get("image").map(|t| t.source.url.clone());
        let better = r.live || self.with(|c| picture_source(&r) != picture_source(&c.rankings));
        if better {
            self.with(|c| c.rankings = r.clone());
            self.disk(|e| e.host.save("rankings", &e.with(|c| c.rankings.clone()))).await?;
        }
        self.changed();
        if !r.live {
            let why = r.errors.and_then(|e| e.into_iter().next()).unwrap_or_default();
            return Err(ModelError::other(trim(&format!("Could not get today's scores. {why}"))));
        }
        let added: Vec<&String> = r.models.iter().filter(|m| m.is_new == Some(true)).map(|m| &m.name).collect();
        Ok(json!({ "checked": r.checked, "added": added }))
    }

    /* ---------- Conversations ---------- */

    /// Makes sure that a conversation is in memory, then works with it.
    pub async fn session<T>(self: &Arc<Self>, id: &str, f: impl FnOnce(&mut Session) -> T) -> Result<T, ModelError> {
        if !self.with(|c| c.open.contains_key(id)) {
            if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return Err(gone());
            }
            let name = id.to_string();
            self.disk(move |e| e.open(&name)).await;
        }
        self.with(|c| c.open.get_mut(id).map(f)).ok_or_else(gone)
    }
    fn open(&self, id: &str) {
        if self.with(|c| c.open.contains_key(id)) {
            return;
        }
        let Some(mut s) = self.host.load::<Session>(&format!("session-{id}")) else { return };
        // Whatever was still going when Strum was closed has stopped.
        for r in s.runs.iter_mut().filter(|r| !r.is_over()) {
            r.status = Status::Stopped;
            r.ended_at = r.ended_at.or(Some(r.started_at));
            r.parts.iter_mut().filter(|p| matches!(p.status, Status::Running | Status::Waiting)).for_each(|p| p.status = Status::Stopped);
        }
        self.with(|c| c.open.insert(id.into(), s));
    }
    async fn save(self: &Arc<Self>, id: &str) -> Done {
        let id = id.to_string();
        Ok(self.disk(move |e| e.save_now(&id)).await?)
    }
    /// Only for use inside disk(). A conversation that was deleted in the meantime is left alone.
    fn save_now(&self, id: &str) -> std::io::Result<()> {
        let written = self.with(|c| {
            let s = c.open.get_mut(id)?;
            s.updated_at = now();
            let families = unique(s.runs.iter().flat_map(|r| &r.parts).filter_map(|p| p.family.clone()).filter(|f| !f.is_empty()));
            let line = json!({ "id": s.id, "title": s.title, "updatedAt": s.updated_at, "runs": s.runs.len(), "files": s.files.len(), "families": families });
            let session = serde_json::to_vec(s);
            c.sessions.retain(|x| x["id"] != id);
            c.sessions.insert(0, line);
            c.sessions.truncate(500);
            Some((session, serde_json::to_vec(&c.sessions)))
        });
        let Some((session, list)) = written else { return Ok(()) };
        self.host.save_bytes(&format!("session-{id}"), &session?)?;
        self.host.save_bytes("sessions", &list?)
    }
    pub async fn rename(self: &Arc<Self>, id: &str, title: &str) -> Done {
        let title = first(trim(title), 80);
        self.session(id, |s| {
            if !title.is_empty() {
                s.title = title
            }
        })
        .await?;
        self.save(id).await?;
        self.changed();
        Ok(())
    }
    pub async fn remove(self: &Arc<Self>, id: &str) -> Done {
        let going: Vec<_> = self.with(|c| c.live.values().filter(|j| j.session == id).map(|j| (j.stop.send_replace(true), j.done.clone()).1).collect());
        for mut done in going {
            let _ = timeout(Duration::from_secs(5), done.wait_for(|d| *d)).await;
        }
        let name = id.to_string();
        self.disk(move |e| {
            let list = e.with(|c| {
                c.open.remove(&name);
                c.sessions.retain(|s| s["id"] != name.as_str());
                c.sessions.clone()
            });
            e.host.remove_files(&name)?;
            e.host.forget(&format!("session-{name}"))?;
            e.host.save("sessions", &list)
        })
        .await?;
        self.changed();
        Ok(())
    }
    /// Saves one file of a conversation and tells the screens.
    async fn put_file(self: &Arc<Self>, id: &str, path: &str, bytes: Vec<u8>, extra: Value) -> Done {
        let (id, path) = (id.to_string(), path.to_string());
        self.disk(move |e| {
            if !e.with(|c| c.open.contains_key(&id)) {
                return Err(ModelError::stopped());
            }
            e.host.write_file(&id, &path, &bytes)?;
            e.with(|c| {
                let Some(s) = c.open.get_mut(&id) else { return };
                let info: &mut FileInfo = s.files.entry(path.clone()).or_default();
                let mime = extra["mime"].as_str().filter(|m| !m.is_empty()).unwrap_or_else(|| mime_of(&path));
                info.extend([("mime".to_string(), json!(mime)), ("size".into(), json!(bytes.len())), ("at".into(), json!(now()))]);
                info.extend(extra.as_object().cloned().unwrap_or_default());
                let message = json!({ "t": "file", "sessionId": id, "path": path, "file": info });
                c.emit(&message);
            });
            Ok(())
        })
        .await
    }
    async fn read(&self, id: &str, path: &str) -> std::io::Result<Vec<u8>> {
        let (host, id, path) = (self.host.clone(), id.to_string(), path.to_string());
        on_disk(move || host.read_file(&id, &path)).await
    }
    async fn read_text(&self, id: &str, path: &str) -> Option<String> {
        self.read(id, path).await.ok().map(|b| js::decode(&b))
    }
    async fn read_all(&self, id: &str, paths: impl Iterator<Item = &String>) -> String {
        let mut all = vec![];
        for p in paths {
            all.push(self.read_text(id, p).await.unwrap_or_default());
        }
        all.join("\n")
    }

    /* ---------- Running ---------- */

    /// Comes back as soon as the run has started.
    pub async fn run(self: &Arc<Self>, request: Request) -> Result<Place, ModelError> {
        let mut prompt = trim(&js::string_or_empty(&request.prompt)).to_string();
        if prompt.is_empty() {
            if request.attachments.is_empty() {
                return plain("Type what you want first.");
            }
            prompt = "Look at the attached files and tell me what matters in them.".into();
        }
        let at = now();
        let id = match request.session_id.filter(|id| !id.is_empty()) {
            Some(id) => self.session(&id, |s| s.id.clone()).await?,
            None => {
                let title = first(&re!(r"\s+").replace_all(&prompt, " "), 70);
                let s = Session { id: new_id(), title, created_at: at, updated_at: at, ..Session::default() };
                let id = s.id.clone();
                self.with(|c| c.open.insert(id.clone(), s));
                id
            }
        };
        let mut given = vec![];
        for a in request.attachments {
            let path = self.session(&id, |s| free_name(s, a.name.as_deref().filter(|n| !n.is_empty()).unwrap_or("file.txt"))).await?;
            let bytes = on_disk(move || from_base64(&a.base64)).await.map_err(ModelError::other)?;
            let mime = a.mime.filter(|m| !m.is_empty()).unwrap_or_else(|| mime_of(&path).into());
            self.put_file(&id, &path, bytes, json!({ "given": true, "mime": mime })).await?;
            given.push(path);
        }
        let place = Place { session_id: id.clone(), run_id: new_id() };
        let order = self.with(|c| Order {
            place: place.clone(),
            prompt: prompt.clone(),
            mode: request.mode.unwrap_or_else(|| c.settings.text("mode").into()),
            priority: request.priority.unwrap_or_else(|| c.settings.text("priority").into()),
        });
        let run = Run { id: place.run_id.clone(), prompt, attachments: given, mode: order.mode.clone(), priority: order.priority.clone(), started_at: at, status: Status::Planning, ..Run::default() };
        self.session(&id, |s| s.runs.push(run)).await?;
        self.save(&id).await?;
        let me = self.clone();
        self.begin(&place, async move { me.work(&order).await });
        Ok(place)
    }
    /// Starts the work, tells the screens, and looks after the end of it.
    fn begin(self: &Arc<Self>, at: &Place, work: impl Future<Output = Done> + Send + 'static) {
        let (stop, mut stopped) = watch::channel(false);
        let (finished, done) = watch::channel(false);
        let number = self.with(|c| {
            c.jobs += 1;
            c.live.insert(at.run_id.clone(), Job { number: c.jobs, session: at.session_id.clone(), stop, done, buffer: vec![], timer: false });
            c.tell_run(at);
            c.jobs
        });
        self.changed();
        let (me, at) = (self.clone(), at.clone());
        tokio::spawn(async move {
            // Leaving the work behind closes its connections and ends its programs.
            let end = tokio::select! {
                biased;
                _ = stopped.wait_for(|s| *s) => Err(ModelError::stopped()),
                end = AssertUnwindSafe(work).catch_unwind() => end.unwrap_or_else(|_| Err(ModelError::other("Something went wrong inside Strum. The file log.txt in the folder .strum says more."))),
            };
            match end {
                Ok(()) => {
                    me.event(&at, Event::Status { status: Status::Done, at: now(), error: None });
                    me.publish(&at).await;
                }
                Err(e) => me.fail(&at, &e),
            }
            if let Err(e) = me.save(&at.session_id).await {
                crate::log::error(&format!("A conversation could not be saved: {e}"));
            }
            me.with(|c| {
                if c.live.get(&at.run_id).is_some_and(|j| j.number == number) {
                    drop(c.live.remove(&at.run_id))
                }
            });
            me.changed();
            finished.send_replace(true);
        });
    }
    pub fn stop(&self, run: &str) {
        self.with(|c| c.live.get(run).map(|j| j.stop.send_replace(true)));
    }
    pub fn stop_all(&self) {
        self.with(|c| {
            for j in c.live.values() {
                j.stop.send_replace(true);
            }
        });
    }
    /// Waits until a run is over and saved.
    pub async fn wait(&self, run: &str) {
        if let Some(mut done) = self.with(|c| c.live.get(run).map(|j| j.done.clone())) {
            let _ = done.wait_for(|d| *d).await;
        }
    }

    /// Applies one event here and tells every screen. Text is sent in small batches so the screen stays smooth.
    fn event(self: &Arc<Self>, at: &Place, e: Event) {
        let wait = self.with(|c| {
            if let Event::Text { id, text } = &e {
                if text.is_empty() {
                    return false;
                }
                c.run(at).into_iter().for_each(|r| reduce(r, &e));
                let Some(job) = c.live.get_mut(&at.run_id) else { return false };
                match job.buffer.iter_mut().find(|(i, _)| i == id) {
                    Some((_, all)) => all.push_str(text),
                    None => job.buffer.push((id.clone(), text.clone())),
                }
                return !std::mem::replace(&mut job.timer, true);
            }
            c.flush(at);
            if let Some(r) = c.run(at) {
                reduce(r, &e);
                c.tell(at, &e);
            }
            false
        });
        if wait {
            let (me, at) = (self.clone(), at.clone());
            tokio::spawn(async move {
                sleep(Duration::from_millis(40)).await;
                me.with(|c| c.flush(&at));
            });
        }
    }
    fn set(self: &Arc<Self>, at: &Place, id: &str, set: Set) {
        self.event(at, Event::Part { id: id.into(), set: Box::new(set) });
    }
    fn note(self: &Arc<Self>, at: &Place, id: &str, text: String) {
        self.event(at, Event::Note { id: id.into(), text });
    }
    fn fail(self: &Arc<Self>, at: &Place, e: &ModelError) {
        let stopped = e.kind == Kind::Stopped;
        let status = if stopped { Status::Stopped } else { Status::Failed };
        for p in self.parts(at) {
            if matches!(p.status, Status::Running | Status::Waiting) {
                self.set(at, &p.id, Set { status: Some(status), ended_at: Some(now()), thinking: p.thinking.then_some(false), ..Set::default() });
            }
        }
        self.event(at, Event::Status { status, at: now(), error: Some((!stopped).then(|| e.message.clone())) });
    }
    /// Copies a finished result to a normal folder that the person can open.
    async fn publish(self: &Arc<Self>, at: &Place) {
        let at = at.clone();
        let done = self.disk(move |e| {
            let found = e.with(|c| {
                let custom = c.settings.text("saveTo").to_string();
                let s = c.open.get(&at.session_id)?;
                let folder = e.host.folder_for(&s.id, &s.title, s.created_at, &custom);
                Some((folder, s.runs.iter().find(|r| r.id == at.run_id)?.result.clone()))
            });
            found.map_or(Ok(()), |(folder, result)| e.host.publish(&at.session_id, &folder, &result))
        });
        if let Err(e) = done.await {
            crate::log::error(&format!("The files could not be copied to your folder: {e}"));
        }
    }
    fn parts(&self, at: &Place) -> Vec<Part> {
        self.with(|c| c.run(at).map(|r| r.parts.clone())).unwrap_or_default()
    }
    fn part_now(&self, at: &Place, id: &str) -> Part {
        self.with(|c| c.run(at).and_then(|r| r.part(id).cloned())).unwrap_or_default()
    }
    fn choices(&self, job: &str, priority: &str, av: bool, skip: Option<&HashSet<String>>) -> Vec<Choice> {
        self.with(|c| choices(job, &c.ask(priority, av, skip)))
    }

    async fn work(self: &Arc<Self>, order: &Order) -> Done {
        let _ = timeout(Duration::from_secs(6), self.checked()).await;
        let about = self.look(&order.place)?;
        let mut plan = self.plan(order, &about).await;
        let parts = self.cast(order, &mut plan.0, &about);
        if parts.is_empty() {
            return plain("No model is connected yet. Open Models and connect one.");
        }
        let (Plan { why, brief, finish, .. }, by) = plan;
        self.event(&order.place, Event::Plan { plan: PlanNote { solo: parts.len() == 1, why, brief, finish, by }, parts });
        self.perform(order, &about, None, None).await
    }

    /// What the request comes with: attached files, earlier work, pictures.
    fn look(&self, at: &Place) -> Result<About, ModelError> {
        self.with(|c| {
            let s = c.open.get(&at.session_id)?;
            let run = s.runs.iter().find(|r| r.id == at.run_id)?;
            Some(About::new(s, run))
        })
        .ok_or_else(gone)
    }

    /// Splits the request, or not. Also says who decided.
    async fn plan(self: &Arc<Self>, order: &Order, about: &About) -> (Plan, String) {
        let text = &order.prompt;
        let instant = |plan: Plan| (plan, "instant".to_string());
        let kind_is_text = |j: &str| !is_picture_job(j);
        let sk = sketch(text, &about.given);
        let words = re!(r"```[\s\S]*?(```|$)").replace_all(text, " ");
        let roles = self.with(|c| team(&c.ask(&order.priority, about.av, None)));
        let first_job = sk.jobs.first().map_or("chat", |j| j);
        if roles.is_empty() {
            return instant(solo(first_job, text, None));
        }
        // With one company connected and no picture to make, splitting would only add waiting.
        let one_family = roles.iter().filter(|r| kind_is_text(&r.job)).map(|r| &r.family).collect::<HashSet<_>>().len() < 2;
        let can_picture = sk.jobs.iter().any(|j| is_picture_job(j)) && roles.iter().any(|r| is_picture_job(&r.job));
        let main = sk.jobs.iter().find(|j| kind_is_text(j)).map_or(first_job, |j| j);
        if order.mode == "one" {
            return instant(solo(if sk.mixed { main } else { first_job }, text, Some("You asked for one model.")));
        }
        if one_family && !can_picture && order.mode != "split" {
            return instant(solo(main, text, Some(if kind_is_text(main) { "One model can do all of this." } else { "It can do all of this." })));
        }
        let points = re!(r"^\s*(?:[-*]|\d+[.)])\s+", "m").all(&js::wide(&words)).len();
        if order.mode == "auto" && !sk.mixed && js::len(&words) < 900 && points < 3 {
            return instant(solo(first_job, text, None));
        }

        let mut planners = self.choices("chat", "quick", false, None);
        planners.sort_by_key(|c| is_plan(&c.conn));
        let long = js::len(&words) < js::len(text) && js::len(text) > 12000;
        let mut ask = planner_prompt(&if long { clip(text, 12000) } else { text.clone() }, &roles, &about.given.names, &about.earlier);
        if order.mode == "split" {
            ask.push_str("\n\nThe person wants this split between at least two different jobs. Use at least two parts.");
        }
        for c in planners.iter().take(2) {
            let task = Task { system: "You are a careful planner. You answer with JSON only.".into(), prompt: ask.clone(), effort: Effort::Quick, ..Task::default() };
            let limit = Duration::from_secs(if is_plan(&c.conn) { 45 } else { 20 });
            match timeout(limit, self.collect(c, task)).await {
                Ok(Ok(reply)) => {
                    if let Some(plan) = check_plan(read_json(&reply).as_ref(), text) {
                        return (plan, c.model.name.clone());
                    }
                }
                Ok(Err(e)) => self.mark(c, &e),
                Err(_) => {}
            }
        }
        instant(if sk.mixed { plan_from_sketch(text, &about.given) } else { solo(main, text, None) })
    }

    /// Gives every part a model. If one model ends up with all the writing work and there is no picture, it does the whole thing alone.
    fn cast(&self, order: &Order, plan: &mut Plan, about: &About) -> Vec<Part> {
        struct Cast {
            part: Part,
            pick: Choice,
            drawn: bool,
        }
        let pick_for = |job: &str| self.choices(job, &order.priority, about.av && job == "media", None).into_iter().next();
        let tools = |id: &str| job(id).is_some_and(|j| !j.tools.is_empty());
        let mut parts: Vec<Cast> = std::mem::take(&mut plan.parts)
            .into_iter()
            .filter_map(|p| {
                let (pick, drawn) = match pick_for(&p.job) {
                    None if is_picture_job(&p.job) => (pick_for("code")?, true),
                    pick => (pick?, false),
                };
                Some(Cast { part: Part::new(p, "work"), pick, drawn })
            })
            .collect();
        let same = |p: &Cast| !is_picture_job(&p.part.job) && !tools(&p.part.job) && p.pick.model.id == parts[0].pick.model.id;
        if parts.len() > 1 && order.mode != "split" && parts.iter().all(same) {
            let main = ["web", "code"].iter().find_map(|j| parts.iter().position(|p| p.part.job == *j)).unwrap_or(0);
            let Cast { part, pick, .. } = parts.swap_remove(main);
            plan.brief = String::new();
            plan.finish = "join".into();
            plan.why = format!("{} is the best choice for every piece of this, so it does it all.", pick.model.name);
            let whole = Part { id: "p1".into(), role: "work".into(), job: part.job, title: part.title, ask: order.prompt.clone(), ..Part::default() };
            parts = vec![Cast { part: whole, pick, drawn: false }];
        }
        for i in 0..parts.len() {
            let Cast { part, pick, drawn } = &mut parts[i];
            part.model = Some(pick.model.id.clone());
            part.model_name = pick.model.name.clone();
            part.family = Some(pick.model.family.clone());
            part.via = Some(pick.conn.clone());
            part.paid_by = connection(&pick.conn).map(|c| c.pays.clone());
            part.drawn = Some(*drawn);
            if pick.instead_of && tools(&part.job) {
                let say = if part.job == "social" {
                    "Only Grok can search X. Connect Grok to get real posts."
                } else {
                    "No connected model can search the web, so this comes from memory and may be out of date."
                };
                part.notes.push(say.into());
            }
            if *drawn {
                part.notes.push(format!("No picture model is connected, so {} draws it as code.", part.model_name));
                let old = part.file.take();
                let svg = old.as_ref().map_or("picture.svg".into(), |f| f.strip_suffix(".png").map_or(f.clone(), |stem| format!("{stem}.svg")));
                part.file = Some(svg.clone());
                if let Some(old) = old {
                    parts.iter_mut().for_each(|q| q.part.ask = q.part.ask.replace(&old, &svg));
                    plan.brief = plan.brief.replace(&old, &svg);
                }
            } else if is_picture_job(&part.job) && part.file.is_none() {
                part.file = Some("picture.png".into());
            }
        }
        let mut parts: Vec<Part> = parts.into_iter().map(|c| c.part).collect();
        let ids: HashSet<String> = parts.iter().map(|p| p.id.clone()).collect();
        parts.iter_mut().for_each(|p| p.needs.retain(|n| ids.contains(n)));
        parts
    }

    /// Runs every waiting part as soon as the parts it needs are done, then finishes the result.
    async fn perform(self: &Arc<Self>, order: &Order, about: &About, only: Option<&HashSet<String>>, forced: Option<(&str, &str)>) -> Done {
        let (mut going, mut begun) = (FuturesUnordered::new(), HashSet::new());
        loop {
            let parts = self.parts(&order.place);
            let busy = |id: &String| parts.iter().any(|q| q.id == *id && matches!(q.status, Status::Waiting | Status::Running));
            for p in parts.iter().filter(|p| p.is_work() && only.is_none_or(|o| o.contains(&p.id))) {
                if p.status == Status::Waiting && !p.needs.iter().any(busy) && begun.insert(p.id.clone()) {
                    going.push(self.part(order, p.clone(), about, forced.filter(|f| f.0 == p.id).map(|f| f.1)));
                }
            }
            match going.next().await {
                Some(end) => end?,
                None => break,
            }
        }
        drop(going);
        let parts = self.parts(&order.place);
        if parts.iter().filter(|p| p.is_work()).all(|p| p.status != Status::Done) {
            let why = parts.iter().filter(|p| p.is_work()).find_map(|p| p.error.clone().filter(|e| !e.is_empty()));
            return Err(ModelError::other(why.unwrap_or_else(|| "None of the models could do this.".into())));
        }
        self.finish(order).await
    }

    async fn part(self: &Arc<Self>, order: &Order, p: Part, about: &About, forced: Option<&str>) -> Done {
        let at = &order.place;
        self.set(at, &p.id, Set { status: Some(Status::Running), started_at: Some(now()), thinking: Some(true), ..Set::default() });
        let picture = is_picture_job(&p.job);
        let drawn = picture && p.file.as_ref().is_some_and(|f| f.ends_with(".svg"));
        let job_id = if drawn { "code" } else { &p.job };
        let task = self.brief(order, &p, about, drawn).await?;
        let mut skip: HashSet<String> = HashSet::new();
        let mut last: Option<(String, ModelError)> = None;
        for attempt in 0..4 {
            let mut options = self.choices(job_id, &order.priority, about.av && p.job == "media", Some(&skip));
            if attempt == 0 {
                let wanted = forced.map(String::from).or_else(|| p.model.clone()).unwrap_or_default();
                options.sort_by_key(|o| o.model.id != wanted);
            }
            let Some(c) = options.into_iter().next() else { break };
            if let Some((name, e)) = &last {
                self.note(at, &p.id, format!("{name} could not do it ({}), so {} took over.", e.kind.shortly(), c.model.name));
            }
            self.set(at, &p.id, Set { text: Some(String::new()), thinking: Some(true), ..credit(&c) });
            let task = task.clone();
            let end = if picture && !drawn { self.make_picture(order, &p, &c, task).await } else { self.make_text(order, &p, &c, task, drawn).await };
            let Err(e) = end else {
                self.set(at, &p.id, Set { status: Some(Status::Done), ended_at: Some(now()), thinking: Some(false), ..Set::default() });
                return Ok(());
            };
            if e.kind == Kind::Stopped {
                return Err(e);
            }
            self.mark(&c, &e);
            skip.insert(c.key());
            if e.kind.spoils_connection() {
                self.with(|core| skip.extend(core.rankings.models.iter().map(|m| format!("{}/{}", c.conn, m.id))));
            }
            last = Some((c.model.name.clone(), e));
        }
        let error = last.map_or("No connected model can do this part.".into(), |(_, e)| e.message);
        self.set(at, &p.id, Set { status: Some(Status::Failed), ended_at: Some(now()), thinking: Some(false), error: Some(error), ..Set::default() });
        Ok(())
    }
    /// Remembers a broken connection so the next part does not walk into it too.
    fn mark(&self, c: &Choice, e: &ModelError) {
        if e.kind == Kind::Auth {
            let status = if is_plan(&c.conn) { "signin" } else { "problem" };
            self.with(|core| core.conn(&c.conn).into_iter().for_each(|x| (x.status, x.detail) = (status.into(), Some(e.message.clone()))));
            self.changed();
        }
    }

    /// Asks one model through its connection.
    async fn ask(&self, c: &Choice, mut task: Task, out: &mut Sink<'_>) -> Done {
        task.model = model_name_for(&c.conn, &c.model);
        let picture = c.model.kind == "image";
        let (key, path) = self.with(|core| core.conn(&c.conn).map(|x| (x.key.clone().unwrap_or_default(), x.path.clone().unwrap_or_default()))).unwrap_or_default();
        let tool = cli::Door { host: &self.host, path: path.as_ref() };
        let door = api::Door { key, base: self.base(&c.conn) };
        match (c.conn.as_str(), picture) {
            ("claude-code", false) => cli::claude_code(&tool, &task, out).await,
            ("codex", false) => cli::codex_text(&tool, &task, out).await,
            ("codex", true) => cli::codex_image(&tool, &task, out).await,
            ("grok-cli", false) => cli::grok_text(&tool, &task, out).await,
            ("grok-cli", true) => cli::grok_image(&tool, &task, out).await,
            ("antigravity", false) => cli::antigravity_text(&tool, &task, out).await,
            ("anthropic", false) => api::anthropic_text(&door, &task, out).await,
            ("openai", false) => api::openai_text(&door, &task, out).await,
            ("openai", true) => api::openai_image(&door, &task, out).await,
            ("gemini", _) => api::gemini_any(&door, &task, picture, out).await,
            ("xai", false) => api::xai_text(&door, &task, out).await,
            ("xai", true) => api::xai_image(&door, &task, out).await,
            ("openrouter", false) => api::openrouter_text(&door, &task, out).await,
            ("openrouter", true) => api::openrouter_image(&door, &task, out).await,
            (other, _) => Err(ModelError::other(format!("{other} cannot do this."))),
        }
    }
    async fn collect(&self, c: &Choice, task: Task) -> Result<String, ModelError> {
        let (mut text, mut halves) = (String::new(), Halves::default());
        self.ask(c, task, &mut |x| {
            if let Out::Text(t) = x {
                text.push_str(&halves.join(t))
            }
        })
        .await?;
        text.extend(halves.end());
        Ok(text)
    }
    /// Asks a model and writes its answer into a part while it arrives.
    async fn write(self: &Arc<Self>, at: &Place, id: &str, c: &Choice, task: Task) -> Result<Option<Usage>, ModelError> {
        let (mut used, mut halves) = (None, Halves::default());
        let say = |text: String| self.event(at, Event::Text { id: id.into(), text });
        let mut hear = |x| match x {
            Out::Text(t) => say(halves.join(t)),
            Out::Source(source) => self.event(at, Event::Source { id: id.into(), source, cited: true }),
            Out::Found(source) => self.event(at, Event::Source { id: id.into(), source, cited: false }),
            Out::Usage(u) => used = Some(u),
            Out::Note(n) => self.note(at, id, n),
            Out::Thinking | Out::Picture { .. } => {}
        };
        self.ask(c, task, &mut hear).await?;
        halves.end().into_iter().for_each(say);
        Ok(used)
    }

    async fn make_text(self: &Arc<Self>, order: &Order, p: &Part, c: &Choice, mut task: Task, drawn: bool) -> Done {
        let at = &order.place;
        let can = connection(&c.conn);
        task.tools = job(&p.job).map(|j| j.tools.iter().filter(|t| can.is_some_and(|x| x.can(t))).cloned().collect()).unwrap_or_default();
        task.effort = match p.job.as_str() {
            "chat" => Effort::Quick,
            _ if order.priority == "quick" => Effort::Quick,
            "think" if order.priority == "best" => Effort::Deep,
            _ => Effort::Normal,
        };
        let used = self.write(at, &p.id, c, task).await?;
        let text = self.part_now(at, &p.id).text;
        if trim(&text).is_empty() {
            return Err(ModelError::other(format!("{} gave an empty answer.", c.model.name)));
        }
        self.set(at, &p.id, Set { usage: Some(used), cost: Some(cost(c, used)), ..Set::default() });
        if drawn {
            let Some(svg) = re!(r"<svg[\s\S]*<\/svg>", "i").group(&text, 0) else { return Err(ModelError::other(format!("{} did not draw anything.", c.model.name))) };
            let file = p.file.clone().unwrap_or_default();
            self.put_file(&at.session_id, &file, clean_svg(&svg).into_bytes(), json!({ "by": c.model.name, "family": c.model.family, "ask": p.ask, "alt": p.title })).await?;
            self.event(at, Event::Files { id: p.id.clone(), files: vec![file] });
            self.set(at, &p.id, Set { text: Some(String::new()), ..Set::default() });
            return Ok(());
        }
        let found = read_files(&text, is_build(&p.job)).files;
        if !found.is_empty() {
            let files = found.iter().map(|f| f.path.clone()).collect();
            for f in found {
                self.put_file(&at.session_id, &f.path, f.content.into_bytes(), json!({ "by": c.model.name, "family": c.model.family })).await?;
            }
            self.event(at, Event::Files { id: p.id.clone(), files });
        }
        Ok(())
    }

    async fn make_picture(self: &Arc<Self>, order: &Order, p: &Part, c: &Choice, mut task: Task) -> Done {
        let at = &order.place;
        task.shape = p.shape.clone().unwrap_or_else(|| "auto".into());
        task.effort = if order.priority == "quick" { Effort::Quick } else { Effort::Normal };
        let (mut picture, mut used) = (None, None);
        self.ask(c, task, &mut |x| match x {
            Out::Picture { base64, .. } => picture = Some(base64),
            Out::Usage(u) => used = Some(u),
            _ => {}
        })
        .await?;
        let Some(picture) = picture else { return Err(ModelError::other(format!("{} did not return a picture.", c.model.name))) };
        let picture: Arc<str> = picture.into();
        let coded = picture.clone();
        let bytes = on_disk(move || from_base64(&coded)).await.map_err(ModelError::other)?;
        let Some(mime) = sniff_picture(&bytes) else { return Err(ModelError::other(format!("{} returned something that is not a picture.", c.model.name))) };
        let file = p.file.clone().unwrap_or_default();
        self.put_file(&at.session_id, &file, bytes, json!({ "mime": mime, "by": c.model.name, "family": c.model.family, "ask": p.ask, "alt": p.title })).await?;
        self.event(at, Event::Files { id: p.id.clone(), files: vec![file.clone()] });
        self.set(at, &p.id, Set { usage: Some(used), cost: Some(cost(c, used)), ..Set::default() });
        if self.with(|c| c.settings.is_on("describe")) {
            let (me, id) = (self.clone(), at.session_id.clone());
            tokio::spawn(async move { timeout(Duration::from_secs(60), me.describe(&id, &file, mime, picture)).await });
        }
        Ok(())
    }

    /// Has a quick model say in words what a picture shows, for people who cannot see it.
    async fn describe(self: &Arc<Self>, id: &str, path: &str, mime: &str, base64: Arc<str>) {
        let sees = |c: &Choice| c.model.sees.iter().any(|s| s == "image");
        let Some(c) = self.choices("chat", "quick", false, None).into_iter().find(sees) else { return };
        let task = Task {
            system: "You describe pictures for people who cannot see them.".into(),
            prompt: "Describe this picture in one to three plain sentences. Start with the main subject. Read out any words in it exactly. Mention anything that looks wrong or broken. Do not start with \"This picture\".".into(),
            files: vec![File { name: path.rsplit('/').next().unwrap_or(path).into(), mime: mime.into(), base64 }],
            effort: Effort::Quick,
            ..Task::default()
        };
        let text = self.collect(&c, task).await.unwrap_or_default();
        if trim(&text).is_empty() {
            return;
        }
        self.with(|c| {
            let Some(info) = c.open.get_mut(id).and_then(|s| s.files.get_mut(path)) else { return };
            info.insert("alt".into(), json!(first(trim(&text), 900)));
            info.insert("described".into(), json!(true));
            let message = json!({ "t": "file", "sessionId": id, "path": path, "file": info });
            c.emit(&message);
        });
        let _ = self.save(id).await;
    }

    /// Collects the files, then writes down what the model is told. The words are in brief.rs.
    async fn brief(&self, order: &Order, p: &Part, about: &About, drawn: bool) -> Result<Task, ModelError> {
        let id = &order.place.session_id;
        let parts = self.parts(&order.place);
        let split = parts.iter().filter(|q| q.is_work()).count() > 1;
        let picture = is_picture_job(&p.job);
        let mut send: Vec<&Attached> = about.attached.iter().filter(|f| f.can_be_sent(picture, !split || matches!(p.job.as_str(), "media" | "code" | "web" | "think" | "write" | "chat"))).collect();
        if p.job == "edit" && send.is_empty() {
            send.extend(&about.last_picture);
        }
        let mut files = vec![];
        for f in send {
            files.push(File { name: f.path.clone(), mime: f.mime.clone(), base64: to_base64(&self.read(id, &f.path).await?).into() });
        }
        let shared = self.with(|c| c.run(&order.place).and_then(|r| r.plan.as_ref().map(|p| p.brief.clone()))).unwrap_or_default();
        if picture && !drawn {
            return Ok(Task { prompt: brief::picture(p, split, &shared), files, ..Task::default() });
        }

        // Files as text: what was attached now, and for code also what was made before.
        let mut want: Vec<&String> = about.attached.iter().map(|f| &f.path).filter(|f| is_text(f)).collect();
        if is_build(&p.job) {
            want.extend(about.made.iter().filter(|f| is_text(f)));
        }
        let (mut room, mut shown) = (160_000usize, vec![]);
        for path in want {
            let Some(text) = self.read_text(id, path).await else { continue };
            if room == 0 {
                break;
            }
            let text = clip(&text, room.min(80_000));
            room = room.saturating_sub(js::len(&text));
            shown.push(brief::fence(path, &text));
        }
        let pictures: Vec<(String, String)> = self.with(|c| {
            let files = c.open.get(id).map(|s| &s.files);
            let alt = |f: &String| files.and_then(|all| all.get(f)?.get("alt")?.as_str()).unwrap_or_default().to_string();
            about.made.iter().filter(|f| is_picture(f)).map(|f| (f.clone(), alt(f))).collect()
        });
        let prompt = brief::text(&brief::Notes { part: p, parts: &parts, split, shared: &shared, request: &order.prompt, earlier: &about.earlier, shown: &shown, pictures: &pictures });
        Ok(Task { system: brief::rules(&p.job, split, drawn, &Local::now().format("%A, %-d %B %Y").to_string()), prompt, files, ..Task::default() })
    }

    /* ---------- Putting it together ---------- */

    async fn finish(self: &Arc<Self>, order: &Order) -> Done {
        let at = &order.place;
        let id = &at.session_id;
        let (parts, plan) = self
            .with(|c| {
                c.run(at).map(|r| {
                    r.parts.retain(Part::is_work);
                    (r.parts.clone(), r.plan.clone().unwrap_or_default())
                })
            })
            .ok_or_else(gone)?;
        let ok: Vec<&Part> = parts.iter().filter(|p| p.status == Status::Done).collect();
        let texts: Vec<&Part> = ok.iter().copied().filter(|p| !trim(&p.text).is_empty()).collect();
        let body = |p: &Part| read_files(&p.text, is_build(&p.job)).text;

        let mut text = if parts.len() == 1 {
            let p = ok[0];
            let marks = if trim(&p.text).is_empty() { p.files.iter().map(|f| mark(f)).collect() } else { vec![] };
            trim(&[vec![body(p)], marks].concat().join("\n\n")).to_string()
        } else if plan.finish == "blend" && texts.len() > 1 {
            self.blend(order, &texts, body).await?
        } else {
            String::new()
        };
        if text.is_empty() {
            // The parts fit together by themselves: a finished page comes first, then the rest in the order it was asked for.
            let page = ok.iter().copied().find(|p| p.files.iter().any(|f| re!(r"\.html?$", "i").test(f)));
            let on_page = match page {
                Some(p) => self.read_all(id, p.files.iter().filter(|f| is_text(f))).await,
                None => String::new(),
            };
            let mut blocks: Vec<String> = page.map(body).into_iter().collect();
            for p in ok.iter().copied().filter(|p| page.is_none_or(|x| x.id != p.id)) {
                let pictures: Vec<&String> = p.files.iter().filter(|f| is_picture(f)).collect();
                if !pictures.is_empty() {
                    blocks.extend(pictures.into_iter().filter(|f| !on_page.contains(f.as_str())).map(|f| mark(f)));
                    if trim(&p.text).is_empty() {
                        continue;
                    }
                }
                if page.is_some_and(|x| x.needs.contains(&p.id)) && !matches!(p.job.as_str(), "research" | "social") {
                    continue; // Its words are already on the page.
                }
                blocks.push(if texts.len() > 1 { format!("## {}\n\n{}", p.title, body(p)) } else { body(p) });
            }
            blocks.retain(|b| !b.is_empty());
            text = blocks.join("\n\n");
        }
        let missing: Vec<String> = parts.iter().filter(|p| p.status != Status::Done).map(|p| trim(&format!("{}. {}", p.title, p.error.as_deref().unwrap_or_default())).to_string()).collect();
        if !missing.is_empty() {
            text.push_str(&format!("\n\n> **Missing:** {}", missing.join(" ")));
        }
        let mut result = self.settle(at, &text).await;
        if self.with(|c| c.settings.is_on("check")) {
            result = self.double_check(order, &result).await?.unwrap_or(result);
        }
        self.event(at, Event::Result { result });
        Ok(())
    }

    /// Lists the files a result uses and adds any that the text forgot to mention.
    async fn settle(&self, at: &Place, text: &str) -> Outcome {
        let (made, known) = self.with(|c| {
            let files = |p: &Part| p.files.clone();
            let made = unique(c.run(at).into_iter().flat_map(|r| r.parts.iter().flat_map(files).collect::<Vec<_>>()));
            let known: HashSet<String> = c.open.get(&at.session_id).map(|s| s.files.keys().cloned().collect()).unwrap_or_default();
            (made.into_iter().filter(|f| known.contains(f)).collect::<Vec<_>>(), known)
        });
        let marks = re!(r"\{\{file:([^}]+)\}\}");
        let named: HashSet<String> = marks.group_all(text, 1).iter().map(|f| trim(f).to_string()).collect();
        let mut text = marks.replace_with(text, |all, f| if known.contains(trim(f)) { all.into() } else { String::new() });
        let page = self.read_all(&at.session_id, made.iter().filter(|f| re!(r"\.(html?|css|m?js)$", "i").test(f))).await;
        let lost: Vec<String> = made.iter().filter(|f| !named.contains(*f) && !(is_picture(f) && page.contains(f.as_str()))).map(|f| mark(f)).collect();
        if !lost.is_empty() {
            text = format!("{text}\n\n{}", lost.join("\n\n"));
        }
        Outcome { text: trim(&text).to_string(), files: made }
    }

    /// Adds a part of the engine's own, such as the joining, and has a model write it.
    async fn extra(self: &Arc<Self>, at: &Place, part: Part, c: &Choice, task: Task) -> Result<Option<(String, Option<Usage>)>, ModelError> {
        let id = part.id.clone();
        let part = Part {
            model: Some(c.model.id.clone()),
            model_name: c.model.name.clone(),
            family: Some(c.model.family.clone()),
            via: Some(c.conn.clone()),
            paid_by: connection(&c.conn).map(|c| c.pays.clone()),
            status: Status::Running,
            started_at: Some(now()),
            thinking: true,
            ..part
        };
        self.event(at, Event::Add { part: Box::new(part) });
        match self.write(at, &id, c, task).await {
            Ok(used) => Ok(Some((trim(&self.part_now(at, &id).text).to_string(), used))),
            Err(e) if e.kind == Kind::Stopped => Err(e),
            Err(e) => {
                self.set(at, &id, Set { status: Some(Status::Failed), ended_at: Some(now()), thinking: Some(false), error: Some(e.message), ..Set::default() });
                Ok(None)
            }
        }
    }

    async fn blend(self: &Arc<Self>, order: &Order, texts: &[&Part], body: impl Fn(&Part) -> String) -> Result<String, ModelError> {
        let at = &order.place;
        let Some(c) = self.choices("write", &order.priority, false, None).into_iter().next() else { return Ok(String::new()) };
        let part = Part { id: "join".into(), role: "join".into(), job: "write".into(), title: "Put it together".into(), needs: texts.iter().map(|t| t.id.clone()).collect(), ..Part::default() };
        let files = unique(self.parts(at).into_iter().flat_map(|p| p.files));
        let pieces: Vec<(&str, &str, String)> = texts.iter().map(|t| (t.title.as_str(), t.model_name.as_str(), clip(&body(t), 40_000))).collect();
        let task =
            Task { system: "You join finished pieces into one clear answer in plain Markdown.".into(), prompt: brief::join(&order.prompt, &pieces, &files), effort: Effort::Quick, ..Task::default() };
        let Some((text, used)) = self.extra(at, part, &c, task).await? else { return Ok(String::new()) };
        self.set(at, "join", Set { status: Some(Status::Done), ended_at: Some(now()), thinking: Some(false), usage: Some(used), cost: Some(cost(&c, used)), ..Set::default() });
        Ok(text)
    }

    /// A model from another company looks for mistakes in the result and repairs them.
    async fn double_check(self: &Arc<Self>, order: &Order, result: &Outcome) -> Result<Option<Outcome>, ModelError> {
        let at = &order.place;
        let parts = self.parts(at);
        let main = [|p: &Part| p.job == "web", |p: &Part| p.job == "code", |p: &Part| p.role == "join", |p: &Part| !p.text.is_empty()].into_iter().find_map(|is| parts.iter().find(|p| is(p)));
        let Some(main) = main.filter(|_| !result.text.is_empty()) else { return Ok(None) };
        let job = if result.files.iter().any(|f| is_text(f)) { "code" } else { "think" };
        let Some(c) = self.choices(job, &order.priority, false, None).into_iter().find(|o| Some(&o.model.family) != main.family.as_ref()) else { return Ok(None) };
        let mut shown = vec![];
        for f in result.files.iter().filter(|f| is_text(f)) {
            shown.push(brief::fence(f, &clip(&self.read_text(&at.session_id, f).await.unwrap_or_default(), 60_000)));
        }
        let part = Part { id: "check".into(), role: "check".into(), job: job.into(), title: "Check the result".into(), ..Part::default() };
        let effort = if order.priority == "quick" { Effort::Quick } else { Effort::Normal };
        let task = Task { system: "You check work carefully and honestly. You do not invent problems.".into(), prompt: brief::check(&order.prompt, &result.text, &shown), effort, ..Task::default() };
        let Some((reply, used)) = self.extra(at, part, &c, task).await? else { return Ok(None) };

        let words = re!(r"```answer\s*\n([\s\S]*?)\n```").group(&reply, 1);
        let mut changed = vec![];
        if !re!(r"^ok\W*$", "i").test(&reply) {
            for f in read_files(&reply, false).files {
                if result.files.contains(&f.path) && is_text(&f.path) {
                    self.put_file(&at.session_id, &f.path, f.content.into_bytes(), json!({ "fixedBy": c.model.name })).await?;
                    changed.push(f.path);
                }
            }
        }
        let said = re!(r"fixed:\s*(.+)", "i").group(&reply, 1).map(|s| trim(&s).to_string()).filter(|s| !s.is_empty());
        let note = if changed.is_empty() && words.is_none() { "Found nothing to fix.".into() } else { said.unwrap_or_else(|| "Fixed small mistakes.".into()) };
        let set = Set {
            status: Some(Status::Done),
            ended_at: Some(now()),
            thinking: Some(false),
            usage: Some(used),
            cost: Some(cost(&c, used)),
            files: Some(changed),
            notes: Some(vec![note]),
            ..Set::default()
        };
        self.set(at, "check", set);
        Ok(Some(match words {
            Some(words) => Outcome { text: self.settle(at, &words).await.text, files: result.files.clone() },
            None => result.clone(),
        }))
    }

    /// Does one part again, with a model of the person's choice, then everything that depended on it.
    pub async fn redo(self: &Arc<Self>, again: Redo) -> Result<Place, ModelError> {
        let place = Place { session_id: again.session_id.clone(), run_id: again.run_id.clone() };
        let ready = self.session(&again.session_id, |s| {
            s.runs.iter_mut().find(|r| r.id == again.run_id && r.is_over()).map(|run| {
                let mut ids = HashSet::from([again.part_id.clone()]);
                loop {
                    let more: Vec<String> = run.work().filter(|p| !ids.contains(&p.id) && p.needs.iter().any(|n| ids.contains(n))).map(|p| p.id.clone()).collect();
                    if more.is_empty() {
                        break;
                    }
                    ids.extend(more);
                }
                // The joining and the check are done anew, so the old ones go now and not only at the end.
                run.parts.retain(Part::is_work);
                run.started_at = now();
                (ids, Order { place: place.clone(), prompt: run.prompt.clone(), mode: run.mode.clone(), priority: run.priority.clone() })
            })
        });
        let Some((ids, order)) = ready.await? else { return plain("Wait until this has finished.") };
        self.event(&place, Event::Reset { ids: ids.iter().cloned().collect() });
        let me = self.clone();
        self.begin(&place, async move {
            let about = me.look(&order.place)?;
            let forced = again.model.as_deref().filter(|m| !m.is_empty()).map(|m| (again.part_id.as_str(), m));
            me.perform(&order, &about, Some(&ids), forced).await
        });
        Ok(place)
    }

    /// Models that could do a part instead, for the "try another" list.
    pub fn others(&self, job: &str) -> Vec<Value> {
        let mut seen = HashSet::new();
        let all = self.choices(job, "best", false, None);
        all.iter().filter(|c| seen.insert(c.model.id.clone())).map(|c| json!({ "id": c.model.id, "name": c.model.name, "family": c.model.family, "conn": c.conn })).collect()
    }
}

/// A connection that is billed per use, with or without its key.
fn with_key(id: String, key: Option<String>, saved: bool, status: &str) -> Conn {
    match key {
        Some(key) => Conn { id, status: status.into(), source: Some(if saved { "saved" } else { "env" }.into()), hint: Some(js::last(&key, 4)), key: Some(key), ..Conn::default() },
        None => Conn { id, status: "missing".into(), ..Conn::default() },
    }
}
fn credit(c: &Choice) -> Set {
    Set {
        model: Some(c.model.id.clone()),
        model_name: Some(c.model.name.clone()),
        family: Some(c.model.family.clone()),
        via: Some(c.conn.clone()),
        paid_by: connection(&c.conn).map(|c| c.pays.clone()),
        ..Set::default()
    }
}
/// What an answer cost, in dollars. A plan costs nothing extra.
fn cost(c: &Choice, used: Option<Usage>) -> Option<Num> {
    let used = used.filter(|_| !is_plan(&c.conn))?;
    used.cost.or_else(|| c.model.price.map(|p| Num((used.input.0 * p.input.0 + used.output.0 * p.output.0) / 1e6)))
}
/// A name that no file of this conversation has yet.
fn free_name(s: &Session, name: &str) -> String {
    let safe = safe_path(name);
    let (stem, ending) = safe.rfind('.').map_or((safe.as_str(), ""), |i| safe.split_at(i));
    let mut free = safe.clone();
    let mut i = 2;
    while s.files.contains_key(&free) {
        free = format!("{stem}-{i}{ending}");
        i += 1;
    }
    free
}
