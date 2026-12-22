//! The connections with a key. test/golden/providers.json holds what the JavaScript ones sent and made of the
//! answers. Here a small server gives the same answers, and both the request and the result have to match.

mod common;

use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{Request, State};
use axum::http::Response;
use serde_json::{Map, Value, json};
use strum::providers::api::{self, Door};
use strum::providers::{Effort, EventReader, File, Halves, Kind, ModelError, Out, Task, http_error};
use strum::runstate::Link;

fn golden(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(format!("{}/test/golden/{name}.json", env!("CARGO_MANIFEST_DIR"))).unwrap()).unwrap()
}

#[derive(Default)]
struct Canned {
    status: u16,
    answer: String,
    sent: Value,
}
type Shared = Arc<Mutex<Canned>>;

async fn reply(State(s): State<Shared>, req: Request) -> Response<Body> {
    let (head, body) = req.into_parts();
    let bytes = to_bytes(body, 1 << 26).await.unwrap();
    let mut headers: Map<String, Value> = head.headers.iter().map(|(k, v)| (k.to_string(), json!(v.to_str().unwrap()))).collect();
    let kind = headers.get("content-type").and_then(Value::as_str).unwrap_or_default().to_string();
    let body = match kind.split_once("boundary=") {
        // Read byte by byte, as the JavaScript test did, so that raw picture bytes can be compared as text.
        Some((_, edge)) => {
            headers.insert("content-type".into(), json!(kind.replace(edge, "EDGE")));
            json!(bytes.iter().map(|b| char::from(*b)).collect::<String>().replace(edge, "EDGE"))
        }
        None => serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    };
    let mut s = s.lock().unwrap();
    s.sent = json!({ "method": head.method.as_str(), "url": head.uri.to_string(), "headers": headers, "body": body });
    // In small pieces, so that events and even characters are cut in the middle.
    let pieces: Vec<Result<Vec<u8>, std::io::Error>> = s.answer.as_bytes().chunks(37).map(|c| Ok(c.to_vec())).collect();
    Response::builder().status(s.status).body(Body::from_stream(futures_util::stream::iter(pieces))).unwrap()
}
async fn server() -> (Shared, Door) {
    let shared = Shared::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let door = Door { key: "k".into(), base: format!("http://{}", listener.local_addr().unwrap()) };
    let app = Router::new().fallback(reply).with_state(shared.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (shared, door)
}

fn task(o: &Value) -> Task {
    let text = |k: &str, or: &str| o[k].as_str().unwrap_or(or).to_string();
    Task {
        model: text("model", "m-1"),
        system: text("system", ""),
        prompt: text("prompt", ""),
        files: o["files"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| File { name: f["name"].as_str().unwrap().into(), mime: f["mime"].as_str().unwrap().into(), base64: f["base64"].as_str().unwrap().into() })
            .collect(),
        tools: o["tools"].as_array().into_iter().flatten().map(|t| t.as_str().unwrap().into()).collect(),
        effort: match o["effort"].as_str() {
            Some("quick") => Effort::Quick,
            Some("deep") => Effort::Deep,
            _ => Effort::Normal,
        },
        shape: text("shape", "auto"),
    }
}
fn shown(o: Out) -> Value {
    let link = |l: Link| json!(l);
    match o {
        Out::Text(t) => json!({ "text": t }),
        Out::Thinking => json!({ "thinking": true }),
        Out::Source(l) => json!({ "source": link(l) }),
        Out::Found(l) => json!({ "found": link(l) }),
        Out::Picture { base64, mime } => json!({ "picture": { "base64": base64, "mime": mime } }),
        Out::Usage(u) => json!({ "usage": u }),
        Out::Note(n) => json!({ "note": n }),
    }
}
fn error(e: Option<&ModelError>) -> Value {
    e.map_or(Value::Null, |e| json!({ "kind": e.kind.name(), "message": e.message }))
}
/// The headers that the engine itself chooses. The rest, such as the length, belongs to the web client.
fn same_request(sent: &Value, js: &Value, what: &str) {
    for k in ["method", "url", "body"] {
        assert_eq!(sent[k], js[k], "{what}: {k}");
    }
    for (k, v) in js["headers"].as_object().unwrap() {
        assert_eq!(sent["headers"][k], *v, "{what}: header {k}");
    }
}

#[tokio::test]
async fn every_company_is_asked_and_understood_in_the_same_way() {
    let g = golden("providers");
    let (shared, door) = server().await;
    let cases = g["cases"].as_array().unwrap();
    for (n, c) in cases.iter().enumerate() {
        *shared.lock().unwrap() = Canned { status: c["status"].as_u64().unwrap() as u16, answer: c["answer"].as_str().unwrap().into(), sent: Value::Null };
        let (name, t) = (c["fn"].as_str().unwrap(), task(&c["options"]));
        let mut got: Vec<Value> = vec![];
        let mut sink = |o: Out| got.push(shown(o));
        let result = match name {
            "anthropicText" => api::anthropic_text(&door, &t, &mut sink).await,
            "openaiText" => api::openai_text(&door, &t, &mut sink).await,
            "xaiText" => api::xai_text(&door, &t, &mut sink).await,
            "openaiImage" => api::openai_image(&door, &t, &mut sink).await,
            "xaiImage" => api::xai_image(&door, &t, &mut sink).await,
            "geminiAny" => api::gemini_any(&door, &t, c["options"]["picture"] == true, &mut sink).await,
            "openrouterText" => api::openrouter_text(&door, &t, &mut sink).await,
            "openrouterImage" => api::openrouter_image(&door, &t, &mut sink).await,
            other => panic!("no such connection: {other}"),
        };
        let what = format!("case {n}, {name}, {}", c["answer"].as_str().unwrap().chars().take(90).collect::<String>());
        assert_eq!(json!(got), c["out"], "{what}");
        assert_eq!(error(result.as_ref().err()), c["error"], "{what}");
        same_request(&shared.lock().unwrap().sent, &c["sent"], &what);
    }
    assert!(cases.len() >= 70, "{}", cases.len());
}

#[tokio::test]
async fn keys_are_checked_in_the_same_way() {
    let g = golden("providers");
    let (shared, door) = server().await;
    for c in g["keys"].as_array().unwrap() {
        *shared.lock().unwrap() = Canned { status: c["status"].as_u64().unwrap() as u16, answer: c["answer"].as_str().unwrap().into(), sent: Value::Null };
        let id = c["id"].as_str().unwrap();
        let r = api::check_key(id, &door).await;
        assert_eq!(error(r.as_ref().err()), c["error"], "{id}");
        assert_eq!(r.ok().map_or(Value::Null, |models| json!({ "models": models })), c["got"], "{id} {}", c["answer"]);
        same_request(&shared.lock().unwrap().sent, &c["sent"], id);
    }
}

#[test]
fn failures_and_streams_are_read_in_the_same_way() {
    let g = golden("wire");
    for c in g["http"].as_array().unwrap() {
        let e = http_error(c["status"].as_u64().unwrap() as u16, c["body"].as_str().unwrap(), "Acme");
        assert_eq!(json!([e.kind.name(), e.message]), json!([c["kind"], c["message"]]), "{} {}", c["status"], c["body"]);
    }
    for c in g["streams"].as_array().unwrap() {
        let (mut reader, mut got) = (EventReader::default(), vec![]);
        c["chunks"].as_array().unwrap().iter().for_each(|x| reader.feed(x.as_str().unwrap().as_bytes(), &mut got));
        reader.end(&mut got);
        let got: Vec<Value> = got.into_iter().map(|e| if e.done { json!({ "event": e.event, "data": e.data, "done": true }) } else { json!({ "event": e.event, "data": e.data }) }).collect();
        assert_eq!(json!(got), c["out"], "{}", c["chunks"]);
    }
}

#[test]
fn an_emoji_that_arrives_in_two_halves_is_whole_again() {
    let (mut reader, mut events) = (EventReader::default(), vec![]);
    reader.feed(b"data: {\"t\":\"a\\ud83c\"}\n\ndata: {\"t\":\"\\udfb8b\"}\n\ndata: {\"t\":\"end\\ud83c\"}\n\n", &mut events);
    let mut halves = Halves::default();
    let mut text: String = events.iter().map(|e| halves.join(e.data["t"].as_str().unwrap().into())).collect();
    text.extend(halves.end());
    assert_eq!(text, "a🎸bend\u{fffd}");
}

#[tokio::test]
async fn no_connection_is_said_plainly_and_without_the_key() {
    let gone = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    let door = Door { key: "very-secret".into(), base: format!("http://{gone}") };
    let e = api::anthropic_text(&door, &Task::default(), &mut |_| {}).await.unwrap_err();
    assert_eq!((e.kind, e.message.as_str()), (Kind::Network, "Could not reach Anthropic. Check your internet connection. (ECONNREFUSED)"));
    let e = api::check_key("gemini", &door).await.unwrap_err();
    assert!(e.kind == Kind::Network && !e.message.contains("secret"));
}
