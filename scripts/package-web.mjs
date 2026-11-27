import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dest = path.join(root, 'web-release');
await fs.access(path.join(root, 'dist', 'index.html'));
// Copy into a fresh, fixed release directory. Never package user configuration, credentials or projects.
await fs.rm(dest, { recursive: true, force: true });
await fs.mkdir(dest);
for (const name of ['dist', 'server', 'LICENSE'])
    await fs.cp(path.join(root, name), path.join(dest, name), { recursive: true });
await fs.copyFile(path.join(root, 'docs', 'web-mode.md'), path.join(dest, 'README.md'));
await fs.mkdir(path.join(dest, 'pages'));
await fs.copyFile(path.join(root, 'docs', 'pages', 'storage.md'), path.join(dest, 'pages', 'storage.md'));
console.log(`Portable web release: ${dest}\nRequires Node.js 24 and Git. Run node server/index.mjs --root <projects-folder>`);
