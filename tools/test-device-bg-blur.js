// 机型卡「相机背景模糊」滑块的回归测试。
// 约定：UI 0-100 = 预设模糊强度的百分比；100 = 预设原样（最糊，默认），0 = 全清，50 = 半倍。
// 旧版 50 = 原样，打开旧工程自动按 min(v,50)*2 换算并打 deviceBgBlurV=2 标记。
// 纯 Node 断言，覆盖共享换算、图层渲染倍率、桌面面板读写与三端控件接线。
// 用法: node tools/test-device-bg-blur.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) fails.push(label + (extra ? ': ' + extra : ''));
};

// ── A. 共享换算：缺省/边界/非法值/旧工程迁移 ────────────────
const S = require(path.join(ROOT, 'src/shared/device-schema.js'));
check(S.DEVICE_BG_BLUR_DEFAULT === 100, 'A 默认档 = 100');
check(S.deviceBgBlurOf(null) === 100 && S.deviceBgBlurOf({}) === 100, 'A 老工程没字段时回落到 100');
check(S.deviceBgBlurOf({ deviceBgBlur: 'oops' }) === 100, 'A 脏值回落 100');
check(S.deviceBgBlurOf({ deviceBgBlur: -20 }) === 0 && S.deviceBgBlurOf({ deviceBgBlur: 180 }) === 100,
    'A 越界钳到 0..100');
const V2 = { deviceBgBlurV: 2 };
check(S.deviceBgBlurScale({ deviceBgBlur: 100, deviceBgBlurV: 2 }) === 1, 'A 100% = 原样倍率 1（最糊）');
check(S.deviceBgBlurScale({ deviceBgBlur: 0, deviceBgBlurV: 2 }) === 0
    && S.deviceBgBlurScale({ deviceBgBlur: 50, deviceBgBlurV: 2 }) === 0.5,
    'A 0% 全清 / 50% 半倍');
check(S.deviceBgBlurScale({ deviceBgBlur: 25, deviceBgBlurV: 2 }) === 0.25, 'A 25% = 四分之一倍');

// 旧刻度（50 封顶）：换算后观感逐像素不变
const legacy50 = { deviceBgBlur: 50 };
check(S.deviceBgBlurScale(legacy50) === 1 && legacy50.deviceBgBlur === 100 && legacy50.deviceBgBlurV === 2,
    'A 旧工程 50%（原样）迁移为 100%', JSON.stringify(legacy50));
const legacy25 = { deviceBgBlur: 25 };
check(S.deviceBgBlurScale(legacy25) === 0.5 && legacy25.deviceBgBlur === 50 && legacy25.deviceBgBlurV === 2,
    'A 旧工程 25%（半倍）迁移为 50%', JSON.stringify(legacy25));
const legacy80 = { deviceBgBlur: 80 };
check(S.deviceBgBlurScale(legacy80) === 1 && legacy80.deviceBgBlur === 100,
    'A 旧工程 50 以上封顶值统一迁移为 100%', JSON.stringify(legacy80));
const legacyNone = {};
S.deviceBgBlurOf(legacyNone);
check(legacyNone.deviceBgBlur === undefined && legacyNone.deviceBgBlurV === 2 && S.deviceBgBlurOf(legacyNone) === 100,
    'A 没拖过的旧工程只打标记、保持默认 100%');
const fresh = { deviceBgBlur: 50, deviceBgBlurV: 2 };
check(S.deviceBgBlurScale(fresh) === 0.5 && fresh.deviceBgBlur === 50, 'A 新刻度 50% 不会被二次迁移');
S.setDeviceBgBlur(fresh, 35);
check(fresh.deviceBgBlur === 35 && fresh.deviceBgBlurV === 2, 'A 写入新值直接落新刻度');

// ── B. 图层倍率只作用在 role:'bg' ───────────────────────────
const A = require(path.join(ROOT, 'src/renderer/js/app-ai-layers.js'));
const bg = { type: 'photo', x: 0, y: 0, w: 1, h: 1, blur: 0.02, role: 'bg' };
const fore = { type: 'photo', x: 0, y: 0, w: 1, h: 1, blur: 0.02 };
check(A.photoSlot(bg).blur === 0.02, 'B 不传倍率时逐像素不变');
check(Math.abs(A.photoSlot(bg, 1).blur - 0.02) < 1e-9, 'B 倍率 1 = 预设原样');
check(Math.abs(A.photoSlot(bg, 1.5).blur - 0.03) < 1e-9, 'B 倍率 1.5 = 1.5 倍');
check(Math.abs(A.photoSlot(bg, 0.5).blur - 0.01) < 1e-9, 'B 倍率 0.5 = 半倍');
check(A.photoSlot(fore, 2).blur === 0.02, 'B 前景照片不受影响');
check(A.photoSlot(bg, undefined).blur === 0.02, 'B 未声明倍率时不会出现 NaN');

const engine = read('src/renderer/js/engine.js');
check(/deviceBgBlurScale\(template\)/.test(engine) && /photoSlot\(pl, bgBlurScale\)/.test(engine),
    'C 桌面/手机引擎把换算倍率交给背景照片槽');

// ── C. 桌面面板：回显 / 写入 / 经典版隐藏 ────────────────────
const panelSrc = read('src/renderer/js/app-device-panel.js');
const sandbox = { window: { App: {}, QfsDeviceSchema: S }, document: {}, console,
    setTimeout: () => 1, clearTimeout: () => {} };
vm.createContext(sandbox);
vm.runInContext(panelSrc, sandbox, { filename: 'app-device-panel.js' });
const App = sandbox.window.App;
check(typeof App.setDeviceBgBlur === 'function' && typeof App.syncDeviceBgBlur === 'function',
    'C 面板提供滑块读写函数');

const els = {};
for (const id of ['rowDeviceBgBlur', 'dfBgBlur', 'lblDeviceBgBlur']) els[id] = { hidden: false, value: '' };
els.btnDeviceBgBlurToggle = { hidden: true, textContent: '', _attrs: {}, setAttribute(k, v) { this._attrs[k] = v; } };
const labels = {};
let rendered = 0, saved = false;
const ctx = Object.create(App);
ctx.template = {
    device: { id: 'canon-eos-6d', variant: 'stack' },
    layers: [{ type: 'photo', x: 0, y: 0, w: 1, h: 1, blur: 0.08, role: 'bg' }]
};
ctx.$ = (id) => els[id];
ctx.updateLabel = (id, v) => { labels[id] = v; };
ctx.scheduleRender = () => { rendered++; };
ctx.saveCurrentTemplate = () => { saved = true; };

ctx.syncDeviceBgBlur();
check(els.rowDeviceBgBlur.hidden === false && els.dfBgBlur.value === '100' && labels.lblDeviceBgBlur === '100%'
    && els.btnDeviceBgBlurToggle.hidden === false && els.btnDeviceBgBlurToggle.textContent === '已开启',
    'C 拼图版首次打开显示 100%、开关常驻且默认开启',
    `${els.dfBgBlur.value} / ${els.btnDeviceBgBlurToggle.hidden} / ${els.btnDeviceBgBlurToggle.textContent}`);
ctx.setDeviceBgBlur(50);
check(ctx.template.deviceBgBlur === 50 && ctx.template.deviceBgBlurV === 2
    && labels.lblDeviceBgBlur === '50%' && rendered === 1,
    'C 拖到 50% 写入模板新刻度并触发重绘', JSON.stringify({ v: ctx.template.deviceBgBlur, m: ctx.template.deviceBgBlurV }));
ctx.syncDeviceBgBlur();
check(els.dfBgBlur.value === '50' && labels.lblDeviceBgBlur === '50%', 'C 重开面板回显用户值（不被迁移成 100）');
ctx.setDeviceBgBlur(100);
check(ctx.template.deviceBgBlur === 100 && labels.lblDeviceBgBlur === '100%' && rendered === 2,
    'C 拖到 100% 写入模板并触发重绘');
ctx.setDeviceBgBlur(37);
check(ctx.template.deviceBgBlur === 35, 'C 吸附到 5% 档位', String(ctx.template.deviceBgBlur));
check(/deviceBgBlur: typeof prevT\.deviceBgBlur/.test(panelSrc) && /migrateDeviceBgBlur\(prevT\)/.test(panelSrc)
    && /deviceBgOn: typeof prevT\.deviceBgOn/.test(panelSrc),
    'C 换版式时继承模糊值与经典版开关（旧刻度先迁移）');

// 拼图版设了画布底纸：虚化底让位给底纸，模糊滑块收起
ctx.template = {
    device: { id: 'canon-eos-6d', variant: 'stack' },
    canvasBg: { mode: 'texture', texture: 'x', opacity: 100, scale: 100 },
    layers: [{ type: 'photo', x: 0, y: 0, w: 1, h: 1, blur: 0.08, role: 'bg' }]
};
ctx.syncDeviceBgBlur();
check(els.rowDeviceBgBlur.hidden === false && els.btnDeviceBgBlurToggle.hidden === false
    && els.btnDeviceBgBlurToggle.textContent === '已关闭' && els.btnDeviceBgBlurToggle._attrs['aria-pressed'] === 'false',
    'C 拼图版有底纸时开关仍常驻，但显示已关闭（背景模糊失效）');
// 拼图版点开关开启：清掉底纸，背景模糊生效
ctx.setDeviceBgOn(true);
check(ctx.template.deviceBgOn === true && ctx.template.canvasBg.mode === 'solid' && ctx.template.canvasColor === ''
    && els.btnDeviceBgBlurToggle.textContent === '已开启',
    'C 拼图版开关开启自动清掉底纸（有背景模糊时纸面失效）');
ctx.setDeviceBgOn(false);
check(ctx.template.deviceBgOn === false && els.btnDeviceBgBlurToggle.textContent === '已关闭',
    'C 拼图版开关可关闭背景模糊');
ctx.template.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
ctx.template.deviceBgOn = true;
ctx.syncDeviceBgBlur();
check(els.rowDeviceBgBlur.hidden === false && els.btnDeviceBgBlurToggle.textContent === '已开启',
    'C 清除底纸后拼图版模糊开关仍常驻并恢复开启');

// 经典版：滑块常驻、带开关，默认关闭（米色纸照旧）
ctx.template = {
    device: { id: 'canon-eos-6d', variant: 'classic' },
    layers: [
        { type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#F7F4EC' },
        { type: 'photo', x: 0.2, y: 0.47, w: 0.37, h: 0.16 }
    ]
};
ctx.syncDeviceBgBlur();
const tgl = els.btnDeviceBgBlurToggle;
check(els.rowDeviceBgBlur.hidden === false && tgl.hidden === false
    && tgl.textContent === '已关闭' && tgl._attrs['aria-pressed'] === 'false'
    && els.dfBgBlur.value === '100' && labels.lblDeviceBgBlur === '100%',
    'C 经典版露出背景模糊滑块与开关（默认关闭、100%）',
    `${els.rowDeviceBgBlur.hidden} / ${tgl.textContent} / ${els.dfBgBlur.value}`);
const rBefore = rendered;
ctx.setDeviceBgOn(true);
check(ctx.template.deviceBgOn === true && tgl.textContent === '已开启'
    && tgl._attrs['aria-pressed'] === 'true' && rendered === rBefore + 1 && saved === true,
    'C 经典版开关开启写入 deviceBgOn 并重绘');
ctx.setDeviceBgOn(false);
check(ctx.template.deviceBgOn === false && tgl.textContent === '已关闭', 'C 经典版开关可关闭');
// 经典版拖滑块：自动开启，并把挡路的画布底纸清掉
ctx.template.canvasBg = { mode: 'texture', texture: 'x', opacity: 100, scale: 100 };
ctx.template.canvasColor = '#ffffff';
ctx._canvasColor = '#ffffff';
ctx.setDeviceBgBlur(60);
check(ctx.template.deviceBgOn === true && ctx.template.deviceBgBlur === 60
    && ctx.template.canvasBg.mode === 'solid' && ctx.template.canvasColor === '' && ctx._canvasColor === ''
    && tgl.textContent === '已开启',
    'C 经典版拖滑块自动开启并清除画布底纸', JSON.stringify({
        on: ctx.template.deviceBgOn, v: ctx.template.deviceBgBlur, mode: ctx.template.canvasBg.mode
    }));

// 非机型模板：整行收起
ctx.template = { layers: [{ type: 'photo', x: 0, y: 0, w: 0.4, h: 0.2 }] };
ctx.syncDeviceBgBlur();
check(els.rowDeviceBgBlur.hidden === true && tgl.hidden === true, 'C 非机型模板整行收起');

// ── D. 三端控件接线 ──────────────────────────────────────────
const html = read('src/renderer/index.html');
check(/id="rowDeviceBgBlur"/.test(html) && /id="dfBgBlur"/.test(html)
    && /id="btnDeviceBgBlurToggle"/.test(html)
    && /min="0" max="100" step="5" value="100"/.test(html)
    && !/aria-pressed="false"\s+hidden/.test(html), 'D 桌面面板有 0-100 / 默认 100 的滑块与常驻开关');
const mobile = read('mobile/www/js/mobile.js');
check(/id="deviceBgBlur"/.test(mobile) && /data-reset="100"/.test(mobile)
    && /setDeviceBgBlur\(state\.template, v\)/.test(mobile) && /renderPreviewSoon\(\)/.test(mobile),
    'D 手机面板有同名滑块、双击复位与实时预览');
check(/deviceBgBlurOf\(t\)/.test(mobile) && /deviceBgPhotoLayer\(state\.template\)/.test(mobile)
    && /migrateDeviceBgBlur\(prevT\)/.test(mobile) && /id="btnDeviceBgOn"/.test(mobile)
    && /next\.deviceBgOn = nextLayout !== 'classic'/.test(mobile)
    && !/classic \? `<div class="device-chip-row">/.test(mobile),
    'D 手机面板回显同一默认值、开关三个版式常驻，换版式先迁移旧刻度');
check(read('mobile/www/js/device-schema.js') === read('src/shared/device-schema.js')
    && read('mobile/www/js/engine.js') === read('src/renderer/js/engine.js'),
    'D 手机端 schema / 引擎与桌面端同步');

// ── E. 引擎：经典版现画虚化底 + 拼图画布底纸接管 ────────────
check(/const classicBgOn = isClassicCard && template\.deviceBgOn === true && !canvasPaperOn && !skipPaper/.test(engine),
    'E 经典版背景模糊由开关触发，且让位给画布底纸');
check(/const bgLayer = \{ type: 'photo', x: 0, y: 0, w: 1, h: 1, fit: 'cover', zoom: 1, blur: 0\.03, role: 'bg' \}/.test(engine)
    && /photoSlot\(bgLayer, bgBlurScale\)/.test(engine) && /globalAlpha = 0\.72/.test(engine),
    'E 经典版整张画布铺虚化照片 + 半透明纸纱保住深色字');
check(/const skipBase = \(canvasBgActive\(template\) \|\| classicBgOn\) && !skipPaper/.test(engine),
    'E 经典版开背景模糊时首层米色纸 rect 让位');
check(/const canvasPaperOn = !skipPaper && canvasBgActive\(template\)/.test(engine)
    && /const mergeBgOff = !isClassicCard && template\.deviceBgOn === false/.test(engine)
    && /const skipBgPhotos = isDeviceCard && \(canvasPaperOn \|\| mergeBgOff\)/.test(engine)
    && /const skipBg = skipBgPhotos && pl && String\(pl\.role \|\| ''\)\.toLowerCase\(\) === 'bg'/.test(engine)
    && /if \(pl !== skip && !skipBg\) window\.AiLayers\.drawPhoto/.test(engine),
    'E 拼图版设画布底纸时跳过虚化底照片层（绘制与图层过滤两处都跳过）');
const panelAll = read('src/renderer/js/app-device-panel.js');
// 面板重排后改成「照片虚化 / 底纸」二选一：两栏互斥，分组本身随机型卡露出。
// 旧断言要求底纸分组一直摊开，会把低频控件重新塞回面板，已按新方案更新。
check(/if \(bg\) bg\.hidden = !on;/.test(panelAll)
    && /if \(blurPane\) blurPane\.hidden = !\(on && mode === 'blur'\)/.test(panelAll)
    && /if \(paperPane\) paperPane\.hidden = !\(on && mode === 'paper'\)/.test(panelAll)
    && /setDeviceBgMode\(mode\)/.test(panelAll) && !/paperless/.test(panelAll),
    'E 卡片背景随机型卡露出，照片虚化 / 底纸 两栏互斥');
const appAll = read('src/renderer/js/app.js');
check(/devMark\.id && cbgOn && this\.template\.deviceBgOn !== false/.test(appAll)
    && /this\.template\.deviceBgOn = false/.test(appAll),
    'E 三个版式一旦设定画布底纸，自动关闭背景模糊开关');
check(/if \(this\._deviceCanvasPaperActive\(\)\) this\._resetDeviceCanvasPaper\(\);/.test(panelAll),
    'E 开启背景模糊时清除画布底纸（有背景模糊时纸面失效）');
check(/const s = Math\.min\(cw \/ bmp\.naturalWidth, ch \/ bmp\.naturalHeight\) \* scale/.test(engine)
    && !/const s = Math\.max\(cw \/ bmp\.naturalWidth/.test(engine),
    'E 上传底图默认 contain 完整显示整张图（不再 cover 裁切）');
check(/lblCanvasBgScaleLabel/.test(read('src/renderer/js/app.js'))
    && /id="lblCanvasBgScaleLabel"/.test(read('src/renderer/index.html')),
    'E 底图模式下滑块改叫「底图浓淡 / 底图缩放」');

console.log(fails.length ? `\n共 ${fails.length} 项失败` : '\n全部通过');
process.exitCode = fails.length ? 1 : 0;
