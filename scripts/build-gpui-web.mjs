import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const crate = path.join(root, 'gpui');
const fonts = process.env.CODEDECK_GPUI_FONT_DIR;
if (!fonts) throw Error('Set CODEDECK_GPUI_FONT_DIR to a directory containing licensed IBM Plex Sans, Inter and JetBrains Mono TTF files. See docs/gpui-migration.md.');
const required = ['IBMPlexSans-Regular.ttf', 'Inter-Regular.ttf', 'JetBrainsMono-Regular.ttf'];
for (const name of required) await fs.access(path.join(fonts, name));
function run(cmd,args) {
  const p = spawnSync(cmd,args,{cwd:crate,stdio:'inherit'});
  if (p.error) throw p.error;
  if (p.status !== 0) throw Error(`${cmd} exited ${p.status}`);
}
run('cargo',['+nightly','rustc','--target','wasm32-unknown-unknown','--lib','--release','--','-C','link-arg=-zstack-size=8388608']);
const lock = await fs.readFile(path.join(crate,'Cargo.lock'),'utf8');
const expected = lock.match(/\[\[package\]\]\s*name = "wasm-bindgen"\s*version = "([^"]+)"/)?.[1];
const installed = spawnSync('wasm-bindgen',['--version'],{encoding:'utf8'});
if (!expected || installed.status !== 0 || !installed.stdout.trim().endsWith(` ${expected}`)) throw Error(`Install the CLI matching Cargo.lock: cargo install wasm-bindgen-cli --version ${expected || '<locked-version>'} --locked`);
const target = path.resolve(crate, process.env.CARGO_TARGET_DIR || 'target');
const dest = path.join(root,'dist','gpui');
const staging = path.join(root,'dist','.gpui-staging');
await fs.rm(staging,{recursive:true,force:true});
await fs.mkdir(path.join(staging,'wasm'),{recursive:true});
await fs.mkdir(path.join(staging,'fonts'),{recursive:true});
try {
  run('wasm-bindgen',[path.join(target,'wasm32-unknown-unknown','release','codedeck_gpui.wasm'),'--target','web','--out-dir',path.join(staging,'wasm')]);
  for (const name of required) await fs.copyFile(path.join(fonts,name),path.join(staging,'fonts',name));
  for (const name of ['index.html','loader.js','loader.css']) await fs.copyFile(path.join(crate,'web',name),path.join(staging,name));
  await fs.rm(dest,{recursive:true,force:true});
  await fs.rename(staging,dest);
} finally { await fs.rm(staging,{recursive:true,force:true}); }
console.log('Experimental GPUI browser assets: dist/gpui. Start CodeDeck server and open /gpui/.');
