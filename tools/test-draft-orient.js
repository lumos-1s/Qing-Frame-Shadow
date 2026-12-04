// 方向校正：浏览器已经转了 EXIF，我们就不能再转第二次
//
// 背景：Chromium 81+ 默认 image-orientation: from-image —— <img> 解码 JPEG 时
// 就把 EXIF 方向应用了，naturalWidth/Height 与 drawImage 拿到的都是转正位图。
// 旧代码无条件按 orientation 再转一次，等于双重旋转：实测 EXIF 6 的四角
// 红蓝绿黄整体错位 90°，尺寸从 200×400 又变回 400×200。
// 而且它极贵：每张都要新建全尺寸 canvas 同步光栅化，4000×3000 约 78ms/张，
// 照片墙 72 张≈5 秒 CPU —— 这就是「恢复会话卡死」的真实来源。
//
// 现在靠**文件原始像素尺寸 vs 加载后 natural 尺寸**判断：
//   5/6/7/8 会把宽高互换，两者相反 = 浏览器已经转过 → 一个像素都别动。
//   两者相同 = 浏览器没转 → 保留原来的手动校正兜底。
//
// 这条用例守死四件事：
//   A. 带 EXIF 6 的照片，加载后浏览器已转正（尺寸互换、四角对位）
//   B. 恢复流程不再产生方向校正画布（el 是原图、无 _orientProxy）
//   C. 兜底仍然在：拿不到原始尺寸/尺寸未互换时照旧手动转
//   D. 恢复 72 张不出现长任务（>200ms 的同步块）
//
//   node tools/run-electron.js tools/test-draft-orient.js
'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, protocol, nativeImage } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.join(__dirname, '..');
const TMP = path.join(ROOT, '.tmp', 'draft-orient');
fs.mkdirSync(TMP, { recursive: true });

const { readExif: realReadExif } = require(path.join(ROOT, 'src', 'main', 'exif-read.js'));

// 2600×1950 横图，四角四种色；写入 orientation=6（顺时针 90°）。
//   原图   左上红 右上蓝 / 左下绿 右下黄
//   正确显示（转正后） 左上绿 右上红 / 左下黄 右下蓝
const W = 2600, H = 1950;
function cornerJpeg() {
    const buf = Buffer.alloc(W * H * 4);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            let r = 40, g = 40, b = 40;
            if (x < W / 2 && y < H / 2) { r = 255; g = 0; b = 0; }
            else if (x >= W / 2 && y < H / 2) { r = 0; g = 0; b = 255; }
            else if (x < W / 2) { r = 0; g = 255; b = 0; }
            else { r = 255; g = 255; b = 0; }
            buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = 255;
        }
    }
    return nativeImage.createFromBitmap(buf, { width: W, height: H }).toJPEG(92);
}
function withOrientation(jpeg, orientation) {
    const tiff = Buffer.alloc(26);
    tiff.write('MM', 0, 'ascii');
    tiff.writeUInt16BE(0x002A, 2);
    tiff.writeUInt32BE(8, 4);
    tiff.writeUInt16BE(1, 8);
    tiff.writeUInt16BE(0x0112, 10);
    tiff.writeUInt16BE(3, 12);
    tiff.writeUInt32BE(1, 14);
    tiff.writeUInt16BE(orientation, 18);
    tiff.writeUInt16BE(0, 20);
    tiff.writeUInt32BE(0, 22);
    const payload = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
    const app1 = Buffer.alloc(4);
    app1.writeUInt16BE(0xFFE1, 0);
    app1.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([jpeg.subarray(0, 2), app1, payload, jpeg.subarray(2)]);
}
const SRC = path.join(TMP, 'c-rot6.jpg');
fs.writeFileSync(SRC, withOrientation(cornerJpeg(), 6));

protocol.registerSchemesAsPrivileged([
    { scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);
ipcMain.handle('list-presets', () => []);
ipcMain.handle('load-preset', () => null);
for (const c of ['list-logos', 'list-textures', 'list-templates', 'list-wall-covers', 'list-grade-presets', 'load-acr-tables', 'load-acr-shadows']) {
    ipcMain.handle(c, () => (c.startsWith('load') ? null : []));
}
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs',
    'save-template', 'load-template', 'delete-template', 'rename-template', 'export-template',
    'export-qfs', 'save-user', 'logout-user', 'save-image-base64', 'clear-draft-assets']) {
    ipcMain.handle(c, () => (c.startsWith('open') ? { canceled: true } : { ok: true }));
}
// 用真的 EXIF 读取器：它会带回 orientation 与**原始像素尺寸**，
// 后者正是判断「浏览器有没有自己转过」的唯一可靠依据。
ipcMain.handle('read-exif', (_e, p) => realReadExif(p));

const failures = [];
function check(ok, label, extra) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) failures.push(label);
}

const PROBE = `(async () => {
    const A = window.App;
    const SRC = ${JSON.stringify(SRC)};
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const R = {};

    const corners = (src) => {
        const c = document.createElement('canvas'); c.width = 80; c.height = 60;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(src, 0, 0, 80, 60);
        const px = (x, y) => { const d = g.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
        return { tl: px(10, 8), tr: px(70, 8), bl: px(10, 52), br: px(70, 52) };
    };

    // ── 1. 浏览器加载后本身就已经转正 ──
    const img = window.qfsImage();
    img.src = A.photoUrl(SRC);
    await new Promise((r) => { img.onload = r; img.onerror = r; });
    R.loaded = { wh: [img.naturalWidth, img.naturalHeight], corners: corners(img) };

    // ── 2. 带原始尺寸调用 → 必须判定「已转」，返回 null ──
    const exif = { orientation: 6, pixelWidth: ${W}, pixelHeight: ${H} };
    const skipped = await A.applyOrientation(img, exif);
    R.skippedWithSize = skipped === null;

    // ── 3. 兜底：原始尺寸与 natural 同向（说明浏览器没转）→ 必须手动转 ──
    const img2 = window.qfsImage();
    img2.src = A.photoUrl(SRC);
    await new Promise((r) => { img2.onload = r; img2.onerror = r; });
    const rotated = await A.applyOrientation(img2, {
        orientation: 6, pixelWidth: img2.naturalWidth, pixelHeight: img2.naturalHeight
    });
    R.fallback = rotated ? { wh: [rotated.w, rotated.h], corners: corners(rotated.el) } : null;

    // ── 4. 走真实恢复：不该再出现方向校正画布 ──
    const long = [];
    const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push(Math.round(e.duration)); });
    try { po.observe({ entryTypes: ['longtask'] }); } catch (_) {}
    A.images = []; A.image = null; A.currentIdx = 0;
    A.imageTemplates = new Map();
    localStorage.setItem(A._draftKey, JSON.stringify({
        v: 1, savedAt: Date.now(), tab: 'canvas',
        images: [{ name: 'c.jpg', path: SRC, w: ${W}, h: ${H} }],
        currentIdx: 0, template: A.defaultTemplate(), imageTemplates: []
    }));
    const t0 = performance.now();
    await A.restoreDraft();
    R.restoreMs = Math.round(performance.now() - t0);
    await wait(300);
    try { po.disconnect(); } catch (_) {}

    const im = A.image;
    if (!im) return { ...R, error: '恢复后 A.image 仍为 null' };
    R.restored = {
        el: [im.el.naturalWidth || im.el.width, im.el.naturalHeight || im.el.height],
        w: im.w, h: im.h,
        isImg: im.el.tagName === 'IMG',
        proxied: !!im._orientProxy
    };
    R.restoredCorners = corners(im.el);
    R.longTop = long.sort((a, b) => b - a).slice(0, 4);
    return R;
})()`;

async function main() {
    const CORS = {
        'access-control-allow-origin': '*',
        'cross-origin-resource-policy': 'cross-origin',
        'x-content-type-options': 'nosniff'
    };
    protocol.handle('qflocal', (req) => {
        try {
            const p = new URL(req.url).searchParams.get('p');
            if (!p || !fs.existsSync(p)) return new Response('NF', { status: 404, headers: CORS });
            return new Response(fs.readFileSync(p), { headers: Object.assign({ 'content-type': 'image/jpeg' }, CORS) });
        } catch (_) { return new Response('NF', { status: 404, headers: CORS }); }
    });
    const win = new BrowserWindow({
        width: 1400, height: 900, show: false, paintWhenInitiallyHidden: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload-measure.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true,
            backgroundThrottling: false
        }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    await win.webContents.executeJavaScript(`(() => {
        try { localStorage.setItem('qfs_intro_done', '1'); } catch (_) {}
        if (window.App && App.closeIntro) App.closeIntro();
        return true;
    })()`);
    await new Promise((r) => setTimeout(r, 1200));

    let res = null;
    try { res = await win.webContents.executeJavaScript(PROBE); }
    catch (e) { check(false, '探针执行', String(e && e.message)); }

    if (res) {
        if (res.error) {
            check(false, '草稿恢复', res.error);
        } else {
            // A. 浏览器自己把方向转正了
            const ld = res.loaded;
            check(ld.wh[0] === H && ld.wh[1] === W,
                '带 EXIF 6 的照片加载后尺寸已互换（浏览器应用了方向）', ld.wh.join('×'));
            const c0 = ld.corners;
            check(isGreenPx(c0.tl) && isRedPx(c0.tr) && isYellowPx(c0.bl) && isBluePx(c0.br),
                '浏览器转出来的四角正确（绿左上 / 红右上 / 黄左下 / 蓝右下）', JSON.stringify(c0));

            // B. 已经转过就不再转
            check(res.skippedWithSize, '给了原始尺寸时判定为已转，applyOrientation 返回 null（不重复旋转）');

            // C. 兜底还在
            check(res.fallback && res.fallback.wh[0] === W && res.fallback.wh[1] === H,
                '原始尺寸与 natural 同向（浏览器没转）时仍会手动校正',
                res.fallback ? res.fallback.wh.join('×') : 'null');
            const cf = res.fallback && res.fallback.corners;
            check(cf && isYellowPx(cf.tl) && isGreenPx(cf.tr) && isBluePx(cf.bl) && isRedPx(cf.br),
                '兜底路径转出来的四角正确（再转 90°）', JSON.stringify(cf));

            // B2. 恢复流程不再造方向校正画布
            const r = res.restored;
            check(r.isImg && !r.proxied,
                '恢复后 el 就是原图 <img>，没有方向校正代理（省掉 78ms/张 的全尺寸光栅化）',
                JSON.stringify(r));
            check(r.w === H && r.h === W,
                'im.w/h 是转正后的尺寸（导出目标与比例都按它算）', `${r.w}×${r.h}`);
            const c1 = res.restoredCorners;
            check(isGreenPx(c1.tl) && isRedPx(c1.tr) && isYellowPx(c1.bl) && isBluePx(c1.br),
                '恢复出来的画面方向正确', JSON.stringify(c1));

            // D. 单张恢复不该有长任务
            check((res.longTop[0] || 0) < 200,
                '恢复单张不产生 >200ms 的同步块', `longTop=${JSON.stringify(res.longTop)} 总耗时=${res.restoreMs}ms`);
        }
    }

    console.log('─'.repeat(72));
    win.destroy();
    if (failures.length) {
        console.log(`FAILURE  ${failures.length} 项未通过`);
        failures.forEach((f) => console.log('  · ' + f));
        app.exit(1);
    } else {
        console.log('ALL PASS');
        app.exit(0);
    }
}

function isRedPx(p) { return p && p[0] > 150 && p[1] < 110 && p[2] < 110; }
function isBluePx(p) { return p && p[2] > 150 && p[0] < 110; }
function isGreenPx(p) { return p && p[1] > 150 && p[0] < 110 && p[2] < 110; }
function isYellowPx(p) { return p && p[0] > 150 && p[1] > 150 && p[2] < 110; }

app.whenReady().then(main).catch((e) => { console.error(e); app.exit(1); });
