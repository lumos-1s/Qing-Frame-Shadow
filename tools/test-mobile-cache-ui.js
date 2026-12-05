'use strict';
// 手机版「存储与缓存 / 更新文案」专项。用法：node tools/run-electron.js tools/test-mobile-cache-ui.js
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
        const modal = () => document.getElementById('styleModal');
        const modalText = () => (modal() || {}).textContent || '';
        const act = (i) => { const b = document.querySelector('#styleModal [data-modal-act="' + i + '"]'); if (b) b.click(); };
        const orig = {
            platform: window.qfsNative.platform,
            list: window.qfsNative.listCacheFiles,
            clear: window.qfsNative.clearCacheDir
        };
        try {
            // 1) Web：没有本机缓存目录
            document.querySelector('#tabbar [data-page="mine"]').click();
            await wait(220);
            out.row = !!document.getElementById('mineCacheRow');
            out.sumWeb = (document.getElementById('mineCacheSum') || {}).textContent || '';
            document.getElementById('mineCacheRow').click();
            await wait(160);
            out.webText = /浏览器版没有本机缓存目录/.test(modalText());
            out.webHasClear = !!document.querySelector('#styleModal [data-modal-act="1"]');
            act(0);
            await wait(120);

            // 2) 原生：两个临时文件，共 1 KB；清理后提示条数
            let cleared = 0;
            window.qfsNative.platform = () => 'android';
            window.qfsNative.listCacheFiles = async () => ([
                { name: 'a.jpg', size: 512 }, { name: 'b.jpg', size: 512 }
            ]);
            window.qfsNative.clearCacheDir = async () => { cleared = 2; return 2; };
            document.getElementById('mineCacheRow').click();
            await wait(200);
            out.nativeText = modalText();
            out.hasCount = /2 个/.test(out.nativeText) && /1 KB/.test(out.nativeText);
            act(1);
            await wait(260);
            out.cleared = cleared;
            out.toast = (document.getElementById('toast') || {}).textContent || '';
            out.modalClosed = !modal();

            // 3) 没有可清理项时的文案
            window.qfsNative.listCacheFiles = async () => [];
            document.getElementById('mineCacheRow').click();
            await wait(200);
            out.emptyText = /目前没有可清理的缓存/.test(modalText());
            act(0);
        } catch (e) { out.err = String((e && e.stack) || e); }
        finally {
            window.qfsNative.platform = orig.platform;
            window.qfsNative.listCacheFiles = orig.list;
            window.qfsNative.clearCacheDir = orig.clear;
        }
        return out;
    })()`);

    check(!r.err, '脚本无异常', r.err);
    check(r.row, '我的页有「存储与缓存」入口');
    check(r.sumWeb === '无本机缓存', 'Web 平台摘要正确', r.sumWeb);
    check(r.webText, 'Web 平台说明不产生临时文件');
    check(!r.webHasClear, 'Web 平台不显示清理按钮');
    check(r.hasCount, '原生显示文件数与体积', (r.nativeText || '').slice(0, 80));
    check(r.cleared === 2, '清理调用到底层');
    check(/已清理 2 个缓存文件/.test(r.toast), '清理后提示条数', r.toast);
    check(r.modalClosed, '清理后弹层关闭');
    check(r.emptyText, '空缓存有对应文案');

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
