# Local and LAN web mode (development preview)

CodeDeck has two desktop modes: the original Tauri application and an optional shared dashboard window that displays the locally served web application. The browser and **shared dashboard window** use the same SQLite database and process registry. The original native window continues to use its existing localStorage data and native commands; its settings and running processes are not automatically synchronized with the shared server.

## Requirements

- Node.js 24 (Node 22.16 also passed the backend tests; its SQLite module is experimental).
- Git in PATH; appropriate development tools for project commands.
- From source: pnpm 10.33+, install with `pnpm install --frozen-lockfile` and run `pnpm web:build`.
- For a portable web distribution, the bundled `dist/` and `server/` suffice; no runtime npm installation or Rust is needed. Tauri builds still require the upstream prerequisites.

## Start on the host

```sh
pnpm web:build
pnpm web:start --root /absolute/path/to/projects
```

Open `http://127.0.0.1:8765`. Multiple `--root` arguments are supported. Windows example: `pnpm web:start --root "D:\Projects"`. Default root is the current working directory; use an explicit, narrow root. Entire-volume roots are refused. `--port 8766` changes the port; `--data /absolute/path/to/private-data` changes SQLite storage (default `~/.codedeck-web`). Do not register a project containing the server data directory. No user login is required on loopback.

For a packaged release use `node server/index.mjs --root /absolute/path/to/projects`. The server remains running while its terminal is open. Browser refreshes and closed tabs do not stop managed processes. Ctrl+C requests a graceful shutdown of managed processes and scans. After an abnormal crash, inspect the PID written in `server.lock` and check for orphan processes before removing a stale lock and restarting. Do not remove a live lock.

## LAN access (recommended: HTTPS)

LAN mode exposes **host filesystem and command execution** to authorized clients. It is an administrator-level interface, not a multi-user sandbox. Use a private, trusted network, a firewall restricted to the intended subnet, and never forward this port on a router or expose it via a public tunnel. The server binds to all IPv4 interfaces in LAN mode but accepts peers only from directly attached subnets; local interface lists are captured at startup. Remote clients require HTTP Basic credentials even on a trusted LAN. Generate a strong unique password of at least 16 characters, and never commit it. The username is `codedeck`.

Use a trusted TLS certificate that includes the host's LAN IP (and 127.0.0.1 if using the shared Tauri window). A local development CA or a self-signed certificate explicitly trusted on your devices is suitable; never bypass unexpected certificate errors. Example certificate creation with OpenSSL; replace `192.168.1.25` with the host's actual address:

```sh
openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 90 \
  -keyout codedeck.key.pem -out codedeck.cert.pem \
  -subj '/CN=CodeDeck local server' \
  -addext 'subjectAltName=IP:192.168.1.25,IP:127.0.0.1,DNS:localhost'
# Restrict access to the private key.
chmod 600 codedeck.key.pem
# Prompt without putting the password in shell history (Bash):
read -rsp 'LAN password: ' CODEDECK_LAN_PASSWORD; echo
export CODEDECK_LAN_PASSWORD
pnpm web:start --lan --cert codedeck.cert.pem --key codedeck.key.pem --root /absolute/path/to/projects
```

The host prints its actual LAN URL(s). Open the appropriate `https://HOST-IP:8765` on another device after trusting the certificate, then enter username `codedeck` and the password. On Windows PowerShell, set `$env:CODEDECK_LAN_PASSWORD` securely before starting and use `--root 'D:\Projects'`; certificate arguments are identical. An additional exact hostname can be enabled using `--allow-host my-machine.local` if its certificate contains that name. DNS is not required when using IP addresses. Restart after LAN address changes.

For **isolated testing only**, omit the TLS paths and add `--insecure-lan` to explicitly allow cleartext HTTP. Credentials, command contents and project metadata will travel unencrypted. This is not the recommended configuration. Basic credentials are not used on loopback. LAN credentials do not authenticate individual people; anyone who has the password has the same host permissions. Local processes and other local OS users remain trusted by design.

## Shared desktop dashboard and migration

1. Start the server on the desktop host. Keep it running.
2. Launch the existing Tauri app. Export the original configuration through Settings and keep a backup.
3. Use **Shared dashboard** in its main navigation. Enter the local URL printed by the server, e.g. `http://127.0.0.1:8765` or the trusted HTTPS equivalent. The new webview has no native IPC capability assigned; it uses the HTTP API, as do remote browsers. Alternatively open the same URL in a normal browser.
4. Import the configuration JSON from the shared dashboard's Settings. Projects must be within the configured server roots. Imports do not start commands. Imported commands require an explicit trust confirmation before execution. GitHub tokens are per browser/webview session and are not written to SQLite or exports. Re-enter them when needed.
5. Use the shared dashboard going forward if you want synchronized data. Native mode remains available as a separate fallback. Do not run independent commands from native mode while cleaning their project folders; those processes cannot be detected by the shared server.

The web backend owns persistence with optimistic revision checks. When two sessions make conflicting edits, one save is rejected rather than silently overwriting the other. Export any unsaved changes and reload before continuing. Automatic startup launch sets are disabled in shared web mode; start a set explicitly. The original native mode retains its startup behavior. Browser command notifications and native updater installation are not implemented in the shared mode.

## Storage and cleanup

See [storage workflow](pages/storage.md) in the source tree. Logical sizes can exceed physical space (hard links, sparse or compressed files). Allocated estimates are platform-dependent. A scan is a snapshot, not a live filesystem watcher. Scans are bounded, cancellable, and scheduled two at a time. Nested project paths are excluded from aggregate logical totals; shared hard links between independent projects are not deduplicated across those projects. Windows/macOS disk accounting and process behavior still need platform verification.

## Build and verification

```sh
pnpm web:test
pnpm web:build
pnpm web:package
pnpm tauri:build
```

`web:package` creates `web-release/` with static assets, the server, this guide and the upstream license. The server requires Node 24, but has no additional npm runtime dependencies. The release is intentionally not an upstream signed installer. The existing native release pipeline remains unchanged.

The local web interface uses the same React UI but a separate Node.js implementation of the native services (not a shared Rust/Axum core). This was chosen to make backend verification possible in the implementation environment. Some project detection and template generation details differ from the native implementations. Host IDE/terminal/file-manager launches depend on GUI/session availability; they open on the host, not on the remote device. Remote project URLs may need their own network binding and firewall rules; this server does not expose or proxy other dev-server ports. The frontend/Tauri build and real cross-platform browser smoke tests must be run before using this as a production release.
