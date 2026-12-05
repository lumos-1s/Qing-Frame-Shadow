// 拼图导出改造前后对比：点「导出拼图」到保存框弹出的时间，以及总耗时。
// node tools/run-electron.js tools/probe-puzzle-export.js
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.resolve(__dirname, '..');
const TMP_UD = path.join(os.tmpdir(), 'qfs-probe-pzexp-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });
protocol.registerSchemesAsPrivileged([{ scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons', 'list-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);

app.whenReady().then(async () => {
    protocol.handle('qflocal', (req) => {
        try {
            const u = new URL(req.url); const p = u.searchParams.get('p');
            if (!p || !fs.existsSync(p)) return new Response('NF', { status: 404 });
            return net.fetch(pathToFileURL(p).href);
        } catch (e) { return new Response('NF', { status: 404 }); }
    });
    const win = new BrowserWindow({
        width: 1400, height: 900, show: true,
        // contextIsolation 关掉才能就地替换 window.qingframe（contextBridge 暴露的属性是只读的，
        // 覆盖会静默失败，测出来永远是"已取消导出"）
        webPreferences: { contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    for (let i = 0; i < 120; i++) {
        if (await win.webContents.executeJavaScript('!!(window.App && window.App.dom && window.__renderPuzzle)')) break;
        await new Promise(r => setTimeout(r, 250));
    }
    const out = await win.webContents.executeJavaScript(`(async () => {
      const A = window.App;
      const T = () => performance.now();
      const log = [];
      // 造 4 张 1600×1200
      const made = [];
      for (let i = 0; i < 4; i++) {
        const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
        const g = c.getContext('2d');
        g.fillStyle = ['#c83228', '#2f8f3a', '#2b58b8', '#d8b62a'][i]; g.fillRect(0, 0, 1600, 1200);
        const el = new Image();
        await new Promise(r => { el.onload = r; el.onerror = r; el.src = c.toDataURL('image/jpeg', 0.9); });
        made.push({ el, name: 'p' + i + '.jpg', path: 'qflocal://x/?p=' + i, w: 1600, h: 1200, exif: {}, customSettings: null });
      }
      A.images = made; A.currentIdx = 0; A.image = made[0]; A.selectedIdx = []; A.batchSel = [];
      A.template = A.defaultTemplate();
      const pk = A.template.puzzle;
      pk.enabled = 1; pk.layout = 'grid4'; pk.layoutType = 6; pk.gap = 40;
      pk.slots = { 0: { imageIndex: 0 }, 1: { imageIndex: 1 }, 2: { imageIndex: 2 }, 3: { imageIndex: 3 } };
      A.setTpl(made[0], A.template);
      A.dom.selFormat.value = 'jpeg';
      A.dom.slExportQuality.value = '92';
      A.renderPreview();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      // 记录「弹出保存位置」的时刻
      let pickAt = 0, writeAt = 0, bytes = 0;
      const t0 = T();
      window.qingframe = Object.assign({}, window.qingframe || {}, {
        pickExportLocation: async () => {
          pickAt = T() - t0;
          return { mode: 'file', filePath: 'C:/probe/pz.jpg', token: 'p' };
        },
        writeExportFiles: async (p) => {
          writeAt = T() - t0;
          bytes = (p.files[0].bytes && p.files[0].bytes.byteLength) || 0;
          return { ok: 1, fail: 0 };
        },
        showItemInFolder: async () => ({ ok: true })
      });
      await A.exportPuzzle();
      const total = T() - t0;

      // 旧路径的代价：4000px 画布上 toDataURL（同步、产 base64）对比 toBlob（异步、产字节）
      {
        A.displayMax = 4000; A.uiDprOverride = 1; A.exportScale = 4000;
        await A._awaitFrameRender(true);
        const cv = A.dom.canvas;
        const a = T(); const b64 = cv.toDataURL('image/jpeg', 0.92).split(',')[1]; const dtDataUrl = T() - a;
        const b = T(); const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.92)); const dtBlob = T() - b;
        delete A.displayMax; delete A.uiDprOverride; delete A.exportScale;
        A.renderPreview();
        log.push({ toDataURL: Math.round(dtDataUrl), toBlob: Math.round(dtBlob),
          b64KB: Math.round(b64.length / 1024), blobKB: Math.round(blob.size / 1024) });
      }
      return JSON.stringify({
        pickAt: Math.round(pickAt), writeAt: Math.round(writeAt),
        total: Math.round(total), bytes, status: A.statusMsg, log
      });
    })()`).catch(e => JSON.stringify({ error: String(e && e.message || e) }));
    const r = JSON.parse(out);
    if (r.error) console.log('ERROR ' + r.error);
    else {
        console.log('点「导出拼图」→ 保存框出现 : ' + r.pickAt + 'ms   ← 用户感知的"点了有没有反应"');
        console.log('                → 写盘开始 : ' + r.writeAt + 'ms');
        console.log('                → 全部完成 : ' + r.total + 'ms');
        console.log('写入字节 ' + (r.bytes / 1024).toFixed(0) + 'KB   状态: ' + r.status);
        const c = (r.log || [])[0];
        if (c) console.log('旧路径 toDataURL ' + c.toDataURL + 'ms / ' + c.b64KB + 'KB base64   vs   新路径 toBlob ' + c.toBlob + 'ms / ' + c.blobKB + 'KB 字节');
    }
    app.exit(0);
});
