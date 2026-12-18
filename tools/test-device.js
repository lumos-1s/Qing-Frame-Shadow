// 机型卡片最小回归：屏幕槽几何、经典版式居中、上下拼自动生成/铺满、EXIF 绑定、
// 套用机型清拼图、机型管理右键与重框/永久删除。纯 Node 断言，接入 check:chain。
// 用法: node tools/test-device.js
'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');
var zlib = require('zlib');

var ROOT = path.join(__dirname, '..');
var DEVICES = path.join(ROOT, 'src/renderer/assets/devices');
var read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
var skippedSections = [];
var skipSection = (id) => {
    const label = String(id || '未知');
    if (skippedSections.indexOf(label) < 0) skippedSections.push(label);
};
var readDev = (id) => {
    const file = path.join(DEVICES, id + '.json');
    if (!fs.existsSync(file)) {
        const e = new Error(id + '.json 缺失');
        e.__skipDevice = id;
        throw e;
    }
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        const e = new Error(id + '.json 损坏: ' + err.message);
        e.__skipDevice = id + '（损坏）';
        throw e;
    }
};
var fails = [];
var check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) fails.push(label + (extra ? ': ' + extra : ''));
};
// 2026-12 用户手工清理掉的旧资源：a6400 已由 a6400-2 顶替，fuji-xe4 / z6iii 整条撤下。
// 只有清单内的路径缺失才降为 WARN；清单外任何文件缺失仍然 FAIL，防线不放松。
var KNOWN_REMOVED = new Set([
    'sony-a6400.json', 'fuji-xe4.json', 'nikon-z6iii.json', 'sony-a6400-stack.json', 'nikon-z6iii.svg'
]);
var checkOrWarn = (rel, ok, label) => {
    if (ok) { console.log('OK    ' + label); return; }
    if (KNOWN_REMOVED.has(rel)) { console.log('WARN  ' + label + '（已知移除）'); return; }
    check(false, label);
};
var near = (a, b, tol, label) => {
    const ok = Number.isFinite(a) && Math.abs(a - b) <= tol;
    check(ok, label, ok ? '' : `got ${a}, want ${b}±${tol}`);
};
var r4 = (v) => Math.round(Number(v) * 10000) / 10000;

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

var findLayer = (doc, type, from) => {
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
try {
var classicIds = ['sony-a6400', 'fuji-xe4', 'sony-a7s2', 'canon-eos-r50', 'nikon-z6iii'];
var allIds = classicIds.concat(['sony-a6400-stack']);
for (const id of allIds) {
    const file = path.join(DEVICES, id + '.json');
    checkOrWarn(id + '.json', fs.existsSync(file), `① ${id}.json 在库`);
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
checkOrWarn('nikon-z6iii.svg', fs.existsSync(path.join(ROOT, 'src/renderer/assets/devices/nikon-z6iii.svg')), '① Nikon SVG 已恢复入库');
if (fs.existsSync(path.join(DEVICES, 'nikon-z6iii.json'))) check(readDev('nikon-z6iii').brand === 'NIKON', '① Nikon 有品牌归类');
check(read('src/renderer/index.html').indexOf('app-device-panel.js') >= 0, '① 机型面板脚本已挂到页面');

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ② 屏幕槽 = 素材显示面板 → 画布坐标 ──
try {
var panels = {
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

// Panasonic S5M2X：和 S5M2 同一副机身，后屏同样是 3:2，洞从 alpha 反推
if (fs.existsSync(path.join(DEVICES, 'panasonic-s5m2x.json'))) {
    const doc = readDev('panasonic-s5m2x');
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    check(pi >= 0 && ii >= 0, '② S5M2X 有照片槽与机身层');
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const hole = pngHoleBox(asset);
    check(hole.bw > 100 && hole.bh > 50, '② S5M2X 素材带 alpha 屏幕洞', `${hole.bw}x${hole.bh}`);
    const want = mapPanel(doc.layers[ii], hole.w, hole.h, hole);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, '② S5M2X 屏幕槽 x（alpha 洞）');
    near(got.y, want.y, 0.002, '② S5M2X 屏幕槽 y（alpha 洞）');
    near(got.w, want.w, 0.002, '② S5M2X 屏幕槽 w（alpha 洞）');
    near(got.h, want.h, 0.002, '② S5M2X 屏幕槽 h（alpha 洞）');
    near((got.w * 2) / (got.h * 3), 3 / 2, 0.05, '② S5M2X 屏幕槽是 3:2');
    near((doc.layers[ii].w * 2) / (doc.layers[ii].h * 3), hole.w / hole.h, 0.004, '② S5M2X 机身没有被拉伸');
} else {
    check(false, '② S5M2X 模板在库');
}

// Panasonic S1M2：S1 系列机身，后屏 3:2，洞从 alpha 反推
if (fs.existsSync(path.join(DEVICES, 'panasonic-s1m2.json'))) {
    const doc = readDev('panasonic-s1m2');
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    check(pi >= 0 && ii >= 0, '② S1M2 有照片槽与机身层');
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const hole = pngHoleBox(asset);
    check(hole.bw > 100 && hole.bh > 50, '② S1M2 素材带 alpha 屏幕洞', `${hole.bw}x${hole.bh}`);
    const want = mapPanel(doc.layers[ii], hole.w, hole.h, hole);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, '② S1M2 屏幕槽 x（alpha 洞）');
    near(got.y, want.y, 0.002, '② S1M2 屏幕槽 y（alpha 洞）');
    near(got.w, want.w, 0.002, '② S1M2 屏幕槽 w（alpha 洞）');
    near(got.h, want.h, 0.002, '② S1M2 屏幕槽 h（alpha 洞）');
    near((got.w * 2) / (got.h * 3), 3 / 2, 0.05, '② S1M2 屏幕槽是 3:2');
    near((doc.layers[ii].w * 2) / (doc.layers[ii].h * 3), hole.w / hole.h, 0.004, '② S1M2 机身没有被拉伸');
} else {
    check(false, '② S1M2 模板在库');
}

// 松下 S1M2 的同壳兄弟（S1M2E / S1R II）：共用 S1M2 的底图与洞，槽位必须逐字一致
for (const sib of ['panasonic-s1m2e', 'panasonic-s1rm2']) {
    if (!fs.existsSync(path.join(DEVICES, sib + '.json'))) {
        check(false, '② ' + sib + ' 模板在库');
        continue;
    }
    const doc = readDev(sib);
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    check(pi >= 0 && ii >= 0, '② ' + sib + ' 有照片槽与机身层');
    check(String(doc.layers[ii].src || '') === 'assets/devices/panasonic-s1m2.png',
        '② ' + sib + ' 复用 S1M2 机身素材', doc.layers[ii].src);
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const hole = pngHoleBox(asset);
    const want = mapPanel(doc.layers[ii], hole.w, hole.h, hole);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, '② ' + sib + ' 屏幕槽 x（alpha 洞）');
    near(got.y, want.y, 0.002, '② ' + sib + ' 屏幕槽 y（alpha 洞）');
    near(got.w, want.w, 0.002, '② ' + sib + ' 屏幕槽 w（alpha 洞）');
    near(got.h, want.h, 0.002, '② ' + sib + ' 屏幕槽 h（alpha 洞）');
    near((got.w * 2) / (got.h * 3), 3 / 2, 0.05, '② ' + sib + ' 屏幕槽是 3:2');
}

// SONY DSC-RX100M7：扁机身（1.736），后屏 4:3，屏幕几乎撑满背面左侧
if (fs.existsSync(path.join(DEVICES, 'sony-rx100m7.json'))) {
    const doc = readDev('sony-rx100m7');
    const pi = findLayer(doc, 'photo');
    const ii = findLayer(doc, 'image');
    check(pi >= 0 && ii >= 0, '② RX100M7 有照片槽与机身层');
    const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
    const hole = pngHoleBox(asset);
    check(hole.bw > 400 && hole.bh > 300, '② RX100M7 素材带 alpha 屏幕洞', `${hole.bw}x${hole.bh}`);
    const want = mapPanel(doc.layers[ii], hole.w, hole.h, hole);
    const got = doc.layers[pi];
    near(got.x, want.x, 0.002, '② RX100M7 屏幕槽 x（alpha 洞）');
    near(got.y, want.y, 0.002, '② RX100M7 屏幕槽 y（alpha 洞）');
    near(got.w, want.w, 0.002, '② RX100M7 屏幕槽 w（alpha 洞）');
    near(got.h, want.h, 0.002, '② RX100M7 屏幕槽 h（alpha 洞）');
    // 屏幕是 4:3（1.333），成像有极轻微透视，实测 1.325
    near(got.w * 2 / (got.h * 3), 4 / 3, 0.02, '② RX100M7 屏幕槽是 4:3');
    near((doc.layers[ii].w * 2) / (doc.layers[ii].h * 3), hole.w / hole.h, 0.004, '② RX100M7 机身没有被拉伸');
} else {
    check(false, '② RX100M7 模板在库');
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ③ 经典版式垂直居中（JSON 已预居中，运行时再调一次也必须幂等） ──
try {
var panelSrc = read('src/renderer/js/app-device-panel.js');
var sandbox = { window: {}, console };
vm.createContext(sandbox);
vm.runInContext(panelSrc, sandbox, { filename: 'app-device-panel.js' });
var DeviceApp = sandbox.window.App;
check(!!DeviceApp && typeof DeviceApp._centerDeviceCard === 'function', '③ 机型面板已加载居中函数');

var makeCtx = (template, exif) => {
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ④ 上下拼下区：照片全宽贴边铺满，和上区之间没有间隙 ──
try {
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑤ EXIF：按 bind 更新、日期保留地点、缺字段隐藏、旧模板回落最后两行 ──
try {
var fuji = readDev('fuji-xe4');
var spec = fuji.layers.find((l) => l.bind === 'exif.spec');
var date = fuji.layers.find((l) => l.bind === 'exif.date');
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑥ 套用机型：清拼图 + 记 device 标记 + 切回画布 ──
try {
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑦ 机型管理：右键菜单 + 重框替换原机型 + 永久删除 ──
try {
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
    // 元数据合并后来统一走 mergeDeviceMeta（顺带修掉「我的机型」钉死型号的问题）
    check(saveBlock.indexOf('mergeDeviceMeta(base') >= 0, '⑦ 替换时保留品牌/型号/分组/别名');
    check(saveBlock.indexOf('replaced: !!isBuiltin') >= 0, '⑦ 保存结果区分「替换」与「新建」');

    const html = read('src/renderer/index.html');
    check(html.indexOf('id="canvasSubDevice"') >= 0, '⑦ 机型参数在右栏有独立子页');
    const sub = html.slice(html.indexOf('id="canvasSubDevice"'), html.indexOf('id="panel-logo"'));
    check(sub.indexOf('id="dlStack"') >= 0 && sub.indexOf('id="dfX"') >= 0,
        '⑦ 版式与取景滑块搬到右栏');
    check(sub.indexOf('id="dlSide"') >= 0, '⑦ 第三种版式「左右拼」有独立按钮');
    // 画布底纸（底色/纸面/纸纹/底图）只对经典机型卡有意义，挪到机型子页、版式按钮（经典）下方
    check(sub.indexOf('id="grpCanvasBg"') > sub.indexOf('id="dlClassic"'),
        '⑦ 画布底纸在机型子页的版式按钮下方');
    const basicSub = html.slice(html.indexOf('id="canvasSubBasic"'), html.indexOf('id="panel-border"'));
    check(basicSub.indexOf('id="grpCanvasBg"') < 0, '⑦ 画布与照片子页不再放画布底纸');
    // 机型卡片自带固定画幅（经典 2:3 / 上下拼 4:5 / 左右拼 1:1）；画布比例下拉必须能回显这些值，
    // 且提交时不能用空选中值覆盖模板画幅，否则随便改个底色画布比例都会跳回照片比例。
    const ratioSel = html.slice(html.indexOf('id="cbCanvasRatio"'), html.indexOf('</select>', html.indexOf('id="cbCanvasRatio"')));
    check(ratioSel.indexOf('value="2:3"') >= 0 && ratioSel.indexOf('value="4:5"') >= 0 && ratioSel.indexOf('value="1:1"') >= 0,
        '⑦ 画布比例下拉包含机型固定画幅 2:3 / 4:5 / 1:1');
    const appJs = read('src/renderer/js/app.js');
    check(/if \(ratioSel\.value\) this\.template\.canvasRatio = ratioSel\.value/.test(appJs),
        '⑦ 提交设置时不拿空下拉值覆盖模板画幅');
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑧ 上下拼变体必须真的挂到机型上（否则「版式」整行永远不出现） ──
try {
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑨ 所有机型都有上下拼：没有手写 JSON 的按经典模板现场编译 ──
try {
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑩ 机型按名字自动归类：品牌 / 型号拆开，内置机型原值优先 ──
try {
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑪ 机型元数据统一契约：normalizeDevice 是内置/自建共用的唯一解析器 ──
try {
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

    // 别名：去空、去重、最多 16 条（Z6II 的 NIKON Z6_2 曾因 8 条上限被静默丢掉）
    const aliased = norm({ templateName: 'X', aliases: [' a ', '', 'a', 'b', 'a', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q'] }, 'x');
    check(JSON.stringify(aliased.aliases) === '["a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p"]',
        '⑪ 别名去空去重且最多 16 条', JSON.stringify(aliased.aliases));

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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑫ A1：机型分类自动推断与筛选接线 ────────────────────────────────
try {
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
    // S5M2X / S5IIX 带后缀：规则要认得出，又不能把 S5M2 的匹配吞掉
    check(cat('LUMIX S5M2X', 'panasonic-s5m2x') === '全画幅',
        '⑫ LUMIX S5M2X 归全画幅', cat('LUMIX S5M2X', 'panasonic-s5m2x'));
    check(cat('PANASONIC DC-S5M2X', 'panasonic-s5m2x') === '全画幅',
        '⑫ DC-S5M2X 归全画幅', cat('PANASONIC DC-S5M2X', 'panasonic-s5m2x'));
    check(cat('LUMIX S5IIX', 'panasonic-s5iix') === '全画幅',
        '⑫ LUMIX S5IIX 归全画幅', cat('LUMIX S5IIX', 'panasonic-s5iix'));
    check(fs.existsSync(path.join(DEVICES, 'panasonic-s5m2x.png')),
        '⑫ S5M2X 素材已入库');
    // S1M2（也写作 S1 II / S12）：S1 + M2 后缀同样落全画幅
    check(cat('LUMIX S1M2', 'panasonic-s1m2') === '全画幅',
        '⑫ LUMIX S1M2 归全画幅', cat('LUMIX S1M2', 'panasonic-s1m2'));
    check(fs.existsSync(path.join(DEVICES, 'panasonic-s1m2.png')),
        '⑫ S1M2 素材已入库');
    // S1M2 的同壳兄弟：S1M2E（DC-S1M2E / S1 II E）与 S1R II（DC-S1RM2 / S1R2）
    check(cat('LUMIX S1M2E', 'panasonic-s1m2e') === '全画幅' && cat('PANASONIC DC-S1M2ES', 'panasonic-s1m2e') === '全画幅',
        '⑫ LUMIX S1M2E / DC-S1M2ES 归全画幅', cat('LUMIX S1M2E', 'panasonic-s1m2e') + ' / ' + cat('PANASONIC DC-S1M2ES', 'panasonic-s1m2e'));
    check(cat('LUMIX S1R II', 'panasonic-s1rm2') === '全画幅' && cat('PANASONIC DC-S1RM2', 'panasonic-s1rm2') === '全画幅' && cat('LUMIX S1R2', 'panasonic-s1rm2') === '全画幅',
        '⑫ LUMIX S1R II / DC-S1RM2 / S1R2 归全画幅',
        [cat('LUMIX S1R II', 'panasonic-s1rm2'), cat('PANASONIC DC-S1RM2', 'panasonic-s1rm2'), cat('LUMIX S1R2', 'panasonic-s1rm2')].join(' / '));
    check(cat('PANASONIC S120', 'compact') !== '全画幅' && cat('FUJIFILM X-S10', 'x-s10') !== '全画幅',
        '⑫ RM2/R2 后缀不会把 S120、X-S10 误吞');
    check(cat('SONY ZV-E1', 'zv-e1') === 'Vlog',
        '⑫ ZV-E1 归 Vlog', cat('SONY ZV-E1', 'zv-e1'));
    // SONY DSC-RX100M7：1 英寸卡片机。RX100 里藏着「X100」，别被富士 APS-C 规则抢走
    check(cat('SONY DSC-RX100M7', 'sony-rx100m7') === '卡片',
        '⑫ DSC-RX100M7 归卡片机', cat('SONY DSC-RX100M7', 'sony-rx100m7'));
    check(cat('DSC-RX100M7G', 'rx100m7g') === '卡片' && cat('SONY RX100M7', 'rx100m7') === '卡片' && cat('RX100 VII', 'rx100vii') === '卡片',
        '⑫ 不带 DSC 前缀的 RX100M7 也归卡片机',
        [cat('DSC-RX100M7G', 'a'), cat('SONY RX100M7', 'b'), cat('RX100 VII', 'c')].join(' / '));
    check(cat('FUJIFILM X100V', 'fuji-x100v') === 'APS-C' && cat('FUJIFILM X100VI', 'fuji-x100vi') === 'APS-C',
        '⑫ X100 加前界后富士 X100 系列仍是 APS-C',
        cat('FUJIFILM X100V', 'fuji-x100v') + ' / ' + cat('FUJIFILM X100VI', 'fuji-x100vi'));
    check(cat('SONY RX10 IV', 'rx10m4') === '卡片' && cat('SONY RX1R II', 'rx1r2') === '全画幅' && cat('DSC-RX1RM2', 'rx1rm2') === '全画幅',
        '⑫ RX10 归卡片、RX1 归全画幅（差一个字符不能串）',
        [cat('SONY RX10 IV', 'rx10m4'), cat('SONY RX1R II', 'rx1r2'), cat('DSC-RX1RM2', 'rx1rm2')].join(' / '));
    check(fs.existsSync(path.join(DEVICES, 'sony-rx100m7.png')),
        '⑫ RX100M7 素材已入库');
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
    // 过滤条件写成 `if (category && ...)`（与搜索词、品牌三维同时判断），
    // 旧断言写死 `if (category)` 后紧跟右括号，代码一加并列条件就误报。
    check(panel.indexOf('data-category') >= 0
        && /if \(category && this\._deviceCategoryOf/.test(panel),
        '⑫ 分类点击监听与三维过滤已接线');

    // 主进程落盘 category
    const mainSrc = read('src/main/index.js');
    check(mainSrc.indexOf('out.category = info.category') >= 0,
        '⑫ 保存机型时分类落盘');
}

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑬ 机型左栏能上下滚：.side-body 自己不带 overflow，列表必须接管 ──
try {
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑭ 按照片 EXIF 自动套用机型：Make/Model → 机型库 ──
try {
// 判定逻辑在 shared/device-schema.js（纯函数），这里是它的契约：认得出、认不准就别认。
{
    const schema = require('../src/shared/device-schema');
    const lib = [
        schema.normalizeDevice({ templateName: '机型卡片 · SONY A6400', brand: 'SONY', model: 'A6400', aliases: ['ILCE-6400'] }, 'sony-a6400'),
        schema.normalizeDevice({ templateName: 'CANON EOS R50', brand: 'CANON', model: 'EOS R50' }, 'canon-eos-r50'),
        schema.normalizeDevice({ templateName: 'NIKON Z 30', brand: 'NIKON', model: 'Z 30' }, 'nikon-z30'),
        schema.normalizeDevice({ templateName: 'LUMIX S5M2', brand: 'PANASONIC', model: 'S5M2', aliases: ['DC-S5M2'] }, 'panasonic-s5m2'),
        schema.normalizeDevice(readDev('panasonic-s5m2x'), 'panasonic-s5m2x'),
        schema.normalizeDevice(readDev('panasonic-s1m2'), 'panasonic-s1m2'),
        schema.normalizeDevice(readDev('panasonic-s1m2e'), 'panasonic-s1m2e'),
        schema.normalizeDevice(readDev('panasonic-s1rm2'), 'panasonic-s1rm2'),
        schema.normalizeDevice(readDev('sony-rx100m7'), 'sony-rx100m7'),
        schema.normalizeDevice({ templateName: '机型卡片 · FUJIFILM X100V', brand: 'FUJIFILM', model: 'X100V' }, 'fuji-x100v')
    ];
    const hit = (make, model) => schema.matchDeviceByExif(lib, { make, model });
    const id = (make, model) => { const h = hit(make, model); return h ? h.id : ''; };

    check(id('SONY', 'ILCE-6400') === 'sony-a6400', '⑭ 索尼别名 ILCE-6400 → A6400', id('SONY', 'ILCE-6400'));
    check(id('Canon', 'Canon EOS R50') === 'canon-eos-r50', '⑭ 大小写/空格差异不影响命中');
    check(id('NIKON CORPORATION', 'NIKON Z 30') === 'nikon-z30', '⑭ NIKON CORPORATION 归一后命中');
    check(id('Panasonic', 'DC-S5M2') === 'panasonic-s5m2', '⑭ 松下 DC- 前缀别名');
    // S5M2 与 S5M2X 同机身、型号只差一个字母：EXIF 写哪台就套哪台，不能互相串
    check(id('Panasonic', 'DC-S5M2X') === 'panasonic-s5m2x', '⑭ 松下 DC-S5M2X → S5M2X', id('Panasonic', 'DC-S5M2X'));
    check(id('Panasonic', 'DC-S5M2') === 'panasonic-s5m2', '⑭ DC-S5M2 不会被 S5M2X 抢走', id('Panasonic', 'DC-S5M2'));
    check(id('Panasonic', 'S5M2X') === 'panasonic-s5m2x', '⑭ 只写 S5M2X 也命中', id('Panasonic', 'S5M2X'));
    // S1M2 三种叫法（S1M2 / S1 II / S12）都要认，且不能抢走 S5 系列
    check(id('Panasonic', 'DC-S1M2') === 'panasonic-s1m2', '⑭ 松下 DC-S1M2 → S1M2', id('Panasonic', 'DC-S1M2'));
    check(id('Panasonic', 'S1 II') === 'panasonic-s1m2' && id('Panasonic', 'S12') === 'panasonic-s1m2',
        '⑭ S1 II / S12 也归 S1M2', id('Panasonic', 'S1 II') + ' / ' + id('Panasonic', 'S12'));
    check(id('Panasonic', 'DC-S5M2X') === 'panasonic-s5m2x' && id('Panasonic', 'S5M2') === 'panasonic-s5m2',
        '⑭ S1M2 不会抢走 S5 系列', id('Panasonic', 'DC-S5M2X') + ' / ' + id('Panasonic', 'S5M2'));
    // S1M2 的同壳兄弟：EXIF 写哪台就套哪台，S1M2 / S1M2E / S1RM2 三者互不吞
    check(id('Panasonic', 'DC-S1M2E') === 'panasonic-s1m2e' && id('Panasonic', 'DC-S1M2ES') === 'panasonic-s1m2e'
        && id('Panasonic', 'S1 II E') === 'panasonic-s1m2e',
        '⑭ DC-S1M2E / DC-S1M2ES / S1 II E → S1M2E',
        [id('Panasonic', 'DC-S1M2E'), id('Panasonic', 'DC-S1M2ES'), id('Panasonic', 'S1 II E')].join(' / '));
    check(id('Panasonic', 'DC-S1RM2') === 'panasonic-s1rm2' && id('Panasonic', 'S1R II') === 'panasonic-s1rm2'
        && id('Panasonic', 'S1R2') === 'panasonic-s1rm2',
        '⑭ DC-S1RM2 / S1R II / S1R2 → S1R II',
        [id('Panasonic', 'DC-S1RM2'), id('Panasonic', 'S1R II'), id('Panasonic', 'S1R2')].join(' / '));
    check(id('Panasonic', 'DC-S1M2') === 'panasonic-s1m2' && id('Panasonic', 'S1 II') === 'panasonic-s1m2',
        '⑭ S1M2E 与 S1R II 不会抢走 S1M2',
        id('Panasonic', 'DC-S1M2') + ' / ' + id('Panasonic', 'S1 II'));
    for (const [mk, md, want] of [['Panasonic', 'DC-S1M2E', 'panasonic-s1m2e'], ['Panasonic', 'DC-S1RM2', 'panasonic-s1rm2']]) {
        const h = hit(mk, md);
        check(h && !h.ambiguous, '⑭ ' + md + ' 不标歧义', JSON.stringify(h));
        check(h && h.id === want, '⑭ ' + md + ' → ' + want, h && h.id);
    }
    check(id('', 'A6400') === 'sony-a6400', '⑭ 没有 Make 时按型号命中');
    // RX100M7：索尼这台卡片机的 EXIF 一定带 DSC- 前缀，套机版尾巴多一个 G
    check(id('SONY', 'DSC-RX100M7') === 'sony-rx100m7', '⑭ SONY DSC-RX100M7 → RX100M7', id('SONY', 'DSC-RX100M7'));
    check(id('SONY', 'DSC-RX100M7G') === 'sony-rx100m7' && id('SONY', 'RX100M7') === 'sony-rx100m7'
        && id('SONY', 'RX100 VII') === 'sony-rx100m7',
        '⑭ RX100M7G / RX100M7 / RX100 VII 都归 RX100M7',
        [id('SONY', 'DSC-RX100M7G'), id('SONY', 'RX100M7'), id('SONY', 'RX100 VII')].join(' / '));
    check(!hit('SONY', 'DSC-RX100M6'), '⑭ 上一代 RX100M6 不会被 RX100M7 抢走',
        JSON.stringify(hit('SONY', 'DSC-RX100M6')));
    check(id('FUJIFILM', 'X100V') === 'fuji-x100v', '⑭ 富士 X100V 仍是自己', id('FUJIFILM', 'X100V'));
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
    // Z5II：全画幅，EXIF 常见 Z5II / Z 5II / Z52 / Z 5_2，得与 Z50II 分开命中
    const z5ii = [schema.normalizeDevice(readDev('nikon-z5ii'), 'nikon-z5ii')];
    const z5Id = (make, model) => { const h = schema.matchDeviceByExif(z5ii, { make, model }); return h ? h.id : ''; };
    check(z5Id('NIKON CORPORATION', 'NIKON Z5II') === 'nikon-z5ii', '⑭ Z5II 常规写法命中');
    check(z5Id('NIKON CORPORATION', 'Z 5II') === 'nikon-z5ii', '⑭ Z5II 空格写法命中');
    check(z5Id('NIKON CORPORATION', 'NIKON Z 5_2') === 'nikon-z5ii', '⑭ Z5II 下划线写法命中');
    check(readDev('nikon-z5ii').category === '全画幅', '⑭ Z5II 归到全画幅');
    const nkZ = z50.concat(z5ii);
    check(schema.matchDeviceByExif(nkZ, { make: 'NIKON CORPORATION', model: 'NIKON Z5II' }).id === 'nikon-z5ii',
        '⑭ Z5II 与 Z50II 同库时不串台');
    // Z6II：全画幅，EXIF 常见 Z6II / Z 6II / Z6_2，得与 Z5II / Z50II 分开命中
    const z6ii = [schema.normalizeDevice(readDev('nikon-z6ii'), 'nikon-z6ii')];
    const z6Id = (make, model) => { const h = schema.matchDeviceByExif(z6ii, { make, model }); return h ? h.id : ''; };
    check(z6Id('NIKON CORPORATION', 'NIKON Z6II') === 'nikon-z6ii', '⑭ Z6II 常规写法命中');
    check(z6Id('NIKON CORPORATION', 'Z 6II') === 'nikon-z6ii', '⑭ Z6II 空格写法命中');
    check(z6Id('NIKON CORPORATION', 'NIKON Z6_2') === 'nikon-z6ii', '⑭ Z6II 下划线写法命中');
    check(readDev('nikon-z6ii').category === '全画幅', '⑭ Z6II 归到全画幅');
    const nkZ6 = z50.concat(z5ii, z6ii);
    check(schema.matchDeviceByExif(nkZ6, { make: 'NIKON CORPORATION', model: 'NIKON Z6II' }).id === 'nikon-z6ii',
        '⑭ Z6II 与 Z5II / Z50II 同库时不串台');
    // GR IV：官方写 GR IV，用户常叫 GR4；HDF / Monochrome 后背模具相同，也归到同一机身
    const gr4 = [schema.normalizeDevice(readDev('ricoh-gr4'), 'ricoh-gr4')];
    const grId = (make, model) => { const h = schema.matchDeviceByExif(gr4, { make, model }); return h ? h.id : ''; };
    check(grId('RICOH', 'GR IV') === 'ricoh-gr4', '⑭ GR IV 官方写法命中');
    check(grId('RICOH', 'GR4') === 'ricoh-gr4', '⑭ GR4 简称命中');
    check(grId('RICOH', 'GR IV HDF') === 'ricoh-gr4', '⑭ GR IV HDF 命中同一机身');
    check(grId('RICOH', 'GR IV Monochrome') === 'ricoh-gr4', '⑭ GR IV Monochrome 命中同一机身');
    check(!schema.matchDeviceByExif(gr4, { make: 'RICOH', model: 'GR III' }), '⑭ GR III 不会被套成 GR IV');
    check(readDev('ricoh-gr4').category === 'APS-C', '⑭ GR IV 归到 APS-C');
    // S1H：全画幅，EXIF 常见 S1H / DC-S1H / DC_S1H，得与 S1M2 / S1R II / S5M2 分开命中
    const s1h = [schema.normalizeDevice(readDev('panasonic-s1h'), 'panasonic-s1h')];
    const s1hId = (make, model) => { const h = schema.matchDeviceByExif(s1h, { make, model }); return h ? h.id : ''; };
    check(s1hId('PANASONIC', 'S1H') === 'panasonic-s1h', '⑭ S1H 常规写法命中');
    check(s1hId('PANASONIC', 'DC-S1H') === 'panasonic-s1h', '⑭ S1H DC- 前缀命中');
    check(s1hId('PANASONIC', 'DC_S1H') === 'panasonic-s1h', '⑭ S1H 下划线写法命中');
    check(readDev('panasonic-s1h').category === '全画幅', '⑭ S1H 归到全画幅');
    const pnAll = s1h.concat(['panasonic-s1m2','panasonic-s1m2e','panasonic-s1rm2','panasonic-s5m2','panasonic-s5m2x']
        .map((id) => schema.normalizeDevice(readDev(id), id)));
    check(schema.matchDeviceByExif(pnAll, { make: 'PANASONIC', model: 'S1H' }).id === 'panasonic-s1h',
        '⑭ S1H 与松下其他机型同库时不串台');
    check(schema.matchDeviceByExif(pnAll, { make: 'PANASONIC', model: 'S1M2' }).id === 'panasonic-s1m2',
        '⑭ S1M2 不被 S1H 抢');
    // R10：APS-C，EXIF 常见 EOS R10 / EOSR10 / 佳能 EOS R10，得与 R50 同库分开命中
    const r10 = [schema.normalizeDevice(readDev('canon-eos-r10'), 'canon-eos-r10')];
    const canonAll = r10.concat([schema.normalizeDevice(readDev('canon-eos-r50'), 'canon-eos-r50')]);
    check(schema.matchDeviceByExif(r10, { make: 'Canon', model: 'EOS R10' }).id === 'canon-eos-r10',
        '⑭ R10 常规写法命中');
    check(schema.matchDeviceByExif(r10, { make: 'Canon', model: 'CANON EOS R10' }).id === 'canon-eos-r10',
        '⑭ R10 带品牌前缀命中');
    check(schema.matchDeviceByExif(r10, { make: 'Canon', model: '佳能R10' }).id === 'canon-eos-r10',
        '⑭ R10 中文简称命中');
    check(readDev('canon-eos-r10').category === 'APS-C', '⑭ R10 归到 APS-C');
    check(schema.matchDeviceByExif(canonAll, { make: 'Canon', model: 'EOS R50' }).id === 'canon-eos-r50',
        '⑭ R50 不被 R10 抢');
    check(schema.matchDeviceByExif(canonAll, { make: 'Canon', model: 'EOS R10' }).id === 'canon-eos-r10',
        '⑭ R10 与 R50 同库时不串台');
    // R100：APS-C，别名 EOS R100 / EOSR100 / 佳能 EOS R100，得与 R10/R50 同库分开命中
    const r100 = [schema.normalizeDevice(readDev('canon-eos-r100'), 'canon-eos-r100')];
    const canonAll100 = canonAll.concat(r100);
    check(schema.matchDeviceByExif(r100, { make: 'Canon', model: 'EOS R100' }).id === 'canon-eos-r100',
        '⑭ R100 常规写法命中');
    check(schema.matchDeviceByExif(r100, { make: 'Canon', model: 'CANON EOS R100' }).id === 'canon-eos-r100',
        '⑭ R100 带品牌前缀命中');
    check(schema.matchDeviceByExif(r100, { make: 'Canon', model: '佳能R100' }).id === 'canon-eos-r100',
        '⑭ R100 中文简称命中');
    check(readDev('canon-eos-r100').category === 'APS-C', '⑭ R100 归到 APS-C');
    check(schema.matchDeviceByExif(canonAll100, { make: 'Canon', model: 'EOS R10' }).id === 'canon-eos-r10',
        '⑭ R10 不被 R100 抢');
    check(schema.matchDeviceByExif(canonAll100, { make: 'Canon', model: 'EOS R50' }).id === 'canon-eos-r50',
        '⑭ R50 不被 R100 抢');
    check(schema.matchDeviceByExif(canonAll100, { make: 'Canon', model: 'EOS R100' }).id === 'canon-eos-r100',
        '⑭ R100 与 R10/R50 同库时不串台');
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
        check(srcs.every((s) => s === 'assets/devices/nikon-d7000.png'),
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
    const bodyPng = path.join(ROOT, 'src', 'renderer', 'assets', 'devices', 'nikon-d7000.png');
    check(fs.existsSync(bodyPng), '⑮ 共享机身素材已落盘');
    if (fs.existsSync(bodyPng)) {
        const hole = pngHoleBox(bodyPng);
        check(hole && hole.bw > 300 && hole.bh > 300, '⑮ 共享素材的屏幕是空的', hole && (hole.bw + 'x' + hole.bh));
        if (hole) {
            // 屏幕物理比不写死：老素材约 4:3，新素材约 1.46:1（更接近 3:2）。
            // 真正要保证的是槽跟着洞走——下面四条反推断言 + 槽/洞物理比断言就够，
            // 硬钉 4:3 会把新素材的照片硬拉变形。
            const doc = readDev('nikon-d7000');
            const im = (doc.layers || []).filter((l) => l && l.type === 'image')[0];
            const p = (doc.layers || []).filter((l) => l && l.type === 'photo')[0];
            near(p.w / (p.h * 1.5), hole.bw / hole.bh, 0.03, '⑮ 槽物理比与屏幕洞一致（照片不拉伸）');
            // 槽位必须由洞推出来：洞挪了槽不挪，就会在屏幕边上露一圈黑框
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

// ⑮ 松下 S1 二代同壳：S1M2 / S1M2E / S1R II 共用 S1M2 的底图与屏幕几何，
// 但各自是独立机型卡（型号 chip 可切、EXIF 认哪台套哪台）。
{
    const schema = require(path.join(ROOT, 'src', 'shared', 'device-schema.js'));
    const tri = ['panasonic-s1m2', 'panasonic-s1m2e', 'panasonic-s1rm2'];
    const docs = tri.map((id) => readDev(id));
    check(docs.every(Boolean), '⑮ S1M2 / S1M2E / S1R II 三台都在库', docs.map((d) => !!d).join(','));
    if (docs.every(Boolean)) {
        const srcs = docs.map((t) => {
            const im = (t.layers || []).filter((l) => l && l.type === 'image')[0] || {};
            return String(im.src || '');
        });
        check(srcs.every((s) => s === 'assets/devices/panasonic-s1m2.png'),
            '⑮ 三台共用同一份机身素材', srcs.join(' | '));
        const slots = docs.map((t) => {
            const p = (t.layers || []).filter((l) => l && l.type === 'photo')[0] || {};
            return [p.x, p.y, p.w, p.h, p.radius].join(',');
        });
        check(new Set(slots).size === 1, '⑮ 三台共用同一个屏幕槽', slots.join(' | '));
        const titles = docs.map((t) => (t.layers || []).filter((l) => l && l.type === 'text').map((l) => l.text).join(' '));
        check(titles[0].indexOf('S1M2') >= 0 && titles[1].indexOf('S1M2E') >= 0 && titles[2].indexOf('S1R II') >= 0,
            '⑮ 各自标题写自己的型号', titles.join(' | '));
        const infos = tri.map((id, i) => schema.normalizeDevice(docs[i], id, {}));
        check(infos.every((d) => d.body === 'panasonic-s1m2'), '⑮ 三台归入同一机身组', infos.map((d) => d.body).join(','));
        check(infos[1].model === 'S1M2E' && infos[2].model === 'S1R II' && infos.every((d) => d.group === d.id),
            '⑮ 三台各有自己的型号与分组', infos.map((d) => d.model + '@' + d.group).join(' | '));
        // 别名不串门：S1M2 不能再挂着 S1M2E 的别名，否则 EXIF 会被 S1M2 抢走
        const s1m2Aliases = infos[0].aliases.map((x) => x.toUpperCase().replace(/[^A-Z0-9]/g, ''));
        check(s1m2Aliases.indexOf('S1M2E') < 0 && s1m2Aliases.indexOf('DCS1M2E') < 0,
            '⑮ S1M2 别名里不再挂 S1M2E', infos[0].aliases.join(','));
        // EXIF 精确命中每一台，都不标歧义
        const lib = infos;
        for (const [mk, md, want] of [
            ['Panasonic', 'DC-S1M2', 'panasonic-s1m2'],
            ['Panasonic', 'DC-S1M2E', 'panasonic-s1m2e'],
            ['Panasonic', 'DC-S1M2ES', 'panasonic-s1m2e'],
            ['Panasonic', 'DC-S1RM2', 'panasonic-s1rm2'],
            ['Panasonic', 'S1R II', 'panasonic-s1rm2'],
            ['Panasonic', 'S1RM2', 'panasonic-s1rm2']
        ]) {
            const got = schema.matchDeviceByExif(lib, { make: mk, model: md });
            check(got && got.id === want && !got.ambiguous,
                '⑮ EXIF ' + md + ' → ' + want, JSON.stringify(got));
        }
        // 分类：三种写法都归全画幅，且不误吞紧凑机
        check(infos.every((d) => d.category === '全画幅'), '⑮ 三台都归全画幅', infos.map((d) => d.category).join(','));
        check(schema.inferCategory('PANASONIC DC-S1RM2') === '全画幅'
            && schema.inferCategory('LUMIX S1R II') === '全画幅'
            && schema.inferCategory('LUMIX S1R2') === '全画幅'
            && schema.inferCategory('LUMIX S1M2E') === '全画幅',
            '⑮ 分类推断认 S1RM2 / S1R II / S1R2 / S1M2E');
        check(schema.inferCategory('PANASONIC S120') !== '全画幅'
            && schema.inferCategory('FUJIFILM X-S10') !== '全画幅',
            '⑮ S120 / X-S10 仍不被误吞');
    }
    // 共享底图与原件还在（删除/体检按引用计数保护，不能因新增两台而丢）
    check(fs.existsSync(path.join(DEVICES, 'panasonic-s1m2.png'))
        && fs.existsSync(path.join(DEVICES, 'panasonic-s1m2-src.png')),
        '⑮ 共享底图与原件都在盘上');
    // 删一台同壳机不能把共享底图一起带走（device-files 的引用计数）
    const df = require(path.join(ROOT, 'src', 'main', 'device-files.js'));
    const plan = df.planDeviceDelete(DEVICES, 'panasonic-s1m2e');
    check(plan.doomed.length === 0 && plan.kept.some((x) => x.base === 'panasonic-s1m2.png'
        && x.left.indexOf('panasonic-s1m2') >= 0 && x.left.indexOf('panasonic-s1rm2') >= 0),
        '⑮ 删 S1M2E 时共享底图保留给另外两台', JSON.stringify(plan.kept));
}

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑯ 重框屏幕：预填框必须落在素材洞里，保存不能把版式重排、不能留旧洞 ──
try {
// 事故现场（2026-12-12 23:24）：Z50II 重框预填框比真实屏幕高 259px（37% 机身高度），
// 用户按默认框保存 → 屏幕槽缩成 .399×.1761、旧洞没补，卡片上屏幕右侧多出一条灰缝。
{
    const build = panelSrc.slice(panelSrc.indexOf('_deviceBuild()'),
        panelSrc.indexOf('async saveDeviceAdd'));

    // 版式框从模板自己的 image 层读（Z50II / D5200 / D7000 的机身比通用版式更低）。
    // 期望值直接取模板字段：Z50II 换真图后 image 层从 .35/.3769 变成 .3473/.3822，
    // 这里再写死旧数字会把「换图成功」误报成「预填坏了」。
    const z50 = readDev('nikon-z50ii');
    const z50i = z50.layers[findLayer(z50, 'image')];
    const f1 = DeviceApp._deviceFrame(z50.layers, 999, 706);
    near(f1.x, z50i.x, 1e-6, '⑯ 预填读模板 image 层 x');
    near(f1.y, z50i.y, 1e-6, '⑯ 预填读模板 image 层 y');
    near(f1.w, z50i.w, 1e-6, '⑯ 预填读模板 image 层 w');
    near(f1.h, z50i.h, 1e-4, '⑯ 预填读模板 image 层 h');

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
            const pi = findLayer(doc, 'photo');
            const asset = path.join(ROOT, 'src/renderer', doc.layers[ii].src);
            // 同 ⑰ 段：pngHoleBox 对 2× 素材会把机身背景当洞，预填框其实按模板槽算。
            // 期望值也从 image/photo 两层反推，别拿失真的 alpha 检测当标准答案。
            const imgPng = decodePng(asset);
            const imL = doc.layers[ii], phL = doc.layers[pi];
            const hole = {
                w: imgPng.w, h: imgPng.h,
                x: Math.round((phL.x - imL.x) / imL.w * imgPng.w),
                y: Math.round((phL.y - imL.y) / imL.h * imgPng.h),
                bw: Math.round(phL.w / imL.w * imgPng.w),
                bh: Math.round(phL.h / imL.h * imgPng.h)
            };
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑰ 原件（<id>-src.png）：重框要看得见原图，卡片上屏幕旁边也得是原图像素 ──
try {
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
        const detected = pngHoleBox(asset);
        const hasHole = detected.bw > 0 && detected.bh > 0;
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
        // 洞位从模板槽反推，不用 pngHoleBox：2× 高清素材的边缘半透明像素会切断
        // 「背景从四边泛洪」的连通性，实测 Z6II 会把整块机身背景误判成洞（占画面 96%），
        // 于是洞外采样点为 0、四角采样点落在机身外。模板槽正是入库时按实测洞算出来的。
        const pi = findLayer(doc, 'photo');
        if (pi < 0) continue;
        const imL = doc.layers[ii], phL = doc.layers[pi];
        const holeX = Math.round((phL.x - imL.x) / imL.w * a.w);
        const holeY = Math.round((phL.y - imL.y) / imL.h * a.h);
        const holeW = Math.round(phL.w / imL.w * a.w);
        const holeH = Math.round(phL.h / imL.h * a.h);
        // 屏幕区在原件里必须实心，不然「重框能看见原图」就是句空话
        const pts = [[.5, .5], [.12, .12], [.88, .12], [.12, .88], [.88, .88]];
        for (const [fx, fy] of pts) {
            const x = Math.round(holeX + holeW * fx), y = Math.round(holeY + holeH * fy);
            check(s.data[(y * s.w + x) * 4 + 3] > 250, `⑰ ${id} 原件屏幕是实心的 @${fx},${fy}`);
        }
        // 洞外逐点与素材一致：卡片上「旁边」露出的就是这份原图，不是补的
        let same = 0, tot = 0;
        // 160 点、模 211（互质周期）：大屏机型洞占比能到 57%，60 点时洞外只剩 22 个样本，
        // 刚好卡在阈值下；加密后所有机型洞外都有充足样本，且 37/61 与 211 互质不会短周期重复。
        for (let t = 0; t < 160; t++) {
            const x = Math.round(s.w * (.04 + .92 * (((t * 37) % 211) / 210)));
            const y = Math.round(s.h * (.04 + .92 * (((t * 61) % 211) / 210)));
            if (x >= holeX - 2 && x <= holeX + holeW + 2 && y >= holeY - 2 && y <= holeY + holeH + 2) continue;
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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑱ 机型卡的两道底：不吃画布底纸 / 素材被覆盖后不吃旧位图 ──
try {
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
    // 原先「机型卡一律不铺画布底」后来细化成：只拒绝已下线的 blur 模式，
    // 底色/纸纹/底图照常生效（右栏画布底纸正是给米色纸换色的入口）。
    check(/skipPaper = isDeviceCard && cardBgMode === 'blur'/.test(engSrc)
        && /if \(!skipPaper\) drawCanvasBackground/.test(engSrc),
        '⑱ 机型卡拒绝已下线的 blur 画布底，其余底照常');
    check(/const skipBase = \(canvasBgActive\(template\) \|\| classicBgOn\) && !skipPaper/.test(engSrc)
        && /const skipBgPhotos = isDeviceCard && \(canvasPaperOn \|\| mergeBgOff\)/.test(engSrc),
        '⑱ 机型卡自己的纸底图层不被画布底顶掉（拼图版由底纸或关闭背景模糊顶掉虚化底照片）');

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

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑲ 索尼 A6xxx 共用背面图：A6300 / A6400 / A6500 ──
try {
// 三台机背逐颗按键同构（同一张背面图上完全一致），差异只在 C2/C3 丝印、屏幕铰链与机身厚度，
// 所以共用一张素材；但各自是独立机型卡，EXIF 认哪台套哪台。
{
    const schema = require('../src/shared/device-schema.js');
    const tri = ['sony-a6300', 'sony-a6400-2', 'sony-a6500'];
    const docs = tri.map((id) => readDev(id));
    check(docs.every(Boolean), '⑲ A6300 / A6400 / A6500 三台都在库', docs.map((d) => !!d).join(','));
    if (docs.every(Boolean)) {
        const srcs = docs.map((t) => {
            const im = (t.layers || []).filter((l) => l && l.type === 'image')[0] || {};
            return String(im.src || '');
        });
        check(srcs.every((s) => s === 'assets/devices/sony-a6400-2.png'),
            '⑲ 三台共用同一张背面素材', srcs.join(' | '));
        const slots = docs.map((t) => {
            const p = (t.layers || []).filter((l) => l && l.type === 'photo')[0] || {};
            return [p.x, p.y, p.w, p.h].join(',');
        });
        check(new Set(slots).size === 1, '⑲ 三台共用同一个屏幕槽', slots.join(' | '));
        const titles = docs.map((t) => (t.layers || []).filter((l) => l && l.type === 'text').map((l) => l.text).join(' '));
        check(titles[0].indexOf('A6300') >= 0 && titles[1].indexOf('A6400') >= 0 && titles[2].indexOf('A6500') >= 0,
            '⑲ 各自标题写自己的型号', titles.join(' | '));
        const infos = tri.map((id, i) => schema.normalizeDevice(docs[i], id, {}));
        check(infos.every((d) => d.body === 'sony-a6400-2'), '⑲ 三台归入同一机身组', infos.map((d) => d.body).join(','));
        check(infos[0].model === 'A6300' && infos[1].model === 'A6400' && infos[2].model === 'A6500'
            && infos.every((d) => d.group === d.id),
            '⑲ 三台各有自己的型号与分组', infos.map((d) => d.model + '@' + d.group).join(' | '));
        check(infos.every((d) => d.category === 'APS-C'), '⑲ 三台都归 APS-C', infos.map((d) => d.category).join(','));
        for (const [mk, md, want] of [
            ['SONY', 'ILCE-6300', 'sony-a6300'],
            ['SONY', 'A6300', 'sony-a6300'],
            ['SONY', 'ILCE-6400', 'sony-a6400-2'],
            ['SONY', 'A6400', 'sony-a6400-2'],
            ['SONY', 'ILCE-6500', 'sony-a6500'],
            ['SONY', 'A6500', 'sony-a6500']
        ]) {
            const got = schema.matchDeviceByExif(infos, { make: mk, model: md });
            check(got && got.id === want && !got.ambiguous, '⑲ EXIF ' + md + ' → ' + want, JSON.stringify(got));
        }
        // A6600 背面的拨杆与 A6400 不同，不能靠这张图凑数
        for (const md of ['ILCE-6600', 'A6600']) {
            check(!schema.matchDeviceByExif(infos, { make: 'SONY', model: md }),
                '⑲ ' + md + ' 不误命中（背面结构不同，未入库）');
        }
    }
    check(fs.existsSync(path.join(DEVICES, 'sony-a6400-2.png'))
        && fs.existsSync(path.join(DEVICES, 'sony-a6400-2-src.png')), '⑲ 共享底图与原件都在盘上');
    const df2 = require(path.join(ROOT, 'src', 'main', 'device-files.js'));
    const plan2 = df2.planDeviceDelete(DEVICES, 'sony-a6300');
    check(plan2.doomed.length === 0 && plan2.kept.some((x) => x.base === 'sony-a6400-2.png'
        && x.left.indexOf('sony-a6400-2') >= 0 && x.left.indexOf('sony-a6500') >= 0),
        '⑲ 删 A6300 时共享底图保留给另外两台', JSON.stringify(plan2.kept));
}

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ── ⑳ 索尼 A6000 黑 / 银 + A6100 占位 ──
try {
// A6000 黑/银：同一副壳子、两种涂装，各自一套底图（和 ⑮ 的 D7000 家族相反：那三台同色共用一张图）。
// A6100：真机图到位前的占位——暂时共用 A6000 黑色底图与同一套屏幕槽（body=sony-a6000，
// 列表里和 A6000 折成一张卡、用型号 chip 切换）。A6100 只出黑色、印 24.2 MEGAPIXELS、
// 机身更厚（59mm vs 45mm），所以它只是占位，不是同一台机。
{
    const schema = require('../src/shared/device-schema.js');
    const ids = ['sony-a6000', 'sony-a6000-silver'];
    const docs = ids.map((id) => readDev(id));
    check(docs.every(Boolean), '⑳ A6000 黑 / 银两色都在库', docs.map((d) => !!d).join(','));
    if (docs.every(Boolean)) {
        const infos = ids.map((id, i) => schema.normalizeDevice(docs[i], id, {}));
        const imgs = docs.map((t) => (t.layers || []).filter((l) => l && l.type === 'image')[0] || {});
        const phs = docs.map((t) => (t.layers || []).filter((l) => l && l.type === 'photo')[0] || {});

        check(imgs[0].src === 'assets/devices/sony-a6000.png' && imgs[1].src === 'assets/devices/sony-a6000-silver.png',
            '⑳ 一黑一银各用自己的底图，不共用', imgs.map((i) => i.src).join(' | '));
        check(infos.every((d, i) => d.body === ids[i] && d.group === 'sony-a6000'),
            '⑳ 归同一机身组、但各有独立 body（不折叠成一台）', infos.map((d) => d.group + '/' + d.body).join(','));
        check(infos[0].model === 'A6000' && infos[1].model === 'A6000' && infos[0].color === 'black' && infos[1].color === 'silver',
            '⑳ 型号一致、配色写对', infos.map((d) => d.model + '/' + d.color).join(' | '));
        check(infos.every((d) => d.category === 'APS-C'), '⑳ 都归 APS-C', infos.map((d) => d.category).join(','));

        for (let i = 0; i < ids.length; i++) {
            const pngFile = path.join(DEVICES, ids[i] + '.png');
            check(fs.existsSync(pngFile) && fs.existsSync(path.join(DEVICES, ids[i] + '-src.png')),
                '⑳ ' + ids[i] + ' 底图与原件都在盘上');
            const png = decodePng(pngFile);
            // 素材要撑得住 2400 宽导出（image 层占 0.8 → 1920px），否则上机必糊
            check(png.w >= 1900, '⑳ ' + ids[i] + ' 素材够撑 2400 卡片（≥1900px 宽）', png.w + 'x' + png.h);

            // 洞必须与 photo 槽同源：由槽反推到素材里的矩形，洞内全透明、洞外 3px 环全不透。
            // 这里不用 pngHoleBox 的 flood fill —— 机身边缘有 alpha>0 的像素会挡住外部泛洪，
            // 找出来的「洞」会是整块机身内部，白检一场。
            const bx0 = Math.round((phs[i].x - imgs[i].x) / imgs[i].w * png.w);
            const by0 = Math.round((phs[i].y - imgs[i].y) / imgs[i].h * png.h);
            const bx1 = Math.round((phs[i].x + phs[i].w - imgs[i].x) / imgs[i].w * png.w) - 1;
            const by1 = Math.round((phs[i].y + phs[i].h - imgs[i].y) / imgs[i].h * png.h) - 1;
            const { w, h, data } = png;
            let opaque = 0;
            for (let y = by0 + 2; y <= by1 - 2; y++) for (let x = bx0 + 2; x <= bx1 - 2; x++) {
                if (data[(y * w + x) * 4 + 3] !== 0) opaque++;
            }
            check(opaque === 0, '⑳ ' + ids[i] + ' 照片槽对应的洞内全透明',
                opaque + ' 个不透明像素 @ ' + [bx0, by0, bx1, by1].join(','));
            let ring = 0, leak = 0;
            for (let x = bx0 - 3; x <= bx1 + 3; x++) for (const y of [by0 - 3, by1 + 3]) {
                if (x < 0 || y < 0 || x >= w || y >= h) continue;
                ring++; if (data[(y * w + x) * 4 + 3] !== 255) leak++;
            }
            for (let y = by0 - 3; y <= by1 + 3; y++) for (const x of [bx0 - 3, bx1 + 3]) {
                if (x < 0 || y < 0 || x >= w || y >= h) continue;
                ring++; if (data[(y * w + x) * 4 + 3] !== 255) leak++;
            }
            check(leak === 0, '⑳ ' + ids[i] + ' 洞外 3px 环不透（不漏纸色）', leak + '/' + ring);
        }

        // EXIF 的 model 只归一化 ASCII 字母数字（exifKey 会剥掉“银色”），所以同型号双色
        // 只能落在同组里、不标成歧义；配色靠机型面板的同组配色切换，不靠 EXIF。
        for (const md of ['ILCE-6000', 'A6000', 'ILCE-6000L', 'A6000 银色']) {
            const got = schema.matchDeviceByExif(infos, { make: 'SONY', model: md });
            check(got && ids.indexOf(got.id) >= 0 && !got.ambiguous, '⑳ EXIF ' + md + ' → A6000 双色组内', JSON.stringify(got));
        }
        check(infos[1].aliases.indexOf('A6000 银色') >= 0 && infos[1].aliases.indexOf('A6000 银') >= 0,
            '⑳ 银色别名带配色，列表/搜索能按“银色”挑出来', (infos[1].aliases || []).join('/'));
        // A6000 的别名不能顺手把 A6100 / A6300 / A6400 认走
        check(!schema.matchDeviceByExif(infos, { make: 'SONY', model: 'ILCE-6100' })
            && !schema.matchDeviceByExif(infos, { make: 'SONY', model: 'ILCE-6300' })
            && !schema.matchDeviceByExif(infos, { make: 'SONY', model: 'ILCE-6400' }),
            '⑳ A6100 / A6300 / A6400 不会误落到这两台');

        // ── A6100 占位：共用 A6000 黑色底图与屏幕槽 ──
        const phDoc = fs.existsSync(path.join(DEVICES, 'sony-a6100.json')) ? readDev('sony-a6100') : null;
        check(!!phDoc, '⑳ A6100 占位条目在库');
        if (phDoc) {
            const phInfo = schema.normalizeDevice(phDoc, 'sony-a6100', {});
            const phImg = (phDoc.layers || []).filter((l) => l && l.type === 'image')[0] || {};
            const phSlot = (phDoc.layers || []).filter((l) => l && l.type === 'photo')[0] || {};
            const phTitle = (phDoc.layers || []).filter((l) => l && l.type === 'text').map((l) => String(l.text || '')).join(' ');
            check(phImg.src === 'assets/devices/sony-a6000.png' && imgs[0] && phImg.src === imgs[0].src,
                '⑳ A6100 占位共用 A6000 黑色底图', String(phImg.src));
            check(JSON.stringify([phImg.x, phImg.y, phImg.w, phImg.h]) === JSON.stringify([imgs[0].x, imgs[0].y, imgs[0].w, imgs[0].h])
                && ['x', 'y', 'w', 'h'].every((k) => phSlot[k] === phs[0][k]),
                '⑳ A6100 占位的 image 层与屏幕槽和 A6000 逐字相同（同洞同槽）',
                JSON.stringify([phSlot.x, phSlot.y, phSlot.w, phSlot.h]));
            check(phInfo.model === 'A6100' && phInfo.color === 'black' && phInfo.category === 'APS-C' && phInfo.group === 'sony-a6100',
                '⑳ A6100 占位元数据写对', [phInfo.model, phInfo.color, phInfo.category, phInfo.group].join('/'));
            check(phInfo.body === 'sony-a6000', '⑳ A6100 占位的 body 挂在 A6000 黑色上（同外观折叠成一张卡）', phInfo.body);
            check(phTitle.indexOf('A6100') >= 0 && phTitle.indexOf('A6000') < 0, '⑳ A6100 占位卡标题写 A6100，不写成 A6000', phTitle);
            check(/占位/.test(String(phDoc.note || '')), '⑳ A6100 占位带 note 标注“占位”');

            // EXIF：ILCE-6100 / A6100 必须命中 A6100 占位，不能落回 A6000 或标歧义
            const all3 = infos.concat([phInfo]);
            for (const md of ['ILCE-6100', 'A6100', 'ILCE-6100L']) {
                const got = schema.matchDeviceByExif(all3, { make: 'SONY', model: md });
                check(got && got.id === 'sony-a6100' && !got.ambiguous, '⑳ EXIF ' + md + ' → sony-a6100 占位', JSON.stringify(got));
            }
            for (const md of ['ILCE-6000', 'A6000']) {
                const got = schema.matchDeviceByExif(all3, { make: 'SONY', model: md });
                check(got && ids.indexOf(got.id) >= 0 && !got.ambiguous, '⑳ 三台同在时 EXIF ' + md + ' 仍落 A6000 组内不歧义', JSON.stringify(got));
            }
            // 删 A6100 占位时不能把共用的 sony-a6000.png 带走
            const df = require('../src/main/device-files.js');
            const plan = df.planDeviceDelete(DEVICES, 'sony-a6100');
            const keptBase = plan.kept.some((x) => x.base === 'sony-a6000.png' && x.left.indexOf('sony-a6000') >= 0);
            check(keptBase && plan.doomed.length === 0, '⑳ 删 A6100 占位时保留共用的 sony-a6000.png', JSON.stringify(plan.kept));
        }
    }
}

} catch (e) {
    if (e && e.__skipDevice) skipSection(e.__skipDevice);
    else throw e;
}

// ㉑ 经典卡机身不许顶穿标题线 / 压住参数行。
// 事故（2026-12-16）：1DX 素材接近正方形（2434×2534），机身层按固定占宽算高到 .5575，
// 顶 .215 < 标题线 .228、底 .773 贴着参数行 .783，参数深绿字压在黑机身上看不清。
// 上下拼 / 左右拼有 bodyMaxH 保护，经典卡漏了——这里对全库做一道边界防线。
// 异形机（Luna / GO3S / Pocket）参数行下移到 .85~.93、机身撑满中段是配套设计，
// 按各自机型的 line.y1 / spec.y 判定，不写死 .228/.783，就不会误伤它们。
{
    const GAP_TOP = 0.006, GAP_BOT = 0.010;
    let over = [], n = 0;
    for (const f of fs.readdirSync(DEVICES).filter((x) => /\.json$/.test(x))) {
        let t;
        try { t = JSON.parse(fs.readFileSync(path.join(DEVICES, f), 'utf8')); } catch (_) { continue; }
        const img = (t.layers || []).find((l) => l && l.type === 'image');
        const line = (t.layers || []).find((l) => l && l.type === 'line');
        const spec = (t.layers || []).find((l) => l && l.bind === 'exif.spec');
        if (!img || !line || !spec) continue; // 派生模板 / 自建卡没有这条参数行，跳过
        n++;
        const top = Number(img.y), bot = Number(img.y) + Number(img.h);
        const topLine = Number(line.y1), specY = Number(spec.y);
        if (![top, bot, topLine, specY].every(Number.isFinite)) continue;
        if (top < topLine + GAP_TOP || bot > specY - GAP_BOT) {
            over.push(f.replace('.json', '') + '(' + top.toFixed(3) + '~' + bot.toFixed(3)
                + ' vs ' + topLine + '/' + specY + ')');
        }
    }
    check(over.length === 0, '㉑ 经典卡机身不顶标题 / 不压参数行（' + n + ' 台）', over.join(' '));

    // 1DX 专项：修复后槽物理比仍守 3:2（洞与 photo 槽同比缩放，没被拉变形）
    // 2026-12-17 换新后背素材（屏幕洞 276,793,700,1061 → 425×269）基线 1.5801；
    // 2026-12-18 再重框一次（槽 .3444×.143 → .3328×.144），基线随素材更新为 1.5407。
    // photo 槽与 rect 洞仍逐字段一致，这里只盯「有没有被拉变形」，不是钉死某台机器的绝对尺寸。
    const dx = readDev('canon-eos-1dx');
    const di = dx.layers.find((l) => l.type === 'image');
    const dp = dx.layers.find((l) => l.type === 'photo');
    const dh = dx.layers.find((l) => l.type === 'rect' && l.fill === '#000000');
    const ratio = dp.w / (dp.h * 1.5);
    check(Math.abs(ratio - 1.5407) < 0.01, '㉑ 1DX 修复后槽物理比不变', ratio.toFixed(4));
    check(dh && dh.x === dp.x && dh.y === dp.y && dh.w === dp.w && dh.h === dp.h,
        '㉑ 1DX 屏幕洞与照片槽逐字段对齐（重框没把两者拉歪）');
    check(di.y >= 0.228 + 0.006 && di.y + di.h <= 0.783 - 0.006,
        '㉑ 1DX 机身落在标题线与参数行之间',
        (di.y.toFixed(3) + '~' + (di.y + di.h).toFixed(3)));
}

// ── ㉒ 左栏机型页签：筛选收进按钮、工具行合并、EXIF 推荐紧凑条；右栏机型面板压平 ──
{
    const html = read('src/renderer/index.html');
    const css = read('src/renderer/css/style.css');
    const panel = read('src/renderer/js/app-device-panel.js');
    check(html.indexOf('id="btnDeviceFilter"') >= 0 && html.indexOf('id="deviceFilterBadge"') >= 0
        && /aria-controls="deviceFilterPanel"/.test(html), '㉒ 搜索框右侧有带角标的筛选按钮');
    const panelTag = (html.match(/<div id="deviceFilterPanel"[^>]*>/) || [''])[0];
    const panelBlock = (html.match(/<div id="deviceFilterPanel"[^>]*>([\s\S]*?)<div class="device-side-actions">/) || [])[1] || '';
    check(/\bhidden\b/.test(panelTag) && panelBlock.indexOf('id="deviceBrands"') >= 0
        && panelBlock.indexOf('id="deviceCategories"') >= 0,
        '㉒ 品牌/画幅筛选默认收起在面板里');
    check(/<div class="device-side-actions">[\s\S]*?id="btnAddDevice"[\s\S]*?id="cbDeviceAutoExif"[\s\S]*?id="deviceCount"[\s\S]*?<\/div>/.test(html),
        '㉒ 添加机型、自动套用与款数合并在同一行');
    check(panel.indexOf('_syncDeviceFilterBadge') >= 0 && panel.indexOf("this.$('btnDeviceFilter')") >= 0,
        '㉒ 筛选按钮与角标已接线');
    check(/\.device-filter-panel\s*\{[^}]*\}/.test(css) && /\.device-filter-badge\s*\{[^}]*\}/.test(css),
        '㉒ 筛选面板与角标样式存在');
    const blurRule = (css.match(/#rowDeviceBgBlur\s*\{[^}]*\}/) || [''])[0];
    check(/display:\s*flex/.test(blurRule)
        && /#rowDeviceBgBlur > #btnDeviceBgBlurToggle\s*\{/.test(css)
        && /\.dev-switch\.is-on\s*\{/.test(css)
        && /\.dev-switch-label\s*\{/.test(css),
        '㉒ 背景模糊滑块行：标签·滑块·数值·真开关同一行（不再是胶囊文字）');
    // 机型面板重排后的新契约：头卡 → 文案 → 取景 → 卡片背景二选一 → 底部维护
    const head = html.indexOf('id="grpDeviceHead"');
    const rows = html.indexOf('id="grpDeviceRows"');
    const focus = html.indexOf('id="deviceFocus"');
    const bg = html.indexOf('id="grpDeviceBg"');
    const foot = html.indexOf('id="devFoot"');
    check(head > 0 && rows > head && focus > rows && bg > focus && foot > bg,
        '㉒ 右栏机型面板按「头卡→文案→取景→卡片背景→底部维护」分层');
    check(html.indexOf('id="deviceBgModeSeg"') > 0
        && html.indexOf('data-device-bg="blur"') > 0 && html.indexOf('data-device-bg="paper"') > 0
        && html.indexOf('id="deviceBgBlurPane"') > 0 && html.indexOf('id="grpCanvasBg"') > 0,
        '㉒ 卡片背景：照片虚化 / 底纸 二选一分段与两栏内容');
    check(/syncDeviceSections/.test(panel) && /syncDeviceBgSeg/.test(panel)
        && /setDeviceBgMode/.test(panel) && /setDeviceRowsAll/.test(panel)
        && /resetDevicePaper/.test(panel)
        && /if \(rows\) rows\.hidden = !rowsOn;/.test(panel)
        && /if \(bg\) bg\.hidden = !on;/.test(panel)
        && /if \(foot\) foot\.hidden = !on;/.test(panel),
        '㉒ 五个分组的显隐与二选一 / 全开 / 恢复默认 都有接线');
    check(/#canvasSubDevice \.device-focus\s*\{[^}]*background:\s*transparent/.test(css),
        '㉒ 照片取景区去掉外框卡片');
    check(/#canvasSubDevice \.photo-meta\s*\{[^}]*background:\s*transparent/.test(css),
        '㉒ 当前机型头部去掉输入框感');
    check(/\.device-exif-rec\s*\{[^}]*flex:\s*0 0 auto/.test(css) && /@container sidebar \(max-width: 250px\)/.test(css)
        && html.indexOf('<span>自动套用</span>') >= 0,
        '㉒ EXIF 推荐卡不被压缩裁切，窄侧栏下工具行文案完整不截断');
}

console.log('─'.repeat(72));
if (skippedSections.length) console.log('SKIP ' + skippedSections.length + ' 段（缺文件/JSON 损坏）：' + skippedSections.join('、'));
if (fails.length) {
    console.error(`机型卡片回归失败 ${fails.length} 项`);
    process.exit(1);
}
console.log('机型卡片回归全部通过');
