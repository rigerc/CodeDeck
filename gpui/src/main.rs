#[cfg(not(target_arch="wasm32"))]
fn main() {
    let origin=std::env::args().nth(1).unwrap_or_else(|| "http://127.0.0.1:8765".into());
    if let Err(e)=codedeck_gpui::desktop(origin) { eprintln!("{e}"); std::process::exit(1); }
}
#[cfg(target_arch="wasm32")]
fn main() {}
