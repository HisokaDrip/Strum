//! Starts Strum and opens its window. Options: --port 4747, --no-open, --quit
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use strum::host::{Env, Host};
use strum::server::Server;
use strum::{log, window};
use tokio::net::TcpListener;

const PORT: u16 = 4747;
const IDLE: Duration = Duration::from_secs(10 * 60);

/// ~/.strum/running.json says where the running copy is.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
struct Note {
    pid: u32,
    url: String,
    dir: String,
    version: String,
}
impl Note {
    fn port(&self) -> Option<u16> {
        self.url.strip_prefix("http://127.0.0.1:")?.split('/').next()?.parse().ok()
    }
    /// Does it answer, and does it know this secret? Then it really is Strum.
    fn is_alive(&self) -> bool {
        let ask = || {
            let (port, path) = (self.port()?, self.url.split_once("/?").map(|(_, q)| format!("/?{q}"))?);
            let wait = Duration::from_millis(1500);
            let mut io = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), wait).ok()?;
            io.set_read_timeout(Some(wait)).ok()?;
            io.write_all(format!("GET {path} HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nconnection: close\r\n\r\n").as_bytes()).ok()?;
            let mut start = [0; 12];
            io.read_exact(&mut start).ok()?;
            Some(start.ends_with(b" 302"))
        };
        ask().unwrap_or(false)
    }
}
fn running(host: &Host) -> Option<Note> {
    host.load::<Note>("running").filter(Note::is_alive)
}

struct Options {
    port: Option<u16>,
    open: bool,
    quit: bool,
}
impl Options {
    fn new(args: &[String]) -> Self {
        let has = |name: &str| args.iter().any(|a| a == name);
        let after = args.iter().position(|a| a == "--port").and_then(|i| args.get(i + 1));
        Options { port: after.and_then(|p| p.parse().ok()).filter(|p| *p != 0), open: !has("--no-open"), quit: has("--quit") }
    }
}

/// Prints for someone who started Strum in a terminal. Without a terminal nothing happens.
fn say(text: &str) {
    let _ = writeln!(std::io::stdout(), "{text}");
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let options = Options::new(&args);
    if !args.is_empty() {
        window::use_console();
    }
    let home = std::env::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let host = Host::new(home, Env::of_this_process());
    let log_file = host.data_dir.join("log.txt");
    log::open(log_file.clone());
    let cores = std::thread::available_parallelism().map_or(2, usize::from);
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(cores.clamp(2, 4)).enable_all().build();
    let end = runtime.map_err(|e| e.to_string()).and_then(|r| r.block_on(start(&options, host)));
    if let Err(e) = end {
        log::error(&format!("Strum could not start: {e}"));
        if options.open {
            window::tell(&format!("Strum could not start.\n\n{e}\n\nMore is in {}", log_file.display()));
        }
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

async fn start(options: &Options, host: Host) -> Result<(), String> {
    let program = std::env::current_exe().map_err(|e| e.to_string())?;
    let mine = Note { pid: std::process::id(), dir: program.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(), version: env!("CARGO_PKG_VERSION").into(), ..Note::default() };
    let old = running(&host);
    if options.quit {
        let ended = old.is_some_and(|o| window::end(o.pid));
        say(if ended { "Strum has stopped." } else { "Strum was not running." });
        return Ok(());
    }
    let show = |url: &str| if options.open { window::open(&host.env, url).map_err(|e| format!("No browser could be opened: {e}")) } else { Ok(()) };
    match old {
        // A newer copy takes over from an older one that is still running in the background.
        Some(o) if (&o.dir, &o.version) != (&mine.dir, &mine.version) => {
            window::end(o.pid);
        }
        Some(o) if options.port.is_none() => {
            say("Strum is already running. Opening its window.");
            return show(&o.url);
        }
        _ => {}
    }

    let at = |port| TcpListener::bind((Ipv4Addr::LOCALHOST, port));
    let listener = match at(options.port.unwrap_or(PORT)).await {
        Err(e) if matches!(e.kind(), ErrorKind::AddrInUse | ErrorKind::PermissionDenied) => {
            // Two quick double-clicks start two copies at the same moment. The second one opens the window of the first.
            for _ in 0..3 {
                if options.port.is_none()
                    && let Some(o) = running(&host).filter(|o| o.dir == mine.dir)
                {
                    return show(&o.url);
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            at(0).await
        }
        other => other,
    };
    let server = Server::start(listener.map_err(|e| format!("No address was free: {e}"))?, host).map_err(|e| e.to_string())?;
    let host = server.engine.host.clone();
    if let Err(e) = host.save("running", &Note { url: server.url.clone(), ..mine }) {
        log::error(&format!("running.json could not be written: {e}"));
    }
    say(&format!("Strum is running.\n\n  {}\n\nTo stop it: strum --quit", server.url));
    if options.open {
        window::leave_console();
        window::open(&host.env, &server.url).map_err(|e| format!("No browser could be opened: {e}"))?;
        server.idle(IDLE).await;
    } else {
        let _ = tokio::signal::ctrl_c().await;
    }
    server.close().await;
    host.forget("running").map_err(|e| e.to_string())
}
