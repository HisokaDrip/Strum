//! Gives strum.exe its icon and the facts that Windows shows under Properties.

fn main() {
    println!("cargo::rerun-if-changed=assets/strum.ico");
    println!("cargo::rerun-if-changed=app");
    #[cfg(windows)]
    {
        let mut about = winresource::WindowsResource::new();
        about.set_icon("assets/strum.ico").set("ProductName", "Strum").set("FileDescription", "Strum").set("OriginalFilename", "strum.exe").set("InternalName", "strum");
        about.compile().expect("the Windows SDK is needed for the icon");
    }
}
