//! Whole runs against the stand-in servers of test/mock-providers.mjs. The first test replays what the JavaScript
//! engine did (test/golden/engine.json), the others are the tests of test/engine.test.mjs and some new ones.

mod common;

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{Mock, TempDir};
use futures_util::StreamExt;
use serde_json::{Map, Value, json};
use strum::engine::{Engine, Line, Place, Redo, Request, Upload};
use strum::host::{Env, Host};
use strum::providers::ModelError;
use strum::re;
use strum::runstate::{Part, Run, Session, Status};
use tokio::sync::mpsc::UnboundedReceiver;

const ALL: &[&str] = &["anthropic", "openai", "gemini", "xai"];
const BIG: &str = "Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.";

struct Setup {
    engine: Arc<Engine>,
    mock: Mock,
    events: UnboundedReceiver<Line>,
    root: TempDir,
}
fn host(root: &TempDir, mock: &Mock, vars: &[(&str, &str)]) -> Host {
    let mut env = vec![("PATH".to_string(), "/nowhere".to_string())];
    env.extend(mock.env.iter().cloned());
    env.push(("STRUM_SCORES".into(), mock.base.clone()));
    env.extend(vars.iter().map(|(k, v)| (k.to_string(), v.to_string())));
    Host::new(root.path().to_path_buf(), Env::from_pairs(env))
}
async fn setup_with(vars: &[(&str, &str)], settings: Value, delay: u32) -> Setup {
    let (mock, root) = (Mock::start(delay), TempDir::new());
    let host = host(&root, &mock, vars);
    let mut all = json!({ "autoRank": false });
    all.as_object_mut().unwrap().extend(settings.as_object().unwrap().clone());
    host.save("settings", &all).unwrap();
    let engine = Engine::new(host);
    let (_, events) = engine.listen();
    engine.start();
    engine.checked().await;
    Setup { engine, mock, events, root }
}
async fn setup(keys: &[&str], settings: Value) -> Setup {
    let var = |k: &&str| match *k {
        "xai" => "XAI_API_KEY",
        "openai" => "OPENAI_API_KEY",
        "gemini" => "GEMINI_API_KEY",
        "anthropic" => "ANTHROPIC_API_KEY",
        _ => "OPENROUTER_API_KEY",
    };
    setup_with(&keys.iter().map(|k| (var(k), "good")).collect::<Vec<_>>(), settings, 1).await
}
fn ask(prompt: &str) -> Request {
    Request { prompt: json!(prompt), ..Request::default() }
}
impl Setup {
    async fn session(&self, id: &str) -> Session {
        self.engine.session(id, |s| s.clone()).await.unwrap()
    }
    async fn run_now(&self, at: &Place) -> Run {
        self.session(&at.session_id).await.runs.into_iter().find(|r| r.id == at.run_id).unwrap()
    }
    async fn go(&self, request: Request) -> (Place, Run) {
        let at = self.engine.run(request).await.unwrap();
        self.engine.wait(&at.run_id).await;
        let run = self.run_now(&at).await;
        (at, run)
    }
    async fn follow(&self, at: &Place, prompt: &str) -> (Place, Run) {
        self.go(Request { session_id: Some(at.session_id.clone()), ..ask(prompt) }).await
    }
    fn heard(&mut self) -> Vec<Value> {
        std::iter::from_fn(|| self.events.try_recv().ok()).map(|l| serde_json::from_str(&l).unwrap()).collect()
    }
    fn connection(&self, id: &str) -> Value {
        self.engine.state()["connections"].as_array().unwrap().iter().find(|c| c["id"] == id).unwrap().clone()
    }
}
fn part<'a>(run: &'a Run, job: &str) -> &'a Part {
    run.parts.iter().find(|p| p.job == job).unwrap()
}
async fn until(what: &str, mut ok: impl AsyncFnMut() -> bool) {
    let start = Instant::now();
    while !ok().await {
        assert!(start.elapsed() < Duration::from_secs(10), "waited too long for {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/* ---------- The same as the JavaScript engine ---------- */

/// The names inside every object in the same order, so that equal things look equal.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Object(o) => {
            let mut names: Vec<&String> = o.keys().collect();
            names.sort();
            Value::Object(names.into_iter().map(|k| (k.clone(), sorted(&o[k]))).collect())
        }
        Value::Array(a) => Value::Array(a.iter().map(sorted).collect()),
        other => other.clone(),
    }
}
/// Times and random names cannot be the same, so both sides get plain ones.
fn plain(v: &Value, ids: &[Place], today: bool) -> Value {
    const TIMES: [&str; 5] = ["startedAt", "endedAt", "createdAt", "updatedAt", "at"];
    match v {
        Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), if TIMES.contains(&k.as_str()) && v.is_number() { json!(1) } else { plain(v, ids, today) })).collect()),
        Value::Array(a) => Value::Array(a.iter().map(|v| plain(v, ids, today)).collect()),
        Value::String(s) => {
            let mut s = s.clone();
            for (i, at) in ids.iter().enumerate() {
                s = s.replace(&at.session_id, &format!("SESSION{i}")).replace(&at.run_id, &format!("RUN{i}"));
            }
            json!(if today { re!(r"Today is [^.]*\.").replace_all(&s, "Today is DATE.") } else { s })
        }
        other => other.clone(),
    }
}
/// Every place where two results differ.
fn compare(path: &str, js: &Value, rust: &Value, out: &mut Vec<String>) {
    match (js, rust) {
        (Value::Object(a), Value::Object(b)) => {
            for k in a.keys().chain(b.keys().filter(|k| !a.contains_key(*k))) {
                compare(&format!("{path}/{k}"), a.get(k).unwrap_or(&Value::Null), b.get(k).unwrap_or(&Value::Null), out);
            }
        }
        (Value::Array(a), Value::Array(b)) if a.len() == b.len() => a.iter().zip(b).enumerate().for_each(|(i, (a, b))| compare(&format!("{path}/{i}"), a, b, out)),
        _ if js == rust => {}
        _ => out.push(format!("{path}\n   js:   {js}\n   rust: {rust}")),
    }
}
/// When two parts save the same file at the same moment, either may be the last one. Both versions do that.
fn is_a_tie(difference: &str, run: &Value) -> bool {
    let Some(file) = re!(r"/session/files/(.+)/(by|family|size)\n").group(difference, 1) else { return false };
    run["parts"].as_array().unwrap().iter().filter(|p| p["files"].as_array().unwrap().contains(&json!(file))).count() > 1
}

async fn replay(scene: &Value) -> Vec<String> {
    let vars: Vec<(&str, &str)> = scene["vars"].as_object().unwrap().iter().map(|(k, v)| (k.as_str(), v.as_str().unwrap())).collect();
    let mut t = setup_with(&vars, scene["settings"].clone(), 0).await;
    t.mock.rules(scene["rules"].clone());
    let (mut ids, mut wrong): (Vec<Place>, _) = (vec![], vec![]);
    for (i, (step, want)) in scene["steps"].as_array().unwrap().iter().zip(scene["results"].as_array().unwrap()).enumerate() {
        let from = t.mock.calls().len();
        let old = step["of"].as_u64().map(|n| ids[n as usize].clone());
        let at = if step["do"] == "run" {
            let mut request: Request = serde_json::from_value(step["req"].clone()).unwrap();
            request.session_id = old.map(|o| o.session_id);
            t.engine.run(request).await.unwrap()
        } else {
            let old = old.unwrap();
            let model = step["model"].as_str().map(String::from);
            t.engine.redo(Redo { session_id: old.session_id, run_id: old.run_id, part_id: step["part"].as_str().unwrap().into(), model }).await.unwrap()
        };
        ids.push(at.clone());
        t.engine.wait(&at.run_id).await;
        if scene["wait"] != 0 {
            until("the description", async || t.session(&at.session_id).await.files.values().any(|f| f.contains_key("described"))).await;
        }
        let s = t.session(&at.session_id).await;
        let texts: Map<String, Value> = s
            .files
            .iter()
            .filter(|(_, f)| re!(r"^text|javascript|svg").test(f["mime"].as_str().unwrap()))
            .map(|(name, _)| (name.clone(), json!(t.engine.host.read_text(&s.id, name).unwrap())))
            .collect();
        let known = |c: &Value| plain(&json!({ "who": c["who"], "path": c["path"], "model": c["model"], "body": c["body"] }), &[], true);
        let sort = |calls: Vec<Value>| {
            let mut all: Vec<Value> = calls.iter().map(sorted).collect();
            all.sort_by_key(Value::to_string);
            json!(all)
        };
        let calls = sort(t.mock.calls()[from..].iter().map(known).collect());
        let folder = std::fs::read_dir(t.engine.host.folder_for(&s.id, &s.title, s.created_at, "")).into_iter().flatten();
        let mut folder: Vec<String> = folder.map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        folder.sort();
        let got = json!({ "session": plain(&json!(s), &ids, false), "texts": texts, "calls": calls, "folder": folder });
        let mut want = want.clone();
        want["calls"] = sort(want["calls"].as_array().unwrap().clone());
        let mut found = vec![];
        compare("", &want, &got, &mut found);
        let run = &got["session"]["runs"].as_array().unwrap().iter().find(|r| r["id"] == format!("RUN{i}")).cloned().unwrap_or_else(|| got["session"]["runs"][0].clone());
        wrong.extend(found.into_iter().filter(|d| !is_a_tie(d, run)).map(|d| format!("{}, step {}: {d}", scene["name"], i + 1)));
    }
    wrong
}

#[tokio::test(flavor = "multi_thread")]
async fn every_recorded_situation_ends_the_same_way() {
    let scenes: Vec<Value> = serde_json::from_str(include_str!("../test/golden/engine.json")).unwrap();
    assert_eq!(scenes.len(), 24);
    let wrong: Vec<Vec<String>> = futures_util::stream::iter(&scenes).map(replay).buffer_unordered(6).collect().await;
    let wrong = wrong.concat();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(400).cloned().collect::<Vec<_>>().join("\n"));
}

/* ---------- The tests of test/engine.test.mjs ---------- */

#[tokio::test(flavor = "multi_thread")]
async fn a_simple_question_goes_straight_to_one_model() {
    let mut t = setup(ALL, json!({})).await;
    let (_, run) = t.go(ask("what is the capital of france")).await;
    let plan = run.plan.unwrap();
    assert_eq!((run.status, run.parts.len(), plan.solo, plan.by.as_str()), (Status::Done, 1, true, "instant"));
    assert_eq!(t.mock.calls().iter().filter(|c| !c["path"].as_str().unwrap().ends_with("/models")).count(), 1, "exactly one request was made");
    assert!(run.result.text.starts_with("Hello from "));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_mixed_request_is_split_and_comes_back_as_one_page() {
    let mut t = setup(ALL, json!({})).await;
    let (at, run) = t.go(ask(BIG)).await;
    assert_eq!(run.status, Status::Done, "{:?}", run.error);
    let who: Vec<(&str, &str)> = run.work().map(|p| (p.job.as_str(), p.model_name.as_str())).collect();
    assert_eq!(who, [("code", "Claude Opus 5.6"), ("image", "GPT Image 2.6 Sunburst"), ("write", "GPT-6.3 Astra"), ("web", "GPT-6.3 Astra")]);
    let (page, code, picture) = (part(&run, "web"), part(&run, "code"), part(&run, "image"));
    assert!(page.started_at >= code.ended_at, "the page waited for the code");
    assert!(picture.started_at < code.ended_at, "the picture did not wait");
    let mut files = run.result.files.clone();
    files.sort();
    assert_eq!(files, ["countdown.js", "index.html", "poster.png"]);
    let s = t.session(&at.session_id).await;
    assert_eq!(s.files["poster.png"]["mime"], "image/png");
    assert!(run.result.text.contains("{{file:index.html}}"));
    assert!(!run.result.text.contains("{{file:poster.png}}"), "the picture is already on the page");
    let asked: Vec<String> = t.mock.calls().iter().map(|c| c["body"].to_string()).filter(|b| b.contains("Your part: Build the page")).collect();
    assert!(asked[0].contains("poster.png") && asked[0].contains("Math.max(0"), "the page builder was given the finished code");
    let folder = t.engine.host.folder_for(&s.id, &s.title, s.created_at, "");
    let mut saved: Vec<String> = std::fs::read_dir(folder).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
    saved.sort();
    assert_eq!(saved, ["answer.md", "countdown.js", "index.html", "poster.png"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn pictures_get_described_in_words() {
    let t = setup(ALL, json!({})).await;
    let (at, _) = t.go(ask("make me a logo for my chai shop")).await;
    until("the description", async || t.session(&at.session_id).await.files[0].contains_key("described")).await;
    assert!(t.session(&at.session_id).await.files[0]["alt"].as_str().unwrap().contains("string lights"));
}

#[tokio::test(flavor = "multi_thread")]
async fn when_the_best_model_fails_the_next_best_takes_over() {
    let mut t = setup(ALL, json!({})).await;
    t.mock.rules(json!([{ "who": "openai", "path": "/images", "status": 429, "message": "Too many requests" }]));
    let (_, run) = t.go(ask("make me a logo for my chai shop")).await;
    assert_eq!((run.status, run.parts[0].model_name.as_str()), (Status::Done, "Nano Banana 3"));
    assert!(re!(r"limit reached.*Nano Banana 3 took over").test(&run.parts[0].notes.join(" ")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_key_turns_that_connection_off_and_moves_on() {
    let t = setup_with(&[("OPENAI_API_KEY", "good"), ("GEMINI_API_KEY", "good"), ("ANTHROPIC_API_KEY", "wrong")], json!({}), 1).await;
    assert_eq!(t.connection("anthropic")["status"], "problem");
    let (_, run) = t.go(ask("Fix this bug in my python script")).await;
    assert_eq!((run.status, run.parts[0].family.as_deref()), (Status::Done, Some("gemini")));
}

#[tokio::test(flavor = "multi_thread")]
async fn one_key_only_means_no_splitting_and_pictures_as_code() {
    let t = setup(&["anthropic"], json!({})).await;
    let (_, a) = t.go(ask("Fix my python script and write an email about it")).await;
    assert_eq!((a.parts.len(), a.plan.unwrap().solo), (1, true));
    let (_, b) = t.go(ask("draw a picture of a kite")).await;
    assert_eq!(b.status, Status::Failed, "the stand-in does not know how to draw");
    assert!(b.parts[0].notes[0].contains("No picture model is connected"));
}

#[tokio::test(flavor = "multi_thread")]
async fn answers_written_by_several_models_are_joined_into_one() {
    let t = setup(ALL, json!({})).await;
    let (_, run) = t.go(ask("BLEND_ME find the latest scooter prices and compare which is best")).await;
    assert_eq!(run.status, Status::Done);
    assert_eq!(run.parts.iter().map(|p| p.role.as_str()).collect::<Vec<_>>(), ["work", "work", "join"]);
    assert!(run.result.text.contains("Everything in one place"));
    assert_eq!(run.parts[0].sources[0].url, "https://example.com/g");
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_really_stops() {
    let mut t = setup(ALL, json!({})).await;
    t.mock.rules(json!([{ "who": "anthropic", "path": "/messages", "hang": true }]));
    let at = t.engine.run(ask("Fix this bug in my python script")).await.unwrap();
    until("the request", async || t.mock.calls().iter().any(|c| c["path"].as_str().unwrap().ends_with("/messages"))).await;
    assert!(t.engine.is_busy());
    t.engine.stop(&at.run_id);
    tokio::time::timeout(Duration::from_secs(2), t.engine.wait(&at.run_id)).await.expect("it stops at once");
    let run = t.run_now(&at).await;
    assert_eq!((run.status, run.parts[0].status, run.error), (Status::Stopped, Status::Stopped, None));
    assert!(!t.engine.is_busy());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_part_can_be_done_again_by_another_model() {
    let t = setup(ALL, json!({})).await;
    let (at, run) = t.go(ask(BIG)).await;
    let before = part(&run, "image").ended_at;
    let again = Redo { session_id: at.session_id.clone(), run_id: at.run_id.clone(), part_id: part(&run, "write").id.clone(), model: Some("gemini-4-neon".into()) };
    t.engine.redo(again.clone()).await.unwrap();
    assert_eq!(t.engine.redo(again).await.unwrap_err().message, "Wait until this has finished.");
    t.engine.wait(&at.run_id).await;
    let run = t.run_now(&at).await;
    assert_eq!((run.status, part(&run, "write").model_name.as_str()), (Status::Done, "Gemini 4 Neon"));
    assert_eq!(part(&run, "image").ended_at, before, "the picture was left alone");
}

#[tokio::test(flavor = "multi_thread")]
async fn follow_ups_know_what_came_before() {
    let mut t = setup(ALL, json!({ "describe": false })).await;
    let (at, _) = t.go(ask(BIG)).await;
    t.follow(&at, "Fix the code so the title is bigger").await;
    let sent = t.mock.calls().last().unwrap()["body"].to_string();
    assert!(sent.contains("Rooftop Friday") && sent.contains("file=index.html"));
    assert_eq!(t.session(&at.session_id).await.runs.len(), 2);
    let (_, c) = t.follow(&at, "Change the background of the poster image to night").await;
    assert_eq!((c.parts[0].job.as_str(), c.parts[0].model_name.as_str()), ("edit", "Nano Banana 3"));
    let edit = t.mock.calls().into_iter().rfind(|c| c["body"]["generationConfig"]["responseModalities"].is_array()).unwrap();
    assert!(edit["body"]["contents"][0]["parts"][0]["inlineData"].is_object(), "the earlier picture was sent along");
}

#[tokio::test(flavor = "multi_thread")]
async fn attached_pictures_reach_the_picture_model() {
    let mut t = setup(&["openai"], json!({})).await;
    let photo = Upload { name: Some("me.png".into()), mime: Some("image/png".into()), base64: t.mock.png.clone() };
    let (_, run) = t.go(Request { attachments: vec![photo], ..ask("Remove the background from this photo") }).await;
    assert_eq!(run.status, Status::Done, "{:?}", run.error);
    assert!(t.mock.calls().iter().any(|c| c["path"].as_str().unwrap().ends_with("/images/edits") && c["model"] == "gpt-image-2.6-sunburst"));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_double_check_repairs_real_mistakes_only() {
    let t = setup(ALL, json!({ "check": true })).await;
    let check = |run: &Run| run.parts.iter().find(|p| p.role == "check").unwrap().clone();
    let (at, a) = t.go(ask(&format!("{BIG} FIND_BUG"))).await;
    let c = check(&a);
    assert_eq!(c.status, Status::Done);
    assert_ne!(c.family.as_deref(), Some("gpt"));
    assert!(c.notes[0].contains("no title"));
    assert!(t.engine.host.read_text(&at.session_id, "index.html").unwrap().contains("Fixed page"));
    let (_, b) = t.go(ask(BIG)).await;
    assert!(check(&b).notes[0].contains("nothing to fix"));
}

#[tokio::test(flavor = "multi_thread")]
async fn openrouter_alone_can_do_everything() {
    let mut t = setup(&["openrouter"], json!({})).await;
    let (_, run) = t.go(ask(BIG)).await;
    assert_eq!(run.status, Status::Done, "{:?}", run.error);
    assert!(run.parts.iter().all(|p| p.via.as_deref() == Some("openrouter")));
    assert_eq!(part(&run, "image").cost.unwrap().0, 0.04);
    assert!(t.mock.calls().iter().any(|c| c["model"] == "anthropic/claude-opus-5.6"));
}

#[tokio::test(flavor = "multi_thread")]
async fn social_questions_go_to_grok_with_x_search_on() {
    let mut t = setup(ALL, json!({})).await;
    let (_, run) = t.go(ask("what are people saying about the new iphone on X")).await;
    assert_eq!(run.parts[0].model_name, "Grok 4.7");
    assert!(t.mock.calls().last().unwrap()["body"]["tools"].as_array().unwrap().iter().any(|x| x["type"] == "x_search"));
    assert_eq!(run.parts[0].sources[0].title.as_deref(), Some("Example A"));
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_connected_gives_a_clear_message() {
    let t = setup(&[], json!({})).await;
    let (_, run) = t.go(ask("hello")).await;
    assert_eq!(run.status, Status::Failed);
    assert!(run.error.unwrap().contains("Open Models and connect one"));
}

#[tokio::test(flavor = "multi_thread")]
async fn keys_are_never_sent_to_the_screen() {
    let mut t = setup(&[], json!({})).await;
    assert_eq!(t.engine.set_key("openai", " good\n").await.unwrap(), "ready");
    assert_eq!(t.connection("openai")["status"], "ready");
    assert!(!t.engine.state().to_string().contains("\"key\""));
    assert!(!json!(t.heard()).to_string().contains("\"key\":"));
    let saved: Value = serde_json::from_slice(&std::fs::read(t.root.path().join(".strum/keys.json")).unwrap()).unwrap();
    assert_eq!(saved["openai"], "good");
    // Taking it away again removes it from the disk too.
    assert_eq!(t.engine.set_key("openai", "").await.unwrap(), "missing");
    assert_eq!(std::fs::read_to_string(t.root.path().join(".strum/keys.json")).unwrap(), "{}");
    assert_eq!(t.engine.set_key("codex", "x").await.unwrap_err().message, "Unknown connection.");
}

/* ---------- New ---------- */

#[tokio::test(flavor = "multi_thread")]
async fn a_deleted_conversation_never_comes_back() {
    // The JavaScript version could write it again when a save or a picture's description came late.
    let mut t = setup(ALL, json!({})).await;
    let (done, _) = t.go(ask("make me a logo for my chai shop")).await;
    t.mock.rules(json!([{ "who": "anthropic", "path": "/messages", "hang": true }]));
    let busy = t.engine.run(ask("Fix this bug in my python script")).await.unwrap();
    for at in [&done, &busy] {
        let (a, b) = tokio::join!(t.engine.rename(&at.session_id, "Late"), t.engine.remove(&at.session_id));
        assert!(a.is_ok() || a.unwrap_err().message == "That conversation is gone.");
        b.unwrap();
    }
    tokio::time::sleep(Duration::from_millis(400)).await;
    for at in [&done, &busy] {
        assert_eq!(t.engine.session(&at.session_id, |_| ()).await.unwrap_err().message, "That conversation is gone.");
        assert!(!t.root.path().join(format!(".strum/session-{}.json", at.session_id)).exists());
        assert!(!t.root.path().join(".strum/files").join(&at.session_id).exists());
    }
    assert_eq!(t.engine.state()["sessions"], json!([]));
    assert!(!t.engine.is_busy());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_screen_ends_up_with_exactly_what_was_saved() {
    let mut t = setup(ALL, json!({ "check": true })).await;
    let (a, run) = t.go(ask(BIG)).await;
    t.engine.redo(Redo { session_id: a.session_id.clone(), run_id: a.run_id.clone(), part_id: part(&run, "write").id.clone(), model: None }).await.unwrap();
    t.engine.wait(&a.run_id).await;
    t.follow(&a, "BLEND_ME find the latest scooter prices and compare which is best").await;
    until("the description", async || t.session(&a.session_id).await.files["poster.png"].contains_key("described")).await;
    let events: String = t.heard().iter().map(|e| format!("{e}\n")).collect();
    let mut node = Command::new("node").arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("test/replay.mjs")).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    node.stdin.take().unwrap().write_all(events.as_bytes()).unwrap();
    let screen: Value = serde_json::from_slice(&node.wait_with_output().unwrap().stdout).unwrap();
    let saved = json!(t.session(&a.session_id).await);
    let mut wrong = vec![];
    compare("runs", &screen["runs"], &saved["runs"], &mut wrong);
    compare("files", &screen["files"], &saved["files"], &mut wrong);
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
    let on_disk: Session = t.engine.host.load(&format!("session-{}", a.session_id)).unwrap();
    assert_eq!(json!(on_disk)["runs"], saved["runs"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_was_cut_off_opens_as_stopped() {
    let mut t = setup(ALL, json!({})).await;
    t.mock.rules(json!([{ "who": "anthropic", "path": "/messages", "hang": true }]));
    let at = t.engine.run(ask("Fix this bug in my python script")).await.unwrap();
    // A second engine on the same folder is what a new start after a crash looks like.
    let second = Engine::new(host(&t.root, &t.mock, &[]));
    let s = second.session(&at.session_id, |s| s.clone()).await.unwrap();
    assert_eq!((s.runs[0].status, s.runs[0].ended_at), (Status::Stopped, Some(s.runs[0].started_at)));
    assert_eq!(second.state()["sessions"][0]["title"], "Fix this bug in my python script");
    for bad in ["", "../x", "keys", "nothere"] {
        assert_eq!(second.session(bad, |_| ()).await.unwrap_err().message, "That conversation is gone.", "{bad}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn names_settings_and_the_list_of_others() {
    let t = setup(ALL, json!({})).await;
    let (at, _) = t.go(ask("what is the capital of france")).await;
    t.engine.rename(&at.session_id, &format!("  {}  ", "é".repeat(100))).await.unwrap();
    assert_eq!(t.session(&at.session_id).await.title, "é".repeat(80));
    assert_eq!(t.engine.state()["sessions"][0]["title"], "é".repeat(80));
    t.engine.set_settings(json!({ "off": ["openai", "gemini", "xai"] }).as_object().unwrap().clone()).await.unwrap();
    assert_eq!((t.connection("openai")["status"].as_str(), t.connection("anthropic")["status"].as_str()), (Some("off"), Some("ready")));
    assert!(t.engine.others("code").iter().all(|c| c["conn"] == "anthropic") && !t.engine.others("code").is_empty());
    t.engine.set_settings(json!({ "off": [] }).as_object().unwrap().clone()).await.unwrap();
    assert_eq!(t.connection("openai")["status"], "ready");
    let message = |e: Result<Place, ModelError>| e.unwrap_err().message;
    assert_eq!(message(t.engine.run(ask("  ")).await), "Type what you want first.");
    assert_eq!(message(t.engine.run(Request { session_id: Some("nothere".into()), ..ask("hi") }).await), "That conversation is gone.");
    assert_eq!(t.engine.setup("claude-code", "anything").unwrap_err().message, "Unknown step.");
    assert_eq!(t.engine.setup("openai", "install").unwrap_err().message, "Unknown step.");
}

#[tokio::test(flavor = "multi_thread")]
async fn todays_scores_are_used_and_saved() {
    let mut t = setup(ALL, json!({})).await;
    let none = t.engine.refresh_rankings().await;
    assert!(none.unwrap_err().message.starts_with("Could not get today's scores."), "an empty list is not today's scores");
    let golden: Value = serde_json::from_str(include_str!("../test/golden/rankings.json")).unwrap();
    let feed = golden["tables"].as_object().unwrap().values().find(|t| t["table"]["live"] == true).unwrap()["input"]["feed"].clone();
    t.mock.tell(json!({ "scores": { "feed": feed } }));
    let r = t.engine.refresh_rankings().await.unwrap();
    assert!(r["checked"].is_string() && r["added"].is_array());
    assert_eq!(t.engine.state()["rankings"]["live"], true);
    assert!(t.root.path().join(".strum/rankings.json").exists());
}
