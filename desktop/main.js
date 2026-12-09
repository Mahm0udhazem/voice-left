// Voice Left desktop. Two jobs: process a local video file, and tell the user
// how the browser extension relates to this program. The processing itself is
// in core/process-file.mjs, the same DSP the extension runs.
import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { processFile } from './core/process-file.mjs';
import { checkForUpdate, downloadUpdate } from './updater.js';
import { probeCodecs } from './core/codecs.mjs';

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

// Headless mode, used by the tests and by anyone who wants to batch a folder:
//   voice-left --process in.mp4 out.mp4
const cliAt = process.argv.indexOf('--process');
// On a Linux machine with no screen, add --ozone-platform=headless to the command:
// Electron picks its display backend before this file runs, so it cannot be set here.
if (cliAt > 0 && process.argv.length > cliAt + 2) {
  const [input, output] = process.argv.slice(cliAt + 1, cliAt + 3);
  app.whenReady().then(async () => {
    try {
      // Fail with the plain sentence, not with ffmpeg's own error further down.
      const codecs = await probeCodecs();
      if (!codecs.ok) throw new Error(codecs.message);
      const r = await processFile(input, output, {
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

ipcMain.handle('brand', () => JSON.parse(fs.readFileSync(path.join(APP, 'brand', 'brand.json'), 'utf8')));

ipcMain.handle('pick-file', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a video',
    properties: ['openFile'],
    filters: [{ name: 'Video', extensions: ['mp4', 'mkv', 'webm', 'mov', 'm4v', 'avi'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('pick-output', async (_e, suggested) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save the video with the music removed',
    defaultPath: suggested,
    filters: [{ name: 'Video', extensions: ['mp4'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('process', async (_e, { input, output }) => {
  const t0 = Date.now();
  const r = await processFile(input, output, {
    modelDir: path.join(RES, 'models'),
    workletDir: path.join(RES, 'extension'),
    vendorDir: path.join(RES, 'vendor'),
    onProgress: (s) => win && win.webContents.send('progress', s),
  });
  return { ...r, wallMs: Date.now() - t0, output };
});

ipcMain.handle('reveal', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('open-external', (_e, url) => shell.openExternal(url));
ipcMain.handle('check-update', () => checkForUpdate());
ipcMain.handle('download-update', (_e, url) => downloadUpdate(url, (pct) => win && win.webContents.send('update-progress', pct)));
