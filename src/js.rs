//! Small pieces of JavaScript behaviour that the results depend on.
//!
//! The screen counts text in UTF-16 units and matches it with JavaScript patterns. To underline the same
//! words and make the same choices, the engine has to count and match in the same way. Rust's own string
//! lengths and pattern library would give other answers for emoji, accents and unusual spaces.

use regress::{Match, Regex};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

/// Text as JavaScript sees it.
pub type Wide = Vec<u16>;

pub fn wide(s: &str) -> Wide {
    s.encode_utf16().collect()
}
/// Half of a character, left over from a cut, becomes the usual replacement mark.
pub fn narrow(w: &[u16]) -> String {
    String::from_utf16_lossy(w)
}
/// `s.length`
pub fn len(s: &str) -> usize {
    if s.is_ascii() { s.len() } else { s.encode_utf16().count() }
}
/// `s.slice(0, n)`
pub fn first(s: &str, n: usize) -> String {
    if s.len() <= n {
        return s.to_string();
    }
    if s.is_ascii() {
        return s[..n].to_string();
    }
    let w = wide(s);
    narrow(&w[..n.min(w.len())])
}
/// `s.slice(-n)`
pub fn last(s: &str, n: usize) -> String {
    if s.len() <= n {
        return s.to_string();
    }
    let w = wide(s);
    narrow(&w[w.len().saturating_sub(n)..])
}

pub fn is_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}
/// `s.trim()`
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}
pub fn trim_end(s: &str) -> &str {
    s.trim_end_matches(is_space)
}
pub fn trim_start(s: &str) -> &str {
    s.trim_start_matches(is_space)
}

/// Keeps the start and the end of a long text.
pub fn clip(s: &str, n: usize) -> String {
    if s.len() <= n {
        return s.to_string();
    }
    let total = len(s);
    if total <= n {
        return s.to_string();
    }
    let head = first(s, n * 7 / 10);
    let tail = last(s, n * 3 / 10);
    format!("{head}\n\n[... {} characters left out ...]\n\n{tail}", total - n)
}

/// `new TextDecoder().decode(bytes)`
pub fn decode(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).into_owned()
}

/* ---------- Patterns ---------- */

/// A JavaScript regular expression.
pub struct Re {
    inner: Regex,
    unicode: bool,
}

/// `re!(r"pattern", "i")`: compiled once, on first use.
#[macro_export]
macro_rules! re {
    ($pattern:expr) => {
        $crate::re!($pattern, "")
    };
    ($pattern:expr, $flags:expr) => {{
        static RE: std::sync::LazyLock<$crate::js::Re> = std::sync::LazyLock::new(|| $crate::js::Re::new($pattern, $flags));
        &*RE
    }};
}

impl Re {
    pub fn new(pattern: &str, flags: &str) -> Self {
        let inner = Regex::with_flags(pattern, flags).unwrap_or_else(|e| panic!("bad pattern {pattern}: {e}"));
        Re { inner, unicode: flags.contains('u') }
    }
    /// `re.exec(text)` with `lastIndex` set to `from`.
    pub fn exec(&self, text: &[u16], from: usize) -> Option<Match> {
        if self.unicode { self.inner.find_from_utf16(text, from).next() } else { self.inner.find_from_ucs2(text, from).next() }
    }
    /// Every match, as `text.matchAll(re)` gives them.
    pub fn all(&self, text: &[u16]) -> Vec<Match> {
        if self.unicode { self.inner.find_from_utf16(text, 0).collect() } else { self.inner.find_from_ucs2(text, 0).collect() }
    }
    pub fn test_wide(&self, text: &[u16]) -> bool {
        self.exec(text, 0).is_some()
    }
    pub fn test(&self, text: &str) -> bool {
        self.test_wide(&wide(text))
    }
    /// The groups of the first match, the whole match first.
    pub fn groups(&self, text: &str) -> Option<Vec<Option<String>>> {
        let w = wide(text);
        let m = self.exec(&w, 0)?;
        Some(m.groups().map(|g| g.map(|r| narrow(&w[r]))).collect())
    }
    /// One group of the first match.
    pub fn group(&self, text: &str, n: usize) -> Option<String> {
        self.groups(text)?.get_mut(n)?.take()
    }
    /// One group of every match.
    pub fn group_all(&self, text: &str, n: usize) -> Vec<String> {
        let w = wide(text);
        self.all(&w).iter().filter_map(|m| m.group(n).map(|r| narrow(&w[r]))).collect()
    }

    fn swap(text: &[u16], found: &[Match], mut with: impl FnMut(&Match, &mut Wide)) -> Wide {
        let mut out = Wide::with_capacity(text.len());
        let mut at = 0;
        for m in found {
            out.extend_from_slice(&text[at..m.start()]);
            with(m, &mut out);
            at = m.end();
        }
        out.extend_from_slice(&text[at..]);
        out
    }
    fn fill(text: &[u16], template: &str) -> impl Fn(&Match, &mut Wide) {
        // Understands $1 to $9, which is all that the engine uses.
        let mut pieces: Vec<Result<Wide, usize>> = vec![];
        let mut plain = String::new();
        let mut chars = template.chars().peekable();
        while let Some(c) = chars.next() {
            match (c, chars.peek().and_then(|d| d.to_digit(10))) {
                ('$', Some(n)) if n > 0 => {
                    chars.next();
                    pieces.push(Ok(wide(&std::mem::take(&mut plain))));
                    pieces.push(Err(n as usize));
                }
                _ => plain.push(c),
            }
        }
        pieces.push(Ok(wide(&plain)));
        move |m, out| {
            for p in &pieces {
                match p {
                    Ok(w) => out.extend_from_slice(w),
                    Err(n) => out.extend_from_slice(m.group(*n).map_or(&[][..], |r| &text[r])),
                }
            }
        }
    }
    /// `text.replace(re, template)` for a pattern with the g flag.
    pub fn replace_all(&self, text: &str, template: &str) -> String {
        let w = wide(text);
        let found = self.all(&w);
        if found.is_empty() {
            return text.to_string();
        }
        narrow(&Self::swap(&w, &found, Self::fill(&w, template)))
    }
    /// `text.replace(re, template)` for a pattern without the g flag.
    pub fn replace(&self, text: &str, template: &str) -> String {
        let w = wide(text);
        let Some(m) = self.exec(&w, 0) else { return text.to_string() };
        narrow(&Self::swap(&w, &[m], Self::fill(&w, template)))
    }
    /// `text.replace(re, (all, one) => ...)`: the function gets the first group.
    pub fn replace_with(&self, text: &str, mut with: impl FnMut(&str, &str) -> String) -> String {
        let w = wide(text);
        let found = self.all(&w);
        if found.is_empty() {
            return text.to_string();
        }
        narrow(&Self::swap(&w, &found, |m, out| {
            let one = m.group(1).map(|r| narrow(&w[r])).unwrap_or_default();
            out.extend(with(&narrow(&w[m.range()]), &one).encode_utf16());
        }))
    }
}

/* ---------- Numbers ---------- */

/// A number that is written the way JavaScript writes it: 4 and not 4.0.
#[derive(Clone, Copy, Debug, Default, PartialEq, PartialOrd)]
pub struct Num(pub f64);

impl Num {
    fn whole(self) -> Option<i64> {
        (self.0.fract() == 0.0 && self.0.abs() < 9_007_199_254_740_992.0).then_some(self.0 as i64)
    }
}
impl Serialize for Num {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self.whole() {
            Some(n) => s.serialize_i64(n),
            None => s.serialize_f64(self.0),
        }
    }
}
impl<'de> Deserialize<'de> for Num {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        f64::deserialize(d).map(Num)
    }
}
impl std::fmt::Display for Num {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.whole() {
            Some(n) => write!(f, "{n}"),
            None => write!(f, "{}", self.0),
        }
    }
}

/// `+x.toFixed(digits)`. An exact half goes up, where Rust's own rounding would go to the even side.
pub fn to_fixed(x: f64, digits: usize) -> f64 {
    if x < 0.0 {
        return -to_fixed(-x, digits);
    }
    let long = format!("{x:.40}");
    let dot = long.find('.').unwrap_or(long.len());
    let (keep, rest) = long.split_at(dot + 1 + digits);
    let half = rest.starts_with('5') && rest[1..].bytes().all(|b| b == b'0');
    if half {
        let step = 10f64.powi(-(digits as i32));
        return format!("{:.digits$}", keep.parse::<f64>().unwrap_or(x) + step).parse().unwrap_or(x);
    }
    format!("{x:.digits$}").parse().unwrap_or(x)
}
/// `Math.round(x)`
pub fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}
/// `Number(v)` when it is a usable number, else nothing.
pub fn number(v: &Value) -> Option<f64> {
    let n = match v {
        Value::Number(n) => n.as_f64()?,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::String(s) if s.is_empty() => return None,
        Value::String(s) if trim(s).is_empty() => 0.0,
        Value::String(s) => trim(s).parse().ok()?,
        _ => return None,
    };
    n.is_finite().then_some(n)
}

/* ---------- Loose JSON values ---------- */

/// `!!v`
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}
/// `String(v)`
pub fn string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), |x| Num(x).to_string()),
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}
/// `String(v || '')`
pub fn string_or_empty(v: &Value) -> String {
    if truthy(v) { string(v) } else { String::new() }
}

/* ---------- JSON with half a character in it ---------- */

/// JSON.parse. JavaScript cuts text between the two halves of an emoji without a thought and saves the half as
/// "\\ud83d". Rust text cannot hold that, so the half becomes the usual replacement mark.
pub fn parse_json<T: DeserializeOwned>(json: &str) -> serde_json::Result<T> {
    serde_json::from_str(json).or_else(|e| match mend_halves(json, |_| char::REPLACEMENT_CHARACTER) {
        Some(mended) => serde_json::from_str(&mended),
        None => Err(e),
    })
}

/// Replaces every half that stands alone. Nothing when there is none.
pub fn mend_halves(json: &str, with: impl Fn(u16) -> char) -> Option<String> {
    let code = |at: usize| json.get(at..at + 6).filter(|s| s.starts_with("\\u")).and_then(|s| u16::from_str_radix(&s[2..], 16).ok());
    let bytes = json.as_bytes();
    let (mut out, mut from, mut i) = (String::new(), 0, 0);
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            i += 1;
            continue;
        }
        match code(i) {
            Some(0xd800..=0xdbff) if matches!(code(i + 6), Some(0xdc00..=0xdfff)) => i += 12,
            Some(half @ 0xd800..=0xdfff) => {
                out.push_str(&json[from..i]);
                out.push(with(half));
                i += 6;
                from = i;
            }
            _ => i += 2,
        }
    }
    (from > 0).then(|| out + &json[from..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_counted_in_the_javascript_way() {
        assert_eq!(len("a🐉"), 3);
        assert_eq!(first("ab🐉", 3), "ab\u{fffd}");
        assert_eq!(last("🐉ab", 2), "ab");
        assert_eq!(trim("\u{feff}\u{a0} x \u{2028}"), "x");
        assert_eq!(trim("\u{85}x"), "\u{85}x", "JavaScript does not count this one as a space");
        assert_eq!(clip("0123456789", 10), "0123456789");
        assert_eq!(clip(&"x".repeat(20), 10), format!("{}\n\n[... 10 characters left out ...]\n\n{}", "x".repeat(7), "x".repeat(3)));
    }
    #[test]
    fn capital_letters_match_in_the_javascript_way() {
        assert!(re!("k", "i").test("K"));
        assert!(!re!("k", "i").test("\u{212a}"), "the Kelvin sign is not a k");
        assert_eq!(re!(r"(\d)-(\d+)$").replace("claude-opus-5-6", "$1.$2"), "claude-opus-5.6");
    }
    #[test]
    fn numbers_round_in_the_javascript_way() {
        assert_eq!(to_fixed(0.25, 1), 0.3);
        assert_eq!(to_fixed(2.5, 0), 3.0);
        assert_eq!(to_fixed(1.005, 2), 1.0);
        assert_eq!(to_fixed(-0.25, 1), -0.3);
        assert_eq!(serde_json::to_string(&[Num(4.0), Num(0.04)]).unwrap(), "[4,0.04]");
        assert_eq!(number(&serde_json::json!("0.5 ")), Some(0.5));
        assert_eq!(number(&serde_json::json!("abc")), None);
    }
}
