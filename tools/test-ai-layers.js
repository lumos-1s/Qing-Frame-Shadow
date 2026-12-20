// AI 自由图层渲染器单测：图元规范化 + 渲染调用 + 照片槽位尺寸（mock context，不依赖浏览器）。
// 用法: node tools/test-ai-layers.js
'use strict';

const path = require('path');
const L = require(path.join(__dirname, '..', 'src', 'renderer', 'js', 'app-ai-layers.js'));

const failures = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) failures.push(label);
};

// 1) 支持 6 种图元（photo 是照片槽位，不直接绘制）
check(L.TYPES.join(',') === 'rect,circle,line,text,image,photo', '支持 rect/circle/line/text/image/photo', L.TYPES.join(','));

// 2) normalize 过滤非法类型、保留合法
check(L.normalize({ type: 'rect', x: 0.1, w: 0.5 }) !== null, '合法 rect 通过');
check(L.normalize({ type: 'photo', x: 0.1, y: 0.1, w: 0.8, h: 0.8 }) !== null, '合法 photo 槽位通过');
check(L.normalize({ type: 'triangle' }) === null, '非法图元被过滤');
check(L.normalize(null) === null, 'null 被过滤');
check(L.normalize({ type: 'rect', x: 'abc' }).x === 0, '非数字坐标归零');

// 3) withAlpha：hex / rgba / 8 位 hex 都要认，未知格式不画黑
check(L.withAlpha('#ff0000', 0.5) === 'rgba(255,0,0,0.5)', 'hex+alpha → rgba', L.withAlpha('#ff0000', 0.5));
check(L.withAlpha('#0f0', 1) === 'rgba(0,255,0,1)', '短 hex 支持', L.withAlpha('#0f0', 1));
check(L.withAlpha('rgba(255, 0, 0, 0.5)', 1) === 'rgba(255,0,0,0.5)', 'rgba() 原样解析', L.withAlpha('rgba(255, 0, 0, 0.5)', 1));
check(L.withAlpha('rgba(255,0,0,0.5)', 0.5) === 'rgba(255,0,0,0.25)', 'rgba() 透明度相乘', L.withAlpha('rgba(255,0,0,0.5)', 0.5));
check(/^rgba\(255,0,0,0\.50/.test(L.withAlpha('#ff000080', 1)), '8 位 hex 支持', L.withAlpha('#ff000080', 1));
check(L.withAlpha('red', 0.5) === 'red', '未知格式原样返回（不画黑）', L.withAlpha('red', 0.5));

// 4) 渲染：mock ctx 记录调用，验证每种图元都真的画了；photo 不直接画
function mockCtx() {
    const calls = [];
    const noop = (name) => (...a) => calls.push([name, ...a]);
    const ctx = {
        calls, save: noop('save'), restore: noop('restore'), beginPath: noop('beginPath'),
        moveTo: noop('moveTo'), lineTo: noop('lineTo'), arc: noop('arc'), fill: noop('fill'),
        stroke: noop('stroke'), clip: noop('clip'), fillText: noop('fillText'),
        drawImage: noop('drawImage'), setLineDash: noop('setLineDash'),
        rect: noop('rect'), roundRect: noop('roundRect'),
        fillRect: (...a) => calls.push(['fillRect', ...a, ctx.fillStyle]),
        translate: noop('translate'), rotate: noop('rotate'),
        measureText: (s) => ({ width: String(s).length * 10 }),
        createLinearGradient: (x0, y0, x1, y1) => {
            const stops = [];
            return { addColorStop: (p, c) => stops.push(String(c)), __grad: [x0, y0, x1, y1], __stops: stops };
        },
        font: '', fillStyle: '', strokeStyle: '', lineWidth: 0,
        textAlign: '', textBaseline: '', globalAlpha: 1,
        shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0
    };
    return ctx;
}
const ctx = mockCtx();
L.render(ctx, [
    { type: 'rect', x: 0.1, y: 0.1, w: 0.8, h: 0.8, fill: '#ffffff' },
    { type: 'circle', cx: 0.5, cy: 0.3, r: 0.1, fill: '#123456' },
    { type: 'line', x1: 0, y1: 0.5, x2: 1, y2: 0.5, color: '#000000', width: 2 },
    { type: 'photo', x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
    { type: 'text', x: 0.5, y: 0.9, text: '你好', size: 0.05, color: '#ffffff' }
], 1000, 1200);
const fillCount = ctx.calls.filter((c) => c[0] === 'fill').length;
const strokeCount = ctx.calls.filter((c) => c[0] === 'stroke').length;
const hasText = ctx.calls.filter((c) => c[0] === 'fillText').map((c) => c[1]).join('');
check(fillCount >= 2, 'rect + circle 都执行了 fill', 'fill=' + fillCount);
check(strokeCount >= 1, 'line 执行了 stroke', 'stroke=' + strokeCount);
check(/你好/.test(hasText), 'text 绘制了内容', hasText);
check(L.findPhotoIndex([{ type: 'rect' }, { type: 'photo' }, { type: 'text' }]) === 1, 'findPhotoIndex 找到槽位');

// 5) 非法图层不崩溃
let threw = false;
try { L.render(mockCtx(), [{ type: 'bogus' }, null, { type: 'rect', w: 0 }], 100, 100); } catch (e) { threw = true; }
check(!threw, '非法/空图层不抛异常', String(threw));

// 6) 长文字折行 + 不溢出：用不同 y 判断行数（逐字绘制后 fillText 次数=字数，不能再拿次数当行数）
const ctx2 = mockCtx();
const longText = '这是一段非常非常长的文字用来测试自动折行是否会超出画布边界清框影';
L.render(ctx2, [{ type: 'text', x: 0.5, y: 0.5, text: longText, size: 0.05, align: 'center', maxW: 0.5 }], 400, 600);
const drawn = ctx2.calls.filter((c) => c[0] === 'fillText');
const lineCount = new Set(drawn.map((c) => Math.round(c[3] * 100))).size;
check(lineCount >= 2, '超长文字被折成多行', '行数=' + lineCount);
const inside = drawn.every((c) => c[2] >= 0 && c[2] <= 400 && c[3] >= 0 && c[3] <= 600);
check(inside, '每行文字坐标都落在画布内', JSON.stringify(drawn.slice(0, 2)));

// 7) AI 把 size 写成像素（24）或超大比例：硬夹到 20% 画布高
const ctx3 = mockCtx();
L.render(ctx3, [{ type: 'text', x: 0.5, y: 0.5, text: '巨大文字', size: 24, align: 'center', maxW: 0.8 }], 400, 600);
const fontPx = parseFloat((/(\d+(?:\.\d+)?)px/.exec(ctx3.font) || [])[1] || '0');
check(fontPx > 0 && fontPx <= 600 * 0.2 + 0.5, '像素字号被硬夹到 20% 画布高', 'font=' + ctx3.font);

// 8) 照片槽位：画布比例按槽位/照片比例算，预览 maxEdge 生效
const f = L.computeFrameSize(400, 500, [{ type: 'photo', x: 0.1, y: 0.1, w: 0.8, h: 0.8 }], {});
const slotAspect = (f.slot.w * f.W) / (f.slot.h * f.H);
check(Math.abs(slotAspect - 400 / 500) < 0.01, '照片槽位像素比例=照片比例（不拉伸）', 'slot=' + slotAspect.toFixed(3));
const small = L.computeFrameSize(4000, 5000, [{ type: 'photo', x: 0.1, y: 0.1, w: 0.8, h: 0.8 }], { maxEdge: 320 });
check(Math.max(small.W, small.H) <= 320, '预览 maxEdge 限制长边', small.W + 'x' + small.H);
check(L.computeFrameSize(400, 500, [{ type: 'photo' }], {}).photoIndex === 0, 'computeFrameSize 返回槽位索引');

// 9) 画布直接编辑的几何：包围盒 / 命中（从上到下）/ 移动 / 缩放
const layers = [
    { type: 'rect', x: 0.1, y: 0.1, w: 0.8, h: 0.8, fill: '#fff' },
    { type: 'photo', x: 0.15, y: 0.15, w: 0.7, h: 0.6 },
    { type: 'text', x: 0.5, y: 0.85, text: 'DATE', size: 0.05, align: 'center', maxW: 0.8 }
];
const rb = L.layerBounds(ctx, layers[0], 1000, 800);
check(Math.abs(rb.x - 100) < 0.01 && Math.abs(rb.y - 80) < 0.01 && Math.abs(rb.w - 800) < 0.01,
    'layerBounds 把框类比例换算成像素', JSON.stringify(rb));
const tb = L.layerBounds(ctx, layers[2], 1000, 800);
check(tb.w > 0 && tb.h > 0 && tb.x >= 0 && tb.x + tb.w <= 1000,
    'layerBounds 用文字布局算出真实可见框', JSON.stringify(tb));
const hitText = L.hitTest(ctx, layers, 500, 680, 1000, 800, 4);
check(hitText && hitText.index === 2 && hitText.layer.type === 'text',
    'hitTest 命中上层文字（不是它的下层）', JSON.stringify(hitText && hitText.index));
const hitPhoto = L.hitTest(ctx, layers, 500, 400, 1000, 800, 4);
check(hitPhoto && hitPhoto.index === 1 && hitPhoto.layer.type === 'photo',
    'hitTest 命中照片槽位', JSON.stringify(hitPhoto && hitPhoto.index));
check(!L.hitTest(ctx, layers, 5, 5, 1000, 800, 0), 'hitTest 画布空白处未命中');

const mv = { type: 'photo', x: 0.15, y: 0.15, w: 0.7, h: 0.6 };
L.setLayerCenter(mv, 600, 400, 1000, 800);
check(Math.abs((mv.x + mv.w / 2) - 0.6) < 1e-6 && Math.abs((mv.y + mv.h / 2) - 0.5) < 1e-6,
    'setLayerCenter 按中心写回比例坐标（可拖动照片槽位）', JSON.stringify(mv));
const tx = { type: 'text', x: 0.5, y: 0.8, text: 'A', size: 0.05 };
L.moveLayer(tx, 100, -80, 1000, 800);
check(Math.abs(tx.x - 0.6) < 1e-6 && Math.abs(tx.y - 0.7) < 1e-6,
    'moveLayer 按像素位移换算成比例位移', JSON.stringify(tx));
const sc = { type: 'rect', x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
const scCenter = L.layerCenter(sc, 1000, 800);
L.scaleLayer(sc, 2, 1000, 800);
const scAfter = L.layerCenter(sc, 1000, 800);
check(Math.abs(sc.w - 0.8) < 1e-6 && Math.abs(scCenter.x - scAfter.x) < 1e-6,
    'scaleLayer 放大框类尺寸且中心不漂移', JSON.stringify(sc));
const st = { type: 'text', x: 0.5, y: 0.5, text: 'A', size: 0.05 };
L.scaleLayer(st, 1.5, 1000, 800);
check(st.size > 0.05 && st.size <= 0.2, 'scaleLayer 缩放文字字号', String(st.size));

// 17) 机型卡片画布比例：改比例只延展画布，卡片基准框保持原尺寸居中（相机不被拉伸）
const box23 = L.deviceCanvasBox(1333, 2000, '2:3', 6000);
check(box23.W === 1333 && box23.H === 2000 && box23.offX === 0 && box23.offY === 0,
    '机型 2:3 默认不延展', JSON.stringify(box23));
const box11 = L.deviceCanvasBox(1333, 2000, '1:1', 6000);
check(box11.W === 2000 && box11.H === 2000 && box11.baseW === 1333 && box11.baseH === 2000
    && box11.offX === Math.round((2000 - 1333) / 2) && box11.offY === 0,
    '机型改 1:1：只横向延展并居中，基准框尺寸不变', JSON.stringify(box11));
const box169 = L.deviceCanvasBox(1333, 2000, '16:9', 6000);
check(box169.W === Math.round(2000 * 16 / 9) && box169.H === 2000
    && box169.baseW === 1333 && box169.baseH === 2000,
    '机型改 16:9：画布变宽，基准框不变', JSON.stringify(box169));
const box916 = L.deviceCanvasBox(1333, 2000, '9:16', 6000);
check(box916.W === 1333 && box916.H === Math.round(1333 / (9 / 16))
    && box916.baseW === 1333 && box916.baseH === 2000 && box916.offY > 0,
    '机型改 9:16：画布变高，基准框居中', JSON.stringify(box916));
const boxCap = L.deviceCanvasBox(4000, 6000, '16:9', 6000);
check(Math.max(boxCap.W, boxCap.H) === 6000 && Math.abs(boxCap.W / boxCap.H - 16 / 9) < 0.002
    && Math.abs(boxCap.baseW / boxCap.baseH - 4000 / 6000) < 0.002,
    '延展后超长边上限时整体等比缩回，比例不失真', JSON.stringify(boxCap));

// 18) fit:auto 展示框：横图进竖槽自动撑宽（不再缩成一小条），竖图保持原槽完整显示
const autoSlot = L.photoSlot({ type: 'photo', x: 0.13, y: 0.05, w: 0.74, h: 0.74, fit: 'auto' }, 1);
const lb = L.autoPhotoBox(autoSlot, 6000, 4000, 2000, 3000);
check(lb.grown && lb.fit === 'contain' && Math.abs(lb.w - 1820) < 0.5 && Math.abs(lb.h - 1820 / 1.5) < 0.5
    && Math.abs((lb.x + lb.w / 2) - 1000) < 0.01, '横图进竖槽自动撑宽(91%画布)且居中', JSON.stringify(lb));
const lbp = L.autoPhotoBox(autoSlot, 4000, 6000, 2000, 3000);
check(!lbp.grown && Math.abs(lbp.w - 0.74 * 2000) < 0.01 && Math.abs(lbp.h - 0.74 * 3000) < 0.01,
    '竖图进竖槽保持原槽完整显示', JSON.stringify(lbp));
const bgBasis = L.photoSlot({ type: 'photo', x: 0, y: 0, w: 1, h: 1, fit: 'auto', fitBasis: [2, 3] }, 1);
const lbB = L.autoPhotoBox(bgBasis, 6000, 4000, 2000, 3000);
check(!lbB.grown && lbB.fit === null, '带 fitBasis 的虚化底片不参与撑宽', JSON.stringify(lbB));
// drawPhoto 按撑大后的框绘制：2:3 画布 3000 高、3:2 横图 → 绘制宽 1820（不再只有 1480）
const dctx = mockCtx();
L.drawPhoto(dctx, { naturalWidth: 6000, naturalHeight: 4000 }, 2000, 3000, L.photoSlot({ x: 0.13, y: 0.05, w: 0.74, h: 0.74, fit: 'auto' }, 1));
const dimg = dctx.calls.find((c) => c[0] === 'drawImage');
check(!!dimg && Math.abs(dimg[4] - 1820) < 0.6 && Math.abs(dimg[5] - 1820 / 1.5) < 0.6,
    'drawPhoto 横图按撑宽后的展示框绘制', dimg ? dimg.slice(4, 6).join('x') : 'none');

// 19) fit:smart（机身屏幕槽）：横图铺满屏幕，竖图/方图完整显示，不再被裁成一条
check(L.photoSlot({ type: 'photo', fit: 'smart' }, 1).fit === 'smart', 'photoSlot 保留 smart 适配值');
const sScreen = { fit: 'smart' };
check(L.resolvePhotoFit(sScreen, 1080, 1920, 200, 80) === 'contain', 'smart: 竖图进横屏 → 完整显示(contain)',
    L.resolvePhotoFit(sScreen, 1080, 1920, 200, 80));
check(L.resolvePhotoFit(sScreen, 1600, 1000, 200, 80) === 'cover', 'smart: 横图进横屏 → 铺满屏幕(cover)',
    L.resolvePhotoFit(sScreen, 1600, 1000, 200, 80));
check(L.resolvePhotoFit(sScreen, 1000, 1000, 200, 80) === 'contain', 'smart: 方图进横屏 → 完整显示(contain)',
    L.resolvePhotoFit(sScreen, 1000, 1000, 200, 80));
// drawPhoto：竖图在 200x150 屏幕槽里按 contain 画成 75x150（整张都在槽内）。
// 原图优先：不再铺同图虚化垫底（用户要求显示原图），屏幕槽里的原始方向就是原图本身。
const sctx = mockCtx();
L.drawPhoto(sctx, { naturalWidth: 1000, naturalHeight: 2000 }, 2000, 3000,
    L.photoSlot({ x: 0.1, y: 0.05, w: 0.1, h: 0.05, fit: 'smart' }, 1));
const simgs = sctx.calls.filter((c) => c[0] === 'drawImage');
const sfg = simgs[0];
check(simgs.length === 1 && !!sfg && Math.abs(sfg[4] - 75) < 0.6 && Math.abs(sfg[5] - 150) < 0.6,
    'drawPhoto smart 竖图只画原图完整显示(75x150)，不再虚化垫底', simgs.length + ' draws: ' + (sfg ? sfg.slice(4, 6).join('x') : 'none'));
// 横图 smart → cover 铺满，不需要垫底（单次绘制，尺寸 ≥ 槽位）
const hctx = mockCtx();
L.drawPhoto(hctx, { naturalWidth: 1600, naturalHeight: 1000 }, 2000, 3000,
    L.photoSlot({ x: 0.1, y: 0.05, w: 0.1, h: 0.05, fit: 'smart' }, 1));
const himgs = hctx.calls.filter((c) => c[0] === 'drawImage');
check(himgs.length === 1 && himgs[0][4] >= 199.5 && himgs[0][5] >= 149.5,
    'drawPhoto smart 横图直接铺满屏幕(无垫底)', himgs.length + ' draws: ' + (himgs[0] ? himgs[0].slice(4, 6).join('x') : 'none'));

// 20) 联动屏幕槽（link）：机身竖放转 90° 后槽位 rotate=90，槽内原图自动抵消旋转保持正立，
//     竖图整张放进转竖后的屏幕（局部 100x200 → 视觉 200x100? 实际视觉=竖槽 100 宽 200 高）
const lkSlot = L.photoSlot({ x: 0.1, y: 0.05, w: 0.1, h: 0.05, fit: 'contain', rotate: 90, link: { role: 'gear' } }, 1);
check(lkSlot.linked === true && lkSlot.rotate === 90, 'photoSlot 保留 linked/rotate 标记', lkSlot.linked + '/' + lkSlot.rotate);
const lctx = mockCtx();
L.drawPhoto(lctx, { naturalWidth: 1000, naturalHeight: 2000 }, 2000, 3000, lkSlot);
const limgs = lctx.calls.filter((c) => c[0] === 'drawImage');
const lrot = lctx.calls.filter((c) => c[0] === 'rotate');
check(limgs.length === 1 && Math.abs(limgs[0][4] - 100) < 0.6 && Math.abs(limgs[0][5] - 200) < 0.6,
    '联动槽竖放：竖图整张放进竖屏(局部 100x200)，不裁不垫底',
    limgs.length + ' draws: ' + (limgs[0] ? limgs[0].slice(4, 6).join('x') : 'none'));
check(lrot.length === 2 && Math.abs(lrot[0][1] - Math.PI / 2) < 1e-6 && Math.abs(lrot[1][1] + Math.PI / 2) < 1e-6,
    '联动槽竖放：槽位 +90°、槽内反向转 -90° 抵消，原图保持正立',
    lrot.map((c) => c[1].toFixed(4)).join(','));
// 屏幕图角度按「可见角度」生效：photoRot=90 抵消槽位 90 后槽内不再额外旋转
const lkSlot2 = L.photoSlot({ x: 0.1, y: 0.05, w: 0.1, h: 0.05, fit: 'contain', rotate: 90, photoRot: 90, link: { role: 'gear' } }, 1);
const lctx2 = mockCtx();
L.drawPhoto(lctx2, { naturalWidth: 1000, naturalHeight: 2000 }, 2000, 3000, lkSlot2);
const lrot2 = lctx2.calls.filter((c) => c[0] === 'rotate');
check(lrot2.length === 1 && Math.abs(lrot2[0][1] - Math.PI / 2) < 1e-6,
    '联动槽屏幕图角度按可见角度生效(photoRot=90 时槽内不再额外补转)', lrot2.length);

// 屏幕未填满时露「原来的黑色屏幕」：linked 槽先铺 LCD 熄屏底（深黑渐变 + 极淡反光），
// 再叠完整原图；cover 时照片铺满会盖住黑底，contain 时留白就是相机屏幕本身。
const lfills = lctx.calls.filter((c) => c[0] === 'fillRect');
const ldrawIdx = lctx.calls.findIndex((c) => c[0] === 'drawImage');
check(lfills.length === 2 && lfills.every((c) => lctx.calls.indexOf(c) < ldrawIdx),
    '联动屏幕槽先铺 LCD 黑屏底(深黑+反光)再画原图', lfills.length + ' fills');
check(lfills.length && lfills[0][5] && lfills[0][5].__stops
    && lfills[0][5].__stops.some((s) => /#0[358]|#131820/i.test(s)),
    'LCD 黑屏底用深黑渐变(不是画布底色)', JSON.stringify(lfills[0] && lfills[0][5] && lfills[0][5].__stops));
const nctx = mockCtx();
L.drawPhoto(nctx, { naturalWidth: 1000, naturalHeight: 2000 }, 2000, 3000,
    L.photoSlot({ x: 0.1, y: 0.05, w: 0.1, h: 0.05, fit: 'contain' }, 1));
check(nctx.calls.filter((c) => c[0] === 'fillRect').length === 0,
    '非联动照片槽不铺黑屏底（继续露画布底色）');

// ── 品牌词分段样式：品牌字体/色只作用于开头品牌词，型号后缀保持原样 ──
// 记录每次 fillText 当时的 font / fillStyle，验证分段确实换了字和色。
function brandCtx() {
    const calls = [];
    const noop = (name) => (...a) => calls.push([name, ...a]);
    const ctx = {
        calls, save: noop('save'), restore: noop('restore'), beginPath: noop('beginPath'),
        rect: noop('rect'), clip: noop('clip'),
        fillText: (ch, x, y) => calls.push(['fillText', ch, x, y, ctx.font, ctx.fillStyle]),
        measureText: (s) => ({ width: String(s).length * 10 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        font: '', fillStyle: '', textAlign: '', textBaseline: '', globalAlpha: 1
    };
    return ctx;
}
const brandLayer = (text, on) => ({ type: 'text', x: 0.1, y: 0.5, text, size: 0.05,
    color: '#202523', font: 'sans-serif', weight: 600, brandStyle: on, maxW: 0.9 });

const bc = brandCtx();
L.drawText(bc, brandLayer('NIKON Z6 III', true), 1000, 1200);
const bfills = bc.calls.filter((c) => c[0] === 'fillText');
const joined = bfills.map((c) => c[1]).join('');
check(joined === 'NIKON Z6 III', '品牌分段：所有字符都画出来且顺序不变', joined);
const brandChars = bfills.filter((c) => c[1] !== ' ').slice(0, 5);
const bodyChars = bfills.filter((c) => c[1] !== ' ').slice(5);
check(brandChars.every((c) => /Arial Black/.test(c[4]) && c[5].toLowerCase() === 'rgba(166,124,0,1)'),
    '品牌词 NIKON 用尼康粗黑字体栈 + 压暗品牌黄', JSON.stringify(brandChars[0] && brandChars[0].slice(4, 6)));
check(bodyChars.every((c) => /sans-serif/.test(c[4]) && c[5].toLowerCase() === 'rgba(32,37,35,1)'),
    '型号后缀 Z6 III 仍是原字体 + 深墨绿', JSON.stringify(bodyChars[0] && bodyChars[0].slice(4, 6)));

// 换品牌：SONY 应切到衬线字体 + 近黑，证明识别是按 text 内容走的
const sonyCtx = brandCtx();
L.drawText(sonyCtx, brandLayer('SONY A7 II', true), 1000, 1200);
const sfill = sonyCtx.calls.filter((c) => c[0] === 'fillText').slice(0, 4);
check(sfill.every((c) => /Georgia/.test(c[4]) && c[5].toLowerCase() === 'rgba(26,26,26,1)'),
    '换品牌 SONY 自动切衬线字体 + 近黑', JSON.stringify(sfill[0] && sfill[0].slice(4, 6)));

// 关闭 brandStyle：整行都用原字体色（连字路径，整行一次 fillText）
const oc = brandCtx();
L.drawText(oc, brandLayer('NIKON Z6 III', false), 1000, 1200);
const ofill = oc.calls.filter((c) => c[0] === 'fillText');
check(ofill.length === 1 && /sans-serif/.test(ofill[0][4]) && ofill[0][5].toLowerCase() === 'rgba(32,37,35,1)',
    'brandStyle 关闭时整行原字体色（不误伤非品牌文字）', JSON.stringify(ofill[0] && ofill[0].slice(4, 6)));

// 居中时品牌段+型号段的总宽参与对齐，中心不因为换字体而漂移
const lc = mockCtx();
const lm = L.textLayout(lc, brandLayer('NIKON Z6 III', true), 1000, 1200);
check(lm && lm.brand && lm.brand.key === 'NIKON' && lm.perLine[0].base === 0,
    'textLayout 返回品牌分段信息且首行 base=0', JSON.stringify(lm && lm.brand));

// ── ④ 预旋转照片 LRU 缓存：同图同角度命中、换角度重建、换图隔离、清空后重建 ──
// mock 一个最小 document，让缓存分支启用（Node 默认无 document 走实时旋转 fallback）。
const savedDocument = global.document;
let created = 0;
global.document = {
    createElement(tag) {
        if (tag !== 'canvas') return {};
        created++;
        const cv = { width: 0, height: 0, _ops: [] };
        cv.getContext = () => ({
            set imageSmoothingEnabled(v) {}, set imageSmoothingQuality(v) {},
            translate: (...a) => cv._ops.push(['translate', ...a]),
            rotate: (...a) => cv._ops.push(['rotate', ...a]),
            drawImage: (...a) => cv._ops.push(['drawImage', ...a])
        });
        return cv;
    }
};
const rotImg = { naturalWidth: 3000, naturalHeight: 2000 };
const rotSlot = { x: 0.1, y: 0.1, w: 0.3, h: 0.3, fit: 'cover', rotate: 0, photoRot: 90 };
const rotCtx = () => { const c = mockCtx(); return c; };

created = 0;
L.clearRotationCache();
L.drawPhoto(rotCtx(), rotImg, 1000, 1500, rotSlot);
check(created === 1, '④ 首次旋转生成 1 张预旋转位图', 'created=' + created);
L.drawPhoto(rotCtx(), rotImg, 1000, 1500, rotSlot);
check(created === 1, '④ 同图同角度命中缓存(不再生成)', 'created=' + created);
// 换角度：photoRot 90→270，应再生成一张
rotSlot.photoRot = 270;
L.drawPhoto(rotCtx(), rotImg, 1000, 1500, rotSlot);
check(created === 2, '④ 换角度重建缓存', 'created=' + created);
// 换图：另一张图同角度，应再生成一张（按图对象隔离）
const rotImg2 = { naturalWidth: 2000, naturalHeight: 1000 };
L.drawPhoto(rotCtx(), rotImg2, 1000, 1500, rotSlot);
check(created === 3, '④ 换图隔离(不命中旧图缓存)', 'created=' + created);
// 清空后重建
L.clearRotationCache();
L.drawPhoto(rotCtx(), rotImg, 1000, 1500, rotSlot);
check(created === 4, '④ clearRotationCache 后重新生成', 'created=' + created);
// 同尺寸换图：另一张图与 rotImg 尺寸完全相同（同一相机常见），但必须是不同位图。
// 旧键只有「角度|宽x高」，这里会命中 rotImg 的缓存，屏幕里继续显示旧照片。
const rotImgSameDim = { naturalWidth: 3000, naturalHeight: 2000 };
rotSlot.photoRot = 270;
L.drawPhoto(rotCtx(), rotImgSameDim, 1000, 1500, rotSlot);
check(created === 5, '④ 同尺寸换图仍重建缓存（键含图片身份）', 'created=' + created);
// 换回原图同角度：应命中原图自己的缓存，不重新生成
L.drawPhoto(rotCtx(), rotImg, 1000, 1500, rotSlot);
check(created === 5, '④ 原图缓存未被同尺寸新图挤掉（仍命中）', 'created=' + created);
// 缓存路径与实时路径视觉等价：drawImage 目标框应一致（mock 主 ctx 记录）
rotSlot.photoRot = 90;
const equivCtx = mockCtx();
L.drawPhoto(equivCtx, rotImg, 1000, 1500, rotSlot);
const equivImg = equivCtx.calls.filter((c) => c[0] === 'drawImage').pop();
check(!!equivImg && equivImg[1] && equivImg[4] > 0 && equivImg[5] > 0,
    '④ 缓存命中时直接 drawImage 预旋转图(不再 ctx.rotate)', equivImg ? [equivImg[4], equivImg[5]].map((v) => v.toFixed(1)).join('x') : 'none');
const equivRot = equivCtx.calls.filter((c) => c[0] === 'rotate');
check(equivRot.length === 0, '④ 缓存命中路径无实时 rotate 调用', equivRot.length);

// ㉕ 机型卡片屏幕洞：竖图/旋转图完整显示 + LCD 黑底（用户截图「竖图被裁成一条」）
// smart 判定必须按可见方向：横图转 90° 变竖图，进横屏要 contain 完整显示，不能误判 cover 裁成一条。
const rotScreenFit = { fit: 'smart', photoRot: 90 };
check(L.resolvePhotoFit(rotScreenFit, 1600, 1000, 480, 198) === 'contain',
    '㉕ smart: 横图转90°进横屏 → 完整显示(contain)',
    L.resolvePhotoFit(rotScreenFit, 1600, 1000, 480, 198));
check(L.resolvePhotoFit({ fit: 'smart', photoRot: 180 }, 1600, 1000, 480, 198) === 'cover',
    '㉕ smart: 横图转180°仍是横图 → 铺满(cover)');
check(L.resolvePhotoFit({ fit: 'smart', photoRot: 270 }, 1600, 1000, 480, 198) === 'contain',
    '㉕ smart: 横图转270°进横屏 → 完整显示(contain)');
// photoSlot 透传 lcd 标记
check(L.photoSlot({ type: 'photo', fit: 'smart', lcd: true }, 1).lcd === true, '㉕ photoSlot 透传 lcd 标记');
// lcd 槽铺 LCD 熄屏黑底：fillRect 里应出现深黑渐变（linked 之外的第二条铺底路径）
const lcdCtx = mockCtx();
L.drawPhoto(lcdCtx, { naturalWidth: 1000, naturalHeight: 1600 }, 2000, 1200,
    L.photoSlot({ x: 0.1, y: 0.05, w: 0.1, h: 0.05, fit: 'smart', lcd: true }, 1));
const lcdFills = lcdCtx.calls.filter((c) => c[0] === 'fillRect');
check(lcdFills.length >= 2, '㉕ lcd 槽 contain 留白铺了 LCD 黑底(渐变+反光)', 'fillRect=' + lcdFills.length);
// 普通非 linked 非 lcd 槽不铺黑底（保持旧行为）
const plainCtx = mockCtx();
L.drawPhoto(plainCtx, { naturalWidth: 1000, naturalHeight: 1600 }, 2000, 1200,
    L.photoSlot({ x: 0.1, y: 0.05, w: 0.1, h: 0.05, fit: 'cover' }, 1));
check(plainCtx.calls.filter((c) => c[0] === 'fillRect').length === 0,
    '㉕ 普通照片槽不铺 LCD 黑底');

if (savedDocument === undefined) delete global.document;
else global.document = savedDocument;

console.log(failures.length ? `\n未通过 ${failures.length} 项：${failures.join(', ')}` : '\nALL PASS');
process.exitCode = failures.length ? 1 : 0;
