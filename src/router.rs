//! Picks the model for a job: the best one today that this person can actually reach.

use std::collections::HashSet;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::catalog::{Model, catalog, connection, job, to_feed_id};
use crate::js::Num;
use crate::rankings::Rankings;

/// What the engine knows about one way to reach the models. The key and the path never leave the engine.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Conn {
    pub id: String,
    #[serde(skip_serializing)]
    pub key: Option<String>,
    #[serde(skip_serializing)]
    pub path: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed: Option<bool>,
    /// The models that the connection itself listed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<String>>,
}

/// One usable choice for a job.
#[derive(Clone, Debug)]
pub struct Choice {
    pub job: String,
    pub model: Arc<Model>,
    pub conn: String,
    /// Set when no model for the job itself was there and one for a similar job stands in.
    pub instead_of: bool,
}
impl Choice {
    pub fn key(&self) -> String {
        format!("{}/{}", self.conn, self.model.id)
    }
}

/// Who does one job right now, for the planner and for the screen.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seat {
    pub job: String,
    pub model: String,
    pub model_id: String,
    pub family: String,
    pub conn: String,
}

#[derive(Clone)]
pub struct Ask<'a> {
    pub rankings: &'a Rankings,
    pub connections: &'a [Conn],
    pub settings: &'a Map<String, Value>,
    pub priority: &'a str,
    pub av: bool,
    pub fallback: bool,
    /// "connection/model" pairs that already failed.
    pub skip: Option<&'a HashSet<String>>,
}

fn stand_ins(job: &str) -> &'static [&'static str] {
    match job {
        "social" => &["research", "think"],
        "web" => &["code"],
        "edit" => &["image"],
        "think" => &["write"],
        "research" | "media" | "write" | "chat" | "code" => &["think"],
        _ => &[],
    }
}

/// Can this connection run this model for this job?
fn can_serve(conn: &Conn, model: &Model, job_id: &str, av: bool) -> bool {
    let (Some(c), Some(j)) = (connection(&conn.id), job(job_id)) else { return false };
    let named = |list: &Option<Vec<String>>| list.as_ref().is_some_and(|l| l.contains(&conn.id));
    if conn.status != "ready" || (c.family != "*" && c.family != model.family) || (model.only.is_some() && !named(&model.only)) || named(&model.not) || model.kind != j.kind {
        return false;
    }
    let able = if model.kind == "image" {
        c.can(if job_id == "edit" { "edit" } else { "image" })
    } else {
        c.can("text") && j.tools.iter().all(|t| c.can(t)) && (!av || (c.can("av") && model.sees.iter().any(|s| s == "audio")))
    };
    // When the connection told us which models it has, believe it. The picture tools inside the plans are not listed there.
    let listed = match conn.models.as_deref() {
        Some(list) if !list.is_empty() && model.only.is_none() => {
            let dated = format!("{}-20", model.id);
            list.iter().any(|m| *m == model.id || m.starts_with(&dated))
        }
        _ => true,
    };
    able && listed
}

struct Row<'a> {
    i: usize,
    score: Option<Num>,
    model: &'a Arc<Model>,
    conns: Vec<&'a Conn>,
}

/// Every usable choice for a job, best first.
pub fn choices(job_id: &str, o: &Ask) -> Vec<Choice> {
    let prefer = if o.settings.get("prefer").and_then(Value::as_str) == Some("key") { "key" } else { "plan" };
    let mut conns: Vec<&Conn> = o.connections.iter().collect();
    conns.sort_by_key(|c| connection(&c.id).map_or(9, |a| if a.pays == prefer { 0 } else { 2 } + u8::from(a.id == "openrouter") + u8::from(a.beta)));

    let mut list: Vec<Row> = vec![];
    let mut lower = false;
    if let Some(row) = o.rankings.jobs.get(job_id) {
        lower = row.lower;
        for (i, r) in row.order.iter().enumerate() {
            let Some(model) = o.rankings.models.iter().rfind(|m| m.id == r.id) else { continue };
            let usable: Vec<&Conn> = conns.iter().copied().filter(|c| can_serve(c, model, job_id, o.av) && !o.skip.is_some_and(|s| s.contains(&format!("{}/{}", c.id, r.id)))).collect();
            if !usable.is_empty() {
                list.push(Row { i, score: r.score, model, conns: usable });
            }
        }
    }

    if o.priority != "best" && list.len() > 1 {
        let quick = o.priority == "quick";
        let (top_i, top_score) = (list[0].i, list[0].score);
        let good = |r: &Row| match (r.score, top_score) {
            (Some(a), Some(b)) if !lower => a.0 >= b.0 * if quick { 0.6 } else { 0.85 },
            _ => r.i <= top_i + 5,
        };
        let fits = |size: &str| size == "medium" || (quick && size == "small");
        if let Some(at) = list.iter().position(|r| fits(&r.model.size) && good(r)) {
            list[..=at].rotate_right(1);
        }
    }
    if let Some(pin) = o.settings.get("pins").and_then(|p| p.get(job_id)).and_then(Value::as_str)
        && let Some(at) = list.iter().position(|r| r.model.id == pin)
    {
        list[..=at].rotate_right(1);
    }

    let make = |r: &Row, c: &Conn| Choice { job: job_id.into(), model: r.model.clone(), conn: c.id.clone(), instead_of: false };
    let mut out: Vec<Choice> = list.iter().map(|r| make(r, r.conns[0])).collect();
    for r in &list {
        out.extend(r.conns[1..].iter().map(|c| make(r, c)));
    }
    if out.is_empty() && o.fallback {
        for f in stand_ins(job_id) {
            let alt = choices(f, &Ask { fallback: false, ..o.clone() });
            if !alt.is_empty() {
                return alt.into_iter().map(|c| Choice { job: job_id.into(), instead_of: true, ..c }).collect();
            }
        }
    }
    out
}

pub fn team(o: &Ask) -> Vec<Seat> {
    let o = Ask { fallback: false, ..o.clone() };
    let first = |job: &String| choices(job, &o).into_iter().next();
    catalog().jobs.keys().filter_map(first).map(|c| Seat { job: c.job, model: c.model.name.clone(), model_id: c.model.id.clone(), family: c.model.family.clone(), conn: c.conn }).collect()
}

/// The name by which this connection knows the model.
pub fn model_name_for(conn: &str, model: &Model) -> String {
    if conn == "openrouter" { model.feed_id.clone().unwrap_or_else(|| to_feed_id(&model.id)) } else { model.id.clone() }
}
