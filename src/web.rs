//! Web requests to the companies' servers.

use std::error::Error;
use std::io::{self, ErrorKind};
use std::sync::LazyLock;
use std::time::Duration;

use bytes::Bytes;
use reqwest::redirect::Policy;
use reqwest::{Client, Method, Response};

use crate::js;

/// One client for everything, so connections are used again. Built on first use, because it is not needed to open the window.
static CLIENT: LazyLock<Client> = LazyLock::new(|| {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    // Follow a redirect only on the same server: a key must never travel to another one.
    let same_server = Policy::custom(|next| {
        let from = next.previous().last().and_then(|u| u.host_str().map(|h| (u.scheme().to_string(), h.to_string())));
        let to = next.url().host_str().map(|h| (next.url().scheme().to_string(), h.to_string()));
        if next.previous().len() < 10 && from == to { next.follow() } else { next.stop() }
    });
    Client::builder()
        .user_agent(concat!("Strum/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .pool_idle_timeout(Duration::from_secs(90))
        .redirect(same_server)
        .build()
        .expect("the web client can be built")
});

/// Gets the client ready in the background, so the first request does not wait for it.
pub fn warm_up() {
    LazyLock::force(&CLIENT);
}

/// Why a request failed, in a few words for the person.
#[derive(Debug)]
pub struct WebError(pub String);

const TOO_LONG: &str = "It took too long to answer.";

impl From<reqwest::Error> for WebError {
    fn from(e: reqwest::Error) -> Self {
        let mut deepest: &dyn Error = &e;
        while let Some(next) = deepest.source() {
            if let Some(io) = next.downcast_ref::<io::Error>() {
                match io.kind() {
                    ErrorKind::ConnectionRefused => return WebError("ECONNREFUSED".into()),
                    ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted | ErrorKind::BrokenPipe | ErrorKind::UnexpectedEof => return WebError("ECONNRESET".into()),
                    ErrorKind::TimedOut => return WebError("ETIMEDOUT".into()),
                    _ => {}
                }
            }
            if next.to_string().contains("dns error") {
                return WebError("ENOTFOUND".into());
            }
            deepest = next;
        }
        if e.is_timeout() {
            return WebError("ETIMEDOUT".into());
        }
        // The deepest message has no address in it, so it is safe to show and to log.
        WebError(if deepest.source().is_none() && !std::ptr::addr_eq(deepest, &e) { deepest.to_string() } else { e.without_url().to_string() })
    }
}

pub enum Body {
    Json(Vec<u8>),
    Form { edge: String, bytes: Vec<u8> },
}

/// An answer that is still arriving.
pub struct Reply {
    pub status: u16,
    response: Response,
    silence: Duration,
}

/// "silence" is how long nothing may arrive. The clock starts again whenever something does.
pub async fn send(url: &str, headers: &[(&str, String)], body: Option<Body>, silence: Duration) -> Result<Reply, WebError> {
    let mut request = CLIENT.request(if body.is_some() { Method::POST } else { Method::GET }, url);
    for (name, value) in headers {
        request = request.header(*name, value);
    }
    request = match body {
        Some(Body::Json(bytes)) => request.header("content-type", "application/json").body(bytes),
        Some(Body::Form { edge, bytes }) => request.header("content-type", format!("multipart/form-data; boundary={edge}")).body(bytes),
        None => request,
    };
    let response = tokio::time::timeout(silence, request.send()).await.map_err(|_| WebError(TOO_LONG.into()))??;
    Ok(Reply { status: response.status().as_u16(), response, silence })
}

impl Reply {
    pub async fn chunk(&mut self) -> Result<Option<Bytes>, WebError> {
        match tokio::time::timeout(self.silence, self.response.chunk()).await {
            Ok(chunk) => chunk.map_err(|_| WebError("The connection was cut off.".into())),
            Err(_) => Err(WebError(TOO_LONG.into())),
        }
    }
    pub async fn text(mut self) -> Result<String, WebError> {
        let mut all = Vec::with_capacity(self.response.content_length().unwrap_or(0).min(8 << 20) as usize);
        while let Some(c) = self.chunk().await? {
            all.extend_from_slice(&c);
        }
        Ok(js::decode(&all))
    }
}
