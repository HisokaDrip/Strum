//! Direct connections with an API key. Formats follow each company's own published SDK, December 2026.

use std::time::Duration;

use serde_json::{Value, json};

use super::{Answer, File, Kind, ModelError, Out, Sink, TEXT_SILENCE, Task, http_error, json_body, link, open_stream, post_json, read_events, size_of, text_of};
use crate::host::from_base64;
use crate::js::{self, Num, truthy};
use crate::re;
use crate::runstate::Usage;
use crate::web::{self, Body};

/// Where a connection is and what opens it.
#[derive(Clone, Debug)]
pub struct Door {
    pub key: String,
    pub base: String,
}
impl Door {
    fn bearer(&self) -> (&'static str, String) {
        ("authorization", format!("Bearer {}", self.key))
    }
}

/// A count that may be missing.
fn count(v: &Value) -> f64 {
    js::number(v).unwrap_or(0.0)
}
fn usage(input: f64, output: f64, cost: Option<f64>) -> Out {
    Out::Usage(Usage { input: Num(input), output: Num(output), cost: cost.map(Num) })
}
/// xAI counts money in very small pieces.
fn ticks(v: &Value) -> Option<f64> {
    js::number(v).filter(|t| *t != 0.0).map(|t| t / 1e10)
}
fn message(v: &Value) -> String {
    let m = text_of(&v["message"]);
    if m.is_empty() { "error".into() } else { m }
}

/* ---------- Anthropic ---------- */

/// Pictures and PDFs in the form that Claude reads. Claude Code takes the same.
pub fn claude_content(task: &Task) -> Vec<Value> {
    let block = |f: &File| json!({ "type": if f.is_pdf() { "document" } else { "image" }, "source": { "type": "base64", "media_type": f.mime, "data": &*f.base64 } });
    let mut content: Vec<Value> = task.files.iter().filter(|f| f.is_picture() || f.is_pdf()).map(block).collect();
    content.push(json!({ "type": "text", "text": task.prompt }));
    content
}

pub async fn anthropic_text(door: &Door, task: &Task, out: &mut Sink<'_>) -> Answer {
    let mut body = json!({
        "model": task.model, "max_tokens": 64000, "stream": true, "system": task.system,
        "messages": [{ "role": "user", "content": claude_content(task) }], "output_config": { "effort": task.effort.word() },
    });
    if task.tool("web") {
        body["tools"] = json!([{ "type": "web_search_20250305", "name": "web_search", "max_uses": 6 }]);
    }
    let headers = [("x-api-key", door.key.clone()), ("anthropic-version", "2023-06-01".into())];
    let reply = open_stream(&format!("{}/v1/messages", door.base), &headers, json_body(&body), "Anthropic", TEXT_SILENCE).await?;
    let (mut used_in, mut used_out, mut ended) = (0.0, 0.0, String::new());
    read_events(reply, |e| {
        let d = &e.data;
        match d["type"].as_str().unwrap_or_default() {
            "message_start" => {
                let u = &d["message"]["usage"];
                used_in = count(&u["input_tokens"]) + count(&u["cache_read_input_tokens"]) + count(&u["cache_creation_input_tokens"]);
            }
            "content_block_start" => match d["content_block"]["type"].as_str() {
                Some("thinking") => out(Out::Thinking),
                Some("web_search_tool_result") => {
                    let found = d["content_block"]["content"].as_array().into_iter().flatten();
                    found.filter_map(|r| link(&r["url"], &r["title"])).for_each(|l| out(Out::Found(l)));
                }
                _ => {}
            },
            "content_block_delta" => match d["delta"]["type"].as_str() {
                Some("text_delta") => out(Out::Text(text_of(&d["delta"]["text"]))),
                Some("thinking_delta") => out(Out::Thinking),
                Some("citations_delta") => {
                    let c = &d["delta"]["citation"];
                    link(&c["url"], &c["title"]).into_iter().for_each(|l| out(Out::Source(l)));
                }
                _ => {}
            },
            "message_delta" => {
                used_out = js::number(&d["usage"]["output_tokens"]).unwrap_or(used_out);
                if let Some(r) = d["delta"]["stop_reason"].as_str() {
                    ended = r.into();
                }
            }
            "error" => {
                let kind = if d["error"]["type"] == "overloaded_error" { Kind::Busy } else { Kind::Other };
                return Err(ModelError::new(kind, format!("Anthropic: {}", message(&d["error"]))));
            }
            _ => {}
        }
        Ok(true)
    })
    .await?;
    out(usage(used_in, used_out, None));
    match ended.as_str() {
        "refusal" => return Err(ModelError::new(Kind::Refused, "Claude declined this request.")),
        "max_tokens" => out(Out::Note("The answer hit the length limit and may be cut off.".into())),
        _ => {}
    }
    Ok(())
}

/* ---------- OpenAI and xAI share the Responses format ---------- */

async fn responses(door: &Door, who: &str, task: &Task, tools: &[&str], system_as_message: bool, out: &mut Sink<'_>) -> Answer {
    let mut content: Vec<Value> = vec![];
    for f in &task.files {
        if f.is_picture() {
            content.push(json!({ "type": "input_image", "image_url": f.data_url() }));
        } else if f.is_pdf() {
            content.push(json!({ "type": "input_file", "filename": f.name, "file_data": f.data_url() }));
        }
    }
    content.push(json!({ "type": "input_text", "text": task.prompt }));
    let mut input = vec![json!({ "role": "user", "content": content })];
    let mut body = json!({ "model": task.model, "stream": true, "store": false, "reasoning": { "effort": task.effort.word() } });
    if system_as_message {
        input.insert(0, json!({ "role": "system", "content": task.system }));
    } else {
        body["instructions"] = json!(task.system);
    }
    body["input"] = Value::Array(input);
    if !tools.is_empty() {
        body["tools"] = tools.iter().map(|t| json!({ "type": t })).collect();
    }
    let reply = open_stream(&format!("{}/responses", door.base), &[door.bearer()], json_body(&body), who, TEXT_SILENCE).await?;
    read_events(reply, |e| {
        if e.done {
            return Ok(false);
        }
        let d = &e.data;
        match d["type"].as_str().unwrap_or_default() {
            "response.output_text.delta" => out(Out::Text(text_of(&d["delta"]))),
            "response.output_text.annotation.added" => link(&d["annotation"]["url"], &d["annotation"]["title"]).into_iter().for_each(|l| out(Out::Source(l))),
            "response.refusal.done" => {
                let why = format!("{who} declined this request. {}", text_of(&d["refusal"]));
                return Err(ModelError::new(Kind::Refused, js::trim(&why)));
            }
            kind @ ("response.completed" | "response.incomplete" | "response.done") => {
                let u = &d["response"]["usage"];
                if truthy(u) {
                    out(usage(count(&u["input_tokens"]), count(&u["output_tokens"]), ticks(&u["cost_in_usd_ticks"])));
                }
                if kind == "response.incomplete" {
                    out(Out::Note("The answer hit a limit and may be cut off.".into()));
                }
            }
            "response.failed" | "error" => {
                let e = [&d["response"]["error"], &d["error"], d].into_iter().find(|v| truthy(v)).unwrap_or(d);
                let code = text_of(&e["code"]);
                let kind = if re!("rate|limit", "i").test(&code) {
                    Kind::Limit
                } else if re!("server|overload", "i").test(&code) {
                    Kind::Busy
                } else {
                    Kind::Other
                };
                return Err(ModelError::new(kind, format!("{who}: {}", message(e))));
            }
            t if ["response.reasoning", "response.web_search_call", "response.x_search_call"].iter().any(|p| t.starts_with(p)) => out(Out::Thinking),
            _ => {}
        }
        Ok(true)
    })
    .await
}
pub async fn openai_text(door: &Door, task: &Task, out: &mut Sink<'_>) -> Answer {
    let tools: &[&str] = if task.tool("web") { &["web_search"] } else { &[] };
    responses(door, "OpenAI", task, tools, false, out).await
}
pub async fn xai_text(door: &Door, task: &Task, out: &mut Sink<'_>) -> Answer {
    let tools: &[&str] = match (task.tool("x"), task.tool("web")) {
        (true, _) => &["x_search", "web_search"],
        (false, true) => &["web_search"],
        _ => &[],
    };
    responses(door, "xAI", task, tools, true, out).await
}

/* ---------- Pictures from OpenAI and xAI ---------- */

fn picture(base64: &str, said: &Value) -> Out {
    let mime = [("/9j/", "image/jpeg"), ("iVBOR", "image/png"), ("UklGR", "image/webp")].iter().find(|(start, _)| base64.starts_with(start)).map(|(_, m)| *m);
    Out::Picture { base64: base64.into(), mime: Some(mime.or_else(|| said.as_str().filter(|s| !s.is_empty())).unwrap_or("image/png").into()) }
}
/// The first picture in an answer.
fn first_picture<'a>(answer: &'a Value, who: &str) -> Result<(&'a str, &'a Value), ModelError> {
    let d = &answer["data"][0];
    d["b64_json"].as_str().filter(|b| !b.is_empty()).map(|b| (b, d)).ok_or_else(|| ModelError::other(format!("{who} did not return a picture.")))
}

pub async fn openai_image(door: &Door, task: &Task, out: &mut Sink<'_>) -> Answer {
    let pics = task.pictures();
    let (size, quality) = (size_of(&task.shape), task.effort.word());
    let (path, body) = if pics.is_empty() {
        ("generations", json_body(&json!({ "model": task.model, "prompt": task.prompt, "size": size, "quality": quality, "n": 1, "output_format": "png" })))
    } else {
        // The edit address wants a form with real files in it.
        let edge = format!("----strum{}", crate::host::random_id(16));
        let mut form = vec![];
        for (name, value) in [("model", task.model.as_str()), ("prompt", &task.prompt), ("size", size), ("quality", quality), ("output_format", "png")] {
            form.extend_from_slice(format!("--{edge}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
        }
        for f in pics {
            let name = f.name.replace(['"', '\r', '\n'], "");
            form.extend_from_slice(format!("--{edge}\r\nContent-Disposition: form-data; name=\"image[]\"; filename=\"{name}\"\r\nContent-Type: {}\r\n\r\n", f.mime).as_bytes());
            form.extend(from_base64(&f.base64).map_err(ModelError::other)?);
            form.extend_from_slice(b"\r\n");
        }
        form.extend_from_slice(format!("--{edge}--\r\n").as_bytes());
        ("edits", Body::Form { edge, bytes: form })
    };
    let j = post_json(&format!("{}/images/{path}", door.base), &[door.bearer()], body, "OpenAI").await?;
    let (base64, _) = first_picture(&j, "OpenAI")?;
    out(picture(base64, &Value::Null));
    if truthy(&j["usage"]) {
        out(usage(count(&j["usage"]["input_tokens"]), count(&j["usage"]["output_tokens"]), None));
    }
    Ok(())
}

pub async fn xai_image(door: &Door, task: &Task, out: &mut Sink<'_>) -> Answer {
    let pics: Vec<Value> = task.pictures().iter().map(|f| json!({ "url": f.data_url(), "type": "image_url" })).collect();
    let mut body = json!({ "model": task.model, "prompt": task.prompt, "n": 1, "response_format": "b64_json", "aspect_ratio": task.shape });
    let path = if pics.is_empty() { "generations" } else { "edits" };
    match pics.len() {
        0 => {}
        1 => body["image"] = pics[0].clone(),
        _ => body["images"] = Value::Array(pics),
    }
    let j = post_json(&format!("{}/images/{path}", door.base), &[door.bearer()], json_body(&body), "xAI").await?;
    let (base64, d) = first_picture(&j, "xAI")?;
    out(picture(base64, &d["mime_type"]));
    if let Some(cost) = ticks(&j["usage"]["cost_in_usd_ticks"]) {
        out(usage(0.0, 0.0, Some(cost)));
    }
    Ok(())
}

/* ---------- Google ---------- */

pub async fn gemini_any(door: &Door, task: &Task, want_picture: bool, out: &mut Sink<'_>) -> Answer {
    let mut parts: Vec<Value> = task.files.iter().filter(|f| f.is_picture() || f.is_pdf() || f.is_av()).map(|f| json!({ "inlineData": { "mimeType": f.mime, "data": &*f.base64 } })).collect();
    parts.push(json!({ "text": task.prompt }));
    let mut body = json!({ "contents": [{ "role": "user", "parts": parts }] });
    if want_picture {
        let mut image = json!({ "imageSize": if task.effort == super::Effort::Deep { "2K" } else { "1K" } });
        if !matches!(task.shape.as_str(), "" | "auto") {
            image["aspectRatio"] = json!(task.shape);
        }
        body["generationConfig"] = json!({ "responseModalities": ["TEXT", "IMAGE"], "imageConfig": image });
    } else {
        if !task.system.is_empty() {
            body["systemInstruction"] = json!({ "parts": [{ "text": task.system }] });
        }
        body["generationConfig"] = json!({ "thinkingConfig": { "thinkingLevel": task.effort.word() } });
    }
    if task.tool("web") {
        body["tools"] = json!([{ "googleSearch": {} }]);
    }
    let url = format!("{}/models/{}:streamGenerateContent?alt=sse", door.base, encode(&task.model));
    let reply = open_stream(&url, &[("x-goog-api-key", door.key.clone())], json_body(&body), "Google", super::PICTURE_SILENCE).await?;
    let (mut used, mut got, mut why) = (None, false, String::new());
    read_events(reply, |e| {
        let d = &e.data;
        if truthy(&d["error"]) {
            let kind = if d["error"]["code"] == 429 { Kind::Limit } else { Kind::Other };
            return Err(ModelError::new(kind, format!("Google: {}", message(&d["error"]))));
        }
        let blocked = text_of(&d["promptFeedback"]["blockReason"]);
        if !blocked.is_empty() {
            return Err(ModelError::new(Kind::Refused, format!("Google declined this request ({blocked}).")));
        }
        let c = &d["candidates"][0];
        for p in c["content"]["parts"].as_array().into_iter().flatten() {
            if truthy(&p["thought"]) {
                out(Out::Thinking);
            } else if let Some(data) = p["inlineData"]["data"].as_str().filter(|s| !s.is_empty()) {
                got = true;
                out(Out::Picture { base64: data.into(), mime: Some(p["inlineData"]["mimeType"].as_str().unwrap_or("image/png").into()) });
            } else if let Some(text) = p["text"].as_str().filter(|t| !t.is_empty() && !want_picture) {
                out(Out::Text(text.into()));
            }
        }
        let pages = c["groundingMetadata"]["groundingChunks"].as_array().into_iter().flatten();
        pages.filter_map(|g| link(&g["web"]["uri"], &g["web"]["title"])).for_each(|l| out(Out::Source(l)));
        if let Some(r) = c["finishReason"].as_str().filter(|r| !r.is_empty()) {
            why = r.into();
        }
        let u = &d["usageMetadata"];
        if truthy(u) {
            used = Some(usage(count(&u["promptTokenCount"]), count(&u["candidatesTokenCount"]) + count(&u["thoughtsTokenCount"]), None));
        }
        Ok(true)
    })
    .await?;
    used.into_iter().for_each(&mut *out);
    if want_picture && !got {
        let kind = if re!("SAFETY|PROHIBITED|BLOCK|RECITATION").test(&why) { Kind::Refused } else { Kind::Other };
        let because = if why.is_empty() { String::new() } else { format!(" ({})", why.to_lowercase().replace('_', " ")) };
        return Err(ModelError::new(kind, format!("Google did not return a picture{because}.")));
    }
    if !want_picture && re!("SAFETY|PROHIBITED|BLOCKLIST").test(&why) {
        return Err(ModelError::new(Kind::Refused, "Google stopped this answer for safety reasons."));
    }
    if why == "MAX_TOKENS" {
        out(Out::Note("The answer hit the length limit and may be cut off.".into()));
    }
    Ok(())
}

/// encodeURIComponent
pub fn encode(s: &str) -> String {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b);
    s.bytes().map(|b| if plain(b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

/* ---------- OpenRouter: every model through one key ---------- */

pub async fn openrouter_text(door: &Door, task: &Task, out: &mut Sink<'_>) -> Answer {
    let block =
        |f: &File| if f.is_pdf() { json!({ "type": "file", "file": { "filename": f.name, "file_data": f.data_url() } }) } else { json!({ "type": "image_url", "image_url": { "url": f.data_url() } }) };
    let mut content: Vec<Value> = task.files.iter().filter(|f| f.is_picture() || f.is_pdf()).map(block).collect();
    content.push(json!({ "type": "text", "text": task.prompt }));
    let mut body = json!({
        "model": task.model, "stream": true, "messages": [{ "role": "system", "content": task.system }, { "role": "user", "content": content }],
        "reasoning": { "effort": task.effort.word() }, "usage": { "include": true },
    });
    if !task.tools.is_empty() {
        body["plugins"] = json!([{ "id": "web" }]);
    }
    let reply = open_stream(&format!("{}/chat/completions", door.base), &[door.bearer(), ("x-title", "Strum".into())], json_body(&body), "OpenRouter", TEXT_SILENCE).await?;
    read_events(reply, |e| {
        if e.done {
            return Ok(false);
        }
        let d = &e.data;
        if truthy(&d["error"]) {
            let kind = if d["error"]["code"] == 429 { Kind::Limit } else { Kind::Other };
            return Err(ModelError::new(kind, format!("OpenRouter: {}", message(&d["error"]))));
        }
        let x = &d["choices"][0]["delta"];
        if let Some(text) = x["content"].as_str().filter(|t| !t.is_empty()) {
            out(Out::Text(text.into()));
        } else if truthy(&x["reasoning"]) || truthy(&x["reasoning_details"]) {
            out(Out::Thinking);
        }
        let pages = x["annotations"].as_array().into_iter().flatten();
        pages.filter_map(|a| link(&a["url_citation"]["url"], &a["url_citation"]["title"])).for_each(|l| out(Out::Source(l)));
        let u = &d["usage"];
        if truthy(u) {
            out(usage(count(&u["prompt_tokens"]), count(&u["completion_tokens"]), u["cost"].as_f64()));
        }
        Ok(true)
    })
    .await
}

pub async fn openrouter_image(door: &Door, task: &Task, out: &mut Sink<'_>) -> Answer {
    let pics: Vec<Value> = task.pictures().iter().map(|f| json!({ "type": "image_url", "image_url": { "url": f.data_url() } })).collect();
    let mut body = json!({ "model": task.model, "prompt": task.prompt, "n": 1 });
    if task.shape != "auto" {
        body["aspect_ratio"] = json!(task.shape);
    }
    if !pics.is_empty() {
        body["input_references"] = Value::Array(pics);
    }
    let j = post_json(&format!("{}/images", door.base), &[door.bearer(), ("x-title", "Strum".into())], json_body(&body), "OpenRouter").await?;
    let (base64, d) = first_picture(&j, "OpenRouter")?;
    out(picture(base64, &d["media_type"]));
    let u = &j["usage"];
    if truthy(u) {
        out(usage(count(&u["prompt_tokens"]), count(&u["completion_tokens"]), u["cost"].as_f64()));
    }
    Ok(())
}

/* ---------- Is this key good? ---------- */

/// The models that the key can use, when the company lists them.
pub async fn check_key(id: &str, door: &Door) -> Result<Option<Vec<String>>, ModelError> {
    let (path, header, who) = match id {
        "anthropic" => ("/v1/models?limit=100", ("x-api-key", door.key.clone()), "Anthropic"),
        "openai" => ("/models", door.bearer(), "OpenAI"),
        "gemini" => ("/models?pageSize=1000", ("x-goog-api-key", door.key.clone()), "Google"),
        "xai" => ("/models", door.bearer(), "xAI"),
        _ => ("/key", door.bearer(), "OpenRouter"),
    };
    let mut headers = vec![header];
    if id == "anthropic" {
        headers.push(("anthropic-version", "2023-06-01".into()));
    }
    let reply = web::send(&format!("{}{path}", door.base), &headers, None, Duration::from_secs(20)).await;
    let reply = reply.map_err(|e| ModelError::new(Kind::Network, format!("Could not reach the server. Check your internet connection. ({})", e.0)))?;
    let status = reply.status;
    let body = reply.text().await?;
    if status != 200 {
        return Err(http_error(status, &body, who));
    }
    // A good status is enough, even when the list cannot be read.
    let j: Value = js::parse_json(&body).unwrap_or_default();
    let Some(list) = [&j["data"], &j["models"]].into_iter().find(|v| truthy(v)) else { return Ok((id != "openrouter").then(Vec::new)) };
    let name = |x: &Value| {
        let n = [&x["id"], &x["name"]].into_iter().find(|v| truthy(v)).map(js::string).unwrap_or_default();
        n.strip_prefix("models/").unwrap_or(&n).to_string()
    };
    Ok(list.as_array().filter(|_| id != "openrouter").map(|a| a.iter().map(name).filter(|n| !n.is_empty()).collect()))
}
