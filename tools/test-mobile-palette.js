'use strict';
// 手机版「主题色板」专项：纯算法 + 调色页接线。
// 用法：node tools/run-electron.js tools/test-mobile-palette.js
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
            const pal = window.QfsPalette;
            out.api = !!pal;
            // 纯算法：四种方案都能出 4~5 个合法样本
            const base = { hue: 200, sat: 0.6, light: 0.55 };
            out.schemes = pal.SCHEMES.map((s) => s.k);
            out.counts = {};
            out.valid = true;
            pal.SCHEMES.forEach((s) => {
                const list = pal.makePalette(base, s.k, 30);
                out.counts[s.k] = list.length;
                list.forEach((x) => {
                    if (!(x.hue >= 0 && x.hue <= 360 && x.sat > 0 && x.sat <= 1
                        && x.light > 0 && x.light < 1 && x.range > 0)) out.valid = false;
                });
            });
            // 同色深浅必须保持色相，互补必须落在对面
            const tones = pal.makePalette(base, 'tones', 30);
            out.hueStable = tones.every((x) => Math.abs(x.hue - 200) < 1);
            const comp = pal.makePalette(base, 'complement', 30);
            out.hasOpposite = comp.some((x) => Math.abs(((x.hue - 380) % 360)) < 1);

            // 接线：进调色页 → 主题色板 tab → 拖色相 → 应用
            const c = document.createElement('canvas'); c.width = 400; c.height = 300;
            const g = c.getContext('2d'); g.fillStyle = '#4a6b8a'; g.fillRect(0, 0, 400, 300);
            c.naturalWidth = 400; c.naturalHeight = 300; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 'p.jpg', w: 400, h: 300, grade: null }];
            document.getElementById('btnPick').click();
            await wait(420);
            document.querySelector('[data-tab="grade"]').click();
            await wait(320);

            const tab = document.querySelector('[data-mix-tab="palette"]');
            out.hasTab = !!tab;
            if (tab) tab.click();
            await wait(160);
            out.paneShown = !document.querySelector('[data-mix-pane="palette"]').hidden;
            out.schemeChips = document.querySelectorAll('[data-pal-scheme]').length;

            const hue = document.getElementById('palHue');
            if (hue) { hue.value = '320'; hue.dispatchEvent(new Event('input', { bubbles: true })); await wait(120); }
            out.hueOut = (document.getElementById('palHueOut') || {}).textContent || '';
            out.previewDots = document.querySelectorAll('#paletteStrip .palette-dot').length;

            const comp2 = document.querySelector('[data-pal-scheme="complement"]');
            if (comp2) { comp2.click(); await wait(120); }
            out.activeScheme = (document.querySelector('[data-pal-scheme].active') || {}).dataset?.palScheme || '';
            out.previewDots2 = document.querySelectorAll('#paletteStrip .palette-dot').length;

            const apply = document.getElementById('btnPaletteApply');
            if (apply) { apply.click(); await wait(260); }
            const grade = (window.App.image || {}).grade || {};
            const samples = grade.samples || [];
            out.samples = samples.length;
            out.sampleHue = samples.length ? Math.round(samples[0].hue) : -1;
            out.pcDots = document.querySelectorAll('#pcStripM .pc-dot').length;
            // 点颜色面板的参数滑杆应被点亮（samples 非空）
            const pcSlider = document.querySelector('[data-pc="dh"]');
            out.pcEnabled = !!(pcSlider && !pcSlider.disabled);
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);

    check(!r.err, '脚本无异常', r.err);
    check(r.api, 'QfsPalette 已加载');
    check((r.schemes || []).length === 4, '四种配色方案', JSON.stringify(r.schemes));
    check(r.valid, '所有样本字段合法（色相/饱和/明度/范围）', JSON.stringify(r.counts));
    check(r.hueStable, '同色深浅保持主色色相');
    check(r.hasOpposite, '柔和互补含对面色');
    check(r.hasTab, '调色页有「主题色板」入口');
    check(r.paneShown, '点开主题色板显示对应面板');
    check(r.schemeChips === 4, '方案 chips 渲染', String(r.schemeChips));
    check(r.hueOut === '320°', '色相滑杆数值回显', r.hueOut);
    check(r.previewDots === 5, '同色深浅预览 5 个圆点', String(r.previewDots));
    check(r.activeScheme === 'complement', '切换方案高亮', r.activeScheme);
    check(r.previewDots2 === 4, '互补方案预览 4 个圆点', String(r.previewDots2));
    check(r.samples === 4, '应用后写入 grade.samples', String(r.samples));
    check(Math.abs(r.sampleHue - 320) <= 1 || Math.abs(r.sampleHue - 140) <= 1,
        '写入样本色相来自主色或其对侧', String(r.sampleHue));
    check(r.pcDots === 4, '点颜色圆点条同步重建', String(r.pcDots));
    check(r.pcEnabled, '点颜色参数滑杆解除禁用');

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
