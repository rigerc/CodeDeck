import http from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createCodeDeckServer } from '../server/index.mjs';
import { scanDirectory, candidateFingerprint, diskUsage } from '../server/storage.mjs';
import { parseStatus } from '../server/projects.mjs';
const delay = ms => new Promise(r => setTimeout(r, ms));
async function until(fn) { for (let i = 0; i < 200; i++) {
    const value = await fn();
    if (value)
        return value;
    await delay(25);
} throw Error('Timed out waiting for operation'); }
async function fixture(t) { const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'codedeck-test-'))); const cleanup = {}; t.after(async () => { await cleanup.server?.close(); await fs.rm(base, { recursive: true, force: true }); }); const root = path.join(base, 'workspace'), project = path.join(root, 'demo'); await fs.mkdir(project, { recursive: true }); await fs.writeFile(path.join(project, 'package.json'), JSON.stringify({ scripts: { test: 'node --version' }, dependencies: { react: '19' } })); await fs.writeFile(path.join(project, '.gitignore'), 'node_modules/\ndist/\nbuild/\n'); for (const d of ['node_modules', 'dist', 'build'])
    await fs.mkdir(path.join(project, d)); await fs.writeFile(path.join(project, 'node_modules', 'dependency.txt'), Buffer.alloc(4096, 1)); await fs.writeFile(path.join(project, 'dist', '.env'), 'SECRET=x'); await fs.writeFile(path.join(project, 'build', 'tracked.txt'), 'keep me'); execFileSync('git', ['init', '-q', project]); execFileSync('git', ['-C', project, 'add', 'package.json', '.gitignore']); execFileSync('git', ['-C', project, 'add', '-f', 'build/tracked.txt']); const config = { version: '1', projects: [{ id: 'p1', name: 'demo', path: project, commands: [], todos: [] }], editors: [], workspaces: [], projectTemplates: [], settings: { githubToken: 'must-not-persist' } }; return { base, root, project, config, cleanup }; }
async function client(instance) { const origin = instance.url; const sess = await fetch(origin + '/api/v1/session'); assert.equal(sess.status, 200); const { token } = await sess.json(); const call = async (route, method = 'GET', data, expected = 200) => { const res = await fetch(origin + '/api/v1' + route, { method, headers: { 'X-CodeDeck-Token': token, ...(data !== undefined ? { 'Content-Type': 'application/json', Origin: origin } : {}) }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}) }); const value = await res.json(); assert.equal(res.status, expected, JSON.stringify(value)); return value; }; return { origin, token, call }; }
async function waitScan(call, root) { await call('/storage/scan', 'POST', { root }, 202); return until(async () => { const v = await call('/storage/overview'); const j = v.jobs.filter(x => x.root === root).at(-1); if (j?.status === 'failed')
    throw Error(j.error); return j?.status === 'completed' && v.scans.find(x => x.root === root); }); }
test('filesystem accounting, classification, hardlinks, symlinks and protected content', async (t) => { const f = await fixture(t); await fs.link(path.join(f.project, 'node_modules', 'dependency.txt'), path.join(f.project, 'copy.txt')); if (process.platform !== 'win32')
    await fs.symlink(f.base, path.join(f.project, 'outside')); const s = await scanDirectory(f.project); assert.equal(s.partial, false); const dep = s.candidates.find(x => x.path === 'node_modules'); assert.equal(dep.logicalBytes, 4096); assert.equal(dep.reclaimableBytes, 0); assert.equal(dep.unsafe, false); assert.equal(s.candidates.find(x => x.path === 'dist').unsafe, true); assert.equal((await candidateFingerprint(f.project, 'node_modules')).fingerprint, dep.fingerprint); assert.ok((await diskUsage(f.project)).totalBytes > 0); await fs.writeFile(path.join(f.project, 'node_modules', 'new'), 'change'); assert.notEqual((await candidateFingerprint(f.project, 'node_modules')).fingerprint, dep.fingerprint); });
test('Git porcelain parser handles rename and conflict', () => { const files = parseStatus('R  new.txt\0old.txt\0UU merge.txt\0?? new file.txt\0'); assert.equal(files.length, 3); assert.ok(files.find(x => x.path === 'merge.txt').conflicted); assert.ok(files.find(x => x.path === 'new file.txt').untracked); });
test('loopback API: security, configuration CAS, Git, process, scans, protected cleanup, restore and purge', async (t) => {
    const f = await fixture(t);
    const server = await createCodeDeckServer({ port: 0, roots: [f.root], data: path.join(f.base, 'data') });
    f.cleanup.server = server;
    const { call, origin, token } = await client(server);
    assert.equal((await fetch(origin + '/api/v1/state')).status, 403);
    assert.equal(await new Promise((resolve, reject) => { http.get(origin + '/api/v1/session', { headers: { Host: 'evil.example:' + server.server.address().port } }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject); }), 403);
    assert.equal((await fetch(origin + '/api/v1/state', { headers: { Origin: 'https://evil.example', 'X-CodeDeck-Token': token } })).status, 403);
    assert.equal((await fetch(origin + '/api/v1/state', { method: 'PUT', headers: { 'X-CodeDeck-Token': token, 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const state = await call('/state', 'PUT', { revision: 0, data: f.config });
    assert.equal(state.revision, 1);
    const loaded = await call('/state');
    assert.equal(loaded.data.settings.githubToken, undefined);
    await call('/state', 'PUT', { revision: 0, data: f.config }, 409);
    await call('/rpc', 'POST', { command: 'inspect_project', args: { path: f.base } }, 403);
    const inspect = await call('/rpc', 'POST', { command: 'inspect_project', args: { path: f.project } });
    assert.equal(inspect.result.isGit, true);
    assert.ok(inspect.result.frameworks.includes('React'));
    await call('/rpc', 'POST', { command: 'git_status', args: { projectPath: f.project } });
    await call('/rpc', 'POST', { command: 'stop_process', args: { pid: process.pid } }, 404);
    await call('/rpc', 'POST', { command: 'start_process', args: { runId: 'test-process', projectPath: f.project, command: 'node -e "console.log(12345)"' } });
    const run = await until(async () => { const p = (await call('/processes')).find(x => x.id === 'test-process'); return p?.status === 'success' && p; });
    assert.ok(run.logs.some(x => x === '12345'));
    let s = await waitScan(call, f.project);
    const plan = await call('/storage/preview', 'POST', { items: s.candidates.map(c => ({ root: s.root, id: c.id })) });
    assert.equal(plan.items.find(c => c.path === 'node_modules').eligible, true, JSON.stringify(plan.items));
    assert.equal(plan.items.find(c => c.path === 'build').eligible, false);
    assert.equal(plan.items.find(c => c.path === 'dist').eligible, false);
    await call('/storage/execute', 'POST', { planId: plan.id, confirm: 'NO' }, 400);
    const result = await call('/storage/execute', 'POST', { planId: plan.id, confirm: 'QUARANTINE' });
    assert.equal(result.items[0].status, 'quarantined');
    await assert.rejects(fs.stat(path.join(f.project, 'node_modules')));
    assert.equal(await fs.readFile(path.join(f.project, 'build', 'tracked.txt'), 'utf8'), 'keep me');
    await call('/storage/restore', 'POST', { id: result.id, index: 0, confirm: 'RESTORE' });
    assert.equal((await fs.stat(path.join(f.project, 'node_modules', 'dependency.txt'))).size, 4096);
    s = await waitScan(call, f.project);
    let c = s.candidates.find(x => x.path === 'node_modules');
    let stale = await call('/storage/preview', 'POST', { items: [{ root: s.root, id: c.id }] });
    await fs.writeFile(path.join(f.project, 'node_modules', 'changed'), 'new');
    const skipped = await call('/storage/execute', 'POST', { planId: stale.id, confirm: 'QUARANTINE' });
    assert.equal(skipped.items[0].status, 'skipped');
    assert.ok(await fs.stat(path.join(f.project, 'node_modules', 'changed')));
    s = await waitScan(call, f.project);
    c = s.candidates.find(x => x.path === 'node_modules');
    const fresh = await call('/storage/preview', 'POST', { items: [{ root: s.root, id: c.id }] });
    const q = await call('/storage/execute', 'POST', { planId: fresh.id, confirm: 'QUARANTINE' });
    await call('/storage/purge', 'POST', { id: q.id, index: 0, confirm: 'PURGE' });
    assert.equal((await call('/storage/overview')).cleanup.find(r => r.id === q.id).items[0].status, 'purged');
});
test('LAN requires credentials and TLS unless explicitly insecure', async (t) => { const f = await fixture(t); const options = { port: 0, roots: [f.root], data: path.join(f.base, 'data'), lan: true }; await assert.rejects(createCodeDeckServer(options), /PASSWORD/); await assert.rejects(createCodeDeckServer({ ...options, secret: 'a-strong-lan-password' }), /cert/); const server = await createCodeDeckServer({ ...options, secret: 'a-strong-lan-password', insecure_lan: true }); f.cleanup.server = server; const ip = Object.values(os.networkInterfaces()).flat().find(x => x?.family === 'IPv4' && !x.internal)?.address; if (!ip) {
    t.skip('No non-loopback interface');
    return;
} const url = `http://${ip}:${server.server.address().port}`; const auth = 'Basic ' + Buffer.from('codedeck:a-strong-lan-password').toString('base64'); assert.equal((await fetch(url + '/api/v1/session')).status, 401); assert.equal((await fetch(url + '/api/v1/session', { headers: { Authorization: 'Basic bad' } })).status, 401); const res = await fetch(url + '/api/v1/session', { headers: { Authorization: auth } }); assert.equal(res.status, 200); const { token } = await res.json(); assert.equal((await fetch(url + '/api/v1/state', { headers: { Authorization: auth, 'X-CodeDeck-Token': token } })).status, 200); assert.equal((await fetch(url + '/api/v1/state', { headers: { Authorization: auth, 'X-CodeDeck-Token': token, Origin: 'https://evil.example' } })).status, 403); });
test('static asset serving, runtime marker, SQLite persistence and server lock', async (t) => {
    const f = await fixture(t);
    const data = path.join(f.base, 'data'), dist = path.join(f.base, 'dist');
    await fs.mkdir(dist);
    await fs.writeFile(path.join(dist, 'index.html'), '<!doctype html><html><head></head><body>CodeDeck test</body></html>');
    const first = await createCodeDeckServer({ port: 0, roots: [f.root], data, dist });
    f.cleanup.server = first;
    const html = await fetch(first.url + '/');
    assert.equal(html.status, 200);
    assert.match(await html.text(), /codedeck-runtime/);
    assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    await assert.rejects(createCodeDeckServer({ port: 0, roots: [f.root], data, dist }), /locked/);
    const { call } = await client(first);
    await call('/state', 'PUT', { revision: 0, data: f.config });
    await first.close();
    const second = await createCodeDeckServer({ port: 0, roots: [f.root], data, dist });
    f.cleanup.server = second;
    const restored = await client(second);
    const saved = await restored.call('/state');
    assert.equal(saved.revision, 1);
    assert.equal(saved.data.projects[0].name, 'demo');
});
test('process stop is limited to the owned registry and cleanup blocks active managed projects', async (t) => {
    const f = await fixture(t);
    const server = await createCodeDeckServer({ port: 0, roots: [f.root], data: path.join(f.base, 'data') });
    f.cleanup.server = server;
    const { call } = await client(server);
    await call('/state', 'PUT', { revision: 0, data: f.config });
    const s = await waitScan(call, f.project), candidate = s.candidates.find(c => c.path === 'node_modules');
    const run = await call('/rpc', 'POST', { command: 'start_process', args: { runId: 'long-run', projectPath: f.project, command: 'node -e "setInterval(()=>{},1000)"' } });
    const p = await call('/storage/preview', 'POST', { items: [{ root: s.root, id: candidate.id }] });
    assert.equal(p.items[0].eligible, false);
    assert.match(p.items[0].reason, /active managed process/);
    await call('/rpc', 'POST', { command: 'stop_process', args: { pid: run.result.pid } });
    await until(async () => { const r = (await call('/processes')).find(r => r.id === 'long-run'); return r?.status === 'stopped'; });
});

test('GPUI WASM assets use scoped CSP and MIME without weakening the React frontend or API', async (t) => {
    const f = await fixture(t), dist = path.join(f.base, 'dist');
    await fs.mkdir(path.join(dist, 'gpui', 'wasm'), { recursive: true });
    await fs.mkdir(path.join(dist, 'gpui', 'fonts'), { recursive: true });
    await fs.writeFile(path.join(dist, 'index.html'), '<html><head></head><body>React fallback</body></html>');
    await fs.writeFile(path.join(dist, 'gpui', 'index.html'), '<html><head></head><body>GPUI fixture</body></html>');
    await fs.writeFile(path.join(dist, 'gpui', 'wasm', 'codedeck_gpui_bg.wasm'), Buffer.from([0,97,115,109,1,0,0,0]));
    await fs.writeFile(path.join(dist, 'gpui', 'fonts', 'example.ttf'), 'fixture');
    const instance = await createCodeDeckServer({ port:0, roots:[f.root], data:path.join(f.base,'data'), dist });
    f.cleanup.server = instance;
    const get = p => fetch(instance.url + p);
    for (const p of ['/gpui','/gpui/','/gpui/index.html']) {
        const page = await get(p);
        assert.equal(page.status, 200);
        assert.match(page.headers.get('content-security-policy'), /'wasm-unsafe-eval'/);
        assert.doesNotMatch(page.headers.get('content-security-policy'), /'unsafe-eval'/);
        assert.match(await page.text(), /GPUI fixture/);
    }
    const fallback = await get('/');
    assert.doesNotMatch(fallback.headers.get('content-security-policy'), /wasm-unsafe-eval/);
    assert.match(await fallback.text(), /React fallback/);
    const wasm = await get('/gpui/wasm/codedeck_gpui_bg.wasm');
    assert.equal(wasm.headers.get('content-type'), 'application/wasm');
    assert.equal((await get('/gpui/fonts/example.ttf')).headers.get('content-type'), 'font/ttf');
    assert.equal((await get('/gpui/wasm/missing.wasm')).status, 404);
    assert.equal((await get('/gpui/missing')).status, 404);
    assert.equal((await get('/gpui/%2e%2e%2findex.html')).status, 403);
    assert.equal((await get('/api/v1/state')).status, 403);
    assert.equal((await fetch(instance.url + '/gpui/', {headers:{Origin:'https://evil.example'}})).status,403);
});

test('desktop session metadata and bulk scans retain authorization and report per-project errors', async t => {
    const f = await fixture(t);
    const server = await createCodeDeckServer({port: 0, roots: [f.root], data: path.join(f.base, 'data')});
    f.cleanup.server = server;
    const {call, origin, token} = await client(server);
    const session = await (await fetch(origin + '/api/v1/session')).json();
    assert.equal(session.localAddress, origin);
    assert.deepEqual(session.addresses, []);
    assert.equal(session.lan, false);
    await call('/state', 'PUT', {revision: 0, data: f.config});
    assert.equal((await fetch(origin + '/api/v1/storage/scan-all', {method:'POST', headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'})).status,403);
    assert.equal((await fetch(origin + '/api/v1/storage/scan-all', {method:'POST', headers:{Origin:'https://evil.example','X-CodeDeck-Token':token,'Content-Type':'application/json'},body:'{}'})).status,403);
    const result = await call('/storage/scan-all','POST',{},202);
    assert.equal(result.results.length,1);
    assert.equal(result.results[0].projectId,'p1');
    assert.ok(result.results[0].job.id);
    await until(async () => (await call('/storage/overview')).scans.length > 0);
});

test('managed desktop sidecar exits on parent pipe closure and releases data lock', async t => {
    const f = await fixture(t);
    const {spawn} = await import('node:child_process');
    const {fileURLToPath} = await import('node:url');
    const data = path.join(f.base, 'managed-data');
    const child = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url)), '--root', f.root, '--data', data, '--port', '0', '--managed-stdin'], {stdio:['pipe','pipe','pipe']});
    t.after(() => { if (child.exitCode === null) child.kill(); });
    let output = '', errors = '';
    child.stdout.on('data', b => output += b); child.stderr.on('data', b => errors += b);
    await until(() => output.match(/CodeDeck: http:\/\/127\.0\.0\.1:\d+/));
    const origin = output.match(/CodeDeck: (http:\/\/127\.0\.0\.1:\d+)/)[1];
    assert.equal((await fetch(origin + '/api/v1/session')).status, 200);
    child.stdin.end();
    await until(() => child.exitCode !== null);
    assert.equal(child.exitCode, 0, errors);
    await assert.rejects(fs.access(path.join(data, 'server.lock')));
});

test('launch sets use registered projects and saved commands with explicit trust confirmation', async t => {
    const f = await fixture(t);
    f.config.projects[0].commands = [{id:'cmd',label:'hello',command:'node -e "console.log(42)"',env:{},imported:true,trusted:false}];
    f.config.workspaces = [{id:'w',name:'test',actions:[{id:'a',type:'runCommand',projectId:'p1',commandId:'cmd',order:0,runMode:'sequence'}]}];
    const server = await createCodeDeckServer({port:0, roots:[f.root], data:path.join(f.base,'data')});
    f.cleanup.server = server;
    const {call} = await client(server);
    await call('/state','PUT',{revision:0,data:f.config});
    await call('/workspaces/launch','POST',{id:'w'},400);
    await call('/workspaces/launch','POST',{id:'w',confirm:'LAUNCH',revision:0},409);
    const refused=await call('/workspaces/launch','POST',{id:'w',confirm:'LAUNCH',revision:1});
    assert.equal(refused.results[0].status,'failed');
    assert.equal((await call('/processes')).length,0);
    const launched=await call('/workspaces/launch','POST',{id:'w',confirm:'LAUNCH',confirmTrusted:true,revision:1});
    assert.equal(launched.results[0].status,'started');
    const run=await until(async()=>{const p=(await call('/processes')).find(p=>p.workspaceId==='w');return p?.status==='success'&&p;});
    assert.ok(run.logs.includes('42'));
});
