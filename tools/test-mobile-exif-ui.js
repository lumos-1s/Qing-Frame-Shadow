'use strict';
// 手机版 EXIF 位置/拍摄时间 UI 专项：写回模块加载 / 导出面板开关 /
// 多照片时的「导入位置」按钮 / 位置写进模板并能被引擎读取。
// 用法：node tools/run-electron.js tools/test-mobile-exif-ui.js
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

    const r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        try {
            out.module = !!(window.QfsExifWrite && typeof window.QfsExifWrite.applyExifToJpeg === 'function');
            out.app1Fn = typeof window.__exifApp1 === 'function';

            // 两张照片：当前一张 + 另一张带 GPS/日期，用来测位置导入
            const mk = (name, exif) => {
                const c = document.createElement('canvas'); c.width = 300; c.height = 200;
                const g = c.getContext('2d'); g.fillStyle = '#879'; g.fillRect(0, 0, 300, 200);
                c.naturalWidth = 300; c.naturalHeight = 200; c.complete = true;
                return { el: c, name, w: 300, h: 200, grade: null, exif: exif || {} };
            };
            const geo = { make: 'Sony', model: 'A7', location: '31.3000°N 121.4667°E',
                dateTime: '2024-03-15 12:34', latitude: 31.3, longitude: 121.466667 };
            window.qfsNative.pickImages = async () => [
                mk('cur.jpg', { make: 'Canon', model: 'R5' }),
                mk('geo.jpg', geo)
            ];
            document.getElementById('btnPick').click();
            await wait(420);

            // 打开 EXIF 信息面板：应出现两组按钮
            document.getElementById('exifTopBtn').click();
            await wait(200);
            out.hasFrom = !!document.querySelector('[data-exif-from="1"]');
            out.hasGeo = !!document.querySelector('[data-exif-geo="1"]');
            out.rows = Array.from(document.querySelectorAll('#panel, .modal-card'))
                .reduce((n, x) => n + x.querySelectorAll('.exif-line').length, 0);
            const modal = document.querySelector('.modal-card:not([hidden])')
                || Array.from(document.querySelectorAll('.modal-card')).find(m => m.offsetParent !== null);
            const bodyText = (modal ? modal.textContent : '') + (document.getElementById('styleModal') || {}).textContent;
            out.showDate = /拍摄时间/.test(bodyText || '');
            out.showLoc = /位置/.test(bodyText || '');
            // 导入位置
            if (out.hasGeo) document.querySelector('[data-exif-geo="1"]').click();
            await wait(500);
            const man = window.App.template.manualExif || {};
            out.imported = { location: man.location || '', captureTime: man.captureTime || '', lat: man.latitude };

            // 导出面板：无 APP1 时该行隐藏；注入假 APP1 后应显示
            const ex = document.getElementById('btnExport');
            ex.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            await wait(520);
            ex.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
            await wait(220);
            out.keepRowHidden = document.getElementById('rowKeepExif').hidden;
            // 当前照片 exif 没有 __app1，手动塞一段合法最小的假段让 UI 放行
            const im = window.App.images[0];
            const fake = new Uint8Array([0xFF,0xE1,0x00,0x10,0x45,0x78,0x69,0x66,0,0,0x49,0x49,0x2A,0,8,0,0,0]);
            im.exif = im.exif || {}; im.exif.__app1 = fake;
            const ex2 = document.getElementById('btnExport');
            ex2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            await wait(520);
            ex2.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
            await wait(220);
            out.keepRowShown = !document.getElementById('rowKeepExif').hidden;
            const k1 = document.querySelector('[data-keepexif="1"]');
            if (k1) k1.click();
            await wait(120);
            out.keepActive = !!(document.querySelector('[data-keepexif="1"]') || {}).classList?.contains('active');
            out.hint = document.getElementById('exportHint').textContent || '';
            return out;
        } catch (e) { out.err = String(e && e.stack || e); return out; }
    })()`);
    check(!r.err, 'UI 脚本无异常', r.err);
    if (r.err) { console.log(r.err); win.destroy(); app.exit(1); return; }

    check(r.module, 'EXIF 写回模块已加载');
    check(r.app1Fn, 'exifApp1 已暴露');
    check(r.showDate && r.showLoc, 'EXIF 面板显示拍摄时间与位置', `date=${r.showDate} loc=${r.showLoc}`);
    check(r.hasFrom && r.hasGeo, '多照片时出现参数与位置两组导入按钮', `from=${r.hasFrom} geo=${r.hasGeo}`);
    check(r.imported.location && r.imported.captureTime && r.imported.lat === 31.3,
        '导入位置/时间写入 manualExif', JSON.stringify(r.imported));
    check(r.keepRowHidden, '无原图 APP1 时隐藏「保留拍摄时间」');
    check(r.keepRowShown, '有原图 APP1 时显示「保留拍摄时间」');
    check(r.keepActive, '点选后 chip 高亮');
    check(/保留拍摄时间/.test(r.hint), '导出提示带保留拍摄时间', r.hint);

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
