// 个性签名：默认值（清框影 / 资料名）、跨会话记忆、最多 3 个的签名库。
// 用法: node tools/run-electron.js tools/test-signature.js
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.join(__dirname, '..');
// 签名记忆/签名库写在 localStorage；真实用户数据一律隔离，避免测试污染用户签名。
const TMP_UD = path.join(os.tmpdir(), 'qfs-test-signature-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });

const failures = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) failures.push(label + (extra ? ': ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons',
    'list-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
for (const c of ['save-prefs', 'save-user', 'logout-user', 'save-template', 'delete-template',
    'rename-template', 'export-template', 'export-qfs', 'copy-text', 'save-diagnostics',
    'check-for-updates', 'quit-and-install', 'open-external', 'open-data-dir', 'save-image-base64',
    'save-images-batch', 'load-acr-tables', 'load-acr-shadows']) ipcMain.handle(c, () => ({ ok: true }));
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs',
    'load-template', 'read-exif']) ipcMain.handle(c, () => ({ canceled: true }));
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: 1280, height: 900, show: false,
        webPreferences: {
            preload: path.join(ROOT, 'tools', 'preload-measure.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true,
            backgroundThrottling: false
        }
    });
    win.webContents.on('console-message', (_e, l, m) => {
        const s = String(m);
        if (l >= 2 && !/willReadFrequently/.test(s)) console.log('  [renderer] ' + s.slice(0, 200));
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = (x) => win.webContents.executeJavaScript(x);
    for (let i = 0; i < 120; i++) {
        if (await exec('!!(window.App && App.defaultSignatureText && App.signatureLibrary)')) break;
        await sleep(200);
    }

    const out = await exec(`(() => {
        const A = window.App;
        const res = [];
        const add = (ok, label, got) => res.push({ ok: !!ok, label, got: String(got) });
        const inp = document.getElementById('inpSignature');
        const setSig = (v) => {
            inp.value = v;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const btnSave = document.getElementById('btnSaveSignature');
        const lib = () => A.signatureLibrary();
        const chipByText = (text) => [...document.querySelectorAll('#sigLibraryList .sig-chip')]
            .find(c => (c.querySelector('.sig-chip-text') || {}).textContent === text);

        // 干净起点
        localStorage.removeItem(A.SIG_MEMORY_KEY);
        localStorage.removeItem(A.SIG_LIBRARY_KEY);
        A.user = null;

        // ① 没有资料、没有记忆：默认清框影
        let t = A.defaultTemplate();
        add(t.userSignature === '清框影', '无资料时默认清框影', t.userSignature);
        t = { userSignature: '', photoFrameStyle: 'NONE' };
        A.fillDefaultSignature(t);
        add(t.userSignature === '清框影', '空签名也补清框影', t.userSignature);

        // ② 有资料：默认资料显示名（昵称/用户名）
        A.user = { username: 'alice', nickname: 'Alice' };
        add(A.defaultSignatureText() === 'Alice', '有资料时默认昵称', A.defaultSignatureText());
        t = A.defaultTemplate();
        add(t.userSignature === 'Alice', '默认模板使用资料名', t.userSignature);
        t = { userSignature: '', photoFrameStyle: 'NONE' };
        A.fillDefaultSignature(t);
        add(t.userSignature === 'Alice', '空签名补资料名', t.userSignature);

        // ③ 资料改名：自动默认值跟着换，用户自己写过的签名不动
        A.template = { userSignature: 'Alice', photoFrameStyle: 'NONE' };
        A.user = { username: 'bob', nickname: 'Bob' };
        A.applySignatureDefault('Alice');
        add(A.template.userSignature === 'Bob', '资料改名后自动签名跟着换', A.template.userSignature);

        // ④ 用户输入 -> 记忆，优先级高于资料名
        A.template = A.defaultTemplate();
        setSig('MySignature');
        add(A.signatureMemory() === 'MySignature', '输入后记住签名', A.signatureMemory());
        add(A.defaultSignatureText() === 'MySignature', '记忆优先于资料名', A.defaultSignatureText());
        t = { userSignature: '', photoFrameStyle: 'NONE' };
        A.fillDefaultSignature(t);
        add(t.userSignature === 'MySignature', '新模板默认使用记忆签名', t.userSignature);
        A.user = { username: 'carol', nickname: 'Carol' };
        A.applySignatureDefault('Bob');
        add(A.template.userSignature === 'MySignature', '有记忆时改名不覆盖签名', A.template.userSignature);

        // ⑤ 签名库：最多 3 个、去重、可删除、点击套用
        setSig('Alpha');
        btnSave.click();
        setSig('Beta');
        btnSave.click();
        setSig('Gamma');
        btnSave.click();
        add(JSON.stringify(lib()) === '["Gamma","Beta","Alpha"]', '按最近使用保存 3 个签名',
            JSON.stringify(lib()));
        setSig('Delta');
        btnSave.click();
        add(lib().length === 3 && lib().indexOf('Delta') < 0, '第 4 个不保存', JSON.stringify(lib()));
        add(/最多保存 3 个/.test(A.statusMsg), '第 4 个给出上限提示', A.statusMsg);
        setSig('Beta');
        btnSave.click();
        add(lib().length === 3, '重复签名不新增', JSON.stringify(lib()));

        const beta = chipByText('Beta');
        const betaX = beta && beta.querySelector('.sig-chip-x');
        if (betaX) betaX.click();
        add(JSON.stringify(lib()) === '["Gamma","Alpha"]', '× 删除指定签名', JSON.stringify(lib()));

        const gamma = chipByText('Gamma');
        if (gamma) gamma.click();
        add(A.template.userSignature === 'Gamma' && inp.value === 'Gamma' && A.signatureMemory() === 'Gamma',
            '点签名库套用并记住', A.template.userSignature + '/' + A.signatureMemory());

        // ⑥ 票券风格的「默认不带签名」不能被补出来
        A.template = { userSignature: '', photoFrameStyle: 'TICKET_VINTAGE' };
        A.fillDefaultSignature(A.template);
        add(A.template.userSignature === '', '票券风格不强行补签名', A.template.userSignature || '(空)');

        // ⑦ 签名库放在「个性签名」行内，随该行显隐（不新增面板行 id）
        A.template = { userSignature: 'Gamma', photoFrameStyle: 'SIGNATURE' };
        A.updatePersonalVisibility();
        const row = document.getElementById('rowSignText');
        const libBox = document.getElementById('sigLibraryList');
        const inRow = !!(row && libBox && row.contains(libBox));
        const shown = row && row.style.display !== 'none';
        A.template.photoFrameStyle = 'NONE';
        A.updatePersonalVisibility();
        const hidden = row && row.style.display === 'none';
        add(inRow && shown && hidden, '签名库在个性签名行内并随行显隐',
            row ? row.style.display + '/' + inRow : '无行');

        return res;
    })()`);

    console.log('个性签名默认 / 记忆 / 签名库');
    console.log('─'.repeat(72));
    for (const c of out) check(c.ok, c.label, c.got);
    console.log('─'.repeat(72));
    if (failures.length) {
        console.log(`失败 ${failures.length} 项：${failures.join(' / ')}`);
        app.exit(1);
    } else {
        console.log('✓ 个性签名全部通过');
        app.exit(0);
    }
});
