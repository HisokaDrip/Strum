//! The planner tests from test/plan.test.mjs. Two of them stay in JavaScript, because only the screen
//! uses that code: "a page and its files become one page" and "the zip is well formed".

use serde_json::json;
use strum::files::{clean_svg, read_files, safe_path};
use strum::js;
use strum::plan::{Given, check_plan, plan_from_sketch, read_json, sketch};

#[test]
fn the_instant_splitter_reads_ordinary_requests() {
    let none = Given::default();
    let (picture, file) = (Given { images: 1, ..none.clone() }, Given { files: 1, ..none.clone() });
    for (s, want, given) in [
        ("do something with this code . generate this image . then do that", "code+image", &none),
        ("what is the capital of france", "chat", &none),
        ("Fix this bug in my python script", "code", &none),
        ("make me a logo for my chai shop", "image", &none),
        ("write a youtube script about hackers", "write", &none),
        ("Write a python script that renames my photos", "code", &none),
        ("Remove the background from this photo", "edit", &picture),
        ("Plan a 3 day trip to Goa, check the weather this week, and make a poster for it", "think+research+image", &none),
        ("what are people saying about the new iphone on X", "social", &none),
        ("Build a landing page for a bakery with a hero picture", "web+image", &none),
        ("summarize this pdf and draft an email to my professor", "media+write", &file),
        ("Make a snake game", "web", &none),
        ("hi", "chat", &none),
        ("", "", &none),
        ("can you code a discord bot and design its avatar", "code+image", &none),
    ] {
        let jobs: Vec<String> = sketch(s, given).segments.into_iter().map(|x| x.job).collect();
        assert_eq!(jobs.join("+"), want, "{s}");
    }
}

#[test]
fn segments_always_cover_the_text_without_gaps() {
    for s in ["Fix my code, then draw a cat and write a poem.", "hello\n\nmake a logo\nwrite a tweet", "draw a 🐉 and write 🌧️ a poem"] {
        let segments = sketch(s, &Given::default()).segments;
        assert_eq!(segments[0].start, 0);
        assert_eq!(segments.last().unwrap().end, js::len(s));
        assert!(segments.windows(2).all(|w| w[0].end == w[1].start));
    }
}

#[test]
fn it_is_quick_enough_to_run_on_every_key_press() {
    let s = "Fix my countdown script, paint a poster, write the invite. ".repeat(60);
    sketch(&s, &Given::default());
    let t = std::time::Instant::now();
    for _ in 0..20 {
        sketch(&s, &Given::default());
    }
    let each = t.elapsed() / 20;
    println!("one sketch of {} characters: {each:?}", s.len());
    assert!(each.as_millis() < if cfg!(debug_assertions) { 60 } else { 12 }, "{each:?}");
}

#[test]
fn messy_planner_replies_are_repaired_or_refused_never_trusted() {
    assert_eq!(check_plan(read_json("no json here").as_ref(), "x"), None);
    assert_eq!(check_plan(Some(&json!({ "parts": [] })), "x"), None);
    assert_eq!(check_plan(Some(&json!({ "parts": [{ "job": "nonsense" }] })), "x"), None);
    let p = check_plan(Some(&json!({ "solo": false, "parts": [{ "id": "a", "job": "image", "file": "../../evil.exe", "needs": ["b"] }, { "id": "b", "job": "write", "needs": ["a"] }, { "id": "c", "job": "image", "file": "evil.exe.png" }] })), "the request").unwrap();
    let names: Vec<&String> = p.parts.iter().filter_map(|x| x.file.as_ref()).collect();
    assert!(names.iter().all(|f| f.ends_with(".png") && f.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c))), "{names:?}");
    assert!(names.len() == 2 && names[0] != names[1]);
    assert!(p.parts[0].needs.is_empty() || p.parts[1].needs.is_empty(), "the circle was broken");
    assert_eq!(p.parts[1].ask, "the request");
    let many = json!({ "parts": vec![json!({ "job": "write", "ask": "x" }); 9] });
    assert_eq!(check_plan(Some(&many), "x").unwrap().parts.len(), 5);
}

/// The JavaScript version never came back from this one: it tried the same new name again and again.
#[test]
fn three_pictures_that_fight_over_one_name_all_get_their_own() {
    let raw = json!({ "parts": [{ "job": "image", "file": "x-3.png" }, { "job": "image", "file": "x.png" }, { "job": "image", "file": "x.png" }] });
    let mut names: Vec<String> = check_plan(Some(&raw), "x").unwrap().parts.into_iter().filter_map(|p| p.file).collect();
    names.sort();
    names.dedup();
    assert_eq!(names.len(), 3);
}

#[test]
fn without_a_planner_the_sketch_still_gives_a_sensible_plan() {
    let p = plan_from_sketch("Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.", &Given::default());
    assert_eq!(p.parts.iter().map(|x| x.job.as_str()).collect::<Vec<_>>(), ["code", "image", "write", "web"]);
    assert_eq!(p.parts[3].needs, ["p1", "p3"]);
}

#[test]
fn files_are_read_from_replies_in_all_the_usual_styles() {
    let r = read_files("```html file=index.html\n<p>hi</p>\n```\n\n**style.css**\n```css\np{}\n```\n\n`src/app.js`:\n```js\n1\n```\n\n```bash\nnpm start\n```", false);
    assert_eq!(r.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["index.html", "style.css", "src/app.js"]);
    assert!(r.text.contains("npm start"));
    assert!(read_files("```js file=a.js\nhalf", false).files.is_empty(), "an unfinished file is not saved");
    assert_eq!(read_files("````md file=a.md\n```js\n1\n```\n````", false).files[0].content, "```js\n1\n```\n");
}

#[test]
fn file_names_cannot_escape_their_folder() {
    for (a, b) in [("../../etc/passwd", "etc/passwd"), ("C:\\Windows\\a.txt", "Windows/a.txt"), ("con.txt", "_con.txt"), ("...", "file.txt"), ("a/./b/../c.js", "a/b/c.js")] {
        assert_eq!(safe_path(a), b);
    }
}

#[test]
fn drawings_lose_their_scripts() {
    let s = clean_svg(r##"<svg onload="x()"><script>1</script><a href="javascript:1"><image href="http://evil/x.png"/></a><use href="#a"/></svg>"##);
    assert!(!s.contains("script") && !s.contains("onload") && !s.contains("evil"), "{s}");
    assert!(s.contains("xmlns=") && s.contains(r##"href="#a""##));
}
