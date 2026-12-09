const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('vl', {
  pickFile: () => ipcRenderer.invoke('pick-file'),
  pickOutput: (s) => ipcRenderer.invoke('pick-output', s),
  process: (a) => ipcRenderer.invoke('process', a),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  brand: () => ipcRenderer.invoke('brand'),
  // A dropped file has no path on disk any more in this Electron: File.path is gone and
  // webUtils is the supported way to get it back.
  pathFor: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  codecs: () => ipcRenderer.invoke('codecs'),
  probe: (f) => ipcRenderer.invoke('probe', f),
  inspect: (f) => ipcRenderer.invoke('inspect', f),
  cancel: () => ipcRenderer.invoke('cancel'),
  selfCheck: () => ipcRenderer.invoke('selfcheck'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  downloadUpdate: (u) => ipcRenderer.invoke('download-update', u),
  onProgress: (f) => ipcRenderer.on('progress', (_e, s) => f(s)),
  onUpdateProgress: (f) => ipcRenderer.on('update-progress', (_e, p) => f(p)),
});
