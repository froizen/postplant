const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getData: () => ipcRenderer.invoke('get-data'),
  hide: () => ipcRenderer.send('hide'),
  quit: () => ipcRenderer.send('quit'),
  setOpacity: (v) => ipcRenderer.send('set-opacity', v),
  onDetector: (cb) => ipcRenderer.on('detector', (_e, s) => cb(s)),
  saveLineup: (p) => ipcRenderer.invoke('save-lineup', p),
  deleteLineup: (p) => ipcRenderer.invoke('delete-lineup', p),
  setVerified: (p) => ipcRenderer.invoke('set-verified', p),
  setInRotation: (p) => ipcRenderer.invoke('set-in-rotation', p),
  getStats: (opts) => ipcRenderer.invoke('get-stats', opts),
  openDashboard: () => ipcRenderer.send('open-dashboard'),
  lookupPlayer: (id) => ipcRenderer.invoke('lookup-player', id),
  saveSettings: (p) => ipcRenderer.invoke('save-settings', p),
  setGoal: (g) => ipcRenderer.invoke('set-goal', g),
  clearGoal: () => ipcRenderer.invoke('clear-goal'),
  onStats: (cb) => ipcRenderer.on('stats', (_e, r) => cb(r)),
  onDataChanged: (cb) => ipcRenderer.on('data-changed', () => cb()),
  onCommand: (cb) => ipcRenderer.on('command', (_e, c) => cb(c)),
  openExternal: (url) => ipcRenderer.send('open-external', url)
});
