'use strict';
// 手机版「签名库」专项。用法：node tools/run-electron.js tools/test-mobile-sign-lib.js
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
    // 隔离：本用例会写 qfm_signatures / qfm_user_signature，跑完还原
    const saved = await exec("JSON.stringify({lib:localStorage.getItem('qfm_signatures'),sig:localStorage.getItem('qfm_user_signature')})");
    await exec("localStorage.removeItem('qfm_signatures'); localStorage.removeItem('qfm_user_signature')");

    const r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        const modal = () => document.getElementById('styleModal');
        const modalText = () => (modal() || {}).textContent || '';
        const act = (i) => { const b = document.querySelector('#styleModal [data-modal-act="' + i + '"]'); if (b) b.click(); };
        try {
            const c = document.createElement('canvas'); c.width = 400; c.height = 300;
            const g = c.getContext('2d'); g.fillStyle = '#789'; g.fillRect(0, 0, 400, 300);
            c.naturalWidth = 400; c.naturalHeight = 300; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 'g.jpg', w: 400, h: 300, grade: null }];
            document.getElementById('btnPick').click();
            await wait(380);
            document.querySelector('#tabbar [data-page="mine"]').click();
            await wait(200);

            // 1) 入口存在，初始为空
            out.row = !!document.getElementById('mineSignRow');
            out.sum0 = (document.getElementById('mineSignSum') || {}).textContent || '';
            document.getElementById('mineSignRow').click();
            await wait(160);
            out.modalTitle = /签名库/.test(modalText()) ? '签名库' : '';
            out.hasInput = !!document.getElementById('signNewText');
            out.emptyNote = /还没有签名/.test(modalText());

            // 2) 存一条
            document.getElementById('signNewText').value = '© 2026 测试';
            const fontSel = document.getElementById('signNewFont');
            fontSel.value = 'Georgia, serif';
            fontSel.dispatchEvent(new Event('change', { bubbles: true }));
            act(1);
            await wait(260);
            out.reopened = !!modal();
            out.itemText = (document.querySelector('.sign-lib-text') || {}).textContent || '';
            out.itemFont = (document.querySelector('.sign-lib-text') || {}).style.fontFamily || '';
            out.sum1 = (document.getElementById('mineSignSum') || {}).textContent || '';
            out.stored = JSON.parse(localStorage.getItem('qfm_signatures') || '[]');

            // 3) 套用：写进模板 + 字体
            const use = document.querySelector('[data-sign-use="0"]');
            if (use) use.click();
            await wait(240);
            out.modalClosed = !modal();
            out.tplSig = window.App.template && window.App.template.userSignature;
            out.tplFont = window.App.template && window.App.template.signFont;
            out.pref = localStorage.getItem('qfm_user_signature');

            // 4) 再开：条目高亮当前署名，删除后清空
            document.getElementById('mineSignRow').click();
            await wait(160);
            out.activeItem = !!document.querySelector('.sign-lib-item.active');
            const del = document.querySelector('[data-sign-del="0"]');
            if (del) del.click();
            await wait(240);
            out.afterDel = JSON.parse(localStorage.getItem('qfm_signatures') || '[]').length;
            out.sum2 = (document.getElementById('mineSignSum') || {}).textContent || '';
            out.emptyAgain = /还没有签名/.test(modalText());
            const close = document.querySelector('#styleModal [data-modal-act="0"]');
            if (close) close.click();
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);

    check(!r.err, '脚本无异常', r.err);
    check(r.row, '我的页有「签名库」入口');
    check(r.sum0 === '未添加', '初始摘要为未添加', r.sum0);
    check(r.hasInput && r.modalTitle === '签名库', '弹层可打开且有输入框', r.modalTitle);
    check(r.emptyNote, '空库有引导文案');
    check(r.reopened && r.itemText === '© 2026 测试', '存入库后列表出现新条目', r.itemText);
    check(/Georgia/.test(r.itemFont), '条目按所选字体预览', r.itemFont);
    check(r.sum1 === '1 条', '摘要更新为 1 条', r.sum1);
    check(Array.isArray(r.stored) && r.stored.length === 1 && r.stored[0].font === 'Georgia, serif',
        'localStorage 结构正确', JSON.stringify(r.stored));
    check(r.modalClosed, '套用后弹层关闭');
    check(r.tplSig === '© 2026 测试', '署名写入当前风格', String(r.tplSig));
    check(r.tplFont === 'Georgia, serif', '字体一并套用', String(r.tplFont));
    check(r.pref === '© 2026 测试', '署名同步到本机偏好', String(r.pref));
    check(r.activeItem, '当前署名在库中高亮');
    check(r.afterDel === 0 && r.sum2 === '未添加', '删除后库清空', `left=${r.afterDel} sum=${r.sum2}`);
    check(r.emptyAgain, '删除后回到空库引导');

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    // 还原隔离
    try {
        const s = JSON.parse(saved || '{}');
        await exec(`(() => {
            const s = ${JSON.stringify(saved)};
            const o = JSON.parse(s || '{}');
            if (o.lib == null) localStorage.removeItem('qfm_signatures'); else localStorage.setItem('qfm_signatures', o.lib);
            if (o.sig == null) localStorage.removeItem('qfm_user_signature'); else localStorage.setItem('qfm_user_signature', o.sig);
        })()`);
    } catch (_) {}
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
