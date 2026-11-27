import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { within } from './storage.mjs';
const exec = promisify(execFile);
export async function git(root, args, { allowFailure = false } = {}) { try {
    return (await exec('git', ['-c', 'core.quotepath=false', '-C', root, ...args], { encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_LITERAL_PATHSPECS: args[0] === 'check-ignore' ? '0' : '1' } })).stdout;
}
catch (e) {
    if (allowFailure)
        return null;
    throw Error((e.stderr || e.message).trim().slice(0, 2000));
} }
const trimmed = async (root, args) => (await git(root, args, { allowFailure: true }))?.trim() || undefined;
const markerList = ['.git', 'package.json', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'pyproject.toml', 'requirements.txt', 'go.mod', 'pubspec.yaml', 'composer.json', 'Gemfile', 'Package.swift', 'CMakeLists.txt', 'Makefile', 'Dockerfile', 'compose.yml', 'compose.yaml', 'docker-compose.yml', 'docker-compose.yaml'];
export async function inspect(root) {
    const names = await fs.readdir(root);
    const markers = names.filter(n => markerList.includes(n) || /\.(sln|csproj)$/.test(n));
    let pkg = {};
    try {
        pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
    }
    catch { }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const packageManager = names.includes('pnpm-lock.yaml') ? 'pnpm' : names.includes('yarn.lock') ? 'yarn' : names.includes('bun.lock') ? 'bun' : markers.includes('package.json') ? 'npm' : undefined;
    const languages = [...(markers.includes('package.json') ? [deps.typescript ? 'TypeScript' : 'JavaScript'] : []), ...(markers.includes('Cargo.toml') ? ['Rust'] : []), ...(markers.includes('pom.xml') || markers.some(x => x.startsWith('build.gradle')) ? ['Java'] : []), ...(markers.some(x => ['pyproject.toml', 'requirements.txt'].includes(x)) ? ['Python'] : []), ...(markers.includes('go.mod') ? ['Go'] : []), ...(markers.includes('composer.json') ? ['PHP'] : []), ...(markers.includes('pubspec.yaml') ? ['Dart'] : []), ...(markers.some(x => /\.(sln|csproj)$/.test(x)) ? ['C#'] : [])];
    const frameworks = Object.keys({ react: 1, next: 1, vue: 1, nuxt: 1, svelte: 1, express: 1, vite: 1 }).filter(k => deps[k]).map(x => x[0].toUpperCase() + x.slice(1));
    const hasDocker = markers.some(x => /docker|compose/i.test(x));
    const isGit = Boolean(await trimmed(root, ['rev-parse', '--show-toplevel']));
    const status = isGit ? await gitStatus(root) : null;
    const raw = isGit ? await trimmed(root, ['log', '-1', '--format=%H%x00%s%x00%aI']) : null;
    const commit = raw?.split('\0');
    return { exists: true, languages, frameworks, tools: hasDocker ? ['Docker'] : [], packageManager, scripts: Object.keys(pkg.scripts || {}).map(name => ({ name, command: `${packageManager || 'npm'} run ${name}` })), isGit, branch: status?.branch, changedFiles: status?.files.length || 0, lastCommit: commit ? { hash: commit[0], message: commit[1], date: commit[2] } : undefined, hasDocker, markers };
}
export async function discover(root) { const found = []; let visited = 0; async function walk(dir, depth) { if (++visited > 2000 || depth > 5 || found.length >= 200)
    return; const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []); if (entries.some(e => markerList.includes(e.name) || /\.(sln|csproj)$/.test(e.name))) {
    const data = await inspect(dir);
    found.push({ name: path.basename(dir), path: dir, markers: data.markers, languages: data.languages, frameworks: data.frameworks, tools: data.tools, hasDocker: data.hasDocker });
    return;
} for (const e of entries) {
    if (e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.') && !['node_modules', 'target', 'dist', 'build', 'vendor', 'venv'].includes(e.name))
        await walk(path.join(dir, e.name), depth + 1);
} } await walk(root, 0); return found; }
export function parseStatus(raw) { const parts = raw.split('\0'), files = []; for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4)
        continue;
    const x = p[0], y = p[1], pair = x + y, untracked = pair === '??';
    files.push({ path: p.slice(3), indexStatus: x, workTreeStatus: y, staged: !untracked && x !== ' ' && x !== '?', unstaged: !untracked && y !== ' ' && y !== '?', untracked, conflicted: ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(pair) });
    if (['R', 'C'].includes(x))
        i++;
} return files.sort((a, b) => a.path.localeCompare(b.path)); }
async function operation(root) { for (const [p, o] of [['MERGE_HEAD', 'merge'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']]) {
    const r = await trimmed(root, ['rev-parse', '--git-path', p]);
    if (r && await fs.stat(path.resolve(root, r)).then(() => true, () => false))
        return o;
} return undefined; }
export async function gitStatus(root) { const branch = await trimmed(root, ['branch', '--show-current']) || await trimmed(root, ['rev-parse', '--short', 'HEAD']); const upstream = await trimmed(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']); const counts = upstream ? (await trimmed(root, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']))?.split(/\s+/).map(Number) : null; return { branch, upstream, ahead: counts?.[0] || 0, behind: counts?.[1] || 0, operation: await operation(root), files: parseStatus(await git(root, ['status', '--short', '-z', '--untracked-files=all'])) }; }
async function repoFile(root, file) { if (typeof file !== 'string' || path.isAbsolute(file) || file.split(/[\\/]/).includes('..'))
    throw Error('Invalid repository path'); const target = path.resolve(root, file); if (!within(root, target) || target === root)
    throw Error('Invalid repository path'); let p = target; while (p !== root) {
    try {
        const real = await fs.realpath(p);
        if (!within(root, real) || real !== p)
            throw Error('Linked file is not supported');
        break;
    }
    catch (e) {
        if (e.code !== 'ENOENT')
            throw e;
        p = path.dirname(p);
    }
} return target; }
export async function gitAction(root, command, a) { const branch = () => { if (typeof a.branch !== 'string' || !a.branch || a.branch.startsWith('-'))
    throw Error('Invalid branch'); return a.branch; }; switch (command) {
    case 'git_init_repository': return git(root, ['init']);
    case 'git_status': return gitStatus(root);
    case 'git_branches': return (await git(root, ['branch', '--format=%(refname:short)'])).trim().split('\n').filter(Boolean);
    case 'git_remote_url': return await trimmed(root, ['remote', 'get-url', 'origin']) || null;
    case 'git_stage':
    case 'git_unstage': {
        if (!Array.isArray(a.paths) || !a.paths.length)
            throw Error('No files selected');
        for (const p of a.paths)
            await repoFile(root, p);
        return git(root, [...(command === 'git_stage' ? ['add'] : ['restore', '--staged']), '--', ...a.paths]);
    }
    case 'git_commit': return git(root, ['commit', '-m', String(a.message)]);
    case 'git_checkout_branch': return git(root, ['switch', branch()]);
    case 'git_create_branch': return git(root, ['switch', '-c', branch()]);
    case 'git_remote_action':
        if (!['fetch', 'pull', 'push'].includes(a.action))
            throw Error('Invalid Git action');
        return git(root, [a.action, ...(a.action === 'fetch' ? ['--prune'] : [])]);
    case 'git_diff': {
        const file = await repoFile(root, a.filePath);
        if (a.untracked) {
            const s = await fs.stat(file);
            if (s.size > 2 * 1024 * 1024)
                throw Error('File too large');
            const b = await fs.readFile(file);
            if (b.includes(0))
                return `Binary file ${a.filePath}`;
            const lines = b.toString().replace(/\r\n/g, '\n').split('\n');
            if (lines.at(-1) === '')
                lines.pop();
            return `diff --git a/${a.filePath} b/${a.filePath}\n--- /dev/null\n+++ b/${a.filePath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(x => '+' + x).join('\n')}`;
        }
        const diffs = [];
        if (a.staged)
            diffs.push(await git(root, ['diff', '--no-ext-diff', '--no-color', '--cached', '--', a.filePath]));
        if (a.unstaged || !a.staged)
            diffs.push(await git(root, ['diff', '--no-ext-diff', '--no-color', '--', a.filePath]));
        return diffs.join('\n');
    }
    case 'git_conflict_content': {
        const file = await repoFile(root, a.filePath);
        const stages = await Promise.all([1, 2, 3].map(n => git(root, ['show', `:${n}:${a.filePath}`], { allowFailure: true })));
        const workingTree = await fs.readFile(file, 'utf8').catch(() => '');
        return { path: a.filePath, base: stages[0] ?? undefined, current: stages[1] || '', incoming: stages[2] || '', workingTree, binary: [...stages, workingTree].some(x => x?.includes('\0')) };
    }
    case 'git_resolve_conflict': {
        const file = await repoFile(root, a.filePath);
        if (!(await gitStatus(root)).files.some(x => x.path === a.filePath && x.conflicted))
            throw Error('File is not conflicted');
        await fs.writeFile(file, String(a.contents));
        return git(root, ['add', '--', a.filePath]);
    }
    case 'git_continue_operation':
    case 'git_abort_operation': {
        const op = await operation(root);
        if (!op)
            throw Error('No ongoing Git operation');
        return git(root, [op, command === 'git_continue_operation' ? '--continue' : '--abort']);
    }
    default: throw Error('Unknown Git operation');
} }
export function safeName(n) { if (typeof n !== 'string' || n.toLowerCase() === '.codedeck-quarantine' || !n.trim() || n === '.' || n === '..' || /[/\\\x00-\x1f<>:"|?*]/.test(n) || /[. ]$/.test(n) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n))
    throw Error('Invalid directory name'); return n; }
export async function clone(parent, a) { const url = String(a.repositoryUrl || ''); if (!url || url.startsWith('-') || /^ext::/i.test(url))
    throw Error('Invalid repository URL'); const name = safeName(a.directoryName || url.replace(/[\\/]+$/, '').split(/[\\/:]/).at(-1).replace(/\.git$/, '')); const args = ['clone']; if (a.shallow)
    args.push('--depth', '1'); if (a.branch) {
    if (a.branch.startsWith('-'))
        throw Error('Invalid branch');
    args.push('--branch', a.branch);
} await git(parent, [...args, '--', url, name]); return { name, path: path.join(parent, name) }; }
export async function createTemplate(parent, a, resolveRoot) { const name = safeName(a.projectName), dest = path.join(parent, name); if (a.templateId === 'custom') {
    const source = await resolveRoot(a.customTemplatePath);
    if (within(source, dest))
        throw Error('Cannot copy template into itself');
    await fs.mkdir(dest);
    await fs.cp(source, dest, { recursive: true, dereference: false, force: false, errorOnExist: true, filter: src => !['.git', 'node_modules', 'target', '.codedeck-quarantine'].includes(path.basename(src)) });
}
else {
    const files = { empty: {}, node: { 'package.json': JSON.stringify({ name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-'), version: '0.1.0', scripts: { start: 'node index.js' } }, null, 2), 'index.js': 'console.log("Hello!");\n' }, 'node-typescript': { 'package.json': JSON.stringify({ name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-'), version: '0.1.0', scripts: { build: 'tsc', start: 'node dist/index.js' }, devDependencies: { typescript: '^5.8.3' } }, null, 2), 'tsconfig.json': '{"compilerOptions":{"target":"ES2022","outDir":"dist"},"include":["src"]}\n', 'src/index.ts': 'console.log("Hello!");\n' }, 'react-vite': { 'package.json': JSON.stringify({ name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-'), version: '0.1.0', type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { react: '^19.1.0', 'react-dom': '^19.1.0' }, devDependencies: { vite: '^7.0.4' } }, null, 2), 'index.html': '<div id="root"></div><script type="module" src="/src/main.jsx"></script>', 'src/main.jsx': 'import React from "react"; import {createRoot} from "react-dom/client"; createRoot(document.getElementById("root")).render(<h1>Hello!</h1>);' }, python: { 'main.py': 'print("Hello!")\n', 'requirements.txt': '' }, rust: { 'Cargo.toml': `[package]\nname = "${name.toLowerCase().replace(/[^a-z0-9_]/g, '_')}"\nversion = "0.1.0"\nedition = "2021"\n`, 'src/main.rs': 'fn main() { println!("Hello!"); }\n' }, 'spring-boot': { 'pom.xml': '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>3.5.0</version></parent><groupId>local</groupId><artifactId>app</artifactId><version>0.1.0</version><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>', 'src/main/java/local/App.java': 'package local; import org.springframework.boot.SpringApplication; import org.springframework.boot.autoconfigure.SpringBootApplication; @SpringBootApplication public class App { public static void main(String[] args) { SpringApplication.run(App.class,args); }}' } }[a.templateId];
    if (!files)
        throw Error('Unknown template');
    await fs.mkdir(dest);
    for (const [f, c] of Object.entries(files)) {
        const p = path.join(dest, f);
        await fs.mkdir(path.dirname(p), { recursive: true });
        await fs.writeFile(p, c, { flag: 'wx' });
    }
} if (a.initGit)
    await git(dest, ['init']); return { name, path: dest }; }
export async function editors() { const result = []; for (const [id, name, cmd] of [['vscode', 'VS Code', 'code'], ['cursor', 'Cursor', 'cursor'], ['idea', 'IntelliJ IDEA', 'idea'], ['webstorm', 'WebStorm', 'webstorm'], ['pycharm', 'PyCharm', 'pycharm'], ['zed', 'Zed', 'zed']]) {
    try {
        await exec(process.platform === 'win32' ? 'where' : 'which', [cmd], { timeout: 2000 });
        result.push({ id, name, commandTemplate: `${cmd} "{projectPath}"` });
    }
    catch { }
} return result; }
export function launch(command, cwd) { if (!command?.trim())
    throw Error('No command configured'); const p = spawn(command, { cwd, shell: true, stdio: 'ignore', detached: true, windowsHide: false }); return new Promise((resolve, reject) => { p.once('error', reject); p.once('spawn', () => { p.unref(); resolve(); }); }); }
export async function openTarget(target) { const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [target]] : process.platform === 'darwin' ? ['open', [target]] : ['xdg-open', [target]]; const p = spawn(cmd, args, { stdio: 'ignore', detached: true }); await new Promise((resolve, reject) => { p.once('error', reject); p.once('spawn', () => { p.unref(); resolve(); }); }); }
export async function terminal(root, command) { if (command)
    return launch(command, root); if (process.platform === 'win32')
    return launch('start cmd.exe', root); if (process.platform === 'darwin')
    return openTarget(root); return launch('x-terminal-emulator', root); }
