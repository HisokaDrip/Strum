//! Decides whether one model can do the whole request or whether to split it.
//! sketch() is instant. planner_prompt() is for a quick model when the request looks mixed.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::catalog::{is_picture_job, job};
use crate::js::{self, Re, Wide, first, narrow, string, string_or_empty, trim, truthy, wide};
use crate::plan_rules::{CUT, RULES};
use crate::re;
use crate::router::Seat;

/* ---------- 1. The instant sketch ---------- */

/// What the request comes with.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Given {
    pub images: usize,
    pub files: usize,
    pub code: usize,
    pub has_picture: bool,
    pub names: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Segment {
    pub start: usize,
    pub end: usize,
    pub job: String,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Sketch {
    pub segments: Vec<Segment>,
    pub jobs: Vec<String>,
    pub mixed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct PlanPart {
    pub id: String,
    pub job: String,
    pub title: String,
    pub quote: String,
    pub ask: String,
    pub needs: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    pub shape: String,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Plan {
    pub solo: bool,
    pub why: String,
    pub brief: String,
    pub finish: String,
    pub parts: Vec<PlanPart>,
}

static COMPILED: LazyLock<Vec<(&str, f64, Re)>> = LazyLock::new(|| RULES.iter().map(|(job, w, p, f)| (*job, *w, Re::new(p, f))).collect());

/// The points of each job. The order in which jobs were first found decides a tie, so it is kept.
struct Points(Vec<(&'static str, f64)>);
impl Points {
    /// Nothing and zero both count as "no".
    fn get(&self, job: &str) -> f64 {
        self.0.iter().find(|(j, _)| *j == job).map_or(0.0, |(_, v)| *v)
    }
    fn has(&self, job: &str) -> bool {
        self.get(job) != 0.0
    }
    fn set(&mut self, job: &'static str, v: f64) {
        match self.0.iter_mut().find(|(j, _)| *j == job) {
            Some(row) => row.1 = v,
            None => self.0.push((job, v)),
        }
    }
}

fn score_clause(text: &[u16]) -> Points {
    let mut s = Points(vec![]);
    for (job, w, re) in COMPILED.iter() {
        if re.test_wide(text) {
            let old = s.get(job);
            s.set(job, old.max(*w) + if old != 0.0 { 0.5 } else { 0.0 });
        }
    }
    s
}

/// Cuts a request into clauses, keeping code blocks whole.
pub fn clauses(text: &[u16]) -> Vec<(usize, usize)> {
    let fences: Vec<_> = re!(r"```[\s\S]*?(?:```|$)").all(text).iter().map(|m| m.range()).collect();
    let in_fence = |i: usize| fences.iter().any(|r| i > r.start && i < r.end);
    let cuts = re!(CUT, "i").all(text).into_iter().filter(|m| !in_fence(m.start())).map(|m| m.end());
    let mut out = vec![];
    let mut from = 0;
    for c in cuts.chain([text.len()]) {
        if c > from && !blank(&text[from..c]) {
            out.push((from, c));
        }
        from = from.max(c);
    }
    out
}
fn blank(w: &[u16]) -> bool {
    w.iter().all(|u| char::from_u32(u32::from(*u)).is_some_and(js::is_space))
}

pub fn sketch(text: &str, given: &Given) -> Sketch {
    sketch_wide(&wide(text), given)
}
fn sketch_wide(text: &[u16], given: &Given) -> Sketch {
    let pictures = given.images > 0 || given.has_picture;
    let mut raw: Vec<(usize, usize, Option<&'static str>)> = clauses(text)
        .into_iter()
        .map(|(start, end)| {
            let clause = &text[start..end];
            let mut s = score_clause(clause);
            if s.has("edit") && !pictures {
                s.set("image", s.get("image").max(s.get("edit") - 1.0));
                s.0.retain(|(j, _)| *j != "edit");
            }
            if s.has("edit") && s.has("image") && pictures {
                s.set("edit", s.get("edit") + 1.0);
            }
            // "write a script" about films or videos is writing, not code
            if s.has("code") && s.has("write") && re!(r"\b(?:video|youtube|reel|film|movie|podcast|voice ?over|play|ad)\b", "i").test_wide(clause) {
                s.set("write", s.get("write") + 3.0);
            }
            if s.has("web") && s.has("code") {
                s.set("web", s.get("web") + 0.5);
            }
            if s.has("web") && s.has("image") && !re!(r"\b(?:draw|paint|illustrate|generate)\b", "i").test_wide(clause) {
                s.set("image", s.get("image") - 2.5);
            }
            let (mut job, mut best) = (None, 1.9);
            for (k, v) in s.0 {
                if v > best {
                    (job, best) = (Some(k), v);
                }
            }
            (start, end, job)
        })
        .collect();

    let Some(mut last) = raw.iter().find_map(|r| r.2) else {
        if blank(text) {
            return Sketch { segments: vec![], jobs: vec![], mixed: false };
        }
        let words = narrow(text).split(js::is_space).filter(|w| !w.is_empty()).count();
        let job = match () {
            () if given.code > 0 => "code",
            () if given.files > 0 || given.images > 0 => "media",
            () if words > 40 => "think",
            () => "chat",
        };
        return Sketch { segments: vec![Segment { start: 0, end: text.len(), job: job.into() }], jobs: vec![job.into()], mixed: false };
    };
    // A clause that names no job belongs to the one before it, or the first real one.
    for r in &mut raw {
        match r.2 {
            Some(j) => last = j,
            None => r.2 = Some(last),
        }
    }

    let mut segments: Vec<Segment> = vec![];
    let mut jobs: Vec<String> = vec![];
    for (start, end, job) in raw {
        let job = job.unwrap_or(last);
        match segments.last_mut() {
            Some(p) if p.job == job => p.end = end,
            _ => segments.push(Segment { start, end, job: job.into() }),
        }
        if !jobs.iter().any(|j| j == job) {
            jobs.push(job.into());
        }
    }
    let mixed = jobs.len() > 1;
    Sketch { segments, jobs, mixed }
}

/// A usable plan made only from the sketch, for when no planner model is available.
pub fn plan_from_sketch(text: &str, given: &Given) -> Plan {
    let all: Wide = wide(text);
    let sk = sketch_wide(&all, given);
    if !sk.mixed {
        return solo(sk.jobs.first().map_or("chat", |j| j), text, None);
    }
    let mut parts: Vec<PlanPart> = sk
        .segments
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let words = narrow(&all[s.start..s.end]);
            PlanPart {
                id: format!("p{}", i + 1),
                job: s.job.clone(),
                title: title_for(&s.job, &words),
                quote: trim(&words).to_string(),
                ask: trim(&words).to_string(),
                needs: vec![],
                file: is_picture_job(&s.job).then(|| format!("picture-{}.png", i + 1)),
                shape: "auto".into(),
            }
        })
        .collect();
    let texts = parts.iter().filter(|p| !is_picture_job(&p.job)).count();
    // Without a planner, anything that builds a page waits for the words and facts it may need.
    let words: Vec<String> = parts.iter().filter(|p| !is_picture_job(&p.job) && p.job != "web").map(|p| p.id.clone()).collect();
    for p in parts.iter_mut().filter(|p| p.job == "web") {
        p.needs = words.clone();
    }
    let brief: Vec<String> = parts.iter().filter_map(|p| p.file.as_ref().map(|f| format!("Picture file: {f} ({})", first(&p.ask, 120)))).collect();
    parts.truncate(5);
    Plan { solo: false, why: "The request has different kinds of work in it.".into(), brief: brief.join("\n"), finish: if texts > 1 { "blend" } else { "join" }.into(), parts }
}

pub fn solo(job: &str, text: &str, why: Option<&str>) -> Plan {
    Plan {
        solo: true,
        why: why.filter(|w| !w.is_empty()).unwrap_or("One model can do all of this.").into(),
        brief: String::new(),
        finish: "join".into(),
        parts: vec![PlanPart { id: "p1".into(), job: job.into(), title: title_for(job, text), ask: text.into(), shape: "auto".into(), ..PlanPart::default() }],
    }
}

fn title_for(job: &str, text: &str) -> String {
    let t = re!(r"```[\s\S]*").replace_all(text, "");
    let t = re!(r"\s+").replace_all(&t, " ");
    let t = re!(r"^(?:(?:and|then|also|please|can you|could you|i want you to|i want to|i need you to|next)\s+)+", "i").replace(trim(&t), "");
    let t = re!(r"[.,;:!?\s]+$").replace(&t, "");
    if !t.is_empty() && t.split(' ').count() <= 7 {
        let mut chars = t.chars();
        let head = chars.next().unwrap_or_default();
        // JavaScript looks at half a character here when it is a wide one, and leaves it alone.
        let head = if head.len_utf16() == 1 { head.to_uppercase().collect() } else { head.to_string() };
        return format!("{head}{}", chars.as_str());
    }
    match job {
        "code" => "Do the code",
        "web" => "Build the page",
        "think" => "Think it through",
        "write" => "Write the words",
        "research" => "Look it up",
        "social" => "Check X",
        "image" => "Make the picture",
        "edit" => "Edit the picture",
        "media" => "Read the file",
        "chat" => "Answer",
        _ => "Do the work",
    }
    .into()
}

/* ---------- 2. The planner prompt ---------- */

pub fn planner_prompt(text: &str, team: &[Seat], names: &[String], earlier: &str) -> String {
    let list: Vec<String> = team.iter().map(|t| format!("- {}: {}. Goes to {}.", t.job, job(&t.job).map_or("", |j| &j.about), t.model)).collect();
    let attached = if names.is_empty() { String::new() } else { format!("\nAttached files: {}", names.join(", ")) };
    let earlier = if earlier.is_empty() { String::new() } else { format!("\nEarlier in this conversation:\n{earlier}\n") };
    format!(
        r#"You plan work for a team of AI models. Decide whether ONE model should do the whole request, or whether to split it between several.

Jobs you can give out today:
{}

Rules
1. Prefer one model. Split only when the request clearly holds pieces that need different jobs from the list.
2. Never split one piece of work, such as one program or one text, between two parts.
3. Text models cannot make pictures. Each picture is its own part with job "image" or "edit" and a file name.
4. All parts start at the same time. Use "needs" only when a part cannot be done without the finished words, facts or code of another part. A page that shows a picture does not need to wait for it: it uses the file name.
5. Each "ask" is sent to a model that sees nothing else you wrote, so make it complete. Copy every detail that matters to that part. Keep names, numbers and quoted words exactly as given.
6. "brief" holds what all parts must agree on so the pieces fit together: names, colours, sizes, mood, file names. Two to five short lines. Decide anything the person left open.
7. At most 5 parts. Titles are 2 to 5 plain words that start with a verb.
8. "quote" is the exact words from the request that the part covers.
9. "finish" is "blend" when one answer has to be written out of several texts. It is "join" when the parts can stand next to each other or already fit together through their file names.
10. "shape" of a picture is one of 1:1, 3:4, 4:3, 9:16, 16:9.

Reply with one JSON object and nothing else.
Split: {{"solo":false,"why":"one short sentence","brief":"...","finish":"join","parts":[{{"id":"a","title":"...","job":"...","quote":"...","ask":"...","needs":[],"file":"poster.png","shape":"3:4"}}]}}
One model: {{"solo":true,"why":"one short sentence","parts":[{{"id":"a","title":"...","job":"..."}}]}}
{earlier}
The request:
<request>
{text}
</request>{attached}"#,
        list.join("\n")
    )
}

/// Pulls the first complete JSON object out of a reply, forgiving code fences and small mistakes.
pub fn read_json(reply: &str) -> Option<Value> {
    let s = reply.as_bytes();
    for i in (0..s.len()).filter(|i| s[*i] == b'{') {
        let (mut depth, mut in_str, mut esc) = (0usize, false, false);
        for j in i..s.len() {
            let c = s[j];
            if in_str {
                match c {
                    _ if esc => esc = false,
                    b'\\' => esc = true,
                    b'"' => in_str = false,
                    _ => {}
                }
                continue;
            }
            match c {
                b'"' => in_str = true,
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        let body = &reply[i..=j];
                        if let Ok(v) = serde_json::from_str(body).or_else(|_| serde_json::from_str(&re!(r",\s*([}\]])").replace_all(body, "$1"))) {
                            return Some(v);
                        }
                        break;
                    }
                }
                _ => {}
            }
        }
    }
    None
}

const SHAPES: [&str; 5] = ["1:1", "3:4", "4:3", "9:16", "16:9"];

fn clean_name(name: &Value, i: usize) -> String {
    let name = string_or_empty(name);
    let base = name.rsplit(['\\', '/']).next().unwrap_or_default().to_lowercase();
    let base = re!(r"[^a-z0-9._-]+").replace_all(&base, "-");
    let base = re!(r"\.(jpe?g|webp|gif|svg)$").replace(base.trim_matches(['-', '.']), ".png");
    let base = first(&base, 60);
    match base.as_str() {
        "" => format!("picture-{}.png", i + 1),
        b if b.ends_with(".png") => base,
        _ => format!("{base}.png"),
    }
}

/// Makes sure a plan is safe to run whatever the planner wrote. Returns nothing if none of it can be used.
pub fn check_plan(raw: Option<&Value>, text: &str) -> Option<Plan> {
    let raw = raw?;
    let list = raw.get("parts")?.as_array().filter(|a| !a.is_empty())?;
    let mut seen: HashMap<String, String> = HashMap::new();
    let mut names: HashSet<String> = HashSet::new();
    let mut wanted: Vec<Vec<String>> = vec![];
    let mut parts: Vec<PlanPart> = vec![];
    for p in list.iter().take(5) {
        let Some(job_id) = p.get("job").and_then(Value::as_str).filter(|j| job(j).is_some()) else { continue };
        let i = parts.len();
        let id = format!("p{}", i + 1);
        seen.insert(p.get("id").filter(|v| !v.is_null()).map_or_else(|| id.clone(), string), id.clone());
        let field = |name: &str| trim(&string_or_empty(&p[name])).to_string();
        let quote = field("quote");
        let title = if truthy(&p["title"]) { string(&p["title"]) } else { title_for(job_id, &string_or_empty(&p["quote"])) };
        let ask = [field("ask"), quote.clone(), text.to_string()].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
        wanted.push(p["needs"].as_array().map(|a| a.iter().map(string).collect()).unwrap_or_default());
        let file = is_picture_job(job_id).then(|| {
            let mut f = clean_name(&p["file"], i);
            let mut n = names.len() + 1;
            while names.contains(&f) {
                f = re!(r"(-\d+)?\.png$").replace(&f, &format!("-{n}.png"));
                n += 1;
            }
            names.insert(f.clone());
            f
        });
        let shape = p["shape"].as_str().filter(|s| SHAPES.contains(s)).unwrap_or("auto").to_string();
        parts.push(PlanPart { id, job: job_id.into(), title: first(trim(&title), 60), quote, ask, needs: vec![], file, shape });
    }
    if parts.is_empty() {
        return None;
    }
    for (p, raw) in parts.iter_mut().zip(wanted) {
        for n in raw.iter().filter_map(|n| seen.get(n)) {
            if *n != p.id && !p.needs.contains(n) {
                p.needs.push(n.clone());
            }
        }
    }
    // Break circles: walk the parts and drop any "needs" that points back into the path.
    let mut state = vec![0u8; parts.len()];
    for i in 0..parts.len() {
        if state[i] == 0 {
            visit(i, &mut parts, &mut state);
        }
    }

    let why = first(trim(&string_or_empty(&raw["why"])), 200);
    if raw["solo"] == Value::Bool(true) || parts.len() == 1 {
        return Some(solo(&parts[0].job, text, Some(&why)));
    }
    Some(Plan {
        solo: false,
        why: if why.is_empty() { "The request has different kinds of work in it.".into() } else { why },
        brief: first(trim(&string_or_empty(&raw["brief"])), 1500),
        finish: if raw["finish"] == "blend" { "blend" } else { "join" }.into(),
        parts,
    })
}

/// 1 is "on the path now", 2 is "done".
fn visit(i: usize, parts: &mut [PlanPart], state: &mut [u8]) {
    state[i] = 1;
    let at: Vec<(String, usize)> = parts[i].needs.iter().filter_map(|n| parts.iter().position(|p| p.id == *n).map(|k| (n.clone(), k))).filter(|(_, k)| state[*k] != 1).collect();
    parts[i].needs = at.iter().map(|(n, _)| n.clone()).collect();
    for (_, k) in at {
        if state[k] == 0 {
            visit(k, parts, state);
        }
    }
    state[i] = 2;
}
