//! The window is a browser that is already installed, without tabs or an address bar.
//! The rest here is what a program without a console needs: printing, telling about trouble, ending an older copy.

use std::io;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use crate::host::Env;

/// Edge first, because every Windows 11 has it, then Chrome.
pub fn find_browser(env: &Env) -> Option<PathBuf> {
    let roots = ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"].iter().filter_map(|n| env.get(n)).map(PathBuf::from);
    roots.flat_map(|r| [r.join(r"Microsoft\Edge\Application\msedge.exe"), r.join(r"Google\Chrome\Application\chrome.exe")]).find(|p| p.is_file())
}

pub fn open(env: &Env, url: &str) -> io::Result<()> {
    let mut command = match find_browser(env) {
        Some(browser) => {
            let mut c = Command::new(browser);
            c.args([&format!("--app={url}"), "--window-size=1320,900"]);
            c
        }
        // The browser that normally opens links, as a tab.
        None if cfg!(windows) => {
            let mut c = Command::new("rundll32.exe");
            c.args(["url.dll,FileProtocolHandler", url]);
            c
        }
        None => {
            let mut c = Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" });
            c.arg(url);
            c
        }
    };
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(drop)
}

/// Is this the name of a program that can be Strum? "node.exe" ran the JavaScript version.
fn is_strum(program: &str) -> bool {
    let name = program.rsplit(['\\', '/']).next().unwrap_or_default().to_ascii_lowercase();
    name.starts_with("strum") || name == "node.exe"
}

#[cfg(windows)]
mod system {
    use std::ptr::null_mut;

    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole, FreeConsole};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};

    /// Prints into the terminal that started Strum, if there was one.
    pub fn use_console() {
        // SAFETY: no pointers are involved. It fails when there is no terminal, and that is fine.
        unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
    }
    /// Lets go of that terminal, so that closing it does not close Strum.
    pub fn leave_console() {
        // SAFETY: no pointers are involved.
        unsafe { FreeConsole() };
    }
    pub fn tell(message: &str) {
        let wide = |t: &str| t.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (text, title) = (wide(message), wide("Strum"));
        // SAFETY: both texts end with a zero and live until the call returns.
        unsafe { MessageBoxW(null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR) };
    }
    /// Ends an older copy and waits until it is gone. Any other program that has this number by now is left alone.
    pub fn end(pid: u32) -> bool {
        // SAFETY: the handle is checked, used only here and closed once. The buffer and its length belong together.
        unsafe {
            let process = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, 0, pid);
            if process.is_null() {
                return false;
            }
            let (mut name, mut len) = ([0u16; 1024], 1024u32);
            let known = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, name.as_mut_ptr(), &mut len) != 0 && super::is_strum(&String::from_utf16_lossy(&name[..len as usize]));
            let ended = known && TerminateProcess(process, 0) != 0;
            if ended {
                WaitForSingleObject(process, 3000);
            }
            CloseHandle(process);
            ended
        }
    }
}

#[cfg(not(windows))]
mod system {
    pub fn use_console() {}
    pub fn leave_console() {}
    pub fn tell(message: &str) {
        eprintln!("{message}");
    }
    pub fn end(pid: u32) -> bool {
        std::process::Command::new("kill").arg(pid.to_string()).status().is_ok_and(|s| s.success())
    }
}

pub use system::{end, leave_console, tell, use_console};

#[cfg(test)]
mod tests {
    #[test]
    fn only_strum_itself_is_ever_ended() {
        for ours in [r"C:\Apps\strum.exe", r"C:\Program Files\nodejs\node.exe", "Strum.exe"] {
            assert!(super::is_strum(ours), "{ours}");
        }
        for other in [r"C:\Windows\explorer.exe", r"C:\strum\chrome.exe", "", r"C:\node\code.exe"] {
            assert!(!super::is_strum(other), "{other}");
        }
    }
}
