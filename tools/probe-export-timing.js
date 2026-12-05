// 导出耗时探针：把 exportImage 的每一段拆开计时，找出真正吃时间的那一步。
// 只做测量，不做断言。
//
//   node tools/run-electron.js tools/probe-export-timing.js "1:0,4:0,16:0"
//   参数 n:size:src:grade:fmt:cs:batch:style（都可省略）
//     n     格数（1=单图，>1 走 flow 照片墙）
//     size  导出长边档位，0=原图尺寸
//     src   源图长边，默认 2600（>32 格默认 1200，免得 72 张 2600 图吃光内存）
//     grade 1=上色后等烘焙完成再导，2=上色后立刻导（走 ensureFullGrade 同步烘焙）
//     fmt   jpeg / png / webp      cs  srgb / p3 / adobergb
//     batch 批量张数（配合 dir 参数走目录模式）   style 位掩码：1 年度数字 2 模糊底 4 圆角投影 8 字幕 16 logo
//
// ⚠️ 窗口必须 show:true。show:false 时 Chromium 把合成提交节流到 1fps 级，
//    toBlob 会凭空多出 4~6 秒（实测 2600px 图 24ms → 4815ms），能把任何导出测成"很慢"。
//    证据见 tools/probe-visible-blob.js。
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.resolve(__dirname, '..');
const TMP_UD = path.join(os.tmpdir(), 'qfs-probe-export-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });

protocol.registerSchemesAsPrivileged([
    { scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

let writeLog = [];
ipcMain.handle('get-prefs', () => ({ exportQuality: 92 }));
ipcMain.handle('save-prefs', () => ({ ok: true }));
const DIR_MODE = process.argv.includes('dir');
ipcMain.handle('probe-pick-location', () => (DIR_MODE
    ? { mode: 'dir', dir: os.tmpdir(), token: 'probe' }
    : { mode: 'file', filePath: path.join(os.tmpdir(), 'probe-out.jpg'), token: 'probe' }));
ipcMain.handle('probe-write-files', (e, payload) => {
    const files = (payload && payload.files) || [];
    let bytes = 0;
    for (const f of files) bytes += (f.bytes && f.bytes.byteLength) || (f.data ? f.data.length : 0);
    writeLog.push({ n: files.length, bytes });
    return { ok: files.length, fail: 0 };
});

app.whenReady().then(async () => {
    protocol.handle('qflocal', (req) => {
        try {
            const u = new URL(req.url);
            const p = u.searchParams.get('p');
            if (!p || !fs.existsSync(p)) return new Response('NF', { status: 404 });
            return net.fetch(pathToFileURL(p).href);
        } catch (e) { return new Response('NF', { status: 404 }); }
    });

    const win = new BrowserWindow({
        width: 1400, height: 900, show: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload-export-probe.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false
        }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    for (let i = 0; i < 160; i++) {
        if (await win.webContents.executeJavaScript('!!(window.App && window.App.dom && window.__render)')) break;
        await new Promise(r => setTimeout(r, 250));
    }
    const exec = (expr) => win.webContents.executeJavaScript(expr);

    const rawArg = process.argv.slice(2).find(a => /^\d/.test(a)) || '';
    const GRID = parseInt(rawArg, 10);
    const specs = /^\d/.test(rawArg) && rawArg.includes(':')
        ? rawArg.split(',').map(s => {
            const [n, sz, src, gr, fmt, cs, bt, st] = s.split(':');
            return { n: +n, size: +(sz || 0), src: +(src || 0), grade: +(gr || 0), fmt: fmt || 'jpeg', cs: cs || 'srgb', batch: +(bt || 0), style: +(st || 0) };
        })
        : [{ n: 1, size: 0, src: 0, grade: 0 }, { n: 4, size: 0, src: 0, grade: 0 }, { n: 16, size: 0, src: 0, grade: 0 }];

    for (const spec of specs) {
        const n = spec.n, size = spec.size;
        const SRC = spec.src || (n > 32 ? 1200 : 2600);
        const out = await exec(`(async () => {
      const A = window.App;
      const res = { case: 'n=${n} ${spec.fmt}/${spec.cs}' + (${spec.style} ? ' style=${spec.style}' : '') + (${spec.batch} ? ' ×${spec.batch}张' : ''), marks: [], stages: {}, longtasks: [] };
      const SRC_W = ${SRC}, SRC_H = ${Math.round(SRC * 1950 / 2600)};

      // 造源图：渐变 + 随机色块，JPEG 编码成 <img>（和真实导入同一形态）
      const made = [];
      for (let i = 0; i < ${Math.max(1, Math.max(n, spec.batch))}; i++) {
        const c = document.createElement('canvas'); c.width = SRC_W; c.height = SRC_H;
        const g = c.getContext('2d');
        const grd = g.createLinearGradient(0, 0, SRC_W, SRC_H);
        grd.addColorStop(0, 'hsl(' + (i * 37 % 360) + ',70%,45%)');
        grd.addColorStop(1, 'hsl(' + ((i * 37 + 120) % 360) + ',65%,30%)');
        g.fillStyle = grd; g.fillRect(0, 0, SRC_W, SRC_H);
        for (let k = 0; k < 40; k++) {
          g.fillStyle = 'rgba(' + (k * 53 % 255) + ',' + (k * 91 % 255) + ',' + (k * 17 % 255) + ',0.55)';
          g.fillRect(Math.random() * SRC_W, Math.random() * SRC_H, 200, 160);
        }
        const el = new Image();
        await new Promise(r => { el.onload = r; el.onerror = r; el.src = c.toDataURL('image/jpeg', 0.8); });
        made.push({ el, name: 'p' + i + '.jpg', path: 'qflocal://local/?p=' + encodeURIComponent('C:/probe/p' + i + '.jpg'),
          w: SRC_W, h: SRC_H, exif: {}, customSettings: null, grade: null });
      }
      A.images = made; A.currentIdx = 0; A.image = made[0]; A.batchSel = [];
      // 批量：全选前 batch 张（照片墙按张导出就是这条路径）
      A.selectedIdx = ${spec.batch} > 0 ? made.slice(0, ${spec.batch}).map((_, i) => i) : [];
      A.template = A.defaultTemplate();
      if (${n} > 1) {
        const pk = A.template.puzzle;
        pk.enabled = 1; pk.layout = 'grid4'; pk.layoutType = 6; pk.gap = 40;
        // 16 格用 4x4 的 collage 太慢，这里直接按 flowRects 造满格
        if (${n} > 4) {
          pk.layout = 'flow'; pk.layoutType = 12; pk.flowCount = ${n};
          pk.flowRects = [];
          const cols = Math.ceil(Math.sqrt(${n})), rows = Math.ceil(${n} / cols);
          for (let i = 0; i < ${n}; i++) {
            const cx = i % cols, cy = Math.floor(i / cols);
            pk.flowRects.push({ x: cx / cols, y: cy / rows, w: 1 / cols, h: 1 / rows });
          }
        }
        pk.slots = {};
        for (let i = 0; i < ${n}; i++) pk.slots[i] = { imageIndex: i % made.length };
        // style 位：1=年度数字笔画  2=模糊照片底  4=圆角+投影  8=每格字幕
        const ST = ${spec.style};
        if (ST & 1) { pk.flowYear = A.defaultFlowYear ? A.defaultFlowYear() : { text: '2026', enabled: 1, auto: 1, width: 0.8, from: '#ff7898', to: '#ffc94f', pos: 'middle', opacity: 100, outline: 0 }; }
        if (ST & 2) pk.bgMode = 1;
        if (ST & 4) { pk.cornerRadius = 4; pk.shadow = 1; }
        if (ST & 8) { pk.captions = {}; for (let i = 0; i < ${n}; i++) pk.captions[i] = { line1: 'S' + (i + 1), line2: '' }; }
        // 16：带一个 logo 元素 —— 导出会为「元素随尺寸等比缩放」多渲一帧，再为缩放后重渲一帧
        if (ST & 16) { A.template.logoElements = [{ src: '', text: 'QINGFRAME', size: 120, x: 80, y: 80, kind: 'text' }]; }
      }
      A.setTpl(made[0], A.template);
      A.dom.selExportSize.value = '${size}';
      A.dom.selFormat.value = '${spec.fmt}';
      A.dom.slExportQuality.value = '92';
      if (A.dom.selColorSpace) A.dom.selColorSpace.value = '${spec.cs}';
      window.confirm = () => true;

      // 带调色：导出前要 ensureFullGrade 全分辨率烘焙，这才是摄影师真实路径
      if (${spec.grade}) {
        // grade=2：给每张都上色后**立刻**导出 —— 全分辨率烘焙还没跑，导出时 ensureFullGrade 要同步补，
        // 这才是「拖完滑块马上点导出」的真实路径。
        for (let i = 0; i < made.length; i++) {
          A.currentIdx = i; A.image = made[i];
          A.setGrade({ exposure: 0.35 + i * 0.01, temp: 12, contrast: 18, fade: 6 });
        }
        if (${spec.grade} === 1) await new Promise(r => setTimeout(r, 2500));
        A.currentIdx = 0; A.image = made[0];
      }

      // 预热：Chromium 第一次 toBlob(JPEG) 要拉起编码器（实测首帧 5.9s，第二次 0.9s），
      // 冷启动不能算进某张图头上，否则「谁先跑谁背锅」。
      await new Promise((res) => {
        const w = document.createElement('canvas'); w.width = 512; w.height = 512;
        w.getContext('2d').fillRect(0, 0, 512, 512);
        w.toBlob(() => res(), 'image/jpeg', 0.92);
      });

      // ── 插桩：把每段耗时抽出来 ──
      const T = () => performance.now();
      const marks = res.marks;
      window.__probeRafN = 0;
      (function tick() { window.__probeRafN++; requestAnimationFrame(tick); })();
      const wrapAsync = (obj, key, tag, flush) => {
        const f = obj[key]; if (!f) return;
        obj[key] = async function (...a) {
          const t = T(); try { return await f.apply(this, a); }
          finally {
            if (flush) { const cv = A.dom.canvas; try { cv.getContext('2d').getImageData(0, 0, 1, 1); } catch (e) {} }
            marks.push([tag, T() - t]);
          }
        };
      };
      wrapAsync(A, '_awaitFrameRender', 'render', true);
      // 编码段细分：toBlob 等待（可能被别的任务拖长）vs blob→ArrayBuffer，并统计等待期间的 rAF 次数
      A._encodeExportCanvas = async function (cv, mime, q) {
        const t1 = T();
        const raf0 = window.__probeRafN || 0;
        const blob = await new Promise(res => cv.toBlob(res, mime, q));
        const t2 = T();
        const bytes = blob && blob.size ? new Uint8Array(await blob.arrayBuffer()) : null;
        const t3 = T();
        marks.push(['enc.toBlob', t2 - t1]);
        marks.push(['enc.buf', t3 - t2]);
        marks.push(['enc.raf', (window.__probeRafN || 0) - raf0]);
        return bytes ? { bytes } : { data: cv.toDataURL(mime, q).split(',')[1] };
      };
      // 色域转换是同步函数：包成 async 会让下游拿到 Promise（toBlob 不存在 → 编码静默失败）
      const _cs = A.applyExportColorSpace;
      A.applyExportColorSpace = function (cv) {
        const t = T(); try { return _cs.call(this, cv); } finally { marks.push(['colorspace', T() - t]); }
      };
      const _wr = A.writeExportFiles;
      if (_wr) A.writeExportFiles = _wr;
      // 白底拷贝 / 色彩空间之外的杂项 = 总时长 - 各段和

      const lt = [];
      const po = new PerformanceObserver((list) => { for (const e of list.getEntries()) lt.push(Math.round(e.duration)); });
      try { po.observe({ entryTypes: ['longtask'] }); } catch (e) {}

      const t0 = T();
      await A.exportImage();
      const total = T() - t0;
      po.disconnect();

      res.total = Math.round(total);
      res.stages = {};
      for (const [k, v] of marks) res.stages[k] = Math.round((res.stages[k] || 0) + v);
      res.renderCount = marks.filter(m => m[0] === 'render').length;
      res.longtasks = lt;
      res.status = (A.dom.status || {}).textContent || '';
      res.canvas = [A.dom.canvas.width, A.dom.canvas.height];
      return JSON.stringify(res);
    })()`).catch(e => JSON.stringify({ case: n, error: String(e && e.message || e) }));

        const r = JSON.parse(out);
        console.log('\n===== 用例 ' + r.case + ' =====');
        if (r.error) { console.log('  ERROR ' + r.error); continue; }
        const st = r.stages || {};
        console.log('  总耗时      ' + r.total + 'ms');
        console.log('  渲染(帧数' + r.renderCount + ')  ' + (st.render || 0) + 'ms');
        console.log('  编码 toBlob ' + (st['enc.toBlob'] || 0) + 'ms   blob→buf ' + (st['enc.buf'] || 0) + 'ms   期间rAF ' + (st['enc.raf'] || 0));
        console.log('  色域        ' + (st.colorspace || 0) + 'ms');
        console.log('  其余        ' + Math.round(r.total - (st.render || 0) - (st.encode || 0) - (st.colorspace || 0)) + 'ms');
        console.log('  长任务      ' + (r.longtasks || []).join(',') );
        console.log('  画布        ' + (r.canvas || []).join('×'));
        console.log('  状态        ' + r.status);
        console.log('  写盘        ' + JSON.stringify(writeLog[writeLog.length - 1] || null));
    }

    app.exit(0);
});
