// 稳定性契约：离屏渲染不再把共享 GL 画布交给调用方；UI ↔ 模板镜像没有"只写不读"的字段。
// 纯 Node 断言，接入 check:chain。
// 用法: node tools/test-stability.js
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) fails.push(label + (extra ? ': ' + extra : ''));
};

const color = read('src/renderer/js/app-color-grade.js');
const grade = read('src/renderer/js/app-grade.js');
const app = read('src/renderer/js/app.js');
const html = read('src/renderer/index.html');
const styles = read('src/renderer/js/engine-styles.js');
const elements = read('src/renderer/js/app-elements.js');
const engine = read('src/renderer/js/engine.js');
const puzzle = read('src/renderer/js/app-puzzle.js');
const exporter = read('src/renderer/js/app-export.js');
const state = read('src/renderer/js/app-state.js');
const yearPreset = JSON.parse(read('shared/presets/年度照片墙.json'));

console.log('稳定性契约');
console.log('─'.repeat(72));

// ── ① 共享 GL 画布：显式输出 + 不可重入 ──
check(color.indexOf('let glBusy = false') >= 0, '① 有 GL 忙碌标记');
check(color.indexOf('if (glBusy) return pass2d(') >= 0, '① 嵌套调用退回 2D，不碰共享 glc');
check(/finally\s*\{[\s\S]{0,40}glBusy = false;/.test(color), '① 异常路径也释放忙碌标记');
check(color.indexOf('passInto(src, p, w, h, lut, haze, sh, dest)') >= 0, '① 提供显式输出通道 passInto');
check(grade.indexOf('color.passInto(c, params, tw, th, lut, haze, shData, c)') >= 0,
    '① 烘焙主路径走 passInto，不再交出共享画布');
check(grade.indexOf('__qfsShared') >= 0, '① 老 QfsColor 的兼容回退仍在');

// ①b 调色档位：DOM id 只在 GRADE_FIELDS 声明一次（字段 + 控件 + 标签同源）
const decls = [];
const dre = /\{\s*k:\s*'([a-z]+)'[\s\S]*?domId:\s*'([A-Za-z0-9_]+)'[\s\S]*?labelId:\s*'([A-Za-z0-9_]+)'\s*\}/g;
let dm;
while ((dm = dre.exec(grade))) decls.push({ k: dm[1], dom: dm[2], label: dm[3] });
check(decls.length === 11, '①b GRADE_FIELDS 声明了 11 个档位（含中间调）', decls.length);
const missingDom = decls.filter((d) => html.indexOf(`id="${d.dom}"`) < 0).map((d) => d.k);
const missingLabel = decls.filter((d) => html.indexOf(`id="${d.label}"`) < 0).map((d) => d.k);
check(missingDom.length === 0, '①b 每个档位都有对应滑块', missingDom.join(', '));
check(missingLabel.length === 0, '①b 每个档位都有对应数值标签', missingLabel.join(', '));
check(!/ids\s*=\s*\{\s*exp:/.test(grade), '①b 不再另写一份 id 映射表');

// ①c 风格内建文字可编辑：注册表 id 必须在绘制处被 styleTextOf 包住
const styleIds = ['VINTAGE_EST', 'VINTAGE_TITLE', 'VHS_LOGO', 'VHS_SUB', 'VHS_SP', 'VHS_T120',
    'VHS_TIME', 'VHS_PLAY', 'VHS_TITLE', 'VHS_SUBTITLE'];
const unwrapped = styleIds.filter((id) => !new RegExp("styleTextOf\\(S,\\s*'" + id + "'").test(styles));
check(unwrapped.length === 0, '①c 每个内建字在绘制处都读覆盖值', unwrapped.join(', '));
check(styles.indexOf('styleTextHits(styleName, iw, ih, size, S)') >= 0, '①c 引擎导出命中框');
check(elements.indexOf('editStyleText(hit)') >= 0 && app.indexOf("el.kind === 'styleText'") >= 0,
    '①c 双击链路接到 styleText 覆盖');
check(app.indexOf('styleText: {}') >= 0, '①c 默认模板带空覆盖对象');

// ①d 年度照片墙：年份跟随 / 最少张数 / 实际列数 / 大字样式
check(yearPreset.puzzle.flowMinPhotos === 8 && yearPreset.puzzle.flowYear.auto === 1,
    '①d 预设默认 8 张起 + 年份跟随今年');
check(engine.indexOf('cfg.auto === 1 ? String(new Date().getFullYear())') >= 0,
    '①d 引擎按 auto 取当前年');
check(engine.indexOf("p && p.colsMode === 'custom'") >= 0 && engine.indexOf('function flowColsOf') >= 0,
    '①d 实际列数支持列数优先');
check(/cfg\.pos \|\| 'middle'/.test(engine) && /cfg\.opacity == null \? 100 : cfg\.opacity/.test(engine)
    && /cfg\.outline === 1/.test(engine), '①d 大字位置 / 透明度 / 只描边生效');
for (const fn of ['setWallAutoYear', 'setWallColor', 'setWallPos', 'setWallOpacity', 'setWallOutline', 'setWallColsMode']) {
    check(puzzle.indexOf(fn + '(') >= 0, `①d 有 ${fn}`);
}
for (const id of ['chkWallAuto', 'cpWallFrom', 'cpWallTo', 'selWallPos', 'slWallOpacity', 'chkWallOutline', 'chkWallColsPriority']) {
    check(html.indexOf(`id="${id}"`) >= 0, `①d 参数区有 #${id}`);
}

// ①g 个性签名：默认值（清框影 / 用户名）、记忆、最多 3 个的签名库
check(app.indexOf("SIG_MEMORY_KEY: 'qfs_signature_memory'") >= 0
    && app.indexOf("SIG_LIBRARY_KEY: 'qfs_signature_library'") >= 0
    && app.indexOf('SIG_LIBRARY_MAX: 3') >= 0, '①g 签名记忆/签名库存储键与上限');
check(/defaultSignatureText\(\)\s*\{[\s\S]{0,220}signatureMemory\(\)[\s\S]{0,120}profileSignatureName\(\)/.test(app),
    '①g 默认签名优先级：记忆 > 用户名 > 清框影');
check(html.indexOf('id="sigLibraryList"') >= 0 && html.indexOf('id="btnSaveSignature"') >= 0,
    '①g 面板有签名库与「存为常用」入口');

// ①e 拼图叠层：Logo / 文字转图片在拼图预览与导出里都要画，且导出尺寸跟着画布缩放
check(/function renderPuzzle[\s\S]{0,24000}drawOrderedUserElements\(ctx, app\.template/.test(engine),
    '①e 拼图渲染叠用户元素（Logo / 贴纸 / 自由文字）');
check(engine.indexOf('drawOrderedUserElements(ctx, app.template') >= 0
    && engine.indexOf('drawDraftText(ctx, app.template, ocw, och, textScl)') >= 0,
    '①e 拼图叠层走统一绘制入口，不另写一套');
check(/if \(k !== 1 && scaleElPix\(this\.template, k\)\) \{[\s\S]{0,260}_awaitFrameRender\(puzzle\)/.test(exporter),
    '①e 拼图导出同样按导出尺寸缩放元素');
check(!/if \(!puzzle && k !== 1/.test(exporter), '①e 不再跳过拼图的元素缩放');
check(/exportPuzzle\(\)[\s\S]{0,4000}_scaleElPix\(scaled, k\)/.test(puzzle),
    '①e 拼图面板「导出拼图」同样缩放元素');

// ①f 元素拖动高频路径：只刷新画面，不每帧全量同步 DOM/深拷贝模板
check(/onElementDragMove\(\)\s*\{[\s\S]{0,400}scheduleRender\(\)/.test(state)
    && state.indexOf('onElementDragMove() {') >= 0,
    '①f 拖动有独立轻量路径 onElementDragMove');
check(!/onElementDragMove\(\)\s*\{[\s\S]{0,500}(saveCurrentTemplate|syncModelFromUI)\(\)/.test(state),
    '①f 拖动轻量路径不落盘、不全量 syncModelFromUI');
const mvStart = elements.indexOf('moveElement(drag, x, y) {');
const mvEnd = elements.indexOf('photoRectEstimate()', mvStart);
const mvBody = (mvStart >= 0 && mvEnd > mvStart) ? elements.slice(mvStart, mvEnd) : '';
check((mvBody.match(/this\.onElementDragMove\(\)/g) || []).length >= 3,
    '①f moveElement 三个分支都走轻量路径');
check(mvBody && mvBody.indexOf('this.onSettingChanged()') < 0,
    '①f moveElement 不再逐帧 onSettingChanged');

// ── ② syncModelFromUI / refreshUI 镜像对拍 ──
// 条件：syncModelFromUI 里读到的每个 DOM id，在 app.js 里至少出现两次
// （一次是这里的读取，另一次必须在 refreshUI / 写入表里出现）。只加读取不加回写 = 漏镜像。
function functionBody(src, name) {
    const i = src.indexOf(name + '() {');
    if (i < 0) return '';
    const open = src.indexOf('{', i);
    let depth = 0;
    for (let k = open; k < src.length; k++) {
        if (src[k] === '{') depth++;
        else if (src[k] === '}') {
            depth--;
            if (!depth) return src.slice(open, k + 1);
        }
    }
    return '';
}
const sync = functionBody(app, 'syncModelFromUI');
const refresh = functionBody(app, 'refreshUI');
check(!!sync && sync.length > 1000, '② 找到 syncModelFromUI 函数体', sync.length);
check(!!refresh && refresh.length > 1000, '② 找到 refreshUI 函数体', refresh.length);

const ids = new Set();
const re = /\$\('([A-Za-z][A-Za-z0-9_]*)'\)/g;
let m;
while ((m = re.exec(sync))) ids.add(m[1]);
check(ids.size > 40, '② syncModelFromUI 覆盖了足够多的镜像字段', ids.size);

// 已知只读控件（不会在 refreshUI 里回写）：按需补充，补的时候必须在注释里写原因。
const READ_ONLY = new Set([]);
const oneSided = [];
for (const id of ids) {
    let n = 0, at = 0;
    while ((at = app.indexOf(id, at)) >= 0) { n++; at += id.length; }
    if (n < 2 && !READ_ONLY.has(id)) oneSided.push(`${id}(${n})`);
}
check(oneSided.length === 0, '② 每个 UI 读取字段都有对应回写', oneSided.join(', '));

// 反向：refreshUI 里直接写的 label 若从来没在别处被同步过，也要提示。
const labelIds = new Set();
const lre = /updateLabel\('(lbl[A-Za-z0-9_]*)'/g;
const refreshAndHelpers = app.slice(app.indexOf('refreshUI() {'));
while ((m = lre.exec(refreshAndHelpers))) labelIds.add(m[1]);
// 标签还可能在别的 JS 模块 / HTML 里被引用，不能只数 app.js。
const allSource = fs.readdirSync(path.join(ROOT, 'src', 'renderer', 'js'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => read(path.join('src', 'renderer', 'js', f)))
    .join('\n') + read('src/renderer/index.html');
// 历史遗留：DOM 已移除但 updateLabel 幂等无害，保留调用只为兼容旧脚本。
const LEGACY_LABELS = new Set(['lblBorderRadius', 'lblShadowOpacityL', 'lblGlowBlurL', 'lblGlowOpacityL']);
const orphanLabels = [];
for (const id of labelIds) {
    if (LEGACY_LABELS.has(id)) continue;
    let n = 0, at = 0;
    while ((at = allSource.indexOf(id, at)) >= 0) { n++; at += id.length; }
    if (n < 2) orphanLabels.push(`${id}(${n})`);
}
check(orphanLabels.length === 0, '② 数值标签至少有两处引用', orphanLabels.join(', '));

console.log('─'.repeat(72));
if (fails.length) {
    console.log(`失败 ${fails.length} 项：${fails.join(' / ')}`);
    process.exitCode = 1;
} else {
    console.log('✓ 稳定性契约全部通过');
}
