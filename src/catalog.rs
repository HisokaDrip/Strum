//! Who the models are, what each job is, and who was best at it when this was built.
//! The facts are in app/engine/catalog.json, which the screen reads too.

use std::sync::{Arc, LazyLock};

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::js::Num;
use crate::re;

#[derive(Debug, Deserialize)]
pub struct Family {
    pub feed: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Price {
    #[serde(rename = "in")]
    pub input: Num,
    #[serde(rename = "out")]
    pub output: Num,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub family: String,
    pub name: String,
    /// "large" is the strongest, "medium" is nearly as good and quicker, "small" is the quickest.
    pub size: String,
    pub kind: String,
    #[serde(default)]
    pub sees: Vec<String>,
    #[serde(default)]
    pub price: Option<Price>,
    /// The only connections that have this model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only: Option<Vec<String>>,
    /// Connections that do not have it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<Num>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_new: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub follows: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feed_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Job {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub tools: Vec<String>,
    pub about: String,
}
impl Job {
    pub fn is_picture(&self) -> bool {
        self.kind == "image"
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Source {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct SeedJob {
    pub source: Source,
    pub unit: String,
    #[serde(default)]
    pub lower: bool,
    /// Best first: a model and, where a source gave one, its score.
    pub order: Vec<Vec<Value>>,
}
#[derive(Debug, Deserialize)]
pub struct Seed {
    pub checked: String,
    pub jobs: IndexMap<String, SeedJob>,
}

/// A way to reach the models: "plan" goes through a company's own tool, "key" is billed per use.
#[derive(Debug, Deserialize)]
pub struct Connection {
    pub id: String,
    pub family: String,
    pub pays: String,
    pub name: String,
    #[serde(default)]
    pub cmd: String,
    pub can: Vec<String>,
    /// One command, or one for each system.
    #[serde(default)]
    pub install: Value,
    #[serde(default)]
    pub login: Value,
    #[serde(default)]
    pub site: String,
    #[serde(default)]
    pub beta: bool,
    #[serde(default)]
    pub env: Vec<String>,
    #[serde(default)]
    pub base: Option<String>,
}
impl Connection {
    pub fn is_plan(&self) -> bool {
        self.pays == "plan"
    }
    pub fn can(&self, what: &str) -> bool {
        self.can.iter().any(|c| c == what)
    }
}

#[derive(Debug, Deserialize)]
pub struct Catalog {
    pub families: IndexMap<String, Family>,
    pub models: Vec<Arc<Model>>,
    pub jobs: IndexMap<String, Job>,
    pub seed: Seed,
    pub connections: IndexMap<String, Connection>,
}

static CATALOG: LazyLock<Catalog> = LazyLock::new(|| serde_json::from_str(include_str!("../app/engine/catalog.json")).expect("catalog.json is not valid"));

pub fn catalog() -> &'static Catalog {
    &CATALOG
}
pub fn job(id: &str) -> Option<&'static Job> {
    CATALOG.jobs.get(id)
}
pub fn is_picture_job(id: &str) -> bool {
    job(id).is_some_and(Job::is_picture)
}
pub fn connection(id: &str) -> Option<&'static Connection> {
    CATALOG.connections.get(id)
}

pub fn family_of(model: &str) -> &'static str {
    if model.starts_with("claude") {
        "claude"
    } else if model.starts_with("gemini") || model.starts_with("nano-banana") {
        "gemini"
    } else if model.starts_with("grok") {
        "grok"
    } else {
        "gpt"
    }
}

/// "claude-opus-5-6" to "anthropic/claude-opus-5.6"
pub fn to_feed_id(id: &str) -> String {
    let family = family_of(id);
    let name = if family == "claude" { re!(r"(\d)-(\d+)$").replace(id, "$1.$2") } else { id.to_string() };
    format!("{}{name}", CATALOG.families[family].feed)
}
pub fn from_feed_id(feed_id: &str) -> String {
    let name = feed_id.split_once('/').map_or(feed_id, |(_, n)| n);
    if name.starts_with("claude-") { re!(r"(\d)\.(\d+)$").replace(name, "$1-$2") } else { name.to_string() }
}

/// The name without its version, so a newer release can take over its older sibling's place.
pub fn lineage(id: &str) -> String {
    re!(r"\d+([.-]\d+)*").replace_all(id, "#").trim_end_matches('-').to_string()
}
pub fn version_of(id: &str) -> Vec<u64> {
    id.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty()).map(|s| s.parse().unwrap_or(u64::MAX)).collect()
}
pub fn is_newer(a: &str, b: &str) -> bool {
    let (x, y) = (version_of(a), version_of(b));
    for i in 0..x.len().max(y.len()) {
        let (p, q) = (x.get(i).copied().unwrap_or(0), y.get(i).copied().unwrap_or(0));
        if p != q {
            return p > q;
        }
    }
    false
}
