// 机型库离屏截图专用 preload：提供设备列表 IPC，并注入一份含缩略图 + 损坏条目的假数据，
// 让列表与体检对话框都能在离屏窗口里真实渲染。
const { contextBridge } = require('electron');

// 一张 1×1 的透明 png 当缩略图占位（列表 <img> 有 src 就够渲染）。
const THUMB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

const device = (id, brand, model, extra) => Object.assign({
    id, brand, model, name: brand + ' ' + model,
    asset: 'assets/devices/' + id + '.webp',
    thumb: THUMB,
    custom: false
}, extra || {});

const LIB = {
    builtin: [
        device('canon-r50', 'CANON', 'EOS R50'),
        device('nikon-z6iii', 'NIKON', 'Z6 III'),
        device('sony-a7m4', 'SONY', 'A7M4'),
        // 缺素材：卡片显示「缺素材」，并进体检列表
        device('fuji-xe4', 'FUJIFILM', 'X-E4', { broken: 'asset', thumb: '' }),
        device('dji-action4', 'DJI', 'Osmo Action 4'),
        // 同一机型黑白两配色：推荐区应把两条一起列出
        device('insta360-luna-ultra', 'INSTA360', 'LUNA ULTRA', { color: 'black', group: 'insta360-luna-ultra' }),
        device('insta360-luna-ultra-white', 'INSTA360', 'LUNA ULTRA', { color: 'white', group: 'insta360-luna-ultra' })
    ],
    user: [],
    hiddenCount: 0,
    issues: [
        { kind: 'asset', id: 'fuji-xe4', file: 'fuji-xe4', name: 'FUJIFILM X-E4' },
        { kind: 'json', file: 'leica-q2', name: 'leica-q2' },
        { kind: 'src', id: 'canon-r50', file: 'canon-r50', name: 'CANON EOS R50' }
    ],
    orphans: [
        { dir: 'builtin', file: 'old-camera.png', base: 'old-camera', bytes: 2457600 }
    ]
};

contextBridge.exposeInMainWorld('qingframe', {
    listDevices: async () => LIB,
    saveDevice: async () => ({ ok: true }),
    deleteDevice: async () => ({ ok: true }),
    restoreDevices: async () => ({ ok: true }),
    promoteDevice: async () => ({ ok: true }),
    relinkDevice: async () => ({ ok: true, canceled: true }),
    deleteDeviceOrphan: async () => ({ ok: true }),
    openDeviceAdd: async () => ({ canceled: true }),
    // 其余 App 启动需要的通用 IPC
    listPresets: async () => [],
    loadPreset: async () => null,
    listLogos: async () => [],
    listTextures: async () => [],
    listTemplates: async () => [],
    listWallCovers: async () => [],
    listGradePresets: async () => [],
    getPrefs: async () => ({ fontScale: 1, theme: 'dark', autoCheck: 'off' }),
    getUser: async () => null,
    getAppInfo: async () => ({ version: '0.1.33', electron: '45', chrome: '1', node: '1',
        platform: 'win32', arch: 'x64', packaged: false, portable: false, userData: '', appPath: '' }),
    savePrefs: async () => ({ ok: true }),
    saveUser: async () => ({ ok: true }),
    checkForUpdates: async () => ({ ok: true }),
    openExternal: async () => ({ ok: true })
});
