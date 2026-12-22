//! Holds the Rust planner, router, rankings and file reader to what the JavaScript ones answered.
//! The answers are in test/golden, made by test/golden/make.mjs.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::{Map, Value, json};
use strum::catalog::{family_of, from_feed_id, is_newer, lineage, to_feed_id, version_of};
use strum::js::wide;
use strum::plan::{Given, check_plan, clauses, plan_from_sketch, planner_prompt, read_json, sketch, solo};
use strum::rankings::{Rankings, build_rankings, match_picture, pretty_name};
use strum::router::{Ask, Conn, Seat, choices, model_name_for, team};
use strum::{catalog, files, plan_rules};

fn golden(name: &str) -> Value {
    let path = format!("{}/test/golden/{name}.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap()
}
fn list(v: &Value) -> &Vec<Value> {
    v.as_array().expect("a list")
}
fn text(v: &Value) -> &str {
    v.as_str().expect("a text")
}

/// Collects every difference, so that one run shows all of them.
#[derive(Default)]
struct Check {
    done: usize,
    wrong: Vec<String>,
}
impl Check {
    fn same(&mut self, what: impl std::fmt::Display, rust: Value, js: &Value) {
        self.done += 1;
        if rust != *js {
            self.wrong.push(format!("{what}\n   js:   {js}\n   rust: {rust}"));
        }
    }
    fn end(self, at_least: usize) {
        assert!(self.wrong.is_empty(), "{} of {} differ:\n{}", self.wrong.len(), self.done, self.wrong.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
        assert!(self.done >= at_least, "only {} checks ran", self.done);
    }
}

#[test]
fn the_patterns_are_the_ones_the_screen_uses() {
    let g = golden("rules");
    let mut c = Check::default();
    c.same("cut", json!(plan_rules::CUT), &g["cut"]);
    let rows = list(&g["rules"]);
    assert_eq!(rows.len(), plan_rules::RULES.len());
    for (js, (job, w, p, f)) in rows.iter().zip(plan_rules::RULES) {
        c.same(job, json!([job, *w as i64, p, f]), js);
    }
    c.end(27);
}

#[test]
fn requests_are_split_in_the_same_way() {
    let g = golden("plan");
    let mut c = Check::default();
    let mut different = HashSet::new();
    for row in list(&g["prompts"]) {
        let ask = text(&row["text"]);
        let given = Given::deserialize(&row["given"]).unwrap();
        different.insert(ask);
        c.same(format!("clauses of {ask:?}"), json!(clauses(&wide(ask))), &row["clauses"]);
        c.same(format!("sketch of {ask:?}"), json!(sketch(ask, &given)), &row["sketch"]);
        c.same(format!("plan of {ask:?}"), json!(plan_from_sketch(ask, &given)), &row["plan"]);
    }
    for row in list(&g["solo"]) {
        let a = list(&row["args"]);
        c.same("solo", json!(solo(text(&a[0]), text(&a[1]), a.get(2).map(text))), &row["plan"]);
    }
    assert!(different.len() >= 60, "{} different requests", different.len());
    c.end(400);
}

#[test]
fn the_planner_is_asked_the_same_and_its_replies_are_read_the_same() {
    let g = golden("plan");
    let mut c = Check::default();
    for row in list(&g["planner"]) {
        let seats: Vec<Seat> = serde_json::from_value(row["team"].clone()).unwrap();
        let given = Given::deserialize(&row["given"]).unwrap();
        c.same("prompt", json!(planner_prompt(text(&row["text"]), &seats, &given.names, text(&row["earlier"]))), &row["prompt"]);
    }
    for row in list(&g["replies"]) {
        let reply = text(&row["reply"]);
        let found = read_json(reply);
        c.same(format!("json in {reply:?}"), json!(found), &row["json"]);
        // One difference is on purpose. JavaScript finds "constructor" and "toString" in every object, so it took
        // them for jobs, and such a run then crashed. Here they are refused like any other unknown job.
        if reply.contains("constructor") {
            assert_eq!(check_plan(found.as_ref(), "x"), None);
            continue;
        }
        c.same(format!("plan in {reply:?}"), json!(check_plan(found.as_ref(), "the whole request")), &row["plan"]);
    }
    c.end(50);
}

#[test]
fn the_same_model_is_chosen_for_every_job() {
    let g = golden("router");
    let tables = golden("rankings");
    let mut c = Check::default();
    for (key, table) in [("seed", "seed"), ("live", "live")] {
        let rankings: Rankings = serde_json::from_value(tables["tables"][table]["table"].clone()).unwrap();
        for row in list(&g[key]) {
            let world = text(&row["world"]);
            let connections: Vec<Conn> = serde_json::from_value(g["worlds"][world].clone()).unwrap();
            let way = &row["way"];
            let settings: Map<String, Value> = way["settings"].as_object().cloned().unwrap_or_default();
            let skip: HashSet<String> = way["skip"].as_array().into_iter().flatten().map(|s| text(s).to_string()).collect();
            let ask = Ask {
                rankings: &rankings,
                connections: &connections,
                settings: &settings,
                priority: way["priority"].as_str().unwrap_or("best"),
                av: way["av"] == true,
                fallback: way["fallback"] != false,
                skip: Some(&skip),
            };
            c.same(format!("{key} team, {world}, {way}"), json!(team(&ask)), &row["team"]);
            for (job, js) in row["jobs"].as_object().unwrap() {
                let rust: Vec<Value> = choices(job, &ask).iter().map(|x| json!([x.job, x.model.id, x.conn, x.instead_of.then_some(job), model_name_for(&x.conn, &x.model)])).collect();
                c.same(format!("{key} {job}, {world}, {way}"), json!(rust), js);
            }
        }
    }
    c.end(3900);
}

#[test]
fn scores_build_the_same_table() {
    let g = golden("rankings");
    let now = g["now"].as_i64().unwrap();
    let mut c = Check::default();
    for (name, row) in g["tables"].as_object().unwrap() {
        let input = &row["input"];
        let r = build_rankings(input.get("feed"), input.get("aaImage"), input.get("aaEdit"), now);
        let rust = json!(r);
        c.same(format!("{name} checked"), json!([r.checked, r.live]), &json!([row["table"]["checked"], row["table"]["live"]]));
        for (at, js) in list(&row["table"]["models"]).iter().enumerate() {
            c.same(format!("{name} model {at}"), rust["models"][at].clone(), js);
        }
        c.same(format!("{name} model count"), json!(r.models.len()), &json!(list(&row["table"]["models"]).len()));
        for (job, js) in row["table"]["jobs"].as_object().unwrap() {
            c.same(format!("{name} {job}"), rust["jobs"][job].clone(), js);
        }
    }
    for row in list(&g["names"]) {
        let id = text(&row["id"]);
        let feed = to_feed_id(id);
        let rust = json!({ "id": id, "family": family_of(id), "feed": feed, "back": from_feed_id(&feed), "lineage": lineage(id), "version": version_of(id), "pretty": pretty_name(id) });
        c.same(id, rust, row);
    }
    for row in list(&g["newer"]) {
        c.same(format!("{} newer than {}", row[0], row[1]), json!(is_newer(text(&row[0]), text(&row[1]))), &row[2]);
    }
    for row in list(&g["pictures"]) {
        c.same(&row[0], json!(match_picture(text(&row[0]), catalog::catalog().models.iter().map(|m| &**m))), &row[1]);
    }
    c.end(300);
}

#[test]
fn files_are_read_and_named_in_the_same_way() {
    let g = golden("files");
    let mut c = Check::default();
    for row in list(&g["read"]) {
        let (doc, loose) = (text(&row["doc"]), row["nameLoose"] == true);
        c.same(format!("{doc:?} loose={loose}"), json!(files::read_files(doc, loose)), &row["got"]);
    }
    for row in list(&g["names"]) {
        let n = text(&row["name"]);
        let rust = json!({ "name": n, "safe": files::safe_path(n), "ext": files::ext_of(n), "mime": files::mime_of(n), "picture": files::is_picture(n), "text": files::is_text(n), "lang": files::lang_of(n) });
        c.same(n, rust, row);
    }
    for row in list(&g["svgs"]) {
        c.same(&row[0], json!(files::clean_svg(text(&row[0]))), &row[1]);
    }
    for row in list(&g["heads"]) {
        let bytes: Vec<u8> = serde_json::from_value(row[0].clone()).unwrap();
        c.same(&row[0], json!(files::sniff_picture(&bytes)), &row[1]);
    }
    c.end(95);
}
