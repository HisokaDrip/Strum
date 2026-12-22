//! The connections that use a plan. test/golden/tools.json holds how the JavaScript version started each tool and
//! what it made of the printed lines. Here a stand-in program (examples/fake_tool.rs) takes the place of the tools.

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use common::{TempDir, fake_tool, shown};
use serde_json::{Value, json};
use strum::host::{Env, Host};
use strum::programs::{self, Start};
use strum::providers::cli::{self, Door, cli_error};
use strum::providers::{ModelError, Out, Task};

fn golden(name: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(format!("{}/test/golden/{name}.json", env!("CARGO_MANIFEST_DIR"))).unwrap()).unwrap()
}
fn error(e: Option<&ModelError>) -> Value {
    e.map_or(Value::Null, |e| json!({ "kind": e.kind.name(), "message": e.message }))
}

/// A computer of its own: a home, a temporary folder and a PATH with only the stand-in tools on it.
struct World {
    root: TempDir,
    host: Host,
}
impl World {
    fn new() -> Self {
        let root = TempDir::new();
        let at = |n: &str| {
            let p = root.path().join(n);
            fs::create_dir_all(&p).unwrap();
            p
        };
        let windows = std::env::var_os("SystemRoot").unwrap_or_default();
        let env = Env::from_pairs([
            ("PATH", at("bin").into_os_string()),
            ("SystemRoot", windows),
            ("TEMP", at("temp").into_os_string()),
            ("APPDATA", at("home/roaming").into_os_string()),
            ("LOCALAPPDATA", at("home/local").into_os_string()),
            ("STRUM_FAKE", at("desk").into_os_string()),
            ("anthropic_api_key", "secret".into()),
            ("ANTHROPIC_AUTH_TOKEN", "secret".into()),
            ("CLAUDECODE", "1".into()),
            ("CLAUDE_CODE_ENTRYPOINT", "x".into()),
            ("OPENAI_API_KEY", "secret".into()),
            ("CODEX_API_KEY", "secret".into()),
            ("XAI_API_KEY", "secret".into()),
            ("GROK_CODE_XAI_API_KEY", "secret".into()),
            ("GEMINI_API_KEY", "secret".into()),
            ("GOOGLE_API_KEY", "secret".into()),
        ]);
        World { host: Host::new(at("home"), env), root }
    }
    fn at(&self, name: &str) -> PathBuf {
        self.root.path().join(name)
    }
    fn answer(&self, plan: &Value) {
        fs::write(self.at("desk/answer.json"), plan.to_string()).unwrap();
        let _ = fs::remove_file(self.at("desk/call.json"));
    }
    fn call(&self) -> Value {
        serde_json::from_slice(&fs::read(self.at("desk/call.json")).expect("the tool was started")).unwrap()
    }
    /// Installs the stand-in, as a program or as a script like the ones that npm makes.
    fn install(&self, tool: &str, script: bool) -> PathBuf {
        if !script {
            let to = self.at(&format!("bin/{tool}.exe"));
            fs::copy(fake_tool(), &to).unwrap();
            return to;
        }
        let to = self.at(&format!("bin/{tool}.cmd"));
        fs::write(&to, format!("@ECHO off\r\nSETLOCAL\r\nendLocal & \"{}\" %*\r\n", fake_tool().display())).unwrap();
        to
    }
    fn left_over(&self) -> usize {
        fs::read_dir(self.at("temp")).unwrap().count()
    }
}

/// Paths in the notes of the JavaScript version start with these words.
fn general(text: &str, folder: &str, home: &Path) -> String {
    text.replace(folder, "$DIR").replace("$DIR\\", "$DIR/").replace(home.to_str().unwrap(), "$HOME").replace('\\', "/")
}
async fn ask(name: &str, door: &Door<'_>, task: &Task, sink: &mut strum::providers::Sink<'_>) -> Result<(), ModelError> {
    match name {
        "claudeCode" => cli::claude_code(door, task, sink).await,
        "codexText" => cli::codex_text(door, task, sink).await,
        "codexImage" => cli::codex_image(door, task, sink).await,
        "grokText" => cli::grok_text(door, task, sink).await,
        "grokImage" => cli::grok_image(door, task, sink).await,
        "antigravityText" => cli::antigravity_text(door, task, sink).await,
        other => panic!("no such tool: {other}"),
    }
}
/// The options in a fixed order, because the order does not matter to the tools.
fn sorted(args: &[Value]) -> Vec<String> {
    let mut all: Vec<String> = args.iter().map(|a| a.as_str().unwrap().to_string()).collect();
    all.sort();
    all
}

#[tokio::test]
async fn every_tool_is_started_and_understood_in_the_same_way() {
    let g = golden("tools");
    let w = World::new();
    let home = w.host.home.to_str().unwrap().to_string();
    let cases = g["cases"].as_array().unwrap();
    for (n, c) in cases.iter().enumerate() {
        let name = c["fn"].as_str().unwrap();
        let tool = c["sent"]["path"].as_str().unwrap().trim_start_matches("BIN/").trim_end_matches(".exe");
        let path = w.at(&format!("bin/{tool}.exe"));
        if !path.exists() {
            w.install(tool, false);
        }
        // Pictures of an earlier case must not be found again.
        let _ = fs::remove_dir_all(w.at("home/.codex"));
        let real = |v: &Value| serde_json::from_str::<Value>(&v.to_string().replace("$HOME", &home.replace('\\', "/"))).unwrap();
        w.answer(&json!({ "lines": real(&c["lines"]), "stderr": c["stderr"], "code": c["code"], "leave": real(&c["leave"]), "look": true }));
        let mut got: Vec<Value> = vec![];
        let result = ask(name, &Door { host: &w.host, path: &path }, &common::task(&c["options"]), &mut |o: Out| got.push(shown(o))).await;
        let what = format!("case {n}, {name}, {}", c["lines"].to_string().chars().take(100).collect::<String>());
        // JavaScript left out the type of a picture, here it is empty.
        got.iter_mut().filter_map(|o| o.get_mut("picture")).filter_map(Value::as_object_mut).for_each(|p| drop(p.remove("mime")));
        assert_eq!(json!(got), c["out"], "{what}");
        assert_eq!(error(result.as_ref().err()), c["error"], "{what}");

        let call = w.call();
        let folder = call["cwd"].as_str().unwrap();
        let args: Vec<Value> = call["args"].as_array().unwrap().iter().map(|a| json!(general(a.as_str().unwrap(), folder, &w.host.home))).collect();
        let stdin: Value = json!(call["stdin"].as_str().unwrap());
        assert!(!json!(args).to_string().contains("quoted") && !json!(args).to_string().contains("kite"), "{what}: the request is never on the command line");
        if name == "antigravityText" {
            // On purpose different: the JavaScript version put short requests on the command line.
            assert!(args.contains(&json!("--no-server")) && call["files"]["request.md"].is_string(), "{what}");
        } else {
            assert_eq!(sorted(&args), sorted(c["sent"]["args"].as_array().unwrap()), "{what}: options");
            assert_eq!(stdin, c["sent"]["stdin"], "{what}: stdin");
            let files = |v: &Value| v["files"].as_object().unwrap().iter().filter(|(k, _)| *k != "prompt.txt").map(|(k, v)| (k.clone(), v.clone())).collect::<std::collections::BTreeMap<_, _>>();
            assert_eq!(files(&call), files(&c["sent"]), "{what}: files");
            let words = |v: &Value| v["files"]["prompt.txt"].as_str().map(|b| String::from_utf8(strum::host::from_base64(b).unwrap()).unwrap());
            assert_eq!(words(&call).map(|t| general(&t, folder, &w.host.home)), words(&c["sent"]).map(|t| t.replace('\\', "/")), "{what}: prompt.txt");
        }
        let seen = call["env"].to_string();
        for key in c["sent"]["unset"].as_array().unwrap() {
            assert!(!seen.contains(&format!("\"{}\"", key.as_str().unwrap())), "{what}: {key} must not reach the tool");
        }
        assert!(seen.contains("\"NO_COLOR\"") && call["window"] == false, "{what}");
        assert_eq!(w.left_over(), 0, "{what}: nothing is left in the temporary folder");
    }
    assert!(cases.len() >= 30);
}

#[tokio::test]
async fn sign_ins_are_checked_in_the_same_way_and_a_real_program_goes_before_a_script() {
    let g = golden("tools");
    let w = World::new();
    for c in g["checks"].as_array().unwrap() {
        let id = c["id"].as_str().unwrap();
        let got = &c["got"];
        if got["installed"] == false {
            continue;
        }
        let tool = got["path"].as_str().unwrap().trim_start_matches("BIN/").trim_end_matches(".exe");
        w.install(tool, true);
        w.answer(&json!({ "lines": c["text"].as_str().unwrap().split('\n').collect::<Vec<_>>(), "stderr": c["stderr"], "code": c["code"] }));
        let r = cli::check_tool(id, &w.host).await;
        assert!(r.path.unwrap().ends_with(format!("bin/{tool}.cmd")));
        assert_eq!(json!([r.ready, r.detail, r.models]), json!([got["ready"], got["detail"], got["models"]]), "{id}: {}", c["text"]);
        assert_eq!(w.call()["args"], c["sent"]["args"]);
    }
    w.install("claude", false);
    assert!(programs::find(&w.host.env, &w.host.home, "claude").unwrap().ends_with("bin/claude.exe"));
    let away = World::new();
    assert_eq!(cli::check_tool("codex", &away.host).await, cli::Checked::default());
    for place in ["home/.local/bin", "home/.grok/bin", "home/local/Programs/grok", "home/local/grok/bin"] {
        let at = away.at(place);
        fs::create_dir_all(&at).unwrap();
        fs::write(at.join("grok.exe"), "").unwrap();
        assert_eq!(programs::find(&away.host.env, &away.host.home, "grok").unwrap(), at.join("grok.exe"));
        fs::remove_file(at.join("grok.exe")).unwrap();
    }
}

#[test]
fn what_a_tool_says_is_understood_in_the_same_way() {
    for c in golden("wire")["cli"].as_array().unwrap() {
        let e = cli_error("Tool", c["text"].as_str().unwrap_or_default(), "tool login");
        assert_eq!(json!([e.kind.name(), e.message]), json!([c["kind"], c["message"]]), "{}", c["text"]);
    }
}

#[tokio::test]
async fn every_option_arrives_whole_through_a_program_and_through_a_script() {
    let args: Vec<String> = golden("wire")["args"].as_array().unwrap().iter().map(|a| a[0].as_str().unwrap().to_string()).filter(|a| !a.contains('\t')).collect();
    for script in [false, true] {
        let w = World::new();
        let program = w.install("claude", script);
        w.answer(&json!({ "lines": ["ok"] }));
        let big = "é🎸".repeat(400_000);
        let mut lines = vec![];
        let start = Start { program: &program, args: &args, folder: w.root.path(), stdin: big.as_bytes(), without: &[] };
        let end = programs::run(&w.host.env, start, |l| lines.push(l.to_string())).await.unwrap();
        assert_eq!((end.code, lines), (0, vec!["ok".to_string()]), "{}", end.stderr);
        assert_eq!(w.call()["args"], json!(args), "script: {script}");
        assert!(w.call()["stdin"] == big.as_str());
    }
}

fn size(p: &Path) -> u64 {
    fs::metadata(p).map_or(0, |m| m.len())
}

#[tokio::test]
async fn stop_ends_the_tool_and_everything_it_started() {
    for script in [false, true] {
        let w = World::new();
        let path = w.install("claude", script);
        w.answer(&json!({ "lines": [r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}"#], "hang": true, "child": true }));
        let (tool, child) = (w.at("desk/self.txt"), w.at("desk/child.txt"));
        let mut got = 0;
        let door = Door { host: &w.host, path: &path };
        let task = Task { prompt: "x".into(), ..Task::default() };
        let mut sink = |_: Out| got += 1;
        let run = cli::claude_code(&door, &task, &mut sink);
        let both_run = async {
            while size(&tool) < 3 || size(&child) < 3 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::select! {
            r = run => panic!("it ended by itself: {r:?}"),
            () = both_run => {}
            () = tokio::time::sleep(Duration::from_secs(20)) => panic!("it did not start"),
        }
        assert_eq!(got, 1, "what came before the stop is kept");
        tokio::time::sleep(Duration::from_millis(100)).await;
        let before = (size(&tool), size(&child));
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!((size(&tool), size(&child)), before, "script: {script}: something is still running");
        assert_eq!(w.left_over(), 0);
    }
}

#[tokio::test]
async fn a_helper_that_a_tool_leaves_behind_cannot_hold_up_the_answer() {
    let w = World::new();
    let path = w.install("claude", false);
    let line = r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}"#;
    w.answer(&json!({ "lines": [line], "child": true, "deaf": true }));
    let t = std::time::Instant::now();
    let mut text = String::new();
    let task = Task { prompt: "x".repeat(3_000_000), ..Task::default() };
    let mut sink = |o: Out| {
        if let Out::Text(t) = o {
            text.push_str(&t)
        }
    };
    cli::claude_code(&Door { host: &w.host, path: &path }, &task, &mut sink).await.unwrap();
    assert!(text == "Hi" && t.elapsed() < Duration::from_secs(8), "{text} {:?}", t.elapsed());
    tokio::time::sleep(Duration::from_millis(100)).await;
    let before = size(&w.at("desk/child.txt"));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(size(&w.at("desk/child.txt")), before, "the helper is gone too");
}
