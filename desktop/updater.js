// Self-update from GitHub Releases, no third-party update service.
// The release page is the source of truth: /releases/latest gives the newest
// published release, and the asset name decides what to download for this OS.
import { app, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const REPO = 'Mahm0udhazem/voice-left';

function cmp(a, b) {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function assetFor(assets) {
  const p = process.platform, arch = process.arch;
  const pick = (re) => assets.find((a) => re.test(a.name));
  if (p === 'win32') return pick(/setup.*\.exe$/i) || pick(/\.exe$/i);
  if (p === 'darwin') return pick(new RegExp(`${arch === 'arm64' ? 'arm64' : 'x64'}.*\.dmg$`, 'i')) || pick(/\.dmg$/i);
  return pick(/\.appimage$/i);
}

export async function checkForUpdate() {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!r.ok) return { ok: false, error: `GitHub answered ${r.status}` };
    const rel = await r.json();
    const current = app.getVersion();
    const latest = rel.tag_name || '';
    const asset = assetFor(rel.assets || []);
    return {
      ok: true, current, latest,
      newer: cmp(latest, current) > 0,
      notes: rel.body || '',
      page: rel.html_url,
      asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size } : null,
    };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

export async function downloadUpdate(url, onProgress = () => {}) {
  const dir = path.join(os.tmpdir(), 'voice-left-update');
  fs.mkdirSync(dir, { recursive: true });
  const name = path.basename(new URL(url).pathname);
  const dest = path.join(dir, name);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) return { ok: false, error: `download answered ${r.status}` };
  const total = Number(r.headers.get('content-length') || 0);
  const f = fs.createWriteStream(dest);
  let got = 0;
  for await (const chunk of r.body) {
    got += chunk.length;
    f.write(chunk);
    if (total) onProgress(Math.round((got / total) * 100));
  }
  await new Promise((res) => f.end(res));
  // Hand off to the OS installer rather than replacing files under a running app. The sentence
  // that comes back is what the window shows, so it has to name the step the person takes next.
  if (process.platform === 'win32') {
    spawn(dest, [], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, path: dest, next: 'The installer is opening. Windows will show the same unsigned-publisher warning as when you first installed it. Choose More info, then Run anyway. That warning is about the publisher, not about the update.' };
  }
  if (process.platform === 'darwin') {
    spawn('open', [dest], { detached: true }).unref();
    return { ok: true, path: dest, next: 'The disk image is opening. Drag Voice Left onto Applications to replace the old version, then open it again.' };
  }
  fs.chmodSync(dest, 0o755);
  shell.showItemInFolder(dest);
  return { ok: true, path: dest, next: 'The new AppImage is in the folder that just opened. Replace the old file with it, then open it again.' };
}
