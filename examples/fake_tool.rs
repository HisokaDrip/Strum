//! Stands in for claude, codex, grok and agy in the tests. It writes down how it was started and prints
//! the lines that the test wants. It is not part of the app.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{env, fs, process, thread};

use serde_json::{Map, Value, json};
use strum::host::{from_base64, to_base64};

/// Shows that it is alive, until it is ended from outside.
fn beat(file: &Path) -> ! {
    loop {
        let _ = fs::OpenOptions::new().create(true).append(true).open(file).and_then(|mut f| f.write_all(b"."));
        thread::sleep(Duration::from_millis(20));
    }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == "--beat") {
        beat(Path::new(&args[1]));
    }
    let desk = PathBuf::from(env::var_os("STRUM_FAKE").expect("STRUM_FAKE names the folder for notes"));
    let plan: Value = serde_json::from_slice(&fs::read(desk.join("answer.json")).unwrap()).unwrap();
    let here = env::current_dir().unwrap();

    if plan["child"] == true {
        // A child of its own that keeps the pipes open, as a tool with helpers would. The test ends it.
        #[allow(clippy::zombie_processes)]
        process::Command::new(env::current_exe().unwrap()).arg("--beat").arg(desk.join("child.txt")).spawn().unwrap();
    }
    let mut stdin = vec![];
    if plan["deaf"] != true {
        std::io::stdin().read_to_end(&mut stdin).unwrap();
    }
    let files: Map<String, Value> = if plan["leave"].is_object() || plan["look"] == true { read_folder(&here) } else { Map::new() };
    let names: Vec<String> = env::vars_os().map(|(k, _)| k.to_string_lossy().to_uppercase()).collect();
    let call = json!({ "args": args, "stdin": String::from_utf8_lossy(&stdin), "cwd": here, "files": files, "env": names, "window": has_window() });
    fs::write(desk.join("call.json"), call.to_string()).unwrap();

    for (name, bytes) in plan["leave"].as_object().into_iter().flatten() {
        let to = here.join(name);
        fs::create_dir_all(to.parent().unwrap()).unwrap();
        fs::write(to, from_base64(bytes.as_str().unwrap()).unwrap()).unwrap();
        thread::sleep(Duration::from_millis(5));
    }
    let mut out = std::io::stdout().lock();
    for line in plan["lines"].as_array().into_iter().flatten() {
        writeln!(out, "{}", line.as_str().unwrap()).unwrap();
        out.flush().unwrap();
    }
    eprint!("{}", plan["stderr"].as_str().unwrap_or_default());
    if plan["hang"] == true {
        beat(&desk.join("self.txt"));
    }
    process::exit(plan["code"].as_i64().unwrap_or(0) as i32);
}

fn read_folder(here: &Path) -> Map<String, Value> {
    fs::read_dir(here).unwrap().flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), json!(to_base64(&fs::read(e.path()).unwrap())))).collect()
}

#[cfg(windows)]
fn has_window() -> bool {
    // SAFETY: takes nothing and only answers a question.
    !unsafe { windows_sys::Win32::System::Console::GetConsoleWindow() }.is_null()
}
#[cfg(not(windows))]
fn has_window() -> bool {
    false
}
