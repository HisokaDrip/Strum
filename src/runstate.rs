//! The shape of one conversation, its runs and their parts, and how a run changes as events arrive.
//! The saved files and the event stream use exactly these shapes, the same ones as app/engine/runstate.js.
//! Anything unknown in an old file is kept in "extra", so saving it again loses nothing.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::js::Num;
use crate::plan::PlanPart;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Planning,
    #[default]
    Waiting,
    Running,
    Done,
    Stopped,
    Failed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    #[serde(rename = "in", default)]
    pub input: Num,
    #[serde(rename = "out", default)]
    pub output: Num,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<Num>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Link {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Part {
    pub id: String,
    pub role: String,
    pub job: String,
    pub title: String,
    pub quote: String,
    pub ask: String,
    pub needs: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shape: Option<String>,
    pub model: Option<String>,
    pub model_name: String,
    pub family: Option<String>,
    pub via: Option<String>,
    pub paid_by: Option<String>,
    pub status: Status,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub text: String,
    pub files: Vec<String>,
    pub sources: Vec<Link>,
    pub found: Vec<Link>,
    pub usage: Option<Usage>,
    pub cost: Option<Num>,
    pub notes: Vec<String>,
    pub error: Option<String>,
    pub thinking: bool,
    /// Is this a picture that a text model draws as code? The parts that the engine adds do not have it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drawn: Option<bool>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Part {
    pub fn new(p: PlanPart, role: &str) -> Self {
        Part { id: p.id, role: role.into(), job: p.job, title: p.title, quote: p.quote, ask: p.ask, needs: p.needs, file: p.file, shape: (!p.shape.is_empty()).then_some(p.shape), ..Part::default() }
    }
    pub fn is_work(&self) -> bool {
        self.role == "work"
    }
    /// Back to how it was before it ran. The model stays, so that "try again" asks the same one.
    fn reset(&mut self) {
        let old = std::mem::take(self);
        *self = Part {
            role: if old.role.is_empty() { "work".into() } else { old.role },
            id: old.id,
            job: old.job,
            title: old.title,
            quote: old.quote,
            ask: old.ask,
            needs: old.needs,
            file: old.file,
            shape: old.shape,
            model: old.model,
            drawn: old.drawn,
            extra: old.extra,
            ..Part::default()
        };
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Outcome {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub files: Vec<String>,
}

/// What the screen shows about a plan.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PlanNote {
    pub solo: bool,
    pub why: String,
    pub brief: String,
    pub finish: String,
    pub by: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Run {
    pub id: String,
    pub prompt: String,
    pub attachments: Vec<String>,
    pub mode: String,
    pub priority: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub status: Status,
    pub plan: Option<PlanNote>,
    pub parts: Vec<Part>,
    pub result: Outcome,
    pub error: Option<String>,
    pub sample: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
impl Run {
    pub fn is_over(&self) -> bool {
        matches!(self.status, Status::Done | Status::Stopped | Status::Failed)
    }
    pub fn part(&self, id: &str) -> Option<&Part> {
        self.parts.iter().find(|p| p.id == id)
    }
    pub fn work(&self) -> impl Iterator<Item = &Part> {
        self.parts.iter().filter(|p| p.is_work())
    }
}

/// What is known about one saved file: its type, its size, who made it.
pub type FileInfo = Map<String, Value>;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Session {
    pub id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub runs: Vec<Run>,
    pub files: IndexMap<String, FileInfo>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The fields of a part that one event changes.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Set {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paid_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<bool>,
    /// The outer layer says "change it", the inner one is the value, which may be null.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Option<Usage>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<Option<Num>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<Vec<String>>,
}
impl Set {
    fn apply(&self, p: &mut Part) {
        macro_rules! put {
            ($($field:ident),*) => { $(if let Some(v) = &self.$field { p.$field = v.clone(); })* };
        }
        macro_rules! put_some {
            ($($field:ident),*) => { $(if self.$field.is_some() { p.$field = self.$field.clone(); })* };
        }
        put!(model_name, status, text, thinking, usage, cost, files, notes);
        put_some!(model, family, via, paid_by, started_at, ended_at, error);
    }
}

/// One change to a run, in the form in which the screen gets it.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "k", rename_all = "lowercase")]
pub enum Event {
    Plan {
        plan: PlanNote,
        parts: Vec<Part>,
    },
    Add {
        part: Box<Part>,
    },
    Part {
        id: String,
        set: Box<Set>,
    },
    Text {
        id: String,
        text: String,
    },
    Note {
        id: String,
        text: String,
    },
    Source {
        id: String,
        source: Link,
        cited: bool,
    },
    Files {
        id: String,
        files: Vec<String>,
    },
    Result {
        result: Outcome,
    },
    Reset {
        ids: Vec<String>,
    },
    Status {
        status: Status,
        at: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<Option<String>>,
    },
}

pub fn reduce(run: &mut Run, e: &Event) {
    let mut on = |id: &String, change: &mut dyn FnMut(&mut Part)| {
        if let Some(p) = run.parts.iter_mut().find(|p| p.id == *id) {
            change(p);
        }
    };
    match e {
        Event::Part { id, set } => on(id, &mut |p| set.apply(p)),
        Event::Text { id, text } => on(id, &mut |p| {
            p.text.push_str(text);
            p.thinking = false;
        }),
        Event::Note { id, text } => on(id, &mut |p| p.notes.push(text.clone())),
        Event::Source { id, source, cited } => on(id, &mut |p| {
            let list = if *cited { &mut p.sources } else { &mut p.found };
            if list.len() < 40 && !list.iter().any(|s| s.url == source.url) {
                list.push(source.clone());
            }
        }),
        Event::Files { id, files } => on(id, &mut |p| p.files = files.clone()),
        Event::Plan { plan, parts } => {
            run.plan = Some(plan.clone());
            run.parts = parts.clone();
            run.status = Status::Running;
        }
        Event::Add { part } => run.parts.push(Part::clone(part)),
        Event::Result { result } => run.result = result.clone(),
        Event::Reset { ids } => {
            run.parts.iter_mut().filter(|p| ids.contains(&p.id)).for_each(Part::reset);
            run.status = Status::Running;
            run.ended_at = None;
            run.error = None;
        }
        Event::Status { status, at, error } => {
            run.status = *status;
            run.ended_at = Some(*at);
            if let Some(error) = error {
                run.error = error.clone();
            }
        }
    }
}
