'use strict';
// 手机版「切换照片后调色是否保留」专项。
// 病因：trimPhotoCaches 把非当前图的 lowKey 清空但留着 low 画布，
// 切回来时 gradeSource() 认为缓存无效直接返回原图 —— 看起来调色没了。
// 用法：node tools/run-electron.js tools/test-mobile-grade-switch.js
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
        const out = { steps: [] };
        const mk = (h) => {
            const c = document.createElement('canvas'); c.width = 800; c.height = 600;
            const g = c.getContext('2d');
            const grd = g.createLinearGradient(0, 0, 800, 600);
            grd.addColorStop(0, h); grd.addColorStop(1, '#dddddd');
            g.fillStyle = grd; g.fillRect(0, 0, 800, 600);
            c.naturalWidth = 800; c.naturalHeight = 600; c.complete = true;
            return { el: c, name: h + '.jpg', w: 800, h: 600, grade: null };
        };
        const px = () => {
            const cv = document.getElementById('previewCanvas');
            try {
                const d = cv.getContext('2d').getImageData(
                    Math.floor(cv.width * 0.25), Math.floor(cv.height * 0.25), 1, 1).data;
                return [d[0], d[1], d[2]];
            } catch (_) { return [-1, -1, -1]; }
        };
        const snap = (label) => out.steps.push({
            label, px: px(),
            exp: (window.App.image.grade || {}).con || 0,
            sat: (window.App.image.grade || {}).sat || 0,
            lowKey: (window.App.image._grade || {}).lowKey || '',
            low: !!(window.App.image._grade || {}).low
        });
        const near = (a, b) => Array.isArray(a) && Array.isArray(b)
            && a.length === 3 && b.length === 3
            && a.every((v, i) => Math.abs(v - b[i]) <= 3);
        try {
            window.qfsNative.pickImages = async () => [mk('#ff0000'), mk('#0000ff')];
            document.getElementById('btnPick').click();
            await wait(800);
            out.imported = window.App.images.length;
            document.querySelector('[data-tab="grade"]').click();
            await wait(400);
            for (const [k, v] of [['con', '80'], ['temp', '60'], ['sat', '-80']]) {
                const el = document.querySelector('[data-grade="' + k + '"]');
                if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
                await wait(200);
            }
            await wait(900);
            snap('调完第一张');

            // 照片条切到第二张
            const dots = document.querySelectorAll('#filmstrip [data-current]');
            out.filmDots = dots.length;
            if (dots[1]) { dots[1].click(); await wait(700); }
            snap('切到第二张');

            // 切回第一张
            const dots2 = document.querySelectorAll('#filmstrip [data-current]');
            if (dots2[0]) { dots2[0].click(); await wait(900); }
            snap('切回第一张');

            // 再从设计室照片库走一遍（另一条切换路径）
            document.querySelector('#tabbar [data-page="design"]').click();
            await wait(400);
            const photos = document.querySelectorAll('[data-design-photo]');
            out.designPhotos = photos.length;
            if (photos[1]) { photos[1].click(); await wait(700); }
            snap('设计室切到第二张');
            document.querySelector('#tabbar [data-page="design"]').click();
            await wait(400);
            const photos2 = document.querySelectorAll('[data-design-photo]');
            if (photos2[0]) { photos2[0].click(); await wait(900); }
            snap('设计室切回第一张');

            out.samePixels = near(out.steps[0].px, out.steps[2].px)
                && near(out.steps[0].px, out.steps[4].px);
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);

    const s = r.steps || [];
    check(!r.err, '脚本无异常', r.err);
    check(r.imported === 2 && r.filmDots === 2, '两张照片与照片条就绪',
        `${r.imported}/${r.filmDots}`);
    check(s[0] && s[0].lowKey && s[0].exp === 80 && s[0].sat === -80,
        '第一张调色参数与缓存签名写入', JSON.stringify(s[0]));
    check(s[1] && s[1].exp === 0 && s[1].px[2] > s[1].px[0],
        '第二张保留自己的原样（蓝色）', JSON.stringify(s[1] && s[1].px));
    check(s[2] && s[2].exp === 80 && s[2].lowKey,
        '切回第一张：参数与 lowKey 都在', JSON.stringify(s[2]));
    check(r.samePixels, '切回第一张：画面像素与调完时一致（不是原图）',
        JSON.stringify(s.map((x) => x.px)));
    check(s[3] && s[3].exp === 0, '设计室路径切到第二张仍是原样', JSON.stringify(s[3] && s[3].px));
    check(s[4] && s[4].exp === 80 && s[4].lowKey,
        '设计室路径切回第一张也保留调色', JSON.stringify(s[4]));

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL|willReadFrequently/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
