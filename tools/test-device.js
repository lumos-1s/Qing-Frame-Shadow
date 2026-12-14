// 机型卡片最小回归：屏幕槽几何、经典版式居中、上下拼自动生成/铺满、EXIF 绑定、
// 套用机型清拼图、机型管理右键与重框/永久删除。纯 Node 断言，接入 check:chain。
// 用法: node tools/test-device.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const DEVICES = path.join(ROOT, 'src/renderer/assets/devices');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readDev = (id) => JSON.parse(fs.readFileSync(path.join(DEVICES, id + '.json'), 'utf8'));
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

// ── PNG 解码：只支持 8-bit RGBA 非隔行（机型素材都是这个格式），用来找 Canon 的 alpha 洞 ──
function decodePng(file) {
    const buf = fs.readFileSync(file);
    if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not png: ' + file);
    let off = 8, w = 0, h = 0, bd = 0, ct = 0, interlace = 0;
    const idat = [];
    while (off < buf.length) {
        const len = buf.readUInt32BE(off);
        const type = buf.toString('ascii', off + 4, off + 8);
        const data = buf.subarray(off + 8, off + 8 + len);
        if (type === 'IHDR') {
            w = data.readUInt32BE(0);
            h = data.readUInt32BE(4);
            bd = data[8];
            ct = data[9];
            interlace = data[12];
        } else if (type === 'IDAT') {
            idat.push(data);
        } else if (type === 'IEND') break;
        off += 12 + len;
    }
    if (bd !== 8 || ct !== 6 || interlace !== 0) throw new Error('unsupported png layout: ' + file);
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const bpp = 4, stride = w * bpp;
    const out = Buffer.alloc(w * h * bpp);
    let pos = 0;
    for (let y = 0; y < h; y++) {
        const f = raw[pos++];
        const row = raw.subarray(pos, pos + stride);
        pos += stride;
        const cur = out.subarray(y * stride, (y + 1) * stride);
        const prev = y ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? cur[x - bpp] : 0;
            const b = prev[x];
            const c = x >= bpp ? prev[x - bpp] : 0;
            let v = row[x];
            if (f === 1) v = (v + a) & 255;
            else if (f === 2) v = (v + b) & 255;
            else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
            else if (f === 4) {
                const p = a + b - c;
                const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
                v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
            }
            cur[x] = v;
        }
    }
    return { w, h, data: out };
}

// 透明像素里与画布四边连通的属于外部背景；剩下的透明区域就是机身内部的屏幕洞。
function pngHoleBox(file) {
    const png = decodePng(file);
    const { w, h, data } = png;
    const tr = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) tr[p] = data[p * 4 + 3] < 16 ? 1 : 0;
    const ext = new Uint8Array(w * h);
    const stack = [];
    const seed = (p) => { if (tr[p] && !ext[p]) { ext[p] = 1; stack.push(p); } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (stack.length) {
        const p = stack.pop();
        const x = p % w, y = (p - x) / w;
        if (x > 0) seed(p - 1);
        if (x < w - 1) seed(p + 1);
        if (y > 0) seed(p - w);
        if (y < h - 1) seed(p + w);
    }
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = y * w + x;
            if (!tr[p] || ext[p]) continue;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    return { w, h, x: x0, y: y0, bw: x1 - x0 + 1, bh: y1 - y0 + 1 };
}

const findLayer = (doc, type, from) => {
    const start = from == null ? 0 : from;
    for (let i = start; i < doc.layers.length; i++) if (doc.layers[i] && doc.layers[i].type === type) return i;
    return -1;
};

function mapPanel(imgLayer, assetW, assetH, panel) {
    return {
        x: imgLayer.x + imgLayer.w * panel.x / assetW,
        y: imgLayer.y + imgLayer.h * panel.y / assetH,
        w: imgLayer.w * panel.bw / assetW,
        h: imgLayer.h * panel.bh / assetH
    };
}

function isFullBleed(l) {
    if (!l) return false;
    if (l.role === 'bg') return true;
    return l.x <= 0.0001 && l.y <= 0.0001 && l.w >= 0.9999 && l.h >= 0.9999;
}

function layerBox(l) {
    if (!l) return null;
    if (l.type === 'line') {
        const a = Number(l.y1), b = Number(l.y2);
        if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
        return { top: Math.min(a, b), bottom: Math.max(a, b) };
    }
    if (l.type === 'text') {
        const y = Number(l.y), s = Number(l.size) || 0.014;
        if (!Number.isFinite(y)) return null;
        return { top: y - s * 0.95, bottom: y + s * 0.25 };
    }
    const y = Number(l.y), h = Number(l.h);
    if (!Number.isFinite(y) || !Number.isFinite(h)) return null;
    return { top: y, bottom: y + h };
}

function contentBox(doc) {
    let top = Infinity, bottom = -Infinity;
    for (const l of doc.layers) {
        if (isFullBleed(l)) continue;
        const b = layerBox(l);
        if (!b) continue;
        top = Math.min(top, b.top);
        bottom = Math.max(bottom, b.bottom);
    }
    return { top, bottom };
}

console.log('机型卡片回归');
console.log('─'.repeat(72));

// ── ① 内置机型文件齐全、素材路径可解析 ──
const classicIds = ['sony-a6400', 'fuji-xe4', 'sony-a7s2', 'canon-eos-r50', 'nikon-z6iii'];
const allIds = classicIds.concat(['sony-a6400-stack']);
for (const id of allIds) {
    const file = path.join(DEVICES, id + '.json');
    check(fs.existsSync(file), `① ${id}.json 在库`);
    if (!fs.existsSync(file)) continue;
    const doc = readDev(id);
    const pi = findLayer(doc, 'photo');
    check(pi >= 0, `① ${id} 有照片槽`);
    const ii = findLayer(doc, 'image');
    check(ii >= 0, `① ${id} 有机身素材层`);
    if (ii >= 0) {
        const src = String(doc.layers[ii].src || '');
        check(/^assets\/devices\//.test(src), `① ${id} 素材用相对路径`, src);
        const asset = path.join(ROOT, 'src/renderer', src);
        check(fs.existsSync(asset), `① ${id} 素材文件存在`, src);
        check(!/^data:/i.test(src), `① ${id} 素材不再是内嵌 data URI`);
    }
    if (id !== 'sony-a6400-stack') check(doc.canvasRatio === '2:3', `① ${id} 经典版式固定 2:3`);
    check(!!doc.brand && !!doc.model, `① ${id} 有品牌/型号归类`, `${doc.brand || '-'} / ${doc.model || '-'}`);
}
check(fs.existsSync(path.join(ROOT, 'src/renderer/assets/devices/nikon-z6iii.svg')), '① Nikon SVG 已恢复入库');
check(readDev('nikon-z6iii').brand === 'NIKON', '① Nikon 有品牌归类');
check(read('src/renderer/index.html').indexOf('app-device-panel.js') >= 0, '① 机型面板脚本已挂到页面');

// ── ② 屏幕槽 = 素材显示面板 → 画布坐标 ──
const panels = {
    'sony-a6400': { x: 118, y: 225, bw: 585, bh: 331 }, // 显示区再内缩 ~4px，避免吃掉面板高光边
    'fuji-xe4': { x: 118, y: 127, bw: 326, bh: 213 },
    'sony-a7s2': { x: 135, y: 290, bw: 463, bh: 365 }
};
for (const [id, panel] of Object.entries(panels)) {
    const doc = readDev(id);
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const png = decodePng(asset);
    const want = mapPanel(doc.layers[ii], png.w, png.h, panel);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, `② ${id} 屏幕槽 x`);
    near(got.y, want.y, 0.002, `② ${id} 屏幕槽 y`);
    near(got.w, want.w, 0.002, `② ${id} 屏幕槽 w`);
    near(got.h, want.h, 0.002, `② ${id} 屏幕槽 h`);
}

// Canon：屏幕是 PNG 的 alpha 洞，直接从素材反推，换图也不会漂
{
    const doc = readDev('canon-eos-r50');
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const hole = pngHoleBox(asset);
    const want = mapPanel(doc.layers[ii], hole.w, hole.h, hole);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, '② Canon 屏幕槽 x（alpha 洞）');
    near(got.y, want.y, 0.002, '② Canon 屏幕槽 y（alpha 洞）');
    near(got.w, want.w, 0.002, '② Canon 屏幕槽 w（alpha 洞）');
    near(got.h, want.h, 0.002, '② Canon 屏幕槽 h（alpha 洞）');
}

// DJI Pocket 4：竖长机身，屏幕洞同样从 alpha 反推。
// 这台机器的槽位是拿着洞的实测矩形算出来的，所以这里卡的正是「算的时候没错位」。
if (fs.existsSync(path.join(DEVICES, 'dji-osmo-pocket-4.json'))) {
    const doc = readDev('dji-osmo-pocket-4');
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    check(pi >= 0 && ii >= 0, '② Pocket 4 有照片槽与机身层');
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const hole = pngHoleBox(asset);
    check(hole.bw > 100 && hole.bh > 50, '② Pocket 4 素材带 alpha 屏幕洞', `${hole.bw}x${hole.bh}`);
    const want = mapPanel(doc.layers[ii], hole.w, hole.h, hole);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, '② Pocket 4 屏幕槽 x（alpha 洞）');
    near(got.y, want.y, 0.002, '② Pocket 4 屏幕槽 y（alpha 洞）');
    near(got.w, want.w, 0.002, '② Pocket 4 屏幕槽 w（alpha 洞）');
    near(got.h, want.h, 0.002, '② Pocket 4 屏幕槽 h（alpha 洞）');
    // 洞本身必须是 16:9 的横屏——竖长机身配横屏，槽位算错一点就会露黑边
    const aspect = (got.w * 2) / (got.h * 3);
    near(aspect, 16 / 9, 0.05, '② Pocket 4 屏幕槽是 16:9', aspect.toFixed(3));
    // 机身层按素材原始比例，不能被拉扁（Pocket 4 是 0.375 的竖条）
    const img = doc.layers[ii];
    near((img.w * 2) / (img.h * 3), hole.w / hole.h, 0.004, '② Pocket 4 机身没有被拉伸');
} else {
    check(false, '② Pocket 4 模板在库');
}

// Nikon D5200：后视机身，屏幕是 4:3 的液晶，洞同样从 alpha 反推
if (fs.existsSync(path.join(DEVICES, 'nikon-d5200.json'))) {
    const doc = readDev('nikon-d5200');
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const hole = pngHoleBox(asset);
    const want = mapPanel(doc.layers[ii], hole.w, hole.h, hole);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, '② D5200 屏幕槽 x（alpha 洞）');
    near(got.y, want.y, 0.002, '② D5200 屏幕槽 y（alpha 洞）');
    near(got.w, want.w, 0.002, '② D5200 屏幕槽 w（alpha 洞）');
    near(got.h, want.h, 0.002, '② D5200 屏幕槽 h（alpha 洞）');
    near((got.w * 2) / (got.h * 3), 4 / 3, 0.05, '② D5200 屏幕槽是 4:3');
    near((doc.layers[ii].w * 2) / (doc.layers[ii].h * 3), hole.w / hole.h, 0.004, '② D5200 机身没有被拉伸');
}

// Nikon Z50II：可翻折屏是 3:2，屏幕几乎占满下半机身，槽位错一点就会露黑边
if (fs.existsSync(path.join(DEVICES, 'nikon-z50ii.json'))) {
    const doc = readDev('nikon-z50ii');
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const hole = pngHoleBox(asset);
    const want = mapPanel(doc.layers[ii], hole.w, hole.h, hole);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, '② Z50II 屏幕槽 x（alpha 洞）');
    near(got.y, want.y, 0.002, '② Z50II 屏幕槽 y（alpha 洞）');
    near(got.w, want.w, 0.002, '② Z50II 屏幕槽 w（alpha 洞）');
    near(got.h, want.h, 0.002, '② Z50II 屏幕槽 h（alpha 洞）');
    near((got.w * 2) / (got.h * 3), 3 / 2, 0.05, '② Z50II 屏幕槽是 3:2');
    near((doc.layers[ii].w * 2) / (doc.layers[ii].h * 3), hole.w / hole.h, 0.004, '② Z50II 机身没有被拉伸');
}

// Nikon：SVG mask 里的洞就是屏幕，槽位必须与它同源
{
    const doc = readDev('nikon-z6iii');
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    const svg = read('src/renderer/assets/devices/nikon-z6iii.svg');
    const m = svg.match(/<mask id="hole">[\s\S]*?<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/);
    check(!!m, '② Nikon SVG 自带 alpha 洞');
    if (m) {
        const hole = { x: +m[1], y: +m[2], bw: +m[3], bh: +m[4] };
        const want = mapPanel(doc.layers[ii], 900, 600, hole);
        const got = doc.layers[pi];
        near(got.x, want.x, 0.002, '② Nikon 屏幕槽 x（SVG 洞）');
        near(got.y, want.y, 0.002, '② Nikon 屏幕槽 y（SVG 洞）');
        near(got.w, want.w, 0.002, '② Nikon 屏幕槽 w（SVG 洞）');
        near(got.h, want.h, 0.002, '② Nikon 屏幕槽 h（SVG 洞）');
    }
}

// 上下拼上槽：面板 590×333 全量贴住（没有 tint 层，多 4px 也不会露边）
{
    const doc = readDev('sony-a6400-stack');
    const ii = findLayer(doc, 'image');
    const pi = findLayer(doc, 'photo', ii + 1);
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const png = decodePng(asset);
    const want = mapPanel(doc.layers[ii], png.w, png.h, { x: 118, y: 225, bw: 590, bh: 333 });
    const got = doc.layers[pi];
    // 容差 0.005：A6400 的经典模板里屏幕槽是手写微调过的（比素材面板实测窄约 5px），
    // 上下拼由经典槽等比缩出，跟着这个内缩走，不该按素材实测值来卡。
    near(got.x, want.x, 0.005, '② 上下拼上槽 x');
    near(got.y, want.y, 0.005, '② 上下拼上槽 y');
    near(got.w, want.w, 0.005, '② 上下拼上槽 w');
    near(got.h, want.h, 0.005, '② 上下拼上槽 h');
}

// ── ③ 经典版式垂直居中（JSON 已预居中，运行时再调一次也必须幂等） ──
const panelSrc = read('src/renderer/js/app-device-panel.js');
const sandbox = { window: {}, console };
vm.createContext(sandbox);
vm.runInContext(panelSrc, sandbox, { filename: 'app-device-panel.js' });
const DeviceApp = sandbox.window.App;
check(!!DeviceApp && typeof DeviceApp._centerDeviceCard === 'function', '③ 机型面板已加载居中函数');

const makeCtx = (template, exif) => {
    const ctx = Object.create(DeviceApp);
    ctx.template = template;
    ctx.image = { exif: exif || {} };
    ctx.saveCurrentTemplate = () => { ctx.saved = (ctx.saved || 0) + 1; };
    ctx.scheduleRender = () => { ctx.rendered = (ctx.rendered || 0) + 1; };
    return ctx;
};

for (const id of classicIds) {
    const doc = readDev(id);
    const before = JSON.stringify(doc);
    const ctx = makeCtx(doc);
    const moved = ctx._centerDeviceCard();
    check(moved === false, `③ ${id} 已居中时不再位移`);
    check(JSON.stringify(doc) === before, `③ ${id} 居中函数幂等`);
    const b = contentBox(doc);
    near(b.top, 1 - b.bottom, 0.002, `③ ${id} 内容块上下留白一致`);
}

// 未居中的模板要被真正推动，而不是只对预居中文件有效
{
    const doc = {
        templateTag: '机型',
        layers: [
            { type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#fff' },
            { type: 'text', x: 0.5, y: 0.1, text: 'TITLE', size: 0.02, align: 'center' },
            { type: 'photo', x: 0.2, y: 0.2, w: 0.5, h: 0.2, fit: 'cover' },
            { type: 'text', x: 0.5, y: 0.5, text: 'SPEC', size: 0.014, align: 'center' },
            { type: 'text', x: 0.5, y: 0.53, text: 'DATE', size: 0.012, align: 'center' }
        ]
    };
    makeCtx(doc)._centerDeviceCard();
    const b = contentBox(doc);
    near(b.top, 1 - b.bottom, 0.002, '③ 未居中模板被推到中线');
    check(doc.layers[0].y === 0, '③ 满版背景层不跟着位移');
}

// ── ④ 上下拼下区：照片全宽贴边铺满，和上区之间没有间隙 ──
{
    const doc = readDev('sony-a6400-stack');
    const photoIdxs = doc.layers.map((l, i) => (l && l.type === 'photo' ? i : -1)).filter((i) => i >= 0);
    const lower = doc.layers[photoIdxs[photoIdxs.length - 1]];
    check(lower.fit === 'cover', '④ 下区照片 cover 铺满，不再留 contain 边');
    near(lower.x, 0, 0.0001, '④ 下区照片左贴边');
    near(lower.y, 0.5, 0.0001, '④ 下区照片紧接上区，无间隙');
    near(lower.w, 1, 0.0001, '④ 下区照片全宽');
    near(lower.h, 0.5, 0.0001, '④ 下区照片铺到画布底部');
    const paper = doc.layers.slice(0, photoIdxs[photoIdxs.length - 1]).reverse()
        .find((l) => l && l.type === 'rect' && /^#F7F4EC$/i.test(String(l.fill || '')));
    check(!!paper, '④ 下区有纸张色垫底');
    if (paper) {
        near(paper.x, lower.x, 0.0001, '④ 纸张与打印区 x 对齐');
        near(paper.y, lower.y, 0.0001, '④ 纸张与打印区 y 对齐');
        near(paper.w, lower.w, 0.0001, '④ 纸张与打印区 w 对齐');
        near(paper.h, lower.h, 0.0001, '④ 纸张与打印区 h 对齐');
    }
}

// ── ⑤ EXIF：按 bind 更新、日期保留地点、缺字段隐藏、旧模板回落最后两行 ──
const fuji = readDev('fuji-xe4');
const spec = fuji.layers.find((l) => l.bind === 'exif.spec');
const date = fuji.layers.find((l) => l.bind === 'exif.date');
check(!!spec && !!date, '⑤ 经典模板有 exif.spec / exif.date 绑定');
check(date && date.place === '杭州', '⑤ 日期行带 place 字段');
{
    const ctx = makeCtx(fuji, {
        aperture: 'f/2.8', shutter: '1/250s', iso: 'ISO400', dateTime: '2026-12-10 12:34'
    });
    ctx._applyExifToCard();
    check(spec.text === 'f/2.8 · 1/250s · ISO400', '⑤ 参数行接真实 EXIF', spec.text);
    check(date.text === '2026.12 · 杭州', '⑤ 日期行更新且不丢地点', date.text);
    check(spec.visible === 1 && date.visible === 1, '⑤ 有 EXIF 时两行可见');
    check(ctx.saved > 0 && ctx.rendered > 0, '⑤ EXIF 更新后落盘并重绘');
}
{
    const ctx = makeCtx(fuji, {});
    ctx._applyExifToCard();
    check(spec.text === '' && spec.visible === 0, '⑤ 缺参数时参数行清空隐藏');
    check(date.text === '' && date.visible === 0, '⑤ 缺日期时日期行清空隐藏');
}
{
    // 旧模板没有 bind：回落到最后两个 text，并从旧文案里把城市留下
    const old = readDev('sony-a6400');
    for (const l of old.layers) {
        if (l.type !== 'text') continue;
        delete l.bind;
        delete l.place;
    }
    const texts = old.layers.filter((l) => l.type === 'text');
    texts[texts.length - 1].text = '2026.12 · 杭州';
    const ctx = makeCtx(old, { aperture: 'f/2', shutter: '1/100s', iso: 'ISO200', dateTime: '2026:11:02 08:00' });
    ctx._applyExifToCard();
    check(texts[texts.length - 2].text === 'f/2 · 1/100s · ISO200', '⑤ 旧模板参数行仍能更新');
    check(texts[texts.length - 1].text === '2026.11 · 杭州', '⑤ 旧模板日期保留城市');
    check(texts[texts.length - 1].place === '杭州', '⑤ 旧模板把城市记忆成 place');
}
{
    // 普通预设没有机型标记：哪怕最后也是两行字，也不能被 EXIF 改写
    const normal = {
        templateTag: '边框',
        layers: [
            { type: 'text', x: 0.5, y: 0.8, text: 'A', size: 0.02 },
            { type: 'text', x: 0.5, y: 0.9, text: 'B', size: 0.02 }
        ]
    };
    const ctx = makeCtx(normal, { aperture: 'f/9' });
    ctx._applyExifToCard();
    check(normal.layers[0].text === 'A' && normal.layers[1].text === 'B', '⑤ 普通预设不被 EXIF 改写');
}

// ── ⑥ 套用机型：清拼图 + 记 device 标记 + 切回画布 ──
{
    const tplSrc = read('src/renderer/js/app-templates.js');
    const mi = tplSrc.indexOf('mergePreset(prevTpl, p)');
    const mergeBlock = tplSrc.slice(mi, tplSrc.indexOf('applyPreset(p)', mi));
    check(/!\s*this\._deviceApplying/.test(mergeBlock), '⑥ mergePreset 在套用机型时不保留旧拼图');
    check(panelSrc.indexOf('this._deviceApplying = true') >= 0, '⑥ applyDevice 会置临时标志');
    check(/this\.template\.device\s*=/.test(panelSrc), '⑥ 套用后把 device id/variant 写进模板');
    check(panelSrc.indexOf("switchTab('canvas')") >= 0, '⑥ 套用后切回画布，退出拼图页');
    check(panelSrc.indexOf("setCanvasSubTab('device')") >= 0, '⑥ 套用后右栏切到机型子页');
    check(panelSrc.indexOf('this._centerDeviceCard()') >= 0, '⑥ 经典版式套用后居中');
    const appSrc = read('src/renderer/js/app.js');
    const ai = appSrc.indexOf('afterImageSelect()');
    const afterBlock = appSrc.slice(ai, ai + 2600);
    check(afterBlock.indexOf('_applyExifToCard') >= 0, '⑥ 切图后刷新机型 EXIF');
    check(afterBlock.indexOf('syncDeviceState') >= 0, '⑥ 切图后恢复机型高亮/版式按钮');
}

// 行为验证：用桩跑一遍 applyDevice，确认真实调用顺序（而不只是源码里有那行字）。
{
    const dev = {
        id: 'sony-a6400',
        name: '机型卡片 · SONY A6400',
        template: readDev('sony-a6400'),
        stackTemplate: readDev('sony-a6400-stack')
    };
    const ctx = makeCtx(null, {
        aperture: 'f/2.8', shutter: '1/250s', iso: 'ISO400', dateTime: '2026-12-10 12:34'
    });
    ctx._deviceList = { builtin: [dev], user: [], hiddenCount: 0 };
    ctx.images = [{ name: 'photo.jpg' }];
    ctx._deviceApplied = '';
    ctx._deviceLayout = 'stack';
    ctx._deviceApplying = false;
    ctx.switchTab = (name) => { ctx.tab = name; };
    ctx.setStatus = (status) => { ctx.status = status; };
    ctx.syncDeviceState = () => { ctx.synced = (ctx.synced || 0) + 1; };
    let seenFlag = null;
    ctx.applyPresetToCurrent = (tpl) => {
        seenFlag = ctx._deviceApplying;
        ctx.template = JSON.parse(JSON.stringify(tpl));
        return true;
    };
    ctx.applyDevice('sony-a6400', 'classic');
    check(seenFlag === true, '⑥ 套用期间 _deviceApplying=true');
    check(ctx._deviceApplying === false, '⑥ 套用结束标志复位（不会污染下一次普通预设）');
    check(ctx.template && ctx.template.device
        && ctx.template.device.id === 'sony-a6400'
        && ctx.template.device.variant === 'classic', '⑥ 套用后模板记下 device/variant');
    check(ctx.tab === 'canvas', '⑥ 行为：套用后切到画布页');
    const specLayer = ctx.template.layers.find((l) => l.bind === 'exif.spec');
    check(!!specLayer && specLayer.text === 'f/2.8 · 1/250s · ISO400', '⑥ 行为：套用后立刻填当前照片 EXIF');
    ctx.applyDevice('sony-a6400', 'stack');
    check(ctx.template.device.variant === 'stack', '⑥ 行为：切上下拼后 variant 跟随');
}

// ── ⑦ 机型管理：右键菜单 + 重框替换原机型 + 永久删除 ──
{
    const mainSrc = read('src/main/index.js');
    const ds = mainSrc.indexOf("handleIpc('delete-device'");
    const de = mainSrc.indexOf("handleIpc('list-logos'", ds);
    check(ds >= 0 && de > ds, '⑦ 找到 delete-device 实现');
    const block = mainSrc.slice(ds, de);
    // 删除的「删哪些文件」搬进了 device-files（共用机身要引用计数，单独成模块才好测）。
    // 这里同时盯住调用点与实现，避免以后又各写一份。
    const filesSrc = read('src/main/device-files.js');
    check(block.indexOf('deleteDeviceFiles(dir, safe)') >= 0, '⑦ 删除交给 device-files 执行');
    check(filesSrc.indexOf("unlinkSync(path.join(dir, fid + '.json'))") >= 0, '⑦ 内置与自建都真删 JSON');
    check(/IMG_EXTS = \['\.png', '\.svg'/.test(filesSrc), '⑦ 永久删除时清理素材文件');
    check(filesSrc.indexOf("VARIANTS.indexOf(String(t.variant || '').toLowerCase()) < 0") >= 0,
        '⑦ 删除机型时连版式变体（上下拼 / 左右拼）一起清理');
    check(/VARIANTS = \['stack', 'side'\]/.test(read('src/shared/device-layouts.js')),
        '⑦ 变体白名单含左右拼（删除与列表共用一张表）');
    check(filesSrc.indexOf('left.length') >= 0, '⑦ 共用底图要等最后一台走才回收');
    check(block.indexOf('writeHiddenDevices') >= 0, '⑦ 只读环境退回隐藏清单');
    const panel = read('src/renderer/js/app-device-panel.js');
    check(panel.indexOf('永久删除') >= 0, '⑦ 删除文案改成永久删除');
    check(panel.indexOf('会直接删除安装目录里的素材与模板') >= 0, '⑦ 内置机型删除也明确会删安装目录文件');
    check(panel.indexOf("name += '（我的）'") < 0, '⑦ 重框不再另存「（我的）」副本');

    const ss = mainSrc.indexOf("handleIpc('save-device'");
    const se = mainSrc.indexOf("handleIpc('promote-device'", ss);
    const saveBlock = mainSrc.slice(ss, se);
    check(saveBlock.indexOf('const isBuiltin') >= 0 && saveBlock.indexOf('const dir = isBuiltin ? DEVICES_DIR') >= 0,
        '⑦ 重框内置机型时写回安装目录');
    check(saveBlock.indexOf('Object.assign({}, base') >= 0, '⑦ 替换时保留品牌/型号/分组/别名');
    check(saveBlock.indexOf('replaced: !!isBuiltin') >= 0, '⑦ 保存结果区分「替换」与「新建」');

    const html = read('src/renderer/index.html');
    check(html.indexOf('id="canvasSubDevice"') >= 0, '⑦ 机型参数在右栏有独立子页');
    const sub = html.slice(html.indexOf('id="canvasSubDevice"'), html.indexOf('id="panel-text"'));
    check(sub.indexOf('id="dlStack"') >= 0 && sub.indexOf('id="dfX"') >= 0,
        '⑦ 版式与取景滑块搬到右栏');
    check(sub.indexOf('id="dlSide"') >= 0, '⑦ 第三种版式「左右拼」有独立按钮');
    check(sub.indexOf('id="btnReframeDevice"') >= 0 && sub.indexOf('id="btnDeviceDelete"') >= 0,
        '⑦ 重框/删除在右栏');
    check(html.indexOf('id="deviceMenu"') >= 0, '⑦ 卡片管理收进右键菜单');
    const left = html.slice(html.indexOf('id="sideDeviceBody"'), html.indexOf('id="sideGradeBody"'));
    check(left.indexOf('id="deviceLayout"') < 0 && left.indexOf('id="deviceFocus"') < 0,
        '⑦ 左栏不再重复放版式/取景控件');
    check(panel.indexOf("this._showDeviceMenu(d, e.clientX, e.clientY)") >= 0,
        '⑦ 机型卡片绑定 contextmenu');
    check(panel.indexOf("else if (act === 'reframe') this.openDeviceAdd(id)") >= 0,
        '⑦ 右键可重框屏幕');
}

// ── ⑧ 上下拼变体必须真的挂到机型上（否则「版式」整行永远不出现） ──
{
    const mainSrc = read('src/main/index.js');
    const rs = mainSrc.indexOf('function readDeviceLib');
    const re = mainSrc.indexOf("handleIpc('list-devices'", rs);
    check(rs >= 0 && re > rs, '⑧ 找到 readDeviceLib');
    const readBlock = mainSrc.slice(rs, re);
    check(readBlock.indexOf('stacks.length = 0') < 0, '⑧ readDeviceLib 不清空已收集的上下拼变体');
    const ls = mainSrc.indexOf("handleIpc('list-devices'");
    const le = mainSrc.indexOf("handleIpc('restore-devices'", ls);
    const listBlock = mainSrc.slice(ls, le);
    check((listBlock.match(/readDeviceLib\(/g) || []).length === 2, '⑧ list-devices 同时读取内置与自建');
    check(listBlock.indexOf('attachLayouts(builtin.concat(user), stacks)') >= 0,
        '⑧ list-devices 把变体挂到机型上（经典 / 上下拼 / 左右拼共用一份规则）');
    const base = readDev('sony-a6400');
    const stack = readDev('sony-a6400-stack');
    check(stack.variant === 'stack' && stack.group === base.group, '⑧ A6400 上下拼与经典同 group');
    check(stack.layers.some((l) => l && l.type === 'photo' && String(l.role || '') !== 'bg'),
        '⑧ 上下拼有屏幕主照片槽');
}

// ── ⑨ 所有机型都有上下拼：没有手写 JSON 的按经典模板现场编译 ──
{
    const { buildStackTemplate, buildSideTemplate, attachLayouts } = require('../src/main/device-stack');
    const mainSrc = read('src/main/index.js');
    check(mainSrc.indexOf("require('./device-stack')") >= 0, '⑨ 主进程接入拼图版式编译器');
    check(read('src/shared/device-layouts.js').indexOf('buildStackTemplate(d.template, d.size, d)') >= 0,
        '⑨ 读库时为没有变体的机型生成上下拼');
    check(typeof attachLayouts === 'function' && typeof buildSideTemplate === 'function',
        '⑨ 变体装配与左右拼编译器可单独调用');

    const files = fs.readdirSync(DEVICES).filter((f) => /\.json$/i.test(f));
    const classics = [];
    for (const f of files) {
        let t = null;
        try { t = JSON.parse(fs.readFileSync(path.join(DEVICES, f), 'utf8')); } catch (_) { continue; }
        if (String(t.variant || '').toLowerCase() === 'stack') continue;
        if (!Array.isArray(t.layers) || !t.layers.some((l) => l && l.type === 'photo')) continue;
        classics.push({ id: f.replace(/\.json$/i, ''), t });
    }
    check(classics.length >= 5, '⑨ 内置经典机型都参与编译', classics.map((x) => x.id).join(','));

    let bad = '';
    for (const { id, t } of classics) {
        const stack = buildStackTemplate(t, null);
        if (!stack) { bad = id + ' 无结果'; break; }
        const img = stack.layers.find((l) => l && l.type === 'image');
        const upper = stack.layers.find((l) => l && l.type === 'photo' && String(l.role || '') !== 'bg');
        const lower = stack.layers.filter((l) => l && l.type === 'photo').find((l) => l.y >= 0.49);
        if (!img || !upper || !lower) { bad = id + ' 缺层'; break; }
        if (stack.canvasRatio !== '4:5') { bad = id + ' 比例 ' + stack.canvasRatio; break; }
        if (lower.fit !== 'cover') { bad = id + ' 下区 ' + lower.fit; break; }
        if (lower.x !== 0 || lower.y !== 0.5 || lower.w !== 1 || lower.h !== 0.5) {
            bad = id + ' 下区没有贴边铺满';
            break;
        }
        if (!(upper.x >= img.x - 0.001 && upper.y >= img.y - 0.001
            && upper.x + upper.w <= img.x + img.w + 0.001
            && upper.y + upper.h <= img.y + img.h + 0.001)) {
            bad = id + ' 屏幕槽跑出机身';
            break;
        }
        // 机身要「有分量」但别压满半页：上下两块视觉重量才平衡。
        // 宽机顶宽度，方机顶高度，所以按「宽或高至少一个够大」判。
        if (img.h > 0.36 + 0.0001) { bad = id + ' 机身压满上区'; break; }
        if (!(img.w >= 0.44 || img.h >= 0.26)) { bad = id + ' 上区机身太小(' + img.w + '/' + img.h + ')'; break; }
    }
    check(!bad, '⑨ 每个经典机型都能生成可用的上下拼', bad);

    const { BODY_SCALE } = require('../src/main/device-stack');
    const a = buildStackTemplate(readDev('sony-a6400'), { w: 1156, h: 608 });
    const ai = a.layers.find((l) => l.type === 'image');
    const au = a.layers.find((l) => l.type === 'photo' && String(l.role || '') !== 'bg');
    const classic = readDev('sony-a6400');
    const ci = classic.layers.find((l) => l.type === 'image');
    const cp = classic.layers.find((l) => l.type === 'photo');
    // 上区机身：万宽机先顶满宽再收一档，高度不许越过分隔线
    near(ai.w, 0.94 * BODY_SCALE, 0.001, '⑨ A6400 上区机身按住收一档');
    check(ai.h <= 0.5 + 0.0001, '⑨ A6400 机身高不越上半页', ai.h.toFixed(4));
    // 4:5 画布的物理高宽比 = 素材比例，被拉伸就说明算错了
    near((ai.h * 1.25) / ai.w, 608 / 1156, 0.002, '⑨ A6400 机身未被拉伸');
    // 屏幕槽跟随机身缩放：相对机身的偏移与占比必须守恒（用比例验，不锁死像素值）
    near((au.x - ai.x) / ai.w, (cp.x - ci.x) / ci.w, 0.002, '⑨ 屏幕槽 x 跟随机身缩放');
    near((au.y - ai.y) / ai.h, (cp.y - ci.y) / ci.h, 0.002, '⑨ 屏幕槽 y 跟随机身缩放');
    near(au.w / ai.w, cp.w / ci.w, 0.002, '⑨ 屏幕槽 w 跟随机身缩放');
    near(au.h / ai.h, cp.h / ci.h, 0.002, '⑨ 屏幕槽 h 跟随机身缩放');

    // 上下拼的第二种排版（左机右文）：同一张 4:5 画布，只换上半页的排布。
    // 洞必须还在机身里、机身不许越到右半、文案列不许压到机身上、文案底不许掉进照片区。
    const { buildStackAsideTemplate } = require('../src/main/device-stack');
    let asideBad = '';
    for (const { id, t } of classics) {
        const aside = buildStackAsideTemplate(t, null, {});
        if (!aside) { asideBad = id + ' 无结果'; break; }
        const img = aside.layers.find((l) => l && l.type === 'image');
        const hole = aside.layers.find((l) => l && l.type === 'photo' && String(l.role || '') !== 'bg');
        const texts = aside.layers.filter((l) => l && l.type === 'text');
        if (aside.canvasRatio !== '4:5' || aside.variant !== 'stack' || aside.stackStyle !== 'aside') {
            asideBad = id + ' 变体/比例不对'; break;
        }
        if (!img || !hole) { asideBad = id + ' 缺层'; break; }
        if (!(hole.x >= img.x - 0.001 && hole.y >= img.y - 0.001
            && hole.x + hole.w <= img.x + img.w + 0.001
            && hole.y + hole.h <= img.y + img.h + 0.001)) {
            asideBad = id + ' 屏幕槽跑出机身'; break;
        }
        if (img.x + img.w > 0.5 + 0.0001) { asideBad = id + ' 机身越到右半'; break; }
        if (!texts.length || Math.min.apply(null, texts.map((x) => x.x - (x.maxW || 0.4) / 2)) < 0.5) {
            asideBad = id + ' 文案压到机身'; break;
        }
        if (Math.max.apply(null, texts.map((x) => x.y)) > 0.5) { asideBad = id + ' 文案掉进照片区'; break; }
    }
    check(!asideBad, '⑨ 每个经典机型都能生成左机右文', asideBad);
}

// ── ⑩ 机型按名字自动归类：品牌 / 型号拆开，内置机型原值优先 ──
{
    const { inferDeviceMeta } = require('../src/main/device-brand');
    const meta = (name, id) => inferDeviceMeta(name, id);

    // 中英文品牌、长别名优先于短别名
    check(meta('NIKON Z6 III').brand === 'NIKON' && meta('NIKON Z6 III').model === 'Z6 III',
        '⑩ 英文品牌 + 型号', JSON.stringify(meta('NIKON Z6 III')));
    check(meta('索尼 A7M4').brand === 'SONY' && meta('索尼 A7M4').model === 'A7M4',
        '⑩ 中文品牌 + 型号', JSON.stringify(meta('索尼 A7M4')));
    check(meta('FUJIFILM X-T4').brand === 'FUJIFILM' && meta('FUJIFILM X-T4').model === 'X-T4',
        '⑩ FUJIFILM 不被 FUJI 抢先', JSON.stringify(meta('FUJIFILM X-T4')));
    check(meta('FUJI X100V').brand === 'FUJIFILM' && meta('FUJI X100V').model === 'X100V',
        '⑩ FUJI 短别名', JSON.stringify(meta('FUJI X100V')));
    check(meta('OM SYSTEM OM-1').brand === 'OM SYSTEM' && meta('OM SYSTEM OM-1').model === 'OM-1',
        '⑩ OM SYSTEM 不被 OLYMPUS 抢先', JSON.stringify(meta('OM SYSTEM OM-1')));

    // 没写品牌时按型号前缀猜
    check(meta('A7M4').brand === 'SONY' && meta('A7M4').model === 'A7M4',
        '⑩ A7 系列猜索尼', JSON.stringify(meta('A7M4')));
    check(meta('ILCE-6400').brand === 'SONY', '⑩ ILCE 猜索尼', JSON.stringify(meta('ILCE-6400')));
    check(meta('EOS R50').brand === 'CANON', '⑩ EOS 猜佳能', JSON.stringify(meta('EOS R50')));
    check(meta('Z6III').brand === 'NIKON', '⑩ Z 系列猜尼康', JSON.stringify(meta('Z6III')));
    check(meta('X100V').brand === 'FUJIFILM', '⑩ X100 猜富士', JSON.stringify(meta('X100V')));
    check(meta('GR III').brand === 'RICOH', '⑩ GR 猜理光', JSON.stringify(meta('GR III')));
    check(meta('大疆 Mavic 4').brand === 'DJI' && meta('大疆 Mavic 4').model === 'Mavic 4',
        '⑩ 中文品牌别名', JSON.stringify(meta('大疆 Mavic 4')));

    // 名字清理：内置中文模板名、我的机型后缀、无名字时回退文件名
    check(meta('机型卡片 · SONY A6400').brand === 'SONY' && meta('机型卡片 · SONY A6400').model === 'A6400',
        '⑩ 去掉「机型卡片 ·」前缀', JSON.stringify(meta('机型卡片 · SONY A6400')));
    check(meta('SONY A6400（我的）').model === 'A6400',
        '⑩ 去掉「（我的）」后缀', JSON.stringify(meta('SONY A6400（我的）')));
    check(meta('SONY A6400 · 上下拼').model === 'A6400',
        '⑩ 去掉「上下拼」后缀', JSON.stringify(meta('SONY A6400 · 上下拼')));
    check(meta('', 'sony-a6400').brand === 'SONY' && meta('', 'sony-a6400').model === 'A6400',
        '⑩ 空名字回退文件 id', JSON.stringify(meta('', 'sony-a6400')));
    check(meta('A6400 相机').model === 'A6400',
        '⑩ 去掉「相机」尾缀', JSON.stringify(meta('A6400 相机')));

    // 认不出就宁可不猜：品牌留空、型号保留原名字
    check(meta('我的神秘相机').brand === '' && meta('我的神秘相机').model.length > 0,
        '⑩ 未知品牌不乱猜、型号保留', JSON.stringify(meta('我的神秘相机')));
    check(meta('SONYAlpha 7').brand === '', '⑩ 拉丁品牌必须整词匹配', JSON.stringify(meta('SONYAlpha 7')));
    check(meta('', 'u1a2b3c').brand === '' && meta('', 'u1a2b3c').model === '',
        '⑩ 纯用户 id 不产生假型号', JSON.stringify(meta('', 'u1a2b3c')));

    // 主进程接线：读取与保存统一走 shared 契约（字段优先级只在契约里定义一次）
    const mainSrc = read('src/main/index.js');
    check(mainSrc.indexOf("require('./device-brand')") >= 0, '⑩ 主进程引入归类模块');
    check((mainSrc.match(/normalizeDevice\(/g) || []).length >= 2,
        '⑩ 读取与保存两处都走统一归一化');
    check(mainSrc.indexOf('out.brand = info.brand;') >= 0
        && mainSrc.indexOf('out.model = info.model;') >= 0,
        '⑩ 保存时把归一化结果落到磁盘');

    // 内置模板本来就有品牌的，推断结果不能覆盖；缺品牌的才补上
    for (const { id, t } of (() => {
        const list = [];
        for (const f of fs.readdirSync(DEVICES).filter((x) => /\.json$/i.test(x))) {
            let t = null;
            try { t = JSON.parse(fs.readFileSync(path.join(DEVICES, f), 'utf8')); } catch (_) { continue; }
            if (String(t.variant || '').toLowerCase() === 'stack') continue;
            list.push({ id: f.replace(/\.json$/i, ''), t });
        }
        return list;
    })()) {
        const inferred = meta(t.templateName || id, id);
        const brand = String(t.brand || inferred.brand || '').trim();
        const model = String(t.model || inferred.model || '').trim();
        check(!t.brand || brand === t.brand, `⑩ ${id} 内置品牌不被覆盖`, brand);
        check(!t.model || model === t.model, `⑩ ${id} 内置型号不被覆盖`, model);
    }
}

// ── ⑪ 机型元数据统一契约：normalizeDevice 是内置/自建共用的唯一解析器 ──
{
    const schema = require('../src/shared/device-schema');
    const bridge = require('../src/main/device-brand');
    const norm = schema.normalizeDevice;

    // 转接层与 shared 必须是同一实现，杜绝「两份逻辑各自演化」
    check(bridge.normalizeDevice === schema.normalizeDevice
        && bridge.inferDeviceMeta === schema.inferDeviceMeta,
        '⑪ 转接层与 shared 契约是同一实现');
    check(typeof bridge.cleanName === 'function' && typeof bridge.BRANDS === 'object',
        '⑪ 旧 API 全部保留兼容');

    // 内置机型：显式字段优先于名字推断，分组/别名原样透传
    const builtin = norm({
        templateName: 'SONY A6400', brand: 'CUSTOM BRAND', model: 'CUSTOM MODEL',
        group: 'g1', aliases: ['A', 'B']
    }, 'sony-a6400');
    check(builtin.brand === 'CUSTOM BRAND' && builtin.model === 'CUSTOM MODEL',
        '⑪ 显式品牌/型号优先于推断', JSON.stringify(builtin));
    check(builtin.group === 'g1' && builtin.id === 'sony-a6400',
        '⑪ 显式分组与 id 保留', JSON.stringify(builtin));
    check(JSON.stringify(builtin.aliases) === '["A","B"]',
        '⑪ 别名透传', JSON.stringify(builtin.aliases));

    // 自建机型：只填名字也能拆出品牌/型号；group 缺省回退 id
    const custom = norm({ templateName: '索尼 A7M4' }, 'u1a2b3c', { custom: true });
    check(custom.brand === 'SONY' && custom.model === 'A7M4',
        '⑪ 自建机型按名字推断', JSON.stringify(custom));
    check(custom.custom === true && custom.group === 'u1a2b3c',
        '⑪ custom 标记与 group 回退 id', JSON.stringify(custom));

    // 别名：去空、去重、最多 8 条
    const aliased = norm({ templateName: 'X', aliases: [' a ', '', 'a', 'b', 'a', 'c', 'd', 'e', 'f', 'g', 'h'] }, 'x');
    check(JSON.stringify(aliased.aliases) === '["a","b","c","d","e","f","g","h"]',
        '⑪ 别名去空去重且最多 8 条', JSON.stringify(aliased.aliases));

    // 空输入健壮性：返回结构完整而不是 undefined 炸裂
    check(JSON.stringify(norm(null, '')) === JSON.stringify({
        id: '', name: '', brand: '', model: '', category: '', color: '', group: '', body: '',
        aliases: [], custom: false
    }), '⑪ 空输入返回完整空结构', JSON.stringify(norm(null, '')));

    // UMD：浏览器环境（无 module）也要挂出全局，供渲染层复用
    const sandbox = {};
    vm.runInNewContext(read('src/shared/device-schema.js'), sandbox);
    check(typeof sandbox.QfsDeviceSchema === 'object'
        && typeof sandbox.QfsDeviceSchema.normalizeDevice === 'function',
        '⑪ 浏览器 UMD 全局导出');
}

// ── ⑫ A1：机型分类自动推断与筛选接线 ────────────────────────────────
{
    const schema = require('../src/shared/device-schema');
    const cat = schema.inferCategory;

    // 分类按型号名推断：画幅/级别粗分，覆盖中英文与自建机型
    check(cat('NIKON Z6 III', 'nikon-z6iii') === '全画幅',
        '⑫ Z6 III 归全画幅', cat('NIKON Z6 III', 'nikon-z6iii'));
    check(cat('SONY A7S II', 'sony-a7s2') === '全画幅',
        '⑫ A7S II 归全画幅', cat('SONY A7S II', 'sony-a7s2'));
    check(cat('索尼 A6400', 'sony-a6400') === 'APS-C',
        '⑫ A6400 归 APS-C', cat('索尼 A6400', 'sony-a6400'));
    check(cat('CANON EOS R50', 'canon-eos-r50') === 'APS-C',
        '⑫ R50 归 APS-C', cat('CANON EOS R50', 'canon-eos-r50'));
    check(cat('FUJIFILM X-E4', 'fuji-xe4') === 'APS-C',
        '⑫ X-E4 归 APS-C', cat('FUJIFILM X-E4', 'fuji-xe4'));
    // 新增机型兜底：模型名不在规则里就会掉进「其他」，等于自动归类失效
    check(cat('NIKON Z 30', 'nikon-z30') === 'APS-C',
        '⑫ Z 30 归 APS-C', cat('NIKON Z 30', 'nikon-z30'));
    check(fs.existsSync(path.join(DEVICES, 'nikon-z30.png')),
        '⑫ Z 30 素材已入库');
    // 松下 L 卡口全画幅：S 系列规则要能认出来，但尾部断言不能误吞 S120 / X-S10
    check(cat('LUMIX S5M2', 'panasonic-s5m2') === '全画幅',
        '⑫ LUMIX S5M2 归全画幅', cat('LUMIX S5M2', 'panasonic-s5m2'));
    check(cat('PANASONIC S120', 'panasonic-s120') !== '全画幅',
        '⑫ S120 不被 S 系列规则误吞', cat('PANASONIC S120', 'panasonic-s120'));
    check(fs.existsSync(path.join(DEVICES, 'panasonic-s5m2.png')),
        '⑫ S5M2 素材已入库');
    check(cat('SONY ZV-E1', 'zv-e1') === 'Vlog',
        '⑫ ZV-E1 归 Vlog', cat('SONY ZV-E1', 'zv-e1'));
    check(cat('FUJIFILM GFX100 II', 'gfx100ii') === '中画幅',
        '⑫ GFX 归中画幅', cat('FUJIFILM GFX100 II', 'gfx100ii'));
    check(cat('未知机型 XYZ', 'u123') === '其他',
        '⑫ 认不准落其他', cat('未知机型 XYZ', 'u123'));

    // 显式 category 优先于推断（用户可在 JSON 里覆盖）
    const explicit = schema.normalizeDevice({ templateName: 'SONY A7S II', category: '我的分类' }, 'x');
    check(explicit.category === '我的分类',
        '⑫ 显式 category 优先', explicit.category);

    // normalizeDevice 输出带 category，空输入也要有该字段
    check(schema.normalizeDevice({ templateName: 'SONY A6400' }, 'a6400').category === 'APS-C',
        '⑫ normalizeDevice 输出带分类');

    // UI/逻辑接线：分类容器、chip 渲染、三维过滤都在
    const html = read('src/renderer/index.html');
    check(html.indexOf('id="deviceCategories"') >= 0,
        '⑫ 分类 chip 容器已加入界面');
    const panel = read('src/renderer/js/app-device-panel.js');
    check(panel.indexOf('_deviceCategory') >= 0
        && panel.indexOf('_renderCategoryChips') >= 0,
        '⑫ 分类状态与 chip 渲染已接线');
    check(panel.indexOf('data-category') >= 0
        && /if \(category\)/.test(panel),
        '⑫ 分类点击监听与三维过滤已接线');

    // 主进程落盘 category
    const mainSrc = read('src/main/index.js');
    check(mainSrc.indexOf('out.category = info.category') >= 0,
        '⑫ 保存机型时分类落盘');
}

// ── ⑬ 机型左栏能上下滚：.side-body 自己不带 overflow，列表必须接管 ──
// 踩过的坑：机型页签抄了结构没抄滚动，机型一多就溢出到侧栏外被裁掉，滚轮毫无反应。
{
    const css = read('src/renderer/css/style.css');
    const rule = (css.match(/\.device-grid\s*\{[^}]*\}/) || [''])[0];
    check(/overflow-y:\s*auto/.test(rule), '⑬ 机型网格自己接管纵向滚动', rule);
    check(/flex:\s*1/.test(rule) && /min-height:\s*0/.test(rule),
        '⑬ 机型网格参与弹性布局（否则算不出滚动高度）', rule);
    check(/align-content:\s*start/.test(rule), '⑬ 滚动时卡片顶部对齐、不被拉伸', rule);
    // 空列表不该占位，否则空态提示会被推到栏底
    check(css.indexOf('.device-grid:empty') >= 0, '⑬ 空机型时不占位');
    // 顶部筛选条被压扁 = 可滚区域消失，固定住
    const brands = (css.match(/\.device-brands\s*\{[^}]*\}/) || [''])[0];
    check(/flex:\s*0 0 auto/.test(brands), '⑬ 品牌/分类筛选条不参与压缩', brands);
}

// ── ⑭ 按照片 EXIF 自动套用机型：Make/Model → 机型库 ──
// 判定逻辑在 shared/device-schema.js（纯函数），这里是它的契约：认得出、认不准就别认。
{
    const schema = require('../src/shared/device-schema');
    const lib = [
        schema.normalizeDevice({ templateName: '机型卡片 · SONY A6400', brand: 'SONY', model: 'A6400', aliases: ['ILCE-6400'] }, 'sony-a6400'),
        schema.normalizeDevice({ templateName: 'CANON EOS R50', brand: 'CANON', model: 'EOS R50' }, 'canon-eos-r50'),
        schema.normalizeDevice({ templateName: 'NIKON Z 30', brand: 'NIKON', model: 'Z 30' }, 'nikon-z30'),
        schema.normalizeDevice({ templateName: 'LUMIX S5M2', brand: 'PANASONIC', model: 'S5M2', aliases: ['DC-S5M2'] }, 'panasonic-s5m2')
    ];
    const hit = (make, model) => schema.matchDeviceByExif(lib, { make, model });
    const id = (make, model) => { const h = hit(make, model); return h ? h.id : ''; };

    check(id('SONY', 'ILCE-6400') === 'sony-a6400', '⑭ 索尼别名 ILCE-6400 → A6400', id('SONY', 'ILCE-6400'));
    check(id('Canon', 'Canon EOS R50') === 'canon-eos-r50', '⑭ 大小写/空格差异不影响命中');
    check(id('NIKON CORPORATION', 'NIKON Z 30') === 'nikon-z30', '⑭ NIKON CORPORATION 归一后命中');
    check(id('Panasonic', 'DC-S5M2') === 'panasonic-s5m2', '⑭ 松下 DC- 前缀别名');
    check(id('', 'A6400') === 'sony-a6400', '⑭ 没有 Make 时按型号命中');
    // 认不准就不认：品牌明确不符、型号过短、库外机型，一律返回 null（交给用户点）
    check(!hit('Canon', 'ILCE-6400'), '⑭ 品牌不符不套用', JSON.stringify(hit('Canon', 'ILCE-6400')));
    check(!hit('SONY', 'A6'), '⑭ 过短型号不匹配');
    check(!hit('SONY', 'A6400 MARK II ULTRA'), '⑭ 型号长度差过大不算同一台');
    check(!hit('Apple', 'iPhone 15 Pro'), '⑭ 库外机型不套用');
    // 口袋云台/运动相机：DJI 机身里的写法五花八门（Osmo Pocket 4 / POCKET4 / DJI Pocket 4）
    const dji = [
        schema.normalizeDevice(readDev('dji-osmo-pocket-4'), 'dji-osmo-pocket-4')
    ];
    const djiId = (make, model) => {
        const h = schema.matchDeviceByExif(dji, { make, model });
        return h ? h.id : '';
    };
    check(djiId('DJI', 'Osmo Pocket 4') === 'dji-osmo-pocket-4', '⑭ 大疆 Osmo Pocket 4 命中');
    check(djiId('DJI', 'Pocket 4') === 'dji-osmo-pocket-4', '⑭ 只写 Pocket 4 也认');
    check(djiId('DJI', 'OsmoPocket4') === 'dji-osmo-pocket-4', '⑭ 连写型号（OsmoPocket4）命中');
    check(!schema.matchDeviceByExif(dji, { make: 'DJI', model: 'Mavic 3' }),
        '⑭ 大疆无人机不会被套成 Pocket');
    check(schema.inferCategory('DJI OSMO POCKET 4') === 'Vlog', '⑭ 口袋云台归到 Vlog');
    check(schema.inferCategory('GoPro HERO 12') === 'Vlog', '⑭ 运动相机归到 Vlog');
    check(schema.inferCategory('DJI Mavic 3') === '其他', '⑭ 无人机不硬塞类别',
        schema.inferCategory('DJI Mavic 3'));
    // 入门单反：EXIF 里尼康常写 NIKON D5200 / D5200 两种，旧机型不能被新机型抢走
    const nk = [schema.normalizeDevice(readDev('nikon-d5200'), 'nikon-d5200')];
    const nkId = (make, model) => { const h = schema.matchDeviceByExif(nk, { make, model }); return h ? h.id : ''; };
    check(nkId('NIKON CORPORATION', 'NIKON D5200') === 'nikon-d5200', '⑭ 尼康 D5200 命中');
    check(nkId('NIKON CORPORATION', 'D5200') === 'nikon-d5200', '⑭ 只写 D5200 也认');
    check(schema.inferCategory('NIKON D5200') === 'APS-C', '⑭ D5200 归到 APS-C',
        schema.inferCategory('NIKON D5200'));
    // Z50II：尼康 EXIF 把罗马数字写成下划线（Z 50_2），也常直接写 Z 50II，两种都得认
    const z50 = [schema.normalizeDevice(readDev('nikon-z50ii'), 'nikon-z50ii')];
    const zId = (make, model) => { const h = schema.matchDeviceByExif(z50, { make, model }); return h ? h.id : ''; };
    check(zId('NIKON CORPORATION', 'NIKON Z 50_2') === 'nikon-z50ii', '⑭ Z50II 的 EXIF 下划线写法命中');
    check(zId('NIKON CORPORATION', 'NIKON Z 50II') === 'nikon-z50ii', '⑭ Z50II 常规写法命中');
    check(schema.inferCategory('NIKON Z50II') === 'APS-C', '⑭ Z50II 归到 APS-C',
        schema.inferCategory('NIKON Z50II'));
    check(!schema.matchDeviceByExif(z50, { make: 'NIKON', model: 'NIKON Z 5_2' }),
        '⑭ Z5 II 不会被套成 Z50II');
    // 库里同一台机器两条记录（如用户复制出来的「（我的）」），不算并列歧义
    const dup = [
        schema.normalizeDevice({ templateName: 'SONY A6400（我的）', brand: 'SONY', model: 'A6400' }, 'sony-a6400-2'),
        schema.normalizeDevice({ templateName: '机型卡片 · SONY A6400', brand: 'SONY', model: 'A6400' }, 'sony-a6400')
    ];
    const dupHit = schema.matchDeviceByExif(dup, { make: 'SONY', model: 'A6400' });
    check(dupHit && !dupHit.ambiguous && dupHit.id === 'sony-a6400',
        '⑭ 同型号副本不算歧义，优先规范名', JSON.stringify(dupHit));
    // 真歧义（不同机型同分）必须标出来，自动套用会跳过：
    // EXIF 只写 A6400，库里有 A6400A / A6400B 两台不同机器，谁也说不准是哪个
    const amb = [
        schema.normalizeDevice({ templateName: 'SONY A6400A', brand: 'SONY', model: 'A6400A' }, 'a'),
        schema.normalizeDevice({ templateName: 'CANON A6400B', brand: 'CANON', model: 'A6400B' }, 'b')
    ];
    const ambHit = schema.matchDeviceByExif(amb, { model: 'A6400' });
    check(ambHit && ambHit.ambiguous, '⑭ 同分不同机型标为歧义', JSON.stringify(ambHit));

    // 接线：共享模块进渲染层、切图后自动套、开关可关
    const html = read('src/renderer/index.html');
    check(html.indexOf('shared/device-schema.js') >= 0, '⑭ 渲染层加载共享匹配模块');
    check(html.indexOf('id="cbDeviceAutoExif"') >= 0, '⑭ 自动套用开关已放进机型栏');
    const mainApp = read('src/renderer/js/app.js');
    check(/autoApplyDeviceFromExif/.test(mainApp), '⑭ 导入/切图后触发自动套用');
    const panel = read('src/renderer/js/app-device-panel.js');
    check(panel.indexOf('autoApplyDeviceFromExif') >= 0 && panel.indexOf('_deviceExifHit') >= 0,
        '⑭ 机型面板提供 EXIF 命中与自动套用');
    check(/cur && cur\.id/.test(panel), '⑭ 这张图已有明确机型时不覆盖');
    check(/o\.fresh === false/.test(panel), '⑭ 这张图已有保存模板时不覆盖');
    check(panel.indexOf('tplPuzzle') >= 0 && /autoApplyDeviceFromExif[\s\S]{0,900}tplPuzzle/.test(panel),
        '⑭ 拼图照片不自动换成机型卡');
    check(panel.indexOf('qfs_device_auto_exif') >= 0, '⑭ 开关状态持久化');
}

// ⑮ 同机身组：背面一模一样的几台机型共用一份素材，但在库里仍是三个独立型号。
// 尼康 D7000 / D7100 / D7200 后背完全一致，只靠素材分不开，分开维护等于同一张图抠三遍。
{
    const schema = require(path.join(ROOT, 'src', 'shared', 'device-schema.js'));
    const tri = ['nikon-d7000', 'nikon-d7100', 'nikon-d7200'];
    const docs = tri.map((id) => readDev(id));
    check(docs.every(Boolean), '⑮ D7000 系列三台都在库');
    if (docs.every(Boolean)) {
        const srcs = docs.map((t) => {
            const im = (t.layers || []).filter((l) => l && l.type === 'image')[0] || {};
            return String(im.src || '');
        });
        check(srcs.every((s) => s === 'assets/devices/nikon-d7000-body.png'),
            '⑮ 三台共用同一份机身素材', srcs.join(' | '));
        // 屏幕槽必须逐字相同：槽和洞不同源，换型号就会露出黑边
        const slots = docs.map((t) => {
            const p = (t.layers || []).filter((l) => l && l.type === 'photo')[0] || {};
            return [p.x, p.y, p.w, p.h, p.radius].join(',');
        });
        check(new Set(slots).size === 1, '⑮ 三台共用同一个屏幕槽', slots.join(' | '));
        // 标题必须各写各的型号，否则用户选了 D7100 却看到 D7000
        const titles = docs.map((t) => (t.layers || []).filter((l) => l && l.type === 'text').map((l) => l.text).join(' '));
        check(titles.every((s, i) => s.indexOf(tri[i].replace('nikon-', '').toUpperCase()) >= 0),
            '⑮ 各自标题写自己的型号', titles.join(' | '));
        const bodies = docs.map((t) => schema.normalizeDevice(t, '', {}).body);
        check(bodies.every((b) => b === 'nikon-d7000'), '⑮ 三台归入同一机身组', bodies.join(','));
    }
    // 缺省 body = id：老机型不受影响，还是各自独立一张卡
    const plain = schema.normalizeDevice({ templateName: 'SONY A7C II', brand: 'SONY', model: 'A7C II' }, 'sony-a7c2', {});
    check(plain.body === 'sony-a7c2', '⑮ 没写 body 时用 id 兜底', plain.body);

    // 同后背不等于同型号：EXIF 必须能挑出具体那一台，而且不许标成歧义
    const library = tri.map((id) => schema.normalizeDevice(readDev(id), id, {}));
    for (const id of tri) {
        const want = id.replace('nikon-', '').toUpperCase();
        const got = schema.matchDeviceByExif(library, { make: 'NIKON CORPORATION', model: 'NIKON ' + want });
        check(got && got.id === id && !got.ambiguous, '⑮ EXIF 精确命中 ' + want, JSON.stringify(got));
    }
    // 组内型号长度相同、互不包含，不会互相吞
    const got7 = schema.matchDeviceByExif(library, { make: 'NIKON', model: 'D7000' });
    check(got7 && got7.id === 'nikon-d7000', '⑮ 只写 D7000 也只命中 D7000', JSON.stringify(got7));

    // 分类：D7xxx 是 APS-C；D780 / D850 不能被这条规则误吞
    check(schema.inferCategory('NIKON D7100') === 'APS-C', '⑮ D7xxx 归 APS-C',
        schema.inferCategory('NIKON D7100'));
    check(schema.inferCategory('NIKON D780') !== 'APS-C', '⑮ D780（全画幅）不被 D7xxx 规则误吞',
        schema.inferCategory('NIKON D780'));
    check(schema.inferCategory('NIKON D850') !== 'APS-C', '⑮ D850 仍是全画幅',
        schema.inferCategory('NIKON D850'));

    // 素材：共享底图必须存在，而且屏幕是挖空的（否则换照片也看不到）
    const bodyPng = path.join(ROOT, 'src', 'renderer', 'assets', 'devices', 'nikon-d7000-body.png');
    check(fs.existsSync(bodyPng), '⑮ 共享机身素材已落盘');
    if (fs.existsSync(bodyPng)) {
        const hole = pngHoleBox(bodyPng);
        check(hole && hole.bw > 300 && hole.bh > 300, '⑮ 共享素材的屏幕是空的', hole && (hole.bw + 'x' + hole.bh));
        if (hole) {
            // 洞必须是 4:3——尼康这块屏就是 4:3，比例错了照片会被拉伸
            near(hole.bw / hole.bh, 4 / 3, 0.03, '⑮ 屏幕洞是 4:3');
            // 槽位必须由洞推出来：洞挪了槽不挪，就会在屏幕边上露一圈黑框
            const doc = readDev('nikon-d7000');
            const im = (doc.layers || []).filter((l) => l && l.type === 'image')[0];
            const p = (doc.layers || []).filter((l) => l && l.type === 'photo')[0];
            near(p.x, im.x + (hole.x / hole.w) * im.w, 0.004, '⑮ 槽位左边缘由洞反推');
            near(p.y, im.y + (hole.y / hole.h) * im.h, 0.004, '⑮ 槽位上边缘由洞反推');
            near(p.w, (hole.bw / hole.w) * im.w, 0.004, '⑮ 槽宽由洞反推');
            near(p.h, (hole.bh / hole.h) * im.h, 0.004, '⑮ 槽高由洞反推');
        }
    }

    // 面板：折叠成一张卡 + 型号 chip + 搜索能命中组内任意一台
    const panel = read('src/renderer/js/app-device-panel.js');
    check(panel.indexOf('_collapseBodies') >= 0, '⑮ 机型面板按机身组折叠');
    check(panel.indexOf('device-variant') >= 0, '⑮ 卡片上挂型号 chip 切换');
    check(/bodyText/.test(panel), '⑮ 搜索覆盖同组全部型号');
}

// ── ⑯ 重框屏幕：预填框必须落在素材洞里，保存不能把版式重排、不能留旧洞 ──
// 事故现场（2026-12-12 23:24）：Z50II 重框预填框比真实屏幕高 259px（37% 机身高度），
// 用户按默认框保存 → 屏幕槽缩成 .399×.1761、旧洞没补，卡片上屏幕右侧多出一条灰缝。
{
    const build = panelSrc.slice(panelSrc.indexOf('_deviceBuild()'),
        panelSrc.indexOf('async saveDeviceAdd'));

    // 版式框从模板自己的 image 层读（Z50II / D5200 / D7000 的机身比通用版式更低）
    const z50 = readDev('nikon-z50ii');
    const f1 = DeviceApp._deviceFrame(z50.layers, 999, 706);
    near(f1.x, .1, 1e-6, '⑯ 预填读模板 image 层 x');
    near(f1.y, .35, 1e-6, '⑯ 预填读模板 image 层 y');
    near(f1.w, .8, 1e-6, '⑯ 预填读模板 image 层 w');
    near(f1.h, .3769, 1e-4, '⑯ 预填读模板 image 层 h');

    // 没有 image 层（老模板/自建）才回落通用版式，且仍然竖直居中 .40
    const f2 = DeviceApp._deviceFrame([], 1000, 600);
    near(f2.w, .8, 1e-6, '⑯ 缺 image 层回落 w .8');
    near(f2.y + f2.h / 2, .40, 1e-6, '⑯ 缺 image 层仍竖直居中 .40');

    // 端到端跑一次 _deviceLoadExisting：预填的三个角要对上素材的 alpha 洞
    if (!sandbox.window.AiLayers) {
        try {
            vm.runInContext(read('src/renderer/js/app-ai-layers.js'), sandbox, { filename: 'app-ai-layers.js' });
            sandbox.window.AiLayers = sandbox.AiLayers;
        } catch (_) { /* 载不进来就靠下面的断言暴露 */ }
    }
    check(!!sandbox.window.AiLayers, '⑯ 测试环境已加载图层模块（photoSlot/findPhotoIndex）');

    const prevImage = sandbox.Image;
    // 假 Image：src 一赋值就同步触发 onload，尺寸由素材决定
    const imageOf = (w, h) => {
        const o = { naturalWidth: w, naturalHeight: h };
        Object.defineProperty(o, 'src', { set() { if (typeof o.onload === 'function') o.onload(); } });
        return o;
    };
    try {
        for (const [id, label] of [['nikon-z50ii', 'Z50II'], ['nikon-d7000', 'D7000 组']]) {
            const doc = readDev(id);
            const ii = findLayer(doc, 'image');
            const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
            const hole = pngHoleBox(asset);
            const ctx = Object.create(DeviceApp);
            ctx._da = { pts: [], view: { s: 1 }, drag: -1 };
            ctx._fitDeviceCanvas = () => {};
            ctx._paintDeviceCanvas = () => {};
            ctx.$ = () => null;
            sandbox.Image = function () { return imageOf(hole.w, hole.h); };
            ctx._deviceLoadExisting({ template: doc, thumb: 'x' });
            const pts = ctx._da.pts || [];
            check(pts.length === 3, `⑯ ${label} 重框能预填三个角`, `pts=${pts.length}`);
            if (pts.length === 3) {
                near(pts[0].x, hole.x, 2, `⑯ ${label} 预填左上角 x 落在洞上`);
                near(pts[0].y, hole.y, 2, `⑯ ${label} 预填左上角 y 落在洞上`);
                near(pts[1].x, hole.x + hole.bw, 3, `⑯ ${label} 预填右上角对洞右边缘`);
                near(pts[2].y, hole.y + hole.bh, 3, `⑯ ${label} 预填左下角对洞下边缘`);
            }
        }
    } finally {
        sandbox.Image = prevImage;
    }

    // 保存路径：沿用原版式（标题/分隔线/参数不重排）+ 先补旧洞再挖新洞
    check(/prevLayers\.map\(/.test(build), '⑯ 重框沿用原版式，不把标题重排到卡片顶部');
    check(build.indexOf('_deviceHealHole(') >= 0, '⑯ 重框会把上次挖的洞补回来');
    check(build.indexOf('_deviceHealHole(') < build.indexOf("destination-out"),
        '⑯ 补旧洞发生在挖新洞之前');
    check(/_deviceFrame\(layers, bw, bh\)/.test(panelSrc), '⑯ 重框预填与素材共用同一套版式换算');
}

// ── ⑰ 原件（<id>-src.png）：重框要看得见原图，卡片上屏幕旁边也得是原图像素 ──
// 洞里的像素在生成素材时就没了，靠插值补出来的「屏幕」永远不像。所以每台机器另存一份
// 同尺寸同裁切、只是没挖洞的图；重框载入它、保存时也从它重来。
{
    const mainSrc = read('src/main/index.js');
    const build = panelSrc.slice(panelSrc.indexOf('_deviceBuild()'), panelSrc.indexOf('async saveDeviceAdd'));
    const ids = fs.readdirSync(DEVICES).filter((f) => /\.json$/i.test(f)).map((f) => f.replace(/\.json$/i, ''));
    let withHole = 0, withSrc = 0;
    for (const id of ids) {
        const doc = readDev(id);
        if (String(doc.variant || '').toLowerCase() === 'stack') continue;
        const ii = findLayer(doc, 'image');
        if (ii < 0 || !doc.layers[ii].src) continue;
        const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
        if (!/\.png$/i.test(asset) || !fs.existsSync(asset)) continue;
        const a = decodePng(asset);
        const hole = pngHoleBox(asset);
        const hasHole = hole.bw > 0 && hole.bh > 0;
        if (hasHole) withHole++;
        // 同机身组（D7000/D7100/D7200）共用一张底图，原件也按底图命名，不按型号
        const base = path.basename(asset, '.png');
        const srcFile = path.join(DEVICES, base + '-src.png');
        if (!fs.existsSync(srcFile)) {
            // 早期模板（fuji-xe4 / a6400 / a7s2）本来就没挖洞，素材自己就是原件
            check(!hasHole, `⑰ ${id} 挖过洞就必须留原件`, hasHole ? '缺 ' + base + '-src.png' : '');
            continue;
        }
        withSrc++;
        const s = decodePng(srcFile);
        check(s.w === a.w && s.h === a.h, `⑰ ${id} 原件与素材同尺寸`, `${s.w}x${s.h} vs ${a.w}x${a.h}`);
        if (!hasHole) continue;
        // 屏幕区在原件里必须实心，不然「重框能看见原图」就是句空话
        const pts = [[.5, .5], [.12, .12], [.88, .12], [.12, .88], [.88, .88]];
        for (const [fx, fy] of pts) {
            const x = Math.round(hole.x + hole.bw * fx), y = Math.round(hole.y + hole.bh * fy);
            check(s.data[(y * s.w + x) * 4 + 3] > 250, `⑰ ${id} 原件屏幕是实心的 @${fx},${fy}`);
        }
        // 洞外逐点与素材一致：卡片上「旁边」露出的就是这份原图，不是补的
        let same = 0, tot = 0;
        for (let t = 0; t < 60; t++) {
            const x = Math.round(s.w * (.04 + .92 * (((t * 37) % 101) / 100)));
            const y = Math.round(s.h * (.04 + .92 * (((t * 61) % 101) / 100)));
            if (x >= hole.x - 2 && x <= hole.x + hole.bw + 2 && y >= hole.y - 2 && y <= hole.y + hole.bh + 2) continue;
            const p = (y * s.w + x) * 4;
            tot++;
            if (s.data[p + 3] === a.data[p + 3]) same++;
        }
        check(tot > 25 && same === tot, `⑰ ${id} 原件在洞外与素材逐点一致`, `${same}/${tot}`);
    }
    check(withHole > 0 && withSrc >= withHole, '⑰ 挖过洞的机型都配了原件', `洞 ${withHole} / 有原件 ${withSrc}`);

    // 链路：列表把地址发出去 → 重框优先载原件 → 保存把原件写回
    check(mainSrc.indexOf("id + '-src.png'") >= 0, '⑰ 列表接口会带上原件地址');
    check(/source,\s*\n\s*template/.test(mainSrc) || mainSrc.indexOf('            source,') >= 0,
        '⑰ list-devices 把原件地址发给渲染层');
    check(mainSrc.indexOf("p.src") >= 0 && mainSrc.indexOf("'-src.png'") >= 0, '⑰ 保存机型会把原件落盘');
    check(panelSrc.indexOf('img.src = src ||') >= 0, '⑰ 重框优先载入原件，取不到才退回素材');
    check(panelSrc.indexOf('src: srcCv.toDataURL') >= 0, '⑰ 每次保存都附一份没挖洞的原件');
    check(build.indexOf('_deviceSlotHollow(') >= 0, '⑰ 只有槽位真的挖空了才补洞');
    check(build.indexOf('if (!this._da.matted) this._deviceCutBackground') >= 0,
        '⑰ 原件不再重跑抠底（否则机身边缘会被啃掉）');
    check(build.indexOf('Math.max(b.x, x0)') >= 0 && build.indexOf('bb.w') >= 0,
        '⑰ 屏幕框夹进机身外接框，照片不会露到机身外');
}

// ── ⑱ 机型卡的两道底：不吃画布底纸 / 素材被覆盖后不吃旧位图 ──
// 「套用后屏幕右边一条脏带」是两个坑叠出来的：
// ① 保存重框时素材 PNG 被原地覆盖，但渲染层按路径缓存的还是旧位图 → 新槽位配旧洞；
// ② 旧工程遗留的 canvasBg.mode='blur'（已下线）把整张卡换成虚化照片，缝里露出的就是它。
{
    const aiSrc = read('src/renderer/js/app-ai-layers.js');
    const engSrc = read('src/renderer/js/engine.js');
    const panel = panelSrc;

    check(/function forgetImage\(src\)/.test(aiSrc), '⑱ 提供丢弃位图缓存的入口');
    check(/forgetImage,/.test(aiSrc), '⑱ forgetImage 对外导出');
    check(/const _bust = new Map\(\)/.test(aiSrc) && /'v=' \+ v/.test(aiSrc),
        '⑱ 丢弃过的路径再载入要带版本号（渲染进程会见旧缓存）');
    check(/_bust\.get\(key\)/.test(aiSrc) && /img\.src = v \?/.test(aiSrc),
        '⑱ 版本号只在 forget 之后生效，普通载入路径不变');

    check(panel.indexOf('_forgetDeviceBitmap(') >= 0, '⑱ 保存机型后清素材位图');
    check(panel.indexOf('this._forgetDeviceBitmap(res.id)') >= 0, '⑱ 清缓存发生在重新套用之前');
    check(panel.indexOf("id + '.png'") >= 0 && panel.indexOf("'-stack.png'") >= 0,
        '⑱ 清的是这台机器的素材（含上下拼变体）');

    check(/const isDeviceCard = !!\(template\.device/.test(engSrc), '⑱ 渲染时能认出机型卡');
    check(/if \(!isDeviceCard\) drawCanvasBackground/.test(engSrc), '⑱ 机型卡不铺画布底纸');
    check(/const skipBase = canvasBgActive\(template\) && !isDeviceCard/.test(engSrc),
        '⑱ 机型卡自己的纸底图层不被画布底顶掉');

    check(panel.indexOf('_resetDeviceCanvasBase()') >= 0, '⑱ 套用机型时把画布底归零');
    check(/t\.canvasBg = \{ mode: 'solid'/.test(panel) && /t\.canvasColor = ''/.test(panel),
        '⑱ 归零后画布底/底色都回到纯色');
    check(/t\.aiBackground = \(base && typeof base\.fill === 'string'/.test(panel),
        '⑱ 底色兜底取卡片自己的纸色，不是白底');

    // 重框对话框：拖过之后把「已保存的框」画成虚线，状态里带上宽高比
    check(panel.indexOf('this._da.oldPts = pts.map') >= 0, '⑱ 重框记住已保存的框');
    check(/setLineDash\(\[6, 5\]\)/.test(panel), '⑱ 改动后用虚线画出原框');
    check(panel.indexOf('比原框小，屏幕边会露出来') >= 0, '⑱ 框变小时提示屏幕边会露出来');
    check(/\(b\.w \/ b\.h\)\.toFixed\(2\)/.test(panel), '⑱ 状态行报屏幕宽高比（3:2 一眼可辨）');
}

console.log('─'.repeat(72));
if (fails.length) {
    console.error(`机型卡片回归失败 ${fails.length} 项`);
    process.exit(1);
}
console.log('机型卡片回归全部通过');
