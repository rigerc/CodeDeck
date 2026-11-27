# GPUI migration update

Native and browser GPUI source preview added (GPUI Kit 0.11.0), retaining original compatibility clients. Seven backend suites passed; GPUI native and WASM compilation and rendering were not performed because Rust/Cargo is unavailable. See [GPUI migration and build guide](docs/gpui-migration.md) for complete current coverage, blockers and next steps. The earlier report below applies to the pre-GPUI implementation.

---

# CodeDeck local + LAN implementation preview

Base: uploaded CodeDeck v1.3.1 source archive (MIT). No upstream push, release, installer or version bump was performed.

## Phase-by-phase delivery

| Phase | Delivered | Remaining verification / differences |
|---|---|---|
| 1. Baseline | Existing source and CI retained; new Node integration fixtures | Baseline frontend and Rust builds not available in this environment |
| 2. Backend | Local Node.js service, project/Git/host-launch/process services and explicit command dispatcher | Separate JS implementation, not the previously planned shared Rust crate; full native parity not established |
| 3. Persistence | SQLite state revisions, persisted scans/processes/cleanup; instance lock; manual export/import | Existing native window remains separate; automatic migration and imported process-history migration not implemented |
| 4. HTTP API | Loopback by default; optional LAN HTTPS + Basic authentication, attached-subnet/Host/origin checks, request token, SSE | Security review and real-device TLS/browser testing required; no public exposure |
| 5. Frontend | Existing React UI uses HTTP adapter when served by web backend; host folder picker, config upload/download, shared Tauri window, state sync | Full typecheck/build, native window compilation, responsive browser testing pending; auto-start, host notifications and native updater remain native-only |
| 6. Scanner | Logical and allocated bytes, classification, per-volume capacity, hard links, link avoidance, bounded scans and cancellation | Platform-specific disk accounting, junction and permissions behavior need Windows/macOS tests |
| 7. Storage UI | Storage dashboard, per-project size indicators, details links, breakdown, scan status and multi-project selection | UI is primarily English; German localization and browser visual QA remain |
| 8. Cleanup | Git-protected preview, expiring plan, revalidation, private same-volume quarantine, restore, separately confirmed purge and journal | Non-Git cleanup intentionally disabled. Not OS trash. External processes and hostile local races are not comprehensively detected |
| 9. Hardening | Automated API/FS/process/LAN tests; CI matrix for Node on three platforms | Only Linux backend tests executed here. TLS certificate validation, E2E UI and native regression testing pending |
| 10. Packaging | Source ZIP, portable build script, CI artifact workflow, setup/storage guides | No prebuilt frontend or signed executable in archive; build on host with package registry and Rust prerequisites |

## Executed verification

Environment: Linux, Node.js v22.16.0, Git 2.47.3, global TypeScript. `node:sqlite` emits an experimental API warning on this Node release. Project-recommended Node 24 is still required for normal builds.

`node --test tests/server.test.mjs`: **6/6 test suites passed** (no failures or skips in this environment). Tests exercised:

1. Filesystem size accounting, hard-link behavior, symlink skipping, artifact classification, protected content and scan fingerprint changes.
2. Git porcelain parsing for renamed, conflicted and untracked paths.
3. Loopback API security, Host/origin/token enforcement, optimistic concurrency, credential exclusion from SQLite, Git inspection/status, command execution and logs, invalid PID rejection, protected and stale cleanup rejection, quarantine, restore and purge.
4. LAN listener accessed through the host's non-loopback interface; required password, HTTPS configuration requirement (explicit cleartext opt-in in the test), unauthorized/authorized requests, cross-origin rejection.
5. Static fixture serving and runtime marker, content security policy, data-directory lock, persistence across restart.
6. Managed-process termination and cleanup rejection while the project has an active managed process.

`tsc --noEmit --target es2020 --module esnext --moduleResolution bundler --lib es2020,dom,dom.iterable --strict --noUnusedLocals --noUnusedParameters src/shared/lib/web.ts src/shared/lib/storage.ts`: passed.

All 30 application `.ts`/`.tsx` implementation files syntax-transpiled using the installed TypeScript compiler. This is not a full application typecheck.

`node --check` on the server modules and packaging script: passed.

## Blockers

- npm registry DNS lookup fails (`EAI_AGAIN registry.npmjs.org`); frontend dependencies are not installed. Full `pnpm build`, actual React browser E2E testing and portable package generation could not be completed.
- Cargo/Rust and pnpm are not installed in the container; Tauri command compilation and desktop packaging are unverified.
- No separate Windows/macOS machines or real LAN client devices were available. CI is configured to run backend tests across Linux, macOS and Windows, but the workflow has not been run in GitHub.

## Security and deployment decisions

LAN is opt-in. Unlike the originally requested passwordless localhost mode, network peers require a shared access credential. HTTPS is required unless explicitly opting into insecure test mode. This is necessary because authorized access enables execution of host-user commands. Do not expose the port outside trusted LANs; use a restrictive firewall. Path restrictions prevent accidental access through filesystem APIs; they are not a sandbox for explicitly executed commands. Backup projects before trying destructive cleanup. For an existing desktop configuration, use the manual export/import path, re-enter credentials, and use the shared dashboard for synchronized operations. Configuration exports may contain command environment variables and should be handled as sensitive data.

See `docs/web-mode.md` for commands and `docs/pages/storage.md` for the cleanup workflow.

## Subsequent desktop + roadmap implementation update

See `docs/gpui-desktop-integration.md` and the updated `docs/gpui-roadmap.md`. Source changes include the new GPUI storage workflows, LAN status, project/command/Git/todo actions, launch-set backend, managed development sidecar, typed contract validation and CI. Backend 10/10 passing; GPUI and full React builds unverified in this environment. No decommissioning or production release is claimed.
