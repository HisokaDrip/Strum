//! Keeps "who is best today" up to date.
//! Main source: OpenRouter's public model list. It needs no key and carries scores from
//! Artificial Analysis and Design Arena, plus prices and brand new models.
//! Optional second source: a free Artificial Analysis key, for picture scores.

use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::catalog::{Model, Price, Source, catalog, family_of, from_feed_id, is_newer, lineage};
use crate::js::{self, Num, number, round, string_or_empty, to_fixed};
use crate::re;
use crate::web;

pub const FEED_URL: &str = "https://openrouter.ai/api/v1/models";
pub const AA_IMAGE_URL: &str = "https://artificialanalysis.ai/api/v2/media/text-to-image/models/free";
pub const AA_EDIT_URL: &str = "https://artificialanalysis.ai/api/v2/media/image-editing/models/free";
pub const DAY: i64 = 24 * 60 * 60 * 1000;

const SKIP: &str = r"(audio|realtime|embed|tts|speech|transcri|whisper|moderation|oss|guard|robot|computer-use|live|translate|deep-research|search-preview|healthcare|law|cyber|rosalind|daybreak|instruct|gemma|lyria|veo|sora|decision|customtools|chat-latest|codex|-pro$|-fast$|multi-agent|build|preview-\d)";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub id: String,
    #[serde(default)]
    pub score: Option<Num>,
    #[serde(default)]
    pub guess: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Table {
    pub source: Source,
    #[serde(default)]
    pub unit: String,
    #[serde(default)]
    pub lower: bool,
    pub order: Vec<Place>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rankings {
    pub checked: String,
    #[serde(default)]
    pub live: bool,
    pub models: Vec<Arc<Model>>,
    pub jobs: IndexMap<String, Table>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub errors: Option<Vec<String>>,
}

fn title_case(s: &str) -> String {
    let mut start = true;
    s.chars()
        .map(|c| {
            let up = start && c.is_ascii_lowercase();
            start = crate::js::is_space(c);
            if up { c.to_ascii_uppercase() } else { c }
        })
        .collect()
}

pub fn pretty_name(id: &str) -> String {
    if let Some(rest) = id.strip_prefix("claude-") {
        let (name, version) = rest.split_once('-').unwrap_or((rest, ""));
        return format!("Claude {} {}", title_case(name), version.replace('-', "."));
    }
    if let Some(rest) = id.strip_prefix("gpt-image-") {
        return format!("GPT Image {}", title_case(&rest.replace('-', " ")));
    }
    if let Some(rest) = id.strip_prefix("gpt-") {
        return match rest.split_once('-') {
            Some((version, name)) => format!("GPT-{version} {}", title_case(&name.replace('-', " "))),
            None => format!("GPT-{rest}"),
        };
    }
    if let Some(rest) = id.strip_prefix("gemini-nano-banana-") {
        return format!("Nano Banana {rest}");
    }
    title_case(&id.replace('-', " "))
}

/// Plain facts about one model in the public list.
#[derive(Clone, Debug)]
pub struct Fact {
    pub id: String,
    kind: &'static str,
    created: f64,
    price: Option<Price>,
    iq: Option<f64>,
    code: Option<f64>,
    web: Option<f64>,
}
impl Fact {
    fn score(&self, key: Key) -> Option<f64> {
        match key {
            Key::Code => self.code,
            Key::Web => self.web,
            Key::Iq => self.iq,
        }
    }
}
#[derive(Clone, Copy)]
enum Key {
    Code,
    Web,
    Iq,
}

/// Turns the public feed into plain facts about the models this app can use.
pub fn read_feed(feed: &Value) -> IndexMap<String, Fact> {
    let mut out = IndexMap::new();
    for row in feed["data"].as_array().into_iter().flatten() {
        let feed_id = string_or_empty(&row["id"]);
        let ours = catalog().families.values().map(|f| f.feed.as_str()).chain(["spacexai/", "spacexsi/"]).any(|p| feed_id.starts_with(p));
        if feed_id.contains(':') || !ours {
            continue;
        }
        let id = from_feed_id(&feed_id);
        if re!(SKIP).test(&id) {
            continue;
        }
        let picture = row["architecture"]["output_modalities"].as_array().is_some_and(|a| a.iter().any(|m| m == "image"));
        let aa = &row["benchmarks"]["artificial_analysis"];
        let site = row["benchmarks"]["design_arena"].as_array().into_iter().flatten().find(|d| d["arena"] == "models" && d["category"] == "website");
        let price = match (number(&row["pricing"]["prompt"]), number(&row["pricing"]["completion"])) {
            (Some(i), Some(o)) if i >= 0.0 && o > 0.0 => Some(Price { input: Num(to_fixed(i * 1e6, 4)), output: Num(to_fixed(o * 1e6, 4)) }),
            _ => None,
        };
        let fact = Fact {
            id: id.clone(),
            kind: if picture { "image" } else { "text" },
            created: number(&row["created"]).unwrap_or(0.0),
            price,
            iq: number(&aa["intelligence_index"]),
            code: number(&aa["coding_agent_index"]),
            web: site.and_then(|s| number(&s["elo"])),
        };
        out.insert(id, fact);
    }
    out
}

/// Straight-line guess of a missing score from the general score, so a brand new model is not ignored until every test has run.
fn guesser(facts: &IndexMap<String, Fact>, key: Key) -> impl Fn(Option<f64>) -> Option<f64> {
    let pts: Vec<(f64, f64)> = facts.values().filter(|f| f.kind == "text").filter_map(|f| Some((f.iq?, f.score(key)?))).collect();
    let n = pts.len() as f64;
    let mx = pts.iter().fold(0.0, |a, p| a + p.0) / n;
    let my = pts.iter().fold(0.0, |a, p| a + p.1) / n;
    let sxx = pts.iter().fold(0.0, |a, p| a + (p.0 - mx) * (p.0 - mx));
    let slope = pts.iter().fold(0.0, |a, p| a + (p.0 - mx) * (p.1 - my)) / sxx;
    let usable = pts.len() >= 4 && sxx != 0.0;
    move |iq| if usable { iq.map(|iq| my + slope * (iq - mx)) } else { None }
}

const AA_URL: &str = "https://artificialanalysis.ai/";
fn source(name: &str, url: &str) -> Source {
    Source { name: name.into(), url: url.into() }
}
fn live_source(job: &str) -> Option<(Key, Source, &'static str)> {
    Some(match job {
        "code" => (Key::Code, source("Artificial Analysis Coding Agent Index, live", AA_URL), "points"),
        "web" => (Key::Web, source("Design Arena website votes, live", "https://www.designarena.ai/"), "points in blind votes"),
        "think" => (Key::Iq, source("Artificial Analysis Intelligence Index, live", AA_URL), "points"),
        _ => return None,
    })
}

/// Builds today's table. `now` is in milliseconds.
pub fn build_rankings(feed: Option<&Value>, aa_image: Option<&Value>, aa_edit: Option<&Value>, now: i64) -> Rankings {
    let facts = feed.map(read_feed).unwrap_or_default();
    let live = !facts.is_empty();
    let mut models: IndexMap<String, Model> = catalog().models.iter().map(|m| (m.id.clone(), Model::clone(m))).collect();

    for f in facts.values() {
        if let Some(known) = models.get_mut(&f.id) {
            if f.price.is_some() {
                known.price = f.price;
            }
            known.created = Some(Num(f.created));
            continue;
        }
        // A model we have never heard of: take it in only if it is a newer version of one we use, or scores well.
        let line = lineage(&f.id);
        let sibling = models.values().find(|m| m.only.is_none() && m.kind == f.kind && lineage(&m.id) == line).cloned();
        let newer = sibling.as_ref().filter(|s| is_newer(&f.id, &s.id)).map(|s| s.id.clone());
        let strong = f.kind == "text" && f.iq.is_some_and(|iq| iq >= 50.0) && (now as f64 / 1000.0 - f.created) < 200.0 * 86400.0;
        if newer.is_none() && !strong {
            continue;
        }
        let by_price = match f.price {
            Some(p) if p.output.0 >= 14.0 => "large",
            Some(p) if p.output.0 <= 3.0 => "small",
            _ => "medium",
        };
        let model = Model {
            id: f.id.clone(),
            family: family_of(&f.id).into(),
            name: pretty_name(&f.id),
            size: sibling.as_ref().map_or_else(|| by_price.into(), |s| s.size.clone()),
            kind: f.kind.into(),
            sees: sibling.map_or_else(|| vec!["image".into()], |s| s.sees),
            price: f.price,
            only: None,
            not: None,
            created: Some(Num(f.created)),
            is_new: Some(true),
            follows: newer,
            feed_id: None,
        };
        models.insert(f.id.clone(), model);
    }

    let mut jobs = IndexMap::new();
    for id in catalog().jobs.keys() {
        let seed = &catalog().seed.jobs[id];
        let seat = |row: &Vec<Value>| Some(Place { id: row.first()?.as_str()?.into(), score: row.get(1).and_then(Value::as_f64).map(Num), guess: false });
        let mut table = Table { source: seed.source.clone(), unit: seed.unit.clone(), lower: seed.lower, order: seed.order.iter().filter_map(seat).collect() };

        // A newer version takes the place right above the one it replaces.
        for m in models.values() {
            if let Some(at) = m.follows.as_ref().and_then(|f| table.order.iter().position(|o| o.id == *f)) {
                table.order.insert(at, Place { id: m.id.clone(), score: None, guess: true });
            }
        }

        if let Some((key, source, unit)) = live_source(id).filter(|_| live) {
            let texts = || models.values().filter(|m| m.kind == "text");
            let real = |m: &Model| facts.get(&m.id).and_then(|f| f.score(key));
            if texts().filter(|m| real(m).is_some()).count() >= 3 {
                let guess = guesser(&facts, key);
                let mut ranked: Vec<Place> = texts()
                    .filter_map(|m| {
                        let score = real(m);
                        let shown = score.or_else(|| facts.get(&m.id).and_then(|f| guess(f.iq)).map(|e| to_fixed(e, 1)))?;
                        Some(Place { id: m.id.clone(), score: Some(Num(shown)), guess: score.is_none() })
                    })
                    .collect();
                ranked.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal).then(a.guess.cmp(&b.guess)));
                let rest: Vec<Place> = table.order.iter().filter(|o| !ranked.iter().any(|r| r.id == o.id)).map(|o| Place { id: o.id.clone(), score: None, guess: true }).collect();
                ranked.extend(rest);
                table = Table { source, unit: unit.into(), lower: false, order: ranked };
            }
        }

        let board = match id.as_str() {
            "image" => aa_image,
            "edit" => aa_edit,
            _ => None,
        };
        if let Some(rows) = board.and_then(|b| b["data"].as_array()) {
            let mut elo: IndexMap<String, f64> = IndexMap::new();
            for row in rows {
                let label = format!("{} {}", string_or_empty(&row["slug"]), string_or_empty(&row["name"]));
                if let (Some(key), Some(score)) = (match_picture(&label, models.values()), number(&row["elo"])) {
                    let best = elo.entry(key).or_insert(f64::NEG_INFINITY);
                    *best = best.max(score);
                }
            }
            if elo.len() >= 2 {
                let mut ranked: Vec<Place> = elo.iter().map(|(id, s)| Place { id: id.clone(), score: Some(Num(round(*s))), guess: false }).collect();
                ranked.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
                ranked.extend(table.order.iter().filter(|o| !elo.contains_key(&o.id)).map(|o| Place { id: o.id.clone(), score: None, guess: true }));
                table.order = ranked;
                table.source = source(&format!("Artificial Analysis picture {}votes, live", if id == "edit" { "editing " } else { "" }), AA_URL);
                table.unit = "points in blind votes".into();
            }
        }
        jobs.insert(id.clone(), table);
    }

    let checked = if live { DateTime::<Utc>::from_timestamp_millis(now).unwrap_or_default().to_rfc3339_opts(SecondsFormat::Millis, true) } else { catalog().seed.checked.clone() };
    Rankings { checked, live, models: models.into_values().map(Arc::new).collect(), jobs, errors: None }
}

/// Finds which of our picture models a leaderboard row means, for example "GPT Image 2.6 Sunburst (max)".
pub fn match_picture<'a>(label: &str, models: impl Iterator<Item = &'a Model>) -> Option<String> {
    let flat = |s: &str| s.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect::<String>();
    let hay = flat(label);
    let mut best: Option<(String, usize)> = None;
    for m in models.filter(|m| m.kind == "image" && m.only.is_none()) {
        for needle in [flat(&m.id), flat(&m.name), flat(m.id.strip_prefix("gemini-").unwrap_or(&m.id))] {
            if hay.contains(&needle) && best.as_ref().is_none_or(|(_, len)| needle.len() > *len) {
                best = Some((m.id.clone(), needle.len()));
            }
        }
    }
    best.map(|(id, _)| id)
}

/// Gets today's scores from the internet. "base" is for tests. What could not be had is listed in "errors".
pub async fn fetch_rankings(base: Option<&str>, key: Option<&str>) -> Rankings {
    let at = |real: &str, test: &str| base.map_or_else(|| real.to_string(), |b| format!("{b}{test}"));
    let feed = get_json(at(FEED_URL, "/feed"), None);
    let image = async { Some(get_json(at(AA_IMAGE_URL, "/aa/image"), Some(key?)).await) };
    let edit = async { Some(get_json(at(AA_EDIT_URL, "/aa/edit"), Some(key?)).await) };
    let (feed, image, edit) = tokio::join!(feed, image, edit);
    let mut errors = vec![];
    let mut take = |r: Option<Result<Value, String>>| r?.map_err(|e| errors.push(e)).ok();
    let (feed, image, edit) = (take(Some(feed)), take(image), take(edit));
    Rankings { errors: Some(errors), ..build_rankings(feed.as_ref(), image.as_ref(), edit.as_ref(), Utc::now().timestamp_millis()) }
}
async fn get_json(url: String, key: Option<&str>) -> Result<Value, String> {
    let mut headers = vec![("accept", "application/json".to_string())];
    headers.extend(key.map(|k| ("x-api-key", k.to_string())));
    let reply = web::send(&url, &headers, None, Duration::from_secs(45)).await.map_err(|e| e.0)?;
    if reply.status != 200 {
        return Err(format!("{} answered {}", url.split('/').nth(2).unwrap_or_default(), reply.status));
    }
    js::parse_json(&reply.text().await.map_err(|e| e.0)?).map_err(|e| e.to_string())
}
