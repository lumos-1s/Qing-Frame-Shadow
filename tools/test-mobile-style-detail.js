'use strict';
// 手机版「复制预设 / 风格详情」专项。用法：node tools/run-electron.js tools/test-mobile-style-detail.js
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
    const savedStyles = await exec("localStorage.getItem('qfm_styles')");

    const r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        const modal = () => document.getElementById('styleModal');
        const modalText = () => (modal() || {}).textContent || '';
        const close = () => { const b = document.querySelector('#styleModal .act-btn'); if (b) b.click(); };
        try {
            const c = document.createElement('canvas'); c.width = 400; c.height = 300;
            const g = c.getContext('2d'); g.fillStyle = '#789'; g.fillRect(0, 0, 400, 300);
            c.naturalWidth = 400; c.naturalHeight = 300; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 's.jpg', w: 400, h: 300, grade: null }];
            document.getElementById('btnPick').click();
            await wait(360);
            document.querySelector('[data-tab="style"]').click();
            await wait(200);

            // 1) 详情：点 ⓘ 出参数摘要，再点「套用」生效
            out.detailBtns = document.querySelectorAll('[data-detail-preset]').length;
            const d0 = document.querySelector('[data-detail-preset="0"]');
            if (d0) d0.click();
            await wait(160);
            out.detailOpen = !!modal();
            out.detailText = modalText().slice(0, 300);
            const apply = Array.from(document.querySelectorAll('#styleModal .act-btn'))
                .find(b => /套用/.test(b.textContent));
            out.hasApply = !!apply;
            if (apply) apply.click();
            await wait(220);
            out.applied = (window.App.template.templateName || '');

            // 2) 存一个自建风格，再复制
            document.getElementById('btnSaveStyle').click();
            await wait(140);
            const inp = document.getElementById('styleNameInput')
                || document.querySelector('#styleModal input');
            if (inp) { inp.value = '测试风格'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
            const save = Array.from(document.querySelectorAll('#styleModal .act-btn'))
                .find(b => /保存|确定/.test(b.textContent));
            if (save) save.click();
            await wait(220);
            const before = JSON.parse(localStorage.getItem('qfm_styles') || '[]').map(x => x.name);
            out.before = before;

            // 长按我的风格卡打开管理，点「复制」
            const mine = document.querySelector('[data-my-style="0"]');
            if (mine) {
                mine.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
                await wait(720);
                mine.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
                await wait(120);
            }
            out.manageOpen = !!modal();
            const dup = Array.from(document.querySelectorAll('#styleModal .act-btn'))
                .find(b => b.textContent.trim() === '复制');
            out.hasDup = !!dup;
            if (dup) dup.click();
            await wait(220);
            const after = JSON.parse(localStorage.getItem('qfm_styles') || '[]').map(x => x.name);
            out.after = after;
            out.originalKept = after.includes('测试风格');
            out.copyName = after.find(n => /副本/.test(n)) || '';
            return out;
        } catch (e) { out.err = String(e && e.stack || e); return out; }
    })()`);
    check(!r.err, '脚本无异常', r.err);
    if (r.err) { console.log(r.err); win.destroy(); app.exit(1); return; }

    check(r.detailBtns > 0, '每张预设卡都有详情入口', String(r.detailBtns));
    check(r.detailOpen && /边距|圆角|相框/.test(r.detailText), '详情弹层展示参数摘要', r.detailText.slice(0, 120));
    check(r.hasApply && r.applied, '详情里可直接套用', r.applied);
    check(r.before.includes('测试风格'), '自建风格已保存', String(r.before));
    check(r.manageOpen && r.hasDup, '长按管理里有复制按钮', `open=${r.manageOpen} dup=${r.hasDup}`);
    check(r.after.length === r.before.length + 1 && r.originalKept && /副本/.test(r.copyName),
        '复制生成副本且原风格保留', JSON.stringify(r.after));

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    await exec(`(() => { const v = ${JSON.stringify(savedStyles)};
        if (v === null) localStorage.removeItem('qfm_styles'); else localStorage.setItem('qfm_styles', v); })()`);
    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
