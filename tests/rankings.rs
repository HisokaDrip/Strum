//! The rankings and router tests from test/rankings.test.mjs.

use serde_json::{Map, Value, json};
use strum::catalog::{from_feed_id, is_newer, lineage, to_feed_id};
use strum::rankings::{Rankings, build_rankings, pretty_name, read_feed};
use strum::router::{Ask, Conn, choices};

const NOW: i64 = 1_798_000_000_000;

fn row(id: &str, scores: Option<(i64, Option<i64>, Option<i64>)>, out: f64, makes: &[&str], age: i64) -> Value {
    let mut r =
        json!({ "id": id, "created": NOW / 1000 - age, "architecture": { "output_modalities": makes }, "pricing": { "prompt": (out / 5.0 / 1e6).to_string(), "completion": (out / 1e6).to_string() } });
    if let Some((iq, code, web)) = scores {
        let sites = web.map(|w| json!({ "arena": "models", "category": "website", "elo": w })).into_iter().collect::<Vec<_>>();
        r["benchmarks"] = json!({ "artificial_analysis": { "intelligence_index": iq, "coding_agent_index": code }, "design_arena": sites });
    }
    r
}
fn feed() -> Value {
    let t = |id, iq, code, web, out| row(id, Some((iq, code, web)), out, &["text"], 900_000);
    json!({ "data": [
        t("anthropic/claude-opus-5.6", 65, Some(71), Some(1400), 20.0), t("anthropic/claude-sonnet-5.6", 59, Some(66), Some(1370), 15.0), t("openai/gpt-6.3-astra", 61, Some(64), Some(1430), 40.0),
        t("openai/gpt-6.2-sol", 57, Some(60), Some(1350), 10.0), t("google/gemini-4-neon", 59, Some(61), Some(1390), 15.0), t("openai/gpt-6.4-astra", 68, None, None, 40.0), t("openai/gpt-6.4-astra:batch", 68, None, None, 10.0),
        row("google/gemini-nano-banana-4", None, 8.0, &["text", "image"], 900_000), t("openai/gpt-realtime-9", 70, None, None, 10.0), t("openai/gpt-oss-300b", 66, None, None, 10.0), t("mistralai/mistral-9", 90, None, None, 10.0),
        t("x-ai/grok-4.7", 54, Some(50), Some(1300), 6.0), t("google/gemini-5-xenon", 63, None, None, 18.0), row("google/gemini-1.5-old", Some((20, None, None)), 10.0, &["text"], 70_000_000),
    ] })
}
fn pick(r: &Rankings, ids: &[&str], job: &str, priority: &str, settings: Value) -> (String, String) {
    let connections: Vec<Conn> = ids.iter().map(|id| Conn { id: id.to_string(), status: "ready".into(), ..Conn::default() }).collect();
    let settings: Map<String, Value> = settings.as_object().cloned().unwrap();
    let c = choices(job, &Ask { rankings: r, connections: &connections, settings: &settings, priority, av: false, fallback: true, skip: None }).remove(0);
    (c.model.id.clone(), c.conn)
}

#[test]
fn names_go_both_ways_between_the_public_list_and_each_company() {
    assert_eq!(to_feed_id("claude-opus-5-6"), "anthropic/claude-opus-5.6");
    assert_eq!(from_feed_id("anthropic/claude-opus-5.6"), "claude-opus-5-6");
    assert_eq!(to_feed_id("gpt-6.3-astra"), "openai/gpt-6.3-astra");
    assert_eq!(from_feed_id("google/gemini-4-neon"), "gemini-4-neon");
    assert_eq!(lineage("gpt-6.3-astra"), lineage("gpt-6.4-astra"));
    assert_ne!(lineage("gpt-6.3-astra"), lineage("gpt-6.3-sol"));
    assert!(is_newer("claude-opus-5-6", "claude-opus-5-5") && !is_newer("gpt-6.3-astra", "gpt-6.3-astra"));
    for (id, name) in [("gpt-6.4-astra", "GPT-6.4 Astra"), ("claude-opus-6", "Claude Opus 6"), ("gemini-nano-banana-4", "Nano Banana 4"), ("grok-5", "Grok 5")] {
        assert_eq!(pretty_name(id), name);
    }
}

#[test]
fn without_the_internet_the_built_in_table_is_used_and_is_complete() {
    let r = build_rankings(None, None, None, NOW);
    assert!(!r.live && r.jobs.len() == 10);
    assert!(r.jobs.values().all(|j| j.order.len() >= 2 && !j.source.name.is_empty()));
}

#[test]
fn live_scores_reorder_the_table_and_brand_new_models_join_by_themselves() {
    let r = build_rankings(Some(&feed()), None, None, NOW);
    let top = |j: &str| r.jobs[j].order[0].id.as_str();
    let place = |j: &str, id: &str| r.jobs[j].order.iter().position(|o| o.id == id).unwrap();
    assert!(r.live);
    assert_eq!(top("think"), "gpt-6.4-astra", "the new top scorer leads");
    assert_eq!(r.models.iter().find(|m| m.id == "gpt-6.4-astra").unwrap().name, "GPT-6.4 Astra");
    let opus = &r.jobs["code"].order[place("code", "claude-opus-5-6")];
    assert_eq!((opus.score.unwrap().0, opus.guess), (71.0, false));
    assert!(r.jobs["code"].order[place("code", "gpt-6.4-astra")].guess, "its code score is only an estimate so far");
    assert_eq!(top("image"), "gpt-image-2.6-sunburst");
    assert_eq!(place("image", "gemini-nano-banana-4") + 1, place("image", "gemini-nano-banana-3"), "a newer version sits right above the one it replaces");
    assert_eq!(top("write"), "gpt-6.4-astra", "it takes over from 6.3 where there is no live score");
    assert!(r.models.iter().any(|m| m.id == "gemini-5-xenon"), "a strong new family joins");
    for no in ["gpt-realtime-9", "gpt-oss-300b", "mistral-9", "gemini-1.5-old"] {
        assert!(!r.models.iter().any(|m| m.id == no), "{no}");
    }
    assert_eq!(read_feed(&feed()).len(), 10);
}

#[test]
fn live_picture_votes_replace_the_built_in_picture_order() {
    let votes = json!({ "data": [{ "name": "Nano Banana 3", "slug": "nano-banana-3", "elo": 1301.4 }, { "name": "GPT Image 2.6 Sunburst (max)", "slug": "gpt-image-2-6-sunburst-max", "elo": 1266 }, { "name": "GPT Image 2.6 Sunburst (low)", "slug": "x", "elo": 1200 }, { "name": "FLUX 9", "slug": "flux-9", "elo": 1400 }] });
    let r = build_rankings(Some(&feed()), Some(&votes), None, NOW);
    assert_eq!(json!(r.jobs["image"].order[..2]), json!([{ "id": "gemini-nano-banana-3", "score": 1301, "guess": false }, { "id": "gpt-image-2.6-sunburst", "score": 1266, "guess": false }]));
}

#[test]
fn best_balanced_and_quick_pick_different_sizes_and_a_pinned_model_always_wins() {
    let r = build_rankings(None, None, None, NOW);
    let keys = ["anthropic", "openai", "gemini", "xai"];
    assert_eq!(pick(&r, &keys, "code", "best", json!({})).0, "claude-opus-5-6");
    assert_eq!(pick(&r, &keys, "code", "balanced", json!({})).0, "claude-sonnet-5-6");
    assert_eq!(pick(&r, &keys, "image", "quick", json!({})).0, "gpt-image-2.6-flare");
    assert_eq!(pick(&r, &keys, "code", "best", json!({ "pins": { "code": "grok-4.7" } })).0, "grok-4.7");
}

#[test]
fn a_plan_is_used_before_a_paid_key_unless_the_person_prefers_the_key() {
    let r = build_rankings(None, None, None, NOW);
    assert_eq!(pick(&r, &["anthropic", "claude-code"], "code", "best", json!({})).1, "claude-code");
    assert_eq!(pick(&r, &["anthropic", "claude-code"], "code", "best", json!({ "prefer": "key" })).1, "anthropic");
}
