'use strict';
// 手机版 ACR 色表 + 调色工具：色表加载、白平衡吸管、溢出警示、调色复制/粘贴/应用到全部。
// 用临时 http 服务加载 www（file:// 下 fetch 读不到 acr/*.bin），与手机 WebView 的实际路径一致。
// 用法：node tools/run-electron.js tools/test-mobile-acr.js
const path = require('path');
const fs = require('fs');
const http = require('http');
const { app, BrowserWindow } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.join(__dirname, '..', 'mobile', 'www');
const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.wasm': 'application/wasm', '.bin': 'application/octet-stream'
};
const fails = [];
const check = (ok, label, extra) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
};

const server = http.createServer((req, res) => {
    let rel = decodeURIComponent((req.url || '/').split('?')[0]);
    if (rel === '/') rel = '/index.html';
    const file = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(ROOT)) { res.writeHead(403).end('forbidden'); return; }
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404).end('not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
        res.end(data);
    });
});

app.whenReady().then(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const win = new BrowserWindow({ width: 390, height: 844, show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
        if (level >= 2) errors.push(message);
    });
    await win.loadURL(`http://127.0.0.1:${port}/index.html`);
    const exec = (x) => win.webContents.executeJavaScript(x, true);
    for (let i = 0; i < 120; i++) {
        if (await exec('!!window.QF_MOBILE_READY')) break;
        await new Promise((r) => setTimeout(r, 100));
    }

    let r = {};
    try {
        r = await exec(`(async () => {
            const wait = (ms) => new Promise((res) => setTimeout(res, ms));
            const out = {};
            const acr = window.QfsAcr, sh = window.QfsShadows, color = window.QfsColor;
            out.mods = { acr: !!acr, shadows: !!sh, color: !!color, clip: !!window.QfsClip };
            if (acr && acr.ensure) out.acrOk = await acr.ensure();
            if (sh && sh.ensure) out.shOk = await sh.ensure();
            out.acrReady = !!(acr && acr.ready());
            out.shReady = !!(sh && sh.ready());
            out.ring = acr && acr.ready() ? acr.measureBrightness(document.createElement('canvas')) : null;
            out.neutral = acr && acr.ready() ? acr.neutralize(182, 176, 168) : null;

            const mk = (flip) => {
                const c = document.createElement('canvas'); c.width = 800; c.height = 600;
                const g = c.getContext('2d');
                // 四象限：纯白/纯黑给溢出警示，中间一块中性灰给白平衡吸管
                g.fillStyle = '#ffffff'; g.fillRect(0, 0, 400, 300);
                g.fillStyle = '#000000'; g.fillRect(0, 300, 400, 300);
                g.fillStyle = flip ? '#c8a070' : '#7aa2c8'; g.fillRect(400, 0, 400, 300);
                g.fillStyle = '#e8d3a8'; g.fillRect(400, 300, 400, 300);
                g.fillStyle = '#b6b0a6'; g.fillRect(260, 180, 280, 240);
                c.naturalWidth = 800; c.naturalHeight = 600; c.complete = true;
                return c;
            };
            window.qfsNative.pickImages = async () => [
                { el: mk(false), name: 'acr-a.png', w: 800, h: 600, grade: null },
                { el: mk(true), name: 'acr-b.png', w: 800, h: 600, grade: null }
            ];
            document.getElementById('btnPick').click();
            await wait(800);
            out.imported = window.App.images.length;
            document.querySelector('[data-tab="grade"]').click();
            await wait(500);

            // 1) 溢出警示：纯白/纯黑应被标出来；关闭后角标收起
            const clipBtn = document.getElementById('btnClipWarn');
            out.clipBtn = !!clipBtn;
            if (clipBtn) clipBtn.click();
            await wait(500);
            out.clipOn = !!(window.QfsClip && window.QfsClip.isOn());
            out.clipSt = window.QfsClip && window.QfsClip.stats ? window.QfsClip.stats() : null;
            out.clipBadgeHidden = document.getElementById('clipBadge').hidden;
            try {
                const oc = document.getElementById('clipOverlay');
                const od = oc.getContext('2d').getImageData(0, 0, oc.width, oc.height).data;
                let painted = 0;
                for (let i = 3; i < od.length; i += 4) if (od[i] > 0) painted++;
                out.clipPixels = painted;
                out.clipDims = [oc.width, oc.height];
            } catch (_) { out.clipPixels = -1; }
            const clipBtn2 = document.getElementById('btnClipWarn');
            if (clipBtn2) clipBtn2.click();
            await wait(250);
            out.clipOff = !(window.QfsClip && window.QfsClip.isOn());
            out.clipBadgeHiddenOff = document.getElementById('clipBadge').hidden;

            // 2) ACR 调色：曝光/对比度/阴影应真的写出 low 烘焙并改变画布像素
            window.App.resetGrade();
            await wait(300);
            const px0 = (() => {
                const cv = document.getElementById('previewCanvas');
                const d = cv.getContext('2d').getImageData(Math.floor(cv.width * 0.7), Math.floor(cv.height * 0.2), 1, 1).data;
                return [d[0], d[1], d[2]];
            })();
            for (const [k, v] of [['exp', '1.2'], ['con', '45'], ['sh', '55']]) {
                const el = document.querySelector('[data-grade="' + k + '"]');
                if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
                await wait(200);
            }
            await wait(700);
            const im1 = window.App.image;
            out.gradeLow = !!(im1._grade && im1._grade.low && im1._grade.lowKey);
            out.gradeVals = { exp: im1.grade.exp, con: im1.grade.con, sh: im1.grade.sh };
            const px1 = (() => {
                const cv = document.getElementById('previewCanvas');
                const d = cv.getContext('2d').getImageData(Math.floor(cv.width * 0.7), Math.floor(cv.height * 0.2), 1, 1).data;
                return [d[0], d[1], d[2]];
            })();
            out.px0 = px0; out.px1 = px1;

            // 3) 白平衡吸管：点照片中间的中性灰，反解出 temp/tint
            window.App.resetGrade();
            await wait(400);
            const wbBtn = document.getElementById('btnWbPick');
            out.wbBtn = !!wbBtn;
            if (wbBtn) wbBtn.click();
            await wait(120);
            out.wbArmed = document.getElementById('btnWbPick').classList.contains('active');
            const cv = document.getElementById('previewCanvas');
            const rect = cv.getBoundingClientRect();
            const base = (typeof window.App._baseSize === 'function')
                ? window.App._baseSize() : { w: cv.width, h: cv.height };
            const pr = window.App._photoRect || { x: 0, y: 0, w: base.w, h: base.h };
            const bx = pr.x + pr.w * 0.5, by = pr.y + pr.h * 0.5;
            const cx = rect.left + bx / base.w * rect.width;
            const cy = rect.top + by / base.h * rect.height;
            const g0 = window.App.image.grade || {};
            const t0 = Number(g0.temp) || 0, ti0 = Number(g0.tint) || 0;
            cv.dispatchEvent(new PointerEvent('pointerdown', {
                bubbles: true, cancelable: true, pointerId: 71, button: 0,
                clientX: cx, clientY: cy
            }));
            await wait(700);
            const g1 = window.App.image.grade || {};
            out.wbBefore = [t0, ti0];
            out.wbAfter = [Number(g1.temp) || 0, Number(g1.tint) || 0];
            out.wbDisarmed = !document.getElementById('btnWbPick').classList.contains('active');

            // 4) 复制调色 → 切到第二张 → 粘贴调色
            for (const [k, v] of [['exp', '1.25'], ['con', '30']]) {
                const el = document.querySelector('[data-grade="' + k + '"]');
                if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
                await wait(180);
            }
            await wait(400);
            document.getElementById('btnGradeCopy').click();
            await wait(250);
            let dots = document.querySelectorAll('#filmstrip [data-current]');
            if (dots[1]) dots[1].click();
            await wait(700);
            const pasteBtn = document.getElementById('btnGradePaste');
            out.pasteEnabled = !!(pasteBtn && !pasteBtn.disabled);
            if (pasteBtn) pasteBtn.click();
            await wait(700);
            const im2 = window.App.image;
            out.pasted = { exp: im2.grade && im2.grade.exp, con: im2.grade && im2.grade.con, same: im2 !== im1 };

            // 5) 应用到全部：照片 2 改成 0.5，照片 1 改成 0.75，再一键给其余照片
            const el2 = document.querySelector('[data-grade="exp"]');
            if (el2) { el2.value = '0.5'; el2.dispatchEvent(new Event('input', { bubbles: true })); }
            await wait(300);
            dots = document.querySelectorAll('#filmstrip [data-current]');
            if (dots[0]) dots[0].click();
            await wait(600);
            const el1 = document.querySelector('[data-grade="exp"]');
            if (el1) { el1.value = '0.75'; el1.dispatchEvent(new Event('input', { bubbles: true })); }
            await wait(300);
            const gall = document.getElementById('btnGradeApplyAll');
            out.applyAllBtn = !!gall;
            if (gall) gall.click();
            await wait(700);
            out.allExps = window.App.images.map((im) => (im.grade || {}).exp);

            // 6) 导入 Lightroom XMP 预设：整套替换当前调色
            const xmp = '<?xpacket begin="\\uFEFF"?>'
                + '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
                + '<rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"'
                + ' crs:Exposure2012="0.85" crs:Contrast2012="24" crs:Saturation="-30" crs:Vibrance="12"/>'
                + '</rdf:RDF></x:xmpmeta>';
            window.qfsNative.pickXmp = async () => ({ name: 'lr-test.xmp', text: xmp });
            const xmpBtn = document.getElementById('btnGradeImportXmp');
            out.xmpBtn = !!xmpBtn;
            if (xmpBtn) xmpBtn.click();
            await wait(900);
            const gx = window.App.image.grade || {};
            out.xmpGrade = { exp: gx.exp, con: gx.con, sat: gx.sat, vib: gx.vib };
            return out;
        })()`);
    } catch (e) {
        r.err = String((e && e.message) || e);
    }

    check(!r.err, '脚本无异常', r.err);
    check(r.mods && r.mods.acr && r.mods.shadows && r.mods.color && r.mods.clip,
        'ACR 色表 / 阴影 / 颜色分级 / 溢出警示模块均已加载', JSON.stringify(r.mods));
    check(r.acrOk && r.acrReady && r.shOk && r.shReady,
        'ACR 色表与阴影系数从 www/acr 读取并解码就绪', JSON.stringify({ acr: r.acrReady, sh: r.shReady }));
    check(r.neutral && isFinite(r.neutral.temperature) && isFinite(r.neutral.tint),
        '白平衡反解接口可用', JSON.stringify(r.neutral && { t: r.neutral.temperature, ti: r.neutral.tint }));
    check(r.imported === 2, '导入两张测试照片', String(r.imported));
    check(r.clipBtn && r.clipOn && r.clipSt && r.clipSt.ready && r.clipSt.hi > 0 && r.clipSt.lo > 0
        && r.clipBadgeHidden === false && r.clipOff && r.clipBadgeHiddenOff === true,
        '溢出警示标出纯白/纯黑并显示角标，关闭后收起',
        JSON.stringify({ on: r.clipOn, st: r.clipSt, off: r.clipOff, px: r.clipPixels, dims: r.clipDims }));
    check(r.clipPixels > 0, '溢出警示层真的把红蓝标记画到画布上方', String(r.clipPixels));
    check(r.gradeLow && r.gradeVals && r.gradeVals.exp === 1.2 && r.gradeVals.con === 45 && r.gradeVals.sh === 55
        && r.px0 && r.px1 && (r.px0[0] !== r.px1[0] || r.px0[1] !== r.px1[1] || r.px0[2] !== r.px1[2]),
        'ACR 调色烘焙并改变画布像素', JSON.stringify({ low: r.gradeLow, vals: r.gradeVals, before: r.px0, after: r.px1 }));
    check(r.wbBtn && r.wbArmed && r.wbDisarmed && r.wbAfter
        && (r.wbAfter[0] !== r.wbBefore[0] || r.wbAfter[1] !== r.wbBefore[1]),
        '白平衡吸管点中性灰后写入 temp/tint 并自动退出', JSON.stringify({ before: r.wbBefore, after: r.wbAfter }));
    check(r.pasteEnabled && r.pasted && r.pasted.same && r.pasted.exp === 1.25 && r.pasted.con === 30,
        '调色复制后切到另一张可粘贴', JSON.stringify(r.pasted));
    check(r.applyAllBtn && Array.isArray(r.allExps) && r.allExps.length === 2
        && Math.abs(Number(r.allExps[0]) - 0.75) < 1e-6 && Math.abs(Number(r.allExps[1]) - 0.75) < 1e-6,
        '应用到全部把当前调色写给其余照片', JSON.stringify(r.allExps));
    check(r.xmpBtn && r.xmpGrade && r.xmpGrade.exp === 0.85 && r.xmpGrade.con === 24
        && r.xmpGrade.sat === -30 && r.xmpGrade.vib === 12,
        '导入 Lightroom XMP 预设并整套替换当前调色', JSON.stringify(r.xmpGrade));

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL|willReadFrequently|\[acr\]/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 4).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    server.close();
    app.exit(fails.length ? 1 : 0);
});
