//! What the engine needs from the computer. This file has the folders and the saved things;
//! web requests are in web.rs and programs in programs.rs.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use base64::Engine as _;
use base64::alphabet::STANDARD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use chrono::{Local, TimeZone};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::js::{self, first, trim};
use crate::re;
use crate::runstate::Outcome;

/// The environment variables. Tests bring their own set, so they never see real keys.
#[derive(Clone, Debug, Default)]
pub struct Env(pub Vec<(OsString, OsString)>);

impl Env {
    pub fn of_this_process() -> Self {
        Env(std::env::vars_os().collect())
    }
    pub fn from_pairs<A: Into<OsString>, B: Into<OsString>>(pairs: impl IntoIterator<Item = (A, B)>) -> Self {
        Env(pairs.into_iter().map(|(a, b)| (a.into(), b.into())).collect())
    }
    /// Windows does not care about capital letters in these names.
    pub fn same_name(a: &OsStr, b: &str) -> bool {
        if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b }
    }
    /// The value, unless it is missing or empty.
    pub fn get(&self, name: &str) -> Option<String> {
        self.0.iter().find(|(k, _)| Self::same_name(k, name)).map(|(_, v)| v.to_string_lossy().into_owned()).filter(|v| !v.is_empty())
    }
}

pub struct Host {
    pub home: PathBuf,
    pub data_dir: PathBuf,
    pub out_dir: PathBuf,
    pub temp_dir: PathBuf,
    pub env: Env,
}

fn not_allowed() -> io::Error {
    io::Error::new(ErrorKind::PermissionDenied, "That path is not allowed.")
}

/// Joins a relative path to a folder and refuses everything that would leave that folder.
pub fn inside(root: &Path, rel: &str) -> io::Result<PathBuf> {
    let mut parts: Vec<&OsStr> = vec![];
    for c in Path::new(rel).components() {
        match c {
            // A colon would open a hidden second stream of a file on Windows.
            Component::Normal(p) if cfg!(windows) && p.to_string_lossy().contains(':') => return Err(not_allowed()),
            Component::Normal(p) => parts.push(p),
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop().ok_or_else(not_allowed)?;
            }
            Component::RootDir | Component::Prefix(_) => return Err(not_allowed()),
        }
    }
    Ok(root.join(parts.into_iter().collect::<PathBuf>()))
}

/// Windows can hold a file for a moment, for example while it is scanned. Try again before giving up.
fn patiently<T>(mut f: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    for wait in [5, 15, 40, 100, 250] {
        match f() {
            Err(e) if matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy | ErrorKind::DirectoryNotEmpty) => std::thread::sleep(Duration::from_millis(wait)),
            other => return other,
        }
    }
    f()
}

/// Runs disk work without holding up the rest of the app.
pub async fn on_disk<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    match tokio::task::spawn_blocking(f).await {
        Ok(v) => v,
        Err(e) => std::panic::resume_unwind(e.into_panic()),
    }
}

impl Host {
    pub fn new(home: PathBuf, env: Env) -> Self {
        let temp_dir = env.get("TEMP").map_or_else(std::env::temp_dir, PathBuf::from);
        Host { data_dir: home.join(".strum"), out_dir: home.join("Strum"), temp_dir, home, env }
    }

    /* ---------- Saved things ---------- */

    fn saved(&self, name: &str) -> PathBuf {
        self.data_dir.join(format!("{name}.json"))
    }
    /// Nothing when it was never saved or cannot be read.
    pub fn load<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let bytes = fs::read(self.saved(name)).ok()?;
        match js::parse_json(&String::from_utf8_lossy(&bytes)) {
            Ok(v) => Some(v),
            Err(e) => {
                crate::log::error(&format!("Could not read the saved file {name}.json: {e}"));
                None
            }
        }
    }
    /// Writes a new file next to the old one and swaps them, so a crash never leaves half a file.
    pub fn save<T: Serialize>(&self, name: &str, value: &T) -> io::Result<()> {
        self.save_bytes(name, &serde_json::to_vec(value)?)
    }
    pub fn save_bytes(&self, name: &str, json: &[u8]) -> io::Result<()> {
        static COUNT: AtomicU64 = AtomicU64::new(0);
        fs::create_dir_all(&self.data_dir)?;
        let to = self.saved(name);
        let new = self.data_dir.join(format!("{name}.json.{}.{}.tmp", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
        let done = write_private(&new, json).and_then(|()| patiently(|| fs::rename(&new, &to)));
        if done.is_err() {
            let _ = fs::remove_file(&new);
        }
        done
    }
    pub fn forget(&self, name: &str) -> io::Result<()> {
        match patiently(|| fs::remove_file(self.saved(name))) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }

    /* ---------- The files of a conversation ---------- */

    fn folder(&self, id: &str) -> io::Result<PathBuf> {
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err(io::Error::new(ErrorKind::InvalidInput, "Bad id."));
        }
        Ok(self.data_dir.join("files").join(id))
    }
    pub fn write_file(&self, id: &str, rel: &str, bytes: &[u8]) -> io::Result<()> {
        let to = inside(&self.folder(id)?, rel)?;
        to.parent().map_or(Ok(()), fs::create_dir_all)?;
        patiently(|| fs::write(&to, bytes))
    }
    pub fn read_file(&self, id: &str, rel: &str) -> io::Result<Vec<u8>> {
        fs::read(inside(&self.folder(id)?, rel)?)
    }
    pub fn read_text(&self, id: &str, rel: &str) -> io::Result<String> {
        self.read_file(id, rel).map(|b| js::decode(&b))
    }
    pub fn remove_files(&self, id: &str) -> io::Result<()> {
        let dir = self.folder(id)?;
        match patiently(|| fs::remove_dir_all(&dir)) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }

    /* ---------- The normal folder that the person can open ---------- */

    pub fn output_home(&self, custom: &str) -> PathBuf {
        if custom.is_empty() { self.out_dir.clone() } else { PathBuf::from(custom) }
    }
    pub fn folder_for(&self, id: &str, title: &str, created_at: i64, custom: &str) -> PathBuf {
        let day = Local.timestamp_millis_opt(created_at).single().map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default();
        let name = re!(r"[^\p{L}\p{N} _-]+", "u").replace_all(title, "");
        let name = re!(r"\s+").replace_all(&name, " ");
        let name = first(trim(&name), 48);
        let name = Some(trim(&name)).filter(|n| !n.is_empty()).unwrap_or("Untitled");
        self.output_home(custom).join(format!("{day} {name} {}", js::last(id, 3)))
    }
    /// Copies a finished result there. The words go into answer.md.
    pub fn publish(&self, id: &str, dir: &Path, result: &Outcome) -> io::Result<()> {
        if result.files.is_empty() {
            return Ok(());
        }
        fs::create_dir_all(dir)?;
        for f in &result.files {
            let to = inside(dir, f)?;
            to.parent().map_or(Ok(()), fs::create_dir_all)?;
            fs::copy(inside(&self.folder(id)?, f)?, to)?;
        }
        let words = re!(r"\{\{file:([^}]+)\}\}").replace_all(&result.text, "($1)");
        if trim(&words).is_empty() { Ok(()) } else { fs::write(dir.join("answer.md"), trim(&words)) }
    }
}

/// Only the owner may read it. On Windows the person's own home folder already takes care of that.
#[cfg(unix)]
fn write_private(to: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(to)?.write_all(bytes)
}
#[cfg(not(unix))]
fn write_private(to: &Path, bytes: &[u8]) -> io::Result<()> {
    fs::write(to, bytes)
}

/* ---------- Bytes as text ---------- */

const BASE64: GeneralPurpose = GeneralPurpose::new(&STANDARD, GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent).with_decode_allow_trailing_bits(true));

pub fn to_base64(bytes: &[u8]) -> String {
    BASE64.encode(bytes)
}
pub fn from_base64(text: &str) -> Result<Vec<u8>, String> {
    let bad = |_| "The file could not be read: it is not valid base64.".to_string();
    if text.contains(js::is_space) { BASE64.decode(text.replace(js::is_space, "")).map_err(bad) } else { BASE64.decode(text).map_err(bad) }
}

/// Random letters and digits from the operating system.
pub fn random_id(len: usize) -> String {
    let mut bytes = vec![0u8; len];
    getrandom::fill(&mut bytes).expect("the system has random numbers");
    // Good enough for names and form edges. Secrets use the raw bytes instead.
    bytes.iter().map(|b| char::from(b"0123456789abcdefghijklmnopqrstuvwxyz"[usize::from(b % 36)])).collect()
}
