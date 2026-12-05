// 截「预设墙」启动页，确认年度照片墙的封面在真实窗口里显示正确。
//   node tools/run-electron.js tools/shot-wall-cover.js [dark]
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', process.argv.includes('all') ? 'shot-wall-all.png' : 'shot-wall-cover.png');
const TMP_UD = path.join(os.tmpdir(), 'qfs-shot-wall-' + process.pid);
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
        if (await win.webContents.executeJavaScript('!!(window.App && window.App.dom)')) break;
        await new Promise(r => setTimeout(r, 250));
    }
    // 关掉首次启动的三步上手浮层，别挡住墙
    await win.webContents.executeJavaScript(`(() => {
      const intro = document.getElementById('introModal');
      if (intro) intro.style.display = 'none';
      try { localStorage.setItem('qfs_intro_done', '1'); } catch (_) {}
      return true;
    })()`);
    if (DARK) await win.webContents.executeJavaScript(`document.documentElement.classList.add('dark'); true;`);

    // 找到年度照片墙那张卡，滚到可见位置
    const diag = await win.webContents.executeJavaScript(`(async () => {
      const A = window.App;
      if (A.openPresetWall) { try { await A.openPresetWall({ silent: true }); } catch (_) {} }
      await new Promise(r => setTimeout(r, 500));
      const tiles = [...document.querySelectorAll('.pw-tile')];
      if (${JSON.stringify(process.argv.includes('all'))}) { return JSON.stringify({ tiles: tiles.length, found: true, mode: 'all' }); }
      const t = tiles.find(el => {
        const n = el.querySelector('.pw-tile-name');
        return n && n.textContent.trim() === '年度照片墙';
      });
      if (!t) return JSON.stringify({ tiles: tiles.length, found: false });
      // 环形模式下同一张卡会被复制填满一圈，看比例容易误判；切到单屏
      const mb = document.querySelector('[data-wall-mode="finite"]');
      if (mb) { mb.click(); await new Promise(r => setTimeout(r, 400)); }
      // 墙是虚拟滚动容器，scrollIntoView 不一定生效；直接用搜索框把它筛成一张卡
      const box = document.getElementById('pwSearch');
      if (box && !${JSON.stringify(process.argv.includes('all'))}) {
        box.value = '年度照片墙';
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 600));
      }
      const img = t.querySelector('.pw-tile-cover img');
      const r = t.getBoundingClientRect();
      return JSON.stringify({
        tiles: tiles.length, found: true,
        src: img ? img.getAttribute('src') : '',
        complete: img ? img.complete : null,
        nat: img ? [img.naturalWidth, img.naturalHeight] : null,
        rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
        custom: t.dataset.customCover || ''
      });
    })()`);
    console.log('墙卡片: ' + diag);
    await new Promise(r => setTimeout(r, 600));
    // capturePage 偶尔会报 "display surface not available"（窗口被遮挡/正在重绘），重试几次
    let img = null;
    for (let i = 0; i < 8; i++) {
        try { img = await win.webContents.capturePage(); if (img && !img.isEmpty()) break; } catch (e) { img = null; }
        win.show(); win.focus();
        await new Promise(r => setTimeout(r, 400));
    }
    if (!img || img.isEmpty()) { console.error('截图失败'); app.exit(1); }
    fs.writeFileSync(OUT, img.toPNG());
    console.log('已写入 ' + OUT);
    app.exit(0);
}).catch((e) => { console.error('ERR ' + (e && e.stack || e)); app.exit(1); });
