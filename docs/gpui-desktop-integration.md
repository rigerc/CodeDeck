# GPUI desktop integration and roadmap implementation update

The new native GPUI window and experimental WASM frontend share a Rust UI, the existing Node server, SQLite configuration, and the same storage/cleanup rules. The original Tauri frontend remains a compatibility client until the full roadmap gates pass. This is a source preview, not a fully validated GPUI replacement.

## Start desktop and LAN browser

Requirements: Node.js 24, Git, Rust/Cargo and GPUI Kit platform dependencies. From the repository root:

```sh
node server/index.mjs --root /absolute/path/to/projects
cargo run --manifest-path gpui/Cargo.toml --locked --release -- http://127.0.0.1:8765
```

Run the commands in separate terminals. For LAN HTTPS use the certificate/key and password setup in [web-mode.md](web-mode.md); the desktop connects to the trusted loopback HTTPS URL and other devices use the advertised LAN address. The native client still accepts loopback addresses only; remote native credentials are not yet implemented. The WASM browser build requires nightly and licensed fonts as described in [gpui-migration.md](gpui-migration.md). `/gpui/` is experimental and `/` remains the React fallback.

Alternatively, launch a development-managed desktop backend (loopback only):

```sh
cargo run --manifest-path gpui/Cargo.toml --locked --release -- --managed server/index.mjs /absolute/path/to/projects
```

The native launcher spawns Node, waits for its listening address and session endpoint, and owns its stdin pipe. Closing the pipe requests graceful shutdown of the backend. Node must be on PATH (or set `CODEDECK_NODE` to its executable). No Node binary is bundled. The existing database lock prevents concurrent backend owners. If shutdown stalls, the launcher reports this instead of force-killing a potentially active cleanup; inspect the server logs and lock. An externally launched LAN server is never stopped by the desktop client.

## Desktop workflows

- **Projects:** search, favorites/archive, remove registrations, host inspection, folder/terminal/editor, storage indicators, discover/register, clone and built-in templates. Create/clone folders are registered separately via browse. An action-text field supports basic command/todo entry and Git branch/commit inputs.
- **Processes:** confirmed saved-command execution, stop managed process, refreshed logs.
- **Storage:** all-project and individual scans, volume free/used capacity, categories, file/directory sizes, scan status and cancellation, multi-select candidates (maximum 100), estimates, validated preview, explicit quarantine/restore/permanent purge. Quarantine does not release disk space immediately. Protected/tracked directories remain blocked by the backend. Candidate selections are invalidated after rescans.
- **Launch sets:** preview saved actions and confirm launch. The server checks the state revision and imported-command trust, and reports each started/failed step. Full authoring remains in the compatibility UI.
- **Settings/LAN:** local address, LAN/TLS status and advertised browser addresses, basic shared language/theme preference persistence. Actual GPUI theme mapping and translation remain pending.
- **Legacy Tauri desktop:** Storage navigation and project-details Storage action open the server-backed storage panel directly in the existing isolated shared webview. A separate Shared dashboard entry remains. If the project is not registered at the same path on the server, import/register it there first. Legacy native state remains separate; no implicit destructive migration is performed.

## Verification

- Node backend integration: 10/10 tests passed on Linux with Node 22.16.0 (SQLite experimental warning expected); production requirement remains Node 24.
- TS/TSX syntax transpilation: 30 files, zero syntax errors. This is not a full typecheck or production build.
- Rust source: new models, feature modules, sidecar and config tests added; not compiled in this environment (no Rust/Cargo). CI jobs added but not executed here. Uploaded baseline Rust verification does not validate these changes.
- Native GUI, WASM browser rendering, desktop packaging and cross-platform tests are outstanding. No installer is supplied.

The full roadmap is deliberately not marked complete. See [gpui-roadmap.md](gpui-roadmap.md) for the M0–M7 progress table and release gates. React/Tauri are preserved until verified parity.
