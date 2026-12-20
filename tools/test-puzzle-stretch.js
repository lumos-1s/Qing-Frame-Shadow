// 拼图「拉伸」渲染回归（带壳：真实 index.html + 真实渲染 + 读像素）：
//   用一张 1:1 的方形图（中心红色圆、四周白底）塞进 4:3 的宽格：
//   ① 裁图 cover：红圆仍是正圆（保持原比例，上下裁掉）
//   ② 拉伸 stretch：红圆被拉成 4:3 的椭圆（铺满格子、不保比例）
//   ③ 完整显示 contain：红圆正圆，左右留白（不裁不拉）
//   ④ 旋转 90° 后拉伸：同样被拉满旋转后的框
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain } = require('electron');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.resolve(__dirname, '..');
const TMP_UD = path.join(os.tmpdir(), 'qfs-test-stretch-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });

for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons', 'list-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
for (const c of ['save-prefs', 'save-user', 'logout-user', 'save-template', 'delete-template', 'rename-template', 'export-template', 'export-qfs', 'copy-text', 'save-diagnostics', 'check-for-updates', 'quit-and-install', 'open-external', 'open-data-dir', 'save-image-base64', 'save-images-batch', 'load-acr-tables', 'load-acr-shadows']) ipcMain.handle(c, () => ({ ok: true }));
for (const c of ['open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'load-template', 'pick-export-location', 'write-export-files', 'read-exif', 'open-image']) ipcMain.handle(c, () => ({ canceled: true }));
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);

const RUN = `(async () => {
  const A = window.App;
  const res = [];
  const add = (ok, label, got) => res.push({ ok: !!ok, label: label, got: String(got) });
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  try {
    // 200×200 的 1:1 图：白底，中心一个红色实心圆（半径 60）
    const c = document.createElement('canvas'); c.width = 200; c.height = 200;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 200, 200);
    g.fillStyle = '#ff0000'; g.beginPath(); g.arc(100, 100, 60, 0, Math.PI * 2); g.fill();
    const src = c.toDataURL('image/png');
    const img = new Image();
    await new Promise(r => { img.onload = r; img.onerror = r; img.src = src; });
    const ims = [{ el: img, name: 'circle.png', w: 200, h: 200, exif: {}, customSettings: null, thumb: src }];
    A.images = ims; A.currentIdx = 0; A.image = ims[0]; A.selectedIdx = [0]; A.batchSel = [];
    A.template = A.defaultTemplate();
    let pk = A.template.puzzle;
    pk.enabled = 1;
    pk.layout = 'single'; pk.layoutType = 0;
    pk.gap = 0; pk.cornerRadius = 0; pk.bgMode = 0;
    pk.canvasRatio = '4:3';           // 逻辑画布 1000×750（宽格）
    pk.slots = { 0: { imageIndex: 0 } };
    ims[0].customSettings = JSON.parse(JSON.stringify(A.template));
    A.imageTemplates.set(ims[0], ims[0].customSettings);
    A.buildThumbnails(); A.updateEmptyState(); A.afterImageSelect();
    // afterImageSelect 可能把 A.template 指向 imageTemplates 的副本，重新绑定引用
    pk = A.template.puzzle;
    pk.slots[0].fillMode = 'cover';

    // 在逻辑画布上量红色区域的宽高（renderPuzzle 内部固定 1000×短边，读图要按实际 canvas 尺寸换算）
    const redBox = () => {
      window.__renderPuzzle(A, false, true);   // noSelection：不画选中框/浮层，纯成品
      const cv = A.dom.canvas;
      const W = cv.width, H = cv.height;
      const d = cv.getContext('2d').getImageData(0, 0, W, H).data;
      let minX = W, maxX = -1, minY = H, maxY = -1;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          if (d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60) {
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
      }
      return { w: maxX - minX + 1, h: maxY - minY + 1, W, H, minX, maxX, minY, maxY };
    };

    // ① 裁图 cover：1:1 图铺满 4:3 宽格 → 按高铺满，圆的宽高比仍≈1
    pk.slots[0].fillMode = 'cover';
    const cover = redBox();
    const coverRatio = cover.w / Math.max(1, cover.h);
    add(cover.w > 0 && Math.abs(coverRatio - 1) < 0.12,
        '① 裁图 cover:红圆保持正圆(不拉伸)', 'w/h=' + coverRatio.toFixed(3) + ' box=' + cover.w + 'x' + cover.h);

    // ② 拉伸 stretch：1:1 图直接拉成 4:3 → 圆被拉成横椭圆，宽高比≈4/3
    pk.slots[0].fillMode = 'stretch';
    const stretch = redBox();
    const stretchRatio = stretch.w / Math.max(1, stretch.h);
    add(Math.abs(stretchRatio - 4 / 3) < 0.15,
        '② 拉伸 stretch:红圆被拉成 4:3 椭圆(铺满不变形还原)', 'w/h=' + stretchRatio.toFixed(3) + ' box=' + stretch.w + 'x' + stretch.h);
    add(stretchRatio > coverRatio + 0.15,
        '② 拉伸确实比裁图更宽(两种模式可视差异)', 'cover=' + coverRatio.toFixed(3) + ' stretch=' + stretchRatio.toFixed(3));

    // ③ 完整显示 contain：1:1 图完整放进 4:3 → 圆正圆、左右留白
    pk.slots[0].fillMode = 'contain';
    const contain = redBox();
    const containRatio = contain.w / Math.max(1, contain.h);
    add(Math.abs(containRatio - 1) < 0.12 && contain.h < cover.h,
        '③ 完整显示 contain:红圆正圆且整体缩小(留白)', 'w/h=' + containRatio.toFixed(3) + ' h=' + contain.h + ' vs cover.h=' + cover.h);

    // ④ 旋转 90° + 拉伸：旋转的是格内图片朝向，格子仍是 4:3 宽格；
    //    拉伸铺满后圆仍是 4:3 椭圆（与未旋转同框），且不再报错/不画空。
    pk.slots[0].fillMode = 'stretch';
    pk.slots[0].rotate = 1;
    const rot = redBox();
    const rotRatio = rot.w / Math.max(1, rot.h);
    add(rot.w > 0 && Math.abs(rotRatio - 4 / 3) < 0.15 && Math.abs(rot.w - stretch.w) < 40,
        '④ 旋转90°后拉伸:图片照转、仍按同一宽格铺满', 'w/h=' + rotRatio.toFixed(3) + ' box=' + rot.w + 'x' + rot.h);
    delete pk.slots[0].rotate;
    pk.slots[0].fillMode = 'cover';
  } catch (e) {
    add(false, '执行异常', e && e.message);
  }
  return res;
})()`;

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 1600, height: 1000, show: false, paintWhenInitiallyHidden: true,
        webPreferences: { preload: path.join(ROOT, 'tools', 'preload-measure.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    for (let i = 0; i < 60; i++) {
        if (await win.webContents.executeJavaScript('!!(window.App && App.dom && App.dom.canvas)')) break;
        await new Promise(r => setTimeout(r, 250));
    }
    await new Promise(r => setTimeout(r, 700));
    await win.webContents.executeJavaScript(`localStorage.setItem('qfs_intro_done','1'); try{App.closeIntro&&App.closeIntro();}catch(_){} true`);

    const fails = [];
    const line = (ok, label, got) => {
        console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label}`);
        console.log(`       ${got}`);
        if (!ok) fails.push(label);
    };
    console.log('拼图拉伸渲染:裁图保持比例 / 拉伸铺满变形 / 完整留白 / 旋转一致');
    console.log('─'.repeat(90));
    let res = null;
    try { res = await win.webContents.executeJavaScript(RUN); }
    catch (e) { console.log('  执行异常: ' + (e && e.message)); fails.push('执行异常'); }
    if (Array.isArray(res)) for (const r of res) line(r.ok, r.label, r.got);
    else line(false, '页面探针应返回数组', String(res));
    console.log('─'.repeat(90));
    console.log(fails.length ? `✗ ${fails.length} 项未通过: ${fails.join('、')}` : `✓ 全部 ${(res || []).length} 项通过`);
    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
