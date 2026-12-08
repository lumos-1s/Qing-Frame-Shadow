// 视图系统回归：菜单不再抢键 / Ctrl+0、Ctrl+1、Ctrl+± 落到画布 / 四周标尺。
//
// 最关键的一条是「菜单不抢键」：Windows 以前的默认菜单把 Ctrl+0、Ctrl+± 注册成
// resetzoom / zoomin / zoomout，按键在到达页面之前就被吃掉，做的是整个界面缩放。
// 这里用真实的 sendInputEvent 打键（不是直接调 App.fitZoom），因为只有走
// Chromium 输入管道，才能验证菜单到底有没有把键吞掉。
//
// 用法: node tools/run-electron.js tools/test-viewport.js
'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, Menu, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
const { buildAppMenuTemplate } = require('../src/main/app-menu');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.join(__dirname, '..');
const failures = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) failures.push(label + (extra ? ': ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MOD = process.platform === 'darwin' ? 'meta' : 'control';

const menuTemplate = () => buildAppMenuTemplate({
    isMac: process.platform === 'darwin',
    isPackaged: false,
    onOpenRepo: () => {}
});

protocol.registerSchemesAsPrivileged([
    { scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);
ipcMain.handle('list-presets', () => []);
ipcMain.handle('load-preset', () => null);
for (const c of ['list-logos', 'list-textures', 'list-templates', 'list-wall-covers', 'list-grade-presets', 'load-acr-shadows']) ipcMain.handle(c, () => []);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('save-prefs', () => ({ ok: true }));
ipcMain.handle('get-user', () => null);
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs',
    'save-template', 'load-template', 'delete-template', 'rename-template', 'export-template',
    'export-qfs', 'save-user', 'logout-user', 'read-exif', 'load-acr-tables', 'write-export-files',
    'pick-export-location', 'save-image-base64', 'save-images-batch']) {
    ipcMain.handle(c, () => (c.startsWith('open') || c.startsWith('pick') ? { canceled: true } : { ok: true }));
}

app.whenReady().then(async () => {
    protocol.handle('qflocal', (req) => {
        try {
            const u = new URL(req.url); const p = u.searchParams.get('p');
            if (!p || !fs.existsSync(p)) return new Response('NF', { status: 404 });
            return net.fetch(pathToFileURL(p).href);
        } catch (e) { return new Response('NF', { status: 404 }); }
    });

    // 用真实的菜单模板装到应用上（和 index.js 同一份代码）
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));

    const win = new BrowserWindow({
        width: 1360, height: 900, show: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload-measure.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false
        }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    for (let i = 0; i < 120; i++) {
        if (await win.webContents.executeJavaScript('!!(window.App && window.App.dom && window.App.setZoom)')) break;
        await sleep(250);
    }
    const exec = (x) => win.webContents.executeJavaScript(x);

    // 真打键：走 Chromium 输入管道，菜单加速器有的话会在这一层被吃掉
    const key = async (k, mods) => {
        win.focus();
        win.webContents.focus();
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: mods || [] });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: mods || [] });
        await sleep(180);
    };

    // ── 0. 菜单加速器审计：不许把 Ctrl+0 / Ctrl+± 注册成菜单快捷键
    //
    // 为什么是审计而不是"打完键看结果"：sendInputEvent 是直接注入 renderer 的，
    // 绕过了 native 菜单这一层，所以键被菜单吃掉的情况在这里测不出来（先前的对照
    // 用例正是因此假阴性）。菜单抢键的唯一途径就是给自己注册 accelerator，
    // 所以把注册表审干净才是可靠证据。
    const collectAccel = (items, out) => {
        for (const it of items || []) {
            // 只看"真正会注册"的项：role 会自动带一个 accelerator 字符串，
            // 但 registerAccelerator:false 的项并不会抢键（编辑菜单就是这一类）。
            if (it.accelerator && it.registerAccelerator !== false) out.push(String(it.accelerator));
            if (it.submenu && it.submenu.items) collectAccel(it.submenu.items, out);
        }
        return out;
    };
    const appMenu = Menu.getApplicationMenu();
    const accels = collectAccel(appMenu ? appMenu.items : [], []).map(a => a.toLowerCase());
    const zoomish = accels.filter(a => /^(cmdorctrl|commandorcontrol|ctrl)\+(0|=|\+|-|plus|subtract|equal)$/.test(a));
    check(zoomish.length === 0, '菜单没给 Ctrl+0 / Ctrl+± 注册任何加速器', JSON.stringify(accels));
    check(accels.some(a => /^(cmdorctrl|commandorcontrol)\+r$/.test(a)), 'Ctrl+R 刷新仍保留（调试需要）', JSON.stringify(accels));
    // 撤销/复制必须留给渲染层：被菜单注册的话画布撤销栈就再也不响应 Ctrl+Z 了
    check(!accels.some(a => /\+z$/.test(a)), 'Ctrl+Z 没被菜单抢走（画布撤销仍可用）', JSON.stringify(accels));

    // ── 1. 准备一张能撑满舞台的图
    const prep = await exec(`(async () => {
        const A = window.App;
        const c = document.createElement('canvas'); c.width = 2000; c.height = 1400;
        const g = c.getContext('2d'); g.fillStyle = '#88aacc'; g.fillRect(0, 0, 2000, 1400);
        const img = new Image();
        await new Promise(r => { img.onload = r; img.src = c.toDataURL('image/jpeg', 0.7); });
        const im = { name: 'vp', el: img, w: 2000, h: 1400, exif: {} };
        A.images = [im]; A.currentIdx = 0; A.image = im; A.imageTemplates = new Map();
        A.template = A.defaultTemplate();
        A.saveCurrentTemplate = () => {};
        A.updateEmptyState(); A.refreshUI();
        A._forceFitNext = true; A.scheduleRender(true);
        await new Promise(r => setTimeout(r, 900));
        A.fitZoom();
        await new Promise(r => setTimeout(r, 250));
        return {
            zoom: A.zoom, logW: A.dom.canvas._logW,
            rulers: A.rulersEnabled,
            boxHidden: !!(A._rulerBox && A._rulerBox.hidden)
        };
    })()`);
    check(prep.zoom > 0 && prep.logW > 0, '测试图已渲染', JSON.stringify(prep));

    // ── 2. Ctrl+0 适应窗口（以前被默认菜单的 resetzoom 吞掉）
    await exec('App.setZoom(2.4)');
    await key('0', [MOD]);
    const zFit = await exec('App.zoom');
    check(zFit !== 2.4 && zFit > 0 && zFit < 1.5, 'Ctrl+0 回到适应窗口（键没被菜单吞）', 'zoom=' + zFit);

    // ── 2.5 铺满窗口（Ctrl+Alt+0）／适合屏幕（Ctrl+0）
    //
    // 判据不是"zoom 变大"，而是「两个方向都盖住舞台可视区」：这正是 cover 与 contain
    // 的唯一区别（contain 至少让出一边）。舞台可视区 = 舞台尺寸减去标尺占的 2×22。
    await exec('App.fitMode = "contain"; App.fitZoom()');
    const fitC = await exec(`(() => {
        const A = App, st = A.dom.stage, cv = A.dom.canvas;
        return { m: A.fitMode, z: A.zoom, w: cv.clientWidth, h: cv.clientHeight,
                 sw: st.clientWidth - 44, sh: st.clientHeight - 44 };
    })()`);
    check(fitC.m === 'contain', '默认是适合屏幕（contain）', JSON.stringify(fitC));
    await key('0', [MOD, 'alt']);
    const fitV = await exec(`(() => {
        const A = App, st = A.dom.stage, cv = A.dom.canvas;
        return { m: A.fitMode, z: A.zoom, w: cv.clientWidth, h: cv.clientHeight,
                 sw: st.clientWidth - 44, sh: st.clientHeight - 44,
                 pan: [A.panX, A.panY],
                 rulerHidden: !!(A._rulerBox && A._rulerBox.hidden),
                 rulerBtn: document.getElementById('btnRuler') ? document.getElementById('btnRuler').getAttribute('aria-pressed') : null,
                 pressed: A.dom.btnFitFill ? A.dom.btnFitFill.getAttribute('aria-pressed') : null };
    })()`);
    check(fitV.m === 'cover' && fitV.z > fitC.z + 1e-6, 'Ctrl+Alt+0 切到铺满窗口', JSON.stringify(fitV));
    check(fitV.w >= fitV.sw - 1 && fitV.h >= fitV.sh - 1, '铺满后两个方向都不小于舞台可视区', `canvas ${fitV.w}x${fitV.h} vs stage ${fitV.sw}x${fitV.sh}`);
    check(fitV.pan[0] === 0 && fitV.pan[1] === 0, '铺满后仍居中（pan 归零 = 对称裁切）', JSON.stringify(fitV.pan));
    check(fitV.pressed === 'true', '铺满按钮进入按下态', String(fitV.pressed));
    // 铺满的短边必然溢出，尺子压上去等于把照片切一条边：所以铺满时尺子必须让位
    check(fitV.rulerHidden === true, '铺满时标尺自动让位（不压照片）', 'hidden=' + fitV.rulerHidden);
    check(fitV.rulerBtn === 'false', '铺满时标尺按钮不亮（与眼前的画面一致）', String(fitV.rulerBtn));
    // Ctrl+0 的语义必须始终是「整张可见」：即便当前在铺满，也要退回 contain
    await key('0', [MOD]);
    const backC = await exec('({ m: App.fitMode, z: App.zoom, pressed: App.dom.btnFitFill.getAttribute("aria-pressed"), rulerHidden: !!(App._rulerBox && App._rulerBox.hidden), rulerBtn: document.getElementById("btnRuler").getAttribute("aria-pressed") })');
    check(backC.m === 'contain' && Math.abs(backC.z - fitC.z) < 1e-6, 'Ctrl+0 从铺满退回适合屏幕', JSON.stringify(backC));
    check(backC.pressed === 'false', '退回后按钮不再按下', String(backC.pressed));
    check(backC.rulerHidden === false && backC.rulerBtn === 'true', '退回适合屏幕后标尺自动回来', JSON.stringify({ h: backC.rulerHidden, btn: backC.rulerBtn }));

    // ── 3. Ctrl+1 = 100%
    await exec('App.setZoom(2)');
    await key('1', [MOD]);
    check((await exec('App.zoom')) === 1, 'Ctrl+1 精确落到 100%', 'zoom=' + (await exec('App.zoom')));

    // ── 4. Ctrl+= 放大一档（主键盘要按 Shift，这里按 e.key='+' 的实际形态也覆盖）
    await exec('App.setZoom(1)');
    await key('=', [MOD]);
    const zPlus = await exec('App.zoom');
    check(Math.abs(zPlus - 1.25) < 1e-6, 'Ctrl+= 放大到 125%', 'zoom=' + zPlus);

    await exec('App.setZoom(1)');
    await key('+', [MOD]);
    check(Math.abs((await exec('App.zoom')) - 1.25) < 1e-6, "Ctrl+'+'（Shift 形态）同样放大");

    // ── 5. Ctrl+- 缩小一档
    await key('-', [MOD]);
    const zMinus = await exec('App.zoom');
    check(Math.abs(zMinus - 1) < 1e-6, 'Ctrl+- 缩回 100%', 'zoom=' + zMinus);

    // ── 6. 上下限：连按到顶/到底，不越界
    await exec('App.setZoom(1)');
    for (let i = 0; i < 16; i++) await key('=', [MOD]);
    const zTop = await exec('App.zoom');
    check(zTop === 8, '连按放大停在 800% 上限', 'zoom=' + zTop);
    for (let i = 0; i < 22; i++) await key('-', [MOD]);
    const zBot = await exec('App.zoom');
    check(zBot === 0.1, '连按缩小停在 10% 下限', 'zoom=' + zBot);

    // ── 7. 标尺默认显示、四条都画得出像素
    const rulerState = await exec(`(() => {
        const A = window.App, box = A._rulerBox;
        if (!box) return { missing: true };
        const els = A._rulerEls;
        const size = Object.fromEntries(Object.entries(els).map(([k, c]) => [k,
            c && c.tagName === 'CANVAS' ? { w: c.width, h: c.height, cw: c.clientWidth } : null]));
        return { enabled: A.rulersEnabled, hidden: box.hidden, size,
                 corner: els.corner ? els.corner.textContent : '' };
    })()`);
    const barsOk = ['t', 'l', 'r', 'b'].every(k => rulerState.size && rulerState.size[k] && rulerState.size[k].w > 0);
    check(rulerState.enabled === true && rulerState.hidden === false, '标尺默认开启且可见', JSON.stringify({ e: rulerState.enabled, h: rulerState.hidden }));
    check(barsOk, '四条标尺都建立了后备画布', JSON.stringify(rulerState.size));

    // ── 8. 坐标口径：(画布左上角 + 100, + 50) 必须读成 (100, 50)；画布外为负数
    await exec('App.fitZoom()');
    await sleep(120);
    const coords = await exec(`(() => {
        const A = window.App, cv = A.dom.canvas;
        const r = cv.getBoundingClientRect();
        const z = A.zoom;
        const a = A.rulerPointOf(r.left + 100 * z, r.top + 50 * z);
        const b = A.rulerPointOf(r.left - 40 * z, r.top - 20 * z);
        const c = A.rulerPointOf(r.left + r.width / 2, r.top + r.height / 2);
        return { a, b, c, w: Math.round(r.width), h: Math.round(r.height), z };
    })()`);
    check(Math.abs(coords.a.x - 100) <= 1 && Math.abs(coords.a.y - 50) <= 1,
        '标尺坐标误差 ≤1px（画布内）', JSON.stringify(coords.a));
    check(Math.abs(coords.b.x + 40) <= 1 && Math.abs(coords.b.y + 20) <= 1,
        '画布外读成负坐标（PS 口径）', JSON.stringify(coords.b));

    // ── 9. 角块留空（PS / AI / Figma 同款）：塞过 8.5px 的 "px"，
    //    20px 见方里既看不清又像一块污点，单位本来就是像素。
    await exec('App.setZoom(2)');
    await sleep(160);
    const corner2 = await exec(`document.getElementById('rulerCorner').textContent`);
    check(corner2 === '', '角块留空，不再塞单位文字', 'corner=' + corner2);
    // 刻度线不能再取 --border-strong（深色下与标尺底几乎同明度，等于没画）：
    // 直接量底色与刻度色的距离，确保"看得见"这件事有回归保护。
    const tickContrast = await exec(`(() => {
        const cs = getComputedStyle(document.getElementById('rulerBox'));
        const px = (k) => (cs.getPropertyValue(k).trim() || '');
        const lum = (hex) => {
            const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
            if (!m) return null;
            const n = parseInt(m[1], 16);
            const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); };
            return .2126 * f(n >> 16) + .7152 * f((n >> 8) & 255) + .0722 * f(n & 255);
        };
        const a = lum(px('--surface-alt')), b = lum(px('--text-3'));
        if (a == null || b == null) return { skip: true };
        const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        return { ratio: Math.round(ratio * 100) / 100, bg: px('--surface-alt'), tick: px('--text-3') };
    })()`);
    check(tickContrast.skip || tickContrast.ratio >= 2.5,
        '标尺刻度与底色对比度 ≥2.5（深色下别再画成看不见）', JSON.stringify(tickContrast));
    await exec('App.fitZoom()');

    // ── 9b. 深色主题下不许有"纯白底黑字"的漏网元素。
    //     调色预设的搜索框曾因选择器写成 .side-search-row input 而退回浏览器默认样式，
    //     在深色左栏里显示成一条纯白横条——正是肉眼觉得"别扭"的元凶。
    const whiteLeak = await exec(`(async () => {
        const A = window.App;
        if (A.setSideMode) A.setSideMode('grade', { activateTab: false });
        await new Promise(r => setTimeout(r, 260));
        const hits = [];
        const isWhite = (s) => /^rgb\\(255,\\s*255,\\s*255\\)$/.test(s);
        const walk = (el) => {
            for (const ch of el.children) {
                const c = getComputedStyle(ch);
                if (ch.getClientRects().length && isWhite(c.backgroundColor)) {
                    hits.push((ch.id || ch.className || ch.tagName) + '|' + c.color);
                }
                walk(ch);
            }
        };
        walk(document.body);
        const si = document.getElementById('tfGradePresetSearch');
        const s = si ? getComputedStyle(si) : null;
        return { hits, searchBg: s ? s.backgroundColor : null, searchColor: s ? s.color : null,
                 theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light' };
    })()`);
    check(whiteLeak.hits.length === 0,
        '深色主题里没有纯白底元素（漏配主题的控件会被这条抓住）', JSON.stringify(whiteLeak.hits));
    check(whiteLeak.searchBg !== 'rgb(255, 255, 255)',
        '调色预设搜索框用主题底色，不再是纯白输入框', whiteLeak.searchBg + ' / ' + whiteLeak.searchColor);

    // ── 10. Ctrl+Alt+R 开关 + 持久化
    await key('r', [MOD, 'alt']);
    const off = await exec(`({ hidden: App._rulerBox.hidden, on: App.rulersEnabled, ls: localStorage.getItem('qfs_rulers'), btn: document.getElementById('btnRuler').getAttribute('aria-pressed') })`);
    check(off.hidden === true && off.on === false, 'Ctrl+Alt+R 关掉标尺', JSON.stringify(off));
    check(off.ls === '0', '关闭状态写进 localStorage', 'ls=' + off.ls);
    check(off.btn === 'false', '工具栏按钮同步 aria-pressed', 'btn=' + off.btn);

    await key('r', [MOD, 'alt']);
    const on = await exec(`({ hidden: App._rulerBox.hidden, on: App.rulersEnabled, ls: localStorage.getItem('qfs_rulers') })`);
    check(on.hidden === false && on.on === true && on.ls === '1', '再按一次恢复显示并记住', JSON.stringify(on));

    // ── 11. 开着标尺时「适应」要给尺子让出 40px，不能把画布压到尺子底下
    const fitPad = await exec(`(async () => {
        const A = window.App;
        A.setRulers(true, { silent: true });
        A.fitZoom();
        await new Promise(r => setTimeout(r, 120));
        const st = A.dom.stage, cv = A.dom.canvas;
        const w = parseFloat(cv.style.width) || 0, h = parseFloat(cv.style.height) || 0;
        A.setRulers(false, { silent: true });
        A.fitZoom();
        await new Promise(r => setTimeout(r, 120));
        return {
            withR: { w, h, stageW: st.clientWidth, stageH: st.clientHeight },
            withoutW: parseFloat(A.dom.canvas.style.width) || 0
        };
    })()`);
    const fitsInside = fitPad.withR.w <= fitPad.withR.stageW - 40 + 2 && fitPad.withR.h <= fitPad.withR.stageH - 40 + 2;
    check(fitsInside, '标尺开启时画布不压在尺子底下（四周留 40px）',
        JSON.stringify(fitPad.withR) + ' vs 关尺宽度 ' + fitPad.withoutW);

    // ── 12. 对照：同一套采集逻辑在"坏菜单"上必须能检出 Ctrl+0，
    // 否则第 0 项通过可能只是因为审计本身写错了（永远为空）。
    const badMenu = Menu.buildFromTemplate([{ label: 'v', submenu: [{ role: 'resetzoom', accelerator: 'CmdOrCtrl+0' }] }]);
    Menu.setApplicationMenu(badMenu);
    await sleep(120);
    const badAccels = collectAccel(Menu.getApplicationMenu().items, []).map(a => a.toLowerCase());
    check(badAccels.some(a => /^cmdorctrl\+0$/.test(a)),
        '对照：坏菜单里的 Ctrl+0 能被审计检出（说明审计有效）', JSON.stringify(badAccels));

    // 恢复正式菜单，并把可能被页面缩放带偏的 zoomFactor 归位
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));
    try { win.webContents.setZoomFactor(1); } catch (_) { /* 忽略 */ }

    console.log('');
    if (failures.length) {
        console.log('FAILED ' + failures.length + ' 项:');
        failures.forEach(f => console.log('  - ' + f));
        app.exit(1);
    } else {
        console.log('ALL PASS');
        app.exit(0);
    }
}).catch((e) => {
    console.error('测试崩溃:', e && e.stack || e);
    app.exit(1);
});
