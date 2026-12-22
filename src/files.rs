//! Files that models hand back: reading them out of a reply, and naming them safely.

use serde::Serialize;

use crate::js::{self, first, trim, trim_end, wide};
use crate::re;

pub fn ext_of(name: &str) -> String {
    re!(r"\.([a-z0-9]+)$", "i").group(name, 1).unwrap_or_default().to_lowercase()
}
pub fn mime_of(name: &str) -> &'static str {
    match ext_of(name).as_str() {
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => "text/plain",
    }
}
pub fn is_picture(name: &str) -> bool {
    mime_of(name).starts_with("image/")
}
pub fn is_text(name: &str) -> bool {
    let m = mime_of(name);
    m == "image/svg+xml" || !["image/", "audio", "video", "application/pdf"].iter().any(|p| m.starts_with(p))
}
pub fn lang_of(name: &str) -> String {
    let ext = ext_of(name);
    match ext.as_str() {
        "js" | "mjs" | "jsx" => "javascript",
        "ts" | "tsx" => "typescript",
        "py" => "python",
        "htm" => "html",
        "sh" => "bash",
        "yml" => "yaml",
        "md" => "markdown",
        "" => "text",
        _ => return ext,
    }
    .into()
}
/// The ending for a code block that only names its language.
fn ext_for(lang: &str) -> Option<&'static str> {
    Some(match lang {
        "html" => "html",
        "css" => "css",
        "javascript" | "js" => "js",
        "jsx" => "jsx",
        "typescript" | "ts" => "ts",
        "tsx" => "tsx",
        "python" | "py" => "py",
        "json" => "json",
        "svg" => "svg",
        "bash" | "sh" => "sh",
        "sql" => "sql",
        "markdown" | "md" => "md",
        "java" => "java",
        "kotlin" => "kt",
        "swift" => "swift",
        "rust" => "rs",
        "go" => "go",
        "c" => "c",
        "cpp" | "c++" => "cpp",
        "csharp" | "cs" => "cs",
        "php" => "php",
        "ruby" => "rb",
        "yaml" | "yml" => "yml",
        "toml" => "toml",
        "powershell" => "ps1",
        "batch" => "bat",
        "csv" => "csv",
        "xml" => "xml",
        "dart" => "dart",
        _ => return None,
    })
}

/// A file name that can never leave its folder.
pub fn safe_path(name: &str) -> String {
    let name = name.replace('\\', "/");
    let parts: Vec<String> = name
        .split('/')
        .filter(|s| !re!(r"^[a-z]:$", "i").test(trim(s)))
        .map(|s| trim(&s.replace(|c: char| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\0'..='\x1f'), "")).to_string())
        .filter(|s| !s.is_empty() && s != "." && s != "..")
        .collect();
    let clean: Vec<String> = parts[parts.len().saturating_sub(6)..]
        .iter()
        .map(|s| re!(r"^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)", "i").replace(&first(s.trim_end_matches(['.', ' ']), 80), "_$1"))
        .filter(|s| !s.is_empty())
        .collect();
    if clean.is_empty() { "file.txt".into() } else { clean.join("/") }
}

fn looks_like_name(s: &str) -> bool {
    re!(r"^[\w@()\-./ ]{1,120}\.[a-z0-9]{1,8}$", "i").test(s) && !re!(r"^\d+\.\d+$").test(s)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Found {
    pub path: String,
    pub content: String,
    pub lang: String,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Reply {
    /// Has {{file:NAME}} where each file was.
    pub text: String,
    pub files: Vec<Found>,
}

/// Reads fenced blocks. A block that names a file becomes a file; any other block stays in the text.
/// Understands ```html file=index.html, ```js src/app.js, ```css title="a.css", and a line above such as **index.html** or `index.html`:
pub fn read_files(reply: &str, name_loose: bool) -> Reply {
    let lines: Vec<&str> = reply.split('\n').collect();
    let mut out: Vec<String> = vec![];
    let mut files: Vec<Found> = vec![];
    let mut i = 0;
    while i < lines.len() {
        // Most lines are not fences. Look at the pattern only when it can match.
        let open = if lines[i].contains("```") || lines[i].contains("~~~") { re!(r"^(\s{0,3})(`{3,}|~{3,})\s*(.*)$").groups(lines[i]) } else { None };
        let Some(open) = open else {
            out.push(lines[i].to_string());
            i += 1;
            continue;
        };
        let (fence, info) = (open[2].as_deref().unwrap_or_default(), open[3].clone().unwrap_or_default());
        let mark = &fence[..1];
        let end = (i + 1..lines.len()).find(|j| {
            let rest = trim_end(lines[*j]);
            let ticks = rest.trim_start_matches(js::is_space);
            js::len(rest) - js::len(ticks) <= 3 && ticks.len() >= fence.len() && ticks.trim_start_matches(mark).is_empty()
        });
        let body = &lines[i + 1..end.unwrap_or(lines.len())];
        let lang = re!(r"^[\w+#.-]+").group(&info, 0).unwrap_or_default().to_lowercase();
        let bare = trim(&info);

        let mut name = re!(r#"(?:file(?:name)?|path|title)\s*[=:]\s*(?:"([^"]+)"|'([^']+)'|(\S+))"#, "i").groups(&info).and_then(|g| g.into_iter().skip(1).flatten().find(|s| !s.is_empty()));
        if name.is_none() {
            let rest = re!(r"^[\w+#-]+\s+").replace(&info, "");
            let rest = trim(&rest);
            if rest != bare && looks_like_name(rest) {
                name = Some(rest.into());
            } else if looks_like_name(bare) {
                name = Some(bare.into());
            }
        }
        if name.is_none()
            && let Some(k) = out.iter().rposition(|l| !trim(l).is_empty())
        {
            let line = trim(&out[k]);
            let above = re!(r"^#+\s*").replace(line, "");
            let above = re!(r"^(?:file(?:name)?|path)\s*:\s*", "i").replace(&above, "");
            let above = trim(above.trim_end_matches([':', '*', '`']).trim_start_matches(['*', '`']));
            if !above.is_empty() && looks_like_name(above) && js::len(line) < 90 {
                name = Some(above.into());
                out.truncate(k);
            }
        }
        if name.is_none()
            && name_loose
            && body.len() > 14
            && let Some(ext) = ext_for(&lang)
        {
            let stem = match ext {
                "css" => "style",
                "js" | "py" | "sh" => "script",
                _ => "file",
            };
            name = Some(if lang == "html" { "index.html".into() } else { format!("{stem}.{ext}") });
        }

        match (name, end) {
            (Some(name), Some(_)) => {
                let content = format!("{}\n", trim_end(&body.join("\n")));
                let path = safe_path(&name);
                let lang = if lang.is_empty() { lang_of(&name) } else { lang };
                out.extend([String::new(), format!("{{{{file:{path}}}}}"), String::new()]);
                let found = Found { path, content, lang };
                match files.iter_mut().find(|f| f.path == found.path) {
                    Some(old) => *old = found,
                    None => files.push(found),
                }
            }
            (_, end) => {
                out.push(lines[i].to_string());
                out.extend(body.iter().map(|l| l.to_string()));
                out.extend(end.map(|j| lines[j].to_string()));
            }
        }
        i = end.map_or(lines.len(), |j| j + 1);
    }
    let text = re!(r"\n{3,}").replace_all(&out.join("\n"), "\n\n");
    Reply { text: trim(&text).to_string(), files }
}

/// What a picture really is, from its first bytes, whatever its name says.
pub fn sniff_picture(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0x89, 0x50]) {
        return Some("image/png");
    }
    if b.starts_with(&[0xff, 0xd8]) {
        return Some("image/jpeg");
    }
    if b.starts_with(b"GIF") {
        return Some("image/gif");
    }
    if b.starts_with(b"RI") && b.get(8..10) == Some(b"WE") {
        return Some("image/webp");
    }
    let head = js::decode(&b[..b.len().min(300)]);
    re!(r"^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?(<!DOCTYPE svg[^>]*>\s*)?<svg", "i").test(js::trim_start(&head)).then_some("image/svg+xml")
}

/// Keeps drawings harmless: no scripts, no event handlers, no outside files.
pub fn clean_svg(svg: &str) -> String {
    let out = re!(r"<script[\s\S]*?<\/script>", "i").replace_all(svg, "");
    let out = re!(r"<foreignObject[\s\S]*?<\/foreignObject>", "i").replace_all(&out, "");
    let out = re!(r#"\son\w+\s*=\s*("[^"]*"|'[^']*')"#, "i").replace_all(&out, "");
    let out = re!(r#"(href\s*=\s*["'])\s*(?!#|data:image\/)[^"']*"#, "i").replace_all(&out, "$1");
    let head = wide(&out);
    if re!("xmlns=").test_wide(&head[..head.len().min(400)]) { out } else { re!("<svg", "i").replace(&out, r#"<svg xmlns="http://www.w3.org/2000/svg""#) }
}
