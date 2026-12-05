'use strict';
// 手机版画布手势：单指推照片 / 放大后单指平移 / 蒙版优先 / 双击复位。
// 用法：node tools/run-electron.js tools/test-mobile-gesture.js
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
    const win = new BrowserWindow({ width: 390, height: 844, show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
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
        const mk = (id, x, y, type) => new PointerEvent(type, {
            bubbles: true, pointerId: id, pointerType: 'touch', isPrimary: id === 1,
            clientX: x, clientY: y
        });
        const off = () => {
            const b = (window.App.template || {}).baseMargin || {};
            return { x: Math.round(Number(b.imgOffsetX) || 0), y: Math.round(Number(b.imgOffsetY) || 0) };
        };
        try {
            const c = document.createElement('canvas'); c.width = 800; c.height = 600;
            const g = c.getContext('2d'); g.fillStyle = '#567'; g.fillRect(0, 0, 800, 600);
            c.naturalWidth = 800; c.naturalHeight = 600; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 'g.jpg', w: 800, h: 600, grade: null }];
            document.getElementById('btnPick').click();
            await wait(500);

            const r0 = cv.getBoundingClientRect();
            const cx = r0.left + r0.width / 2, cy = r0.top + r0.height / 2;

            // 1) 风格页单指推照片
            document.querySelector('[data-tab="style"]').click();
            await wait(260);
            const before = off();
            cv.dispatchEvent(mk(11, cx, cy, 'pointerdown'));
            cv.dispatchEvent(mk(11, cx + 42, cy + 26, 'pointermove'));
            await wait(140);
            cv.dispatchEvent(mk(11, cx + 42, cy + 26, 'pointerup'));
            await wait(180);
            out.styleDrag = { before, after: off(), toast: (document.getElementById('toast') || {}).textContent || '' };

            // 2) 调色页没有蒙版时也能推
            document.querySelector('[data-tab="grade"]').click();
            await wait(320);
            const g0 = off();
            cv.dispatchEvent(mk(12, cx, cy, 'pointerdown'));
            cv.dispatchEvent(mk(12, cx - 30, cy, 'pointermove'));
            await wait(140);
            cv.dispatchEvent(mk(12, cx - 30, cy, 'pointerup'));
            await wait(180);
            out.gradeDrag = { before: g0, after: off() };

            // 3) 建一个线性蒙版后，画布手势归蒙版，照片不再跟着动
            const add = document.querySelector('[data-mask-type="linear"]');
            out.hasMaskBtn = !!add;
            if (add) add.click();
            await wait(260);
            cv.dispatchEvent(mk(13, cx - 70, cy - 50, 'pointerdown'));
            cv.dispatchEvent(mk(13, cx + 70, cy + 50, 'pointermove'));
            await wait(160);
            cv.dispatchEvent(mk(13, cx + 70, cy + 50, 'pointerup'));
            await wait(260);
            out.maskCount = ((window.App.image.grade || {}).masks || []).length;
            const m0 = off();
            cv.dispatchEvent(mk(14, cx, cy + 40, 'pointerdown'));
            cv.dispatchEvent(mk(14, cx + 50, cy + 70, 'pointermove'));
            await wait(140);
            cv.dispatchEvent(mk(14, cx + 50, cy + 70, 'pointerup'));
            await wait(200);
            out.maskDrag = { before: m0, after: off() };

            // 4) 双指放大后单指平移，不应被当成双击复位
            document.querySelector('[data-tab="style"]').click();
            await wait(260);
            cv.dispatchEvent(mk(1, cx - 60, cy, 'pointerdown'));
            cv.dispatchEvent(mk(2, cx + 60, cy, 'pointerdown'));
            cv.dispatchEvent(mk(2, cx + 120, cy, 'pointermove'));
            await wait(140);
            out.zoom = /scale\\(([\\d.]+)\\)/.exec(cv.style.transform || '')?.[1] || '';
            cv.dispatchEvent(mk(1, cx - 60, cy, 'pointerup'));
            cv.dispatchEvent(mk(2, cx + 120, cy, 'pointerup'));
            await wait(200);
            const t0 = cv.style.transform;
            cv.dispatchEvent(mk(3, cx, cy, 'pointerdown'));
            cv.dispatchEvent(mk(3, cx + 36, cy + 18, 'pointermove'));
            await wait(140);
            cv.dispatchEvent(mk(3, cx + 36, cy + 18, 'pointerup'));
            await wait(160);
            out.pan = { t0, t1: cv.style.transform, toast: (document.getElementById('toast') || {}).textContent || '' };

            // 5) 双击复位
            await wait(450);
            cv.dispatchEvent(mk(4, cx, cy, 'pointerdown'));
            cv.dispatchEvent(mk(4, cx, cy, 'pointerup'));
            await wait(80);
            cv.dispatchEvent(mk(5, cx, cy, 'pointerdown'));
            cv.dispatchEvent(mk(5, cx, cy, 'pointerup'));
            await wait(240);
            out.reset = cv.style.transform;
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);
    } catch (e) {
        r = { err: 'exec: ' + String((e && e.message) || e) };
    }

    check(!r.err, '脚本无异常', r.err);
    check(r.styleDrag && r.styleDrag.after.x !== r.styleDrag.before.x,
        '风格页单指可推动照片', JSON.stringify(r.styleDrag));
    check(/位置已调整/.test((r.styleDrag || {}).toast || ''), '拖动有提示反馈', (r.styleDrag || {}).toast);
    check(r.gradeDrag && r.gradeDrag.after.x !== r.gradeDrag.before.x,
        '调色页无蒙版时也能推照片', JSON.stringify(r.gradeDrag));
    check(r.hasMaskBtn && r.maskCount === 1, '线性蒙版已创建', String(r.maskCount));
    check(r.maskDrag && r.maskDrag.after.x === r.maskDrag.before.x
        && r.maskDrag.after.y === r.maskDrag.before.y,
        '有蒙版时画布手势归蒙版，照片不动', JSON.stringify(r.maskDrag));
    check(r.zoom === '1.5', '双指放大生效', String(r.zoom));
    check(r.pan && /translate\(\d+px/.test(r.pan.t1)
        && r.pan.t1 !== r.pan.t0 && !/预览已复位/.test(r.pan.toast || ''),
        '放大后单指平移画面（不误触复位）', JSON.stringify(r.pan));
    check(r.reset === 'translate(0px, 0px) scale(1)', '双击复位预览', String(r.reset));

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
