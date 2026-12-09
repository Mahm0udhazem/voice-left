const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('vl', {
  pickFile: () => ipcRenderer.invoke('pick-file'),
  pickOutput: (s) => ipcRenderer.invoke('pick-output', s),
  process: (a) => ipcRenderer.invoke('process', a),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  brand: () => ipcRenderer.invoke('brand'),
  codecs: () => ipcRenderer.invoke('codecs'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  downloadUpdate: (u) => ipcRenderer.invoke('download-update', u),
  onProgress: (f) => ipcRenderer.on('progress', (_e, s) => f(s)),
  onUpdateProgress: (f) => ipcRenderer.on('update-progress', (_e, p) => f(p)),
});
