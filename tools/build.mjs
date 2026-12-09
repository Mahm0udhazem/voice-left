#!/usr/bin/env node
// Assembles dist/extension from the source in extension/, the assets in brand/
// and the two binary trees that are deliberately not in git: vendor/ (ONNX
// Runtime Web) and models/ (the DPDFNet2 weights). See MODEL.md.
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'extension');
const vendor = process.env.VENDOR_DIR || join(root, 'vendor');
const models = process.env.MODEL_DIR || join(root, 'models');

const brand = JSON.parse(readFileSync(join(root, 'brand', 'brand.json'), 'utf8'));

// electron-builder takes the desktop app's version from desktop/package.json, so keep the two
// in step here. A release whose tag says one version and whose installer says another is
// impossible to read later, and it happened once.
const desktopPkgPath = join(root, 'desktop', 'package.json');
const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8'));
if (desktopPkg.version !== brand.version) {
  desktopPkg.version = brand.version;
  writeFileSync(desktopPkgPath, JSON.stringify(desktopPkg, null, 2) + '\n');
  console.log(`desktop/package.json -> ${brand.version}`);
}

for (const [dir, what] of [[vendor, 'vendor/ (ONNX Runtime Web)'], [models, 'models/ (DPDFNet2 weights)']]) {
  if (!existsSync(dir)) {
    console.error(`missing ${what} at ${dir}`);
    console.error('see MODEL.md for where it comes from, then set VENDOR_DIR / MODEL_DIR');
    process.exit(1);
  }
}

mkdirSync(out, { recursive: true });
cpSync(join(root, 'extension'), out, { recursive: true });
rmSync(join(out, 'manifest.template.json'), { force: true });
mkdirSync(join(out, 'icons'), { recursive: true });
for (const n of [16, 32, 48, 128]) cpSync(join(root, 'brand', 'icons', `icon${n}.png`), join(out, 'icons', `icon${n}.png`));
mkdirSync(join(out, 'brand'), { recursive: true });
for (const f of ['button-off@3x.png', 'button-on@3x.png', 'button-off@1x.png', 'button-on@1x.png', 'mark.svg']) {
  cpSync(join(root, 'brand', f), join(out, 'brand', f));
}
cpSync(join(root, 'brand', 'brand.json'), join(out, 'brand.json'));
cpSync(vendor, join(out, 'vendor'), { recursive: true });
cpSync(models, join(out, 'models'), { recursive: true });

const tpl = readFileSync(join(root, 'extension', 'manifest.template.json'), 'utf8');
const manifest = tpl
  .replaceAll('__NAME__', brand.name)
  .replaceAll('__VERSION__', brand.version)
  .replaceAll('__DESCRIPTION__', brand.description);
writeFileSync(join(out, 'manifest.json'), manifest);

// the desktop app ships the same brand files inside its own bundle
cpSync(join(root, 'brand'), join(root, 'desktop', 'brand'), { recursive: true });

console.log(`${brand.name} ${brand.version} -> dist/extension`);
