// 给「正在准备拼图…」提示截一张图，确认位置/对比度/动画态在真实窗口里能看清。
//   node tools/run-electron.js tools/shot-puzzle-hint.js [dark]
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'shot-puzzle-hint.png');
const TMP_UD = path.join(os.tmpdir(), 'qfs-shot-hint-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });
protocol.registerSchemesAsPrivileged([{ scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons', 'list-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);

const DARK = process.argv.includes('dark');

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
        webPreferences: { contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    for (let i = 0; i < 120; i++) {
        if (await win.webContents.executeJavaScript('!!(window.App && window.App.dom && window.__renderPuzzle)')) break;
        await new Promise(r => setTimeout(r, 250));
    }
    // 启动默认停在预设墙欢迎页，先进工作台才看得到画布
    await win.webContents.executeJavaScript(`(() => {
      const A = window.App;
      if (A.closePresetWall) A.closePresetWall(true);
      document.body.classList.add('editing');
      document.body.classList.remove('wall-open');
      const ov = document.getElementById('presetWall');
      if (ov) ov.hidden = true;
      const intro = document.getElementById('introModal');
      if (intro) intro.style.display = 'none';   // 首次启动的三步上手浮层会盖住画布
      return document.body.className;
    })()`);
    await new Promise(r => setTimeout(r, 300));
    if (DARK) {
        await win.webContents.executeJavaScript(`document.documentElement.classList.add('dark'); true;`);
    }
    // 造 24 张 2000px 图，铺成照片墙，然后点进拼图页签 —— 预热会立刻起来
    await win.webContents.executeJavaScript(`(async () => {
      const A = window.App;
      const made = [];
      for (let i = 0; i < 24; i++) {
        const c = document.createElement('canvas'); c.width = 2000; c.height = 1500;
        const g = c.getContext('2d');
        g.fillStyle = 'hsl(' + (i * 29) % 360 + ',52%,46%)'; g.fillRect(0, 0, 2000, 1500);
        g.fillStyle = 'rgba(255,255,255,.3)';
        for (let k = 0; k < 12; k++) g.fillRect((k * 137) % 2000, (k * 211) % 1500, 70, 70);
        const el = new Image();
        await new Promise(r => { el.onload = r; el.onerror = r; el.src = c.toDataURL('image/jpeg', .9); });
        made.push({ el, name: 'p' + i + '.jpg', path: 'qflocal://x/?p=' + i, w: 2000, h: 1500, exif: {}, customSettings: null });
      }
      A.images = made; A.currentIdx = 0; A.image = made[0]; A.selectedIdx = []; A.batchSel = [];
      A.template = A.defaultTemplate();
      A.setTpl(made[0], A.template);
      A.switchTab('canvas');
      const pk = A.template.puzzle;
      pk.enabled = 1; pk.layout = 'flow'; pk.layoutType = 12;
      pk.flowCount = 24; pk.flowCols = 6; pk.flowMinPhotos = 12;
      pk.flowYear = A.defaultFlowYear ? A.defaultFlowYear() : pk.flowYear;
      if (A.rebuildFlowRects) A.rebuildFlowRects(pk);
      pk.slots = {};
      for (let i = 0; i < 24; i++) pk.slots[i] = { imageIndex: i };
      A.refreshPuzzleUI();
      A.switchTab('puzzle');   // 触发预热 + 提示
      return true;
    })()`);
    // 预热对 24 张图可能几百毫秒就完，等不到稳定显示态；这里再挂一条长提示，
    // 专门看它的视觉呈现（位置/对比度/动画态）。
    await win.webContents.executeJavaScript(`(() => {
      window.__hintEnd = window.App.puzzleBusyHint('正在准备照片墙 · 24 格…', { delay: 0, minShow: 6000 });
      return true;
    })()`);
    // 提示有 140ms 延迟 + 180ms 淡入，350ms 后正好是稳定显示态
    await new Promise(r => setTimeout(r, 360));
    // 有些浮层是延迟弹出的，截图前再压一次
    await win.webContents.executeJavaScript(`(() => {
      document.querySelectorAll('.modal-overlay').forEach(m => { m.style.display = 'none'; });
      const w = document.getElementById('presetWall');
      if (w) w.hidden = true;
      return document.querySelectorAll('.modal-overlay').length;
    })()`);
    const diag = await win.webContents.executeJavaScript(`(() => {
      const p = window.App.dom.importProgress;
      const cs = p ? getComputedStyle(p) : null;
      const r = p ? p.getBoundingClientRect() : null;
      const intro = document.getElementById('introModal');
      return JSON.stringify({
        display: cs ? cs.display : 'none',
        opacity: cs ? cs.opacity : '',
        zIndex: cs ? cs.zIndex : '',
        cls: p ? p.className : '',
        text: window.App.dom.importProgressText ? window.App.dom.importProgressText.textContent : '',
        rect: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null,
        introDisplay: intro ? getComputedStyle(intro).display : '(无)',
        warm: window.App._puzzleWarming
      });
    })()`);
    console.log('提示状态: ' + diag);
    const img = await win.webContents.capturePage();
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, img.toPNG());
    console.log('截图: ' + OUT);
    app.exit(0);
});
