//! Errors go to ~/.strum/log.txt, because the app has no console window. Anything that looks like a key
//! or a sign-in token is taken out first.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;

use crate::re;

static FILE: OnceLock<PathBuf> = OnceLock::new();
const FULL: u64 = 512 * 1024;

/// Starts writing to this file. Until then errors are only printed.
pub fn open(file: PathBuf) {
    let _ = FILE.set(file);
    std::panic::set_hook(Box::new(|info| error(&format!("Strum crashed: {info}"))));
}

pub fn error(message: &str) {
    let line = format!("{} {}\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"), hide(message));
    let _ = std::io::stderr().write_all(line.as_bytes());
    let Some(file) = FILE.get() else { return };
    if fs::metadata(file).is_ok_and(|m| m.len() > FULL) {
        let _ = fs::rename(file, file.with_extension("old.txt"));
    }
    let _ = file.parent().map(fs::create_dir_all);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(file) {
        let _ = f.write_all(line.as_bytes());
    }
}

/// Takes out everything that is shaped like a secret.
pub fn hide(text: &str) -> String {
    let t = re!(r"\bBearer\s+\S+", "i").replace_all(text, "Bearer [hidden]");
    let t = re!(r"([?&](?:t|key|token|api_key)=)[^&\s]+", "i").replace_all(&t, "$1[hidden]");
    let t = re!(r"\b(?:sk|rk|pk|xai|gsk|gh[a-z]|aa|key)[-_][\w*.-]{6,}", "i").replace_all(&t, "[hidden]");
    let t = re!(r"\b(?:AIza|eyJ)[\w.-]{8,}").replace_all(&t, "[hidden]");
    re!(r"[A-Za-z0-9_-]{32,}").replace_all(&t, "[hidden]")
}
