//! The web server, compared with 133 recorded answers of the JavaScript one (test/golden/server.json),
//! the tests of test/server.test.mjs, and a few new ones.

mod common;

use std::time::Duration;

use common::{Mock, TempDir, compare, is_a_tie, plain};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use strum::host::{Env, Host};
use strum::re;
use strum::server::Server;
use strum::web;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

const BIG: &str = "Fix my countdown script, paint a poster for it, and write the invite message. Put it all on one page.";

struct Up {
    server: Server,
    cookie: String,
    _mock: Mock,
    root: TempDir,
}
struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}
impl Reply {
    fn header(&self, name: &str) -> &str {
        self.headers.iter().find(|(k, _)| k == name).map_or("", |(_, v)| v)
    }
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap()
    }
}

async fn up() -> Up {
    let (mock, root) = (Mock::start(0), TempDir::new());
    let mut env = mock.env.clone();
    env.push(("PATH".into(), "/nowhere".into()));
    env.push(("STRUM_SCORES".into(), mock.base.clone()));
    env.extend(["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"].map(|k| (k.into(), "good".into())));
    let host = Host::new(root.path().to_path_buf(), Env::from_pairs(env));
    host.save("settings", &json!({ "autoRank": false, "describe": false })).unwrap();
    let server = Server::start(TcpListener::bind("127.0.0.1:0").await.unwrap(), host).unwrap();
    server.engine.checked().await;
    let cookie = format!("strum_{}={}", server.port, server.url.split("t=").nth(1).unwrap());
    Up { server, cookie, _mock: mock, root }
}
/// Sends exactly this address and these headers, without the tidying that a real client does.
async fn raw(port: u16, method: &str, path: &str, headers: &[(String, String)], body: &[u8]) -> Reply {
    let mut io = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let mut head = format!("{method} {path} HTTP/1.1\r\nconnection: close\r\n");
    headers.iter().for_each(|(k, v)| head += &format!("{k}: {v}\r\n"));
    if !body.is_empty() || method == "POST" {
        head += &format!("content-length: {}\r\n", body.len());
    }
    io.write_all(format!("{head}\r\n").as_bytes()).await.unwrap();
    io.write_all(body).await.unwrap();
    let mut all = vec![];
    io.read_to_end(&mut all).await.unwrap();
    let end = all.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = String::from_utf8(all[..end].to_vec()).unwrap();
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap().split(' ').nth(1).unwrap().parse().unwrap();
    let headers = lines.map(|l| l.split_once(": ").unwrap()).map(|(k, v)| (k.to_ascii_lowercase(), v.to_string())).collect();
    Reply { status, headers, body: all[end + 4..].to_vec() }
}
impl Up {
    async fn call(&self, method: &str, path: &str, more: &[(&str, &str)], body: &[u8]) -> Reply {
        let mut headers = vec![("host".to_string(), format!("127.0.0.1:{}", self.server.port)), ("cookie".into(), self.cookie.clone())];
        for (k, v) in more {
            headers.retain(|(name, _)| name != k);
            headers.push((k.to_string(), v.to_string()));
        }
        headers.retain(|(_, v)| !v.is_empty());
        raw(self.server.port, method, path, &headers, body).await
    }
    async fn get(&self, path: &str) -> Reply {
        self.call("GET", path, &[], b"").await
    }
    async fn post(&self, path: &str, body: Value) -> Reply {
        self.call("POST", path, &[("content-type", "application/json")], body.to_string().as_bytes()).await
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn every_recorded_answer_is_the_same() {
    let golden: Value = serde_json::from_str(include_str!("../test/golden/server.json")).unwrap();
    let u = up().await;
    let started = u.post("/api/run", golden["start"].clone()).await.json();
    let text = |k: &str| started[k].as_str().unwrap().to_string();
    let (id, run, port) = (text("sessionId"), text("runId"), u.server.port.to_string());
    u.server.engine.wait(&run).await;
    let known = [
        ("PASS", text("preview").split('/').nth(2).unwrap().to_string()),
        ("PORT", port.clone()),
        ("HOST", format!("127.0.0.1:{port}")),
        ("TOKEN", u.cookie.split_once('=').unwrap().1.to_string()),
        ("RUN", run.clone()),
        ("ID", id),
    ];
    // In one go, because a random secret can contain the letters "ID" too.
    let fill = |t: &str| re!(r"(PASS|PORT|HOST|TOKEN|RUN|ID)").replace_with(t, |_, name| known.iter().find(|k| k.0 == name).unwrap().1.clone());
    let out = u.root.path().join("Strum").to_string_lossy().into_owned();
    // The folder of a conversation ends with three letters of its random name.
    let ending = |t: &str| re!(r"^(OUT.*) \w{3}$").replace_all(t, "$1 END");
    let unfill = |t: &str| ending(&known.iter().fold(t.replace(&out, "OUT"), |t, (name, v)| t.replace(v.as_str(), name)));
    let made = u.get(&fill("/api/session?id=ID")).await.json()["runs"][0].take();
    let mut wrong = vec![];
    for a in golden["answers"].as_array().unwrap() {
        let r = &a["request"];
        let (method, path) = (r["method"].as_str().unwrap(), r["path"].as_str().unwrap());
        let mut headers = vec![("host".to_string(), known[2].1.clone())];
        if r["cookie"] != false {
            headers.push(("cookie".into(), u.cookie.clone()));
        }
        for (k, v) in r["headers"].as_object().unwrap() {
            headers.retain(|(name, _)| name != k);
            headers.push((k.clone(), fill(v.as_str().unwrap())));
        }
        let got = raw(u.server.port, method, &fill(path), &headers, fill(r["body"].as_str().unwrap_or_default()).as_bytes()).await;
        if path == "/api/redo" && got.status == 200 {
            u.server.engine.wait(&run).await;
        }
        let mut answer = json!({ "request": r, "status": got.status, "headers": {} });
        for k in
            ["content-type", "x-content-type-options", "referrer-policy", "content-security-policy", "cache-control", "access-control-allow-origin", "content-disposition", "location", "set-cookie"]
        {
            if !got.header(k).is_empty() {
                answer["headers"][k] = json!(unfill(got.header(k)));
            }
        }
        let mut want = a.clone();
        if got.status == 302 {
            // New: the redirect that carries the secret has the two safety headers of all other answers.
            want["headers"]["x-content-type-options"] = json!("nosniff");
            want["headers"]["referrer-policy"] = json!("no-referrer");
        }
        if a["json"].is_null() {
            answer["size"] = json!(got.body.len());
            answer["sha256"] = json!(Sha256::digest(&got.body).iter().map(|b| format!("{b:02x}")).collect::<String>());
        } else {
            want["json"] = plain(&a["json"], &ending);
            answer["json"] = plain(&got.json(), &unfill);
            // Here the JavaScript version showed an error of its own code.
            if want["json"]["error"].as_str().is_some_and(|e| e.starts_with("Cannot set properties")) {
                want["json"]["error"] = json!("Unknown connection.");
            }
        }
        compare(&format!("{method} {path} {} {}", r["headers"], r["body"]), &want, &answer, &mut wrong);
    }
    wrong.retain(|d| !is_a_tie(d, &made));
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_window_with_the_secret_gets_in() {
    let u = up().await;
    let first = u.call("GET", u.server.url.split_once(&u.server.port.to_string()).unwrap().1, &[("cookie", "")], b"").await;
    assert_eq!((first.status, first.header("location")), (302, "/"));
    assert!(first.header("set-cookie").contains("HttpOnly; SameSite=Strict"));
    for (status, why, headers) in [
        (403, "no cookie", ("cookie", "")),
        (403, "another website", ("origin", "https://evil.example")),
        (403, "a page on another site", ("sec-fetch-site", "cross-site")),
        (403, "another program on this computer", ("origin", "http://127.0.0.1:1")),
        (421, "a different host name", ("host", "evil.example")),
        (421, "no host name", ("host", "")),
        (200, "our own page", ("sec-fetch-site", "same-origin")),
    ] {
        assert_eq!(u.call("GET", "/api/state", &[headers], b"").await.status, status, "{why}");
    }
    assert_eq!(u.call("GET", "/?t=wrong", &[("cookie", "")], b"").await.status, 403, "wrong secret");
    assert_eq!(u.call("POST", "/api/run", &[("content-type", "text/plain")], b"{}").await.status, 415);
    // Only this computer can reach it.
    assert!(u.server.url.starts_with("http://127.0.0.1:"));
}

#[tokio::test(flavor = "multi_thread")]
async fn files_outside_the_app_are_not_served() {
    let u = up().await;
    for p in [
        "/../package.json",
        "/%2e%2e/package.json",
        "/..%2f..%2fetc/passwd",
        "/engine/../../server/server.mjs",
        "/..%5c..%5cCargo.toml",
        "/ui/..%2f..%2fCargo.toml",
        "/C:%5cWindows%5cwin.ini",
        "/engine/engine.js",
        "/engine/providers/api.js",
    ] {
        assert_eq!(u.get(p).await.status, 404, "{p}");
    }
    assert_eq!(u.get("/%ff").await.status, 400);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_streams_to_the_screen_and_opens_in_a_sealed_preview() {
    let u = up().await;
    let base = format!("http://127.0.0.1:{}", u.server.port);
    let mut events = web::send(&format!("{base}/api/events"), &[("cookie", u.cookie.clone())], None, Duration::from_secs(20)).await.unwrap();
    let r = u.post("/api/run", json!({ "prompt": BIG })).await.json();
    let (id, preview) = (r["sessionId"].as_str().unwrap(), r["preview"].as_str().unwrap());
    let (mut text, mut seen): (String, Vec<Value>) = (String::new(), vec![]);
    while !seen.iter().any(|e| e["e"]["k"] == "status" && e["e"]["status"] == "done") {
        text += &String::from_utf8_lossy(&events.chunk().await.unwrap().expect("the stream stays open"));
        while let Some((line, rest)) = text.split_once("\n\n") {
            seen.extend(line.strip_prefix("data: ").map(|l| serde_json::from_str(l).unwrap()));
            text = rest.to_string();
        }
    }
    assert_eq!(seen[0]["t"], "state", "the state comes first");
    assert!(seen.iter().any(|e| e["t"] == "run"));
    assert!(seen.iter().filter(|e| e["e"]["k"] == "text").count() >= 3);
    assert!(!json!(seen).to_string().contains("\"key\":"));

    let sealed = u.call("GET", &format!("{preview}index.html"), &[("cookie", "")], b"").await;
    let rules = sealed.header("content-security-policy");
    assert!(sealed.status == 200 && rules.starts_with("sandbox allow-scripts") && !rules.contains("same-origin"));
    assert_eq!(u.get(&format!("{preview}poster.png")).await.header("content-type"), "image/png");
    assert_eq!(u.get(&format!("/preview/{}/{id}/index.html", "x".repeat(32))).await.status, 404);
    assert_eq!(u.call("GET", &format!("/files/{id}/index.html"), &[("cookie", "")], b"").await.status, 403);
    assert!(u.get(&format!("/files/{id}/index.html")).await.header("content-type").starts_with("text/plain"), "never run outside the preview");

    // The pass of one conversation does not open another one.
    let other = u.post("/api/run", json!({ "prompt": BIG })).await.json();
    u.server.engine.wait(other["runId"].as_str().unwrap()).await;
    let pass = preview.split('/').nth(2).unwrap();
    assert_eq!(u.get(&format!("/preview/{pass}/{}/index.html", other["sessionId"].as_str().unwrap())).await.status, 404);

    assert_eq!(u.get(&format!("/api/session?id={id}")).await.json()["runs"][0]["status"], "done");
    assert_eq!(u.post("/api/remove", json!({ "id": id })).await.status, 200);
    assert_eq!(u.get(&format!("/api/session?id={id}")).await.status, 400, "a deleted conversation stays deleted");
    assert_eq!(u.get(&format!("{preview}index.html")).await.status, 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn odd_requests_get_a_clear_answer() {
    let u = up().await;
    let big = u.call("POST", "/api/run", &[("content-type", "application/json")], &vec![b' '; 91 * 1024 * 1024]).await;
    assert_eq!((big.status, big.json()["error"].as_str().unwrap().contains("too big")), (413, true));
    for body in ["{", "[1]", "null", "{\"attachments\":5}", "{\"prompt\":\"x\",\"attachments\":[{\"base64\":\"***\"}]}"] {
        let r = u.call("POST", "/api/run", &[("content-type", "application/json")], body.as_bytes()).await;
        assert_eq!(r.status, 400, "{body}");
        assert!(r.json()["error"].is_string());
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn it_ends_by_itself_only_when_nobody_looks() {
    let u = up().await;
    let base = format!("http://127.0.0.1:{}/api/events", u.server.port);
    let mut open = web::send(&base, &[("cookie", u.cookie.clone())], None, Duration::from_secs(20)).await.unwrap();
    assert!(open.chunk().await.unwrap().is_some());
    let soon = Duration::from_millis(150);
    assert!(timeout(soon * 4, u.server.idle(soon)).await.is_err(), "a window is open");
    drop(open);
    timeout(Duration::from_secs(5), u.server.idle(soon)).await.expect("the window is closed");
    // Closing ends open streams instead of waiting for them.
    let mut open = web::send(&base, &[("cookie", u.cookie.clone())], None, Duration::from_secs(20)).await.unwrap();
    assert!(open.chunk().await.unwrap().is_some());
    let port = u.server.port;
    timeout(Duration::from_secs(3), u.server.close()).await.expect("it closes at once");
    while let Ok(Some(_)) = open.chunk().await {}
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
}

#[test]
fn the_page_asks_only_for_files_that_are_there() {
    let page = include_str!("../app/index.html");
    for file in re!(r#"(?:href|src)="([^"]+)""#).group_all(page, 1) {
        let path = file.split('?').next().unwrap();
        assert!(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("app").join(path).is_file(), "{file}");
    }
}

/// Browsers remember an icon by its address, for days. With the old address, the taskbar keeps showing the old icon.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_icon_gets_a_new_address() {
    let u = up().await;
    let page = String::from_utf8(u.get("/").await.body).unwrap();
    let address = re!(r#"rel="icon" href="([^"]+)""#).group(&page, 1).unwrap();
    let icon = u.get(&format!("/{address}")).await;
    assert_eq!((icon.status, icon.header("content-type")), (200, "image/x-icon"));
    let mark: String = Sha256::digest(&icon.body).iter().take(4).map(|b| format!("{b:02x}")).collect();
    assert_eq!(address, format!("icon.ico?{mark}"), "app/icon.ico is new, so app/index.html needs this address");
}
