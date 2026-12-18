// 编辑界面布局回归（离屏，show:false）：
//   ① 拼图/切图提到右侧主页签，边框参数收进「更多」
//   ② 相机参数(自动识别)默认收起，不再把后面的分区顶出视口
//   ③ 状态栏尺寸与消息分段；启动引导语有照片后不再挂着
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, BrowserWindow, ipcMain } = require('electron');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.resolve(__dirname, '..');
const TMP_UD = path.join(os.tmpdir(), 'qfs-test-uilayout-' + process.pid);
app.setPath('userData', TMP_UD);
process.on('exit', () => { try { fs.rmSync(TMP_UD, { recursive: true, force: true }); } catch (e) {} });

for (const c of ['list-logos', 'list-textures', 'list-marks', 'list-templates', 'list-custom-icons', 'list-presets', 'load-all-presets', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
for (const c of ['save-prefs', 'save-user', 'logout-user', 'save-template', 'delete-template', 'rename-template', 'export-template', 'export-qfs', 'copy-text', 'save-diagnostics', 'check-for-updates', 'quit-and-install', 'open-external', 'open-data-dir', 'save-image-base64', 'save-images-batch', 'load-acr-tables', 'load-acr-shadows']) ipcMain.handle(c, () => ({ ok: true }));
for (const c of ['open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'read-exif']) ipcMain.handle(c, () => ({ canceled: true }));
ipcMain.handle('open-image', () => ({ canceled: true }));
ipcMain.handle('pick-export-location', () => ({ canceled: true }));
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);

const RUN = `(async () => {
  const A = window.App;
  const res = [];
  const add = (ok, label, got) => res.push({ ok: !!ok, label: label, got: String(got) });
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);

  try {
    if (A.closeIntro) A.closeIntro();
    await sleep(200);
    const skip = $('pwSkip'); if (skip) skip.click();
    await sleep(400);

    // ① 页签层级（P0）：右栏只剩属性 / 调色；拼图 / 切图移到画布浮条
    const inspTabs = Array.from(document.querySelectorAll('#inspTabs .tab[data-insp]'));
    add(inspTabs.length === 2 && !!$('inspTabProps') && !!$('inspTabGrade')
        && inspTabs.map(t => t.textContent.trim()).join(',') === '属性,调色',
        '右栏只剩「属性」「调色」两个页签', inspTabs.map(t => t.textContent.trim()).join(','));
    add(!document.querySelector('#btnTabMore') && !document.querySelector('#tabMoreMenu'),
        '「更多」折叠菜单已移除', 'no-more-menu');
    const railOrder = Array.from(document.querySelectorAll('#sideRail .side-rail-btn')).map(b => b.id);
    add(!!document.querySelector('#sideRail #btnTaskBoard')
        && railOrder.indexOf('btnTaskBoard') > railOrder.indexOf('sideTabLogo')
        && railOrder.indexOf('btnTaskBoard') > railOrder.indexOf('sideTabTemplate')
        && railOrder.indexOf('btnTaskPuzzle') > railOrder.indexOf('sideTabTemplate')
        && Array.from(document.querySelectorAll('#sideRail .side-rail-btn')).every(b => b.id !== 'btnTaskExit')
        && !!document.querySelector('#toolbar .toolbar-group.right #btnTaskExit'),
        '设计室 / 拼图 / 切图挂在左轨素材抽屉下方；退出任务按钮放顶栏右侧', railOrder.join(' > '));
    add(!!$('sideTabLogo') && !!$('sideLogoBody') && !!$('btnTaskBoard')
        && !!document.querySelector('#sideLogoBody #markIconBox')
        && !!document.querySelector('#sideLogoBody #btnAddCustomIcon')
        && !document.querySelector('#panel-logo .icon-pool')
        && !!document.querySelector('#panel-logo #grpElManage'),
        'Logo 图标库放进左轨 Logo 抽屉；右栏只留图层与选中元素参数', 'logo drawer');
    add(!!document.querySelector('#toolbar .toolbar-group.right #btnSave')
        && !!document.querySelector('#toolbar .toolbar-group.right #exportSettingsWrap')
        && !!document.querySelector('#toolbar .toolbar-group.right #btnCopy')
        && !!document.querySelector('#toolbar .toolbar-group.right #btnTheme')
        && !!document.querySelector('#toolbar .toolbar-group.right #btnSettings'),
        '导出（主操作）/ 复制 / 主题 / 设置收进顶栏右侧', 'toolbar right group');
    add(!document.querySelector('.stage-bar') && !document.querySelector('#canvasDock')
        && !document.querySelector('#stageBar')
        && !!document.querySelector('#toolbar #viewGroup #btnFit')
        && !!document.querySelector('#toolbar #viewGroup #btnFitFill')
        && !!document.querySelector('#toolbar #viewGroup #btnRuler')
        && !!document.querySelector('#toolbar #viewGroup #zoomInput')
        && !!document.querySelector('#toolbar #viewGroup #zoomRange')
        && document.querySelector('#canvasPane #btnFit') === null,
        '适应 / 铺满 / 标尺 / 缩放收回顶栏，画布上不再有浮条',
        'viewGroup');
    add(!!$('puzzleSlotBar') && !!$('puzzleSlotBar').closest('#panel-puzzle'),
        '选中格子操作条挂进右栏拼图面板（不占画布）', $('puzzleSlotBar').parentElement.className);
    const railBtns = Array.from(document.querySelectorAll('#sideRail .side-rail-btn:not(.side-task-btn):not(.side-task-exit)'));
    add(railBtns.length === 7 && railBtns.map(b => b.dataset.sideMode).join(',') === 'border,grade,photo,device,template,text,logo'
        && !!$('sideTabTemplate') && !!$('sideTemplateBody') && !!$('panel-template')
        && !!$('sideTabText') && !!$('sideTextBody') && $('panel-text').closest('#sidebar')
        && !$('sideTabPhoto').hidden,
        '左栏 = icon 轨 + 七个抽屉（素材 / 调色 / 照片 / 机型 / 模板 / 文字 / Logo）',
        railBtns.map(b => b.dataset.sideMode).join(','));
    A.switchTab('template');
    add(!$('sideTemplateBody').hidden && $('panel-template').classList.contains('active')
        && $('sideTabTemplate').classList.contains('active') && $('panel-template').closest('#sidebar'),
        'switchTab(template) 打开左栏模板抽屉（我的样式不再占右栏页签）',
        JSON.stringify({ body: !$('sideTemplateBody').hidden, active: $('panel-template').classList.contains('active') }));
    A.switchTab('text');
    add(!$('sideTextBody').hidden && $('panel-text').classList.contains('active')
        && $('sideTabText').classList.contains('active') && $('panel-text').closest('#sidebar'),
        'switchTab(text) 打开左栏文字抽屉（文字与 EXIF 参数条不再占右栏页签）',
        JSON.stringify({ body: !$('sideTextBody').hidden, active: $('panel-text').classList.contains('active') }));
    A.setSideMode('border');
    add($('sideTabBorder').classList.contains('active') && !$('sideBorderBody').hidden && $('sideTemplateBody').hidden && $('sideTextBody').hidden,
        '切回素材抽屉：模板/文字抽屉收起', A._sideMode);
    add(!!document.querySelector('#canvasSubTabs [data-subtab="border"]'),
        '边框参数并进画布页的子页签', 'canvasSubTabs');

    // ② 相机参数默认收起
    const cam = Array.from(document.querySelectorAll('.param-group'))
        .find(g => /相机参数\\(自动识别\\)/.test(g.textContent));
    add(!!cam && cam.classList.contains('collapsed'),
        '相机参数默认收起', cam && cam.className);

    // ③ 状态栏分段
    add(!!$('stSize') && !!$('stMsg') && $('stSize').parentElement.id === 'stCanvas',
        '尺寸口径与状态消息拆成两段', $('stCanvas').textContent);

    A.images = []; A.currentIdx = -1; A.image = null;
    A.setStatus('已进入工作台，从左侧工具栏导入照片开始');
    add(/已进入工作台/.test($('stMsg').textContent),
        '空工作区仍显示启动引导语', $('stMsg').textContent);

    const cv = document.createElement('canvas'); cv.width = 600; cv.height = 800;
    const g = cv.getContext('2d'); g.fillStyle = '#a06040'; g.fillRect(0, 0, 600, 800);
    const pic = new Image();
    await new Promise(r => { pic.onload = r; pic.onerror = r; pic.src = cv.toDataURL('image/jpeg', 0.8); });
    A.images = [{ el: pic, name: '01.jpg', w: 600, h: 800, exif: {}, customSettings: null }];
    A.currentIdx = 0; A.image = A.images[0];
    A.template = A.defaultTemplate();
    A.buildThumbnails(); A.updateEmptyState(); A.afterImageSelect();
    A.setStatus('已进入工作台，从左侧工具栏导入照片开始');
    add($('stMsg').textContent === '', '有照片后启动引导语不再挂着', $('stMsg').textContent);
    add(/输出/.test($('stSize').textContent), '尺寸段始终在', $('stSize').textContent);

    // ④ 画布子页 / 左栏跟随页签 / 胶片条外置
    A.switchTab('border');
    add($('panel-canvas').classList.contains('active') && !$('panel-border').hidden
        && $('canvasSubBasic').hidden,
        'switchTab(border) 落到画布页的边框子页',
        JSON.stringify({ canvas: $('panel-canvas').classList.contains('active'),
            border: !$('panel-border').hidden, basic: !$('canvasSubBasic').hidden }));
    add(/属性 · 边框参数/.test(($('inspContext') || {}).textContent || ''),
        '右栏上下文标题跟随子页：边框参数', ($('inspContext') || {}).textContent);
    document.querySelector('#canvasSubTabs [data-subtab="basic"]').click();
    add(!$('canvasSubBasic').hidden && $('panel-border').hidden
        && /属性 · 画布与照片/.test(($('inspContext') || {}).textContent || ''),
        '点子页签回到画布与照片',
        JSON.stringify({ basic: !$('canvasSubBasic').hidden, border: !$('panel-border').hidden }));

    A.switchTab('grade');
    add($('sideTabGrade').classList.contains('active') && !$('sideGradeBody').hidden,
        '进调色页，左栏自动切到调色预设',
        JSON.stringify({ active: $('sideTabGrade').classList.contains('active'), hidden: $('sideGradeBody').hidden }));
    A.switchTab('canvas');
    add($('sideTabBorder').classList.contains('active') && !$('sideBorderBody').hidden,
        '离开调色页，左栏还原素材库',
        JSON.stringify({ active: $('sideTabBorder').classList.contains('active'), hidden: $('sideBorderBody').hidden }));

    A.switchTab('grid');
    add(document.body.classList.contains('sidebar-collapsed') && !$('btnSidebarRail').hidden,
        '切图页自动收起左栏，把宽度让给切割预览',
        JSON.stringify({ collapsed: document.body.classList.contains('sidebar-collapsed'),
            rail: !$('btnSidebarRail').hidden }));
    add($('inspTabProps').classList.contains('active') && $('inspTabProps').dataset.tab === 'grid'
        && $('btnTaskGrid').getAttribute('aria-pressed') === 'true'
        && !$('btnTaskExit').hidden && $('btnTaskExit').textContent === '退出切图',
        '切图：属性页签承载切图面板，浮条按钮按下并出现退出',
        JSON.stringify({ tab: $('inspTabProps').dataset.tab, pressed: $('btnTaskGrid').getAttribute('aria-pressed'),
            exit: $('btnTaskExit').hidden + '/' + $('btnTaskExit').textContent }));
    A.switchTab('canvas');
    add($('inspTabProps').dataset.tab === 'canvas' && $('btnTaskGrid').getAttribute('aria-pressed') === 'false'
        && $('btnTaskExit').hidden,
        '离开切图：属性回到画布，任务按钮与退出收起',
        JSON.stringify({ tab: $('inspTabProps').dataset.tab, exitHidden: $('btnTaskExit').hidden }));
    add(!document.body.classList.contains('sidebar-collapsed'),
        '离开切图页恢复左栏', document.body.className);

    const sr = document.querySelector('.stage').getBoundingClientRect();
    const tr = $('thumbStrip').getBoundingClientRect();
    add(tr.top >= sr.bottom - 1,
        '胶片条落在画布卡片下方的预留带，不遮画面',
        'strip.top=' + Math.round(tr.top) + ' stage.bottom=' + Math.round(sr.bottom));

    A.setStatus('已导入 3 张图片，跳过 1 个不支持的文件');
    add($('stMsg').textContent === '已导入 3 张图片，跳过 1 个不支持的文件'
        && /跳过 1 个/.test($('stCanvas').textContent),
        '真实的批量结果仍完整保留（不是启动语就不隐藏）', $('stCanvas').textContent);
  } catch (e) {
    res.push({ ok: false, label: '脚本异常', got: (e && e.stack) || String(e) });
  }
  return res;
})()`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440, height: 960, show: false,
    webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
  await new Promise(r => setTimeout(r, 1400));
  let rows = [];
  try { rows = await win.webContents.executeJavaScript(RUN, true); }
  catch (e) { rows = [{ ok: false, label: '执行失败', got: (e && e.message) || String(e) }]; }
  let pass = 0;
  for (const r of rows) {
    if (r.ok) pass++;
    console.log((r.ok ? '  OK   ' : '  FAIL ') + r.label + '\n       ' + r.got);
  }
  console.log('─'.repeat(90));
  console.log((pass === rows.length ? '✓ 全部 ' : '✗ ') + rows.length + ' 项' + (pass === rows.length ? '通过' : '，通过 ' + pass));
  app.exit(pass === rows.length ? 0 : 1);
});
