#[cfg(not(target_arch="wasm32"))]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.as_slice() {
        [flag,script,root] if flag == "--managed" => codedeck_gpui::managed_desktop(std::path::PathBuf::from(script.as_str()),std::path::PathBuf::from(root.as_str())),
        [] => codedeck_gpui::desktop("http://127.0.0.1:8765".into()),
        [origin] if !origin.starts_with('-') => codedeck_gpui::desktop(origin.clone()),
        _ => Err("Usage: codedeck-gpui [http://127.0.0.1:PORT] | --managed SERVER_SCRIPT PROJECT_ROOT".into()),
    };
    if let Err(e)=result { eprintln!("{e}"); std::process::exit(1); }
}
#[cfg(target_arch="wasm32")]
fn main() {}
