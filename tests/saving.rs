//! Saved chats, files and settings. test/golden/saved was written by the Node version (test/golden/saved.mjs).

mod common;

use std::fs;
use std::path::Path;
use std::sync::Arc;

use common::TempDir;
use serde_json::{Map, Value, json};
use strum::host::{Env, Host, from_base64, to_base64};
use strum::js;
use strum::log::hide;
use strum::rankings::build_rankings;
use strum::runstate::{Outcome, Session, Status};
use strum::settings::Settings;

fn host(dir: &TempDir) -> Host {
    Host::new(dir.path().to_path_buf(), Env::default())
}
fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap().map(Result::unwrap) {
        let target = to.join(e.file_name());
        if e.path().is_dir() {
            copy(&e.path(), &target);
        } else {
            fs::copy(e.path(), target).unwrap();
        }
    }
}

#[test]
fn chats_that_the_node_version_saved_open_and_lose_nothing() {
    let dir = TempDir::new();
    let h = host(&dir);
    copy(Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/test/golden/saved")), &h.data_dir);
    let lines: Vec<Value> = h.load("sessions").expect("the list of chats opens");
    assert_eq!(lines.len(), 5);
    let mut seen = (0, 0, 0);
    for line in &lines {
        let name = format!("session-{}", line["id"].as_str().unwrap());
        let before: Value = h.load(&name).unwrap();
        let s: Session = h.load(&name).unwrap_or_else(|| panic!("{name} opens"));
        assert_eq!(s.title, line["title"]);
        for r in &s.runs {
            seen.0 += r.parts.len();
            seen.1 += r.parts.iter().filter(|p| p.role != "work").count();
            seen.2 += usize::from(r.status == Status::Running);
        }
        for f in s.files.keys() {
            assert!(!h.read_file(&s.id, f).unwrap().is_empty(), "{f}");
        }
        h.save(&name, &s).unwrap();
        let after: Value = h.load(&name).unwrap();
        assert_eq!(after, before, "{name} is the same after saving it again");
    }
    assert!(seen.0 >= 14 && seen.1 >= 4 && seen.2 == 1, "the examples hold parts, joins, checks and one that was cut off: {seen:?}");
    let s = Settings::load(h.load("settings"));
    assert_eq!((s.text("look"), s.is_on("check"), s.is_on("sound")), ("contrast", true, true));
    assert_eq!(s.0["fromTheFuture"], json!({ "keep": "me" }));
    assert_eq!(h.load::<Map<String, Value>>("keys").unwrap()["openai"], "good");
}

#[test]
fn half_a_character_in_an_old_file_does_not_lock_the_file() {
    assert!(serde_json::from_str::<Value>(r#""a\ud83d""#).is_err(), "this is why it needs care");
    for (json, want) in
        [(r#""a\ud83d""#, "a\u{fffd}"), (r#""\udfb8b""#, "\u{fffd}b"), (r#""\ud83c\udfb8""#, "🎸"), (r#""\\ud83d \ud83d x""#, "\\ud83d \u{fffd} x"), (r#""\ud83d\ud83c\udfb8""#, "\u{fffd}🎸")]
    {
        assert_eq!(js::parse_json::<String>(json).unwrap(), want, "{json}");
    }
    assert!(js::parse_json::<Value>(r#"{"a":"\ud83d""#).is_err(), "a broken file is still a broken file");
}

#[test]
fn nothing_outside_a_conversation_can_be_read_or_written() {
    let dir = TempDir::new();
    let h = host(&dir);
    h.save("keys", &json!({ "openai": "secret" })).unwrap();
    h.write_file("abc1", "a/b.txt", b"hi").unwrap();
    assert_eq!(h.read_file("abc1", "a/../a/./b.txt").unwrap(), b"hi");
    for bad in ["../../keys.json", "..", "a/../../abc2/x", "/etc/passwd", "a/../.."] {
        assert!(h.read_file("abc1", bad).is_err() && h.write_file("abc1", bad, b"x").is_err(), "{bad}");
    }
    #[cfg(windows)]
    for bad in ["C:\\Windows\\win.ini", "C:x", "\\\\server\\share\\x", "..\\..\\keys.json", "a/b.txt:hidden"] {
        assert!(h.read_file("abc1", bad).is_err() && h.write_file("abc1", bad, b"x").is_err(), "{bad}");
    }
    for id in ["", "..", "a/b", "a.b", "a b", "é"] {
        assert!(h.read_file(id, "x").is_err() && h.write_file(id, "x", b"x").is_err() && h.remove_files(id).is_err(), "{id:?}");
    }
    h.remove_files("abc1").unwrap();
    h.remove_files("abc1").unwrap();
    assert!(h.load::<Value>("keys").is_some());
}

#[test]
fn many_saves_at_once_never_leave_a_broken_or_forgotten_file() {
    let dir = TempDir::new();
    let h = Arc::new(host(&dir));
    let all: Vec<_> = (0..8)
        .map(|n| {
            let h = h.clone();
            std::thread::spawn(move || {
                for i in 0..15 {
                    h.save("sessions", &json!({ "from": n, "i": i, "fill": "x".repeat(20_000) })).unwrap();
                    assert_eq!(h.load::<Value>("sessions").expect("always whole")["fill"].as_str().unwrap().len(), 20_000);
                }
            })
        })
        .collect();
    all.into_iter().for_each(|t| t.join().unwrap());
    assert_eq!(fs::read_dir(&h.data_dir).unwrap().count(), 1, "no temporary files are left");
    h.forget("sessions").unwrap();
    h.forget("sessions").unwrap();
    assert!(h.load::<Value>("sessions").is_none());
}

#[test]
fn finished_files_get_the_same_folder_name_as_before() {
    let dir = TempDir::new();
    let h = host(&dir);
    // Printed by folderFor() of the Node version.
    for (title, want) in [
        ("Fix my code: \"now\"!", "Fix my code now"),
        ("", "Untitled"),
        ("???", "Untitled"),
        ("मेरे लिए एक logo बनाओ", "मर लए एक logo बनओ"),
        ("café 🎸 naïve_résumé-2", "café naïve_résumé-2"),
        (&"x".repeat(60), &"x".repeat(48)),
        (&"word ".repeat(12), "word word word word word word word word word wor"),
        (" a \t b\u{a0}c ", "a bc"),
        (&format!("{} yz", "x".repeat(47)), &"x".repeat(47)),
    ] {
        let folder = h.folder_for("abc123xyz", title, 1_798_000_000_000, "");
        let name = folder.file_name().unwrap().to_str().unwrap();
        assert_eq!(&name[11..], format!("{want} xyz"), "{title:?}");
        assert!(name.starts_with("2026-12-2"), "{name}");
        assert_eq!(folder.parent().unwrap(), h.out_dir);
    }
    assert!(h.folder_for("abc", "t", 0, "D:/mine").starts_with("D:/mine"));

    h.write_file("abc1", "index.html", b"<p>").unwrap();
    h.write_file("abc1", "img/p.png", b"PNG").unwrap();
    let to = h.folder_for("abc1", "Page", 0, "");
    h.publish("abc1", &to, &Outcome { text: "Here:\n\n{{file:index.html}}\n".into(), files: vec!["index.html".into(), "img/p.png".into()] }).unwrap();
    assert_eq!(fs::read_to_string(to.join("answer.md")).unwrap(), "Here:\n\n(index.html)");
    assert_eq!(fs::read(to.join("img/p.png")).unwrap(), b"PNG");
    let words_only = h.folder_for("abc1", "Words", 0, "");
    h.publish("abc1", &words_only, &Outcome { text: "Only words".into(), files: vec![] }).unwrap();
    assert!(!words_only.exists(), "an answer without files makes no folder");
}

#[test]
fn settings_keep_what_they_know_and_ignore_the_rest() {
    let mut s = Settings::load(Some(json!({ "look": "light", "off": ["xai"] }).as_object().cloned().unwrap()));
    assert_eq!(s.text("look"), "dark", "an old look falls back to the dark one");
    assert!(s.is_off("xai") && !s.is_off("openai"));
    s.change(json!({ "check": true, "evil": 1, "saveTo": "D:/x" }).as_object().cloned().unwrap());
    assert!(s.is_on("check") && !s.0.contains_key("evil"));
    assert_eq!(s.text("saveTo"), "D:/x");
}

#[test]
fn the_saved_scores_open_again() {
    let dir = TempDir::new();
    let h = host(&dir);
    let r = build_rankings(None, None, None, 0);
    h.save("rankings", &r).unwrap();
    assert_eq!(h.load::<strum::rankings::Rankings>("rankings").unwrap(), r);
}

#[test]
fn bytes_survive_the_trip_through_text() {
    let bytes: Vec<u8> = (0..=255).collect();
    assert_eq!(from_base64(&to_base64(&bytes)).unwrap(), bytes);
    assert_eq!(from_base64("aGk").unwrap(), b"hi", "without the padding");
    assert_eq!(from_base64(" aG\nk= ").unwrap(), b"hi", "with spaces");
    assert!(from_base64("%%%").is_err());
}

#[test]
fn the_log_never_holds_a_key() {
    // Made-up values with the shape of real ones, put together here so that no scanner takes them for real.
    let shapes = [
        ["sk", "-ant-api03-abcdefghijk"].concat(),
        ["xai", "-0123456789abcdef"].concat(),
        ["AI", "zaSyA1234567890abcdefg"].concat(),
        ["eyJ", "hbGciOiJIUzI1NiJ9.eyJzdWIi.abc"].concat(),
        "Bearer something".into(),
        "http://127.0.0.1:4747/?t=abcDEF123".into(),
        "0123456789abcdefghijABCDEFGHIJ_-xyz".into(),
    ];
    for secret in shapes {
        let line = hide(&format!("Incorrect API key provided: {secret} (401)"));
        let tail = &secret[secret.len() - 6..];
        assert!(line.contains("[hidden]") && !line.contains(tail) && line.ends_with("(401)"), "{line}");
    }
    assert_eq!(hide("OpenAI is having trouble right now (503)."), "OpenAI is having trouble right now (503).");
}
