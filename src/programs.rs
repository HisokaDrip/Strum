//! Starting other programs: without a window, without the keys they must not see, and always stopped
//! together with everything that they started themselves.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::time::timeout;

use crate::host::{Env, random_id};
use crate::js;

/// Finds a company's tool. A real .exe goes before a .cmd script, wherever the two are.
pub fn find(env: &Env, home: &Path, tool: &str) -> Option<PathBuf> {
    let mut folders: Vec<PathBuf> = env.get("PATH").map(|p| std::env::split_paths(&p).filter(|d| d.is_absolute()).collect()).unwrap_or_default();
    // Where the installers put them, which is often missing from PATH until the next sign-in.
    folders.extend([home.join(".local/bin"), home.join(format!(".{tool}")).join("bin")]);
    folders.extend(env.get("APPDATA").map(|d| Path::new(&d).join("npm")));
    folders.extend(env.get("LOCALAPPDATA").into_iter().flat_map(|d| [Path::new(&d).join("Programs").join(tool), Path::new(&d).join(tool).join("bin")]));
    let with = |endings: &[&str]| folders.iter().flat_map(|f| endings.iter().map(move |e| f.join(format!("{tool}{e}")))).find(|p| p.is_file());
    if cfg!(windows) { with(&[".exe"]).or_else(|| with(&[".cmd", ".bat"])) } else { with(&[""]) }
}

pub struct Start<'a> {
    pub program: &'a Path,
    pub args: &'a [String],
    pub folder: &'a Path,
    pub stdin: &'a [u8],
    /// Environment variables that the program must not get.
    pub without: &'a [&'a str],
}
pub struct End {
    pub code: i32,
    /// The last part of what it wrote as errors.
    pub stderr: String,
}

const KEEP: usize = 8000;

/// Runs a program to its end and hands over every line as it is printed.
/// Dropping this future ends the program and everything it started.
pub async fn run(env: &Env, start: Start<'_>, mut on_line: impl FnMut(&str)) -> io::Result<End> {
    let mut command = Command::new(start.program);
    command.args(start.args).current_dir(start.folder).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let allowed = env.0.iter().filter(|(name, _)| !start.without.iter().any(|w| Env::same_name(name, w)));
    command.env_clear().envs(allowed.map(|(k, v)| (k, v))).env("NO_COLOR", "1");
    let (mut child, tree) = tree::spawn(&mut command)?;

    let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let feed = async {
        if let Some(mut pipe) = stdin {
            // A program that stops reading early is not a problem.
            let _ = pipe.write_all(start.stdin).await;
            let _ = pipe.shutdown().await;
        }
    };
    let errors = async {
        let mut kept = vec![];
        if let Some(mut pipe) = stderr {
            let mut piece = [0; 4096];
            while let Ok(n @ 1..) = pipe.read(&mut piece).await {
                kept.extend_from_slice(&piece[..n]);
                if kept.len() > KEEP * 8 {
                    kept.drain(..kept.len() - KEEP * 4);
                }
            }
        }
        kept
    };
    let lines = async {
        if let Some(pipe) = stdout {
            let (mut pipe, mut line) = (BufReader::with_capacity(1 << 16, pipe), vec![]);
            while let Ok(1..) = pipe.read_until(b'\n', &mut line).await {
                let text = js::decode(line.strip_suffix(b"\n").map_or(&line[..], |l| l.strip_suffix(b"\r").unwrap_or(l)));
                if !text.is_empty() {
                    on_line(&text);
                }
                line.clear();
            }
        }
    };
    let mut kept = vec![];
    let status = {
        let work = async {
            let (_, all, ()) = tokio::join!(feed, errors, lines);
            kept = all;
        };
        tokio::pin!(work);
        tokio::select! {
            () = &mut work => timeout(Duration::from_secs(5), child.wait()).await.unwrap_or_else(|_| Err(io::Error::other("It did not close."))),
            status = child.wait() => {
                // Something that it left behind may still hold the pipes open. Take what is there and move on.
                let _ = timeout(Duration::from_secs(2), &mut work).await;
                status
            }
        }
    };
    drop(tree);
    Ok(End { code: status.ok().and_then(|s| s.code()).unwrap_or(-1), stderr: js::last(&js::decode(&kept), KEEP) })
}

/// A program and all of its children, held together by a Windows Job Object.
#[cfg(windows)]
mod tree {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::{io, mem, ptr};

    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
        TerminateJobObject,
    };
    use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED, OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

    use super::{Child, Command};

    pub struct Tree(OwnedHandle);
    impl Drop for Tree {
        fn drop(&mut self) {
            // SAFETY: the handle is a job object that this value owns.
            unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
        }
    }

    fn check(ok: i32) -> io::Result<()> {
        if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
    }

    /// Starts the program asleep, puts it in the job, and only then wakes it. Nothing that it starts can slip away.
    pub fn spawn(command: &mut Command) -> io::Result<(Child, Tree)> {
        // SAFETY: no pointers are kept; a new job object is owned by the Tree from here on.
        let tree = unsafe {
            let job = CreateJobObjectW(ptr::null(), ptr::null());
            if job.is_null() {
                return Err(io::Error::last_os_error());
            }
            Tree(OwnedHandle::from_raw_handle(job))
        };
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the pointer and the size describe "limits", which outlives the call.
        check(unsafe { SetInformationJobObject(tree.0.as_raw_handle(), JobObjectExtendedLimitInformation, ptr::from_ref(&limits).cast(), size_of_val(&limits) as u32) })?;
        let child = command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED).spawn()?;
        // On an error below, the child is dropped, and that ends it.
        let (handle, id) = child.raw_handle().zip(child.id()).ok_or_else(|| io::Error::other("The program ended at once."))?;
        // SAFETY: both handles are open.
        check(unsafe { AssignProcessToJobObject(tree.0.as_raw_handle(), handle) })?;
        wake(id)?;
        Ok((child, tree))
    }

    fn wake(process: u32) -> io::Result<()> {
        // SAFETY: the entry has its size set, as the call asks for, and every handle is closed by its owner.
        unsafe {
            let list = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
            if list == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            let list = OwnedHandle::from_raw_handle(list);
            let mut entry: THREADENTRY32 = mem::zeroed();
            entry.dwSize = size_of::<THREADENTRY32>() as u32;
            let mut more = Thread32First(list.as_raw_handle(), &mut entry);
            while more != 0 {
                if entry.th32OwnerProcessID == process {
                    let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                    if thread.is_null() {
                        return Err(io::Error::last_os_error());
                    }
                    let thread = OwnedHandle::from_raw_handle(thread);
                    return if ResumeThread(thread.as_raw_handle()) == u32::MAX { Err(io::Error::last_os_error()) } else { Ok(()) };
                }
                more = Thread32Next(list.as_raw_handle(), &mut entry);
            }
        }
        Err(io::Error::other("The program could not be woken."))
    }
}
/// This version is made for Windows. Elsewhere only the program itself is ended.
#[cfg(not(windows))]
mod tree {
    pub struct Tree;
    impl Drop for Tree {
        fn drop(&mut self) {}
    }
    pub fn spawn(command: &mut super::Command) -> std::io::Result<(super::Child, Tree)> {
        Ok((command.spawn()?, Tree))
    }
}

/// Opens a visible terminal window that runs one command and stays open. The commands come only from catalog.json.
#[cfg(windows)]
pub fn terminal(command: &str, home: &Path) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NEW_CONSOLE;
    std::process::Command::new("cmd.exe").raw_arg(format!("/k title Strum & {command}")).current_dir(home).creation_flags(CREATE_NEW_CONSOLE).spawn().map(drop)
}
#[cfg(not(windows))]
pub fn terminal(_command: &str, _home: &Path) -> io::Result<()> {
    Err(io::Error::other("no terminal"))
}

/// Shows a folder in Explorer.
pub fn reveal(folder: &Path) -> io::Result<()> {
    let program = if cfg!(windows) { "explorer.exe" } else { "xdg-open" };
    std::process::Command::new(program).arg(folder).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(drop)
}

/// A folder for one question, removed afterwards.
pub struct TempFolder(PathBuf);
impl TempFolder {
    pub fn new(parent: &Path) -> io::Result<Self> {
        let folder = parent.join(format!("strum-{}", random_id(12)));
        fs::create_dir_all(parent)?;
        fs::create_dir(&folder)?;
        Ok(TempFolder(folder))
    }
    pub fn path(&self) -> &Path {
        &self.0
    }
    /// The full path of a file in it, for a command line.
    pub fn at(&self, name: &str) -> String {
        self.0.join(name).to_string_lossy().into_owned()
    }
    pub fn write(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        fs::write(self.0.join(name), bytes)
    }
}
impl Drop for TempFolder {
    fn drop(&mut self) {
        let folder = std::mem::take(&mut self.0);
        let gone = |f: &Path| fs::remove_dir_all(f).is_ok() || !f.exists();
        if !gone(&folder) {
            // A program that was just stopped can hold its folder for a moment longer.
            std::thread::spawn(move || {
                [50, 150, 400, 1000, 3000].into_iter().any(|wait| {
                    std::thread::sleep(Duration::from_millis(wait));
                    gone(&folder)
                })
            });
        }
    }
}
