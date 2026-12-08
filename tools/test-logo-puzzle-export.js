// 拼图里的 Logo / 文字转图片元素：预览要画、导出要画、导出尺寸要跟着画布等比缩放。
// 旧实现：renderPuzzle 只画格子/字幕，用户元素只存在于模板里 —— 预览看不见、导出更没有；
// 即使补上绘制，导出按 4000px 渲染而预览只有 1600px，不补 size 缩放 logo 会小一圈。
// 用法: node tools/run-electron.js tools/test-logo-puzzle-export.js
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, BrowserWindow, ipcMain } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.join(__dirname, '..');
const TMP_UD = path.join(os.tmpdir(), 'qfs-test-logopuzzle-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });

const failures = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) failures.push(label + (extra ? ': ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons',
    'list-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
ipcMain.handle('listMarks', () => []);
for (const c of ['save-prefs', 'save-user', 'logout-user', 'save-template', 'delete-template',
    'rename-template', 'export-template', 'export-qfs', 'copy-text', 'save-diagnostics',
    'check-for-updates', 'quit-and-install', 'open-external', 'open-data-dir', 'save-image-base64',
    'save-images-batch', 'load-acr-tables', 'load-acr-shadows']) ipcMain.handle(c, () => ({ ok: true }));
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs',
    'load-template', 'read-exif']) ipcMain.handle(c, () => ({ canceled: true }));
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);
ipcMain.handle('pick-export-location', () => ({ mode: 'file', filePath: path.join(os.tmpdir(), 'qfs-logo-puzzle.png') }));
ipcMain.handle('write-export-files', (_e, p) => ({ ok: (p && p.files ? p.files.length : 0), fail: 0 }));

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: 1280, height: 900, show: false,
        webPreferences: {
            preload: path.join(ROOT, 'tools', 'preload-measure.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true,
            backgroundThrottling: false
        }
    });
    win.webContents.on('console-message', (_e, l, m) => {
        const s = String(m);
        if (l >= 2 && !/willReadFrequently/.test(s)) console.log('  [renderer] ' + s.slice(0, 200));
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = (x) => win.webContents.executeJavaScript(x);
    for (let i = 0; i < 120; i++) {
        if (await exec('!!(window.App && App.dom && App.dom.canvas && window.__renderPuzzle)')) break;
        await sleep(200);
    }

    const out = await exec(`(async () => {
        const A = window.App;
        const res = [];
        const add = (ok, label, got) => res.push({ ok: !!ok, label, got: String(got) });
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        const cv = () => A.dom.canvas;

        // 真像素小图（拼图渲染需要能解码的图）
        const ims = [];
        for (let i = 0; i < 4; i++) {
            const c = document.createElement('canvas'); c.width = 240; c.height = 180;
            const g = c.getContext('2d');
            g.fillStyle = ['#c06030', '#30a060', '#3060c0', '#c0a030'][i];
            g.fillRect(0, 0, c.width, c.height);
            const src = c.toDataURL('image/png');
            const img = new Image();
            await new Promise(r => { img.onload = r; img.onerror = r; img.src = src; });
            ims.push({ el: img, name: 'p' + i + '.png', w: 240, h: 180, exif: {}, customSettings: null, thumb: src });
        }
        A.images = ims; A.currentIdx = 0; A.image = ims[0]; A.selectedIdx = [0]; A.batchSel = [];
        A.imageTemplates = new Map();
        A.template = A.defaultTemplate();
        const pk = A.template.puzzle;
        pk.enabled = 1; pk.layout = 'grid4'; pk.layoutType = 6; pk.gap = 10;
        pk.slots = { 0: { imageIndex: 0 }, 1: { imageIndex: 1 }, 2: { imageIndex: 2 }, 3: { imageIndex: 3 } };
        ims[0].customSettings = JSON.parse(JSON.stringify(A.template));
        A.imageTemplates.set(ims[0], ims[0].customSettings);
        A.buildThumbnails(); A.updateEmptyState(); A.afterImageSelect();
        A.scheduleRender(true);
        await A.flushRender();

        // 洋红方块，便于按像素定位/量尺寸
        const lc = document.createElement('canvas'); lc.width = 200; lc.height = 100;
        const lg = lc.getContext('2d'); lg.fillStyle = '#ff00ff'; lg.fillRect(0, 0, 200, 100);
        await A.addLogoElement({ name: 'probe', dataUrl: lc.toDataURL('image/png') });
        await A.flushRender();

        const el = A.template.logoElements[A.template.logoElements.length - 1];
        const prevW = cv().width, prevH = cv().height;
        const mag = () => {
            const c = cv();
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            let n = 0, minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
            for (let y = 0; y < c.height; y++) {
                for (let x = 0; x < c.width; x++) {
                    const i = (y * c.width + x) * 4;
                    if (d[i] > 240 && d[i + 1] < 20 && d[i + 2] > 240 && d[i + 3] > 200) {
                        n++; if (x < minX) minX = x; if (x > maxX) maxX = x;
                        if (y < minY) minY = y; if (y > maxY) maxY = y;
                    }
                }
            }
            return { n, minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
        };

        const p0 = mag();
        add(p0.n > 1000, '拼图预览能画出 Logo', p0.n);
        add(Math.abs(p0.w / prevW - el.size / prevW) < 0.03, '预览 Logo 宽度 = el.size（同一像素口径）',
            p0.w + ' vs ' + el.size + ' / canvas ' + prevW);
        add(Math.abs((p0.minX + p0.maxX) / 2 - prevW / 2) < prevW * 0.02,
            '默认居中：Logo 中心在画布中心', (p0.minX + p0.maxX) / 2 + ' vs ' + prevW / 2);

        // 位置走 rel 比例：换到 25% / 75% 后应仍在同一比例处
        el.rx = 0.25; el.ry = 0.75;
        try { window.__renderPuzzle(A, false, false); } catch (e) {}
        const p1 = mag();
        add(p1.n > 1000 && Math.abs((p1.minX + p1.maxX) / 2 - prevW * 0.25) < prevW * 0.02,
            '拼图里 Logo 按 rel 比例定位', (p1.minX + p1.maxX) / 2 + ' vs ' + prevW * 0.25);
        el.rx = 0.5; el.ry = 0.5;
        try { window.__renderPuzzle(A, false, false); } catch (e) {}
        // 拼图内部有基准坐标 → 后备像素的缩放；渲染结束后必须回到单位变换，
        // 否则随后画的选中框/参考线会按缩放后的尺寸落位（用户看到“Logo 位置/大小变了”）。
        const mt = cv().getContext('2d').getTransform();
        add(Math.abs(mt.a - 1) < 1e-6 && Math.abs(mt.d - 1) < 1e-6
            && Math.abs(mt.e) < 1e-6 && Math.abs(mt.f) < 1e-6,
            '拼图渲染后画布变换回到单位矩阵（选中框/参考线不缩放）',
            [mt.a, mt.d, mt.e, mt.f].join(','));

        // 走真实导出链路：拼图导出 1080px，导出画布上仍要有 Logo，且相对宽度不变
        const before = { x: el.x, y: el.y, size: el.size, rx: el.rx, ry: el.ry };
        A.dom.selFormat.value = 'png';
        A.dom.selExportSize.value = '1080';
        let exported = null;
        const origEnc = A._encodeExportCanvas;
        A._encodeExportCanvas = async function (canvas, mime, quality) {
            const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            let n = 0, minX = 1e9, maxX = -1;
            for (let y = 0; y < canvas.height; y++) {
                for (let x = 0; x < canvas.width; x++) {
                    const i = (y * canvas.width + x) * 4;
                    if (d[i] > 240 && d[i + 1] < 20 && d[i + 2] > 240 && d[i + 3] > 200) {
                        n++; if (x < minX) minX = x; if (x > maxX) maxX = x;
                    }
                }
            }
            exported = { n, w: maxX - minX + 1, canvasW: canvas.width };
            return origEnc.call(A, canvas, mime, quality);
        };
        await A.exportImage();
        A._encodeExportCanvas = origEnc;
        const after = { x: el.x, y: el.y, size: el.size, rx: el.rx, ry: el.ry };

        add(!!exported && exported.n > 1000, '拼图导出成品里有 Logo', exported ? exported.n : 'null');
        add(!!exported && Math.abs(exported.w / exported.canvasW - el.size / prevW) < 0.03,
            '导出 Logo 相对宽度与预览一致（元素随导出尺寸缩放）',
            exported ? (exported.w + '/' + exported.canvasW + ' vs ' + (el.size / prevW).toFixed(3)) : 'null');
        add(JSON.stringify(before) === JSON.stringify(after), '导出不修改软件里正在编辑的 Logo 位置/尺寸',
            JSON.stringify(after));

        // 拼图面板自己的「导出拼图」按钮走另一条 4000px 通道，也必须缩放元素。
        await A.flushRender();
        const beforePanel = { x: el.x, y: el.y, size: el.size, rx: el.rx, ry: el.ry };
        let exportedPanel = null;
        A._encodeExportCanvas = async function (canvas, mime, quality) {
            const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            const step = Math.max(1, Math.floor(canvas.width / 800));
            let n = 0, minX = 1e9, maxX = -1;
            for (let y = 0; y < canvas.height; y += step) {
                for (let x = 0; x < canvas.width; x += step) {
                    const i = (y * canvas.width + x) * 4;
                    if (d[i] > 240 && d[i + 1] < 20 && d[i + 2] > 240 && d[i + 3] > 200) {
                        n++; if (x < minX) minX = x; if (x > maxX) maxX = x;
                    }
                }
            }
            exportedPanel = { n, w: maxX - minX + 1, canvasW: canvas.width };
            return origEnc.call(A, canvas, mime, quality);
        };
        await A.exportPuzzle();
        A._encodeExportCanvas = origEnc;
        const afterPanel = { x: el.x, y: el.y, size: el.size, rx: el.rx, ry: el.ry };
        add(!!exportedPanel && exportedPanel.n > 100, '拼图面板「导出拼图」成品里有 Logo',
            exportedPanel ? exportedPanel.n : 'null');
        add(!!exportedPanel && Math.abs(exportedPanel.w / exportedPanel.canvasW - el.size / prevW) < 0.03,
            '拼图面板导出同样按 4000px 倍率缩放 Logo',
            exportedPanel ? (exportedPanel.w + '/' + exportedPanel.canvasW + ' vs ' + (el.size / prevW).toFixed(3)) : 'null');
        add(JSON.stringify(beforePanel) === JSON.stringify(afterPanel), '拼图面板导出不修改正在编辑的模板',
            JSON.stringify(afterPanel));

        // ①f 换图后画布还没重画完就加 Logo：不能拿上一帧的小画布定 size。
        // 旧实现 addLogoElement 直接读 dom.canvas.width，下一帧画布变大，Logo 就“变小了”。
        A.template = A.defaultTemplate();
        A.template.puzzle.enabled = 0;
        A.template.logoElements = [];
        A.selectedEls = [];
        const mk = async (w, h, color) => {
            const c = document.createElement('canvas'); c.width = w; c.height = h;
            c.getContext('2d').fillStyle = color; c.getContext('2d').fillRect(0, 0, w, h);
            const el2 = new Image();
            await new Promise(r => { el2.onload = r; el2.onerror = r; el2.src = c.toDataURL('image/png'); });
            return { el: el2, name: 's' + w + '.png', w, h, exif: {}, customSettings: null };
        };
        const small = await mk(300, 200, '#2b4a63');
        const big = await mk(4000, 3000, '#4a632b');
        A.images = [small, big]; A.imageTemplates = new Map();
        A.image = small; A.currentIdx = 0; A.selectedIdx = [0];
        A.scheduleRender(true); await A.flushRender();
        const smallW = A.dom.canvas.width;
        A.image = big; A.currentIdx = 1; A.selectedIdx = [1];
        // 故意不等渲染：addLogoElement 内部应先 flush 到当前画布再量尺寸
        A.scheduleRender(true);
        await A.addLogoElement({ name: 'late', dataUrl: lc.toDataURL('image/png') });
        const largeW = A.dom.canvas.width;
        const elLate = A.template.logoElements[A.template.logoElements.length - 1];
        add(largeW > smallW * 2, '换大图后画布真的变大了', smallW + ' → ' + largeW);
        add(Math.abs(elLate.size - Math.round(largeW * 0.12)) <= 2,
            '加 Logo 前先等当前帧落定，按新画布定尺寸', elLate.size + ' vs ' + Math.round(largeW * 0.12));
        add(Math.abs(elLate.rx - 0.5) < 0.01 && Math.abs(elLate.ry - 0.5) < 0.01,
            '新 Logo 仍落在画布中心', elLate.rx + ',' + elLate.ry);

        return { res, canvas: prevW + 'x' + prevH, exported: exported ? exported.canvasW : 0, el: after };
    })()`);

    console.log('拼图 Logo 预览 / 导出回归');
    console.log('─'.repeat(72));
    for (const c of out.res) check(c.ok, c.label, c.got);
    console.log('  画布 ' + out.canvas + ' · 导出宽 ' + out.exported + ' · Logo ' + JSON.stringify(out.el));
    console.log('─'.repeat(72));
    if (failures.length) {
        console.log(`失败 ${failures.length} 项：${failures.join(' / ')}`);
        app.exit(1);
    } else {
        console.log('✓ 拼图 Logo 全部通过');
        app.exit(0);
    }
});
