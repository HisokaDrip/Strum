//! The ways to reach the models, and the bits that every one of them needs.

pub mod api;
pub mod cli;

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use crate::js::{self, first, string, string_or_empty, trim, truthy};
use crate::re;
use crate::runstate::{Link, Usage};
use crate::web::{self, Body, Reply, WebError};

/* ---------- Errors ---------- */

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Auth,
    Credit,
    Limit,
    Model,
    Refused,
    Network,
    Busy,
    Stopped,
    Other,
}
impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Auth => "auth",
            Kind::Credit => "credit",
            Kind::Limit => "limit",
            Kind::Model => "model",
            Kind::Refused => "refused",
            Kind::Network => "network",
            Kind::Busy => "busy",
            Kind::Stopped => "stopped",
            Kind::Other => "other",
        }
    }
    /// A few words for "GPT could not do it (...)".
    pub fn shortly(self) -> &'static str {
        match self {
            Kind::Auth => "not signed in",
            Kind::Credit => "no credit left",
            Kind::Limit => "limit reached",
            Kind::Model => "not on your plan",
            Kind::Refused => "it declined",
            Kind::Network => "no connection",
            Kind::Busy => "too busy",
            Kind::Stopped | Kind::Other => "it had an error",
        }
    }
    /// A plan that is used up, or a tool that is signed out, will fail for its other models too.
    pub fn spoils_connection(self) -> bool {
        matches!(self, Kind::Auth | Kind::Credit | Kind::Limit | Kind::Network)
    }
}

/// An error the app can act on.
#[derive(Clone, Debug, PartialEq)]
pub struct ModelError {
    pub kind: Kind,
    pub message: String,
}
impl ModelError {
    pub fn new(kind: Kind, message: impl Into<String>) -> Self {
        ModelError { kind, message: message.into() }
    }
    pub fn other(message: impl Into<String>) -> Self {
        Self::new(Kind::Other, message)
    }
    pub fn stopped() -> Self {
        Self::new(Kind::Stopped, "Stopped.")
    }
}
impl std::fmt::Display for ModelError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl From<WebError> for ModelError {
    fn from(e: WebError) -> Self {
        ModelError::other(e.0)
    }
}
impl From<std::io::Error> for ModelError {
    fn from(e: std::io::Error) -> Self {
        ModelError::other(e.to_string())
    }
}

/* ---------- What goes in and what comes out ---------- */

/// A file that is sent along.
#[derive(Clone, Debug)]
pub struct File {
    pub name: String,
    pub mime: String,
    pub base64: Arc<str>,
}
impl File {
    pub fn is_picture(&self) -> bool {
        matches!(self.mime.as_str(), "image/png" | "image/jpg" | "image/jpeg" | "image/webp" | "image/gif")
    }
    pub fn is_pdf(&self) -> bool {
        self.mime == "application/pdf"
    }
    pub fn is_av(&self) -> bool {
        self.mime.starts_with("audio/") || self.mime.starts_with("video/")
    }
    pub fn data_url(&self) -> String {
        format!("data:{};base64,{}", self.mime, self.base64)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Effort {
    Quick,
    #[default]
    Normal,
    Deep,
}
impl Effort {
    pub fn word(self) -> &'static str {
        match self {
            Effort::Quick => "low",
            Effort::Normal => "medium",
            Effort::Deep => "high",
        }
    }
}

/// One question for one model.
#[derive(Clone, Debug, Default)]
pub struct Task {
    pub model: String,
    pub system: String,
    pub prompt: String,
    pub files: Vec<File>,
    /// "web" and "x"
    pub tools: Vec<String>,
    pub effort: Effort,
    /// The shape of a picture, such as "3:4", or "auto".
    pub shape: String,
}
impl Task {
    pub fn tool(&self, name: &str) -> bool {
        self.tools.iter().any(|t| t == name)
    }
    pub fn pictures(&self) -> Vec<&File> {
        self.files.iter().filter(|f| f.is_picture()).collect()
    }
}

/// The pieces of an answer, in the order in which they arrive.
#[derive(Clone, Debug)]
pub enum Out {
    Text(String),
    Thinking,
    /// A page that the answer names.
    Source(Link),
    /// A page that came up while searching.
    Found(Link),
    Picture {
        base64: String,
        mime: Option<String>,
    },
    Usage(Usage),
    Note(String),
}
/// Dropping the future that feeds a sink stops the work: it closes the connection or ends the program.
pub type Sink<'a> = dyn FnMut(Out) + Send + 'a;
pub type Answer = Result<(), ModelError>;

/* ---------- Event streams ---------- */

#[derive(Clone, Debug, PartialEq)]
pub struct StreamEvent {
    pub event: String,
    /// Already parsed when it is JSON.
    pub data: Value,
    pub done: bool,
}

/// Reads a server-sent event stream piece by piece.
#[derive(Default)]
pub struct EventReader {
    rest: Vec<u8>,
    event: String,
    data: Vec<String>,
    begun: bool,
}
impl EventReader {
    pub fn feed(&mut self, bytes: &[u8], out: &mut Vec<StreamEvent>) {
        let bytes = if self.begun { bytes } else { bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes) };
        self.begun |= !bytes.is_empty();
        let mut from = 0;
        while let Some(at) = bytes[from..].iter().position(|b| *b == b'\n') {
            let end = from + at;
            if self.rest.is_empty() {
                self.line(&bytes[from..end], out);
            } else {
                let mut line = std::mem::take(&mut self.rest);
                line.extend_from_slice(&bytes[from..end]);
                self.line(&line, out);
            }
            from = end + 1;
        }
        self.rest.extend_from_slice(&bytes[from..]);
    }
    pub fn end(&mut self, out: &mut Vec<StreamEvent>) {
        let rest = std::mem::take(&mut self.rest);
        if let Some(last) = rest.strip_prefix(b"data:") {
            self.data.push(trim(&String::from_utf8_lossy(last)).to_string());
        }
        self.flush(out);
    }
    fn line(&mut self, line: &[u8], out: &mut Vec<StreamEvent>) {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if line.is_empty() {
            return self.flush(out);
        }
        if line[0] == b':' {
            return;
        }
        let line = String::from_utf8_lossy(line);
        let (field, value) = line.split_once(':').unwrap_or((&line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => self.event = value.to_string(),
            "data" => self.data.push(value.to_string()),
            _ => {}
        }
    }
    fn flush(&mut self, out: &mut Vec<StreamEvent>) {
        let event = std::mem::take(&mut self.event);
        if self.data.is_empty() {
            return;
        }
        let raw = std::mem::take(&mut self.data).join("\n");
        let done = raw == "[DONE]";
        let parsed = if done { None } else { parse_event(&raw) };
        out.push(StreamEvent { event, data: parsed.unwrap_or(Value::String(raw)), done });
    }
}

/// Hands every event of a reply to `on`, which can end the reading early by returning false.
pub async fn read_events(mut reply: Reply, mut on: impl FnMut(StreamEvent) -> Result<bool, ModelError>) -> Answer {
    let (mut reader, mut events) = (EventReader::default(), vec![]);
    loop {
        let chunk = reply.chunk().await?;
        match &chunk {
            Some(bytes) => reader.feed(bytes, &mut events),
            None => reader.end(&mut events),
        }
        for e in events.drain(..) {
            if !on(e)? {
                return Ok(());
            }
        }
        if chunk.is_none() {
            return Ok(());
        }
    }
}

/// Reads one event. Half a character is marked and put together again by Halves.
pub fn parse_event(raw: &str) -> Option<Value> {
    serde_json::from_str(raw).ok().or_else(|| serde_json::from_str(&js::mend_halves(raw, mark)?).ok())
}
/// A stream may cut an emoji in two. The halves travel as marks in a range that is never used for text.
fn mark(half: u16) -> char {
    char::from_u32(0x10_0000 + u32::from(half)).unwrap_or(char::REPLACEMENT_CHARACTER)
}
fn half_in(c: char) -> Option<u16> {
    (0x10_d800..=0x10_dfff).contains(&u32::from(c)).then(|| (u32::from(c) - 0x10_0000) as u16)
}
/// Puts the two halves of a character together again when they arrive in different pieces.
#[derive(Default)]
pub struct Halves(Option<u16>);
impl Halves {
    pub fn join(&mut self, text: String) -> String {
        if self.0.is_none() && !text.chars().any(|c| half_in(c).is_some()) {
            return text;
        }
        let mut units: Vec<u16> = self.0.take().into_iter().collect();
        for c in text.chars() {
            match half_in(c) {
                Some(h) => units.push(h),
                None => units.extend_from_slice(c.encode_utf16(&mut [0; 2])),
            }
        }
        if units.last().is_some_and(|u| (0xd800..0xdc00).contains(u)) {
            self.0 = units.pop();
        }
        js::narrow(&units)
    }
    pub fn end(&mut self) -> Option<String> {
        self.0.take().map(|_| char::REPLACEMENT_CHARACTER.to_string())
    }
}

/* ---------- Requests ---------- */

/// The message inside an error page, whatever its form.
fn pick_message(body: &str) -> String {
    let Ok(parsed) = js::parse_json::<Value>(body) else {
        let plain = re!(r"<[^>]+>").replace_all(body, " ");
        return first(trim(&re!(r"\s+").replace_all(&plain, " ")), 240);
    };
    let whole = match &parsed {
        Value::Array(a) => a.first(),
        other => Some(other),
    };
    let inner = whole.and_then(|j| j.get("error").filter(|e| !e.is_null()).or(Some(j)));
    let found = match inner {
        None => "undefined".into(),
        Some(Value::String(s)) => s.clone(),
        Some(e) => [&e["message"], &e["metadata"]["raw"], &whole.unwrap_or(&Value::Null)["message"]].into_iter().find(|v| truthy(v)).map_or_else(|| e.to_string(), string),
    };
    first(&found, 400)
}

/// Turns an HTTP failure into something the app understands.
pub fn http_error(status: u16, body: &str, who: &str) -> ModelError {
    let msg = pick_message(body);
    let low = msg.to_lowercase();
    let says = |re: &js::Re| re.test(&low);
    let (kind, text) = if status == 401 || (status == 403 && says(re!("key|auth|permission|token"))) || (status == 400 && says(re!("api key not valid|api_key_invalid|incorrect api key"))) {
        (Kind::Auth, format!("{who} did not accept the key. {msg}"))
    } else if status == 402 || says(re!("insufficient|quota|billing|credit|balance|prepay")) {
        (Kind::Credit, format!("{who} says there is no credit or quota left. {msg}"))
    } else if status == 429 {
        (Kind::Limit, format!("{who} is asking for a pause (too many requests). {msg}"))
    } else if status == 404 || says(re!(r"model.{0,40}(not found|does not exist|not available|no access|not supported)|does not have access to model")) {
        (Kind::Model, format!("{who} does not offer this model to you. {msg}"))
    } else if says(re!("safety|policy|moderation|prohibited|blocked|content_policy")) {
        (Kind::Refused, format!("{who} declined this request. {msg}"))
    } else if status >= 500 {
        (Kind::Busy, format!("{who} is having trouble right now ({status}). {msg}"))
    } else {
        (Kind::Other, format!("{who} answered with an error ({status}). {msg}"))
    };
    ModelError::new(kind, text)
}

pub const TEXT_SILENCE: Duration = Duration::from_secs(180);
pub const PICTURE_SILENCE: Duration = Duration::from_secs(420);

/// Sends a request and hands back the answer while it is still arriving.
pub async fn open_stream(url: &str, headers: &[(&str, String)], body: Body, who: &str, silence: Duration) -> Result<Reply, ModelError> {
    let reply = web::send(url, headers, Some(body), silence).await.map_err(|e| ModelError::new(Kind::Network, format!("Could not reach {who}. Check your internet connection. ({})", e.0)))?;
    if (200..300).contains(&reply.status) {
        return Ok(reply);
    }
    let status = reply.status;
    Err(http_error(status, &reply.text().await.unwrap_or_default(), who))
}
pub async fn post_json(url: &str, headers: &[(&str, String)], body: Body, who: &str) -> Result<Value, ModelError> {
    let text = open_stream(url, headers, body, who, PICTURE_SILENCE).await?.text().await?;
    js::parse_json(&text).map_err(|_| ModelError::other(format!("{who} sent an answer that could not be read.")))
}
pub fn json_body(v: &Value) -> Body {
    Body::Json(v.to_string().into_bytes())
}

/// The same picture size for every company, from a simple shape.
pub fn size_of(shape: &str) -> &'static str {
    match shape {
        "1:1" => "1024x1024",
        "3:4" => "1024x1360",
        "4:3" => "1360x1024",
        "9:16" => "1008x1792",
        "16:9" => "1792x1008",
        _ => "auto",
    }
}

/// A link out of loose JSON. Nothing when it has no address.
pub fn link(url: &Value, title: &Value) -> Option<Link> {
    truthy(url).then(|| Link { url: string(url), title: title.as_str().map(String::from) })
}
pub fn text_of(v: &Value) -> String {
    string_or_empty(v)
}
