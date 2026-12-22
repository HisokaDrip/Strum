//! What each model is told. These words are the same as in the JavaScript version.

use serde_json::Value;

use crate::files::{is_picture, is_text, lang_of};
use crate::js::{clip, first, trim_end};
use crate::plan::Given;
use crate::re;
use crate::runstate::{Part, Run, Session, Status};

#[derive(Clone, Debug)]
pub struct Attached {
    pub path: String,
    pub mime: String,
}
impl Attached {
    /// Is this a file that a model for this kind of work can take as it is?
    pub fn can_be_sent(&self, picture: bool, wanted: bool) -> bool {
        re!(r"^(image\/(png|jpe?g|webp|gif)|application\/pdf|audio\/|video\/)").test(&self.mime) && if picture { self.mime.starts_with("image/") } else { wanted }
    }
}

/// What a request comes with: attached files, earlier work, pictures.
#[derive(Clone, Debug)]
pub struct About {
    pub attached: Vec<Attached>,
    pub given: Given,
    /// Is there sound or video?
    pub av: bool,
    pub last_picture: Option<Attached>,
    pub earlier: String,
    /// Every other file of the conversation.
    pub made: Vec<String>,
}
impl About {
    pub fn new(s: &Session, run: &Run) -> Self {
        let info = |path: &String, name: &str| s.files.get(path).and_then(|f| f.get(name)).cloned().unwrap_or_default();
        let with_mime = |path: &String| Attached { path: path.clone(), mime: info(path, "mime").as_str().unwrap_or_default().into() };
        let attached: Vec<Attached> = run.attachments.iter().map(with_mime).collect();
        let is_image = |f: &&Attached| f.mime.starts_with("image/");
        let is_code = |f: &&Attached| is_text(&f.path) && !re!(r"\.(txt|md|csv)$", "i").test(&f.path);
        let made_here = |p: &&String| is_picture(p) && info(p, "given") != Value::Bool(true);
        // The last of those that were made at the same time counts.
        let last_picture = s.files.keys().filter(made_here).max_by_key(|p| info(p, "at").as_i64().unwrap_or(0)).map(with_mime);
        let before: Vec<&Run> = s.runs[..s.runs.len().saturating_sub(1)].iter().filter(|r| r.status == Status::Done).collect();
        let earlier = before[before.len().saturating_sub(3)..].iter().map(|r| {
            let got = re!(r"\{\{file:([^}]+)\}\}").replace_all(&r.result.text, "[file $1]");
            format!("They asked: {}\nThey got: {}", clip(&r.prompt, 500), clip(&got, 1500))
        });
        About {
            given: Given {
                images: attached.iter().filter(is_image).count(),
                files: attached.iter().filter(|f| !is_image(f)).count(),
                code: attached.iter().filter(is_code).count(),
                has_picture: last_picture.is_some(),
                names: run.attachments.clone(),
            },
            av: attached.iter().any(|f| f.mime.starts_with("audio/") || f.mime.starts_with("video/")),
            last_picture,
            earlier: earlier.collect::<Vec<_>>().join("\n\n"),
            made: s.files.keys().filter(|p| !run.attachments.contains(p)).cloned().collect(),
            attached,
        }
    }
}

/// A file inside a fenced block.
pub fn fence(path: &str, text: &str) -> String {
    let f = if text.contains("```") { "````" } else { "```" };
    format!("{f}{} file={path}\n{}\n{f}", lang_of(path), trim_end(text))
}

/// What a picture model is told.
pub fn picture(p: &Part, split: bool, shared: &str) -> String {
    if split && !shared.is_empty() { format!("{}\n\nShared decisions to respect where they apply:\n{shared}", p.ask) } else { p.ask.clone() }
}

/// How a text model has to work.
pub fn rules(job: &str, split: bool, drawn: bool, today: &str) -> String {
    let build = matches!(job, "code" | "web");
    let mut rules = vec![format!("Today is {today}.")];
    let mut add = |when: bool, rule: &str| {
        if when {
            rules.push(rule.into())
        }
    };
    add(
        split,
        "You are one of several AI models working on the same request at the same time. Do only your part and do it completely. What you return is used exactly as it is, so do not talk about the other parts or ask questions. If something is unclear, choose sensibly.",
    );
    add(!split, "Do the whole request. If something is unclear, choose sensibly and say so in one line.");
    add(
        build && !drawn,
        "Give every file in full, each in its own fenced code block. Right after the language write file= and the name, like this: ```html file=index.html . Never shorten code with comments such as \"rest stays the same\". Outside the files write only a few plain sentences about what you did and how to use it.",
    );
    add(
        job == "web" && !drawn,
        "Unless asked otherwise, build one self-contained index.html that opens by itself with no build step. Make it work on phones, with the keyboard and with screen readers, and give it a clear look of its own instead of a stock template.",
    );
    add(job == "write", "Return only the finished text, ready to use, with no introduction.");
    add(job == "think", "Give the answer first, then the reasoning that matters.");
    add(job == "research", "Search the web. Give facts with links to the pages they come from, written as [title](address). Say clearly what you could not confirm.");
    add(job == "social", "Search X for recent posts. Say what people are saying, with links to real posts. Never invent a post, a name or a number.");
    add(drawn, "Draw the picture as one complete SVG with a viewBox. Reply with the SVG only. Do not use scripts or outside files.");
    add(!build, "Write in plain Markdown.");
    rules.join("\n\n")
}

pub struct Notes<'a> {
    pub part: &'a Part,
    pub parts: &'a [Part],
    pub split: bool,
    pub shared: &'a str,
    pub request: &'a str,
    pub earlier: &'a str,
    /// Files in fenced blocks.
    pub shown: &'a [String],
    /// Pictures from before, each with a description.
    pub pictures: &'a [(String, String)],
}

/// What a text model is asked.
pub fn text(n: &Notes) -> String {
    let p = n.part;
    let build = matches!(p.job.as_str(), "code" | "web");
    let mut out = vec![];
    if !n.earlier.is_empty() {
        out.push(format!("Earlier in this conversation:\n{}", n.earlier));
    }
    if !n.shown.is_empty() {
        out.push(format!("Files so far:\n\n{}", n.shown.join("\n\n")));
    }
    if build && !n.pictures.is_empty() {
        let list: Vec<String> = n.pictures.iter().map(|(f, alt)| format!("{f} ({})", first(alt, 160))).collect();
        out.push(format!("Pictures that already exist and can be used by name: {}", list.join("; ")));
    }
    if !n.split {
        out.push(if n.earlier.is_empty() && n.shown.is_empty() { n.request.into() } else { format!("The request now:\n{}", n.request) });
        return out.join("\n\n");
    }

    out.push(format!("The whole request, so you know the goal:\n<request>\n{}\n</request>", clip(n.request, 12000)));
    if !n.shared.is_empty() {
        out.push(format!("Shared decisions that every part follows:\n{}", n.shared));
    }
    let being_made = n.parts.iter().filter(|q| q.is_work() && q.id != p.id && !p.needs.contains(&q.id)).filter_map(|q| {
        let shape = q.shape.as_deref().filter(|s| *s != "auto").map(|s| format!(" ({s})")).unwrap_or_default();
        Some(format!("- {}{shape}: {}", q.file.as_deref()?, clip(&q.ask, 300)))
    });
    let being_made: Vec<String> = being_made.collect();
    if build && !being_made.is_empty() {
        out.push(format!("Pictures that others are making right now. Use them by file name, they will sit in the same folder:\n{}", being_made.join("\n")));
    }
    for q in p.needs.iter().filter_map(|id| n.parts.iter().find(|q| q.id == *id && q.status == Status::Done)) {
        out.push(match q.file.as_deref().filter(|f| is_picture(f)) {
            Some(file) => format!("Finished already, a picture called {file}: {}", clip(&q.ask, 300)),
            None => format!("Finished already, \"{}\" by {}. Build on it:\n<finished>\n{}\n</finished>", q.title, q.model_name, clip(&q.text, 40000)),
        });
    }
    out.push(format!("Your part: {}\n{}", p.title, p.ask));
    out.join("\n\n")
}

/// Asks a model to join several texts. Each piece is a title, who wrote it, and its text.
pub fn join(request: &str, pieces: &[(&str, &str, String)], files: &[String]) -> String {
    let pieces: Vec<String> = pieces.iter().map(|(title, by, text)| format!("<part title=\"{title}\" by=\"{by}\">\n{text}\n</part>")).collect();
    let made = if files.is_empty() {
        String::new()
    } else {
        format!("\nFiles that were made: {}. To show a file, write {{{{file:NAME}}}} on a line of its own. Do not repeat what is inside a file.", files.join(", "))
    };
    format!(
        "Several AI models each did a part of one request. Write the one finished answer the person gets.

The request:
<request>
{}
</request>

{}
{made}

Rules
- Keep everything useful from the parts. Keep links, numbers and names exactly.
- Remove repetition. If two parts disagree, say so in one plain sentence.
- Do not mention the parts, the models or how this was made.
- Start with what the person asked for most. No introduction.",
        clip(request, 12000),
        pieces.join("\n\n")
    )
}

/// Asks a model to look for mistakes.
pub fn check(request: &str, result: &str, shown: &[String]) -> String {
    let files = if shown.is_empty() { String::new() } else { format!("\nIts files:\n\n{}", shown.join("\n\n")) };
    format!(
        "Another AI model made the result below. Look for real mistakes only: something asked for but missing, wrong facts or sums, code that will not run, files that do not fit together. Ignore taste.

The request:
<request>
{}
</request>

The result:
<result>
{}
</result>
{files}

If there is nothing real to fix, reply with exactly: OK
Otherwise write one line that starts with \"Fixed:\" and says in plain words what was wrong. Then give only what changes: each corrected file in full in a fenced block with file= and its name, and if the text itself changes, the full corrected text in a fenced block that starts with ```answer",
        clip(request, 12000),
        clip(result, 40000)
    )
}
