//! Runs the companies' REAL tools against a stand-in server on this computer (test/tool-server.mjs), the port of
//! test/cli.test.mjs. Set STRUM_CLI_DIR to the folder with claude.exe, codex.exe or grok.exe in it, then run:
//! cargo test --test real_tools -- --ignored
//! The tools get an empty home folder and a made-up key, so no real account and no plan is ever used.
#![cfg(windows)]

mod common;

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::TempDir;
use serde_json::{Value, json};
use strum::engine::{Engine, Request, Upload};
use strum::host::{Env, Host};
use strum::runstate::{Run, Status};

struct World {
    engine: Arc<Engine>,
    server: Child,
    hear: BufReader<std::process::ChildStdout>,
    png: String,
    root: TempDir,
}
impl Drop for World {
    fn drop(&mut self) {
        let _ = self.server.kill();
        let _ = self.server.wait();
    }
}
fn tool(name: &str) -> Option<PathBuf> {
    let exe = PathBuf::from(std::env::var_os("STRUM_CLI_DIR").expect("set STRUM_CLI_DIR")).join(format!("{name}.exe"));
    exe.is_file().then_some(exe)
}
/// A small .cmd file stands for "installed and signed in" and points the real tool at the stand-in server.
fn wrap(bin: &Path, home: &Path, name: &str, real: &Path, signed_in: (&str, &str), vars: &[(&str, String)]) {
    let mut lines = format!("@echo off\r\nif \"%~1\"==\"{}\" (\r\n  echo {}\r\n  exit /b 0\r\n)\r\n", signed_in.0, signed_in.1);
    for folder in ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA"] {
        lines += &format!("set \"{folder}={}\"\r\n", home.display());
    }
    vars.iter().for_each(|(k, v)| lines += &format!("set \"{k}={v}\"\r\n"));
    std::fs::write(bin.join(format!("{name}.cmd")), format!("{lines}\"{}\" %*\r\n", real.display())).unwrap();
}
async fn world() -> World {
    let root = TempDir::new();
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("test/tool-server.mjs");
    let mut server = Command::new("node").arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let (mut hear, mut line) = (BufReader::new(server.stdout.take().unwrap()), String::new());
    hear.read_line(&mut line).unwrap();
    let about: Value = serde_json::from_str(&line).unwrap();
    let base = about["base"].as_str().unwrap();
    let (bin, home) = (root.path().join("bin"), root.path().join("tool home"));
    for folder in [&bin, &home.join(".codex"), &home.join(".grok")] {
        std::fs::create_dir_all(folder).unwrap();
    }
    if let Some(real) = tool("claude") {
        let vars = [("ANTHROPIC_BASE_URL", base.to_string()), ("ANTHROPIC_API_KEY", "k".into()), ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1".into())];
        wrap(&bin, &home, "claude", &real, ("auth", r#"{"loggedIn":true,"subscriptionType":"max"}"#), &vars);
    }
    if let Some(real) = tool("codex") {
        let config = format!("model_provider = \"mock\"\n[model_providers.mock]\nname = \"mock\"\nbase_url = \"{base}/v1\"\nwire_api = \"responses\"\nenv_key = \"STRUM_TEST_KEY\"\n");
        std::fs::write(home.join(".codex/config.toml"), config).unwrap();
        wrap(&bin, &home, "codex", &real, ("login", "Logged in using ChatGPT"), &[("CODEX_HOME", home.join(".codex").display().to_string()), ("STRUM_TEST_KEY", "k".into())]);
    }
    if let Some(real) = tool("grok") {
        let config =
            format!("[endpoints]\nxai_api_base_url = \"{base}/v1\"\n[model.\"grok-4.7\"]\nmodel = \"grok-4.7\"\nbase_url = \"{base}/v1\"\napi_key = \"x\"\n[models]\ndefault = \"grok-4.7\"\n");
        std::fs::write(home.join(".grok/config.toml"), config).unwrap();
        wrap(&bin, &home, "grok", &real, ("models", "* grok-4.7 (default)"), &[("XAI_API_KEY", "x".into())]);
    }
    let windows = std::env::var("SystemRoot").unwrap();
    let env = [
        ("PATH", format!(r"{};{windows}\System32", bin.display())),
        ("SystemRoot", windows.clone()),
        ("ComSpec", format!(r"{windows}\System32\cmd.exe")),
        ("TEMP", root.path().display().to_string()),
        ("TMP", root.path().display().to_string()),
    ];
    let host = Host::new(root.path().to_path_buf(), Env::from_pairs(env));
    host.save("settings", &json!({ "autoRank": false, "describe": false })).unwrap();
    let engine = Engine::new(host);
    engine.start();
    engine.checked().await;
    World { engine, server, hear, png: about["png"].as_str().unwrap().into(), root }
}
impl World {
    async fn go(&self, request: Request) -> Run {
        let at = self.engine.run(request).await.unwrap();
        self.engine.wait(&at.run_id).await;
        self.engine.session(&at.session_id, |s| s.runs.last().cloned()).await.unwrap().unwrap()
    }
    fn calls(&mut self) -> Vec<Value> {
        writeln!(self.server.stdin.as_mut().unwrap(), "calls").unwrap();
        let mut line = String::new();
        self.hear.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
    fn is_ready(&self, id: &str) -> bool {
        self.engine.state()["connections"].as_array().unwrap().iter().any(|c| c["id"] == id && c["status"] == "ready")
    }
    /// Programs that work in the folder of this test. Other copies of the tools on this computer are not counted.
    fn running(&self) -> usize {
        let here = self.root.path().file_name().unwrap().to_string_lossy().into_owned();
        let ask = format!("@(Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{here}*' -and $_.ProcessId -ne $PID }}).Count");
        let out = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &ask]).output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
    }
}
fn ask(prompt: &str) -> Request {
    Request { prompt: json!(prompt), ..Request::default() }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the real tools, see the top of this file"]
async fn every_installed_tool_answers() {
    let mut w = world().await;
    let mut tried = 0;
    for (id, name, prompt, answer) in [
        ("claude-code", "claude", "Fix this bug in my python script", "Hello from claude-opus-5-6"),
        ("codex", "codex", "write a poem about rain", "Hello from gpt-6.3-astra"),
        ("grok-cli", "grok", "what are people saying about chai on X", "Hello from grok-4.7"),
    ] {
        if tool(name).is_none() {
            println!("{name} is not installed, so it was not tried");
            continue;
        }
        assert!(w.is_ready(id), "{id}: {}", w.engine.state()["connections"]);
        let run = w.go(ask(prompt)).await;
        assert_eq!((run.status, run.parts[0].via.as_deref()), (Status::Done, Some(id)), "{:?}", run.error);
        assert!(run.result.text.contains(answer), "{}", run.result.text);
        tried += 1;
    }
    assert!(tried > 0, "no tool in STRUM_CLI_DIR");
    if tool("claude").is_some() {
        let call = w.calls().into_iter().find(|c| c["url"].as_str().unwrap().contains("/v1/messages") && c["raw"].as_str().unwrap().contains("python script")).unwrap();
        assert_eq!(call["body"]["tools"].as_array().map_or(0, Vec::len), 0, "Claude Code was started without any tools");
        assert!(call["body"]["system"].to_string().contains("Do the whole request"), "the system text from the file arrived");
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the real tools, see the top of this file"]
async fn a_picture_arrives_as_a_picture() {
    let mut w = world().await;
    let shot = Upload { name: Some("shot.png".into()), mime: Some("image/png".into()), base64: w.png.clone() };
    let run = w.go(Request { attachments: vec![shot], ..ask("What does this error mean?") }).await;
    assert_eq!(run.status, Status::Done, "{:?}", run.error);
    assert!(w.calls().iter().any(|c| c["raw"].as_str().unwrap().contains("\"type\":\"image\"") || c["raw"].as_str().unwrap().contains("input_image")));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the real tools, see the top of this file"]
async fn stopping_a_run_ends_the_tool_too() {
    let mut w = world().await;
    let at = w.engine.run(ask("Fix this bug in my python script HANG_NOW")).await.unwrap();
    let start = Instant::now();
    while !w.calls().iter().any(|c| c["raw"].as_str().unwrap().contains("HANG_NOW")) {
        assert!(start.elapsed() < Duration::from_secs(20), "the tool never asked");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(w.running() > 0, "the tool is running");
    let stopping = Instant::now();
    w.engine.stop(&at.run_id);
    w.engine.wait(&at.run_id).await;
    println!("stopped after {:?}", stopping.elapsed());
    assert_eq!(w.engine.session(&at.session_id, |s| s.runs[0].status).await.unwrap(), Status::Stopped);
    assert_eq!(w.running(), 0, "nothing is left running");
}
