// 草稿恢复：方向校正的降采样代理 + 导出补全
//
// 背景：恢复几十张照片的会话（照片墙就是几十张）时，每张都要做 EXIF 方向校正。
// 全尺寸（4000×3000）那张画布的代价不是「画一下」，而是 78ms/张的**同步**光栅化 ——
// 72 张实测 11.4 秒界面完全不动，用户看到的是「软件卡死」。
// 现在恢复只出 2048 长边（单图编辑的画布后备约 1748px，够用），
// 导出 / 拼图成品要原图尺寸时由 ensureFullOrient 重新读盘补全。
//
// 这条用例守死四件事：
//   A. 恢复出来的 el 是代理尺寸，但 w/h 仍是原图尺寸（导出目标、比例都靠它）
//   B. 代理的方向与原图一致（降采样不能把旋转弄丢）
//   C. 补全能还原原尺寸与原方向，且幂等
//   D. 补全失败时标记留着（下次导出还能再试），不能静默变成永久糊图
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

// 2600×1950：长边超过 2048，能验证降采样；四角涂成四种色，用来验方向。
// 用的是竖拍常见的 orientation=6（顺时针 90°）：
//   原图 左上红 右上蓝 / 左下绿 右下黄
//   校正后 左上绿 右上红 / 左下黄 右下蓝
const W = 2600, H = 1950;
function cornerJpeg(name) {
    const buf = Buffer.alloc(W * H * 4);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            let r = 40, g = 40, b = 40;
            if (x < W / 2 && y < H / 2) { r = 255; g = 0; b = 0; }        // 左上红
            else if (x >= W / 2 && y < H / 2) { r = 0; g = 0; b = 255; }  // 右上蓝
            else if (x < W / 2) { r = 0; g = 255; b = 0; }                // 左下绿
            else { r = 255; g = 255; b = 0; }                             // 右下黄
            buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = 255; // BGRA
        }
    }
    const p = path.join(TMP, name);
    fs.writeFileSync(p, nativeImage.createFromBitmap(buf, { width: W, height: H }).toJPEG(92));
    return p;
}
const SRC = cornerJpeg('c.jpg');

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
// 所有照片都当竖拍手机原图：这是「恢复卡死」最典型的来源
ipcMain.handle('read-exif', () => ({ orientation: 6 }));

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

    // 一张左上红、右上蓝的图，按 1/8 取样判断四角颜色
    const corners = (src) => {
        const c = document.createElement('canvas'); c.width = 80; c.height = 60;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(src, 0, 0, 80, 60);
        const px = (x, y) => { const d = g.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
        return { tl: px(10, 8), tr: px(70, 8), bl: px(10, 52), br: px(70, 52) };
    };

    // ── 摆一个只有一条草稿记录的空会话，然后走真实的 restoreDraft ──
    A.images = []; A.image = null; A.currentIdx = 0;
    A.imageTemplates = new Map();
    localStorage.setItem(A._draftKey, JSON.stringify({
        v: 1, savedAt: Date.now(), tab: 'puzzle',
        images: [{ name: 'c.jpg', path: SRC, w: ${W}, h: ${H} }],
        currentIdx: 0, template: A.defaultTemplate(), imageTemplates: []
    }));
    await A.restoreDraft();
    await wait(120);

    const im = A.image;
    if (!im) return { error: '恢复后 A.image 仍为 null', status: String(A.statusMsg || '') };
    const elw = im.el.width || im.el.naturalWidth;
    const elh = im.el.height || im.el.naturalHeight;
    R.restored = {
        el: [elw, elh], w: im.w, h: im.h,
        proxy: im._orientProxy ? JSON.parse(JSON.stringify(im._orientProxy)) : null,
        isCanvas: im.el.tagName === 'CANVAS'
    };
    R.restoredCorners = corners(im.el);

    // ── 对照：不带 maxEdge 时仍是全尺寸 ──
    const img = new Image(); img.src = A.photoUrl(SRC);
    await new Promise((r) => { img.onload = r; img.onerror = r; });
    const full = await A.applyOrientation(img, 6);
    R.fullSize = full ? [full.w, full.h, full.proxy] : null;

    // ── 导出前补全 ──
    const t0 = performance.now();
    const ok = await A.ensureFullOrient(im);
    R.fillMs = Math.round(performance.now() - t0);
    R.filled = {
        ok,
        el: [im.el.width, im.el.height],
        w: im.w, h: im.h,
        proxy: im._orientProxy ? { ...im._orientProxy } : null
    };
    R.filledCorners = corners(im.el);

    // 幂等：已经补过再调一次不该重读盘、不该换位图
    const elBefore = im.el;
    const ok2 = await A.ensureFullOrient(im);
    R.idempotent = ok2 === true && im.el === elBefore;

    // 补全失败：路径不可用时要返回 false 并把标记放回去（下次还能试）
    const broken = {
        el: im.el, path: SRC + '.missing', name: 'x.jpg', w: ${W}, h: ${H},
        exif: {}, raw: null, grade: null,
        _grade: { neutral: true, canvas: null, low: null, lowKey: '', fullKey: '' },
        _orientProxy: { orientation: 6, elW: elw, elH: elh }
    };
    const ok3 = await A.ensureFullOrient(broken);
    R.fail = { ok: ok3, kept: !!broken._orientProxy, el: [broken.el.width, broken.el.height] };

    // 裁过切的照片不走代理（几何重放吃 el 实际像素，代理会让裁切停在小尺寸）
    const geoIm = await A.imageFromMeta({ name: 'g.jpg', path: SRC, geo: [{ t: 'r' }] }, null);
    R.geo = geoIm
        ? { proxy: !!geoIm._orientProxy, el: [geoIm.el.width, geoIm.el.height], w: geoIm.w, h: geoIm.h }
        : null;

    delete R.cornersOf;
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
            const u = new URL(req.url);
            const p = u.searchParams.get('p');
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
            const r = res.restored;
            // A. 恢复出来是代理，但尺寸语义没变
            check(r.proxy && Math.max(r.el[0], r.el[1]) === 2048,
                '恢复时方向校正只出 2048 长边（全尺寸画布的光栅化是卡死主因）',
                `${r.el[0]}×${r.el[1]}  proxy=${JSON.stringify(r.proxy)}`);
            check(r.w === W && r.h === H,
                'im.w/h 仍是原图尺寸（导出目标与各处比例都按它算）', `${r.w}×${r.h}`);
            check(r.isCanvas, 'el 是 canvas（方向校正是纯几何，不走 PNG 往返）');

            // B. 方向不能因为降采样丢掉：orientation=6 顺时针 90°，原图左上红 → 右上红
            const c1 = res.restoredCorners;
            check(isRedPx(c1.tr) && isBluePx(c1.br) && isGreenPx(c1.tl),
                '代理图方向正确（顺时针 90°：红到右上、蓝到右下、绿到左上）',
                JSON.stringify(c1));

            // C. 补全
            check(res.fullSize && Math.max(res.fullSize[0], res.fullSize[1]) === W && res.fullSize[2] === false,
                '不带 maxEdge 时仍是全尺寸（导入等其它路径行为不变）',
                res.fullSize ? `${res.fullSize[0]}×${res.fullSize[1]} proxy=${res.fullSize[2]}` : 'null');
            check(res.filled.ok && Math.max(res.filled.el[0], res.filled.el[1]) === W && !res.filled.proxy,
                '导出前补全能还原原图长边，且摘掉代理标记',
                `${res.filled.el[0]}×${res.filled.el[1]} proxy=${JSON.stringify(res.filled.proxy)}`);
            check(res.filled.w === W && res.filled.h === H,
                '补全后 im.w/h 没被改动（一直是原图尺寸）', `${res.filled.w}×${res.filled.h}`);
            const c2 = res.filledCorners;
            check(isRedPx(c2.tr) && isBluePx(c2.br) && isGreenPx(c2.tl),
                '补全后方向仍然是校正过的（没有回到未旋转的原图）', JSON.stringify(c2));
            check(res.idempotent, '已补过的图再调一次不重读盘、不换位图');

            // D. 失败要把标记放回去
            check(res.fail.ok === false && res.fail.kept,
                '补全失败返回 false 且保留代理标记（下次导出还能再试，不会静默变永久糊图）',
                JSON.stringify(res.fail));

            // 裁切过的图不降采样
            check(res.geo && res.geo.proxy === false && Math.max(res.geo.el[0], res.geo.el[1]) === W,
                '裁过切的照片不走代理（几何重放吃 el 实际像素）',
                res.geo ? `el=${res.geo.el.join('×')} proxy=${res.geo.proxy}` : 'null');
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

// 与探针里的判定同口径（主进程侧再判一次，避免探针返回结构被改动后悄悄放行）
function isRedPx(p) { return p && p[0] > 150 && p[1] < 110 && p[2] < 110; }
function isBluePx(p) { return p && p[2] > 150 && p[0] < 110; }
function isGreenPx(p) { return p && p[1] > 150 && p[0] < 110 && p[2] < 110; }

app.whenReady().then(main).catch((e) => { console.error(e); app.exit(1); });
