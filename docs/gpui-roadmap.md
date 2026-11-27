# GPUI replacement roadmap

Goal: **GPUI becomes the only CodeDeck UI**, native on the desktop and WASM in the browser. React and Tauri are removed once parity and platform gates pass.

Status: 2026-11-27. The uploaded baseline recorded Linux Rust build and 2/2 Rust tests. **This subsequent implementation is source-level and not Rust-compiled in the current environment.** Node backend tests pass 10/10; 30 TypeScript/TSX files pass syntax transpilation. Full React build, GPUI compilation and visual/platform checks remain required.

## Implementation update (desktop integration)

| Workstream | Delivered in this update | Remaining gate |
| --- | --- | --- |
| M0 | Pinned GPUI Kit + lockfile; stable toolchain; native/WASM CI jobs; module split; typed models/snapshot parsed alongside raw JSON; views migrated to typed reads where stable; session-token cache + basic GET retry/backoff; SSE refresh on native and WASM with 30s heartbeat fallback; CAS config edits; theme mapping (dark/light/system best-effort) + basic EN/DE labels; native LAN HTTPS origins + optional `CODEDECK_LAN_PASSWORD` Basic auth; managed localhost sidecar with parent-pipe shutdown and startup-failure test | Follow-ups: complete typed reducer/store for all dynamic scan/candidate/git payloads, full async transport abstraction, richer i18n coverage, native LAN credential prompt UI, sidecar restart/crash recovery policy |
| M1 | Search, favorite/archive toggles, registration removal, inspection, host terminal/editor/folder launchers, directory discovery, clone and built-in template creation | Polished project forms, multi-select registration, custom templates, rich sorting/filtering, onboarding/editor detection |
| M2 | Save/remove commands, explicit execution confirmation, refreshed logs, existing launch-set execution via revision-checked server endpoint (parallel/sequential starts) | Command editing/cwd/env forms, launch-set editing and stop-all, SSE and notifications |
| M3 | Stage/unstage, commit, create/switch/list branches, fetch/pull/push, diff text and remote URL, continue/abort operations | Conflict resolution UI, rich diff component, GitHub server proxy and issue/PR workflows |
| M4 | Storage indicators, bulk/per-project scans, job progress/cancellation, candidate selection, multi-item preview, quarantine/restore/permanent purge, LAN status, basic todo/status edits, saved language/theme preferences | Full settings, applied themes/translations, import/export, todo ordering/priority, actual UI and platform testing |
| M5 | Optional development sidecar starts on free port, verifies readiness, requests graceful shutdown via private stdin; existing externally managed mode preserved | Bundled runtime, restart/crash recovery, tray, native dialogs, notifications, updater |
| M6 | Added proposed native platform build matrix and experimental WASM compilation CI | CI execution, installers, signed releases, SBOM, runtime distribution, E2E |
| M7 | Compatibility desktop now links directly to the shared storage page and focused registered project; no destructive migration | All decommission gates remain open; do not remove React/Tauri |

See [gpui-desktop-integration.md](gpui-desktop-integration.md) for running instructions and limitations. The historical baseline and original full roadmap below are retained for context; their older descriptions are superseded by this table where applicable.

## 1. Target architecture

```text
Desktop  GPUI native (Rust) ──HTTP + SSE──┐
                                          ├─▶ Node server (host) ──▶ FS / Git / processes / SQLite
Browser  GPUI WASM   (Rust) ──HTTP + SSE──┘
```

Non-negotiable rules:

1. The Node server stays the only component that touches the host filesystem, runs commands, or opens applications. No direct FS/process access from the UI, native included.
2. Security model is unchanged: loopback token + exact `Origin`, optional LAN HTTPS + Basic auth, subnet/Host checks, CSP. GPUI must not weaken any of it.
3. One UI codebase in Rust. Native and WASM share views, state and models; they differ only in transport, entry point and platform integration.
4. SQLite state is the single source of truth. No data migration; React/Tauri-created configuration stays valid.
5. Both UIs stay runnable until the parity gates in §7 pass. GPUI remains at `/gpui/`, React at `/`.

## 2. Current baseline

| Area | State |
| --- | --- |
| Native GPUI client | Builds and runs; 3 pages: Projects, Processes, Storage |
| GPUI WASM client | Build pipeline exists; not yet built/run here (needs nightly, `wasm32-unknown-unknown`, matching `wasm-bindgen-cli`, local fonts) |
| Node backend | Feature-complete for the React app: state CAS, Git ops, clone/templates, editors, processes, storage/cleanup, SSE, LAN auth |
| React/Tauri UI | ~5.3k lines of feature code, still the reference implementation |
| Tests | 7 Node suites; 2 Rust unit tests; no UI/E2E tests for GPUI |

Known gaps in the current GPUI code that block feature work:

- `view.rs` is one 136-line file with inline UI; state is untyped `serde_json::Value` accessed via string keys.
- Native requests are blocking `reqwest` inside `background_spawn`; no shared client, no SSE, manual refresh only.
- No server lifecycle: the user must start `node server/index.mjs` separately; closing the window leaves it running.
- Native client only accepts `http://127.0.0.1:PORT`; no LAN credentials, no HTTPS trust flow.
- No settings, i18n, theme mapping, dialogs, tray, notifications or updater.
- `Action::Register` writes state with no conflict handling beyond the server's revision check.

## 3. Workstreams

### M0 — Foundation and guardrails (2–3 weeks; partially implemented)

Everything else depends on this. Do not start feature porting before it lands.

- Commit `gpui/Cargo.lock`, add `rust-toolchain.toml`, pin GPUI Kit `=0.11.0`.
- CI job: `cargo check --all-targets`, `cargo test --lib`, `cargo build --release` on Linux; `cargo +nightly build --target wasm32-unknown-unknown` once the WASM spike works.
- Split the crate: `app.rs` (shell/nav), `state.rs` (store, snapshot, revision, reducer), `api/` (`http`, `native`, `wasm`, `sse`), `models.rs`, `i18n.rs`, `theme.rs`, `components/`, `features/*`.
- Replace `Value` probing with `serde` models mirroring `src/shared/types/models.ts` (`Project`, `ProjectCommand`, `AppSettings`, `AppData`, `ProcessRun`, `GitRepositoryStatus`, `StorageScan`, …). Add a contract test that round-trips the server's default state and rejects unknown shapes.
- One async HTTP client (reqwest with `stream`, no blocking), typed errors, session-token cache, retry/backoff, 401/403 handling.
- SSE `/api/v1/events` subscription with reconnect, event fan-out (`state`, `processes`, `process-output`, `process-exit`, `storage`), and revision-based conflict banner.
- App shell: sidebar navigation, title bar, window persistence, theme mapping (dark/light/system), i18n en/de from the server's `settings.language`.
- Server sidecar manager for desktop: pick a free port, spawn bundled Node with `--root`, wait for `/api/v1/session`, store token, pipe logs, restart on crash, stop on exit, single-instance lock.
- Native LAN support: credential prompt, Basic auth, HTTPS with system roots, origin allowlist instead of hard-coded loopback.

Exit: native app starts/stops the server itself, reflects SSE updates without Refresh, renders typed state, and passes the security tests.

### M1 — Project management (3 weeks)

- Dashboard: search, filters (technology/status), sort, favorites, archive, empty/onboarding states.
- Project details: tabs, metadata, inspection refresh, editor/terminal/folder/URL launchers.
- Create project: add existing folder, clone repository, built-in templates, custom templates, init Git.
- Scan/import candidates, multi-select registration.
- Project edit/delete with confirmation, validation errors, toasts.
- Editor detection and per-project editor selection.

### M2 — Commands, processes, workspaces (2–3 weeks)

- Command CRUD (build/run/dev, cwd, env, port, imported/trusted flag) with the trust confirmation flow.
- Run/stop commands, live logs over SSE, process history, completion notifications.
- Workspaces: actions (project command, terminal, IDE, folder, URL), sequential/parallel start, stop all.
- Limits/guards surfaced from the server (max processes, cleanup lock).

### M3 — Git and GitHub (3–4 weeks)

- Status, stage/unstage, commit, branch list/create/switch, fetch/pull/push.
- Diff viewer using `gpui-component`'s diff module; conflict viewer/resolver and continue/abort.
- GitHub: repository resolution from remote, issues/PR list, issue state toggle, comments, bulk stage. **Move GitHub HTTP calls behind the server** (`/api/v1/github/*`) so the token stays in the backend and the WASM client avoids CORS/CSP issues.
- Repository init and remote URL display.

### M4 — Settings, todos, storage (2–3 weeks)

- Settings sections: general, editors, templates, terminal, GitHub, theme/language, import/export, updates.
- Import/export through server endpoints or native dialogs; never write files directly from the UI.
- Project todos: status, priority, manual ordering.
- Storage parity: per-project indicators, volume overview, scan jobs/cancel, categories, entries, multi-item cleanup, permanent purge, quarantine journal and restore.

### M5 — Desktop integration (1–2 weeks)

- Tray icon / close-to-tray and menu (decide: `tray-icon` crate vs. dropping the feature; GPUI Kit has no tray API).
- Native notifications (`notify-rust`) for command completion.
- Signed in-app updater: either a small Rust updater against GitHub Releases (minisign/`self_update`) or an explicit product decision to ship manual downloads.
- Native file dialogs (`rfd`), external links, log/crash collection, "restart backend" action.

### M6 — Packaging and release (2–3 weeks)

- Bundle the Node runtime + `server/` as a per-platform sidecar (or Node SEA single binary); document size trade-off.
- Installers: deb, rpm, AppImage (with `NO_STRIP=1` workaround), macOS `.dmg`, Windows `.msi`; signing/notarization.
- Release workflow: version bump in `Cargo.toml` + server, build matrix, checksums, update manifest, SBOM/licences.
- CI: native build per OS, WASM build, Node tests, GPUI E2E, security regression.

### M7 — Decommission React/Tauri (1 week)

- Serve GPUI at `/`, keep `/gpui/` as an alias during one release.
- Delete `src/`, `src-tauri/`, Vite/TS config, React/Tauri dependencies and CI jobs; remove the web adapter (`src/shared/lib/web.ts`) and `open_shared_web_window`.
- Rewrite README/docs/screenshots for the GPUI UI; update release scripts and version checks.
- Keep `server/` and its tests as the shared backend.

## 4. Parity matrix

| Feature | React source | GPUI now | Phase |
| --- | --- | --- | --- |
| Dashboard, search, filters, sort | `App.tsx`, `ProjectCard` | list only | M1 |
| Project details, launchers | `ProjectDetails` | partial | M1 |
| Create/clone/template/scan | `ProjectCreateModal`, `ProjectScanModal` | folder browse only | M1 |
| Command authoring/trust | `ProjectDetails` | run only | M2 |
| Live processes/logs | `ProcessesPanel` | manual refresh | M2 |
| Workspaces | `WorkspacesPanel` | none | M2 |
| Git read/write/diff/conflict | `GitProjectPanel` | read-only status | M3 |
| GitHub | `GitHubProjectPanel` | none | M3 |
| Settings/import/export | `SettingsPanel` | none | M4 |
| Todos | `ProjectTodosModal` | none | M4 |
| Storage/cleanup | `StoragePanel` | single-item only | M4 |
| Onboarding | `Onboarding` | none | M1/M4 |
| Updates | `UpdateModal` | none | M5 |
| Tray/notifications | Tauri | none | M5 |
| Theme/i18n | React | none | M0 |

## 5. Testing strategy

- **Unit (Rust):** state reducer, models/contract, origin/auth validation, formatting, i18n keys.
- **Backend:** existing 7 Node suites remain the security contract; add tests for new GitHub proxy endpoints and any new server surface.
- **WASM E2E:** Playwright against a real server: load `/gpui/`, register a project, run/stop a command, stage/commit, cleanup preview/restore.
- **Native smoke:** Xvfb + scripted launch on Linux CI; manual matrix on Windows/macOS (Wayland and X11).
- **Security regression:** cross-origin rejection, token missing, LAN without password/TLS, path traversal, protected cleanup, process ownership.
- **Performance:** 1k projects (virtualized list), 100k log lines (cap + scroll), large diffs.

## 6. Risks and decisions

| Risk | Impact | Mitigation |
| --- | --- | --- |
| GPUI Kit 0.11.0 is young and third-party | API churn, blockers | Pin, vendor if needed, upgrade quarterly, keep the compatibility UI until gates |
| GPUI WASM path is experimental | Browser target may lag | Spike WASM in M0; fallback: ship native first, keep React web until WASM passes |
| No tray/updater in GPUI Kit | Feature loss | Build with `tray-icon`/`self_update` or explicitly drop with product sign-off |
| Node sidecar size and lifecycle | Installer size, orphan processes | Evaluate Node SEA; process supervision and single-instance lock in M0 |
| Accessibility and keyboard parity | Usability gap | Test with screen readers, add focus rings and shortcuts from M1 onward |
| WebGPU availability | WASM rendering failures | WebGL2 fallback, HTTPS-only LAN, browser matrix |
| Large refactor while both UIs live | Divergence | Typed contract + server as authority; no feature work in React after M2 except fixes |

## 7. Decommission gates

React/Tauri can be deleted only when all are true:

- Every row in §4 is green on Linux, Windows and macOS.
- Native app owns backend startup/shutdown; no orphan processes after quit or crash.
- LAN native and browser flows pass the security regression suite.
- Installers are signed, update path tested from the previous release.
- Two weeks of dogfooding with no P0/P1 issues.
- Docs, screenshots, release notes and CI reference GPUI only.

## 8. Immediate next actions

1. Commit `gpui/Cargo.lock` and a `rust-toolchain.toml`; add the GPUI CI job.
2. Land the module split and typed models (M0) before any new screen.
3. Spike the server sidecar manager — it is the biggest unknown for replacing Tauri.
4. Spike the WASM build (nightly, `wasm-bindgen-cli`, fonts) to de-risk the browser target.
5. Decide tray and updater scope; both are missing from GPUI Kit.
6. Move GitHub API calls behind the server before porting that panel.

Rough effort: 17–22 focused engineer-weeks (~4–5 months for one engineer), excluding GPUI Kit/WASM surprises. M0 and the sidecar spike are the critical path.
