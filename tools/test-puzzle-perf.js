// 拼图预览降清回归。
//
// 背景：一帧要铺几十格，每格把 4000px 原图重采样到 200px 目标矩形；软件光栅化下
// 72 格 / 3556×2000 实测 66ms/帧（约 15fps），拖滑块和点格子都明显卡。
// 现在预览走两条降级（都不改导出）：
//   ① 后备缓冲：预览后备长边封顶 1600，手势期再压到 1000
//   ② 源图代理：**所有**源（含 <img>）都建代理，边长按槽位数分档
//      （72 格 256 / 4 格 512），上限 512。
//      曾经以为「<img> 直通最快」，那是被探针骗了：探针只换 8 个源对象，
//      同一个对象被 9 格复用，Chrome 会缓存缩放结果。照片墙是 72 张各不相同的图，
//      原图直绘实测 1566ms/帧。
//      更关键的是 canvas 作为绘制源，每个**不同对象首次**都要拍快照：
//      72 个不同 canvas 一帧 1186ms，而 72 个 ImageBitmap 是 0ms ——
//      所以代理建好后会异步升级成 ImageBitmap（prewarmPuzzleProxies）。
// 这条用例守死四件事，防止以后为了"清楚一点"把性能改回去：
//   A. 三档（预览 / 手势 / 导出）的画布尺寸符合约定
//   B. 三档的拼图几何完全一致 —— 降清只该改清晰度，绝不能改版式
//   C. 每格中心取色与照片本身一致（代理图没有错位/比例画错）
//   D. 代理边长分档与直通规则（纯逻辑，不受机器快慢影响）
//
//   node tools/run-electron.js tools/test-puzzle-perf.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain } = require('electron');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.resolve(__dirname, '..');
const TMP_UD = path.join(os.tmpdir(), 'qfs-test-puzzleperf-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });

const NO_OP = ['save-template', 'load-template', 'delete-template', 'rename-template', 'export-template', 'export-qfs', 'save-user', 'logout-user',
    'read-exif', 'save-image-base64', 'save-images-batch', 'check-for-updates', 'start-update-download', 'quit-and-install', 'write-export-files'];
for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons', 'list-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of NO_OP) ipcMain.handle(c, () => ({ ok: true }));
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'pick-export-location']) ipcMain.handle(c, () => ({ canceled: true }));

const RUN = `(async () => {
  const A = window.App;
  const res = [];
  const add = (ok, label, got) => res.push({ ok: !!ok, label: label, got: String(got) });
  const COLORS = ['#c83228', '#2f8f3a', '#2b58b8', '#d8b62a'];  // 红 绿 蓝 黄
  const NAME = ['红', '绿', '蓝', '黄'];

  try {
    // 造 4 张 1600×1200 纯色图：大于代理阈值 1024，才会真正走 puzzleProxyOf
    const imgs = [];
    for (let i = 0; i < 4; i++) {
      const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
      const g = c.getContext('2d'); g.fillStyle = COLORS[i]; g.fillRect(0, 0, 1600, 1200);
      const el = new Image();
      await new Promise(r => { el.onload = r; el.onerror = r; el.src = c.toDataURL('image/png'); });
      imgs.push({ el, name: 'c' + i + '.png', path: 'test://c' + i + '.png', w: 1600, h: 1200, exif: {}, customSettings: null, grade: null });
    }
    A.images = imgs; A.currentIdx = 0; A.image = imgs[0]; A.selectedIdx = []; A.batchSel = [];
    A.template = A.defaultTemplate();
    const pk = A.template.puzzle;
    pk.enabled = 1; pk.layout = 'grid4'; pk.layoutType = 6; pk.gap = 60;
    pk.slots = { 0: { imageIndex: 0 }, 1: { imageIndex: 1 }, 2: { imageIndex: 2 }, 3: { imageIndex: 3 } };
    A.setTpl(imgs[0], A.template);

    const geomOf = () => JSON.stringify(window.__lastPuzzleGeom || null);
    const sizeOf = () => [A.dom.canvas.width, A.dom.canvas.height];
    const edge = () => Math.max(sizeOf()[0], sizeOf()[1]);

    // 按归一化坐标取色（各档画布尺寸不同，比例坐标才可比）
    const sample = (fx, fy) => {
      const cv = A.dom.canvas, g = cv.getContext('2d');
      const x = Math.max(0, Math.min(cv.width - 1, Math.round(fx * cv.width)));
      const y = Math.max(0, Math.min(cv.height - 1, Math.round(fy * cv.height)));
      const d = g.getImageData(x, y, 1, 1).data;
      return [d[0], d[1], d[2]];
    };
    const nearest = (px) => {
      let best = -1, bd = 1e9;
      for (let i = 0; i < 4; i++) {
        const c = document.createElement('canvas').getContext('2d');
        c.fillStyle = COLORS[i]; c.fillRect(0, 0, 1, 1);
        const v = c.getImageData(0, 0, 1, 1).data;
        const d = Math.abs(v[0] - px[0]) + Math.abs(v[1] - px[1]) + Math.abs(v[2] - px[2]);
        if (d < bd) { bd = d; best = i; }
      }
      return { idx: best, diff: bd };
    };
    // grid4 的四个格中心
    const CELLS = [[0.26, 0.26], [0.74, 0.26], [0.26, 0.74], [0.74, 0.74]];

    // ── 预览档 ──
    A.renderPreview();
    const edgePreview = edge(), geomPreview = geomOf(), sizePreview = sizeOf();
    const colPreview = CELLS.map(([x, y]) => nearest(sample(x, y)));
    add(edgePreview <= 1600, '预览档后备长边 ≤1600（原来是 3556 全量）', sizePreview.join('×'));
    add(colPreview.every((c, i) => c.idx === i && c.diff < 40),
      '预览档四格颜色各自对位（代理图没有错位/比例画错）',
      colPreview.map((c, i) => NAME[c.idx] + '/d' + c.diff).join(' '));

    // ── 手势档 ──
    A.beginGesture();
    A.renderPreview();
    const edgeGesture = edge(), geomGesture = geomOf(), sizeGesture = sizeOf();
    const colGesture = CELLS.map(([x, y]) => nearest(sample(x, y)));
    add(edgeGesture <= 1000, '手势档后备长边 ≤1000（拖滑块时进一步降清）', sizeGesture.join('×'));
    add(geomGesture === geomPreview, '手势档几何与预览档一致（只降清晰度）', geomGesture === geomPreview ? '一致' : '不一致');
    add(colGesture.every((c, i) => c.idx === i),
      '手势档四格颜色仍然对位',
      colGesture.map((c, i) => NAME[c.idx] + '/d' + c.diff).join(' '));
    A.endGesture();
    A.renderPreview();

    // ── 导出档：模拟 exportPuzzle 的三档临时切换 ──
    const prev = { m: A.displayMax, d: A.uiDprOverride, s: A.exportScale };
    A.displayMax = 4000; A.uiDprOverride = 1; A.exportScale = 4000;
    window.__renderPuzzle(A, false, true);
    const edgeExport = edge(), geomExport = geomOf(), sizeExport = sizeOf();
    const colExport = CELLS.map(([x, y]) => nearest(sample(x, y)));
    add(edgeExport === 4000, '导出档长边仍为 4000（降清不碰成品）', sizeExport.join('×'));
    add(geomExport === geomPreview, '导出档几何与预览档一致（版式不受降清影响）', geomExport === geomPreview ? '一致' : '不一致');
    add(colExport.every((c, i) => c.idx === i && c.diff < 20),
      '导出档四格颜色对位且更干净',
      colExport.map((c, i) => NAME[c.idx] + '/d' + c.diff).join(' '));
    if (prev.m === undefined) delete A.displayMax; else A.displayMax = prev.m;
    if (prev.d === undefined) delete A.uiDprOverride; else A.uiDprOverride = prev.d;
    if (prev.s === undefined) delete A.exportScale; else A.exportScale = prev.s;

    // ── 退出拼图后，单图通道不能被这套上限影响 ──
    A.template.puzzle.enabled = 0;
    A.renderPreview();
    const edgeSingle = edge();
    add(edgeSingle > 1600, '退出拼图后单图恢复全量后备（上限只在拼图生效）', sizeOf().join('×'));

    // ── 代理策略（纯逻辑，防「为了更清楚把边长调大」的性能回归）──
    // 72 格必须落到最小档；1024 那档会让首帧从 300ms 跳到 4.4 秒。
    add(window.__puzzleProxyEdgeOf(72) === 256, '72 格代理边长取 256（上限档）', window.__puzzleProxyEdgeOf(72));
    add(window.__puzzleProxyEdgeOf(4) === 512, '4 格代理边长取 512', window.__puzzleProxyEdgeOf(4));
    let maxEdge = 0;
    for (const k of [1, 4, 9, 12, 16, 24, 32, 36, 72, 100]) maxEdge = Math.max(maxEdge, window.__puzzleProxyEdgeOf(k));
    add(maxEdge <= 512, '任何槽位数下代理边长都不超过 512（Skia 高质量下采样拐点）', maxEdge);

    // <img> 源也要建代理：直绘在 72 张不同图时是 1566ms/帧
    const img0 = imgs[0].el;
    const iprox = window.__puzzleProxyOf(img0, 256);
    const iedge = Math.max(iprox.width || 0, iprox.height || 0);
    add(iprox !== img0 && iedge === 256, '<img> 源同样降采样到指定边长（不再直通）',
        iprox === img0 ? '原样返回（错）' : iedge + 'px');

    // canvas 源（调色烘焙/裁切）要建，且长边确实等于所要求的档位
    const csrc = document.createElement('canvas'); csrc.width = 1600; csrc.height = 1200;
    csrc.getContext('2d').fillRect(0, 0, 10, 10);
    const cprox = window.__puzzleProxyOf(csrc, 256);
    const cedge = Math.max(cprox.width || 0, cprox.height || 0);
    add(cprox !== csrc && cedge === 256, 'canvas 源会降采样到指定边长', (cprox === csrc ? '未替换' : cedge + 'px'));
    // 缓存命中：同尺寸同档位只有一份（升级成 ImageBitmap 后返回对象会换，但尺寸不变）
    const cagain = window.__puzzleProxyOf(csrc, 256);
    add(Math.max(cagain.width || 0, cagain.height || 0) === 256, 'canvas 源同档位命中缓存（不重复建）',
        Math.max(cagain.width || 0, cagain.height || 0) + 'px');

    // ── 导出提示：busyRun 必须先把提示画上屏，再执行，并把返回值透传 ──
    let seen = null;
    const got = await A.busyRun('正在导出 4000px 拼图…', () => {
      const el = A.dom.importProgress;
      seen = {
        display: el ? el.style.display : '(无元素)',
        text: A.dom.importProgressText ? A.dom.importProgressText.textContent : '',
        cls: el ? el.className : '',
      };
      return { ok: 42 };
    });
    add(seen && seen.display === 'flex' && /正在导出/.test(seen.text),
      '导出提示在执行前已上屏（display=flex + 文案）',
      seen ? seen.display + ' / ' + seen.text : '未进入回调');
    add(seen && /indeterminate/.test(seen.cls || ''),
      '导出提示走不确定动画（不是钉死的假百分比）',
      seen ? (seen.cls || '(无 class)') : '未进入回调');
    add(got && got.ok === 42, 'busyRun 把回调返回值透传出来', got && got.ok);
    await new Promise(r => setTimeout(r, 320));   // 等淡出，避免干扰后续

    // 异常不能被吞：调用方要能 catch 到
    let caught = '';
    try { await A.busyRun('测试异常', () => { throw new Error('boom'); }); }
    catch (e) { caught = (e && e.message) || String(e); }
    add(caught === 'boom', 'busyRun 不吞回调异常', caught || '(未抛出)');
    await new Promise(r => setTimeout(r, 320));

    // ── 拼图准备提示：换照片进格子 / 换版式时画面会停在旧状态几百毫秒，
    //    没提示用户就以为卡死了。守三件事：短的别闪、长的要出现、出现要说清在准备什么 ──
    {
      const prog = A.dom.importProgress;

      // ① 短操作不闪：delay 内就结束 → 提示根本不出现
      const endShort = A.puzzleBusyHint('短操作', { delay: 120, minShow: 200 });
      endShort();
      await new Promise(r => setTimeout(r, 220));
      add(!prog || prog.style.display === 'none',
        '极短操作不弹提示（避免闪一下）', prog ? prog.style.display || '(空)' : '(无元素)');

      // ② 长操作出现：文案 + 不确定动画
      const endLong = A.puzzleBusyHint('正在准备照片墙 · 72 格…', { delay: 20, minShow: 60 });
      await new Promise(r => setTimeout(r, 90));
      add(!!prog && prog.style.display === 'flex' && prog.classList.contains('indeterminate'),
        '预热超过阈值时提示出现，且走不确定动画', prog ? prog.style.display + ' / ' + prog.className : '(无元素)');
      add(/照片墙/.test(A.dom.importProgressText ? A.dom.importProgressText.textContent : ''),
        '提示文案说明在准备什么', A.dom.importProgressText ? A.dom.importProgressText.textContent : '(空)');

      // ③ 收尾撤干净：不残留 indeterminate，否则下一次导入进度条会一直滚
      endLong();
      await new Promise(r => setTimeout(r, 420));
      add(!prog.classList.contains('indeterminate'), '提示收尾撤掉不确定动画', prog.className || '(空)');

      // ④ 文案带版式与格数（这里是 4 宫格）
      //    前面「退出拼图后单图恢复全量后备」的用例把开关关了，这里恢复回来
      A.template.puzzle.enabled = 1;
      A.template.puzzle.layout = 'grid4';
      A.template.puzzle.layoutType = 6;
      A.template.puzzle.slots = { 0: { imageIndex: 0 }, 1: { imageIndex: 1 }, 2: { imageIndex: 2 }, 3: { imageIndex: 3 } };
      const lbl = A.puzzleWarmLabel();
      add(/宫格/.test(lbl) && /4/.test(lbl), '预热文案含版式与格数', lbl);
    }

    // ⑤ 铺满必须走预热路径：直接 scheduleRender 会在首帧里同步建 72 个 canvas 代理
    //    （实测 1148ms 同步块，界面整段冻住）。预热是异步的，主线程能响应。
    {
      A.rePuzzleFill();
      add(A._puzzleWarming === true, '铺满走预热路径，不再同步建代理', 'warm=' + A._puzzleWarming);
      await new Promise(r => setTimeout(r, 900));
      add(A._puzzleWarming === false, '预热结束后解除渲染等待', 'warm=' + A._puzzleWarming);
    }
  } catch (e) {
    add(false, '探针执行异常', (e && e.message) || String(e));
  }
  return res;
})()`;

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: 1200, height: 800, show: false,
        webPreferences: { contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
    });
    win.webContents.on('console-message', (_e, l, m) => {
        const s = String(m);
        if (l >= 2 && !/willReadFrequently/.test(s)) console.log('  [renderer] ' + s.slice(0, 200));
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));

    for (let i = 0; i < 60; i++) {
        if (await win.webContents.executeJavaScript('!!(window.App && window.App.dom && window.App.dom.canvas && window.__renderPuzzle)')) break;
        await new Promise(r => setTimeout(r, 250));
    }
    await new Promise(r => setTimeout(r, 600));

    const fails = [];
    const line = (ok, label, got) => {
        console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label}`);
        console.log(`       ${got}`);
        if (!ok) fails.push(label);
    };

    console.log('拼图预览降清:预览/手势/导出三档尺寸 + 版式一致 + 取色对位');
    console.log('─'.repeat(90));

    let res = null;
    try {
        res = await win.webContents.executeJavaScript(RUN);
    } catch (e) {
        console.log('  执行异常: ' + (e && e.message));
        fails.push('执行异常');
    }
    if (Array.isArray(res)) for (const r of res) line(r.ok, r.label, r.got);
    else line(false, '页面探针应返回数组', String(res));

    console.log('─'.repeat(90));
    console.log(fails.length ? `✗ ${fails.length} 项未通过: ${fails.join('、')}` : `✓ 全部 ${(res || []).length} 项通过`);
    app.exit(fails.length ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
