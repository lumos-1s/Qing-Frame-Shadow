'use strict';
// 手机版画布标尺：默认关 / 更多工具里开启 / 跟随缩放平移 / 拼图切图让位 / 记住开关。
// 用法：node tools/run-electron.js tools/test-mobile-rulers.js
const path = require('path');
const { app, BrowserWindow } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const INDEX = path.join(__dirname, '..', 'mobile', 'www', 'index.html');
const fails = [];
const check = (ok, label, extra) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
};

app.whenReady().then(async () => {
    // 独立内存分区：不继承本机上次开标尺的偏好，默认态才有意义
    const win = new BrowserWindow({ width: 390, height: 844, show: false,
        webPreferences: {
            contextIsolation: true, nodeIntegration: false, sandbox: true,
            partition: 'test-mobile-rulers-' + Date.now()
        } });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
        if (level === 2 || /Uncaught|is not defined|Cannot read/i.test(message)) errors.push(message);
    });
    await win.loadFile(INDEX);
    const exec = (x) => win.webContents.executeJavaScript(x, true);
    for (let i = 0; i < 100; i++) { if (await exec('!!window.QF_MOBILE_READY')) break; await new Promise((r) => setTimeout(r, 100)); }

    let r;
    try {
        r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        const cv = document.getElementById('previewCanvas');
        const stage = document.getElementById('stage');
        const box = () => document.getElementById('rulerBox');
        const mk = (id, x, y, type) => new PointerEvent(type, {
            bubbles: true, pointerId: id, pointerType: 'touch', isPrimary: id === 1,
            clientX: x, clientY: y
        });
        const stateOf = () => {
            const b = box();
            return {
                enabled: !!window.App.rulersEnabled,
                available: !!window.App._rulerAvailable,
                hidden: !b || b.hidden,
                stageClass: stage.classList.contains('rulers-on'),
                saved: localStorage.getItem('qfm_rulers')
            };
        };
        try {
            out.initial = stateOf();
            const c = document.createElement('canvas'); c.width = 800; c.height = 600;
            const g = c.getContext('2d'); g.fillStyle = '#567'; g.fillRect(0, 0, 800, 600);
            c.naturalWidth = 800; c.naturalHeight = 600; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 'ruler.jpg', w: 800, h: 600, grade: null }];
            document.getElementById('btnPick').click();
            await wait(600);
            out.afterImport = stateOf();

            // 0) 参考线浮标在编辑页已收进「更多工具」；图层浮钮只在「版式」页出现，
            //    风格页的画布留给预览本身。
            const gb = document.getElementById('btnGrid');
            const lf = document.getElementById('btnLayerDrawer');
            const lr = lf.getBoundingClientRect();
            out.controls = {
                gridHidden: gb.hidden, gridDisplay: getComputedStyle(gb).display,
                fabHidden: lf.hidden, fabShownInStyle: !lf.hidden && lr.width > 0
            };

            // 1) 更多工具里能找到标尺，默认关
            document.getElementById('btnHdrMore').click();
            await wait(180);
            const row = document.querySelector('[data-hmenu="ruler"]');
            out.menu = { has: !!row, status: row ? (row.querySelector('em') || {}).textContent : '' };
            if (row) row.click();
            await wait(700);

            const b = box();
            const strips = ['t', 'l', 'r', 'b'].map(k => b.querySelector('.ruler-' + k));
            const t = b.querySelector('.ruler-t');
            const stageR = stage.getBoundingClientRect();
            const cvR = cv.getBoundingClientRect();
            const info = window.App._rulerInfo || {};
            const px = t ? t.getContext('2d').getImageData(0, 0, Math.min(24, t.width), Math.min(24, t.height)).data : null;
            let painted = 0;
            if (px) for (let i = 3; i < px.length; i += 4) if (px[i] > 0) painted++;

            out.on = {
                ...stateOf(),
                strips: strips.map(s => !!(s && s.width > 1 && s.height > 1)),
                padded: Math.round(cvR.left - stageR.left),
                baseW: info.baseW, baseH: info.baseH,
                step: info.step, sx: info.sx, sy: info.sy,
                painted,
                pt0: window.App.rulerPointOf(cvR.left + 0.5, cvR.top + 0.5),
                pt1: window.App.rulerPointOf(cvR.right - 0.5, cvR.bottom - 0.5),
                boxBottom: b.getBoundingClientRect().bottom,
                gridBottom: gb.getBoundingClientRect().bottom,
                fabBottom: lf.getBoundingClientRect().bottom
            };

            // 2) 单指平移后标尺跟着画布走（left/top 变，刻度仍按成品像素）
            const cx = cvR.left + cvR.width / 2, cy = cvR.top + cvR.height / 2;
            cv.dispatchEvent(mk(21, cx, cy, 'pointerdown'));
            cv.dispatchEvent(mk(21, cx + 40, cy + 24, 'pointermove'));
            await wait(120);
            cv.dispatchEvent(mk(21, cx + 40, cy + 24, 'pointerup'));
            await wait(900);
            const info2 = window.App._rulerInfo || {};
            out.pan = { left0: info.left, left1: info2.left, top0: info.top, top1: info2.top,
                stillOn: !stateOf().hidden };

            // 3) 拼图/切图页让位，开关意图保留；回到风格页自动恢复
            document.querySelector('[data-tab="crop"]').click();
            await wait(320);
            out.crop = stateOf();
            document.querySelector('[data-tab="style"]').click();
            await wait(320);
            out.back = stateOf();
            document.querySelector('[data-tab="edit"]').click();
            await wait(360);
            const lrEdit = lf.getBoundingClientRect();
            out.editFab = {
                shown: !lf.hidden && lrEdit.width > 0,
                size: [Math.round(lrEdit.width), Math.round(lrEdit.height)],
                rulerOn: !stateOf().hidden
            };
            document.querySelector('[data-tab="style"]').click();
            await wait(360);
            out.backToStyle = { fabHidden: lf.hidden };

            // 4) 再开一次更多工具关掉标尺，舞台恢复原本的 10px 边距
            document.getElementById('btnHdrMore').click();
            await wait(160);
            const row2 = document.querySelector('[data-hmenu="ruler"]');
            out.menuOn = row2 ? (row2.querySelector('em') || {}).textContent : '';
            if (row2) row2.click();
            await wait(320);
            const stageR2 = stage.getBoundingClientRect();
            const cvR2 = cv.getBoundingClientRect();
            out.off = { ...stateOf(), padded: Math.round(cvR2.left - stageR2.left),
                paddingLeft: getComputedStyle(stage).paddingLeft };
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);
    } catch (e) {
        r = { err: 'exec: ' + String((e && e.message) || e) };
    }

    check(!r.err, '脚本无异常', r.err);
    check(r.initial && !r.initial.enabled && r.initial.hidden && !r.initial.stageClass,
        '默认不显示标尺', JSON.stringify(r.initial));
    check(r.afterImport && r.afterImport.available && r.afterImport.hidden,
        '导入照片后标尺仍按开关保持关闭', JSON.stringify(r.afterImport));
    check(r.controls && r.controls.gridDisplay === 'none' && r.controls.fabHidden
        && !r.controls.fabShownInStyle,
        '风格页不显示图层浮钮，画布不被浮钮压住', JSON.stringify(r.controls));
    check(r.editFab && r.editFab.shown && r.editFab.size[0] > 0 && r.editFab.size[1] >= 44
        && r.editFab.rulerOn,
        '切到版式页才出现图层浮钮且标尺仍在', JSON.stringify(r.editFab));
    check(r.backToStyle && r.backToStyle.fabHidden, '离开版式页后图层浮钮再次收起', JSON.stringify(r.backToStyle));
    check(r.menu && r.menu.has && r.menu.status === '关', '更多工具里有画布标尺入口', JSON.stringify(r.menu));
    check(r.on && r.on.enabled && !r.on.hidden && r.on.stageClass,
        '开启后覆盖层显示且舞台让出边距', JSON.stringify(r.on));
    check(r.on && r.on.strips.every(Boolean) && r.on.painted > 0 && r.on.step > 0,
        '四条标尺都按 DPR 画出了刻度', JSON.stringify(r.on && { strips: r.on.strips, painted: r.on.painted, step: r.on.step }));
    check(r.on && r.on.baseW === 800 && r.on.baseH === 600,
        '坐标口径是成品像素而不是 1600 代理', JSON.stringify(r.on && { baseW: r.on.baseW, baseH: r.on.baseH }));
    check(r.on && r.on.pt0 && r.on.pt0.x >= 0 && r.on.pt0.x <= 2
        && r.on.pt0.y >= 0 && r.on.pt0.y <= 2
        && r.on.pt1 && Math.abs(r.on.pt1.x - 800) <= 2 && Math.abs(r.on.pt1.y - 600) <= 2,
        '画布左上/右下对应 0,0 和 800,600', JSON.stringify({ pt0: r.on && r.on.pt0, pt1: r.on && r.on.pt1 }));
    check(r.on && r.on.padded >= 18, '标尺开启时画布让出 ≥18px', String(r.on && r.on.padded));
    check(r.pan && r.pan.stillOn && r.pan.left1 !== r.pan.left0 && r.pan.top1 !== r.pan.top0,
        '平移后标尺跟随画布重画', JSON.stringify(r.pan));
    check(r.crop && r.crop.hidden && !r.crop.stageClass && r.crop.enabled,
        '切图页标尺让位但记住开关', JSON.stringify(r.crop));
    check(r.back && !r.back.hidden && r.back.stageClass, '回到风格页标尺自动恢复', JSON.stringify(r.back));
    check(r.menuOn === '已开', '菜单状态同步为已开', String(r.menuOn));
    check(r.off && !r.off.enabled && r.off.hidden && !r.off.stageClass && r.off.saved === '0',
        '关闭后隐藏并写入本机偏好', JSON.stringify(r.off));
    check(r.off && r.off.paddingLeft === '10px', '关闭后恢复原本的画布边距', String(r.off && r.off.paddingLeft));

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
