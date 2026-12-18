// 机型卡「背景模糊」四周泛白回归：
//   虚化底片（role:'bg'）的槽位和图像外沿重合时，ctx.filter=blur 会把图像边缘的 alpha
//   一起羽化，底下米色纸从四边透出来 → 背景四周一圈白雾。
//   断言：用纯色照片渲染「上下拼」，上区四条边点的颜色必须和内部同一片模糊背景一致。
// 用法: node tools/run-electron.js tools/test-device-blur-edge.js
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
const { buildStackTemplate } = require(path.join(ROOT, 'src', 'main', 'device-stack.js'));
const DEVICE_ID = 'sony-a6000';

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
ipcMain.handle('list-devices', () => {
    const tpl = JSON.parse(fs.readFileSync(path.join(DEV, DEVICE_ID + '.json'), 'utf8'));
    const d = schema.normalizeDevice(tpl, DEVICE_ID, {});
    const imgLayer = tpl.layers.find((l) => l.type === 'image');
    const b = fs.readFileSync(path.join(ROOT, 'src', 'renderer', imgLayer.src));
    const size = { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    return { builtin: [Object.assign({}, d, {
        template: tpl, stackTemplate: buildStackTemplate(tpl, size),
        thumb: 'assets/devices/' + DEVICE_ID + '.png', size
    })], user: [], hiddenCount: 0 };
});

// 纯色照片：模糊后整张背景是同一个颜色，边缘任何偏亮都只可能来自底纸透出
const SOLID_PHOTO = `(() => { const c=document.createElement('canvas'); c.width=1500; c.height=1000;
    const g=c.getContext('2d'); g.fillStyle='rgb(60,80,100)'; g.fillRect(0,0,1500,1000);
    return { el:c, name:'blur-edge.png', path:'', w:1500, h:1000, exif:{}, customSettings:null }; })()`;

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
    await exec(`App.applyDevice('${DEVICE_ID}','stack')`);
    await sleep(1100);

    const info = await exec(`(() => {
        const cv = App.dom.canvas, g = cv.getContext('2d');
        const W = cv.width, H = cv.height;
        const d = g.getImageData(0, 0, W, H).data;
        const at = (x, y) => { const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
        // 取景保证：上区（虚化底片）左侧一条纯背景带，避开相机机身与照片槽
        const ref = at(Math.round(W * 0.03), Math.round(H * 0.1));
        const pts = [];
        // 上区四条边（离边 1~6px 的窄带），只取背景可见的位置
        for (const x of [Math.round(W * 0.02), Math.round(W * 0.5), W - Math.round(W * 0.02)]) {
            pts.push(['top', x, 2], ['top', x, 5]);
        }
        for (const y of [Math.round(H * 0.05), Math.round(H * 0.12), Math.round(H * 0.2)]) {
            pts.push(['left', 2, y], ['left', 5, y]);
        }
        // 右边带（相机右侧的空背景）
        for (const y of [Math.round(H * 0.03), Math.round(H * 0.08)]) {
            pts.push(['right', W - 3, y], ['right', W - 6, y]);
        }
        let worst = 0, worstAt = null;
        for (const [tag, x, y] of pts) {
            const p = at(x, y);
            for (let k = 0; k < 3; k++) {
                const df = Math.abs(p[k] - ref[k]);
                if (df > worst) { worst = df; worstAt = tag + '@' + x + ',' + y; }
            }
        }
        // 样点自身也得是预期的暗底（纯色 60,80,100 × 0.68 + 0 → 约 41,54,68）
        return { W, H, ref, worst, worstAt, sample: { left: at(3, Math.round(H * 0.1)), top: at(Math.round(W * 0.5), 3),
                 interior: at(Math.round(W * 0.03), Math.round(H * 0.1)) } };
    })()`);
    console.log('测量', JSON.stringify(info));
    check(!info.error && info.ref && info.ref[0] < 70 && info.ref[0] > 25,
        '上区虚化底片存在且是压暗后的照片底色', JSON.stringify(info.ref));
    check(info.worst <= 4,
        '虚化底片四边不泛白（边缘样点与内部背景色差 ≤ 4）', `最大差 ${info.worst} @ ${info.worstAt}`);

    // 机型卡另选画布比例：基准框居中、多出来的区域用同一张照片虚化补满（不再露纸色）
    await exec(`(() => { App.template.canvasRatio = '16:9'; if (App.normalizeTemplate) App.normalizeTemplate();
        if (App.scheduleRender) App.scheduleRender(true); return true; })()`);
    await sleep(900);
    const ext = await exec(`(() => {
        const cv = App.dom.canvas, g = cv.getContext('2d');
        const W = cv.width, H = cv.height;
        const d = g.getImageData(0, 0, W, H).data;
        const at = (x, y) => { const i = (y * W + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
        const corners = [at(3, 3), at(W - 4, 3), at(3, H - 4), at(W - 4, H - 4)];
        const isPhoto = corners.every((p) => Math.abs(p[0] - 60) <= 5 && Math.abs(p[1] - 80) <= 5 && Math.abs(p[2] - 100) <= 5);
        const isPaper = corners.some((p) => Math.abs(p[0] - 247) <= 12 && Math.abs(p[1] - 244) <= 12 && Math.abs(p[2] - 236) <= 12);
        return {
            ratio: W / H, baseRatio: (App._canvasBaseW || W) / (App._canvasBaseH || H),
            corners, isPhoto, isPaper
        };
    })()`);
    console.log('延展测量', JSON.stringify(ext));
    check(Math.abs(ext.ratio - 16 / 9) < 0.02 && Math.abs(ext.baseRatio - 16 / 9) < 0.02,
        '改 16:9 后画布按比例延展', `ratio=${ext.ratio.toFixed(3)} base=${ext.baseRatio.toFixed(3)}`);
    check(ext.isPhoto && !ext.isPaper,
        '延展区用同一张照片虚化补满，四角不露米色纸', JSON.stringify(ext.corners));

    // 结构回归：带模糊的 cover 照片必须走离屏边缘延展，不能直接 drawImage + filter
    const src = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'js', 'app-ai-layers.js'), 'utf8');
    check(src.includes('drawBlurCoverClamped(') && /blurPx > 0 && !rot && !prot && fit !== 'contain'/.test(src),
        '模糊 cover 照片走离屏延展路径 drawBlurCoverClamped');

    console.log(failures.length ? `\n未通过 ${failures.length} 项：` + failures.map((f) => '\n - ' + f).join('') : '\nALL PASS');
    win.destroy();
    app.exit(failures.length ? 1 : 0);
}).catch((e) => { console.error('FAIL', e && e.stack ? e.stack : e); app.exit(1); });
