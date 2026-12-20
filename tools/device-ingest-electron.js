// 机型入库的 Electron 子脚本：JPG 解码 / 缩略图 / 真管线渲染预览。
// 由 tools/device-ingest.js 通过 tools/run-electron.js 调用；单独跑也可以。
//   node tools/run-electron.js tools/device-ingest-electron.js decode <in> <out>
//   node tools/run-electron.js tools/device-ingest-electron.js thumb <id>
//   node tools/run-electron.js tools/device-ingest-electron.js shot <id>
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const { PNG } = require('pngjs');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.join(__dirname, '..');
const DEV = path.join(ROOT, 'src', 'renderer', 'assets', 'devices');
const TMP = path.join(ROOT, '.tmp');
// run-electron.js 会在脚本路径前塞入 Chromium 开关，process.argv 下标不稳定；
// 用环境变量传参（项目里 test-mobile-* 也是这么做的）。
const [mode, a1, a2] = JSON.parse(process.env.DEVICE_INGEST_ARGS || '[]');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decode(inFile, outFile) {
    const im = nativeImage.createFromPath(inFile);
    if (im.isEmpty()) throw new Error('图片解码失败: ' + inFile);
    const size = im.getSize();
    const buf = im.toBitmap(); // BGRA
    const img = new PNG({ width: size.width, height: size.height });
    for (let p = 0; p < size.width * size.height; p++) {
        const i = p * 4;
        img.data[i] = buf[i + 2]; img.data[i + 1] = buf[i + 1]; img.data[i + 2] = buf[i]; img.data[i + 3] = buf[i + 3];
    }
    fs.writeFileSync(outFile, PNG.sync.write(img));
    console.log('decode', size.width + 'x' + size.height, path.basename(outFile));
    app.exit(0);
}

function thumb(id) {
    // 侧栏缩略图用原件（屏幕没挖洞），没有原件才退回挖洞素材——与主进程 deviceThumbOf 同规则。
    // 内置素材已统一 WebP：原件是 <id>-src.webp，而 Electron nativeImage 解不了 WebP，
    // 会读空后退回挖洞主素材，缩略图屏幕就变成透明、列表里露出灰底（A65/A68 踩过）。
    // 这里先用 ffmpeg 把 webp 原件解码成临时 PNG，再交给 nativeImage 缩放。
    let file = path.join(DEV, id + '-src.png');
    if (!fs.existsSync(file)) {
        const wp = path.join(DEV, id + '-src.webp');
        if (fs.existsSync(wp)) {
            const tmp = path.join(TMP, id + '-thumb-origin.png');
            const r = spawnSync(process.env.FFMPEG || 'ffmpeg',
                ['-y', '-loglevel', 'error', '-i', wp, '-pix_fmt', 'rgba', tmp], { encoding: 'utf8' });
            if (r.status === 0 && fs.existsSync(tmp)) file = tmp;
        }
    }
    if (!fs.existsSync(file)) file = path.join(DEV, id + '.png');
    const im = nativeImage.createFromPath(file);
    if (im.isEmpty()) throw new Error('读不到素材: ' + file);
    const out = im.resize({ width: 200 });
    const dest = path.join(DEV, id + '-thumb.png');
    fs.writeFileSync(dest, out.toPNG());
    console.log('thumb', out.getSize(), (fs.statSync(dest).size / 1024).toFixed(1) + 'KB');
    app.exit(0);
}

const schema = require(path.join(ROOT, 'src', 'shared', 'device-schema.js'));
const { buildStackTemplate } = require(path.join(ROOT, 'src', 'main', 'device-stack.js'));

function devList() {
    const builtin = [];
    for (const f of fs.readdirSync(DEV)) {
        if (!/\.json$/i.test(f)) continue;
        const id = f.replace(/\.json$/i, '');
        const tpl = JSON.parse(fs.readFileSync(path.join(DEV, f), 'utf8'));
        if (String(tpl.variant || '').toLowerCase() === 'stack') continue;
        const d = schema.normalizeDevice(tpl, id, {});
        const imgLayer = tpl.layers.find((l) => l.type === 'image');
        const p = imgLayer ? path.join(ROOT, 'src', 'renderer', imgLayer.src) : path.join(DEV, id + '.png');
        const b = fs.readFileSync(p);
        const size = { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
        builtin.push(Object.assign({}, d, {
            template: tpl, stackTemplate: buildStackTemplate(tpl, size),
            thumb: 'assets/devices/' + id + '.png', size
        }));
    }
    return { builtin, user: [], hiddenCount: 0 };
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
ipcMain.handle('list-devices', () => devList());

const PHOTO = `(() => { const c=document.createElement('canvas'); c.width=1500;c.height=1000;
    const g=c.getContext('2d');
    const sky=g.createLinearGradient(0,0,0,620);
    sky.addColorStop(0,'#1d3a5f'); sky.addColorStop(0.45,'#7c9cbb'); sky.addColorStop(0.75,'#f0b878'); sky.addColorStop(1,'#f7d9a8');
    g.fillStyle=sky; g.fillRect(0,0,1500,1000);
    g.fillStyle='#3a4a5c'; g.beginPath(); g.moveTo(0,620); g.lineTo(240,400); g.lineTo(430,560); g.lineTo(650,330);
    g.lineTo(900,540); g.lineTo(1150,390); g.lineTo(1360,560); g.lineTo(1500,470); g.lineTo(1500,700); g.lineTo(0,700); g.closePath(); g.fill();
    g.fillStyle='#e8eef3'; g.beginPath(); g.moveTo(650,330); g.lineTo(700,375); g.lineTo(660,380); g.lineTo(628,360); g.closePath(); g.fill();
    const lake=g.createLinearGradient(0,700,0,1000); lake.addColorStop(0,'#5b7f9e'); lake.addColorStop(1,'#25384a');
    g.fillStyle=lake; g.fillRect(0,700,1500,300);
    g.globalAlpha=0.25; g.fillStyle='#f0b878'; g.fillRect(0,700,1500,60); g.globalAlpha=1;
    g.fillStyle='#141a20'; g.beginPath(); g.moveTo(0,1000); g.lineTo(0,880); g.lineTo(160,850); g.lineTo(300,930); g.lineTo(360,1000); g.closePath(); g.fill();
    return { el:c, name:'ingest-test.jpg', path:'', w:1500, h:1000, exif:{ aperture:'f/2.8', shutter:'1/120 s', iso:'ISO 100', dateTime:'2026:12:14 10:22:31' }, customSettings:null }; })()`;

async function shot(id) {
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
    const found = await exec(`App._deviceList.builtin.filter(d=>d.id==='${id}').map(d=>d.id+' | '+d.name+' | '+d.size.w+'x'+d.size.h)`);
    console.log('渲染目标', JSON.stringify(found));
    if (!found.length) throw new Error('真管线里找不到机型: ' + id);
    await exec(`(() => { App.images.length=0; App.tplMap={}; App.images.push(${PHOTO}); App.selectImage(0); return true; })()`);
    await sleep(900);
    const save = async (tag) => {
        const url = await exec(`App.dom.canvas.toDataURL('image/png')`);
        const buf = Buffer.from(String(url).split(',')[1], 'base64');
        const file = path.join(TMP, tag + '.png');
        fs.writeFileSync(file, buf);
        const p = PNG.sync.read(buf);
        console.log(tag, p.width + 'x' + p.height, (buf.length / 1024 / 1024).toFixed(2) + 'MB');
    };
    await exec(`App.applyDevice('${id}','classic')`);
    await sleep(900); await save(id + '-classic');
    await exec(`App.applyDevice('${id}','stack')`);
    await sleep(1100); await save(id + '-stack');
    app.exit(0);
}

if (mode === 'decode') {
    if (!a1 || !a2) { console.error('用法: decode <in> <out>'); app.exit(2); }
    app.whenReady().then(() => decode(a1, a2)).catch((e) => { console.error(e); app.exit(1); });
} else if (mode === 'thumb') {
    if (!a1) { console.error('用法: thumb <id>'); app.exit(2); }
    app.whenReady().then(() => thumb(a1)).catch((e) => { console.error(e); app.exit(1); });
} else if (mode === 'shot') {
    if (!a1) { console.error('用法: shot <id>'); app.exit(2); }
    app.whenReady().then(() => shot(a1)).catch((e) => { console.error(e); app.exit(1); });
} else {
    console.error('用法: decode|thumb|shot'); app.exit(2);
}
