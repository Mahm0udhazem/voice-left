// Voice Left desktop. Two jobs: process a local video file, and tell the user
// how the browser extension relates to this program. The processing itself is
// in core/process-file.mjs, the same DSP the extension runs.
import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { processFile } from './core/process-file.mjs';
import { processWithEngine } from './core/engine.mjs';
import { checkForUpdate, downloadUpdate } from './updater.js';
import { probeCodecs } from './core/codecs.mjs';
import { probeContainer } from './core/probe.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// in a packaged app the brand sits inside the app and the two big trees sit
// beside it as resources; in dev everything is relative to the repo root
const APP = app.isPackaged ? app.getAppPath() : path.join(HERE, '..');
const RES = app.isPackaged ? process.resourcesPath : path.join(HERE, '..');

let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1080, height: 720, minWidth: 880, minHeight: 560,
    backgroundColor: '#12121a',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(HERE, 'renderer', 'index.html'));
}


// A hidden window with node integration, used only to reach Chromium's audio decoders and
// WebCodecs. It loads one local file and talks to main over two channels.
function makeMedia() {
  return new Promise((resolve, reject) => {
    const w = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
    });
    let seq = 0;
    const waiting = new Map();
    const settle = (msg, key) => {
      const p = waiting.get(msg.id);
      if (!p) return;
      waiting.delete(msg.id);
      if (msg.ok) p.res(msg); else p.rej(new Error(msg.error || 'media window failed'));
    };
    ipcMain.on('decoded', (_e, m) => settle(m, 'decode'));
    ipcMain.on('inspected', (_e, m) => settle(m, 'inspect'));
    ipcMain.on('encoded', (_e, m) => settle(m, 'encode'));
    const call = (channel, payload) => new Promise((res, rej) => {
      const id = ++seq;
      waiting.set(id, { res, rej });
      w.webContents.send(channel, { id, ...payload });
    });
    w.webContents.once('did-finish-load', () => resolve({
      inspect: (file) => call('inspect', { file }),
      decode: async (file) => {
        const m = await call('decode', { file });
        return { pcm: new Float32Array(m.pcm), seconds: m.seconds };
      },
      encodeOpus: (pcmBuffer, bitrate) => call('encode', { pcm: pcmBuffer, bitrate }),
      close: () => { try { w.destroy(); } catch {} },
    }));
    w.webContents.once('did-fail-load', (_e, code, desc) => reject(new Error('media window did not load: ' + desc)));
    w.loadFile(path.join(HERE, 'renderer', 'media.html'));
  });
}

// One chooser for both the window and the command line. The engine is the first choice,
// otherwise do it all in the app.
// The program does the work itself: the decoder it needs is the one inside the runtime it is built
// on, so nothing has to be installed on the machine. ffmpeg is kept only as a fallback for a file
// the engine cannot open, never as the first choice.
// Cancelling is checked inside the model loop every 128 samples, so a cancel lands within a
// frame rather than at the end of the file.
let cancelRequested = false;

// Which way the work gets done. 'repet' is the light path: it needs nothing on disk, no model to
// download and no engine to open. 'model' needs the model file and is the default until the light
// path stops damaging audio that had no music in it (see core/repet.mjs): a faster path that quietly
// wrecks a lecture is worse than a slower one that does not.
const SEPARATOR = (process.env.VOICE_LEFT_SEPARATOR || 'model').toLowerCase();

async function processAny(input, output, opts) {
  const media = await makeMedia();
  try {
    return await processWithEngine({ input, output, media, ...opts });
  } catch (e) {
    const codecs = await probeCodecs();
    if (!codecs.ok) throw e;
    console.log(`engine could not read this file (${e && e.message}), using the ffmpeg on this machine`);
    return processFile(input, output, opts);
  } finally {
    media.close();
  }
}

// Headless mode, used by the tests and by anyone who wants to batch a folder:
//   voice-left --process in.mp4 out.mp4
const cliAt = process.argv.indexOf('--process');
// On a Linux machine with no screen, add --ozone-platform=headless to the command:
// Electron picks its display backend before this file runs, so it cannot be set here.
if (cliAt > 0 && process.argv.length > cliAt + 2) {
  const [input, output] = process.argv.slice(cliAt + 1, cliAt + 3);
  app.whenReady().then(async () => {
    try {
      const r = await processAny(input, output, {
        separator: SEPARATOR,
        modelDir: path.join(RES, 'models'),
        workletDir: path.join(RES, 'extension'),
        vendorDir: path.join(RES, 'vendor'),
        onProgress: (s) => process.stdout.write(`\r${s.toFixed(0)} s of audio`),
      });
      console.log(JSON.stringify({ ok: true, ...r, output }));
      app.exit(0);
    } catch (e) {
      console.error(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
      app.exit(1);
    }
  });
} else {
app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}

ipcMain.handle('codecs', () => probeCodecs());

// The check that stops the app looking healthy when it cannot do its job. What has to be there
// depends on the path: the light path needs nothing on disk at all, so a copy missing the model
// still works; the model path needs the model, its state file, the worklet and an engine that will
// open it. Only the path actually chosen is checked, and only its own failures stop a file being
// taken.
let selfCheckCache = null;
async function selfCheck(force = false) {
  if (selfCheckCache && !force) return selfCheckCache;
  const problems = [];
  const details = [];
  let engine = 'none';
  if (SEPARATOR === 'repet') {
    try {
      const m = await import('./core/repet.mjs');
      if (typeof m.repetSim !== 'function') throw new Error('the separator did not load');
    } catch (e) {
      problems.push('The program could not start its own separator.');
      details.push(`repet: ${String(e && e.message || e)}`);
    }
  } else {
    const files = [
      ['speech model', path.join(RES, 'models', 'dpdfnet2_48khz_hr.onnx'), 1_000_000],
      ['model state file', path.join(RES, 'models', 'dpdfnet_state_init.json'), 100],
      ['audio engine file', path.join(RES, 'extension', 'worklet.js'), 1_000],
    ];
    for (const [label, file, minBytes] of files) {
      let size = -1;
      try { size = fs.statSync(file).size; } catch { size = -1; }
      if (size < 0) { problems.push(`The ${label} is missing.`); details.push(`${label}: ${file} (not found)`); }
      else if (size < minBytes) { problems.push(`The ${label} is incomplete.`); details.push(`${label}: ${file} (${size} bytes, expected at least ${minBytes})`); }
    }
    if (!problems.length) {
      try {
        const { ort, kind } = await import('./core/ort.mjs');
        engine = kind;
        const opts = kind === 'wasm'
          ? { executionProviders: ['wasm'] }
          : { executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1 };
        if (kind === 'wasm') {
          ort.env.wasm.numThreads = 1;
          ort.env.wasm.simd = true;
          ort.env.wasm.wasmPaths = path.join(RES, 'vendor') + path.sep;
        }
        const sess = await ort.InferenceSession.create(path.join(RES, 'models', 'dpdfnet2_48khz_hr.onnx'), opts);
        if (!sess || !sess.inputNames || !sess.inputNames.length) {
          problems.push('The audio engine could not read the speech model.');
          details.push('engine opened the model but it reported no inputs');
        }
      } catch (e) {
        problems.push('The audio engine could not open the speech model.');
        details.push(`engine error: ${String(e && e.message || e)}`);
      }
    }
  }
  selfCheckCache = { ok: problems.length === 0, engine, separator: SEPARATOR, problems, details };
  // The banner says which part is missing in plain words; the paths belong here, in the log,
  // where someone helping can find them without the window showing a build-machine path.
  console.log(`[selfcheck] ok=${selfCheckCache.ok} separator=${SEPARATOR} engine=${engine}${details.length ? ' :: ' + details.join(' | ') : ''}`);
  return selfCheckCache;
}
ipcMain.handle('selfcheck', () => selfCheck());

// Look inside the file as soon as it is chosen, so an unreadable codec is named before the
// progress bar starts rather than after it finishes.
ipcMain.handle('probe', (_e, file) => { try { return probeContainer(file); } catch (e) { return { ok: true, warning: '', error: String(e && e.message || e) }; } });

ipcMain.handle('brand', () => JSON.parse(fs.readFileSync(path.join(APP, 'brand', 'brand.json'), 'utf8')));

ipcMain.handle('inspect', async (_e, file) => {
  const media = await makeMedia();
  try { return await media.inspect(file); } finally { media.close(); }
});

ipcMain.handle('cancel', () => { cancelRequested = true; return { ok: true }; });

ipcMain.handle('pick-file', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a video',
    properties: ['openFile'],
    // The formats the program can decode itself. MKV and AVI are left out on purpose: they
    // need ffmpeg, which this program no longer requires, so offering them invites a failure.
    filters: [
      { name: 'Video or sound', extensions: ['mp4', 'mov', 'm4v', 'webm', 'opus', 'ogg', 'm4a', 'mp3', 'wav', 'aac'] },
      { name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'webm'] },
      { name: 'Sound only', extensions: ['webm', 'opus', 'ogg', 'm4a', 'mp3', 'wav', 'aac'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('pick-output', async (_e, suggested) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save the video with the music removed',
    defaultPath: suggested,
    filters: [{ name: 'Video or sound', extensions: ['mp4', 'wav'] }, { name: 'Video', extensions: ['mp4'] }, { name: 'Sound', extensions: ['wav'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('process', async (_e, { input, output }) => {
  const t0 = Date.now();
  cancelRequested = false;
  // Refuse in the main process as well as in the window: the window is a convenience, this is the
  // rule. A copy that cannot open its model must not accept work and return the original audio.
  const chk = await selfCheck();
  if (!chk.ok) {
    return { ok: false, error: 'This copy cannot remove music: ' + chk.problems.join(' ') };
  }
  try {
    const r = await processAny(input, output, {
      separator: SEPARATOR,
      modelDir: path.join(RES, 'models'),
      workletDir: path.join(RES, 'extension'),
      vendorDir: path.join(RES, 'vendor'),
      shouldStop: () => cancelRequested,
      // the window needs both numbers to show a share and a time left, not a bare counter
      onProgress: (s, total) => win && win.webContents.send('progress', { s, total }),
    });
    return { ...r, wallMs: Date.now() - t0, output };
  } catch (e) {
    if (e && e.code === 'cancelled') {
      // a half-written file left behind looks like a finished one, so it goes
      try { fs.rmSync(output, { force: true }); } catch {}
      return { cancelled: true, output };
    }
    throw e;
  } finally {
    cancelRequested = false;
  }
});

ipcMain.handle('reveal', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('open-external', (_e, url) => shell.openExternal(url));
ipcMain.handle('check-update', () => checkForUpdate());
ipcMain.handle('download-update', (_e, url) => downloadUpdate(url, (pct) => win && win.webContents.send('update-progress', pct)));
