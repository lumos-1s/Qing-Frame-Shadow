// 导出分辨率回归：拆成两件事——「原图尺寸」档到底出了多少像素、
// 以及照片在成品里有没有被二次缩放。
//
// 老口径是「成品长边 = 照片原图长边」，所以只要模板带外框（margin/相框/卡片纸面），
// 显示比例 min(1, displayMax/基准长边) 就先被压到 <1，照片跟着缩一圈：
//   4000px 原图 + 60px 白边 → 成品仍 4000，照片只剩 3883px；
//   机型卡片（照片只占画面一小块）更狠：4000px 原图在成品里只有 579px 宽。
// 现在的口径是「照片保持原图像素 1:1，成品长边 = 照片 + 外框」。
//
// 断言用无损 PNG 导出后逐像素比对照片区：只要照片被动过（缩放/重采样），
// 边缘像素就会变，比看尺寸更直接。
// 用法：node tools/run-electron.js tools/test-export-resolution.js
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app, BrowserWindow, ipcMain } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.join(__dirname, '..');
const OUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-exportres-'));
const fails = [];
const check = (ok, label, extra) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label + (extra ? ': ' + extra : ''));
};

// 主进程侧只留「位置 + 写盘」两条真实语义；其余通道给空实现。
let outPath = path.join(OUT_DIR, 'out.png');
ipcMain.handle('pick-export-location', () => ({ mode: 'file', filePath: outPath, token: 'test' }));
ipcMain.handle('write-export-files', (_e, payload) => {
    const files = (payload && payload.files) || [];
    let ok = 0, fail = 0;
    for (const f of files) {
        try {
            if (f.bytes) fs.writeFileSync(outPath, Buffer.from(f.bytes));
            else if (f.data) fs.writeFileSync(outPath, Buffer.from(String(f.data), 'base64'));
            else { fail++; continue; }
            ok++;
        } catch (_) { fail++; }
    }
    return { ok, fail };
});
for (const c of ['list-devices', 'list-presets', 'list-logos', 'list-textures', 'list-templates', 'list-wall-covers',
    'list-grade-presets', 'list-custom-icons', 'list-marks', 'load-all-presets', 'load-acr-tables', 'load-acr-shadows',
    'save-prefs', 'save-user', 'logout-user', 'save-template', 'delete-template', 'rename-template', 'export-template',
    'export-qfs', 'copy-text', 'save-diagnostics', 'check-for-updates', 'quit-and-install', 'open-external',
    'open-data-dir', 'save-image-base64', 'save-images-batch', 'save-device', 'restore-devices']) {
    ipcMain.handle(c, () => (c.startsWith('list-') ? [] : { ok: true }));
}
for (const c of ['open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'load-template', 'read-exif', 'open-image']) {
    ipcMain.handle(c, () => ({ canceled: true }));
}
ipcMain.handle('get-prefs', () => ({ fontScale: 1, theme: 'dark', autoCheck: 'off' }));
ipcMain.handle('get-user', () => null);
ipcMain.handle('get-app-info', () => ({ version: '0.1.33', electron: '45', chrome: '1', node: '1',
    platform: 'win32', arch: 'x64', packaged: false, portable: false, userData: process.env.TEMP, appPath: ROOT }));

async function main() {
    const win = new BrowserWindow({ width: 1200, height: 900, useContentSize: true, show: false,
        paintWhenInitiallyHidden: true, backgroundColor: '#181B1A',
        webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = async (x) => {
        try { return await win.webContents.executeJavaScript('(async () => { ' + x + ' })()'); }
        catch (e) { return 'ERR ' + (e && e.message); }
    };
    await new Promise((r) => setTimeout(r, 700));
    await exec(`localStorage.setItem('qfs_intro_done','1');
        try { App.closeIntro && App.closeIntro(); } catch(_){}
        try { App.closePresetWall && App.closePresetWall(true); } catch(_){} return true;`);
    win.showInactive();

    // 照片：400×300 纯色 + 四角标记。任何缩放都会让角落 2px 标记的像素值变掉。
    const W = 400, H = 300;
    await exec(`
        const c = document.createElement('canvas'); c.width = ${W}; c.height = ${H};
        Object.defineProperty(c, 'naturalWidth', { value: ${W} });
        Object.defineProperty(c, 'naturalHeight', { value: ${H} });
        const g = c.getContext('2d');
        g.fillStyle = '#3d6b8a'; g.fillRect(0, 0, ${W}, ${H});
        g.fillStyle = '#ff0000'; g.fillRect(0, 0, 2, 2);
        g.fillStyle = '#00ff00'; g.fillRect(${W} - 2, 0, 2, 2);
        g.fillStyle = '#0000ff'; g.fillRect(0, ${H} - 2, 2, 2);
        g.fillStyle = '#ffff00'; g.fillRect(${W} - 2, ${H} - 2, 2, 2);
        const p = { el: c, name: 'res', path: '', w: ${W}, h: ${H}, exif: {}, customSettings: null };
        App.images.length = 0; App.tplMap = {}; App.images.push(p); App.selectImage(0);
        const m = 20;
        App.template = { layerList: [], baseMargin: { marginTop: m, marginBottom: m, marginLeft: m, marginRight: m,
            bgColor: '#ffffff', imgScale: 1 }, canvasColor: '#ffffff', photoFrameStyle: 'NONE' };
        App.normalizeTemplate && App.normalizeTemplate();
        document.getElementById('selFormat').value = 'png';
        App.scheduleRender(true);
        return true;`);
    await new Promise((r) => setTimeout(r, 800));

    outPath = path.join(OUT_DIR, 'margin.png');
    const r = await exec(`try { await App.exportImage(); return 'done'; } catch (e) { return 'ERR ' + (e && e.message); }`);
    check(r === 'done', '导出流程跑完（PNG、单张、20px 白边）', String(r));
    check(fs.existsSync(outPath), '成品已落盘', outPath);

    if (fs.existsSync(outPath)) {
        const b = fs.readFileSync(outPath);
        const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
        // 语义：照片 400×300 保持 1:1，四周各 20px 白边 → 成品 440×340
        check(w === W + 40 && h === H + 40, '成品 = 照片原尺寸 + 边框（不吃照片像素）', `${w}×${h}，期望 440×340`);
        const back = await exec(`return await new Promise((res) => {
            const im = new Image();
            im.onload = () => {
                const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
                const g = c.getContext('2d'); g.drawImage(im, 0, 0);
                const px = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data).slice(0, 3).join(',');
                res(JSON.stringify({ tl: px(20, 20), tr: px(20 + ${W} - 1, 20),
                    bl: px(20, 20 + ${H} - 1), br: px(20 + ${W} - 1, 20 + ${H} - 1),
                    border: px(2, 2) }));
            };
            im.onerror = () => res('ERR load');
            im.src = 'file:///' + ${JSON.stringify(outPath.replace(/\\/g, '/'))};
        });`);
        let got = {};
        try { got = JSON.parse(String(back)); } catch (_) { got = {}; }
        check(got.tl === '255,0,0' && got.tr === '0,255,0' && got.bl === '0,0,255' && got.br === '255,255,0',
            '照片 1:1 —— 四角标记像素原样落在成品里（无缩放/重采样）', back);
        check(got.border === '255,255,255', '边框是模板白底', got.border);
    }

    // 卡片：照片只占纸面一小块，导出上限从 6000 放到 8192，照片像素应随之变大。
    const card = await exec(`
        App.template = { layers: [{ type: 'photo', x: 0.5, y: 0.5, w: 0.03, h: 0.03, fit: 'cover' }],
            canvasRatio: '1:1', canvasColor: '#ffffff' };
        const cap = (base) => window.AiLayers.computeFrameSize(400, 300, App.template.layers,
            { maxBase: base, canvasRatio: '1:1' }).W;
        const previewEdge = cap(6000);
        App.uiDprOverride = 1;
        App.displayMax = 999999;
        try { window.__render(App, false); } catch (e) { return 'ERR ' + e.message; }
        const cv = App.dom.canvas;
        const slot = window.AiLayers.photoSlot(App.template.layers[0]);
        const out = { previewEdge, edge: Math.max(cv.width, cv.height), photo: Math.round(slot.w * cv.width) };
        delete App.uiDprOverride; delete App.exportScale;
        return JSON.stringify(out);`);
    let cardOut = {};
    try { cardOut = JSON.parse(String(card)); } catch (_) { cardOut = {}; }
    check(cardOut.previewEdge === 6000, '预览口径：卡片纸面按 6000 封顶（不拖慢预览）', JSON.stringify(cardOut));
    check(cardOut.edge === 8192, '导出口径：卡片纸面放到 8192', JSON.stringify(cardOut));
    check(cardOut.photo === 246, '导出：照片像素随纸面一起变大（8192×3%）', String(cardOut.photo));

    app.exit(fails.length ? 1 : 0);
}

app.whenReady().then(main).catch((e) => { console.error('ERR', e && e.stack || e); app.exit(1); });
process.on('exit', () => {
    try { fs.rmSync(OUT_DIR, { recursive: true, force: true }); } catch (_) { /* 临时目录清不掉不影响结果 */ }
    if (fails.length) console.log(`\n✖ ${fails.length} 项失败`);
    else console.log('\n✓ 导出分辨率检查全部通过');
});
