// 机型版式编译器（shared/device-layouts）的纯 Node 回归：
// 左右拼把机身逆时针放倒 90°（机身与屏幕洞都得跟着转、洞不许跑出机身）、
// 文案行可勾选（少一行就整块重新居中，不留挖空的行）、
// 旋转只在 image/photo 层的 rotate 上生效（没写的层逐像素不变）。
// 用法: node tools/test-device-layouts.js
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEVICES = path.join(ROOT, 'src', 'renderer', 'assets', 'devices');
const L = require('../src/shared/device-layouts');
const A = require('../src/renderer/js/app-ai-layers');

const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) fails.push(label + (extra ? ': ' + extra : ''));
};
const near = (a, b, tol, label) => {
    const ok = Number.isFinite(a) && Math.abs(a - b) <= tol;
    check(ok, label, ok ? '' : `got ${a}, want ${b}±${tol}`);
};
const r4 = (v) => Math.round(Number(v) * 10000) / 10000;

const { imageSize } = require(path.join(ROOT, 'src', 'main', 'image-size.js'));
function imageDim(p) {
    try {
        const d = imageSize(p);
        return d && d.width > 0 && d.height > 0 ? { w: d.width, h: d.height } : null;
    } catch (_) { return null; }
}

// 读库里真正在的机型（有人手删过文件，测试不能写死某台）
const devices = [];
for (const f of fs.readdirSync(DEVICES).filter((n) => /\.json$/i.test(n))) {
    const id = f.replace(/\.json$/i, '');
    let t = null;
    try { t = JSON.parse(fs.readFileSync(path.join(DEVICES, f), 'utf8')); } catch (_) { continue; }
    if (L.VARIANTS.indexOf(String(t.variant || '').toLowerCase()) >= 0) continue;
    if (!Array.isArray(t.layers) || !t.layers.some((l) => l && l.type === 'photo')) continue;
    const img = t.layers.find((l) => l && l.type === 'image');
    const asset = img && img.src ? path.basename(img.src) : '';
    const size = asset ? imageDim(path.join(DEVICES, asset)) : null;
    devices.push({ id, template: t, size, name: id, brand: '', model: '' });
}
check(devices.length >= 5, '库里有多台可编译的经典机型', String(devices.length));

// 旋转 90° 之后「看得见的那一块」：中心不变、像素宽高互换（按画布高/宽 SIDE_ASPECT 换算回分数）
const seenBox = (l) => {
    const S = L.canvasAspect(L.SIDE_RATIO) || 1;
    const rot = Math.abs(Math.round(Number(l.rotate) || 0)) % 180 === 90;
    if (!rot) return { x: l.x, y: l.y, w: l.w, h: l.h };
    const w = r4(l.h * S), h = r4(l.w / S);
    return { x: r4(l.x + l.w / 2 - w / 2), y: r4(l.y + l.h / 2 - h / 2), w, h };
};
const inside = (a, b) => a.x >= b.x - 1e-4 && a.y >= b.y - 1e-4
    && a.x + a.w <= b.x + b.w + 1e-4 && a.y + a.h <= b.y + b.h + 1e-4;

// ── ① 左右拼：普通机身逆时针倒 90°，大疆/影石这类相机保持正立；洞都在机身里、右半完整 ──
{
    let bad = '';
    let uprightN = 0, rotatedN = 0;
    for (const d of devices) {
        const t = L.buildSideTemplate(d.template, d.size, d);
        if (!t) { bad = d.id + ' 无结果'; break; }
        const img = t.layers.find((l) => l && l.type === 'image');
        const hole = t.layers.find((l) => l && l.type === 'photo' && !l.role && (l.x || 0) < 0.49);
        if (!img || !hole) { bad = d.id + ' 缺机身/洞'; break; }
        const upright = L.sideKeepsUpright(d.template, d);
        if (upright) uprightN++; else rotatedN++;
        if (upright) {
            // 大疆 / 影石 / GoPro：不放倒，机身不带 rotate，屏幕洞直接按原方向映射
            if (img.rotate) { bad = d.id + ' 这类相机不该旋转'; break; }
        } else if (img.rotate !== -90) { bad = d.id + ' 机身没转'; break; }
        // 屏幕里的照片要正着看：机身倒，内容不跟着倒
        if (hole.rotate != null) { bad = d.id + ' 屏幕里的照片还跟着机身转'; break; }
        if (t.canvasRatio !== '4:3' || t.variant !== 'side') { bad = d.id + ' 版式/比例不对'; break; }
        // 左右各取一半：左右两栏各占画布宽 0.5，四个竖向槽位上下贴边
        const halves = t.layers.filter((l) => l && l.type === 'photo');
        if (!halves.some((l) => l.x === 0 && l.w === 0.5 && l.y === 0 && l.h === 1)
            || !halves.some((l) => l.x === 0.5 && l.w === 0.5 && l.y === 0 && l.h === 1)) {
            bad = d.id + ' 左右没有各占一半'; break;
        }
        if (!inside(hole, seenBox(img))) { bad = d.id + ' 洞跑出机身'; break; }
        // 洞与屏幕比例：放倒时是屏幕像素比例的倒数（屏幕变竖），正立时就是屏幕本身的比例
        const screen = d.template.layers.find((l) => l && l.type === 'photo' && !l.role);
        const aspect = L.canvasAspect(d.template.canvasRatio) || 1;
        const want = upright
            ? (screen.w / screen.h) / aspect
            : aspect / (screen.w / screen.h);
        // 洞存的是 0..1 画布分数；4:3 画布下要按画布高/宽换算回像素比例再比
        const holePixelRatio = (hole.w / hole.h) / (L.canvasAspect(t.canvasRatio) || 1);
        if (Math.abs(holePixelRatio / want - 1) > 0.02) { bad = d.id + ' 洞的比例与屏幕不符'; break; }
        // 右半：一张模糊纸 + 一张完整照片（顺序不能反，否则纸会盖住照片）
        const right = t.layers.filter((l) => l && l.type === 'photo' && (l.x || 0) >= 0.49);
        if (right.length !== 2) { bad = d.id + ' 右半层数不对'; break; }
        if (!(right[0].role === 'bg' && right[0].fit === 'cover' && right[0].zoom === 1 && right[0].blur > 0)) {
            bad = d.id + ' 右半模糊纸没有按 cover 铺满'; break;
        }
        if (right[1].fit !== 'contain') { bad = d.id + ' 右半照片不是完整显示'; break; }
        // 左半：柔焦背景纸也只铺一层 cover（auto 会叠成「垫底 + 居中整图」两层）
        const leftBg = t.layers.find((l) => l && l.type === 'photo' && l.role === 'bg' && (l.x || 0) < 0.49);
        if (!(leftBg && leftBg.fit === 'cover' && leftBg.zoom === 1 && leftBg.blur > 0)) {
            bad = d.id + ' 左半模糊纸不是单层 cover'; break;
        }
        const body = seenBox(img);
        if (body.x < 0 || body.y < 0 || body.x + body.w > 0.5001
            || body.y + body.h > 0.9999) { bad = d.id + ' 机身跑出左栏'; break; }
        // 正立机身：可见框像素高/宽 = 素材；放倒机身：旋转后像素高/宽 = 素材倒数（宽机变竖、竖机变横）
        const asset = (d.size && d.size.w > 0 && d.size.h > 0) ? d.size.h / d.size.w : null;
        const sideAspect = L.canvasAspect(t.canvasRatio) || 1;
        if (asset) {
            const dispHW = (body.h / body.w) * sideAspect;
            const wantHW = upright ? asset : (1 / asset);
            if (Math.abs(dispHW / wantHW - 1) > 0.01) { bad = d.id + ' 可见框比例不对'; break; }
        }
        // 旋转前的框像素高/宽必须与素材一致，否则图片会被拉伸（4:3 画布下分数比要乘回画布高/宽）
        if (asset && Math.abs((img.h / img.w) * sideAspect / asset - 1) > 0.01) {
            bad = d.id + ' 机身框比例与素材不符'; break;
        }
    }
    check(!bad, '① 左右拼：普通机身逆时针 90°、大疆/影石正立，洞在机身内、右半完整', bad);
    check(L.sideKeepsUpright({ templateName: 'DJI OSMO ACTION 4' }, {}) === true
        && L.sideKeepsUpright({ templateName: 'INSTA360 GO 3S' }, {}) === true
        && L.sideKeepsUpright({ templateName: '机型卡片 · 大疆 OSMO POCKET 4' }, {}) === true
        && L.sideKeepsUpright({ templateName: 'CANON EOS R10' }, { brand: 'CANON' }) === false,
        '① 大疆 / 影石正立判定；佳能等仍按原规则旋转');
    check(rotatedN >= 1 && uprightN >= 1, '① 库里两类机型都存在', `rotated=${rotatedN}, upright=${uprightN}`);
}

// ── ② 左右拼文案：默认五段，顺序固定，标题按 bind 找 ──
{
    const d = devices[0];
    const t = L.buildSideTemplate(d.template, d.size, { brand: 'CANON', model: 'EOS R50' });
    const rows = t.layers.filter((l) => l && l.type === 'text').map((l) => l.row);
    check(rows.join(',') === L.ROW_KEYS.join(','), '② 左右拼默认五段文案', rows.join(','));
    check(JSON.stringify(t.rows) === JSON.stringify(L.ROW_KEYS), '② 模板记下默认行', JSON.stringify(t.rows));
    const model = t.layers.find((l) => l.row === 'model');
    check(model && model.bind === 'device.name', '② 型号行靠 bind 找，不靠位置猜');
    const y = t.layers.filter((l) => l && l.type === 'text' && l.row).map((l) => l.y);
    check(y.every((v, i) => i === 0 || v > y[i - 1]), '② 文案自上而下递增', y.join(','));
    // 全开时沿用旧版节奏（0.150 画布宽口径）；换成 4:3 画布后竖向量按 1/SIDE_ASPECT 折算
    const top = y[0];
    const VS = 1 / (L.canvasAspect(L.SIDE_RATIO) || 1);
    near(y[y.length - 1] - top, 0.150 * VS, 0.0005, '② 全开时首末行偏移按画布宽度口径保持旧节奏');
}

// ── ③ 勾掉几行：整块收紧并重新居中，洞仍在机身内、不留下挖空的行 ──
{
    const full = [];
    const fewer = [];
    let bad = '';
    for (const d of devices) {
        const a = L.buildSideTemplate(d.template, d.size, d, { rows: L.ROW_KEYS });
        const b = L.buildSideTemplate(d.template, d.size, d, { rows: ['model', 'spec', 'date'] });
        if (!a || !b) { bad = d.id + ' 无结果'; break; }
        const ta = a.layers.filter((l) => l && l.type === 'text');
        const tb = b.layers.filter((l) => l && l.type === 'text');
        if (ta.length !== 5 || tb.length !== 3) { bad = d.id + ' 行数不对'; break; }
        if (tb.map((l) => l.row).join(',') !== 'model,spec,date') { bad = d.id + ' 行顺序不对'; break; }
        // 少了两行 → 文案块更矮 → 整块往下挪（重心保持在画面中线）
        const ia = a.layers.find((l) => l.type === 'image');
        const ib = b.layers.find((l) => l.type === 'image');
        if (!(ib.y > ia.y + 0.001)) { bad = d.id + ' 机身没有跟着重新居中'; break; }
        const bottomB = Math.max.apply(null, tb.map((l) => l.y)) + 0.032;
        const bottomA = Math.max.apply(null, ta.map((l) => l.y)) + 0.032;
        near(ib.y + (bottomB - ib.y) / 2, ia.y + (bottomA - ia.y) / 2, 0.002,
            '③ ' + d.id + ' 内容块仍在垂直居中');
        const hole = b.layers.find((l) => l && l.type === 'photo' && !l.role && (l.x || 0) < 0.49);
        if (!hole || !inside(hole, seenBox(ib))) { bad = d.id + ' 洞跑出机身'; break; }
        if (bottomB >= 1) { bad = d.id + ' 文案出画布'; break; }
        full.push(ta.length);
        fewer.push(tb.length);
    }
    check(!bad, '③ 少勾几行时整块重新居中、洞不偏', bad);
    check(full.length === devices.length && fewer.every((n) => n === 3), '③ 每台机型都能挑行');
}

// ── ④ 全关：只剩机身，居中不留空档；不许留一条孤零零的分隔线 ──
{
    const d = devices[0];
    const t = L.buildSideTemplate(d.template, d.size, d, { rows: [] });
    const texts = t.layers.filter((l) => l && l.type === 'text');
    const lines = t.layers.filter((l) => l && l.type === 'line');
    check(texts.length === 0, '④ 全关时没有文案层', String(texts.length));
    check(lines.length === 0, '④ 全关时不留分隔线', String(lines.length));
    const img = t.layers.find((l) => l.type === 'image');
    const body = seenBox(img);
    near(body.y, 1 - body.y - body.h, 0.002, '④ 全关时机身垂直居中');
    check(JSON.stringify(t.rows) === '[]', '④ 模板记下「一行都不要」');
}

// ── ⑤ 上下拼·居中：默认一行文案都不加（与旧版逐像素一致），加行时品牌型号抬头、其余落款 ──
{
    let bad = '';
    const HEAD = ['brand', 'model'];
    for (const d of devices) {
        const none = L.buildStackTemplate(d.template, d.size, d);
        if (!none) { bad = d.id + ' 无结果'; break; }
        if (none.layers.some((l) => l && l.type === 'text')) { bad = d.id + ' 默认多出文案'; break; }
        // 旧算法：满宽试、超高回推、再按 BODY_SCALE 收一档
        const img = none.layers.find((l) => l.type === 'image');
        if (!(img.w > 0 && img.h > 0) || img.h > L.TOP_MAX_H + 1e-6) { bad = d.id + ' 机身越过分隔线'; break; }
        const photo = none.layers.filter((l) => l && l.type === 'photo').pop();
        if (photo.y !== 0.5 || photo.h !== 0.5) { bad = d.id + ' 下区照片不对'; break; }

        const withRows = L.buildStackTemplate(d.template, d.size, d,
            { rows: ['brand', 'model', 'lens', 'spec', 'date'] });
        const texts = withRows.layers.filter((l) => l && l.type === 'text');
        const img2 = withRows.layers.find((l) => l.type === 'image');
        if (texts.length !== 5) { bad = d.id + ' 加行后行数不对'; break; }
        if (!(img2.h < img.h - 0.001)) { bad = d.id + ' 加行后机身没让位'; break; }
        if (Math.max.apply(null, texts.map((t) => t.y)) >= 0.5) { bad = d.id + ' 文案掉进照片区'; break; }

        // 品牌 / 型号是抬头：整行（含字号）压在机身顶边之上
        const head = texts.filter((t) => HEAD.indexOf(t.row) >= 0);
        if (head.length !== 2) { bad = d.id + ' 抬头行数不对'; break; }
        if (head.some((t) => t.y + (t.size || 0) * 0.35 >= img2.y)) { bad = d.id + ' 品牌型号没在机身上方'; break; }
        if (head.some((t) => t.y - (t.size || 0) * 0.95 <= 0.004)) { bad = d.id + ' 抬头顶到画布边'; break; }
        // 镜头 / 曝光 / 日期是落款：整行压在机身底边之下
        const tail = texts.filter((t) => HEAD.indexOf(t.row) < 0);
        if (tail.length !== 3) { bad = d.id + ' 落款行数不对'; break; }
        if (tail.some((t) => t.y - (t.size || 0) * 0.95 <= img2.y + img2.h - 0.001)) { bad = d.id + ' 落款压到机身'; break; }

        // 只勾抬头：机身仍然在抬头下方，且比不加行时矮（让位）
        const onlyHead = L.buildStackTemplate(d.template, d.size, d, { rows: ['brand', 'model'] });
        const img3 = onlyHead.layers.find((l) => l.type === 'image');
        const head3 = onlyHead.layers.filter((l) => l && l.type === 'text');
        if (head3.length !== 2) { bad = d.id + ' 只勾抬头时行数不对'; break; }
        if (head3.some((t) => t.y + t.size * 0.35 >= img3.y)) { bad = d.id + ' 只勾抬头时没在机身上方'; break; }
        if (!(img3.y > 0.004)) { bad = d.id + ' 只勾抬头时机身贴顶'; break; }
    }
    check(!bad, '⑤ 居中版默认无文案；抬头（品牌/型号）在机身上方、落款在下方', bad);
}

// ── ⑥ 上下拼·左机右文：默认五段，机身在左、文案在右、竖线在中间 ──
{
    let bad = '';
    for (const d of devices) {
        const t = L.buildStackAsideTemplate(d.template, d.size, d);
        if (!t) { bad = d.id + ' 无结果'; break; }
        if (t.canvasRatio !== '4:5' || t.variant !== 'stack' || t.stackStyle !== 'aside') {
            bad = d.id + ' 版式标记不对'; break;
        }
        const img = t.layers.find((l) => l.type === 'image');
        const texts = t.layers.filter((l) => l && l.type === 'text');
        const rule = t.layers.find((l) => l && l.type === 'line');
        if (texts.length !== 5) { bad = d.id + ' 文案行数不对'; break; }
        if (img.x + img.w > 0.5 + 1e-4) { bad = d.id + ' 机身越到右半'; break; }
        if (texts.some((x) => x.x - (x.maxW || 0) / 2 < img.x + img.w)) { bad = d.id + ' 文案压到机身'; break; }
        if (Math.max.apply(null, texts.map((x) => x.y)) > 0.5) { bad = d.id + ' 文案掉进照片区'; break; }
        if (!rule || rule.x1 !== rule.x2 || rule.x1 <= img.x + img.w) { bad = d.id + ' 竖线位置不对'; break; }
        // 整块在 0.5 的上半页里居中：首行上方与末行下方留白接近
        const topPad = texts[0].y - texts[0].size * 0.95;
        const bottomPad = 0.5 - (Math.max.apply(null, texts.map((x) => x.y)) + texts[texts.length - 1].size * 0.25);
        near(topPad, bottomPad, 0.04, '⑥ ' + d.id + ' 文案块垂直居中');
    }
    check(!bad, '⑥ 左机右文默认五段、机身与文案分列两侧', bad);
}

// ── ⑥bis 名字的字体与层级：品牌 Courier New、比型号大一号、按厂商上色；型号系统等宽；参数行不变 ──
{
    let bad = '';
    const mono = L.MONO;
    const brandFont = L.BRAND_FONT;
    if (!/Times New Roman/.test(brandFont) || !/serif\s*$/.test(brandFont)) bad = '品牌字体不是 Sony 风古典衬线 / 兜底链不完整';
    for (const d of devices) {
        if (bad) break;
        const builds = [
            ['stack:split', L.buildStackTemplate(d.template, d.size, d, { rows: L.ROW_KEYS })],
            ['stack:aside', L.buildStackAsideTemplate(d.template, d.size, d)],
            ['side', L.buildSideTemplate(d.template, d.size, d)]
        ];
        for (const [name, t] of builds) {
            if (!t) { bad = d.id + ' ' + name + ' 无结果'; break; }
            const brand = t.layers.find((l) => l.row === 'brand');
            const model = t.layers.find((l) => l.row === 'model');
            const spec = t.layers.find((l) => l.row === 'spec');
            if (!brand || !model || !spec) { bad = d.id + ' ' + name + ' 缺行'; break; }
            if (brand.font !== brandFont) { bad = d.id + ' ' + name + ' 品牌没用古典衬线'; break; }
            if (model.font !== mono) { bad = d.id + ' ' + name + ' 型号没用系统等宽'; break; }
            if (!(brand.size > model.size + 1e-6)) { bad = d.id + ' ' + name + ' 品牌没有比型号大'; break; }
            if (brand.size <= spec.size) { bad = d.id + ' ' + name + ' 品牌不比参数行大'; break; }
            // 品牌颜色必须等于厂商色；有厂商的机型不能还停在旧米白上
            const ink = L.brandInk(brand.text || d.brand);
            if (String(brand.color || '').toUpperCase() !== ink.toUpperCase()) {
                bad = d.id + ' ' + name + ' 品牌颜色没跟着厂商'; break;
            }
            if (d.brand && ink === L.SIDE_INK.brand) { bad = d.id + ' ' + name + ' 厂商没上色'; break; }
            if (spec.font) { bad = d.id + ' ' + name + ' 参数行被改了字体'; break; }
            // 等宽兜底链必须带 monospace，缺字体时也不至于掉回衬线
            if (!/monospace\s*$/.test(mono)) { bad = '等宽兜底链不完整'; break; }
        }
        if (bad) break;
        // 经典模板不归这三版管：格子里的字还是原样
        const classicFonts = (d.template.layers || []).filter((l) => l && l.type === 'text' && l.font);
        if (classicFonts.length) { bad = d.id + ' 经典模板被写了字体'; break; }
    }
    // 厂商 → 颜色：不同厂商要能区分，中英文别名都认，未知厂商回落米白
    const inks = ['CANON', 'NIKON', 'SONY', 'DJI', 'INSTA360', 'PANASONIC'].map((b) => L.brandInk(b));
    if (!bad && new Set(inks).size < inks.length) bad = '不同厂商的颜色撞车了';
    if (!bad && L.brandInk('佳能') !== L.brandInk('CANON')) bad = '中文厂商名没对上色';
    if (!bad && L.brandInk('影石') !== L.brandInk('INSTA360')) bad = '影石别名没对上色';
    if (!bad && L.brandInk('ZZZ未知') !== L.SIDE_INK.brand) bad = '未知厂商应回落默认米白';
    check(!bad, '⑥bis 品牌古典衬线且大于型号、按厂商上色；型号等宽；参数行不变', bad);
}

// ── ⑦ 行的归一化：未知 key 丢掉、缺省按版式默认、签名稳定 ──
{
    check(L.rowKeysFor(['date', 'brand', 'zzz'], []).join(',') === 'brand,date', '⑦ 未知行被丢掉且顺序固定');
    check(JSON.stringify(L.rowKeysFor({ brand: 1, model: 0 }, [])) === '["brand"]', '⑦ 布尔表也能归一');
    check(L.rowKeysFor(null, ['brand', 'model']).join(',') === 'brand,model', '⑦ 不传就按默认');
    check(L.rowsSignature(['date', 'brand']) === 'brand,date', '⑦ 签名与顺序无关');
    const d = devices[0];
    const a = L.compileLayout(d, 'stack', 'split', ['model']);
    const b = L.buildStackTemplate(d.template, d.size, d, { rows: ['model'] });
    check(JSON.stringify(a.layers) === JSON.stringify(b.layers), '⑦ compileLayout 与直接编译同一份几何');
    check(L.compileLayout({}, 'stack', 'split', []) === null, '⑦ 没有经典模板时返回 null（调用方回落默认）');
}

// ── ⑧ 引擎：rotate 只在写了角度时生效，绘制绕框中心转，未写角度逐值不变 ──
{
    const makeCtx = () => {
        const calls = [];
        const ctx = {
            calls,
            _t: [],
            save() { calls.push(['save']); },
            restore() { calls.push(['restore']); },
            translate(x, y) { calls.push(['translate', r4(x), r4(y)]); },
            rotate(a) { calls.push(['rotate', +a.toFixed(6)]); },
            beginPath() { calls.push(['beginPath']); },
            rect(x, y, w, h) { calls.push(['rect', r4(x), r4(y), r4(w), r4(h)]); },
            roundRect(x, y, w, h) { calls.push(['rect', r4(x), r4(y), r4(w), r4(h)]); },
            clip() { calls.push(['clip']); },
            drawImage(img, x, y, w, h) { calls.push(['drawImage', r4(x || 0), r4(y || 0), r4(w || 0), r4(h || 0)]); },
            set filter(v) { calls.push(['filter', String(v)]); },
            globalAlpha: 1
        };
        return ctx;
    };
    const img = { naturalWidth: 1000, naturalHeight: 500 };
    const W = 1000, H = 1000;

    const plain = makeCtx();
    A.drawPhoto(plain, img, W, H, A.photoSlot({ x: 0.1, y: 0.2, w: 0.4, h: 0.3 }));
    check(!plain.calls.some((c) => c[0] === 'rotate'), '⑧ 没写 rotate 时不做旋转变换');
    const drawn = plain.calls.find((c) => c[0] === 'drawImage');
    check(drawn && drawn[1] < 100 + 1 && drawn[2] < 200 + 1, '⑧ 没写 rotate 时照片按槽位原坐标画');

    const turned = makeCtx();
    A.drawPhoto(turned, img, W, H, A.photoSlot({ x: 0.1, y: 0.2, w: 0.4, h: 0.3, rotate: -90 }));
    const tr = turned.calls.find((c) => c[0] === 'translate');
    const rot = turned.calls.find((c) => c[0] === 'rotate');
    check(!!tr && Math.abs(tr[1] - 300) < 0.01 && Math.abs(tr[2] - 350) < 0.01,
        '⑧ 绕槽位中心转（左栏的机身中心）', JSON.stringify(tr));
    check(!!rot && Math.abs(rot[1] + Math.PI / 2) < 1e-6, '⑧ -90° = 逆时针四分之一圈', JSON.stringify(rot));
    const turnedDraw = turned.calls.filter((c) => c[0] === 'drawImage').pop();
    check(turnedDraw && turnedDraw[1] <= 0.01 && turnedDraw[2] <= 0.01,
        '⑧ 转过的槽位从 (0,0) 起算，不叠加原坐标', JSON.stringify(turnedDraw));

    // 命中的是「看得见的那一块」：90° 时宽高互换
    const b = A.layerBounds(makeCtx(), { type: 'image', src: 'x', x: 0.1, y: 0.2, w: 0.4, h: 0.3, rotate: -90 }, W, H);
    near(b.w, 300, 0.01, '⑧ 命中框宽 = 旋转后的宽');
    near(b.h, 400, 0.01, '⑧ 命中框高 = 旋转后的高');
    near(b.x, 150, 0.01, '⑧ 命中框仍以原中心为中心（x）');
    near(b.y, 150, 0.01, '⑧ 命中框仍以原中心为中心（y）');
}

// ── ⑨ 面板：文案行开关是「重编译 + 重套用」，不是删层 ──
{
    const panel = fs.readFileSync(path.join(ROOT, 'src/renderer/js/app-device-panel.js'), 'utf8');
    check(panel.indexOf('setDeviceRow(') >= 0, '⑨ 面板有 setDeviceRow');
    check(/compileLayout\(d, layout, style, rows\)/.test(panel), '⑨ 面板按勾选的行重编译（几何跟主进程同一份）');
    check(panel.indexOf('rows: (this._deviceRowsChosen && nextLayout !== \'classic\') ? rows : undefined') >= 0,
        '⑨ 文案行写进模板，重开这张卡还记得');
    check(panel.indexOf("this.$('deviceRows')") >= 0, '⑨ 面板挂上文案行开关');
    const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
    for (const k of ['brand', 'model', 'lens', 'spec', 'date']) {
        check(html.indexOf('data-row="' + k + '"') >= 0, '⑨ 面板有「' + k + '」这一行');
    }
    check(html.indexOf('../shared/device-layouts.js') >= 0, '⑨ 渲染层加载共享编译器');
}

// ── ⑩ 取景滑块的轴向：倒了 90° 的屏幕槽，「水平」按画面算（不按槽位坐标） ──
{
    const g = global;
    const prevWindow = g.window;
    g.window = { App: {}, QfsDeviceLayouts: L };
    try {
        require('../src/renderer/js/app-device-panel.js');
        const App = g.window.App;
        const at = (rot) => ({ _devicePhotoLayer: () => ({ type: 'photo', rotate: rot }) });
        check(JSON.stringify(App._deviceFocusAxis.call(at(0), 'x')) === '["offsetX",1]', '⑩ 未旋转：水平 = offsetX');
        check(JSON.stringify(App._deviceFocusAxis.call(at(0), 'y')) === '["offsetY",1]', '⑩ 未旋转：垂直 = offsetY');
        check(JSON.stringify(App._deviceFocusAxis.call(at(-90), 'x')) === '["offsetY",1]',
            '⑩ 左转 90°：水平 ← offsetY（同号）');
        check(JSON.stringify(App._deviceFocusAxis.call(at(-90), 'y')) === '["offsetX",-1]',
            '⑩ 左转 90°：垂直 ← offsetX（反号）');
        check(JSON.stringify(App._deviceFocusAxis.call(at(90), 'x')) === '["offsetY",-1]',
            '⑩ 右转 90°：水平 ← offsetY（反号）');
        check(JSON.stringify(App._deviceFocusAxis.call(at(90), 'y')) === '["offsetX",1]',
            '⑩ 右转 90°：垂直 ← offsetX（同号）');
        // 写回也是一对：滑块往上推 → 槽位里对应的字段按同一套符号落
        const slot = { type: 'photo', rotate: -90, x: 0.1, y: 0.2, w: 0.3, h: 0.4, zoom: 1, offsetX: 0, offsetY: 0 };
        const self = {
            _deviceFocusAxis: App._deviceFocusAxis,
            _devicePhotoLayer: () => slot,
            scheduleRender: () => {},
            saveCurrentTemplate: () => {}
        };
        App.setDeviceFocus.call(self, 'x', 50);
        near(slot.offsetY, 0.5, 1e-6, '⑩ 水平 +50% 落到 offsetY');
        App.setDeviceFocus.call(self, 'y', 100);
        near(slot.offsetX, -1, 1e-6, '⑩ 垂直 +100% 落到 offsetX 的负端');
        App.setDeviceFocus.call(self, 'zoom', 150);
        near(slot.zoom, 1.5, 1e-6, '⑩ 缩放不受旋转影响');
        clearTimeout(self._dfSaveTimer);

        // ── ⑪ 只挑「型号 + 镜头」时，EXIF 不许把型号当曝光行改写 ──
        const d = devices[0];
        const tpl = L.buildSideTemplate(d.template, d.size, { brand: 'CANON', model: 'EOS R50' },
            { rows: ['brand', 'model', 'lens'] });
        const exif = {
            aperture: 'f/2', shutter: '1/100s', iso: 'ISO200', lens: '50mm',
            dateTime: '2026:11:02 08:00'
        };
        const card = { template: tpl, image: { exif }, _exifCardLayers: App._exifCardLayers,
            saveCurrentTemplate: () => {}, scheduleRender: () => {} };
        App._applyExifToCard.call(card);
        const model = tpl.layers.find((l) => l.row === 'model');
        const lens = tpl.layers.find((l) => l.row === 'lens');
        check(model && model.text === 'EOS R50', '⑪ 型号行不被回填成曝光行', model && model.text);
        check(lens && lens.text === '50mm', '⑪ 镜头行照常接 EXIF', lens && lens.text);
        check(!tpl.layers.some((l) => l.row === 'spec' || l.row === 'date'),
            '⑪ 没挑的曝光/日期行不会被凭空回填出来');

        // ── ⑫ 旧左右拼工程：打开时按新几何重编译，取景与手改的文案带过去 ──
        const old = L.buildSideTemplate(d.template, d.size, d, { rows: L.ROW_KEYS });
        const oh = old.layers.find((l) => l.type === 'photo' && !l.role && l.x < 0.49);
        const cx0 = oh.x + oh.w / 2, cy0 = oh.y + oh.h / 2, hw = oh.w, hh = oh.h;
        oh.w = hh; oh.h = hw; oh.x = cx0 - hh / 2; oh.y = cy0 - hw / 2; oh.rotate = -90;
        oh.zoom = 1.4; oh.offsetX = 0.3; oh.offsetY = -0.4;
        const rights = old.layers.filter((l) => l.type === 'photo' && l.x >= 0.49);
        old.layers.splice(old.layers.indexOf(rights[0]), 1);   // 老版没有模糊纸
        rights[1].fit = 'cover';                                // 老版右半是裁切铺满
        const oldModel = old.layers.find((l) => l.row === 'model');
        oldModel.text = '我的 R50';
        const mig = App._migrateSideGeometry.call({ template: old, _deviceAll: () => [d] },
            { id: d.id, rows: L.ROW_KEYS });
        check(mig === true, '⑫ 旧左右拼模板能被识别并重编译');
        const nh = old.layers.find((l) => l.type === 'photo' && !l.role && l.x < 0.49);
        check(nh && nh.rotate == null, '⑫ 重编译后屏幕里的照片回正');
        near(nh.offsetX, 0.4, 1e-6, '⑫ 取景轴向换回来（水平）');
        near(nh.offsetY, 0.3, 1e-6, '⑫ 取景轴向换回来（垂直）');
        near(nh.zoom, 1.4, 1e-6, '⑫ 缩放原样保留');
        const nrights = old.layers.filter((l) => l.type === 'photo' && l.x >= 0.49);
        check(nrights.length === 2 && nrights[0].role === 'bg' && nrights[1].fit === 'contain',
            '⑫ 右半补上模糊纸并改为完整显示');
        check((old.layers.find((l) => l.row === 'model') || {}).text === '我的 R50',
            '⑫ 手改过的文案没被冲掉');
        check(App._migrateSideGeometry.call({ template: old, _deviceAll: () => [d] },
            { id: d.id, rows: L.ROW_KEYS }) === false, '⑫ 迁移是幂等的（新版再打开不会反复重排）');

        // 旧版 1:1 左右拼工程：画幅不同也要自动重编译成 4:3（左右各半，几何按新比例重算）
        const old11 = JSON.parse(JSON.stringify(L.buildSideTemplate(d.template, d.size, d, { rows: L.ROW_KEYS })));
        old11.canvasRatio = '1:1';
        const mig11 = App._migrateSideGeometry.call({ template: old11, _deviceAll: () => [d] },
            { id: d.id, rows: L.ROW_KEYS });
        check(mig11 === true && old11.canvasRatio === '4:3', '⑫ 旧 1:1 左右拼工程自动升级为 4:3',
            `mig=${mig11} ratio=${old11.canvasRatio}`);
        check(App._migrateSideGeometry.call({ template: old11, _deviceAll: () => [d] },
            { id: d.id, rows: L.ROW_KEYS }) === false, '⑫ 4:3 升级后同样幂等');

        // ── ⑫bis 大疆 / 影石这类旧左右拼：机身曾逆时针放倒，打开时重编译回正立 ──
        const uprightDev = devices.find((x) => L.sideKeepsUpright(x.template, x));
        if (uprightDev) {
            const fresh = L.buildSideTemplate(uprightDev.template, uprightDev.size, uprightDev, { rows: L.ROW_KEYS });
            const oldUp = JSON.parse(JSON.stringify(fresh));
            const oi = oldUp.layers.find((l) => l.type === 'image');
            const ocx = oi.x + oi.w / 2, ocy = oi.y + oi.h / 2;
            const ow = oi.w, oh = oi.h;
            oi.w = oh; oi.h = ow; oi.x = ocx - oh / 2; oi.y = ocy - ow / 2; oi.rotate = -90;
            const oh0 = oldUp.layers.find((l) => l.type === 'photo' && !l.role && l.x < 0.49);
            oh0.zoom = 1.3; oh0.offsetX = 0.2; oh0.offsetY = -0.1;
            const upMig = App._migrateSideGeometry.call({ template: oldUp, _deviceAll: () => [uprightDev] },
                { id: uprightDev.id, rows: L.ROW_KEYS });
            check(upMig === true, '⑫bis 大疆/影石旧放倒模板会被识别并重编译');
            const nImg = oldUp.layers.find((l) => l.type === 'image');
            const fImg = fresh.layers.find((l) => l.type === 'image');
            check(nImg && !nImg.rotate && Math.abs(nImg.w - fImg.w) < 1e-4 && Math.abs(nImg.h - fImg.h) < 1e-4,
                '⑫bis 重编译后机身回到正立几何');
            const nHole = oldUp.layers.find((l) => l.type === 'photo' && !l.role && l.x < 0.49);
            const fHole = fresh.layers.find((l) => l.type === 'photo' && !l.role && l.x < 0.49);
            check(nHole && Math.abs(nHole.x - fHole.x) < 1e-4 && Math.abs(nHole.y - fHole.y) < 1e-4,
                '⑫bis 屏幕洞与正立机身对齐');
            near(nHole.offsetX, 0.2, 1e-6, '⑫bis 正立机身的屏幕取景原样保留（水平）');
            near(nHole.offsetY, -0.1, 1e-6, '⑫bis 正立机身的屏幕取景原样保留（垂直）');
            near(nHole.zoom, 1.3, 1e-6, '⑫bis 正立机身的屏幕缩放原样保留');
            check(App._migrateSideGeometry.call({ template: oldUp, _deviceAll: () => [uprightDev] },
                { id: uprightDev.id, rows: L.ROW_KEYS }) === false, '⑫bis 重编译后再打开不会反复重排');
        } else {
            console.log('SKIP ⑫bis 库里没有大疆 / 影石机型');
        }

        // ── ⑬ 日期 / 地点都能手改：手填覆盖 EXIF、清空回落、清地点不被旧文案补回来 ──
        {
            const dt = L.buildSideTemplate(d.template, d.size, { brand: 'CANON', model: 'EOS R50' },
                { rows: L.ROW_KEYS });
            const exif2 = {
                aperture: 'f/4', shutter: '1/200s', iso: 'ISO100', lens: '35mm',
                dateTime: '2026:11:02 08:00'
            };
            const box = {
                template: dt, image: { exif: exif2 }, _exifCardLayers: App._exifCardLayers,
                _isDeviceTemplate: () => true,
                setDeviceCaption: App.setDeviceCaption, _applyExifToCard: App._applyExifToCard,
                _exifYearMonth: App._exifYearMonth, _syncDeviceCaption: () => {},
                saveCurrentTemplate: () => {}, scheduleRender: () => {}
            };
            const defPlace = String(((d.template.layers || []).find((l) => l && l.type === 'text'
                && l.bind === 'exif.date') || {}).place || '');
            const join = (ym, place) => (ym ? (place ? ym + ' · ' + place : ym) : '');
            App._applyExifToCard.call(box);
            const dl = dt.layers.find((l) => l.row === 'date');
            check(dl && dl.text === join('2026.11', defPlace),
                '⑬ 默认：EXIF 年月 + 模板地点', dl && dl.text);
            box.setDeviceCaption('date', '2025.01');
            check(dl.text === join('2025.01', defPlace), '⑬ 手填日期覆盖 EXIF，地点保留', dl.text);
            box.setDeviceCaption('place', '上海');
            check(dl.text === '2025.01 · 上海', '⑬ 手填地点立刻重排', dl.text);
            box.setDeviceCaption('place', '');
            check(dl.text === '2025.01', '⑬ 清掉地点后只印日期', dl.text);
            App._applyExifToCard.call(box);
            check(dl.text === '2025.01', '⑬ 清空地点后刷新 EXIF 不会被旧文案补回来');
            box.setDeviceCaption('date', '');
            check(dl.text === '2026.11', '⑬ 清空日期后回到照片 EXIF 的年月');
            // 手填日期跨照片：换一张 EXIF 完全不同，手填值不能被冲掉
            box.setDeviceCaption('date', '1999.09');
            box.image = { exif: { dateTime: '2027:03:05 10:00', aperture: 'f/8' } };
            App._applyExifToCard.call(box);
            check(dl.text === '1999.09', '⑬ 手填日期换照片也不被 EXIF 冲掉');
            // 手写地点 + 没有 EXIF 日期：允许只印地点（模板自带地点仍按老规则隐藏）
            box.image = { exif: {} };
            box.setDeviceCaption('date', '');
            box.setDeviceCaption('place', '南京');
            check(dl.text === '南京', '⑬ 手写地点在没有日期时也能单独印出来');
            check(dl.placeCustom === 1 && dl.ym == null, '⑬ 手填状态记在 date 层上（placeCustom / 清掉 ym）');
            clearTimeout(box._dcSaveTimer);
            box.setDeviceCaption('date', '1999.09');

            // 换版式：先把 date 层的手填字段记下来，新模板落定后再搬（不碰机型库那份）
            const cap = App._deviceCaptionOf(dt);
            check(cap && cap.ym === '1999.09' && cap.place === '南京' && cap.placeCustom === 1,
                '⑬ 换版式前能记下日期 / 地点');
            const dt2 = L.buildStackTemplate(d.template, d.size, d, { rows: L.ROW_KEYS });
            check(App._applyDeviceCaption.call({ template: dt2 }, cap) === true, '⑬ 换版式会搬日期 / 地点');
            const dl2 = dt2.layers.find((l) => l.row === 'date');
            check(dl2 && dl2.ym === '1999.09' && dl2.place === '南京' && dl2.placeCustom === 1,
                '⑬ 手填日期 / 地点 / 标记一起过到新模板');
        }

        // ── ⑭ 旧上下拼·居中 工程：文案当年全在机身下方，打开时改成「品牌/型号抬头」 ──
        {
            const old = L.buildStackTemplate(d.template, d.size, { brand: 'CANON', model: 'EOS R50' },
                { rows: L.ROW_KEYS });
            const oimg = old.layers.find((l) => l.type === 'image');
            // 还原旧几何：文案一律压在机身下方
            old.layers.filter((l) => l.type === 'text').forEach((l, i) => {
                l.y = r4(oimg.y + oimg.h + 0.03 + i * 0.038);
            });
            const osh = old.layers.find((l) => l.row === 'model');
            osh.text = '我的 R50';
            const hole = old.layers.find((l) => l.type === 'photo' && !l.role);
            hole.zoom = 1.3; hole.offsetX = 0.12; hole.offsetY = -0.08;
            const odate = old.layers.find((l) => l.row === 'date');
            odate.ym = '1999.09';

            const self = { template: old, _deviceAll: () => [d] };
            check(App._migrateStackHead.call(self, { id: d.id, rows: L.ROW_KEYS }) === true,
                '⑭ 旧上下拼能识别并重排');
            const nimg = old.layers.find((l) => l.type === 'image');
            const brand = old.layers.find((l) => l.row === 'brand');
            const model = old.layers.find((l) => l.row === 'model');
            const spec = old.layers.find((l) => l.row === 'spec');
            check(brand && brand.y + brand.size * 0.35 < nimg.y, '⑭ 重排后品牌在机身上方');
            check(model && model.y + model.size * 0.35 < nimg.y, '⑭ 重排后型号在机身上方');
            check(spec && spec.y - spec.size * 0.9 > nimg.y + nimg.h, '⑭ 曝光仍在机身下方');
            check(model && model.text === '我的 R50', '⑭ 手改过的型号没被冲掉');
            check((old.layers.find((l) => l.row === 'date') || {}).ym === '1999.09',
                '⑭ 手填日期跟到新模板');
            const nhole = old.layers.find((l) => l.type === 'photo' && !l.role);
            near(nhole.zoom, 1.3, 1e-6, '⑭ 屏幕取景缩放原样保留');
            near(nhole.offsetX, 0.12, 1e-6, '⑭ 屏幕取景水平原样保留');
            check(App._migrateStackHead.call(self, { id: d.id, rows: L.ROW_KEYS }) === false,
                '⑭ 迁移幂等（新版再打开不会反复重排）');

            // 手工把某一行挪到机身上半截 → 当成用户自己的排版，绝不重排
            const hand = L.buildStackTemplate(d.template, d.size, d, { rows: L.ROW_KEYS });
            const hm = hand.layers.find((l) => l.row === 'model');
            const hi = hand.layers.find((l) => l.type === 'image');
            hm.y = r4(hi.y + hi.h * 0.5);
            check(App._migrateStackHead.call({ template: hand, _deviceAll: () => [d] },
                { id: d.id, rows: L.ROW_KEYS }) === false, '⑭ 手工排过的不动');
        }

        // ── ⑮ 老工程的升级：上一版（品牌小、型号大、旧字体旧色）→ 新台阶（只改字形颜色，坐标不动），幂等 ──
        {
            const tpl = L.buildStackTemplate(d.template, d.size, d, { rows: L.ROW_KEYS });
            const brandL = tpl.layers.find((l) => l.row === 'brand');
            const modelL = tpl.layers.find((l) => l.row === 'model');
            const baseSize = brandL.size / L.NAME_SCALE.brand;
            // 还原成上一版存进工程里的样子
            brandL.size = baseSize * L.LEGACY_NAME_SCALE.brand;
            modelL.size = baseSize * L.LEGACY_NAME_SCALE.model;
            brandL.font = L.MONO;
            modelL.font = L.MONO;
            brandL.color = L.SIDE_INK.brand;
            brandL.weight = 500;
            brandL.letterSpacing = 0.15;
            const before = tpl.layers.filter((l) => l.type === 'text').map((l) => [l.y, l.x]);
            const box = { template: tpl, scheduleRender: () => {} };
            check(App._syncRowFonts.call(box) === true, '⑮ 老工程打开时升级品牌 / 型号字号');
            check(brandL.font === L.BRAND_FONT && modelL.font === L.MONO, '⑮ 品牌换古典衬线、型号保持等宽');
            check(brandL.size > modelL.size, '⑮ 升级后品牌比型号大');
            check(Math.abs(brandL.size - baseSize * L.NAME_SCALE.brand) < 1e-4
                && Math.abs(modelL.size - baseSize * L.NAME_SCALE.model) < 1e-4, '⑮ 字号按基准还原到新比例');
            check(String(brandL.color).toUpperCase() === L.brandInk(brandL.text).toUpperCase(),
                '⑮ 品牌颜色按厂商重上');
            check(!tpl.layers.some((l) => (l.row === 'spec' || l.row === 'date') && l.font),
                '⑮ 参数行没被顺手改掉');
            const after = tpl.layers.filter((l) => l.type === 'text').map((l) => [l.y, l.x]);
            check(JSON.stringify(before) === JSON.stringify(after), '⑮ 坐标一个都没动');
            check(App._syncRowFonts.call(box) === false, '⑮ 已升级过的不再触发重渲染');

            // 只换了品牌字体、字号已经是新台阶的卡片：只换 font，字号不能被当成旧工程再压一遍
            const b2 = brandL.size, m2 = modelL.size;
            brandL.font = '"Courier New", Courier, monospace';
            check(App._syncRowFonts.call(box) === true, '⑮ 换字体时能识别出新字号');
            check(brandL.font === L.BRAND_FONT && brandL.size === b2 && modelL.size === m2,
                '⑮ 只换字体、字号保持不动');
        }

        // ── ⑯ 上下拼 / 左右拼：两侧照片各自独立旋转（只转槽里的内容，机身与槽位不动） ──
        {
            g.window.AiLayers = A;
            const d = devices[0];
            const tpl = L.buildStackTemplate(d.template, d.size, d, { rows: L.ROW_KEYS });
            const nonBg = (t) => t.layers.filter((l) => l && l.type === 'photo' && String(l.role || '').toLowerCase() !== 'bg');
            const photos = nonBg(tpl);
            check(photos.length === 2, '⑯ 上下拼有两个照片槽（上区屏幕 + 下区照片）');

            const self = {
                template: tpl,
                _devicePhotoLayers: App._devicePhotoLayers,
                rotateDevicePhoto: App.rotateDevicePhoto,
                syncDeviceSpin: () => {},
                scheduleRender: () => {},
                saveCurrentTemplate: () => {}
            };
            check(App.rotateDevicePhoto.call(self, 0, 1) === true, '⑯ 上区照片顺时针转 90°');
            check(photos[0].photoRot === 90 && !photos[1].photoRot, '⑯ 只动上区，下区不受影响');
            check(App.rotateDevicePhoto.call(self, 1, -1) === true, '⑯ 下区照片逆时针转 90°');
            check(photos[1].photoRot === 270 && photos[0].photoRot === 90, '⑯ 下区独立转向，上区仍停在 90°');
            App.rotateDevicePhoto.call(self, 0, -1);
            check(!('photoRot' in photos[0]) && photos[1].photoRot === 270,
                '⑯ 转回 0° 清掉字段（默认与旧版逐像素一致）');
            App.rotateDevicePhoto.call(self, 1, 1);
            check(!('photoRot' in photos[1]), '⑯ 270° 再顺时针回到 0°');
            clearTimeout(self._dsSaveTimer);

            // 左右拼同理：左栏屏幕、右栏照片各一层
            const side = L.buildSideTemplate(d.template, d.size, d, { rows: L.ROW_KEYS });
            const sp = nonBg(side);
            check(sp.length === 2 && sp[0].x < 0.49 && sp[1].x >= 0.49,
                '⑯ 左右拼也有两个照片槽（左屏 + 右图）');

            // 换文案行 / 换版式重编译：两侧角度按槽位顺序带走，不串位
            photos[0].photoRot = 180;
            photos[1].photoRot = 90;
            const fr = App._deviceFramingOf.call({}, tpl);
            check(fr && JSON.stringify(fr.spins) === '[180,90]', '⑯ 取景快照记下两侧各自角度',
                JSON.stringify(fr && fr.spins));
            const fresh = L.buildStackTemplate(d.template, d.size, d, { rows: ['brand'] });
            const carryBox = {
                template: fresh,
                _devicePhotoLayers: App._devicePhotoLayers,
                _devicePhotoLayer: App._devicePhotoLayer,
                _syncCanvasBgControls: null
            };
            App._carryDeviceLook.call(carryBox, { framing: fr });
            const np = nonBg(fresh);
            check(np[0].photoRot === 180 && np[1].photoRot === 90, '⑯ 重编译后两侧角度原样带回');

            // 引擎绘制：photoRot=90 绕槽心旋转，cover 仍铺满槽位不露底
            const makeCtx = () => {
                const calls = [];
                return {
                    calls,
                    save() {}, restore() {},
                    beginPath() {}, rect() {}, roundRect() {}, clip() {},
                    translate(x, y) { calls.push(['translate', r4(x), r4(y)]); },
                    rotate(a) { calls.push(['rotate', +a.toFixed(6)]); },
                    drawImage(img, x, y, w, h) { calls.push(['drawImage', r4(x), r4(y), r4(w), r4(h)]); },
                    set filter(_) {}, globalAlpha: 1
                };
            };
            const img = { naturalWidth: 1000, naturalHeight: 500 };
            const box0 = { x: 0.1, y: 0.2, w: 0.4, h: 0.3 };
            check(A.photoSlot({ type: 'photo', photoRot: -90 }).photoRot === 270, '⑯ photoSlot 把 -90° 归一成 270°');
            const c0 = makeCtx();
            A.drawPhoto(c0, img, 1000, 1000, A.photoSlot(Object.assign({ type: 'photo', photoRot: 90 }, box0)));
            const tr0 = c0.calls.find((c) => c[0] === 'translate');
            const ro0 = c0.calls.find((c) => c[0] === 'rotate');
            const dr0 = c0.calls.find((c) => c[0] === 'drawImage');
            check(tr0 && Math.abs(tr0[1] - 300) < 0.01 && Math.abs(tr0[2] - 350) < 0.01,
                '⑯ 旋转绕槽位中心（不是画布左上角）', JSON.stringify(tr0));
            check(ro0 && Math.abs(ro0[1] - Math.PI / 2) < 1e-6, '⑯ 90° = 顺时针四分之一圈', JSON.stringify(ro0));
            // cover：旋转后外接框 400×800，铺满 400×300 槽位（宽正好贴边）
            check(dr0 && Math.abs(dr0[3] - 800) < 0.01 && Math.abs(dr0[4] - 400) < 0.01,
                '⑯ 旋转后仍按 cover 放大铺满槽位（横图竖着盖满）', JSON.stringify(dr0));
            const c1 = makeCtx();
            A.drawPhoto(c1, img, 1000, 1000, A.photoSlot(Object.assign({ type: 'photo', photoRot: 270, fit: 'contain' }, box0)));
            const ro1 = c1.calls.find((c) => c[0] === 'rotate');
            const dr1 = c1.calls.find((c) => c[0] === 'drawImage');
            check(ro1 && Math.abs(ro1[1] + Math.PI / 2) < 1e-6, '⑯ 270° = 逆时针四分之一圈', JSON.stringify(ro1));
            check(dr1 && Math.abs(dr1[3] - 300) < 0.01 && Math.abs(dr1[4] - 150) < 0.01,
                '⑯ contain 时整张照片缩进槽内不裁切', JSON.stringify(dr1));
            const plain = makeCtx();
            A.drawPhoto(plain, img, 1000, 1000, A.photoSlot(Object.assign({ type: 'photo' }, box0)));
            check(!plain.calls.some((c) => c[0] === 'rotate'), '⑯ 没转的照片不产生旋转变换');

            // 面板 UI：两个旋转控件 + 版式标签
            const html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
            check(html.indexOf('id="deviceSpin"') >= 0 && (html.match(/data-spin-dir=/g) || []).length === 4,
                '⑯ 面板给两侧各放了顺/逆时针两个旋转按钮');
            const panelSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/js/app-device-panel.js'), 'utf8');
            check(/rotateDevicePhoto\(idx, dir\)/.test(panelSrc) && /syncDeviceSpin\(\)/.test(panelSrc),
                '⑯ 面板实现独立旋转与角度回显');

            // ⑱ 拼图版背景底纸改为整张显示，旧工程打开时也会规范化
            const oldBg = {
                device: { id: 'canon-eos-r50', variant: 'side' },
                layers: [
                    { type: 'photo', role: 'bg', fit: 'cover', zoom: 1.6, blur: 0.08 },
                    { type: 'photo', x: 0.6, w: 0.35, h: 1 }
                ]
            };
            check(App._normalizeDeviceBgFit.call({ template: oldBg }) === true, '⑱ 旧 cover 背景能被识别并改写');
            check(oldBg.layers[0].fit === 'cover' && oldBg.layers[0].zoom === 1, '⑱ 背景改为 cover 铺满且不放大');
            check(oldBg.layers[0].blur === 0.08 && oldBg.layers[1].fit === undefined, '⑱ 模糊值与前景照片不受影响');
            check(App._normalizeDeviceBgFit.call({ template: oldBg }) === false, '⑱ 规范化幂等');

            const ms = fs.readFileSync(path.join(ROOT, 'mobile/www/js/mobile.js'), 'utf8');
            check(/function normalizeDeviceBgFit\(tpl\)/.test(ms)
                && /normalizeDeviceBgFit\(state\.template\);/.test(ms),
                '⑱ 手机端加载模板时同样规范化背景');

            // ⑲ 背景 auto：放得下整张显示，放不下就裁切铺满
            const autoSlot = { type: 'photo', role: 'bg', fit: 'auto', x: 0, y: 0, w: 1, h: 1 };
            check(A.resolvePhotoFit({ fit: 'auto' }, 2000, 3000, 1000, 1500) === 'contain',
                '⑲ 竖图进竖槽 → 完整显示');
            check(A.resolvePhotoFit({ fit: 'auto' }, 3000, 2000, 1000, 1500) === 'cover',
                '⑲ 横图进竖槽 → 裁切铺满');
            check(A.resolvePhotoFit({ fit: 'auto' }, 2000, 2000, 1000, 1500) === 'contain',
                '⑲ 方图留白未超阈值 → 完整显示');
            check(A.resolvePhotoFit({ fit: 'auto' }, 3000, 2000, 500, 1500) === 'cover',
                '⑲ 横图进窄条 → 裁切铺满');
            check(A.resolvePhotoFit({ fit: 'contain' }, 3000, 2000, 1000, 1500) === 'contain',
                '⑲ 显式 contain 不受自动判定影响');
            const cvFit = makeCtx();
            A.drawPhoto(cvFit, { naturalWidth: 2000, naturalHeight: 3000 }, 1000, 1500, A.photoSlot(autoSlot));
            check(cvFit.calls.filter((c) => c[0] === 'drawImage').length === 2,
                '⑲ 完整显示的背景先铺同图延展再叠整图');
            const cvCover = makeCtx();
            A.drawPhoto(cvCover, { naturalWidth: 3000, naturalHeight: 2000 }, 1000, 1500, A.photoSlot(autoSlot));
            // fit:auto 横图进竖槽：现在由 autoPhotoBox 撑宽并完整显示，先垫同图虚化底再叠主图 → 2 层
            check(cvCover.calls.filter((c) => c[0] === 'drawImage').length === 2,
                '⑲ 横图进竖槽的 auto 背景：先垫底再叠完整主图（2 层）');

            // ⑳ 上下拼：上半背景与下半前景同一张照片、同一几何、都铺满不留白
            const basis = L.STACK_BASIS;
            check(Array.isArray(basis) && basis[0] === 8 && basis[1] === 5, '⑳ 导出上下拼槽位基准 8:5（下半横条像素比）');
            const st = L.buildStackTemplate(devices[0].template, devices[0].size, devices[0]);
            const stBg = st.layers.find((l) => l && l.type === 'photo' && l.role === 'bg');
            const stLow = st.layers.filter((l) => l && l.type === 'photo' && !l.role).pop();
            check(stBg && stLow && stBg.fit === 'cover' && stLow.fit === 'cover',
                '⑳ 上下拼两处都铺满（cover），不留纸边');
            check(stBg && stLow && stBg.x === stLow.x && stBg.w === stLow.w && stBg.h === stLow.h
                && stBg.y === 0 && Math.abs(stLow.y - 0.5) < 1e-6,
                '⑳ 背景与下半前景几何一致（只差 y 半区）');
            // 真正的绘制：同一张图在两处 drawImage 的目标宽高必须一样，且要铺满槽位（无白边）
            const cvUp = makeCtx(), cvLow = makeCtx();
            for (const img of [{ naturalWidth: 3000, naturalHeight: 2000 }, { naturalWidth: 2000, naturalHeight: 3000 }]) {
                const a = makeCtx(), b = makeCtx();
                A.drawPhoto(a, img, 1000, 1250, A.photoSlot(stBg));
                A.drawPhoto(b, img, 1000, 1250, A.photoSlot(stLow));
                const da = a.calls.filter((c) => c[0] === 'drawImage').pop();
                const db = b.calls.filter((c) => c[0] === 'drawImage').pop();
                check(da && db && Math.abs(da[3] - db[3]) < 0.01 && Math.abs(da[4] - db[4]) < 0.01
                    && da[3] >= 1000 - 0.01 && da[4] >= 625 - 0.01,
                    `⑳ ${img.naturalWidth}×${img.naturalHeight} 上下绘制一致且铺满槽位`, JSON.stringify([da, db]));
            }
            // 旧工程：背景 cover + 下半前景 cover → 统一保持 cover
            const oldStack = {
                device: { id: 'canon-eos-r50', variant: 'stack' },
                layers: [
                    { type: 'photo', role: 'bg', x: 0, y: 0, w: 1, h: 1, fit: 'cover', zoom: 1.3, blur: 0.02 },
                    { type: 'photo', x: 0, y: 0.5, w: 1, h: 0.5, fit: 'cover' }
                ]
            };
            check(App._normalizeDeviceBgFit.call({ template: oldStack }) === true, '⑳ 旧上下拼能被识别并改写');
            check(oldStack.layers[0].fit === 'cover' && oldStack.layers[1].fit === 'cover'
                && oldStack.layers[0].h === 0.5 && oldStack.layers[0].zoom === 1,
                '⑳ 旧工程两处改为同一几何、同 cover');
            check(App._normalizeDeviceBgFit.call({ template: oldStack }) === false, '⑳ 规范化幂等');
            // 上一版 auto+basis 的工程也要切回 cover 并清理 fitBasis
            const autoStack = {
                device: { id: 'canon-eos-r50', variant: 'stack' },
                layers: [
                    { type: 'photo', role: 'bg', fit: 'auto', fitBasis: [8, 5], x: 0, y: 0, w: 1, h: 0.5 },
                    { type: 'photo', x: 0, y: 0.5, w: 1, h: 0.5, fit: 'auto', fitBasis: [8, 5] }
                ]
            };
            check(App._normalizeDeviceBgFit.call({ template: autoStack }) === true
                && autoStack.layers[0].fit === 'cover' && autoStack.layers[1].fit === 'cover'
                && !autoStack.layers[0].fitBasis && !autoStack.layers[1].fitBasis,
                '⑳ auto 旧工程切回 cover 并清理 fitBasis');
            const ms2 = fs.readFileSync(path.join(ROOT, 'mobile/www/js/mobile.js'), 'utf8');
            check(/isStackBg \|\| isStackLow/.test(ms2) && /l\.fit = 'cover'/.test(ms2),
                '⑳ 手机端同样规范化上下拼两处');
        }
    } finally {
        if (prevWindow === undefined) delete g.window; else g.window = prevWindow;
    }
}

// ⑰ 经典卡机身框：素材接近正方形时等比缩小，宽机原样不动。
{
    // 宽机（6D 素材 3070×2226）不触发上限，占宽仍是满 .8、中心仍 .494
    const wide = L.classicBodyFrame(3070 / 2226, { width: 0.8, centerY: 0.494 });
    near(wide.w, 0.8, 1e-4, '⑰ 宽机不收，占宽仍 .8');
    near(wide.y + wide.h / 2, 0.494, 1e-4, '⑰ 宽机竖直中心仍 .494');

    // 方机（1DX 素材 1212×1267）触顶：底不压参数行 .783、顶不穿标题线 .228
    const sq = L.classicBodyFrame(1212 / 1267, { width: 0.8, centerY: 0.494 });
    check(sq.y >= 0.228 + 0.01, '⑰ 方机顶不穿标题线', sq.y.toFixed(4));
    check(sq.y + sq.h <= 0.783 - 0.01, '⑰ 方机底不压参数行', (sq.y + sq.h).toFixed(4));
    near(sq.y + sq.h / 2, 0.494, 1e-4, '⑰ 方机缩小后中心不漂');

    // 关键：等比缩小 = 宽高比守住素材比例，否则素材里的洞与 photo 槽会错位
    const frameAspect = sq.w / (sq.h * 1.5); // 画布 2:3，物理比要等于素材 w/h
    near(frameAspect, 1212 / 1267, 1e-3, '⑰ 等比缩小守住机身宽高比（洞槽不错位）');
    check(sq.w < 0.8 && sq.h < (0.8 / (1212 / 1267) / 1.5) - 0.01,
        '⑰ 方机宽高一起收，不是只压高度');

    // 异形机传宽安全区时不被误收
    const od = L.classicBodyFrame(1212 / 1267, { width: 0.4, centerY: 0.5, topLimit: 0.09, bottomLimit: 0.89 });
    near(od.w, 0.4, 1e-4, '⑰ 异形机宽安全区下占宽不动');
}

// ⑲ 三处编译点的屏幕洞用 smart + lcd：竖图/旋转图完整显示且不裁（用户截图「竖图被裁成一条」）
{
    const d = devices.find((x) => x.template && x.size);
    if (d) {
        const variants = [
            ['上下拼', L.buildStackTemplate(d.template, d.size, d)],
            ['上下拼旁注', L.buildStackAsideTemplate(d.template, d.size, d)],
            ['左右拼', L.buildSideTemplate(d.template, d.size, d)]
        ];
        for (const [name, t] of variants) {
            // 屏幕洞 = 非 bg 的 photo 层（右栏前景在 side 里是 contain，取 fit=smart 的那个）
            const screen = (t && Array.isArray(t.layers) ? t.layers : [])
                .find((l) => l && l.type === 'photo' && l.fit === 'smart');
            check(!!screen && screen.fit === 'smart' && screen.lcd === true,
                `⑲ ${name} 屏幕洞 fit=smart 且带 lcd 黑底标记`,
                screen ? `fit=${screen.fit} lcd=${screen.lcd}` : '未找到 smart 屏幕洞');
        }
    }
}

console.log('\n' + (fails.length ? `FAILED ${fails.length} 项` : '全部通过'));
process.exit(fails.length ? 1 : 0);
