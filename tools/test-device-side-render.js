// 左右拼 4:3 渲染回归（引擎基准画幅）：
//   左右拼改成 4:3 画布后，engine 里仍写死基准画幅 '1:1'，computeFrameSize 先算出正方形基准框，
//   deviceCanvasBox 再把画布向左右延展成 4:3 并把内容居中 → 卡片只占中间 3/4 宽（两边露米色纸），
//   倒放的机身（宽高互换）和屏幕洞错位，屏幕里的照片叠到机身上。
//   断言：套用左右拼后画布是 4:3、四角都被照片铺满（不露米色纸）、主照片槽几何与模板洞一致。
// 用法: node tools/run-electron.js tools/test-device-side-render.js
'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.join(__dirname, '..');
const DEV = path.join(ROOT, 'src', 'renderer', 'assets', 'devices');
const failures = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) failures.push(label + (extra ? ': ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const schema = require(path.join(ROOT, 'src', 'shared', 'device-schema.js'));
const { imageSize } = require(path.join(ROOT, 'src', 'main', 'image-size.js'));
const L = require(path.join(ROOT, 'src', 'shared', 'device-layouts.js'));

function loadDevices() {
    const builtin = [];
    for (const f of fs.readdirSync(DEV)) {
        if (!/\.json$/i.test(f)) continue;
        const id = f.replace(/\.json$/i, '');
        const tpl = JSON.parse(fs.readFileSync(path.join(DEV, f), 'utf8'));
        if (String(tpl.variant || '').toLowerCase() === 'stack') continue;
        const d = schema.normalizeDevice(tpl, id, {});
        const imgLayer = tpl.layers.find((l) => l.type === 'image');
        const p = imgLayer ? path.join(ROOT, 'src', 'renderer', imgLayer.src) : path.join(DEV, id + '.webp');
        if (!fs.existsSync(p)) continue;
        const dim = imageSize(p);
        if (!dim) continue;
        const size = { w: dim.width, h: dim.height };
        builtin.push(Object.assign({}, d, { template: tpl, thumb: 'assets/devices/' + id + '.webp', size }));
    }
    L.attachLayouts(builtin, []);
    return { builtin, user: [], hiddenCount: 0 };
}
const DEVICES = loadDevices();
// 一台倒放机身（佳能 R50）+ 一台正立机身（大疆 Action 4）；库被改过就退回到任意两台
const preferred = ['canon-eos-r50', 'dji-osmo-action-4']
    .map((id) => DEVICES.builtin.find((d) => d.id === id && d.sideTemplate))
    .filter(Boolean);
const TARGETS = preferred.length ? preferred : DEVICES.builtin.filter((d) => d.sideTemplate).slice(0, 2);
if (!TARGETS.length) {
    console.error('FAIL 机型库里没有可用于左右拼的机型');
    process.exit(2);
}

for (const c of ['list-presets', 'list-logos', 'list-textures', 'list-templates', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
for (const c of ['save-prefs', 'save-user', 'logout-user', 'save-template', 'delete-template', 'rename-template',
    'export-template', 'export-qfs', 'copy-text', 'save-diagnostics', 'check-for-updates', 'quit-and-install',
    'open-external', 'open-data-dir', 'save-image-base64', 'save-images-batch', 'load-acr-tables', 'load-acr-shadows',
    'list-custom-icons', 'list-marks', 'load-all-presets', 'save-device', 'restore-devices']) ipcMain.handle(c, () => ({ ok: true }));
for (const c of ['open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'load-template',
    'pick-export-location', 'write-export-files', 'read-exif', 'open-image']) ipcMain.handle(c, () => ({ canceled: true }));
ipcMain.handle('get-prefs', () => ({ fontScale: 1, theme: 'dark', autoCheck: 'off' }));
ipcMain.handle('get-user', () => null);
ipcMain.handle('get-app-info', () => ({ version: '0.1.37', electron: '45', chrome: '1', node: '1',
    platform: 'win32', arch: 'x64', packaged: false, portable: false, userData: process.env.TEMP, appPath: ROOT }));
ipcMain.handle('list-devices', () => DEVICES);

// 纯色照片：背景虚化后仍是同一片颜色，画布四角只要出现米色纸就说明照片没铺满
const SOLID_PHOTO = `(() => { const c=document.createElement('canvas'); c.width=1500; c.height=1000;
    const g=c.getContext('2d'); g.fillStyle='rgb(60,80,100)'; g.fillRect(0,0,1500,1000);
    return { el:c, name:'side-render.png', path:'', w:1500, h:1000, exif:{}, customSettings:null }; })()`;

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false,
        paintWhenInitiallyHidden: true, backgroundColor: '#181B1A',
        webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = (x) => win.webContents.executeJavaScript(x);
    await sleep(700);
    await exec(`(() => { localStorage.setItem('qfs_intro_done','1');
        try { App.closeIntro && App.closeIntro(); } catch(_){}
        try { App.closePresetWall && App.closePresetWall(true); } catch(_){} return true; })()`);
    win.showInactive();
    for (let i = 0; i < 40; i++) { if (await exec(`!!(window.App && App._deviceList)`)) break; await sleep(200); }
    await exec(`(() => { App.images.length=0; App.tplMap={}; App.images.push(${SOLID_PHOTO}); App.selectImage(0); return true; })()`);
    await sleep(900);

    for (const dev of TARGETS) {
        const id = dev.id;
        await exec(`App.applyDevice(${JSON.stringify(id)},'side')`);
        await sleep(1200);
        const info = await exec(`(() => {
            const cv = App.dom.canvas, W = cv.width, H = cv.height;
            const g = cv.getContext('2d');
            const d = g.getImageData(0, 0, W, H).data;
            const at = (x, y) => { const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
            const layers = App.template.layers || [];
            const hole = layers.find((l) => l && l.type === 'photo' && String(l.role || '').toLowerCase() !== 'bg');
            const nearPaper = (p) => Math.abs(p[0] - 247) < 16 && Math.abs(p[1] - 244) < 16 && Math.abs(p[2] - 236) < 16;
            const corners = [at(2, 2), at(W - 3, 2), at(2, H - 3), at(W - 3, H - 3)];
            const pr = App._photoRect || null;
            // _photoRect 是「基准坐标」（逻辑画布 bx×by），与显示画布像素不同口径
            const base = (typeof App.aiCanvasBase === 'function') ? App.aiCanvasBase() : { bw: W, bh: H };
            const bw = Math.max(1, base.bw), bh = Math.max(1, base.bh);
            return {
                W, H, ratio: W / H,
                variant: App.template.device && App.template.device.variant,
                canvasRatio: App.template.canvasRatio,
                hole: hole ? { x: hole.x, y: hole.y, w: hole.w, h: hole.h } : null,
                rect: pr ? { x: pr.x / bw, y: pr.y / bh, w: pr.w / bw, h: pr.h / bh } : null,
                paperHits: corners.filter(nearPaper).length,
                corners
            };
        })()`);
        console.log('测量', id, JSON.stringify(info));
        check(info.variant === 'side' && info.canvasRatio === '4:3' && Math.abs(info.ratio - 4 / 3) < 0.01,
            id + '：左右拼画布是 4:3', `ratio=${info.ratio.toFixed(3)} W=${info.W} H=${info.H} canvasRatio=${info.canvasRatio}`);
        check(info.paperHits === 0,
            id + '：照片 / 虚化底铺满画布，四角不露米色纸', `paperHits=${info.paperHits} corners=${JSON.stringify(info.corners)}`);
        const okRect = info.hole && info.rect
            && Math.abs(info.rect.x - info.hole.x) < 0.006 && Math.abs(info.rect.y - info.hole.y) < 0.006
            && Math.abs(info.rect.w - info.hole.w) < 0.006 && Math.abs(info.rect.h - info.hole.h) < 0.006;
        check(!!okRect, id + '：屏幕照片槽与模板洞几何一致（不叠到机身上）',
            `hole=${JSON.stringify(info.hole)} rect=${JSON.stringify(info.rect)}`);
    }

    console.log(failures.length ? `\n未通过 ${failures.length} 项：` + failures.map((f) => '\n - ' + f).join('') : '\nALL PASS');
    win.destroy();
    app.exit(failures.length ? 1 : 0);
}).catch((e) => { console.error('FAIL', e && e.stack ? e.stack : e); app.exit(1); });
