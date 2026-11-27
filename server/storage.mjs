import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
export const within = (root, target) => { const r = path.relative(root, target); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
export const identity = s => `${s.dev}:${s.ino}:${s.mode}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
const categories = { node_modules: 'dependencies', vendor: 'dependencies', venv: 'dependencies', '.venv': 'dependencies', target: 'build', dist: 'build', build: 'build', '.next': 'build', '.nuxt': 'build', '.output': 'build', bin: 'build', obj: 'build', '.dart_tool': 'cache', '.gradle': 'cache', '.turbo': 'cache', '__pycache__': 'cache', '.pytest_cache': 'cache', '.git': 'git' };
const protectedName = n => /^\.env(?:\.|$)/i.test(n) || /^(\.git|\.ssh|\.gnupg|\.npmrc|\.pypirc|\.netrc|id_rsa|id_ed25519)$/i.test(n) || /\.(pem|key|pfx|p12)$/i.test(n);
const excluded = '.codedeck-quarantine';
export function category(name, markers) {
    const kind = categories[name] || (/^cmake-build-/.test(name) ? 'build' : null);
    if (!kind || kind === 'git')
        return kind;
    if (name === 'node_modules' || ['.next', '.nuxt', '.output', '.turbo'].includes(name))
        return markers.has('package.json') ? kind : null;
    if (name === 'vendor')
        return markers.has('composer.json') ? kind : null;
    if (['venv', '.venv', '__pycache__', '.pytest_cache'].includes(name))
        return [...markers].some(x => ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile'].includes(x)) ? kind : null;
    if (name === 'target')
        return markers.has('Cargo.toml') || markers.has('pom.xml') ? kind : null;
    if (['bin', 'obj'].includes(name))
        return [...markers].some(x => /\.(csproj|sln|fsproj)$/.test(x)) ? kind : null;
    if (name === '.gradle')
        return [...markers].some(x => /^build\.gradle/.test(x)) ? kind : null;
    if (name === '.dart_tool')
        return markers.has('pubspec.yaml') ? kind : null;
    if (/^cmake-build-/.test(name))
        return markers.has('CMakeLists.txt') ? kind : null;
    return [...markers].some(x => ['package.json', 'pubspec.yaml', 'build.gradle', 'build.gradle.kts', 'CMakeLists.txt'].includes(x)) ? kind : null;
}
const add = (a, b) => { a.logicalBytes += b.logicalBytes; a.allocatedBytes += b.allocatedBytes; a.reclaimableBytes += b.reclaimableBytes; a.files += b.files; a.directories += b.directories; };
const zero = () => ({ logicalBytes: 0, allocatedBytes: 0, reclaimableBytes: 0, files: 0, directories: 0 });
// Aggregate without following symbolic links or crossing devices. Bounded persisted tree; full traversal for totals.
export async function scanDirectory(root, { signal, progress = () => { }, maxEntries = 2000000, maxRows = 3000 } = {}) {
    const rootStat = await fs.lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
        throw Error('Expected a real directory');
    const rootReal = await fs.realpath(root);
    if (path.resolve(root) !== rootReal && process.platform !== 'win32')
        throw Error('Root traverses a symbolic link');
    const seen = new Set(), errors = [], entries = [], candidates = [], byCategory = {}, hash = createHash('sha256');
    let visited = 0, partial = false, rowsSeen = 0, candidateCount = 0;
    const keepRow = row => { rowsSeen++; if (maxRows <= 0)
        return; if (entries.length < maxRows) {
        entries.push(row);
        let i = entries.length - 1;
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (entries[parent].logicalBytes <= entries[i].logicalBytes)
                break;
            [entries[parent], entries[i]] = [entries[i], entries[parent]];
            i = parent;
        }
    }
    else if (row.logicalBytes > entries[0].logicalBytes) {
        entries[0] = row;
        let i = 0;
        for (;;) {
            let child = i * 2 + 1;
            if (child >= entries.length)
                break;
            if (child + 1 < entries.length && entries[child + 1].logicalBytes < entries[child].logicalBytes)
                child++;
            if (entries[i].logicalBytes <= entries[child].logicalBytes)
                break;
            [entries[i], entries[child]] = [entries[child], entries[i]];
            i = child;
        }
    } };
    const warn = (p, e) => { partial = true; if (errors.length < 30)
        errors.push(`${path.relative(root, p) || '.'}: ${e.message || e}`); };
    async function walk(p, depth, inherited, ownerHash) {
        if (signal?.aborted)
            throw Error('Scan cancelled');
        if (++visited > maxEntries)
            throw Error('Scan entry limit exceeded');
        if (visited % 250 === 0)
            progress(visited);
        let st;
        try {
            st = await fs.lstat(p);
        }
        catch (e) {
            warn(p, e);
            return { ...zero(), unsafe: true };
        }
        const rel = path.relative(root, p);
        const info = identity(st);
        hash.update(rel + '\0' + info + '\0');
        ownerHash?.update(rel + '\0' + info + '\0');
        const total = zero();
        let unsafe = protectedName(path.basename(p)) && depth > 0;
        if (st.isSymbolicLink()) {
            return { ...total, unsafe };
        }
        if (st.dev !== rootStat.dev) {
            warn(p, 'Different filesystem skipped');
            return { ...total, unsafe: true };
        }
        if (!st.isDirectory()) {
            if (!st.isFile())
                return { ...total, unsafe: true };
            total.files = 1;
            total.logicalBytes = st.size;
            const key = `${st.dev}:${st.ino}`;
            const allocated = Number.isFinite(st.blocks) ? st.blocks * 512 : st.size;
            if (!st.ino || !seen.has(key)) {
                total.allocatedBytes = allocated;
                if (st.ino && st.nlink > 1)
                    seen.add(key);
            }
            total.reclaimableBytes = st.nlink === 1 ? allocated : 0;
            const c = inherited || 'other';
            byCategory[c] ??= zero();
            add(byCategory[c], total);
            if (depth <= 4)
                keepRow({ path: rel, category: c, ...total });
            return { ...total, unsafe };
        }
        total.directories = 1;
        let names;
        try {
            names = (await fs.readdir(p)).sort();
        }
        catch (e) {
            warn(p, e);
            return { ...total, unsafe: true };
        }
        const markers = new Set(names);
        for (const n of names) {
            if (n === excluded) {
                unsafe = true;
                continue;
            }
            const child = path.join(p, n), cat = inherited || category(n, markers);
            const isCandidate = !inherited && cat && cat !== 'git';
            const localHash = isCandidate ? createHash('sha256') : ownerHash;
            const result = await walk(child, depth + 1, cat, localHash);
            add(total, result);
            unsafe ||= result.unsafe;
            if (isCandidate && result.directories > 0)
                candidateCount++;
            if (isCandidate && result.directories > 0 && candidates.length < 500) {
                candidates.push({ id: randomUUID(), path: path.relative(root, child), category: cat, logicalBytes: result.logicalBytes, allocatedBytes: result.allocatedBytes, reclaimableBytes: result.reclaimableBytes, fingerprint: localHash.digest('hex'), unsafe: result.unsafe });
            }
        }
        if (depth > 0 && depth <= 4)
            keepRow({ path: rel, category: inherited || 'other', ...total });
        return { ...total, unsafe };
    }
    const totals = await walk(root, 0, null, null);
    progress(visited);
    return { root, rootIdentity: identity(rootStat), scannedAt: new Date().toISOString(), ...totals, allocatedEstimated: process.platform === 'win32', partial, errors, visited, entries: entries.sort((a, b) => b.logicalBytes - a.logicalBytes), entriesTruncated: rowsSeen > maxRows, candidatesTruncated: candidateCount > 500, candidates, byCategory, fingerprint: hash.digest('hex') };
}
export async function candidateFingerprint(root, relative, signal) {
    const target = path.resolve(root, relative);
    if (target === root || !within(root, target))
        throw Error('Invalid candidate path');
    const hash = createHash('sha256');
    const base = await fs.lstat(target);
    if (!base.isDirectory() || base.isSymbolicLink())
        throw Error('Candidate is not a real directory');
    if (await fs.realpath(target) !== target)
        throw Error('Candidate path changed or traverses a link');
    let count = 0;
    async function walk(p) { if (signal?.aborted)
        throw Error('Cancelled'); if (++count > 2000000)
        throw Error('Candidate too large to validate'); const st = await fs.lstat(p); if (st.dev !== base.dev || protectedName(path.basename(p)) || path.basename(p) === excluded)
        throw Error('Protected or external content in candidate'); hash.update(path.relative(root, p) + '\0' + identity(st) + '\0'); if (st.isSymbolicLink())
        return; if (st.isDirectory()) {
        for (const n of (await fs.readdir(p)).sort())
            await walk(path.join(p, n));
    }
    else if (!st.isFile())
        throw Error('Special file in candidate'); }
    await walk(target);
    return { target, fingerprint: hash.digest('hex'), identity: identity(base) };
}
export async function diskUsage(root) { const s = await fs.statfs(root, { bigint: true }); const total = Number(s.blocks * s.bsize), free = Number(s.bfree * s.bsize), available = Number(s.bavail * s.bsize); return { path: root, totalBytes: total, usedBytes: Math.max(0, total - free), freeBytes: available, device: String((await fs.stat(root)).dev) }; }
