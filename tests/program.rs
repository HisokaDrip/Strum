//! The program itself: starting, a second start, a newer copy, and stopping. It always gets a home folder of its own
//! and a port of its own, so it never meets the Strum that somebody is really using.
#![cfg(windows)]

mod common;

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use common::TempDir;
use serde_json::Value;

fn strum(program: &Path, home: &Path, args: &[&str]) -> Command {
    assert!(home.starts_with(std::env::temp_dir()), "never the real home folder");
    let mut c = Command::new(program);
    c.args(args).env_clear().stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for name in ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"] {
        c.env(name, home);
    }
    let windows = std::env::var("SystemRoot").unwrap();
    // No internet for today's scores: this address answers nobody.
    c.env("PATH", format!(r"{windows}\System32")).env("SystemRoot", windows).env("STRUM_SCORES", "http://127.0.0.1:9");
    c
}
/// STRUM_EXE chooses another file, for example the release build that people will download.
fn the_program() -> PathBuf {
    std::env::var_os("STRUM_EXE").map_or_else(|| env!("CARGO_BIN_EXE_strum").into(), PathBuf::from)
}
fn free_port() -> String {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port().to_string()
}
fn note(home: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(home.join(".strum/running.json")).ok()?).ok()
}
fn wait_for<T>(what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(start.elapsed() < Duration::from_secs(10), "waited too long for {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}
fn started(child: &Child, home: &Path) -> Value {
    wait_for("the start", || note(home).filter(|n| n["pid"] == child.id()))
}
fn status(url: &str) -> String {
    let (host, path) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let mut io = TcpStream::connect(host).unwrap();
    write!(io, "GET /{path} HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n\r\n").unwrap();
    let mut all = String::new();
    io.read_to_string(&mut all).unwrap();
    all.lines().next().unwrap().to_string()
}
fn said(o: Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}

#[test]
fn start_second_start_newer_copy_and_quit() {
    let (home, apps) = (TempDir::new(), TempDir::new());
    let (home, program) = (home.path(), &the_program());
    let port = free_port();
    let mut first = strum(program, home, &["--no-open", "--port", &port]).spawn().unwrap();
    let n = started(&first, home);
    let url = n["url"].as_str().unwrap();
    assert!(url.starts_with(&format!("http://127.0.0.1:{port}/?t=")));
    assert!(status(url).contains("302"));

    // A second start only opens the window of the first one.
    let again = strum(program, home, &["--no-open"]).output().unwrap();
    assert!(said(again).contains("already running"));
    assert_eq!(note(home).unwrap(), n);
    assert!(first.try_wait().unwrap().is_none());

    // A copy from another folder takes over.
    let newer = apps.path().join("strum.exe");
    std::fs::copy(program, &newer).unwrap();
    let mut second = strum(&newer, home, &["--no-open", "--port", &free_port()]).spawn().unwrap();
    let n = started(&second, home);
    assert_eq!(n["dir"], apps.path().to_string_lossy().as_ref());
    wait_for("the end of the older copy", || first.try_wait().unwrap());
    assert!(status(n["url"].as_str().unwrap()).contains("302"));

    let quit = strum(program, home, &["--quit"]).output().unwrap();
    assert!(said(quit).contains("Strum has stopped."));
    wait_for("the end", || second.try_wait().unwrap());
    let quit = strum(program, home, &["--quit"]).output().unwrap();
    assert!(said(quit).contains("was not running"));

    // Nothing went wrong, and the secret is not in the log.
    let log = std::fs::read_to_string(home.join(".strum/log.txt")).unwrap_or_default();
    assert_eq!(log, "");
}

#[test]
fn a_note_about_another_program_is_ignored() {
    // The number in the note belongs to this test by now, and nothing answers at the address.
    let home = TempDir::new();
    std::fs::create_dir_all(home.path().join(".strum")).unwrap();
    std::fs::write(home.path().join(".strum/running.json"), format!(r#"{{"pid":{},"url":"http://127.0.0.1:{}/?t=x","dir":"x","version":"1.1.0"}}"#, std::process::id(), free_port())).unwrap();
    let program = &the_program();
    let mut child = strum(program, home.path(), &["--no-open", "--port", &free_port()]).spawn().unwrap();
    started(&child, home.path());
    child.kill().unwrap();
    child.wait().unwrap();
}
