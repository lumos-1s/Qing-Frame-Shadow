'use strict';
//  hardening 专项：照片上限 / 草稿 / Blob 导出 / 直存相册 / 返回键 / 打包隐私配置。
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.join(__dirname, '..');
const fails = [];
const check = (ok, label, extra) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
};
const read = (p) => {
    try { return fs.readFileSync(path.join(ROOT, p), 'utf8'); }
    catch (_) { return ''; }
};

app.whenReady().then(async () => {
    // ── 静态配置 ────────────────────────────────────────────────
    // 看的是「会不会把 31MB 的样本打进包」，所以按体积判断：
    // regress 结束时会删，个别机器删不掉时会截断成 0 字节，这都不算进包。
    const stray = ['mobile/www/.tmp-raw-full.ARW',
        'mobile/android/app/src/main/assets/public/.tmp-raw-full.ARW',
        'mobile/ios/App/App/public/.tmp-raw-full.ARW']
        .filter((p) => {
            try { return fs.statSync(path.join(ROOT, p)).size > 1024 * 1024; }
            catch (_) { return false; }
        });
    check(stray.length === 0, '31MB 测试 RAW 不再随包分发', stray.join(', '));

    const manifest = read('mobile/android/app/src/main/AndroidManifest.xml');
    check(/allowBackup="false"/.test(manifest) && /largeHeap="true"/.test(manifest),
        'Android 关闭云备份并放开大画布堆', '');

    const main = read('mobile/android/app/src/main/java/com/qingframe/mobile/MainActivity.java');
    check(/QF_MOBILE_BACK/.test(main) && /QfsAlbumPlugin/.test(main),
        'Android 返回键转交 Web 层并注册相册插件', '');
    const androidPlugin = read('mobile/android/app/src/main/java/com/qingframe/mobile/QfsAlbumPlugin.java');
    check(/MediaStore\.Images\.Media/.test(androidPlugin), 'Android 直存相册走 MediaStore', '');

    const ios = read('mobile/ios/App/App/AppDelegate.swift');
    const plist = read('mobile/ios/App/App/Info.plist');
    check(/QfsAlbumPlugin/.test(ios) && /isExcludedFromBackup/.test(ios),
        'iOS 相册插件与本地数据排除备份', '');
    check(/NSPhotoLibraryAddUsageDescription/.test(plist), 'iOS 相册写入权限文案齐全', '');

    const css = read('mobile/www/css/mobile.css');
    check(/\.icon-btn\s*\{[^}]*width:\s*44px/.test(css)
        && /input\[type="range"\]\s*\{[^}]*height:\s*32px/.test(css),
        '触控尺寸符合 44px / 滑杆 32px 底线', '');
    const html = read('mobile/www/index.html');
    check(!/user-scalable=no/.test(html) && /js\/boot\.js/.test(html),
        '允许系统缩放且启动器在 CSP 下可加载', '');

    // 版本一致性：build.gradle 曾是 1.0 而 JS 写 0.1.0，检查更新因此永远说「已是最新」
    const pkg = JSON.parse(read('mobile/package.json'));
    const vj = JSON.parse(read('mobile/version.json'));
    const gradleSrc = read('mobile/android/app/build.gradle');
    const nativeSrc = read('mobile/www/js/native.js');
    const appVer = String(pkg.version || '').replace(/-mobile$/, '');
    const gVer = (gradleSrc.match(/versionName\s+"([^"]+)"/) || [])[1] || '';
    const gCode = Number((gradleSrc.match(/versionCode\s+(\d+)/) || [])[1]);
    const jsVer = (nativeSrc.match(/const APP_VERSION\s*=\s*'([^']+)'/) || [])[1] || '';
    check(vj.version === appVer && gVer === appVer && jsVer === appVer
        && Number(vj.versionCode) === gCode && gCode > 0,
    '四个版本源一致（package / gradle / native.js / version.json）',
    JSON.stringify({ appVer, gVer, jsVer, manifest: vj.version, code: gCode }));

    // ── 运行时 ──────────────────────────────────────────────────
    const win = new BrowserWindow({
        width: 420, height: 860, show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
        if (level === 2 || /Uncaught|is not defined|Cannot read/i.test(message)) errors.push(message);
    });
    await win.loadURL('http://127.0.0.1:4173/');
    await new Promise((r) => setTimeout(r, 700));

    const api = await win.webContents.executeJavaScript(`(() => ({
        ready: !!window.QF_MOBILE_READY,
        back: typeof window.QF_MOBILE_BACK,
        backResult: typeof window.QF_MOBILE_BACK === 'function' ? window.QF_MOBILE_BACK() : null,
        album: typeof window.qfsNative.saveToAlbum,
        clean: typeof window.qfsNative.removeCacheFiles,
        restore: typeof window.qfsNative.restoreStashedFiles,
        persist: typeof window.qfsNative.persistLocal,
        albumBtn: !!document.getElementById('btnExportAlbum'),
        zoomable: !/user-scalable=no/.test(document.querySelector('meta[name=viewport]').content)
    }))()`);
    check(api.ready && api.back === 'function' && api.backResult === false,
        '返回键钩子可用且首页交还系统', JSON.stringify(api));
    check(api.album === 'function' && api.clean === 'function'
        && api.restore === 'function' && api.persist === 'function',
        '原生适配层补齐相册/缓存/恢复/持久化 API', JSON.stringify(api));
    check(api.albumBtn && api.zoomable, '导出弹层有「存相册」且页面可缩放', JSON.stringify(api));

    // 数值级回归：用彩色图验证调色参数改变画面、撤销后画面还原（toDataURL 比较，避开 getImageData 警告）
    const numeric = await win.webContents.executeJavaScript(`(async () => {
        const cv = document.createElement('canvas'); cv.width = 400; cv.height = 300;
        const g = cv.getContext('2d');
        g.fillStyle = '#c04030'; g.fillRect(0, 0, 400, 300);
        g.fillStyle = '#30c0a0'; g.fillRect(100, 80, 200, 140);
        cv.naturalWidth = 400; cv.naturalHeight = 300; cv.complete = true;
        window.qfsNative.pickImages = async () => [{ el: cv, name: 'numeric.png', w: 400, h: 300, grade: null }];
        document.getElementById('btnPick').click();
        await new Promise(r => setTimeout(r, 500));
        document.querySelector('[data-tab="grade"]').click();
        await new Promise(r => setTimeout(r, 250));
        const target = document.getElementById('previewCanvas');
        const before = target.toDataURL();
        const exp = document.querySelector('[data-grade="exp"]');
        if (!exp) return { noSlider: true };
        exp.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 88, button: 0 }));
        exp.value = '2';
        exp.dispatchEvent(new Event('input', { bubbles: true }));
        // 连跑九套脚本时这台机器会有内存压力，450ms 偶尔还没画完
        await new Promise(r => setTimeout(r, 750));
        const changed = target.toDataURL();
        document.getElementById('btnUndo').click();
        await new Promise(r => setTimeout(r, 600));
        const restored = target.toDataURL();
        return { changedDiff: before !== changed, restoredSame: before === restored,
            beforeLen: before.length, changedLen: changed.length, slider: exp.value };
    })()`);
    check(!numeric.noSlider && numeric.changedDiff && numeric.restoredSame,
        '调色数值级回归：改参数生效、撤销可还原', JSON.stringify(numeric));

    // 操作历史：跳到过去某步后，当前状态与原有未来都不能丢（否则重做直接断链）
    await win.loadURL('http://127.0.0.1:4173/');
    for (let i = 0; i < 100; i++) {
        if (await win.webContents.executeJavaScript('!!window.QF_MOBILE_READY')) break;
        await new Promise((r) => setTimeout(r, 100));
    }
    const history = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const cv = document.createElement('canvas'); cv.width = 400; cv.height = 300;
        cv.getContext('2d').fillRect(0, 0, 400, 300);
        cv.naturalWidth = 400; cv.naturalHeight = 300; cv.complete = true;
        window.qfsNative.pickImages = async () => [{ el: cv, name: 'history.png', w: 400, h: 300, grade: null }];
        document.getElementById('btnPick').click();
        await wait(500);
        document.querySelector('[data-tab="style"]').click();
        await wait(200);
        const name = () => String(window.App.template.templateName || '');
        const names = [];
        for (const idx of [0, 1, 2]) {
            const card = document.querySelector('[data-preset="' + idx + '"]');
            if (card) card.click();
            await wait(300);
            names.push(name());
        }
        const beforeUndo = name();
        document.getElementById('btnUndo').click();
        await wait(300);
        const afterUndo = name();
        const btn = document.getElementById('btnUndo');
        btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 77, button: 0 }));
        await wait(650);
        btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 77, button: 0 }));
        const modal = document.getElementById('styleModal');
        const items = modal ? modal.querySelectorAll('[data-hist-undo]') : [];
        // DOM 顺序是「新→旧」，最后一项才是最早的快照
        if (items.length) items[items.length - 1].click();
        await wait(350);
        const afterJump = name();
        const redos = [];
        for (let k = 0; k < 3; k++) {
            const rb = document.getElementById('btnRedo');
            if (!rb || rb.disabled) break;
            rb.click();
            await wait(300);
            redos.push(name());
        }
        return { names, beforeUndo, afterUndo, items: items.length, afterJump, redos };
    })()`);
    // 撤销一次后历史里还剩「初始 / 第一张预设」两步；跳到最早一步后应能重做三步回到原状态
    check(history.items >= 2 && history.afterJump !== history.afterUndo
        && history.redos.length === 3 && history.redos[2] === history.beforeUndo,
    '操作历史可跳到任意步骤且重做链不丢', JSON.stringify(history));

    // 分屏对比：覆盖层要贴合真实画布，切到拼图/切图或离开编辑页要自动收起
    const split = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('[data-tab="style"]').click();
        await wait(250);
        const btn = document.getElementById('btnSplitCompare');
        if (btn) btn.click();
        await wait(300);
        const wrap = document.getElementById('compareWrap');
        const cv = document.getElementById('previewCanvas');
        const orig = document.getElementById('compareOrig');
        const opened = !!wrap && !wrap.hidden;
        const boxMatch = !!wrap && Math.abs(parseFloat(wrap.style.width) - cv.offsetWidth) < 1
            && Math.abs(parseFloat(wrap.style.height) - cv.offsetHeight) < 1;
        const samePixels = !!orig && orig.width === cv.width && orig.height === cv.height;
        const clipped = !!orig && /inset/.test(orig.style.clipPath || '');
        document.querySelector('[data-tab="crop"]').click();
        await wait(250);
        const closedOnCrop = !wrap || wrap.hidden;
        document.querySelector('[data-tab="style"]').click();
        await wait(200);
        if (btn) btn.click();
        await wait(200);
        document.querySelector('#tabbar [data-page="home"]').click();
        await wait(200);
        const closedOnHome = !wrap || wrap.hidden;
        return { opened, boxMatch, samePixels, clipped, closedOnCrop, closedOnHome };
    })()`);
    check(split.opened && split.boxMatch && split.samePixels && split.clipped
        && split.closedOnCrop && split.closedOnHome,
    '分屏对比贴合画布且离开编辑页自动收起', JSON.stringify(split));

    // 真机手感回归：版式滑块双击复位 + 拼图单格缩放（滑杆和双指）
    const touch = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('[data-tab="edit"]').click();
        await wait(250);
        const el = document.querySelector('#pageEdit input[data-ctl][type="range"]');
        if (!el) return { noCtl: true };
        const def = el.dataset.reset;
        el.value = String(def === el.max ? el.min : el.max);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(100);
        const changed = el.value;
        const tap = () => {
            el.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, cancelable:true, pointerId:31, pointerType:'touch', button:0}));
            el.dispatchEvent(new PointerEvent('pointerup', {bubbles:true, cancelable:true, pointerId:31, pointerType:'touch', button:0}));
        };
        tap(); await wait(110); tap(); await wait(180);
        const reset = el.value;

        document.querySelector('[data-tab="puzzle"]').click();
        await wait(320);
        const cell = document.querySelector('[data-slot="0"]');
        if (cell) cell.click();
        await wait(200);
        const zi = document.getElementById('slotZoom');
        if (!zi) return { noSlotZoom: true, changed, reset, def };
        const active = () => Number((document.querySelector('[data-slot].active') || {}).dataset.slot || 0);
        const zoomOf = (i) => {
            const pz = window.App.template.puzzle || {};
            const sc = (pz.slots || [])[i] || {};
            return sc.zoom == null ? 100 : sc.zoom;
        };
        zi.value = '200';
        zi.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(200);
        const idx = active(), beforePinch = zoomOf(idx);
        const cv = document.getElementById('previewCanvas');
        const r = cv.getBoundingClientRect();
        const pe = (type, id, x, y) => cv.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:id, pointerType:'touch', button:0, clientX:x, clientY:y}));
        pe('pointerdown', 41, r.left + 100, r.top + 100);
        pe('pointerdown', 42, r.left + 200, r.top + 100);
        pe('pointermove', 42, r.left + 320, r.top + 100);
        await wait(260);
        const afterPinch = zoomOf(idx);
        pe('pointerup', 42, r.left + 320, r.top + 100);
        pe('pointerup', 41, r.left + 100, r.top + 100);
        await wait(200);
        return { changed, reset, def, beforePinch, afterPinch,
            slider: zi.value, idx };
    })()`);
    check(!touch.noCtl && touch.changed !== touch.reset && touch.reset === touch.def,
        '双击复位对版式滑块生效', JSON.stringify(touch));
    check(!touch.noSlotZoom && touch.beforePinch === 200 && touch.afterPinch > 200
        && touch.slider === String(touch.afterPinch),
    '拼图选中格可用滑杆与双指独立缩放', JSON.stringify(touch));

    // 纵向滑屏误触：手指压在滑块上往下滚，值必须还原，不能改参数
    const scrollGuard = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('[data-tab="grade"]').click();
        await wait(250);
        const el = document.querySelector('[data-grade="exp"]');
        if (!el) return { noSlider: true };
        const start = el.value;
        const startGrade = (window.App.image && window.App.image.grade && window.App.image.grade.exp) || 0;
        const r = el.getBoundingClientRect();
        const pe = (type, x, y) => el.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:51, pointerType:'touch', button:0, clientX:x, clientY:y}));
        pe('pointerdown', r.left + 10, r.top + 10);
        // 模拟原生按下先把滑块挪到手指位置
        el.value = '2';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(40);
        pe('pointermove', r.left + 12, r.top + 70);
        await wait(80);
        pe('pointerup', r.left + 12, r.top + 70);
        await wait(120);
        const collapsed = document.getElementById('pageEdit').classList.contains('panel-hidden');
        // 这一下足够长，会顺手收起面板；测试后面还要用控件，先恢复
        document.getElementById('pageEdit').classList.remove('panel-hidden');
        return { start, after: el.value, startGrade, collapsed,
            grade: (window.App.image.grade || {}).exp,
            touchAction: getComputedStyle(el).touchAction };
    })()`);
    check(!scrollGuard.noSlider && scrollGuard.after === scrollGuard.start
        && Number(scrollGuard.grade) === Number(scrollGuard.startGrade)
        && scrollGuard.touchAction === 'pan-y',
    '纵向滑屏经过滑块不误调参数', JSON.stringify(scrollGuard));

    // 调过滑杆后在画布上滑动，不能再顺手改这根滑杆
    const canvasSlider = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('[data-tab="grade"]').click();
        await wait(200);
        const exp = document.querySelector('[data-grade="exp"]');
        exp.value = '1.4';
        exp.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(150);
        const before = exp.value;
        const cv = document.getElementById('previewCanvas');
        const r = cv.getBoundingClientRect();
        const pe = (type, x, y) => cv.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:73, pointerType:'touch', button:0, clientX:x, clientY:y}));
        pe('pointerdown', r.left + r.width / 2, r.top + r.height / 2);
        pe('pointermove', r.left + r.width / 2 + 90, r.top + r.height / 2);
        pe('pointerup', r.left + r.width / 2 + 90, r.top + r.height / 2);
        await wait(200);
        return { before, after: exp.value };
    })()`);
    check(canvasSlider.before === canvasSlider.after,
        '画布上滑动不会改动刚调过的滑杆', JSON.stringify(canvasSlider));

    // 每张照片的调色/撤销必须隔离：A 改过的参数不会被撤销写到 B 上
    const photoIsolation = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const mk = (name, color) => {
            const cv = document.createElement('canvas'); cv.width = 400; cv.height = 300;
            cv.getContext('2d').fillStyle = color; cv.getContext('2d').fillRect(0, 0, 400, 300);
            cv.naturalWidth = 400; cv.naturalHeight = 300; cv.complete = true;
            return { el: cv, name, w: 400, h: 300, grade: null };
        };
        window.qfsNative.pickImages = async () => [mk('isoA.jpg', '#347'), mk('isoB.jpg', '#743')];
        document.getElementById('btnPick').click();
        await wait(600);
        document.querySelector('[data-tab="grade"]').click();
        await wait(200);
        const pick = async (i) => {
            const b = document.querySelector('[data-current="' + i + '"]');
            if (b) b.click();
            await wait(220);
            return document.querySelector('[data-grade="exp"]');
        };
        const a0 = await pick(0);
        a0.value = '2';
        a0.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(220);
        const aVal = Number((window.App.images[0].grade || {}).exp || 0);
        const b0 = await pick(1);
        const bVal = Number((window.App.images[1].grade || {}).exp || 0);
        const ub = document.getElementById('btnUndo');
        ub.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, pointerId:74, button:0}));
        await wait(40);
        ub.dispatchEvent(new PointerEvent('pointerup', {bubbles:true, pointerId:74, button:0}));
        ub.click();
        await wait(250);
        const bAfterUndo = Number((window.App.images[1].grade || {}).exp || 0);
        await pick(0);
        const aAfter = Number((window.App.images[0].grade || {}).exp || 0);
        return { aVal, bVal, bAfterUndo, aAfter };
    })()`);
    check(photoIsolation.aVal === 2 && photoIsolation.bVal === 0
        && photoIsolation.bAfterUndo === 0 && photoIsolation.aAfter === 2,
    '照片间的调色与撤销互相隔离', JSON.stringify(photoIsolation));

    // 每张照片记住自己的预览缩放/平移
    const viewMemory = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const cv = document.getElementById('previewCanvas');
        const pick = async (i) => {
            const b = document.querySelector('[data-current="' + i + '"]');
            if (b) b.click();
            await wait(220);
        };
        await pick(0);
        const r = cv.getBoundingClientRect();
        const pe = (type, id, x, y) => cv.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:id, pointerType:'touch', button:0, clientX:x, clientY:y}));
        pe('pointerdown', 80, r.left + r.width / 2 - 40, r.top + r.height / 2);
        pe('pointerdown', 81, r.left + r.width / 2 + 40, r.top + r.height / 2);
        pe('pointermove', 81, r.left + r.width / 2 + 110, r.top + r.height / 2);
        await wait(120);
        const zoomed = cv.style.transform;
        pe('pointerup', 81, r.left + r.width / 2 + 110, r.top + r.height / 2);
        pe('pointerup', 80, r.left + r.width / 2 - 40, r.top + r.height / 2);
        await pick(1);
        const other = cv.style.transform;
        await pick(0);
        return { zoomed, other, restored: cv.style.transform };
    })()`);
    check(/scale\(1\./.test(viewMemory.zoomed) && viewMemory.other === 'translate(0px, 0px) scale(1)'
        && viewMemory.restored === viewMemory.zoomed,
    '照片各自记住预览缩放', JSON.stringify(viewMemory));

    // 统一图层清单：边框/文字共用一套选择与显隐
    const unifiedLayers = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        // 找一个带文字行的风格，确保清单里同时有边框层和文字层
        document.querySelector('[data-tab="style"]').click();
        await wait(300);
        const fav = document.querySelector('[data-fav-toggle]');
        if (fav && fav.classList.contains('on')) { fav.click(); await wait(220); }
        const q = document.querySelector('#styleQuery');
        if (q && q.value) { q.value = ''; q.dispatchEvent(new Event('input', {bubbles:true})); await wait(220); }
        const idx = (window.QF_PRESETS || []).findIndex((p) => p.templateName === '极简细线');
        const card = idx >= 0 ? document.querySelector('[data-preset="' + idx + '"]') : null;
        if (card) card.click();
        await wait(500);
        document.querySelector('[data-tab="edit"]').click();
        await wait(300);
        const rows = Array.from(document.querySelectorAll('[data-layer]'));
        const kinds = rows.map((r) => r.dataset.layer.split(':')[0]);
        const textRow = rows.find((r) => r.dataset.layer.indexOf('text:') === 0);
        if (textRow) textRow.click();
        await wait(250);
        const active = !!document.querySelector('.layer-row.active');
        const lines = (window.App.template.decorConfig || {}).textLines || [];
        const fs0 = Number((lines[0] || {}).fontSize) || 0;
        // 双指缩放旋转选中的文字图层
        const cv = document.getElementById('previewCanvas');
        const cr = cv.getBoundingClientRect();
        const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
        const pe = (type, id, x, y) => cv.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:id, pointerType:'touch', button:0, clientX:x, clientY:y}));
        pe('pointerdown', 90, cx - 40, cy);
        pe('pointerdown', 91, cx + 40, cy);
        pe('pointermove', 91, cx + 90, cy + 60);
        await wait(150);
        pe('pointerup', 91, cx + 90, cy + 60);
        pe('pointerup', 90, cx - 40, cy);
        await wait(220);
        const fs1 = Number((lines[0] || {}).fontSize) || 0;
        const rot1 = Number((lines[0] || {}).rotation) || 0;
        const eye = textRow && textRow.querySelector('[data-layer-eye]');
        if (eye) eye.click();
        await wait(220);
        return { count: rows.length, kinds, active, fs0, fs1, rot1,
            vis: lines.length ? lines[0].visible : 'no-text' };
    })()`);
    check(unifiedLayers.count >= 2 && unifiedLayers.kinds.indexOf('border') >= 0
        && unifiedLayers.kinds.indexOf('text') >= 0 && unifiedLayers.active
        && unifiedLayers.vis === false && unifiedLayers.fs1 > unifiedLayers.fs0
        && unifiedLayers.rot1 !== 0,
    '统一图层清单与双指缩放旋转', JSON.stringify(unifiedLayers));

    // 下滑把手收起面板，再点把手恢复
    const sheet = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('[data-tab="style"]').click();
        await wait(200);
        const grip = document.getElementById('panelGrip');
        const r = grip.getBoundingClientRect();
        const pe = (type, y) => grip.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:61, pointerType:'touch', button:0,
             clientX:r.left + 20, clientY:y}));
        pe('pointerdown', r.top + 10);
        pe('pointermove', r.top + 100);
        pe('pointerup', r.top + 100);
        await wait(220);
        const page = document.getElementById('pageEdit');
        const hidden = page.classList.contains('panel-hidden');
        const h = document.getElementById('panel').getBoundingClientRect().height;
        grip.click();                 // 这一下被「刚拖过」消费
        await wait(60);
        const stillHidden = page.classList.contains('panel-hidden');
        await wait(450);
        grip.click();                 // 再点一次恢复
        await wait(120);
        return { hidden, h, stillHidden, restored: !page.classList.contains('panel-hidden') };
    })()`);
    check(sheet.hidden && sheet.h < 6 && sheet.stillHidden && sheet.restored,
        '下滑把手可收起面板，点把手可恢复', JSON.stringify(sheet));

    // 从滑杆区域本身向下滑，也要收起参数面板，且不能改参数
    const sheetSlider = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('[data-tab="grade"]').click();
        await wait(250);
        const el = document.querySelector('[data-grade="exp"]');
        const before = el.value;
        const r = el.getBoundingClientRect();
        const pe = (type, y) => el.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:62, pointerType:'touch', button:0,
             clientX:r.left + 12, clientY:y}));
        pe('pointerdown', r.top + 10);
        pe('pointermove', r.top + 110);
        pe('pointerup', r.top + 110);
        await wait(180);
        const hidden = document.getElementById('pageEdit').classList.contains('panel-hidden');
        const after = el.value;
        document.getElementById('pageEdit').classList.remove('panel-hidden');
        return { hidden, before, after, grade: (window.App.image.grade || {}).exp };
    })()`);
    check(sheetSlider.hidden && sheetSlider.after === sheetSlider.before,
        '从滑杆区域下滑可收起参数面板且不改参数', JSON.stringify(sheetSlider));

    // 照片上限：一次塞 20 张，只应留下 16 张
    const capped = await win.webContents.executeJavaScript(`(async () => {
        const mk = (n) => {
            const cv = document.createElement('canvas'); cv.width = 120; cv.height = 90;
            cv.getContext('2d').fillRect(0,0,120,90);
            cv.naturalWidth = 120; cv.naturalHeight = 90; cv.complete = true;
            return { el: cv, name: 'cap' + n + '.png', w: 120, h: 90, grade: null };
        };
        const list = []; for (let i = 0; i < 20; i++) list.push(mk(i));
        window.qfsNative.pickImages = async () => list;
        document.getElementById('btnPick').click();
        await new Promise(r => setTimeout(r, 700));
        return { count: window.App.images.length,
                 toast: document.getElementById('toast').textContent };
    })()`);
    check(capped.count === 16 && /16 张上限/.test(capped.toast),
        '照片库 16 张上限生效并明确提示', JSON.stringify(capped));

    // 草稿：套风格后落盘，且只存 descriptors，不把整张画布写进 localStorage
    const draft = await win.webContents.executeJavaScript(`(async () => {
        const card = document.querySelector('[data-preset="0"]');
        if (card) card.click();
        await new Promise(r => setTimeout(r, 1100));
        const raw = localStorage.getItem('qfm_draft') || '';
        let d = null; try { d = JSON.parse(raw); } catch (_) {}
        return { ok: !!d && d.v === 1, photos: d && d.photos ? d.photos.length : 0,
                 hasTemplate: !!(d && d.template), len: raw.length };
    })()`);
    check(draft.ok && draft.photos === 16 && draft.hasTemplate && draft.len < 400000,
        '草稿保存模板与照片描述而不存画布', JSON.stringify(draft));

    // 长按预设卡可换封面：本机覆盖表生效，风格卡显示自定义小图
    const cover = await win.webContents.executeJavaScript(`(async () => {
        document.querySelector('[data-tab="style"]').click();
        await new Promise(r => setTimeout(r, 200));
        const orig = window.qfsNative.pickImages;
        const cv = document.createElement('canvas'); cv.width = 400; cv.height = 300;
        const g = cv.getContext('2d'); g.fillStyle = '#e91e63'; g.fillRect(0, 0, 400, 300);
        cv.naturalWidth = 400; cv.naturalHeight = 300; cv.complete = true;
        window.qfsNative.pickImages = async () => [{ el: cv, name: 'cover.png', w: 400, h: 300, grade: null }];
        const card = document.querySelector('[data-preset="0"]');
        card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 81, button: 0 }));
        await new Promise(r => setTimeout(r, 800));
        const acts = Array.from(document.querySelectorAll('#styleModal [data-modal-act]')).map(b => b.textContent);
        const change = Array.from(document.querySelectorAll('#styleModal [data-modal-act]'))
            .find(b => (b.textContent || '').indexOf('选照片换封面') >= 0);
        if (change) change.click();
        await new Promise(r => setTimeout(r, 500));
        window.qfsNative.pickImages = orig;
        const overrides = JSON.parse(localStorage.getItem('qfm_cover_overrides') || '{}');
        const img = document.querySelector('[data-preset="0"] img');
        return { acts, keys: Object.keys(overrides).length,
            custom: !!(img && (img.src || '').indexOf('data:image/jpeg') >= 0) };
    })()`);
    check(cover.acts.indexOf('选照片换封面') >= 0 && cover.keys >= 1 && cover.custom,
        '长按预设卡可换封面并在本机生效', JSON.stringify(cover));

    // 风格卡可看完整例图：弹层显示大图，且不误套用风格
    const stylePreview = await win.webContents.executeJavaScript(`(async () => {
        document.querySelector('[data-tab="style"]').click();
        await new Promise(r => setTimeout(r, 200));
        const btn = document.querySelector('[data-zoom-preset="0"]');
        const before = (document.querySelector('#tabs .tab.active') || {}).dataset.tab;
        if (btn) btn.click();
        await new Promise(r => setTimeout(r, 200));
        const modal = document.getElementById('styleModal');
        const hasImg = !!document.getElementById('coverPreviewImg');
        const after = (document.querySelector('#tabs .tab.active') || {}).dataset.tab;
        const close = modal && modal.querySelector('[data-modal-act="0"]');
        if (close) close.click();
        return { btn: !!btn, opened: !!modal, hasImg, before, after };
    })()`);
    check(stylePreview.btn && stylePreview.opened && stylePreview.hasImg
        && stylePreview.before === stylePreview.after,
        '风格卡可看完整例图且不误套用', JSON.stringify(stylePreview));

    // 切图块放大预览：按钮不误触发勾选，弹层里有大图
    const zoom = await win.webContents.executeJavaScript(`(async () => {
        document.querySelector('[data-tab="crop"]').click();
        await new Promise(r => setTimeout(r, 250));
        const btn = document.querySelector('[data-zoom-block="0"]');
        const before = document.querySelector('[data-block="0"]').checked;
        if (btn) btn.click();
        await new Promise(r => setTimeout(r, 250));
        const after = document.querySelector('[data-block="0"]').checked;
        const hasImg = !!document.getElementById('cropPreviewImg');
        const modal = document.getElementById('styleModal');
        if (modal) modal.querySelector('[data-modal-act="0"]').click();
        return { btn: !!btn, before, after, hasImg };
    })()`);
    check(zoom.btn && zoom.hasImg && zoom.before === zoom.after,
        '切图块可放大预览且不误改勾选', JSON.stringify(zoom));

    // 双击滑块复位到默认档，数值显示与状态同步
    const slider = await win.webContents.executeJavaScript(`(async () => {
        document.querySelector('[data-tab="grade"]').click();
        await new Promise(r => setTimeout(r, 200));
        const exp = document.querySelector('[data-grade="exp"]');
        if (!exp) return { err: 'no-slider' };
        exp.value = '1.2';
        exp.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 100));
        const before = Number((window.App.image && window.App.image.grade && window.App.image.grade.exp) || 0);
        exp.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await new Promise(r => setTimeout(r, 150));
        return { before,
            after: Number((window.App.image && window.App.image.grade && window.App.image.grade.exp) || 0),
            value: exp.value, out: (document.querySelector('[data-out="exp"]') || {}).textContent,
            toast: (document.getElementById('toast').textContent || '') };
    })()`);
    check(slider.before === 1.2 && slider.after === 0 && slider.value === '0'
        && /已复位/.test(slider.toast || ''),
        '双击滑块复位到默认档并同步数值', JSON.stringify(slider));

    // 拼图页收起下方全局照片条，避免误认为是拼图格子
    const strip = await win.webContents.executeJavaScript(`(async () => {
        document.querySelector('[data-tab="puzzle"]').click();
        await new Promise(r => setTimeout(r, 200));
        const el = document.getElementById('filmstrip');
        return { hidden: el.hidden, html: (el.innerHTML || '').length,
            slots: document.querySelectorAll('.slot-mini').length };
    })()`);
    check(strip.hidden && strip.html === 0 && strip.slots > 0,
        '拼图页收起下方照片条，只保留格子与照片库', JSON.stringify(strip));

    // 进度条组件就绪（导入/导出共用）
    const prog = await win.webContents.executeJavaScript(`(() => {
        const el = document.getElementById('progressBar');
        return { exists: !!el, role: el && el.getAttribute('role'),
            fill: !!document.getElementById('progressFill'),
            label: !!document.getElementById('progressLabel') };
    })()`);
    check(prog.exists && prog.role === 'progressbar' && prog.fill && prog.label,
        '导入/导出进度条组件就绪', JSON.stringify(prog));

    // 短按「导出」应直接走相册；长按进面板点「系统分享」才走 saveImage
    const exported = await win.webContents.executeJavaScript(`(async () => {
        let saveCalls = 0, albumCalls = 0, isBlob = false;
        const os = window.qfsNative.saveImage, oa = window.qfsNative.saveToAlbum;
        window.qfsNative.saveImage = async (d) => { saveCalls++; isBlob = d instanceof Blob; return { ok: true, mode: 'test' }; };
        window.qfsNative.saveToAlbum = async (d) => { albumCalls++; isBlob = d instanceof Blob; return { ok: true, mode: 'album' }; };
        document.getElementById('btnExport').click();
        for (let i = 0; i < 120 && !albumCalls; i++) await new Promise(r => setTimeout(r, 100));
        const shortPress = { saveCalls, albumCalls, isBlob };
        const ex = document.getElementById('btnExport');
        ex.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 91, button: 0 }));
        await new Promise(r => setTimeout(r, 700));
        ex.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 91, button: 0 }));
        document.getElementById('btnExportGo').click();
        for (let i = 0; i < 120 && !saveCalls; i++) await new Promise(r => setTimeout(r, 100));
        window.qfsNative.saveImage = os; window.qfsNative.saveToAlbum = oa;
        return { shortPress, saveCalls, albumCalls, isBlob };
    })()`);
    check(exported.shortPress.albumCalls === 1 && exported.shortPress.saveCalls === 0
        && exported.isBlob && exported.saveCalls === 1,
        '短按导出直存相册，面板里系统分享走独立通道', JSON.stringify(exported));

    // 手动检查更新：只在点击时查，显示新版本并能打开 Releases
    const updater = await win.webContents.executeJavaScript(`(async () => {
        document.querySelector('#tabbar [data-page="mine"]').click();
        await new Promise(r => setTimeout(r, 150));
        const btn = document.getElementById('btnCheckUpdate');
        const orig = window.qfsNative.checkUpdate;
        window.qfsNative.checkUpdate = async () => ({ ok: true, current: '0.1.0',
            latest: '0.2.0', hasUpdate: true, note: '测试新版本', url: 'https://example.com' });
        if (btn) btn.click();
        await new Promise(r => setTimeout(r, 200));
        const modal = document.getElementById('styleModal');
        const body = modal ? ((modal.querySelector('.modal-card') || {}).textContent || '') : '';
        const sum = (document.getElementById('updateSum') || {}).textContent || '';
        const close = modal && modal.querySelector('[data-modal-act="0"]');
        if (close) close.click();
        window.qfsNative.checkUpdate = orig;
        return { btn: !!btn, opened: !!modal, body, sum };
    })()`);
    check(updater.btn && updater.opened && /0\.2\.0/.test(updater.body)
        && /发现新版本/.test(updater.sum),
        '手动检查更新入口可用且不自动联网', JSON.stringify(updater));

    // 发布门禁：清单先推、APK 还没上传时，即使版本号更高也不提示更新。
    // 纯函数钩子验三种清单；fetch 替换器让 checkUpdate 全链路走一遍。
    const gate = await win.webContents.executeJavaScript(`(async () => {
        const gateFn = window.__qfVersionPublished;
        const pure = {
            off: gateFn({ published: false }),
            on: gateFn({ published: true }),
            legacy: gateFn({})
        };
        const mk = (extra) => Object.assign({
            version: '9.9.9', versionCode: 99, sha512: 'a'.repeat(128),
            apkUrl: 'https://example.com/x.apk', url: 'https://example.com'
        }, extra || {});
        const oldFetch = window.__qfSetVersionFetch(async () => mk({ published: false }));
        const offR = await window.qfsNative.checkUpdate();
        window.__qfSetVersionFetch(async () => mk({ published: true }));
        const onR = await window.qfsNative.checkUpdate();
        window.__qfSetVersionFetch(async () => mk({}));
        const legacyR = await window.qfsNative.checkUpdate();
        window.__qfSetVersionFetch(oldFetch);
        return { pure, offR, onR, legacyR };
    })()`);
    check(gate.pure.off === false && gate.pure.on === true && gate.pure.legacy === true,
        '发布门禁纯函数：false 拦截 / true 放行 / 老清单兼容放行', JSON.stringify(gate.pure));
    check(gate.offR.ok && gate.offR.hasUpdate === false && gate.offR.pending === true
        && gate.offR.canDownload === false,
        '清单未发布时不提示更新也不亮下载按钮',
        JSON.stringify({ has: gate.offR.hasUpdate, pending: gate.offR.pending, dl: gate.offR.canDownload }));
    check(gate.onR.ok && gate.onR.hasUpdate === true && gate.onR.pending === false,
        '清单已发布时正常提示更新',
        JSON.stringify({ has: gate.onR.hasUpdate, pending: gate.onR.pending }));
    check(gate.legacyR.ok && gate.legacyR.hasUpdate === true && gate.legacyR.published === true,
        '老清单没有 published 字段时按已发布兼容',
        JSON.stringify({ has: gate.legacyR.hasUpdate, published: gate.legacyR.published }));

    // 待发布状态的 UI：摘要说「即将发布」，弹窗里绝不出现可点的「更新」按钮
    const pendingUi = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const orig = window.qfsNative.checkUpdate;
        window.qfsNative.checkUpdate = async () => ({ ok: true, current: '0.1.7',
            latest: '9.9.9', hasUpdate: false, pending: true, canDownload: false,
            note: '', url: 'https://example.com' });
        document.getElementById('btnCheckUpdate').click();
        await wait(200);
        const modal = document.getElementById('styleModal');
        const sums = (document.getElementById('updateSum') || {}).textContent || '';
        const acts = modal ? Array.from(modal.querySelectorAll('[data-modal-act]'))
            .map((b) => b.textContent.trim()) : [];
        const body = modal ? ((modal.querySelector('.modal-card') || {}).textContent || '') : '';
        const close = modal && modal.querySelector('[data-modal-act="0"]');
        if (close) close.click();
        window.qfsNative.checkUpdate = orig;
        return { sums, acts, body };
    })()`);
    check(/即将发布/.test(pendingUi.sums) && /即将发布/.test(pendingUi.body)
        && !pendingUi.acts.includes('更新'),
        '待发布时展示「即将发布」且不出现更新按钮', JSON.stringify(pendingUi));

    // A 方案：APK 走固定 tag 直链，绝不退回 /releases/latest/（会被桌面发版顶掉）
    const fixed = await win.webContents.executeJavaScript(`(async () => {
        const urlFor = window.__qfApkUrlFor;
        const missing = window.__qfIsMissingApkError;
        const pure = {
            v: urlFor('0.1.7'),
            vv: urlFor('v0.1.7'),
            bad: urlFor(''),
            e404: missing('HTTP 404'),
            e403: missing('HTTP 403'),
            eSha: missing('SHA-512 mismatch')
        };
        // 清单没写 apkUrl 时，checkUpdate 必须自己拼固定 tag 直链
        const oldFetch = window.__qfSetVersionFetch(async () => ({
            version: '9.9.9', versionCode: 99, sha512: 'a'.repeat(128),
            published: true, url: 'https://example.com'
        }));
        const r = await window.qfsNative.checkUpdate();
        window.__qfSetVersionFetch(oldFetch);
        return { pure, apkUrl: r.apkUrl };
    })()`);
    const wantApk = 'https://github.com/lumos-1s/Qing-Frame-Shadow/releases/download/mobile-v0.1.7/qingframe-mobile.apk';
    check(fixed.pure.v === wantApk && fixed.pure.vv === wantApk && fixed.pure.bad === '',
        '固定 tag 直链按版本号生成且不依赖 latest',
        JSON.stringify({ v: fixed.pure.v, bad: fixed.pure.bad }));
    check(fixed.pure.e404 && fixed.pure.e403 && !fixed.pure.eSha,
        '404/403 识别为「包未上架」，SHA 校验失败不误判',
        JSON.stringify({ e404: fixed.pure.e404, e403: fixed.pure.e403, eSha: fixed.pure.eSha }));
    const wantApkMissing = 'https://github.com/lumos-1s/Qing-Frame-Shadow/releases/download/mobile-v9.9.9/qingframe-mobile.apk';
    check(fixed.apkUrl === wantApkMissing,
        '清单缺 apkUrl 时按清单版本自动拼固定 tag 直链', JSON.stringify({ apkUrl: fixed.apkUrl }));
    const verManifest = JSON.parse(read('mobile/version.json') || '{}');
    check(/\/releases\/download\/mobile-v/.test(String(verManifest.apkUrl || ''))
        && !/\/releases\/latest\//.test(String(verManifest.apkUrl || '')),
        '发布清单 apkUrl 指向固定 tag', String(verManifest.apkUrl || ''));

    // 导入未结束时点导出，不能并发踩画布
    const busyGuard = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const origPick = window.qfsNative.pickImages;
        const origAlbum = window.qfsNative.saveToAlbum;
        window.qfsNative.pickImages = () => new Promise(r => setTimeout(() => r([]), 700));
        let saves = 0;
        window.qfsNative.saveToAlbum = async () => { saves++; return { ok:true }; };
        document.getElementById('btnPick').click();
        await wait(60);
        document.getElementById('btnExport').click();
        await wait(160);
        const hintText = document.getElementById('toast').textContent || '';
        await wait(800);
        window.qfsNative.pickImages = origPick;
        window.qfsNative.saveToAlbum = origAlbum;
        return { saves, hintText };
    })()`);
    check(busyGuard.saves === 0,
        '导入过程中点导出被拦住', JSON.stringify(busyGuard));

    // 快照必须绑定照片；这里用源码级断言钉住防回归
    const mobileSrc = read('mobile/www/js/mobile.js');
    const nativeSrc2 = read('mobile/www/js/native.js');
    check(/i:\s*photoKey\(state\.image\)/.test(mobileSrc)
        && /sameImage\s*=\s*!!state\.image/.test(mobileSrc)
        && /async function deliverExport\(data, filename, album\)/.test(mobileSrc)
        && /function exportCap\(\)/.test(read('mobile/www/js/fullres.js'))
        && /panelBaselinePush = true/.test(mobileSrc)
        && /pendingRedoClear/.test(mobileSrc)
        && /pickInFlight/.test(nativeSrc2),
    '撤销快照绑定照片且选图请求互斥', '');

    check(errors.length === 0, '加固流程无脚本异常', errors.slice(0, 3).join(' / '));

    // ── 自由文字坐标口径回归 ──────────────────────────────────────
    // 大图先缩到 1600 预览：引擎按 textScl = cw/_logW 画自由文字，早先
    // 选中框 / 拖动 / 新建文字却按 cw/_canvasBaseW，3000px 图上相差 ~370px，
    // 4000px 时文字直接被画到画布外。复用同一窗口逐尺寸 reload
    // （本机连续新建 BrowserWindow 会 ERR_FAILED(-2)）。
    const errBase = errors.length;
    const geomCases = [];
    const sizes = [[1200, 900], [1800, 1200], [3000, 2000], [4000, 3000]];
    for (let k = 0; k < sizes.length; k++) {
        const gw = sizes[k][0], gh = sizes[k][1];
        await win.loadURL('http://127.0.0.1:4173/?geom=' + k);
        for (let i = 0; i < 100; i++) {
            if (await win.webContents.executeJavaScript('!!window.QF_MOBILE_READY')) break;
            await new Promise((r) => setTimeout(r, 100));
        }
        geomCases.push(await win.webContents.executeJavaScript(`(async () => {
            const wait = ms => new Promise(r => setTimeout(r, ms));
            const ph = document.createElement('canvas'); ph.width = ${gw}; ph.height = ${gh};
            const g = ph.getContext('2d'); g.fillStyle = '#22303c'; g.fillRect(0, 0, ph.width, ph.height);
            ph.naturalWidth = ${gw}; ph.naturalHeight = ${gh}; ph.complete = true;
            window.qfsNative.pickImages = async () => [{ el: ph, name: 'p.jpg', w: ${gw}, h: ${gh}, grade: null }];
            document.getElementById('btnPick').click();
            await wait(1400);
            document.querySelector('[data-tab="edit"]').click();
            await wait(180);
            document.querySelector('[data-edit-sub="text"]').click();
            await wait(300);
            document.getElementById('btnAddText').click();
            await wait(800);
            const cv = document.getElementById('previewCanvas');
            const line = (window.App.template.decorConfig.textLines || []).slice(-1)[0];
            const box = window.__qfElGeom('text', line);
            // 旧口径（基准像素）算出来的框中心，用来证明这条口径不能被回退
            const old = window.textLineMetrics(line, cv.width, cv.height, false, 0, 0,
                cv.width / Math.max(1, window.App._canvasBaseW));
            // 白字墨迹：照片底色是 #22303c，默认无白边时只会命中文字本身
            const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
            let minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
            for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
                const i = (y * cv.width + x) * 4;
                if (d[i] > 235 && d[i+1] > 235 && d[i+2] > 235) {
                    if (x < minX) minX = x; if (x > maxX) maxX = x;
                    if (y < minY) minY = y; if (y > maxY) maxY = y;
                }
            }
            return { size: [${gw}, ${gh}], canvas: [cv.width, cv.height], logW: cv._logW,
                line: { x: line.x, y: line.y },
                boxW: Math.round(box.w), boxCx: Math.round(box.cx), boxCy: Math.round(box.cy),
                inkW: minX < 1e8 ? maxX - minX : -1,
                inkCx: minX < 1e8 ? Math.round((minX + maxX) / 2) : -1,
                inkCy: minY < 1e8 ? Math.round((minY + maxY) / 2) : -1,
                oldCx: Math.round(old.x + old.w / 2),
                inCanvas: minX < 1e8 && minX >= 0 && maxX < cv.width && maxY < cv.height };
        })()`));
    }
    const geomOK = (c) => c.inkCx > 0 && Math.abs(c.inkCx - c.boxCx) <= 3
        && Math.abs(c.inkW - c.boxW) <= 24 && Math.abs(c.inkCy - c.boxCy) <= 24;
    check(geomCases.every(geomOK), '自由文字选中框与实际字形对齐（4 种原图尺寸）',
        JSON.stringify(geomCases.map(c => ({ size: c.size, boxCx: c.boxCx, inkCx: c.inkCx,
            boxW: c.boxW, inkW: c.inkW, dy: c.inkCy - c.boxCy }))));
    check(geomCases.every(c => c.inCanvas && c.line.x <= c.logW && c.line.y <= c.canvas[1]),
        '新建文字落在逻辑显示空间内且字形不出画布',
        JSON.stringify(geomCases.map(c => ({ size: c.size, line: c.line, logW: c.logW,
            canvas: c.canvas, inCanvas: c.inCanvas }))));
    check(geomCases.some(c => Math.abs(c.oldCx - c.inkCx) > 100),
        '旧基准像素口径在大图上确实会错位（防止回退）',
        JSON.stringify(geomCases.map(c => ({ size: c.size, oldCx: c.oldCx, inkCx: c.inkCx }))));
    check(errors.length === errBase, '文字几何回归无脚本异常',
        errors.slice(errBase, errBase + 3).join(' / '));

    // ── 调色/水印接线回归：混色器 + 蒙版 + 苹果卡/联名水印 ──────
    // 三项都是「引擎字段齐全、手机 UI 此前没接」，同一窗口 reload 后按顺序验。
    const uiErrBase = errors.length;
    await win.loadURL('http://127.0.0.1:4173/?ui=1');
    for (let i = 0; i < 100; i++) {
        if (await win.webContents.executeJavaScript('!!window.QF_MOBILE_READY')) break;
        await new Promise((r) => setTimeout(r, 100));
    }
    const ui = await win.webContents.executeJavaScript(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const out = { err: '' };
        try {
            const ph = document.createElement('canvas'); ph.width = 400; ph.height = 300;
            const g = ph.getContext('2d'); g.fillStyle = '#405060'; g.fillRect(0, 0, 400, 300);
            ph.naturalWidth = 400; ph.naturalHeight = 300; ph.complete = true;
            window.qfsNative.pickImages = async () => [{ el: ph, name: 'p.jpg', w: 400, h: 300, grade: null }];
            document.getElementById('btnPick').click();
            await wait(900);
            document.querySelector('[data-tab="grade"]').click();
            await wait(400);
            out.mix = typeof window.QF_GradeMix;
            out.mask = typeof window.QF_GradeMask;
            out.bands = document.querySelectorAll('[data-mix-band]').length;
            out.maskTypes = document.querySelectorAll('[data-mask-type]').length;
            // 混色器：色相口径第一条色带写回
            const sl = document.querySelector('[data-mix-band="r"]');
            if (sl) { sl.value = '37'; sl.dispatchEvent(new Event('input', { bubbles: true })); await wait(180); }
            out.mixR = (((window.App.image.grade || {}).mix || {}).r || {}).h;
            // 取样：iOS/WebGL 差异不影响这里，纯 RGB→HSL
            const rgb = window.QF_GradeMix.rgbToHsl(192, 64, 48);
            out.hue = rgb.hue;
            // 蒙版：建渐变 + 改曝光 + 改亮度阈值
            const add = document.querySelector('[data-mask-type="linear"]');
            if (add) add.click();
            await wait(220);
            out.maskHint = (document.querySelector('.mask-hint') || {}).textContent || '';
            out.maskToast = document.getElementById('toast').textContent || '';
            out.paramRows = document.querySelectorAll('[data-mask-p]').length;
            const ex = document.querySelector('[data-mask-p="exp"]');
            if (ex) { ex.value = '1.5'; ex.dispatchEvent(new Event('input', { bubbles: true })); await wait(180); }
            out.maskExp = (((window.App.image.grade || {}).masks || [])[0] || {}).p;
            out.maskExp = out.maskExp && out.maskExp.exp;
            out.overlay = !document.getElementById('maskOverlay').hidden;
            // 苹果卡 / 联名水印：按预设显隐 + 写入
            const apply = async (name) => {
                // 预设数组是并发读文件得到的，顺序不固定；按名字找，别用硬编码下标
                const idx = (window.QF_PRESETS || []).findIndex(
                    (p) => p.templateName === name || p._fileName === name);
                document.querySelector('[data-tab="style"]').click();
                await wait(250);
                const fav = document.querySelector('[data-fav-toggle]');
                if (fav && fav.classList.contains('on')) { fav.click(); await wait(220); }
                const q = document.querySelector('#styleQuery');
                if (q && q.value) {
                    q.value = '';
                    q.dispatchEvent(new Event('input', { bubbles: true }));
                    await wait(220);
                }
                const card = idx >= 0 ? document.querySelector('[data-preset="' + idx + '"]') : null;
                if (card) card.click();
                await wait(550);
                document.querySelector('[data-tab="edit"]').click();
                await wait(350);
                document.querySelector('[data-edit-sub="text"]').click();
                await wait(500);
            };
            const groups = () => Array.from(document.querySelectorAll('.ctl-group summary'))
                .map(x => x.textContent.trim());
            const setFirstText = async (v) => {
                const el = document.querySelector('#panel input[type="text"]');
                if (!el) return;
                el.value = v; el.dispatchEvent(new Event('input', { bubbles: true }));
                await wait(180);
            };
            await apply('苹果信息卡');
            out.appleShown = groups().indexOf('苹果信息卡') >= 0;
            await setFirstText('2026 自定义日期');
            out.appleDate = window.App.template.appleCard && window.App.template.appleCard.dateText;
            await apply('联名水印');
            out.xmShown = groups().indexOf('联名水印') >= 0;
            await setFirstText('QF TEST BRAND');
            out.xmBrand = window.App.template.xmLeica && window.App.template.xmLeica.brandText;
            await apply('极简细线');
            out.hiddenAfter = groups().indexOf('苹果信息卡') < 0 && groups().indexOf('联名水印') < 0;
        } catch (e) { out.err = String(e && e.stack || e); }
        return out;
    })()`);
    check(!ui.err && ui.mix === 'object' && ui.mask === 'object' && ui.bands === 8 && ui.maskTypes === 5,
        '混色器/蒙版模块已加载且控件齐全', JSON.stringify({ err: ui.err, mix: ui.mix, mask: ui.mask,
            bands: ui.bands, maskTypes: ui.maskTypes }));
    check(ui.mixR === 37 && (ui.hue <= 20 || ui.hue >= 350) && ui.paramRows === 11 && ui.maskExp === 1.5 && ui.overlay,
        '混色器/点颜色/蒙版参数均能写回并重绘',
        JSON.stringify({ mixR: ui.mixR, hue: ui.hue, rows: ui.paramRows,
            exp: ui.maskExp, overlay: ui.overlay }));
    check(/拖/.test(ui.maskHint) && /渐变/.test(ui.maskToast),
        '线性蒙版有拖拽提示', JSON.stringify({ hint: ui.maskHint, toast: ui.maskToast }));

    // 切页签后不能残留「待新建蒙版」状态，否则随手一按画布就多一个蒙版
    const staleDraw = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const count = () => ((window.App.image.grade || {}).masks || []).length;
        const before = count();
        document.querySelector('[data-tab="style"]').click(); await wait(250);
        document.querySelector('[data-tab="grade"]').click(); await wait(300);
        const cv = document.getElementById('previewCanvas');
        const r = cv.getBoundingClientRect();
        const pe = (type) => cv.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:76, pointerType:'touch', button:0,
             clientX:r.left + r.width / 2, clientY:r.top + r.height / 2}));
        pe('pointerdown'); pe('pointerup');
        await wait(200);
        return { before, after: count() };
    })()`);
    check(staleDraw.before === staleDraw.after,
        '切页签后不残留待新建蒙版', JSON.stringify(staleDraw));
    check(ui.appleShown && ui.appleDate === '2026 自定义日期' && ui.xmShown
        && ui.xmBrand === 'QF TEST BRAND' && ui.hiddenAfter,
        '苹果信息卡/联名水印可编辑且按风格显隐',
        JSON.stringify({ apple: ui.appleShown, date: ui.appleDate, xm: ui.xmShown,
            brand: ui.xmBrand, hidden: ui.hiddenAfter }));

    // 蒙版坐标必须按「照片矩形」归一化，不能按整张画布（带边框时会整体偏移）
    const maskAlign = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        document.querySelector('[data-tab="grade"]').click();
        await wait(300);
        const add = document.querySelector('[data-mask-type="radial"]');
        if (!add) return { err: 'no-mask-type' };
        add.click();
        await wait(180);
        const A = window.App, pr = A._photoRect;
        if (!pr) return { err: 'no-photo-rect' };
        const cv = document.getElementById('previewCanvas');
        const r = cv.getBoundingClientRect();
        const bw = A._canvasBaseW || cv.width, bh = A._canvasBaseH || cv.height;
        const at = (fx, fy) => ({
            x: r.left + (pr.x + fx * pr.w) / bw * r.width,
            y: r.top + (pr.y + fy * pr.h) / bh * r.height
        });
        const p1 = at(0.25, 0.25), p2 = at(0.75, 0.75);
        const pe = (type, p) => cv.dispatchEvent(new PointerEvent(type,
            {bubbles:true, cancelable:true, pointerId:75, pointerType:'touch', button:0, clientX:p.x, clientY:p.y}));
        pe('pointerdown', p1); pe('pointermove', p2); pe('pointerup', p2);
        await wait(250);
        const masks = ((A.image.grade || {}).masks || []);
        const madeCx = Number(((masks[masks.length - 1] || {}).shape || {}).cx);
        // 再抓已有椭圆内部拖一下：必须修改它，而不是新建第二个
        const q1 = at(0.5, 0.5), q2 = at(0.6, 0.5);
        pe('pointerdown', q1); pe('pointermove', q2); pe('pointerup', q2);
        await wait(250);
        const after = ((A.image.grade || {}).masks || []);
        const last = after[after.length - 1] || {};
        const s = last.shape || {};
        return { cx: Number(s.cx), cy: Number(s.cy), rx: Number(s.rx), ry: Number(s.ry),
            len: after.length, type: last.type, madeCx,
            tab: (document.querySelector('#tabs .tab.active') || {}).dataset.tab };
    })()`);
    check(!maskAlign.err && Math.abs(maskAlign.cx - 0.6) < 0.03
        && Math.abs(maskAlign.madeCx - 0.5) < 0.03 && maskAlign.len === 2,
    '蒙版选区按照片定位且可二次拖动', JSON.stringify(maskAlign));
    // swiftshader 下的 WebGL 性能提示（ReadPixels stall）不是脚本错误，
    // 混色器首次初始化 WebGL 时必然出现，单独过滤掉。
    const uiErrors = errors.slice(uiErrBase).filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(uiErrors.length === 0, '调色/水印接线无脚本异常', uiErrors.slice(0, 3).join(' / '));

    // P0 五项：预设强度 / 随机配方 / 导出比例 / 风格专题 / 显影动画
    const p0 = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const o = {};
        document.querySelector('[data-tab="style"]').click();
        await wait(300);
        const allTopic = document.querySelector('[data-topic="全部"]');
        if (allTopic) allTopic.click();
        await wait(250);
        // 0% 的基准是「套预设前的模板」；先回原图，基准才是零边距
        const plain = document.getElementById('btnPlainStyle');
        if (plain) plain.click();
        await wait(300);
        // 1) 强度：挑一个边框边距非零的预设
        const ps = window.QF_PRESETS || [];
        let idx = ps.findIndex((p) => p.templateName === '双胶片条');
        if (idx < 0) idx = ps.findIndex((p) => p.baseMargin && Number(p.baseMargin.marginLeft) > 0);
        const card = document.querySelector('[data-preset="' + idx + '"]');
        if (card) card.click();
        await wait(350);
        const sl = document.getElementById('presetStrength');
        const dock = document.getElementById('presetStrengthDock');
        const full = Number(window.App.template.baseMargin.marginLeft) || 0;
        if (sl) { sl.value = '0'; sl.dispatchEvent(new Event('input', { bubbles: true })); }
        await wait(220);
        const zero = Number(window.App.template.baseMargin.marginLeft) || 0;
        if (sl) { sl.value = '100'; sl.dispatchEvent(new Event('input', { bubbles: true })); }
        await wait(220);
        const back = Number(window.App.template.baseMargin.marginLeft) || 0;
        o.strength = { dock: !!dock && !dock.hidden, full, zero, back };
        // 2) 随机配方
        document.querySelector('[data-tab="grade"]').click();
        await wait(280);
        const rb = document.getElementById('btnGradeRandom');
        const before = JSON.stringify((window.App.image && window.App.image.grade) || {});
        if (rb) rb.click();
        await wait(400);
        const after = JSON.stringify((window.App.image && window.App.image.grade) || {});
        o.random = { btn: !!rb, changed: before !== after };
        // 3) 导出比例：长按 450ms 打开设置面板（短按是直接存相册）
        const ex = document.getElementById('btnExport');
        ex.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        await wait(520);
        ex.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        await wait(220);
        const chips = Array.from(document.querySelectorAll('#optRatio .chip')).map((b) => b.dataset.ratio);
        const r34 = document.querySelector('#optRatio [data-ratio="3:4"]');
        if (r34) r34.click();
        await wait(400);
        const active = document.querySelector('#optRatio .chip.active');
        o.ratio = {
            chips, active: active ? active.dataset.ratio : '',
            w: document.getElementById('previewCanvas').width,
            h: document.getElementById('previewCanvas').height
        };
        const close = document.querySelector('[data-export-close]');
        if (close) close.click();
        await wait(200);
        // 4) 专题
        document.querySelector('[data-tab="style"]').click();
        await wait(300);
        const topics = Array.from(document.querySelectorAll('[data-topic]')).map((b) => b.dataset.topic);
        const pol = document.querySelector('[data-topic="拍立得"]');
        if (pol) pol.click();
        await wait(300);
        const polCards = Array.from(document.querySelectorAll('[data-preset]'));
        o.topic = {
            topics, count: polCards.length,
            names: polCards.map((b) => (ps[Number(b.dataset.preset)] || {}).templateName)
        };
        // 5) 显影动画
        const all2 = document.querySelector('[data-topic="全部"]');
        if (all2) all2.click();
        await wait(250);
        const first = document.querySelector('[data-preset="0"]');
        if (first) first.click();
        await wait(90);
        o.develop = !!first && document.getElementById('previewCanvas').classList.contains('dev-anim');
        return o;
    })()`);
    check(p0.strength.dock && p0.strength.full > 0 && p0.strength.zero === 0
        && Math.abs(p0.strength.back - p0.strength.full) < 0.01,
        '预设强度滑杆：0% 去掉边框、100% 还原', JSON.stringify(p0.strength));
    check(p0.random.btn && p0.random.changed,
        '随机配方能生成一组新参数', JSON.stringify(p0.random));
    check(p0.ratio.chips.length === 5 && p0.ratio.active === '3:4' && p0.ratio.h > p0.ratio.w,
        '导出比例 3:4 生效', JSON.stringify(p0.ratio));
    check(p0.topic.topics.length === 6 && p0.topic.count > 0
        && p0.topic.names.every((n) => /拍立得/.test(n || '')),
        '风格专题「拍立得」只留拍立得', JSON.stringify(p0.topic));
    check(p0.develop, '套预设后播放显影动画', String(p0.develop));

    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
