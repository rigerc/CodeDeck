import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { within, scanDirectory, candidateFingerprint, diskUsage, identity } from './storage.mjs';
import { git, gitAction, inspect, discover, clone, createTemplate, editors, launch, terminal, openTarget } from './projects.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const fail = (message, status = 400) => Object.assign(Error(message), { status });
const equal = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && timingSafeEqual(x, y); };
const active = s => ['starting', 'running', 'stopping'].includes(s);
const now = () => new Date().toISOString();
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json' };
const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
async function body(req) { if (!String(req.headers['content-type'] || '').startsWith('application/json'))
    throw fail('Expected JSON', 415); let n = 0; const chunks = []; for await (const c of req) {
    n += c.length;
    if (n > 8 * 1024 * 1024)
        throw fail('Request too large', 413);
    chunks.push(c);
} try {
    return JSON.parse(Buffer.concat(chunks).toString());
}
catch {
    throw fail('Invalid JSON');
} }
function parseArgs(argv) { const out = { roots: [], hosts: [] }; for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--lan', '--insecure-lan', '--managed-stdin'].includes(a)) {
        out[a.slice(2).replaceAll('-', '_')] = true;
        continue;
    }
    if (!['--port', '--root', '--data', '--dist', '--cert', '--key', '--allow-host'].includes(a) || !argv[i + 1])
        throw Error(`Unknown or incomplete argument: ${a}`);
    const v = argv[++i];
    if (a === '--root')
        out.roots.push(v);
    else if (a === '--allow-host')
        out.hosts.push(v);
    else
        out[a.slice(2)] = v;
} return out; }
export async function createCodeDeckServer(options = {}) {
    const port = Number(options.port ?? 8765), lan = Boolean(options.lan), tls = Boolean(options.cert && options.key), secret = options.secret ?? process.env.CODEDECK_LAN_PASSWORD;
    if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw Error('Invalid port');
    if (lan && (!secret || secret.length < 16))
        throw Error('LAN mode requires CODEDECK_LAN_PASSWORD of at least 16 characters');
    if (lan && !tls && !options.insecure_lan)
        throw Error('LAN mode requires --cert and --key (or explicit --insecure-lan for trusted test networks)');
    if (Boolean(options.cert) !== Boolean(options.key))
        throw Error('Both --cert and --key are required');
    const roots = await Promise.all((options.roots?.length ? options.roots : [process.cwd()]).map(async (r) => { const p = await fs.realpath(path.resolve(r)); if (!(await fs.stat(p)).isDirectory() || p === path.parse(p).root)
        throw Error('Choose a project directory, not an entire volume'); return p; }));
    const tlsOptions = tls ? { cert: await fs.readFile(options.cert), key: await fs.readFile(options.key) } : null;
    const dataDir = path.resolve(options.data || path.join(os.homedir(), '.codedeck-web'));
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(dataDir, 'codedeck.sqlite'));
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS scans (root TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS cleanup (id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS processes (id TEXT PRIMARY KEY, data TEXT NOT NULL);');
    const lockPath = path.join(dataDir, 'server.lock');
    let lock;
    try {
        lock = await fs.open(lockPath, 'wx', 0o600);
        await lock.writeFile(String(process.pid));
    }
    catch (e) {
        db.close();
        throw Error(`Data directory already locked (${lockPath}). Stop the other server; remove a stale lock only after checking its PID.`);
    }
    const token = randomBytes(32).toString('hex'), runMap = new Map(), jobs = new Map(), plans = new Map(), sse = new Set(), busyRoots = new Set();
    let scanning = 0, closing = false;
    const state = () => { const r = db.prepare('SELECT revision,data FROM state WHERE id=1').get(); return r ? { revision: r.revision, data: JSON.parse(r.data) } : { revision: 0, data: null }; };
    const processRows = () => db.prepare('SELECT data FROM processes ORDER BY rowid DESC LIMIT 100').all().map(r => JSON.parse(r.data));
    const persistRun = r => { db.prepare('INSERT INTO processes(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(r.id, JSON.stringify(r)); };
    for (const r of processRows())
        if (active(r.status)) {
            r.status = 'stopped';
            r.endedAt = now();
            r.logs = [...r.logs, '[CodeDeck] Previous backend ended; process may need manual inspection.'];
            persistRun(r);
        }
    const emit = (event, data) => { const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const r of sse) {
        if (r.writableLength > 1024 * 1024 || !r.write(frame)) {
            r.end();
            sse.delete(r);
        }
    } };
    const ipv4Number = ip => ip.split('.').reduce((n, x) => ((n << 8) | Number(x)) >>> 0, 0);
    const localInterfaces = Object.values(os.networkInterfaces()).flat().filter(x => x && x.family === 'IPv4' && !x.internal);
    const lanPeer = address => { const ip = String(address || '').replace(/^::ffff:/, ''); if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip))
        return false; return localInterfaces.some(n => ((ipv4Number(ip) & ipv4Number(n.netmask)) >>> 0) === ((ipv4Number(n.address) & ipv4Number(n.netmask)) >>> 0)); };
    const authFailures = new Map();
    const quarantineOperations = new Set();
    const allowedHostnames = new Set(['127.0.0.1', 'localhost', ...(lan ? Object.values(os.networkInterfaces()).flat().filter(x => x && x.family === 'IPv4').map(x => x.address) : []), ...(lan ? options.hosts || [] : [])]);
    const realData = await fs.realpath(dataDir);
    async function allowed(p) { if (typeof p !== 'string' || !path.isAbsolute(p))
        throw fail('Enter an absolute path on the CodeDeck host'); const real = await fs.realpath(p); if (!roots.some(r => within(r, real)) || within(realData, real) || real.split(path.sep).includes('.codedeck-quarantine'))
        throw fail('Path outside configured project roots', 403); if (!(await fs.stat(real)).isDirectory())
        throw fail('Expected a directory'); return real; }
    async function projectRoot(p) { const root = await allowed(p); if (within(root, realData))
        throw fail('Project may not contain the CodeDeck data directory'); const projects = state().data?.projects || []; if (!projects.some(x => path.resolve(x.path) === root || path.resolve(x.path) === path.resolve(p)))
        throw fail('Project is not registered', 403); return root; }
    function validateState(input) { if (!input || typeof input !== 'object' || !Array.isArray(input.projects) || !Array.isArray(input.editors) || !Array.isArray(input.workspaces) || !Array.isArray(input.projectTemplates) || !input.settings || typeof input.settings !== 'object')
        throw fail('Invalid configuration'); if (input.projects.length > 2000)
        throw fail('Too many projects'); const clean = structuredClone(input); delete clean.processHistory; delete clean.settings.githubToken; delete clean.settings.terminalCommandSecret; const ids = new Set(); for (const p of clean.projects) {
        if (!p || typeof p.id !== 'string' || typeof p.path !== 'string' || !path.isAbsolute(p.path) || !roots.some(r => within(r, path.resolve(p.path))) || within(realData, path.resolve(p.path)) || within(path.resolve(p.path), realData))
            throw fail('Project path must be inside an allowed root');
        if (ids.has(p.id))
            throw fail('Duplicate project ID');
        ids.add(p.id);
        if (!Array.isArray(p.commands) || !Array.isArray(p.todos))
            throw fail('Invalid project configuration');
    } return clean; }
    async function queueScan(root) { if ([...busyRoots].some(b => within(root, b) || within(b, root)))
        throw fail('Cleanup in progress', 409); const existing = [...jobs.values()].find(x => x.root === root && ['queued', 'running'].includes(x.status)); if (existing)
        return viewJob(existing); if (jobs.size >= 200) {
        for (const [id, j] of jobs)
            if (!['queued', 'running'].includes(j.status))
                jobs.delete(id);
    } if (jobs.size >= 200)
        throw fail('Scan queue full', 429); const j = { id: randomUUID(), root, status: 'queued', visited: 0, controller: new AbortController() }; jobs.set(j.id, j); pump(); return viewJob(j); }
    const viewJob = ({ controller, ...j }) => j;
    function pump() { for (const j of jobs.values()) {
        if (scanning >= 2 || closing)
            break;
        if (j.status !== 'queued')
            continue;
        j.status = 'running';
        scanning++;
        void scanDirectory(j.root, { signal: j.controller.signal, progress: n => { j.visited = n; } }).then(result => { if (j.controller.signal.aborted)
            throw Error('Cancelled'); db.prepare('INSERT INTO scans(root,data) VALUES(?,?) ON CONFLICT(root) DO UPDATE SET data=excluded.data').run(j.root, JSON.stringify(result)); j.status = 'completed'; emit('storage', { root: j.root }); }).catch(e => { j.status = j.controller.signal.aborted ? 'cancelled' : 'failed'; j.error = e.message; }).finally(() => { scanning--; pump(); });
    } }
    function invalidateScans(root) { for (const row of db.prepare('SELECT root FROM scans').all())
        if (within(root, row.root) || within(row.root, root))
            db.prepare('DELETE FROM scans WHERE root=?').run(row.root); }
    const getScan = root => { const r = db.prepare('SELECT data FROM scans WHERE root=?').get(root); return r ? JSON.parse(r.data) : null; };
    async function safeCandidate(root, c) { if (c.unsafe || !c.fingerprint)
        throw fail('Candidate contains protected content'); if ([...runMap.values()].some(r => active(r.record.status) && (within(root, r.root) || within(r.root, root))))
        throw fail('Project has an active managed process', 409); const projects = state().data?.projects || []; const target = path.resolve(root, c.path); if (projects.some(p => path.resolve(p.path) !== root && within(target, path.resolve(p.path))))
        throw fail('Candidate contains a registered project'); const gitRoot = (await git(root, ['rev-parse', '--show-toplevel'], { allowFailure: true }))?.trim(); if (!gitRoot || !roots.some(r => within(r, path.resolve(gitRoot))))
        throw fail('Cleanup requires a Git repository inside an allowed root so tracked files can be protected'); const tracked = await git(root, ['ls-files', '-z', '--', c.path.split(path.sep).join('/')]); if (tracked.length)
        throw fail('Candidate contains Git-tracked files'); if (await git(root, ['check-ignore', '--', './' + c.path.split(path.sep).join('/')], { allowFailure: true }) === null)
        throw fail('Candidate must be Git-ignored'); const current = await candidateFingerprint(root, c.path); if (current.fingerprint !== c.fingerprint)
        throw fail('Candidate changed since scan; rescan first', 409); return current; }
    function cleanupRecord(r) { db.prepare('INSERT INTO cleanup(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(r.id, JSON.stringify(r)); }
    async function quarantineRoot(root) { const parent = roots.filter(x => within(x, root)).sort((a, b) => b.length - a.length)[0]; const dir = path.join(parent, '.codedeck-quarantine'); await fs.mkdir(dir, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST')
        throw e; }); const s = await fs.lstat(dir); if (!s.isDirectory() || s.isSymbolicLink() || await fs.realpath(dir) !== dir)
        throw fail('Unsafe quarantine directory'); if (process.platform !== 'win32' && (s.uid !== process.getuid() || (s.mode & 0o077) !== 0))
        throw fail('Quarantine directory must be private to the server user'); return dir; }
    async function preview(a) { if (!Array.isArray(a.items) || a.items.length < 1 || a.items.length > 100)
        throw fail('Select 1–100 candidates'); const items = []; const seen = new Set(); for (const x of a.items) {
        const root = await projectRoot(x.root), scan = getScan(root), c = scan?.candidates.find(y => y.id === x.id);
        if (!c || scan.partial)
            throw fail('Missing or incomplete scan; rescan');
        const key = root + '\0' + c.path;
        if (seen.has(key))
            continue;
        seen.add(key);
        try {
            await safeCandidate(root, c);
            items.push({ root, ...c, eligible: true });
        }
        catch (e) {
            items.push({ root, ...c, eligible: false, reason: e.message });
        }
    } const id = randomUUID(), expiresAt = Date.now() + 5 * 60 * 1000; for (const [k, v] of plans)
        if (v.expiresAt < Date.now())
            plans.delete(k); if (plans.size >= 100)
        throw fail('Too many pending plans', 429); plans.set(id, { id, expiresAt, items }); return { id, expiresAt, items }; }
    async function executeCleanup(a) { const p = plans.get(a.planId); if (!p || p.expiresAt < Date.now())
        throw fail('Cleanup plan expired', 409); if (a.confirm !== 'QUARANTINE')
        throw fail('Explicit confirmation required'); plans.delete(p.id); const rootsToLock = [...new Set(p.items.filter(x => x.eligible).map(x => x.root))]; if (rootsToLock.some(root => [...busyRoots].some(b => within(root, b) || within(b, root))))
        throw fail('Another cleanup is active', 409); if (rootsToLock.some(root => [...jobs.values()].some(j => ['queued', 'running'].includes(j.status) && (within(root, j.root) || within(j.root, root)))))
        throw fail('Cancel or finish overlapping scans before cleanup', 409); rootsToLock.forEach(r => busyRoots.add(r)); const record = { id: randomUUID(), createdAt: now(), status: 'running', items: [] }; cleanupRecord(record); try {
        for (const c of p.items) {
            if (!c.eligible)
                continue;
            const item = { root: c.root, path: c.path, logicalBytes: c.logicalBytes, reclaimableBytes: c.reclaimableBytes, status: 'pending' };
            record.items.push(item);
            try {
                const checked = await safeCandidate(c.root, c);
                const q = await quarantineRoot(c.root);
                const target = path.join(q, randomUUID());
                if ((await fs.stat(q)).dev !== (await fs.stat(checked.target)).dev)
                    throw fail('Quarantine is on another volume; no destructive fallback');
                if ([...runMap.values()].some(r => active(r.record.status) && (within(c.root, r.root) || within(r.root, c.root))))
                    throw fail('Project became active');
                if (identity(await fs.lstat(checked.target)) !== checked.identity || await fs.realpath(checked.target) !== checked.target)
                    throw fail('Candidate changed');
                item.quarantinePath = target;
                item.originalIdentity = checked.identity;
                cleanupRecord(record);
                await fs.rename(checked.target, target);
                item.status = 'needs-review';
                cleanupRecord(record);
                invalidateScans(c.root);
                item.quarantineIdentity = identity(await fs.lstat(target));
                item.quarantineFingerprint = (await candidateFingerprint(q, path.basename(target))).fingerprint;
                item.status = 'quarantined';
            }
            catch (e) {
                if (item.status !== 'needs-review')
                    item.status = 'skipped';
                item.error = e.message;
            }
            cleanupRecord(record);
        }
        record.status = 'completed';
        return record;
    }
    finally {
        record.finishedAt = now();
        cleanupRecord(record);
        rootsToLock.forEach(r => busyRoots.delete(r));
        emit('storage', {});
    } }
    async function changeQuarantine(a, purge) { const operationKey = String(a.id) + ':' + String(a.index); if (quarantineOperations.has(operationKey))
        throw fail('Quarantine operation already running', 409); quarantineOperations.add(operationKey); try {
        if (a.confirm !== (purge ? 'PURGE' : 'RESTORE'))
            throw fail('Explicit confirmation required');
        const row = db.prepare('SELECT data FROM cleanup WHERE id=?').get(a.id);
        if (!row)
            throw fail('Unknown cleanup run', 404);
        const record = JSON.parse(row.data);
        const item = record.items[Number(a.index)];
        if (!item || item.status !== 'quarantined')
            throw fail('Item not quarantined');
        const q = await quarantineRoot(await allowed(item.root));
        const target = item.quarantinePath;
        if (!within(q, target) || path.dirname(target) !== q || !/^[a-f0-9-]{36}$/.test(path.basename(target)))
            throw fail('Invalid quarantine path');
        const s = await fs.lstat(target);
        if (!s.isDirectory() || s.isSymbolicLink() || identity(s) !== item.quarantineIdentity || await fs.realpath(target) !== target)
            throw fail('Quarantined item has changed');
        const fingerprint = await candidateFingerprint(q, path.basename(target));
        if (!item.quarantineFingerprint || fingerprint.fingerprint !== item.quarantineFingerprint)
            throw fail('Quarantined contents have changed; inspect manually');
        if (purge) {
            await fs.rm(target, { recursive: true, force: false });
            item.status = 'purged';
        }
        else {
            const dest = path.resolve(item.root, item.path);
            if (!within(item.root, dest) || dest === item.root || await fs.realpath(path.dirname(dest)) !== path.dirname(dest))
                throw fail('Unsafe restore path');
            if (await fs.lstat(dest).then(() => true, e => e.code === 'ENOENT' ? false : Promise.reject(e)))
                throw fail('Original path already exists');
            await fs.rename(target, dest);
            item.status = 'restored';
            invalidateScans(item.root);
        }
        cleanupRecord(record);
        emit('storage', {});
        return record;
    }
    finally {
        quarantineOperations.delete(operationKey);
    } }
    function append(r, stream, line) { const log = (stream === 'stderr' ? '[stderr] ' : '') + line.slice(0, 4000); r.record.logs.push(log); while (r.record.logs.length > 500 || r.record.logs.reduce((n, x) => n + x.length, 0) > 256000)
        r.record.logs.shift(); persistRun(r.record); emit('process-output', { runId: r.record.id, stream, line: line.slice(0, 4000) }); }
    async function start(a) { const root = await projectRoot(a.projectPath); if ([...busyRoots].some(b => within(root, b) || within(b, root)))
        throw fail('Cleanup in progress', 409); if (typeof a.runId !== 'string' || a.runId.length > 128 || runMap.has(a.runId) || db.prepare('SELECT id FROM processes WHERE id=?').get(a.runId))
        throw fail('Invalid or duplicate run ID'); if (typeof a.command !== 'string' || !a.command.trim() || a.command.length > 16000)
        throw fail('Invalid command'); if (runMap.size >= 32)
        throw fail('Too many active processes', 429); const project = state().data.projects.find(x => path.resolve(x.path) === root || path.resolve(x.path) === path.resolve(a.projectPath)); if (project?.commands?.some(c => c.command === a.command && c.imported && !c.trusted) && a.confirmTrusted !== true)
        throw fail('Imported command requires trust confirmation'); const cwd = await allowed(a.workingDir ? path.resolve(root, a.workingDir) : root); if (!within(root, cwd))
        throw fail('Working directory outside project'); const env = { ...process.env }; delete env.CODEDECK_LAN_PASSWORD; for (const [k, v] of Object.entries(a.env || {})) {
        if (typeof v !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
            throw fail('Invalid environment variable');
        env[k] = v;
    } if ([...busyRoots].some(b => within(root, b) || within(b, root)))
        throw fail('Cleanup in progress', 409); const child = spawn(a.command, { shell: true, cwd, env, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); const record = { id: a.runId, projectId: project?.id, commandId: a.commandId, workspaceId: a.workspaceId, label: String(a.label || a.command), command: a.command, status: 'starting', startedAt: now(), logs: [`$ ${a.command}`] }; const run = { child, root, record }; runMap.set(record.id, run); persistRun(record); for (const stream of ['stdout', 'stderr']) {
        let pending = '';
        child[stream].setEncoding('utf8');
        child[stream].on('data', chunk => { pending += chunk; const lines = pending.split(/\r?\n/); pending = lines.pop(); for (const line of lines)
            append(run, stream, line); if (pending.length > 4000) {
            append(run, stream, pending.slice(0, 4000));
            pending = '';
        } });
        child[stream].on('end', () => { if (pending)
            append(run, stream, pending); });
    } child.once('error', e => append(run, 'stderr', e.message)); child.once('close', (code) => { record.status = record.status === 'stopping' ? 'stopped' : code === 0 ? 'success' : 'failed'; record.exitCode = code ?? undefined; record.endedAt = now(); persistRun(record); runMap.delete(record.id); db.prepare("DELETE FROM processes WHERE id NOT IN (SELECT id FROM processes ORDER BY rowid DESC LIMIT 100) AND json_extract(data,'$.status') NOT IN ('running','starting','stopping')").run(); emit('process-exit', { runId: record.id, exitCode: code ?? undefined, success: code === 0 }); emit('processes', {}); }); await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); }); record.pid = child.pid; record.status = 'running'; persistRun(record); emit('processes', {}); return { pid: child.pid }; }
    function stop(pid) { const r = [...runMap.values()].find(r => r.child.pid === pid); if (!r)
        throw fail('Not a managed running process', 404); r.record.status = 'stopping'; persistRun(r.record); if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => { });
    }
    else {
        try {
            process.kill(-pid, 'SIGTERM');
        }
        catch {
            r.child.kill('SIGTERM');
        }
        const timer = setTimeout(() => { if (runMap.has(r.record.id))
            try {
                process.kill(-pid, 'SIGKILL');
            }
            catch { } }, 3000);
        timer.unref();
    } return null; }
    async function launchWorkspace(a) {
        if (a.confirm !== 'LAUNCH') throw fail('Explicit launch-set confirmation required');
        const current = state();
        if (a.revision !== current.revision) throw fail('Launch set configuration changed; refresh and review again', 409);
        const config = current.data;
        const workspace = config?.workspaces.find(w => w.id === a.id);
        if (!workspace || !Array.isArray(workspace.actions)) throw fail('Unknown launch set', 404);
        if (workspace.actions.length > 100) throw fail('Too many launch actions');
        const actions = [...workspace.actions].sort((a,b) => (a.order || 0) - (b.order || 0));
        const results = [];
        async function launchAction(action) {
            try {
                const project = config.projects.find(p => p.id === action.projectId);
                if (action.type === 'openUrl') {
                    if (!/^https?:\/\//i.test(action.url || '')) throw fail('Launch-set URL must be HTTP(S)');
                    await rpc('open_target', {target: action.url});
                } else {
                    if (!project) throw fail('Launch-set project no longer exists');
                    if (action.type === 'runCommand') {
                        const command = project.commands.find(c => c.id === action.commandId);
                        if (action.commandId && !command) throw fail('Saved command no longer exists');
                        const text = command?.command || action.command;
                        if (typeof text !== 'string' || !text.trim()) throw fail('Missing command');
                        // The caller must separately acknowledge that this launches the configured commands.
                        if (command?.imported && !command.trusted && a.confirmTrusted !== true) throw fail('Imported command requires trust confirmation');
                        await start({runId:randomUUID(), projectPath:project.path, command:text, commandId:command?.id, workspaceId:workspace.id, label:command?.label || text, workingDir:command?.workingDir, env:command?.env, confirmTrusted:a.confirmTrusted === true});
                    } else if (action.type === 'openEditor') {
                        const editor = config.editors.find(e => e.id === (action.editorId || project.preferredEditorId)) || config.editors.find(e => e.enabled);
                        if (!editor?.commandTemplate?.includes('{projectPath}')) throw fail('No valid editor configured');
                        await rpc('launch_template', {projectPath:project.path,projectName:project.name,commandTemplate:editor.commandTemplate});
                    } else if (action.type === 'openTerminal') await rpc('open_terminal', {projectPath:project.path,terminalCommand:config.settings.terminalCommand});
                    else if (action.type === 'openFileManager') await rpc('open_target', {target:await projectRoot(project.path)});
                    else throw fail('Unsupported launch-set action');
                }
                return {id:action.id, status:'started'};
            } catch (e) { return {id:action.id, status:'failed', error:e.message}; }
        }
        let pending = [];
        for (const action of actions) {
            if (action.runMode === 'parallel') { pending.push(launchAction(action)); continue; }
            results.push(...await Promise.all(pending)); pending = [];
            const result = await launchAction(action); results.push(result);
            if (result.status === 'failed') break;
        }
        results.push(...await Promise.all(pending));
        return {results};
    }
    async function rpc(command, a) { switch (command) {
        case 'set_application_language': return null;
        case 'get_desktop_directory': return roots[0];
        case 'detect_editors': return editors();
        case 'inspect_project': return inspect(await allowed(a.path));
        case 'scan_projects': return discover(await allowed(a.path));
        case 'clone_repository': return clone(await allowed(a.parentPath), a);
        case 'create_project_from_template': return createTemplate(await allowed(a.parentPath), a, allowed);
        case 'list_directories': {
            const root = a.path ? await allowed(a.path) : roots[0];
            const dirs = (await fs.readdir(root, { withFileTypes: true })).filter(x => x.isDirectory() && !x.isSymbolicLink() && !x.name.startsWith('.')).map(x => ({ name: x.name, path: path.join(root, x.name) })).slice(0, 500);
            return { path: root, parent: roots.some(r => within(r, path.dirname(root))) ? path.dirname(root) : null, roots, dirs };
        }
        case 'launch_template': {
            const root = await projectRoot(a.projectPath);
            return launch(String(a.commandTemplate).replaceAll('{projectPath}', root).replaceAll('{projectName}', String(a.projectName)), root);
        }
        case 'open_terminal': return terminal(await projectRoot(a.projectPath), a.terminalCommand);
        case 'open_target': {
            if (/^https?:\/\//i.test(a.target)) {
                const u = new URL(a.target);
                if (u.username || u.password)
                    throw fail('URL credentials not allowed');
                return openTarget(u.href);
            }
            return openTarget(await allowed(a.target));
        }
        case 'start_process': return start(a);
        case 'stop_process': return stop(a.pid);
        default:
            if (/^git_/.test(command)) {
                const root = await projectRoot(a.projectPath);
                const top = (await git(root, ['rev-parse', '--show-toplevel'], { allowFailure: true }))?.trim();
                if (top && !roots.some(r => within(r, path.resolve(top))))
                    throw fail('Git root outside allowed project roots', 403);
                return gitAction(root, command, a);
            }
            throw fail('Unknown command', 404);
    } }
    const dist = path.resolve(options.dist || path.join(here, '..', 'dist'));
    async function route(req, res) {
        const host = req.headers.host || '';
        const address = server.address();
        const actualPort = typeof address === 'object' ? address.port : port;
        let hostname;
        try {
            const parsed = new URL(`${tls ? 'https' : 'http'}://${host}`);
            hostname = parsed.hostname;
            if (parsed.username || parsed.password || parsed.port !== String(actualPort) && !(actualPort === (tls ? 443 : 80) && !parsed.port) || !allowedHostnames.has(hostname))
                throw Error();
        }
        catch {
            return json(res, 403, { error: 'Unapproved Host header' });
        }
        const origin = `${tls ? 'https' : 'http'}://${host}`;
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
        if (!local) {
            if (!lan || !lanPeer(req.socket.remoteAddress))
                return json(res, 403, { error: 'Only loopback and directly attached LAN subnets are allowed' });
            const peer = req.socket.remoteAddress;
            const failures = authFailures.get(peer);
            if (failures && failures.count >= 10 && Date.now() - failures.since < 60000)
                return json(res, 429, { error: 'Too many failed authentication attempts; retry in one minute' });
            const basic = req.headers.authorization;
            const expected = 'Basic ' + Buffer.from(`codedeck:${secret}`).toString('base64');
            if (!equal(basic, expected)) {
                if (authFailures.size > 1024)
                    authFailures.clear();
                const previous = authFailures.get(peer);
                authFailures.set(peer, previous && Date.now() - previous.since < 60000 ? { since: previous.since, count: previous.count + 1 } : { since: Date.now(), count: 1 });
                res.setHeader('WWW-Authenticate', 'Basic realm="CodeDeck local network", charset="UTF-8"');
                return json(res, 401, { error: 'LAN access credential required' });
            }
            authFailures.delete(peer);
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://api.github.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
        if (req.headers.origin && req.headers.origin !== origin || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']))
            return json(res, 403, { error: 'Cross-origin request rejected' });
        const u = new URL(req.url, origin), p = u.pathname, m = req.method;
        if (p === '/api/v1/session' && m === 'GET')
            return json(res, 200, { token, roots, lan, tls, addresses: lan ? localInterfaces.map(n => `${tls ? 'https' : 'http'}://${n.address}:${actualPort}`) : [], localAddress: `${tls ? 'https' : 'http'}://127.0.0.1:${actualPort}` });
        if (p.startsWith('/api/')) {
            const queryToken = p === '/api/v1/events' && m === 'GET' ? u.searchParams.get('token') : null;
            if (!equal(req.headers['x-codedeck-token'], token) && !equal(queryToken, token))
                return json(res, 403, { error: 'Missing request token' });
            if (m === 'POST' || m === 'PUT') {
                if (req.headers.origin !== origin)
                    throw fail('Exact Origin required', 403);
            }
            if (p === '/api/v1/state' && m === 'GET')
                return json(res, 200, { ...state(), processes: processRows() });
            if (p === '/api/v1/state' && m === 'PUT') {
                const a = await body(req), s = state();
                if (a.revision !== s.revision)
                    throw fail('Configuration changed in another client. Reload before saving.', 409);
                const clean = validateState(a.data);
                db.prepare('INSERT INTO state(id,revision,data) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data').run(s.revision + 1, JSON.stringify(clean));
                emit('state', { revision: s.revision + 1 });
                return json(res, 200, { revision: s.revision + 1 });
            }
            if (p === '/api/v1/rpc' && m === 'POST') {
                const a = await body(req);
                return json(res, 200, { result: await rpc(a.command, a.args || {}) ?? null });
            }
            if (p === '/api/v1/workspaces/launch' && m === 'POST')
                return json(res, 200, await launchWorkspace(await body(req)));
            if (p === '/api/v1/processes' && m === 'GET')
                return json(res, 200, processRows());
            if (p === '/api/v1/events' && m === 'GET') {
                res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
                res.write(': connected\n\n');
                sse.add(res);
                req.on('close', () => sse.delete(res));
                return;
            }
            if (p === '/api/v1/storage/summary' && m === 'GET') {
                const list = [];
                for (const project of state().data?.projects || []) {
                    try {
                        const root = await allowed(project.path), s = getScan(root);
                        if (s)
                            list.push({ projectId: project.id, logicalBytes: s.logicalBytes, allocatedBytes: s.allocatedBytes, partial: s.partial, scannedAt: s.scannedAt });
                    }
                    catch { }
                }
                return json(res, 200, list);
            }
            if (p === '/api/v1/storage/overview' && m === 'GET') {
                const projects = state().data?.projects || [];
                const scans = [], disks = [];
                const devices = new Set();
                for (const project of projects) {
                    try {
                        const root = await allowed(project.path);
                        const s = getScan(root);
                        if (s)
                            scans.push({ ...s, projectId: project.id });
                        const disk = await diskUsage(root);
                        if (!devices.has(disk.device)) {
                            devices.add(disk.device);
                            disks.push(disk);
                        }
                    }
                    catch { }
                }
                if (!disks.length)
                    for (const r of roots)
                        try {
                            const disk = await diskUsage(r);
                            if (!devices.has(disk.device)) {
                                devices.add(disk.device);
                                disks.push(disk);
                            }
                        }
                        catch { }
                return json(res, 200, { scans, disks, jobs: [...jobs.values()].map(viewJob), cleanup: db.prepare('SELECT data FROM cleanup ORDER BY rowid DESC LIMIT 100').all().map(r => JSON.parse(r.data)) });
            }
            if (p === '/api/v1/storage/scan-all' && m === 'POST') {
                await body(req);
                const results = [];
                const seen = new Set();
                for (const project of state().data?.projects || []) {
                    try {
                        const root = await projectRoot(project.path);
                        if (seen.has(root)) continue;
                        seen.add(root);
                        results.push({ projectId: project.id, job: await queueScan(root) });
                    } catch (e) { results.push({ projectId: project.id, error: e.message }); }
                }
                return json(res, 202, { results });
            }
            if (p === '/api/v1/storage/scan' && m === 'POST') {
                const a = await body(req);
                return json(res, 202, await queueScan(await projectRoot(a.root)));
            }
            if (p === '/api/v1/storage/cancel' && m === 'POST') {
                const a = await body(req), j = jobs.get(a.id);
                if (!j)
                    throw fail('Unknown scan');
                j.controller.abort();
                if (j.status === 'queued')
                    j.status = 'cancelled';
                return json(res, 200, viewJob(j));
            }
            if (p === '/api/v1/storage/preview' && m === 'POST')
                return json(res, 200, await preview(await body(req)));
            if (p === '/api/v1/storage/execute' && m === 'POST')
                return json(res, 200, await executeCleanup(await body(req)));
            if (p === '/api/v1/storage/restore' && m === 'POST')
                return json(res, 200, await changeQuarantine(await body(req), false));
            if (p === '/api/v1/storage/purge' && m === 'POST')
                return json(res, 200, await changeQuarantine(await body(req), true));
            return json(res, 404, { error: 'Unknown API endpoint' });
        }
        if (m !== 'GET' && m !== 'HEAD')
            return json(res, 405, { error: 'Method not allowed' });
        let pathname = decodeURIComponent(p);
        const gpuiAsset = pathname === '/gpui' || pathname.startsWith('/gpui/');
        if (gpuiAsset) {
            if (pathname === '/gpui' || pathname === '/gpui/') pathname = '/gpui/index.html';
            // Permit WASM compilation only on the experimental GPUI document. Do not relax the existing React CSP.
            res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
        }
        let file = path.resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname));
        if (!within(dist, file) || gpuiAsset && !within(path.join(dist, 'gpui'), file))
            throw fail('Invalid asset path', 403);
        if (!await fs.stat(file).then(s => s.isFile(), () => false)) {
            if (gpuiAsset || path.extname(pathname))
                return json(res, 404, { error: 'Asset not found' });
            file = path.join(dist, 'index.html');
        }
        let content;
        try {
            const real = await fs.realpath(file);
            if (!within(await fs.realpath(dist), real) || gpuiAsset && !within(path.join(await fs.realpath(dist), 'gpui'), real))
                throw fail('Asset outside dist', 403);
            content = await fs.readFile(real);
        }
        catch {
            return json(res, 503, { error: 'Frontend not built. Run pnpm build first.' });
        }
        if (!gpuiAsset && path.basename(file) === 'index.html')
            content = Buffer.from(content.toString().replace('<head>', '<head><meta name="codedeck-runtime" content="web">'));
        res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': file.includes(`${path.sep}assets${path.sep}`) ? 'public,max-age=3600' : 'no-store' });
        res.end(m === 'HEAD' ? undefined : content);
    }
    const listener = (req, res) => { void route(req, res).catch(e => { if (res.headersSent) {
        res.end();
        return;
    } json(res, e.status || 400, { error: String(e.message || e).slice(0, 2000) }); }); };
    const server = tls ? https.createServer(tlsOptions, listener) : http.createServer(listener);
    server.requestTimeout = 180000;
    server.headersTimeout = 10000;
    const heartbeat = setInterval(() => { for (const r of sse) {
        if (!r.write(': heartbeat\n\n')) {
            r.end();
            sse.delete(r);
        }
    } }, 15000);
    heartbeat.unref();
    async function close() { if (closing)
        return; closing = true; clearInterval(heartbeat); for (const j of jobs.values())
        j.controller.abort(); for (const r of sse)
        r.end(); for (const r of runMap.values())
        try {
            stop(r.child.pid);
        }
        catch { } await new Promise(resolve => server.close(resolve)); server.closeAllConnections?.(); for (let i = 0; i < 100 && (scanning || runMap.size); i++)
        await new Promise(r => setTimeout(r, 50)); if (scanning || runMap.size)
        throw Error('Jobs still active; server lock retained'); db.close(); await lock.close(); await fs.unlink(lockPath); }
    try {
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', resolve); });
    }
    catch (e) {
        clearInterval(heartbeat);
        db.close();
        await lock.close();
        await fs.unlink(lockPath);
        throw e;
    }
    return { server, close, roots, url: `${tls ? 'https' : 'http'}://127.0.0.1:${server.address().port}`, lan };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const options = parseArgs(process.argv.slice(2));
        options.secret = process.env.CODEDECK_LAN_PASSWORD;
        delete process.env.CODEDECK_LAN_PASSWORD;
        const instance = await createCodeDeckServer(options);
        console.log(`CodeDeck: ${instance.url}\nAllowed project roots: ${instance.roots.join(', ')}`);
        if (instance.lan) {
            const port = instance.server.address().port;
            for (const info of Object.values(os.networkInterfaces()).flat())
                if (info?.family === 'IPv4' && !info.internal)
                    console.log(`LAN: ${instance.url.startsWith('https') ? 'https' : 'http'}://${info.address}:${port} (username: codedeck)`);
            if (!instance.url.startsWith('https'))
                console.warn('WARNING: HTTP LAN credentials and commands are unencrypted. Trusted test network only.');
        }
        let shuttingDown = false;
        const shutdown = () => {
            if (shuttingDown) return;
            shuttingDown = true;
            void instance.close().then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
        };
        for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, shutdown);
        if (options.managed_stdin) {
            // A private pipe owned by the native launcher. Parent exit (including crash) closes it.
            process.stdin.once('end', shutdown);
            process.stdin.once('error', shutdown);
            process.stdin.resume();
        }
    }
    catch (e) {
        console.error(e.message);
        process.exitCode = 1;
    }
}
