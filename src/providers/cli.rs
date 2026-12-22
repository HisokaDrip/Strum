//! Connections that use a subscription. Each one starts the company's own command-line tool, already
//! installed and signed in on this computer, and reads the events it prints. Strum never sees or
//! stores the sign-in itself. What the person wrote goes in through stdin or a file, never on the command line,
//! because other programs can read command lines.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{Value, json};

use super::api::claude_content;
use super::{Answer, File, Kind, ModelError, Out, Sink, Task, link, parse_event, text_of};
use crate::host::{Host, from_base64, to_base64};
use crate::js::{self, Num, first, string, truthy};
use crate::programs::{self, End, Start, TempFolder};
use crate::re;
use crate::runstate::{Link, Usage};

/// One company's tool on this computer.
struct Tool {
    name: &'static str,
    login: &'static str,
    /// Keys that would make the tool bill per use instead of using the plan.
    without: &'static [&'static str],
}
const CLAUDE: Tool = Tool { name: "Claude Code", login: "claude auth login", without: &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"] };
const CODEX: Tool = Tool { name: "Codex", login: "codex login", without: &["OPENAI_API_KEY", "CODEX_API_KEY"] };
const GROK: Tool = Tool { name: "Grok", login: "grok login", without: &["XAI_API_KEY", "GROK_CODE_XAI_API_KEY"] };
const ANTIGRAVITY: Tool = Tool { name: "Antigravity", login: "agy", without: &["GEMINI_API_KEY", "GOOGLE_API_KEY"] };

/// Works out what went wrong from what a tool printed.
pub fn cli_error(who: &str, text: &str, login: &str) -> ModelError {
    let plain = re!(r"\u001b\[[0-9;]*m").replace_all(text, "");
    let plain = js::trim(&plain);
    let low = plain.to_lowercase();
    let lines: Vec<&str> = plain.split('\n').filter(|l| !l.is_empty()).collect();
    let short = first(&lines[lines.len().saturating_sub(3)..].join(" "), 320);
    if re!(r"not logged in|not authenticated|please run \/login|authentication required|unauthori[sz]ed|sign in|401|login required|no .{0,12}credential").test(&low) {
        return ModelError::new(Kind::Auth, format!("{who} is not signed in. Open a terminal and run: {login}"));
    }
    let (kind, message) = if re!(r"usage limit|rate limit|limit reached|quota|too many requests|429|out of .{0,12}credits?|weekly limit").test(&low) {
        (Kind::Limit, format!("{who} says your plan's limit is used up for now. {short}"))
    } else if re!(r"model.{0,60}(not found|not exist|not available|not supported|unknown|invalid|no access|may not)|unknown model|invalid model").test(&low) {
        (Kind::Model, format!("{who} does not offer this model on your plan. {short}"))
    } else if re!(r"overloaded|529|503|temporarily unavailable").test(&low) {
        (Kind::Busy, format!("{who} is busy right now. {short}"))
    } else if re!(r"enotfound|econnrefused|network|error sending request|timed out|fetch failed").test(&low) {
        (Kind::Network, format!("{who} could not reach its server. {short}"))
    } else {
        (Kind::Other, format!("{who} stopped with an error. {}", if short.is_empty() { "It gave no reason." } else { &short }))
    };
    ModelError::new(kind, message)
}

#[derive(Default)]
struct State {
    answered: bool,
    error: String,
}

/// Where a tool is and what it may use.
pub struct Door<'a> {
    pub host: &'a Host,
    pub path: &'a Path,
}
impl Door<'_> {
    /// Runs a tool to its end. It is an error only when it never answered.
    async fn drive(&self, tool: &Tool, folder: &TempFolder, args: &[String], stdin: &str, mut on: impl FnMut(&str, &mut State)) -> Answer {
        let mut state = State::default();
        let start = Start { program: self.path, args, folder: folder.path(), stdin: stdin.as_bytes(), without: tool.without };
        let end = programs::run(&self.host.env, start, |line| on(line, &mut state)).await.unwrap_or_else(|e| End { code: -1, stderr: e.to_string() });
        if state.answered {
            return Ok(());
        }
        let code = if end.code == 0 { "It gave no answer.".into() } else { format!("exit code {}", end.code) };
        let why = [state.error, end.stderr, code].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
        Err(cli_error(tool.name, &why, tool.login))
    }
    /// A new folder with the files in it, under names that are safe on a command line.
    fn folder(&self, files: &[&File]) -> Result<(TempFolder, Vec<String>), ModelError> {
        let folder = TempFolder::new(&self.host.temp_dir)?;
        let mut names = vec![];
        for (i, f) in files.iter().enumerate() {
            let name = js::last(&format!("{}-{}", i + 1, re!(r"[^\w.-]+").replace_all(&f.name, "_")), 70);
            folder.write(&name, &from_base64(&f.base64).map_err(ModelError::other)?)?;
            names.push(name);
        }
        Ok((folder, names))
    }
}

fn args<const N: usize>(list: [&str; N]) -> Vec<String> {
    list.map(String::from).to_vec()
}
fn number(v: &Value) -> f64 {
    js::number(v).unwrap_or(0.0)
}
fn usage(input: f64, output: f64) -> Out {
    Out::Usage(Usage { input: Num(input), output: Num(output), cost: None })
}
/// Every address that turns up in what a search gave back.
fn addresses(v: &Value) -> Vec<Out> {
    let found = re!(r#"https?:\/\/[^\s"\\)<>\]]+"#).group_all(&v.to_string(), 0);
    found.into_iter().map(|url| Out::Found(Link { url, title: None })).collect()
}
fn is_picture_name(name: &str) -> bool {
    re!(r"\.(png|jpe?g|webp|gif)$", "i").test(name)
}
/// A new paragraph when the model goes on after using a tool.
fn next_text(gap: &mut bool, text: &Value) -> Out {
    Out::Text(format!("{}{}", if std::mem::take(gap) { "\n\n" } else { "" }, text_of(text)))
}

/* ---------- Claude Code ---------- */

pub async fn claude_code(door: &Door<'_>, task: &Task, out: &mut Sink<'_>) -> Answer {
    let (folder, _) = door.folder(&[])?;
    folder.write("system.txt", task.system.as_bytes())?;
    let mut a = args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose", "--model", &task.model, "--effort", task.effort.word()]);
    a.extend(args(["--system-prompt-file", &folder.at("system.txt")]));
    a.extend(if task.tool("web") { args(["--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch"]) } else { args(["--tools", ""]) });
    a.extend(args(["--strict-mcp-config", "--safe-mode", "--no-session-persistence"]));
    let stdin = format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": claude_content(task) } }));
    let (mut used, mut gap) = (None, false);
    door.drive(&CLAUDE, &folder, &a, &stdin, |line, state| {
        let Some(d) = parse_event(line) else { return };
        match d["type"].as_str().unwrap_or_default() {
            "stream_event" => {
                let e = &d["event"];
                let (block, delta) = (&e["content_block"]["type"], &e["delta"]["type"]);
                if e["type"] == "content_block_start" && block == "text" && state.answered {
                    gap = true;
                }
                if e["type"] == "content_block_delta" && delta == "text_delta" {
                    state.answered = true;
                    out(next_text(&mut gap, &e["delta"]["text"]));
                } else if [block, delta].into_iter().find_map(Value::as_str).is_some_and(|t| t.contains("thinking") || t.contains("tool_use")) {
                    out(Out::Thinking);
                }
            }
            "user" => {
                let seen = [&d["tool_use_result"], &d["message"]["content"]].into_iter().find(|v| !v.is_null());
                seen.into_iter().flat_map(addresses).for_each(&mut *out);
            }
            "result" => {
                let u = &d["usage"];
                used = Some(usage(number(&u["input_tokens"]) + number(&u["cache_read_input_tokens"]) + number(&u["cache_creation_input_tokens"]), number(&u["output_tokens"])));
                let failed = d["subtype"].as_str().is_some_and(|s| !s.is_empty() && s != "success");
                if truthy(&d["is_error"]) || failed {
                    let errors = d["errors"].as_array().map(|a| a.iter().map(string).collect::<Vec<_>>().join(" ")).unwrap_or_default();
                    state.error = [text_of(&d["result"]), errors, text_of(&d["subtype"])].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
                    state.answered = false;
                }
            }
            "assistant" if d["message"]["model"] == "<synthetic>" => {
                state.error = d["message"]["content"].as_array().into_iter().flatten().map(|c| text_of(&c["text"])).collect::<Vec<_>>().join(" ");
            }
            _ => {}
        }
    })
    .await?;
    used.into_iter().for_each(&mut *out);
    Ok(())
}

/* ---------- Codex (ChatGPT plan) ---------- */

/// The options that keep Codex from changing anything, for a search setting and an effort.
fn codex_args(web: &str, effort: &str, folder: &TempFolder) -> Vec<String> {
    let mut a = args(["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--ignore-user-config", "--ignore-rules", "--color", "never"]);
    a.extend(args(["-c", "approval_policy=\"never\"", "-c", &format!("web_search=\"{web}\""), "-c", &format!("model_reasoning_effort=\"{effort}\"")]));
    a.extend(args(["-C", &folder.path().to_string_lossy()]));
    a
}
fn codex_event(line: &str, state: &mut State) -> Option<Value> {
    let d = parse_event(line)?;
    if d["type"] == "turn.failed" || d["type"] == "error" {
        state.error = [&d["error"]["message"], &d["message"]].into_iter().find(|v| truthy(v)).map_or("error".into(), string);
    }
    Some(d)
}

pub async fn codex_text(door: &Door<'_>, task: &Task, out: &mut Sink<'_>) -> Answer {
    let files: Vec<&File> = task.files.iter().filter(|f| f.is_picture() || f.is_pdf()).collect();
    let (folder, names) = door.folder(&files)?;
    let (pictures, others): (Vec<&String>, Vec<&String>) = names.iter().partition(|n| is_picture_name(n));
    let mut a = codex_args(if task.tool("web") { "live" } else { "disabled" }, task.effort.word(), &folder);
    let at = a.len() - 2;
    a.splice(at..at, args(["-m", &task.model]));
    pictures.iter().for_each(|n| a.extend(args(["-i", &folder.at(n)])));
    a.push("-".into());
    let except =
        if others.is_empty() { String::new() } else { format!(", except to read these attached files in the current folder: {}", others.iter().map(|n| n.as_str()).collect::<Vec<_>>().join(", ")) };
    let stdin = format!("{}\n\nAnswer in your reply. Do not create or change any files and do not run commands{except}.\n\n{}", task.system, task.prompt);
    let (mut used, mut gap) = (None, false);
    door.drive(&CODEX, &folder, &a, &stdin, |line, state| {
        let Some(d) = codex_event(line, state) else { return };
        let (kind, item) = (d["type"].as_str().unwrap_or_default(), &d["item"]);
        if kind == "item.completed" && item["type"] == "agent_message" && truthy(&item["text"]) {
            state.answered = true;
            out(next_text(&mut gap, &item["text"]));
            gap = true;
        } else if kind == "item.completed" && item["type"] == "web_search" {
            item["results"].as_array().into_iter().flatten().filter_map(|r| link(&r["url"], &r["title"])).for_each(|l| out(Out::Found(l)));
        } else if kind.starts_with("item.") {
            out(Out::Thinking);
        } else if kind == "turn.completed" {
            used = Some(usage(number(&d["usage"]["input_tokens"]), number(&d["usage"]["output_tokens"])));
        }
    })
    .await?;
    used.into_iter().for_each(&mut *out);
    Ok(())
}

/// Codex keeps the pictures it makes in its own home folder, one folder per run.
pub async fn codex_image(door: &Door<'_>, task: &Task, out: &mut Sink<'_>) -> Answer {
    let (folder, names) = door.folder(&task.pictures())?;
    let mut a = codex_args("disabled", "low", &folder);
    names.iter().for_each(|n| a.extend(args(["-i", &folder.at(n)])));
    a.push("-".into());
    let what = if names.is_empty() { "make one picture" } else { "edit the attached picture" };
    let stdin = format!(
        "Use your built-in image generation tool once to {what}{}. Do not write code and do not run commands. Do not describe the picture afterwards, just say \"done\".\n\n{}",
        shape(task, |s| format!(" in {s} shape")),
        task.prompt
    );
    let (mut said, mut thread) = (String::new(), String::new());
    door.drive(&CODEX, &folder, &a, &stdin, |line, state| {
        let Some(d) = codex_event(line, state) else { return };
        let kind = d["type"].as_str().unwrap_or_default();
        if kind == "thread.started" {
            thread = text_of(&d["thread_id"]);
        }
        if kind == "item.completed" && d["item"]["type"] == "agent_message" && truthy(&d["item"]["text"]) {
            said = text_of(&d["item"]["text"]);
        }
        if kind.starts_with("item.") {
            out(Out::Thinking);
        }
        if kind == "turn.completed" {
            state.answered = true;
            out(usage(number(&d["usage"]["input_tokens"]), number(&d["usage"]["output_tokens"])));
        }
    })
    .await?;
    let home = door.host.env.get("CODEX_HOME").map_or_else(|| door.host.home.join(".codex"), PathBuf::from);
    let made = (!thread.is_empty() && thread.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')).then(|| home.join("generated_images").join(&thread));
    for spot in made.iter().map(PathBuf::as_path).chain([folder.path()]) {
        if let Some(picture) = newest_picture(spot, &names) {
            out(Out::Picture { base64: to_base64(&fs::read(picture)?), mime: None });
            return Ok(());
        }
    }
    let kind = if re!(r"can'?t|cannot|unable|policy|not able", "i").test(&said) { Kind::Refused } else { Kind::Other };
    Err(ModelError::new(kind, js::trim(&format!("Codex did not make a picture. {}", first(&said, 200)))))
}
fn newest_picture(folder: &Path, not: &[String]) -> Option<PathBuf> {
    let fits = |name: &str| is_picture_name(name) && !not.iter().any(|n| n == name);
    let list = fs::read_dir(folder).ok()?.flatten().filter(|e| fits(&e.file_name().to_string_lossy()));
    list.max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok()).map(|e| e.path())
}
/// Words about the shape, unless the model may choose it.
fn shape(task: &Task, say: impl Fn(&str) -> String) -> String {
    if matches!(task.shape.as_str(), "" | "auto") { String::new() } else { say(&task.shape) }
}

/* ---------- Grok ---------- */

const GROK_BASE: [&str; 6] = ["--output-format", "streaming-json", "--no-auto-update", "--no-subagents", "--no-memory", "--no-plan"];

/// Grok also prints plain lines. Those that look like an error are kept as the reason.
fn grok_event(line: &str, state: &mut State) -> Option<Value> {
    let d = parse_event(line);
    if d.is_none() && re!(r"not authenticated|error", "i").test(line) {
        state.error.push_str(line);
        state.error.push('\n');
    }
    d
}

pub async fn grok_text(door: &Door<'_>, task: &Task, out: &mut Sink<'_>) -> Answer {
    let files: Vec<&File> = task.files.iter().filter(|f| f.is_picture() || f.is_pdf()).collect();
    let (folder, names) = door.folder(&files)?;
    let attached = if names.is_empty() { String::new() } else { format!("Attached files are in the current folder. Read them first: {}\n\n", names.join(", ")) };
    folder.write("system.txt", task.system.as_bytes())?;
    folder.write("prompt.txt", format!("{attached}{}", task.prompt).as_bytes())?;
    let live = !task.tools.is_empty();
    let off = format!("run_terminal_cmd,search_replace,write,image_gen,image_edit,image_to_video,reference_to_video{}", if live { "" } else { ",web_search,web_fetch" });
    let mut a = args(["--prompt-file", &folder.at("prompt.txt"), "--system-prompt-file", &folder.at("system.txt"), "-m", &task.model, "--effort", task.effort.word()]);
    a.extend(args(GROK_BASE));
    a.extend(args(["--disallowed-tools", &off, "--permission-mode", "dontAsk", "--max-turns", if live || !names.is_empty() { "20" } else { "3" }]));
    let (mut used, mut gap) = (None, false);
    door.drive(&GROK, &folder, &a, "", |line, state| {
        let Some(d) = grok_event(line, state) else { return };
        match d["type"].as_str().unwrap_or_default() {
            "text" => {
                state.answered = true;
                out(next_text(&mut gap, &d["data"]));
            }
            "thought" => out(Out::Thinking),
            "tool_call" => {
                gap |= state.answered;
                out(Out::Thinking);
            }
            "tool_call_update" => {
                let seen = [&d["rawOutput"], &d["content"]].into_iter().find(|v| !v.is_null());
                seen.into_iter().flat_map(addresses).for_each(&mut *out);
            }
            "error" => {
                state.error = text_of(&d["message"]);
                state.answered = false;
            }
            "end" => {
                let (all, written) = (number(&d["usage"]["total_tokens"]), number(&d["usage"]["output_tokens"]));
                used = Some(usage(if all > 0.0 { all - written } else { 0.0 }, written));
            }
            _ => {}
        }
    })
    .await?;
    used.into_iter().for_each(&mut *out);
    Ok(())
}

pub async fn grok_image(door: &Door<'_>, task: &Task, out: &mut Sink<'_>) -> Answer {
    let (folder, names) = door.folder(&task.pictures())?;
    let (tool, tools) = if names.is_empty() { ("image_gen", "image_gen") } else { ("image_edit", "image_edit,read_file") };
    let on = if names.is_empty() { String::new() } else { format!(" on {}", names.iter().map(|n| folder.at(n)).collect::<Vec<_>>().join(" and ")) };
    let ask = format!("Call the {tool} tool exactly once{}{on}. Then stop and say \"done\". The picture:\n\n{}", shape(task, |s| format!(" with aspect_ratio \"{s}\"")), task.prompt);
    folder.write("prompt.txt", ask.as_bytes())?;
    let mut a = args(["--prompt-file", &folder.at("prompt.txt")]);
    a.extend(args(GROK_BASE));
    a.extend(args(["--tools", tools, "--always-approve", "--max-turns", "6"]));
    let (mut made, mut said, mut why) = (String::new(), String::new(), String::new());
    door.drive(&GROK, &folder, &a, "", |line, state| {
        let Some(d) = grok_event(line, state) else { return };
        match d["type"].as_str().unwrap_or_default() {
            "tool_call_update" if d["status"] == "completed" && truthy(&d["rawOutput"]["path"]) => made = text_of(&d["rawOutput"]["path"]),
            "tool_call_update" if d["status"] == "failed" && truthy(&d["rawOutput"]["message"]) => why = text_of(&d["rawOutput"]["message"]),
            "text" => said.push_str(&text_of(&d["data"])),
            "error" => state.error = text_of(&d["message"]),
            "end" => state.answered = true,
            _ => {}
        }
        out(Out::Thinking);
    })
    .await?;
    if made.is_empty() {
        return Err(if why.is_empty() { ModelError::other(js::trim(&format!("Grok did not make a picture. {}", first(&said, 200)))) } else { cli_error(GROK.name, &why, GROK.login) });
    }
    out(Out::Picture { base64: to_base64(&fs::read(folder.path().join(made))?), mime: None });
    Ok(())
}

/* ---------- Antigravity (Google plan) ----------
Written from Google's documentation and the tool's own help. It was never run with a real account
while building this, so it is marked "beta" in the app. */

pub async fn antigravity_text(door: &Door<'_>, task: &Task, out: &mut Sink<'_>) -> Answer {
    let (folder, names) = door.folder(&task.files.iter().collect::<Vec<_>>())?;
    let attached = if names.is_empty() { String::new() } else { format!(" Attached files are in the current folder: {}", names.join(", ")) };
    let full = format!("{}\n\nAnswer in your reply. Do not create or change files and do not run commands.{attached}\n\n{}", task.system, task.prompt);
    folder.write("request.md", full.as_bytes())?;
    let ask = "Read the file request.md in the current folder and do what it says. Give the full answer in your reply.";
    // Without --no-server the work can move to a shared server in the background, where Stop could not reach it.
    let a = args(["-p", ask, "--output-format", "stream-json", "--no-server", "--model", &task.model, "--effort", task.effort.word()]);
    let mut used = None;
    door.drive(&ANTIGRAVITY, &folder, &a, "", |line, state| {
        let Some(d) = parse_event(line) else { return };
        if d["event"] == "step_update" {
            let s = &d["step_update"];
            if s["step_type"] == "agent_response" && truthy(&s["text_delta"]) {
                state.answered = true;
                out(Out::Text(text_of(&s["text_delta"])));
            } else {
                out(Out::Thinking);
            }
        } else if d["event"] == "result" {
            let r = &d["result"];
            used = Some(usage(number(&r["usage"]["input_tokens"]), number(&r["usage"]["output_tokens"]) + number(&r["usage"]["thinking_tokens"])));
            if truthy(&r["status"]) && r["status"] != "SUCCESS" {
                state.error = [&r["error"], &r["status"]].into_iter().find(|v| truthy(v)).map(string).unwrap_or_default();
                state.answered = false;
            } else if !state.answered && truthy(&r["response"]) {
                state.answered = true;
                out(Out::Text(text_of(&r["response"])));
            }
        }
    })
    .await?;
    used.into_iter().for_each(&mut *out);
    Ok(())
}

/* ---------- Is the tool installed and signed in? ---------- */

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Checked {
    /// Nothing when it is not installed.
    pub path: Option<PathBuf>,
    pub ready: bool,
    pub detail: Option<String>,
    pub models: Option<Vec<String>>,
}

pub async fn check_tool(id: &str, host: &Host) -> Checked {
    let (command, ask, tool): (&str, &[&str], &Tool) = match id {
        "claude-code" => ("claude", &["auth", "status"], &CLAUDE),
        "codex" => ("codex", &["login", "status"], &CODEX),
        "grok-cli" => ("grok", &["models"], &GROK),
        _ => ("agy", &["models"], &ANTIGRAVITY),
    };
    let Some(path) = programs::find(&host.env, &host.home, command) else { return Checked::default() };
    let mut printed = String::new();
    let ask: Vec<String> = ask.iter().map(|s| s.to_string()).collect();
    let start = Start { program: &path, args: &ask, folder: &host.temp_dir, stdin: b"", without: tool.without };
    let run = programs::run(&host.env, start, |line| {
        printed.push_str(line);
        printed.push('\n');
    });
    let end = match tokio::time::timeout(Duration::from_secs(25), run).await {
        Ok(Ok(end)) => end,
        Ok(Err(e)) => return Checked { path: Some(path), detail: Some(e.to_string()), ..Checked::default() },
        Err(_) => return Checked { path: Some(path), detail: Some("It took too long to answer.".into()), ..Checked::default() },
    };
    let all = format!("{printed}\n{}", end.stderr);
    let mut models = None;
    let signed_in = |ok: bool| if ok { "Signed in" } else { "Not signed in" }.to_string();
    let (ready, detail) = match id {
        "claude-code" => {
            let j: Value = printed.find('{').zip(printed.rfind('}')).and_then(|(a, b)| serde_json::from_str(printed.get(a..=b)?).ok()).unwrap_or_default();
            let ok = truthy(&j["loggedIn"]);
            (ok, if truthy(&j["subscriptionType"]) { format!("Signed in, {} plan", string(&j["subscriptionType"])) } else { signed_in(ok) })
        }
        "codex" => {
            let ok = re!("logged in", "i").test(&all) && !re!("not logged in", "i").test(&all);
            let how = if re!("api key", "i").test(&all) { "Signed in with an API key" } else { "Signed in with ChatGPT" };
            (ok, if ok { how.into() } else { signed_in(ok) })
        }
        "grok-cli" => {
            let ok = !re!("not authenticated", "i").test(&all) && re!("available models", "i").test(&all);
            models = Some(re!(r"^\s*[*-]\s+(\S+)", "m").group_all(&printed, 1)).filter(|m| ok && !m.is_empty());
            (ok, signed_in(ok))
        }
        _ => {
            let ok = end.code == 0 && !re!("authentication required|not signed in|sign in", "i").test(&all);
            (ok, signed_in(ok))
        }
    };
    Checked { path: Some(path), ready, detail: Some(detail), models }
}
