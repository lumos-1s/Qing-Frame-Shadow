// 窗口可见性对 canvas.toBlob 的影响：show=false 时合成提交被节流，toBlob 会等很久。
// node tools/run-electron.js tools/probe-visible-blob.js
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.resolve(__dirname, '..');
const TMP_UD = path.join(os.tmpdir(), 'qfs-probe-vis-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });
protocol.registerSchemesAsPrivileged([{ scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons', 'list-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);

const CODE = `(async () => {
  const T = () => performance.now();
  const log = [];
  const enc = async (w, h, tag) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    const grd = g.createLinearGradient(0, 0, w, h);
    grd.addColorStop(0, '#c83228'); grd.addColorStop(1, '#2b58b8');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    const t1 = T();
    await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
    log.push([tag, Math.round(T() - t1) + 'ms']);
  };
  await enc(2600, 1950, '2600 首次');
  await enc(2600, 1950, '2600 二次');
  await enc(400, 300, '400');
  return JSON.stringify(log);
})()`;

app.whenReady().then(async () => {
    protocol.handle('qflocal', (req) => {
        try {
            const u = new URL(req.url); const p = u.searchParams.get('p');
            if (!p || !fs.existsSync(p)) return new Response('NF', { status: 404 });
            return net.fetch(pathToFileURL(p).href);
        } catch (e) { return new Response('NF', { status: 404 }); }
    });

    for (const show of [true, false]) {
        const win = new BrowserWindow({
            width: 1400, height: 900, show,
            webPreferences: { preload: path.join(__dirname, 'preload-export-probe.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false }
        });
        try {
            await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
            for (let i = 0; i < 120; i++) {
                if (await win.webContents.executeJavaScript('!!(window.App && window.App.dom)')) break;
                await new Promise(r => setTimeout(r, 250));
            }
            await new Promise(r => setTimeout(r, 3000));
            const out = await win.webContents.executeJavaScript(CODE);
            const vis = await win.webContents.executeJavaScript('document.visibilityState');
            console.log('show=' + show + ' visibility=' + vis + ' → ' + out);
        } catch (e) {
            console.log('show=' + show + ' 失败: ' + e.message);
        }
        win.destroy();
        await new Promise(r => setTimeout(r, 500));
    }
    app.exit(0);
});
