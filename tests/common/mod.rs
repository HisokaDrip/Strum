//! Helpers that several test files share.
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{Value, json};
use strum::providers::{Effort, File, Out, Task};
use strum::runstate::Link;

/// A folder of its own for one test, gone afterwards. No test ever touches the real home folder.
pub struct TempDir(PathBuf);
impl TempDir {
    pub fn new() -> Self {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("strum-test-{}-{}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }
    pub fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The stand-in for the companies' tools. Cargo builds it together with the tests.
pub fn fake_tool() -> PathBuf {
    let mut at = std::env::current_exe().unwrap();
    let name = format!("fake_tool{}", std::env::consts::EXE_SUFFIX);
    while at.pop() {
        let tool = at.join("examples").join(&name);
        if tool.is_file() {
            return tool;
        }
    }
    panic!("build it with: cargo build --example fake_tool");
}

/// A question, from the notes of the JavaScript version.
pub fn task(o: &Value) -> Task {
    let text = |k: &str, or: &str| o[k].as_str().unwrap_or(or).to_string();
    Task {
        model: text("model", "m-1"),
        system: text("system", ""),
        prompt: text("prompt", ""),
        files: o["files"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| File { name: f["name"].as_str().unwrap().into(), mime: f["mime"].as_str().unwrap().into(), base64: f["base64"].as_str().unwrap().into() })
            .collect(),
        tools: o["tools"].as_array().into_iter().flatten().map(|t| t.as_str().unwrap().into()).collect(),
        effort: match o["effort"].as_str() {
            Some("quick") => Effort::Quick,
            Some("deep") => Effort::Deep,
            _ => Effort::Normal,
        },
        shape: text("shape", "auto"),
    }
}
/// A piece of an answer in the form of the JavaScript version.
pub fn shown(o: Out) -> Value {
    let link = |l: Link| json!(l);
    match o {
        Out::Text(t) => json!({ "text": t }),
        Out::Thinking => json!({ "thinking": true }),
        Out::Source(l) => json!({ "source": link(l) }),
        Out::Found(l) => json!({ "found": link(l) }),
        Out::Picture { base64, mime } => json!({ "picture": { "base64": base64, "mime": mime } }),
        Out::Usage(u) => json!({ "usage": u }),
        Out::Note(n) => json!({ "note": n }),
    }
}
