// 拼图「无反馈窗口」探针：量出用户点下按钮到画面真正更新之间的空窗有多长。
// 只测量，不断言。
//   node tools/run-electron.js tools/probe-puzzle-lag.js [格数] [源图长边]
// 默认 72 格 / 2600px（年度照片墙满格，最重场景）。
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.resolve(__dirname, '..');
const TMP_UD = path.join(os.tmpdir(), 'qfs-probe-pzlag-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });
protocol.registerSchemesAsPrivileged([{ scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons', 'list-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);

const args = process.argv.slice(2).filter(a => /^\d+$/.test(a));
const N = +(args[0] || 72);
const SRC = +(args[1] || 2600);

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
    const out = await win.webContents.executeJavaScript(`(async () => {
      const A = window.App;
      const T = () => performance.now();
      const res = { N: ${N}, SRC: ${SRC}, cases: [], longtasks: [] };

      // 长任务：>50ms 的同步块。这才是"界面不动"的直接证据。
      try {
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) res.longtasks.push({ at: Math.round(e.startTime), ms: Math.round(e.duration) });
        }).observe({ entryTypes: ['longtask'] });
      } catch (_) {}

      // 造 N 张真实 <img>（走 data URL 解码，和真实照片同一条路径）
      const made = [];
      for (let i = 0; i < ${N}; i++) {
        const c = document.createElement('canvas');
        c.width = ${SRC}; c.height = Math.round(${SRC} * 1950 / 2600);
        const g = c.getContext('2d');
        const h = (i * 37) % 360;
        g.fillStyle = 'hsl(' + h + ',55%,45%)'; g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = 'rgba(255,255,255,.35)';
        for (let k = 0; k < 24; k++) g.fillRect((k * 97) % c.width, (k * 211) % c.height, 60, 60);
        const el = new Image();
        await new Promise(r => { el.onload = r; el.onerror = r; el.src = c.toDataURL('image/jpeg', 0.9); });
        made.push({ el, name: 'p' + i + '.jpg', path: 'qflocal://x/?p=' + i,
          w: c.width, h: c.height, exif: {}, customSettings: null });
      }
      A.images = made; A.currentIdx = 0; A.image = made[0];
      A.selectedIdx = []; A.batchSel = [];
      A.template = A.defaultTemplate();
      A.setTpl(made[0], A.template);
      // 先停在画布页签（模拟"用户本来在调色/画布页"）
      A.switchTab('canvas');
      A.renderPreview();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise(r => setTimeout(r, 1200));

      // 计数器：真正画进 canvas 的帧数（用 renderPreview 包一层）
      let frames = 0;
      const origRender = A.renderPreview.bind(A);
      A.renderPreview = function () { frames++; return origRender(); };

      // 测量工具：调用一个动作，然后等到"画面真的更新"（帧数增加且队列排空）
      const busyVisible = () => {
        const p = A.dom.importProgress;
        if (!p) return false;
        const cs = getComputedStyle(p);
        return cs.display !== 'none' && +cs.opacity > 0.05;
      };
      const settle = async (label, act, expectFrames) => {
        frames = 0;
        let busySeen = false;
        let hintText = '';
        const t0 = T();
        const ret = await act();
        const actMs = T() - t0;
        // 等到帧数达标或 8 秒超时；期间每帧采样提示是否可见
        const t1 = T();
        while (frames < (expectFrames || 1) && T() - t1 < 8000) {
          await new Promise(r => requestAnimationFrame(r));
          if (busyVisible()) {
            busySeen = true;
            const t = A.dom.importProgressText ? A.dom.importProgressText.textContent : '';
            if (t && t !== hintText) hintText = t;   // 记最后一个文案：前几帧可能是上一操作的残留
          }
        }
        res.cases.push({
          label,
          window: [Math.round(t0), Math.round(T())],
          actMs: Math.round(actMs),
          toFirstFrame: Math.round(T() - t0),
          frames,
          diag: 'dirty=' + A._renderDirty + ' warm=' + A._puzzleWarming + ' raf=' + !!A._renderRaf,
          status: A.statusMsg || '',
          busySeen: busySeen ? 'yes' : 'no',
          hintText
        });
        await new Promise(r => setTimeout(r, 400));
      };

      // 先把模板置成 72 格照片墙并停在画布页签 —— 这才是「恢复上次会话后
      // 再点拼图页签」的真实起点：模板里已经是满格照片墙，代理缓存是空的。
      {
        // 注意：switchTab 离开拼图页签会顺手关掉拼图开关（产品行为），
        // 所以"停在画布页签但模板里存着启用的照片墙"要手动还原一次，
        // 否则测出来的永远是单图。
        A.switchTab('canvas');
        const pk = A.template.puzzle;
        pk.enabled = 1; pk.layout = 'flow'; pk.layoutType = 12; pk.gap = 1;
        pk.flowCount = ${N}; pk.flowCols = 10; pk.flowMinPhotos = 20;
        pk.flowYear = A.defaultFlowYear ? A.defaultFlowYear() : pk.flowYear;
        if (A.rebuildFlowRects) A.rebuildFlowRects(pk);
        pk.slots = {};
        for (let i = 0; i < ${N}; i++) pk.slots[i] = { imageIndex: i % made.length };
        A.refreshPuzzleUI();
        A.renderPreview();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      }

      // ① 切到拼图页签（72 格年度照片墙：这是最重的一下）
      await settle('switchTab(puzzle) 首次进入 72 格', async () => { A.switchTab('puzzle'); }, 1);

      // ② 点「铺满」（rePuzzleFill）：会把全部格子重写并重排
      await settle('rePuzzleFill 铺满', async () => { A.rePuzzleFill(); }, 1);

      // ③ 切换版式到 9 宫格（代理档位要重算，缓存不命中）
      res.labels = [];
      res.labels.push('切前 ' + A.puzzleWarmLabel());
      await settle('切换版式 grid9', async () => {
        A.setPuzzleLayout(A.layoutTypeOf('grid9'));
        res.labels.push('切后 ' + A.puzzleWarmLabel() + ' layout=' + (A.template.puzzle.layout));
      }, 1);

      // ④ 切回照片墙
      await settle('切回 flow 照片墙', async () => {
        A.setPuzzleLayout(A.layoutTypeOf('flow'));
      }, 1);

      // ⑤ 年度重排
      await settle('年度照片墙重排', async () => { A.reflowWall(); }, 1);
      res.afterReflow = {
        status: A.statusMsg,
        layout: A.template.puzzle.layout,
        enabled: A.template.puzzle.enabled,
        dirty: A._renderDirty, warm: A._puzzleWarming, raf: !!A._renderRaf,
        slots: Object.keys(A.template.puzzle.slots || {}).length
      };

      return JSON.stringify(res);
    })()`).catch(e => JSON.stringify({ error: String(e && e.message || e) }));
    const r = JSON.parse(out);
    if (r.error) { console.log('ERROR ' + r.error); app.exit(1); return; }
    console.log(`拼图无反馈窗口探针   ${r.N} 格 / 源图 ${r.SRC}px`);
    console.log('用例                              动作耗时   到首帧   帧数  提示');
    for (const c of r.cases) {
        console.log(
            c.label.padEnd(32, ' ') +
            String(c.actMs).padStart(7) + 'ms' +
            String(c.toFirstFrame).padStart(9) + 'ms' +
            String(c.frames).padStart(6) +
            '   ' + (c.busySeen === 'yes' ? '有' : '无') + '  ' + (c.hintText || '')
        );
    }
    for (const c of r.cases) {
        const hits = r.longtasks.filter(t => t.at >= c.window[0] && t.at <= c.window[1]);
        console.log('  ↳ ' + c.label + ' 期间长任务: ' + (hits.length ? hits.map(t => t.ms + 'ms@+' + (t.at - c.window[0])).join(', ') : '无'));
    }
    if (r.afterReflow) console.log('重排后状态: ' + JSON.stringify(r.afterReflow));
    if (r.labels) console.log('文案: ' + r.labels.join(' | '));
    app.exit(0);
});
