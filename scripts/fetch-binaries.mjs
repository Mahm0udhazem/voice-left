#!/usr/bin/env node
// Puts the two binary trees where tools/build.mjs expects them.
//
// vendor/ comes from npm, pinned. models/ cannot: the weights are Apache-2.0 but
// their home on Hugging Face asks for an account, so CI takes them out of the
// previous release zip, which is public and always carries them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, copyFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

const ORT = '1.31.1';
const REPO = 'Mahm0udhazem/voice-left';

mkdirSync('vendor', { recursive: true });
const tmp = join(os.tmpdir(), 'vl-bin');
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
execFileSync('npm', ['pack', `onnxruntime-web@${ORT}`, '--pack-destination', tmp], { stdio: 'inherit' });
const tgz = readdirSync(tmp).find((f) => f.endsWith('.tgz'));
execFileSync('tar', ['-xzf', join(tmp, tgz), '-C', tmp], { stdio: 'inherit' });
for (const f of ['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  copyFileSync(join(tmp, 'package', 'dist', f), join('vendor', f));
}

if (!existsSync(join('models', 'dpdfnet2_48khz_hr.onnx'))) {
  const rel = await (await fetch(`https://api.github.com/repos/${REPO}/releases`)).json();
  const asset = rel.flatMap((r) => r.assets || []).find((a) => /^voice-left-.*\.zip$/.test(a.name));
  if (!asset) throw new Error('no release zip to take the weights from');
  const zip = join(tmp, asset.name);
  writeFileSync(zip, Buffer.from(await (await fetch(asset.browser_download_url)).arrayBuffer()));
  execFileSync('unzip', ['-o', '-q', zip, 'models/*', '-d', '.']);
}
console.log('vendor/ and models/ ready');
