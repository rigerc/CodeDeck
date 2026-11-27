# GPUI migration — development preview

CodeDeck now includes a first Rust-native UI migration target using **GPUI Kit 0.11.0** (the Kit facade selects its compatible GPUI engine). Both native and experimental WASM clients use the same Rust view and call the existing local/LAN Node.js + SQLite backend. The backend remains the sole authority for filesystem access, managed processes, configuration and cleanup. React/Tauri remain compatibility targets until GPUI feature parity and platform tests pass. No database migration or destructive rewrite is required.

The phased plan for making GPUI the only UI and removing React/Tauri is in [gpui-roadmap.md](gpui-roadmap.md).

## Run the native GPUI desktop client

Install a current Rust toolchain, Cargo, Node.js 24 and the platform dependencies documented at <https://gpui-kit.com/docs/installation/>. Install Git if project Git operations are needed. Start the server in a separate terminal:

```sh
node server/index.mjs --root /absolute/path/to/projects
```

Then from the repository root:

```sh
cargo check --manifest-path gpui/Cargo.toml --all-targets
cargo test --manifest-path gpui/Cargo.toml --lib
cargo run --manifest-path gpui/Cargo.toml --release -- http://127.0.0.1:8765
```

The native client deliberately accepts only a loopback HTTP(S) origin on `127.0.0.1`. It uses the host server's existing session token and exact Origin requirements. It does not disable TLS certificate verification or follow redirects. When using HTTPS, trust the host certificate via the normal platform trust store. Externally started servers remain independent. For a development-managed backend, use `cargo run --manifest-path gpui/Cargo.toml --release -- --managed server/index.mjs /absolute/path/to/projects`. This starts a loopback-only server on a free port, then requests graceful shutdown on desktop exit. For LAN HTTPS, continue to use an independently configured host server. See [desktop integration](gpui-desktop-integration.md).

## Build the GPUI browser frontend

GPUI Kit's browser deployment path is experimental, not a mature supported production application target. Consult <https://gpui-kit.com/docs/webassembly/> and the upstream `v0.11.0` gallery source. The browser does not directly access the host filesystem or run host commands; those operations continue through the server's authenticated same-origin API.

1. Install nightly Rust and the WASM target:

   ```sh
   rustup toolchain install nightly
   rustup target add wasm32-unknown-unknown --toolchain nightly
   cargo +nightly generate-lockfile --manifest-path gpui/Cargo.toml
   ```

2. Read the resolved `wasm-bindgen` version from `gpui/Cargo.lock` (the package named exactly `wasm-bindgen`), and install the matching `wasm-bindgen-cli` version using `cargo install wasm-bindgen-cli --version VERSION --locked`. This prevents mismatched Rust/JS ABI versions. The GPUI dependency is pinned and a Cargo.lock is included from the uploaded baseline; verify it with `--locked`.
3. Obtain appropriately licensed TTF font files from their original distributions, preserve their license notices, and place the following files in a local directory (not included in this archive): `IBMPlexSans-Regular.ttf`, `Inter-Regular.ttf` (Inter Variable family), `JetBrainsMono-Regular.ttf`. These match GPUI Kit's documented browser font families. Keep the corresponding font licenses with any distribution. Set `CODEDECK_GPUI_FONT_DIR` to that directory. The system font is essential to initial GPUI text rendering; a missing font can cause startup failure.
4. If you also want the React fallback, build it first: `pnpm install --frozen-lockfile` and `pnpm web:build`. Then run:

   ```sh
   node scripts/build-gpui-web.mjs
   ```

   This builds the shared Rust library, generates bindings and stages the loader, WASM and local fonts under `dist/gpui/`. Rebuild GPUI after any Vite build that clears `dist/`. No external font CDN or external JS dependency is needed at runtime. The current preview uses text labels/buttons; any newly introduced Kit icons must be hosted locally at the documented asset paths.
5. Start the server and open `http://127.0.0.1:8765/gpui/`. For LAN mode use the HTTPS setup in [web-mode.md](web-mode.md), then open `https://HOST-IP:8765/gpui/` on another device. Network clients still require the existing LAN access credential; the GPUI entry point does not relax authentication, subnet, Host or Origin checks. Prefer HTTPS, particularly because WebGPU availability depends on the browser secure context. The loader retains a link to `/`, the compatibility frontend, where built.

The browser module creates a single GPUI window and uses the upstream WebGPU/WebGL2 auto backend. WASM is served with the correct MIME type and the narrow `wasm-unsafe-eval` CSP directive only on GPUI paths. The original React CSP is not relaxed. Canvas presence does not establish a successful frame; confirm rendering, keyboard input and interaction in the browser. The browser loader is a migration entry point, not a production availability guarantee.

## Implemented source-level coverage

See [desktop integration](gpui-desktop-integration.md) and the [updated roadmap](gpui-roadmap.md) for the latest source coverage and remaining parity gates. The shared UI includes Projects, Processes, Storage, Launch sets and Settings/LAN status. Bulk cleanup and permanent purge require server validation and explicit confirmation. Both native and WASM targets use the same Rust views.

## Verification and release gates

The uploaded baseline recorded a successful Linux native build and 2 Rust tests. This later source update passed 10 Node backend tests and syntax transpilation of 30 TS/TSX files. Rust/Cargo and frontend dependencies are unavailable in the current implementation environment, so the modified native/WASM targets and full React build have not been verified. The uploaded Cargo.lock is retained and updated to include the already-locked serde dependency; `cargo check --locked` remains required. WASM payloads and font files are not included.

Before replacing either compatibility client:

- Generate and commit a verified Cargo.lock; compile and run native and WASM builds against pinned GPUI Kit.
- Test native Windows, Linux (Wayland/X11) and macOS; verify GPU/text rendering, host service startup/shutdown and error handling.
- Test browser HTTPS on LAN with Chrome/Edge, Firefox and Safari; verify input, font rendering, GPU fallback, screen-reader support, keyboard navigation and loading failures.
- Add continuous event synchronization, typed state contracts, retained form fields, the remaining feature modules, and focused UI integration tests.
- Test explicit command confirmation, cleanup preview expiry, protected paths, simultaneous clients and server restarts in the actual native and WASM applications.
- Complete packaging, signed updates and release workflows before removing React/Tauri. Keep the prior configuration and backend unchanged during migration.

References: GPUI Kit release <https://github.com/longbridge/gpui-kit/releases/tag/v0.11.0>, getting started <https://gpui-kit.com/docs/getting-started/>, task guide <https://gpui-kit.com/docs/task/>, and WebAssembly guide linked above.
