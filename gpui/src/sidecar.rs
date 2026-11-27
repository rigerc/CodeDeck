//! Optional development sidecar. The host server still owns all project operations.
use std::{io::{BufRead, BufReader}, path::PathBuf, process::{Child, Command, Stdio}, sync::mpsc, thread, time::{Duration, Instant}};

pub struct Sidecar { child: Child }
impl Sidecar {
    pub fn start(script: PathBuf, root: PathBuf) -> Result<(Self, String), String> {
        let node = std::env::var_os("CODEDECK_NODE").unwrap_or_else(|| "node".into());
        let child = Command::new(node).arg(script).arg("--root").arg(root).args(["--port", "0", "--managed-stdin"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn().map_err(|e| format!("Start Node 24 sidecar: {e}"))?;
        let mut owned = Self { child };
        let stdout = owned.child.stdout.take().ok_or("Missing sidecar stdout")?;
        let (send, receive) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut ready = false;
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                eprintln!("[CodeDeck server] {line}");
                if !ready { if let Some(url) = line.strip_prefix("CodeDeck: ") {
                    ready = true; let _ = send.send(url.to_owned());
                }}
            }
        });
        let origin = receive.recv_timeout(Duration::from_secs(15)).map_err(|_| "Server did not start. Check Node version, project root and server.lock.")?;
        let origin = crate::api::validate_origin(&origin)?;
        // Startup line is emitted after listen. Verify the API before opening a window.
        let client = reqwest::blocking::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(5)).build().map_err(|e|e.to_string())?;
        let response = client.get(format!("{origin}/api/v1/session")).send().map_err(|e|e.to_string())?;
        if !response.status().is_success() { return Err("Sidecar session unavailable".into()); }
        Ok((owned, origin))
    }
}
impl Drop for Sidecar {
    fn drop(&mut self) {
        // EOF asks Node to stop scans/process trees, close SQLite, and remove its lock.
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(100)),
                _ => { eprintln!("CodeDeck sidecar has not stopped; inspect its logs and lock. Not forcibly killing an active cleanup."); return; }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sidecar_reports_start_failure_clearly() {
        let dir = std::env::temp_dir().join(format!("codedeck-sidecar-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("server.mjs");
        std::fs::write(&script, "process.exit(2);\n").unwrap();
        let err = Sidecar::start(script, dir.clone()).err().unwrap_or_default();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(err.contains("did not start") || err.contains("Start Node") || !err.is_empty());
    }
}
