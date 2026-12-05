// 导出计时探针专用 preload：只放探针需要的通道，参数原样透传（真正的 preload 会丢 payload）。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('qingframe', {
    pickExportLocation: (p) => ipcRenderer.invoke('probe-pick-location', p),
    writeExportFiles: (p) => ipcRenderer.invoke('probe-write-files', p),
    setTaskbarProgress: () => {},
    getPrefs: () => ipcRenderer.invoke('get-prefs'),
    savePrefs: (p) => ipcRenderer.invoke('save-prefs', p),
    listLogos: () => [], listTextures: () => [], listMarks: () => [],
    listTemplates: () => [], listCustomIcons: () => [], listPresets: () => [],
    listWallCovers: () => [], listGradePresets: () => [],
    getUser: () => null, platform: process.platform, isMac: process.platform === 'darwin',
    showItemInFolder: () => ({ ok: true }),
    onExportProgress: () => () => {}
});
