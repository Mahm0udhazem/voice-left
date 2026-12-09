#!/usr/bin/env node
// Puts the two binary trees where tools/build.mjs expects them.
//
// vendor/ comes from npm's registry, pinned by version. models/ cannot: the weights
// are Apache-2.0 but their home on Hugging Face asks for an account, so CI takes them
// out of the previous release zip, which is public and always carries them.
//
// No external programs: npm pack, tar and unzip are all missing or differently named
// on a Windows runner, so the tarball and the zip are unpacked here with node's zlib.
import { mkdirSync, readdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';

const ORT = '1.31.1';
const REPO = 'Mahm0udhazem/voice-left';
const WANT_VENDOR = ['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];

async function get(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'voice-left-build' } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function getJson(url) {
  return JSON.parse((await get(url)).toString('utf8'));
}

// --- tar.gz: 512-byte headers, octal sizes, names in the first 100 bytes ---
function untarGz(buf) {
  const tar = gunzipSync(buf);
  const files = new Map();
  for (let off = 0; off + 512 <= tar.length; ) {
    const name = tar.toString('utf8', off, off + 100).replace(/\0.*$/, '');
    const size = parseInt(tar.toString('utf8', off + 124, off + 136).replace(/\0.*$/, '').trim() || '0', 8);
    const type = tar.toString('utf8', off + 156, off + 157);
    const body = off + 512;
    if (name && (type === '0' || type === '' || type === '\0')) files.set(name.replace(/^\.\//, ''), tar.subarray(body, body + size));
    off = body + Math.ceil(size / 512) * 512;
  }
  return files;
}

// --- zip: walk the central directory, inflate each entry ---
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip: no end-of-central-directory record');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('not a zip: bad central directory header');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const dstart = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(dstart, dstart + csize);
    if (!name.endsWith('/')) {
      if (method === 0) files.set(name, raw);
      else if (method === 8) files.set(name, inflateRawSync(raw));
      else throw new Error(`zip entry ${name} uses compression method ${method}`);
    }
    p += 46 + nlen + elen + clen;
  }
  return files;
}

const root = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
process.chdir(root);

mkdirSync('vendor', { recursive: true });
const tmp = join(root, '.fetch-tmp');
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });

const tgz = await get(`https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-${ORT}.tgz`);
const files = untarGz(tgz);
for (const f of WANT_VENDOR) {
  const hit = [...files.keys()].find((k) => k.endsWith(`/dist/${f}`) || k === f);
  if (!hit) throw new Error(`onnxruntime-web@${ORT} has no ${f}`);
  writeFileSync(join('vendor', f), files.get(hit));
}
console.log(`vendor/ <- onnxruntime-web@${ORT} (${WANT_VENDOR.length} files)`);

if (!existsSync(join('models', 'dpdfnet2_48khz_hr.onnx'))) {
  // Pinned download URLs, not the API: a runner's shared IP is routinely over the
  // unauthenticated limit and the API answers 403, which failed every job once.
  // The weights are the same in every release, so the tag only has to be one that
  // carries models/.
  const WEIGHTS = [
    'v0.1.1/voice-left-v0.1.1.zip',
    'v0.1.0/voice-left-0.1.0.zip',
  ];
  let zip;
  let used;
  for (const rel of WEIGHTS) {
    try {
      zip = unzip(await get(`https://github.com/${REPO}/releases/download/${rel}`));
      used = rel;
      break;
    } catch (e) {
      console.log(`weights: ${rel} not usable (${e.message})`);
    }
  }
  if (!zip) throw new Error('no release zip to take the weights from');
  let n = 0;
  for (const [name, data] of zip) {
    if (!name.startsWith('models/') || name.endsWith('/')) continue;
    mkdirSync(join(root, dirname(name)), { recursive: true });
    writeFileSync(join(root, name), data);
    n++;
  }
  if (!n) throw new Error(`${used} carries no models/ tree`);
  console.log(`models/ <- ${used} (${n} files)`);
} else {
  console.log('models/ already present');
}

rmSync(tmp, { recursive: true, force: true });
console.log('vendor/ and models/ ready');
