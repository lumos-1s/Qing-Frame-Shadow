// 机型素材白边清理：alpha 收缩（erode）+ 羽化（feather）。
//
// 病根：device-marker.html 的 cutBackground() 用硬阈值 flood fill（亮度容差 14），
// 只吃掉纯白背景，机身边缘那圈抗锯齿过渡像素（亮度 220-240）被留成实心 alpha=255，
// 合成到深色卡纸上就变成一圈白边。黑机身（A7S II）最明显。
//
// 方案：把不透明区域向内收缩 N px（砍掉白边环），再对 alpha 做轻微羽化避免锯齿。
// 只动最外 1-2px，白色机身（R50）也安全。
//
// 用法:
//   node tools/fix-device-edge.js --measure           # 测量不同收缩深度的边缘亮度，定 N
//   node tools/fix-device-edge.js --preview [N]       # 修复并生成 before/after 对比图到 .tmp/
//   node tools/fix-device-edge.js --write [N]         # 原地修复（原图备份到 .tmp/edge-backup/）
'use strict';
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

const DIR = 'src/renderer/assets/devices';
const SOLID = 250;

function loadFiles() {
    return fs.readdirSync(DIR).filter((f) => /\.png$/i.test(f)).sort()
        .map((f) => ({ name: f, file: path.join(DIR, f), png: PNG.sync.read(fs.readFileSync(path.join(DIR, f))) }));
}

const lum = (r, g, b) => r * .299 + g * .587 + b * .114;

// 识别"内部透明洞"：屏幕区域是被机身包围的透明矩形，不与图像边缘连通。
// 这些洞是抠图工具主动挖出来的干净硬边，没有白边，绝不能被 erode 撑大，
// 否则屏幕槽坐标反推会漂移（test-device ② 会挂）。返回 1=洞内/洞边需保护。
function holeGuard(png) {
    const { width: W, height: H, data: d } = png;
    const transparent = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) transparent[i] = d[i * 4 + 3] < 16 ? 1 : 0;
    // 从四边 flood-fill 外部背景
    const ext = new Uint8Array(W * H), stack = [];
    const seed = (p) => { if (transparent[p] && !ext[p]) { ext[p] = 1; stack.push(p); } };
    for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
    while (stack.length) {
        const p = stack.pop(), x = p % W, y = (p - x) / W;
        if (x > 0) seed(p - 1);
        if (x < W - 1) seed(p + 1);
        if (y > 0) seed(p - W);
        if (y < H - 1) seed(p + W);
    }
    // 内部透明且非外部背景 = 洞；洞像素及其一圈邻居都保护
    const guard = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!transparent[p] || ext[p]) continue;
        guard[p] = 1;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < W && ny < H) guard[ny * W + nx] = 1;
        }
    }
    return guard;
}

// 对 alpha 二值图做 radius 次 3x3 腐蚀（半径 N 的方形结构元）
// guard=1 的像素（屏幕洞及其边缘）保持原样，不参与腐蚀。
function erodeMask(mask, W, H, radius, guard) {
    let cur = mask;
    for (let r = 0; r < radius; r++) {
        const next = new Uint8Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const p = y * W + x;
            if (!cur[p]) continue;
            if (guard && guard[p]) { next[p] = 1; continue; } // 保护洞边缘
            let ok = true;
            for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) {
                const nx = x + dx, ny = y + dy;
                // 邻居是洞保护像素时也算"满足"，避免洞把机身边缘连环啃掉
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) { ok = false; break; }
                const np = ny * W + nx;
                if (!cur[np] && !(guard && guard[np])) { ok = false; break; }
            }
            next[p] = ok ? 1 : 0;
        }
        cur = next;
    }
    return cur;
}

function maskFrom(png) {
    const mask = new Uint8Array(png.width * png.height);
    for (let i = 0; i < mask.length; i++) mask[i] = png.data[i * 4 + 3] >= SOLID ? 1 : 0;
    return mask;
}

// 统计 mask 边界不透明像素的平均亮度（越接近机身本色越好，白边会拉高它）
function edgeLuminance(png, mask) {
    const { width: W, height: H, data: d } = png;
    let sum = 0, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!mask[p]) continue;
        let edge = false;
        for (const [nx, ny] of [[x-1,y],[x+1,y],[x,y-1],[x,y+1]]) {
            if (nx < 0 || ny < 0 || nx >= W || ny >= H || !mask[ny * W + nx]) { edge = true; break; }
        }
        if (edge) { sum += lum(d[p*4], d[p*4+1], d[p*4+2]); n++; }
    }
    return { avg: n ? sum / n : 0, n };
}

function measure() {
    console.log('不同 erode 深度下的边缘平均亮度（亮度越接近机身本色说明白边越干净）\n');
    console.log('文件'.padEnd(22), 'N=0'.padStart(7), 'N=1'.padStart(7), 'N=2'.padStart(7), 'N=3'.padStart(7), 'N=4'.padStart(7));
    for (const { name, png } of loadFiles()) {
        const base = maskFrom(png);
        const guard = holeGuard(png);
        const vals = [0, 1, 2, 3, 4].map((n) => {
            const m = n ? erodeMask(base, png.width, png.height, n, guard) : base;
            return edgeLuminance(png, m).avg.toFixed(0).padStart(7);
        });
        console.log(name.padEnd(22), vals.join(' '));
    }
}

// 修复：alpha 收缩 + 羽化。返回新 PNG。
function fixPng(png, radius, featherPasses = 1) {
    const { width: W, height: H } = png;
    const out = new PNG({ width: W, height: H });
    const guard = holeGuard(png);
    const mask = radius ? erodeMask(maskFrom(png), W, H, radius, guard) : maskFrom(png);

    // alpha：mask 决定实心区；原半透明像素（抗锯齿）保留原值；其余透明
    let alpha = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) {
        const a = png.data[i * 4 + 3];
        alpha[i] = mask[i] ? 255 : (a > 0 && a < SOLID ? a : 0);
    }
    const origAlpha = Float32Array.from(alpha);
    // 羽化：对 alpha 做 3x3 box blur 若干次，仅柔化边界；洞及洞边缘不羽化
    for (let pass = 0; pass < featherPasses; pass++) {
        const next = new Float32Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const p = y * W + x;
            if (guard[p]) { next[p] = origAlpha[p]; continue; }
            let s = 0, c = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const np = ny * W + nx;
                s += guard[np] ? origAlpha[np] : alpha[np]; c++;
            }
            next[y * W + x] = s / c;
        }
        alpha = next;
    }
    // RGB 原样保留；只写回 alpha
    out.data.set(png.data);
    for (let i = 0; i < W * H; i++) out.data[i * 4 + 3] = Math.round(alpha[i]);
    return out;
}

// 合成到中灰背景的拼图（before/after 用）
function composeSheet(sheets, outPath) {
    const TARGET_W = 620, PAD = 14, GAP = 10, BG = [122, 122, 122];
    const imgs = sheets.map(({ png }) => {
        const scale = TARGET_W / png.width;
        const w = TARGET_W, h = Math.round(png.height * scale);
        const out = new PNG({ width: w, height: h });
        for (let i = 0; i < w * h; i++) {
            out.data[i*4] = BG[0]; out.data[i*4+1] = BG[1]; out.data[i*4+2] = BG[2]; out.data[i*4+3] = 255;
        }
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const sx = Math.min(png.width - 1, Math.floor(x / scale));
            const sy = Math.min(png.height - 1, Math.floor(y / scale));
            const si = (sy * png.width + sx) * 4, di = (y * w + x) * 4;
            const a = png.data[si+3] / 255;
            for (let c = 0; c < 3; c++) out.data[di+c] = Math.round(png.data[si+c] * a + BG[c] * (1 - a));
        }
        return out;
    });
    const W = TARGET_W + PAD * 2;
    const H = PAD * 2 + imgs.reduce((s, im) => s + im.height + GAP, -GAP);
    const sheet = new PNG({ width: W, height: H });
    for (let i = 0; i < W * H; i++) {
        sheet.data[i*4] = 30; sheet.data[i*4+1] = 30; sheet.data[i*4+2] = 30; sheet.data[i*4+3] = 255;
    }
    let yCur = PAD;
    for (const im of imgs) { PNG.bitblt(im, sheet, 0, 0, im.width, im.height, PAD, yCur); yCur += im.height + GAP; }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, PNG.sync.write(sheet));
    console.log('写:', outPath, `${W}×${H}`);
}

function preview(radius) {
    const files = loadFiles();
    composeSheet(files.map((f) => ({ png: f.png })), '.tmp/edge-before.png');
    composeSheet(files.map((f) => ({ png: fixPng(f.png, radius) })), `.tmp/edge-after-n${radius}.png`);
    console.log('顺序:', files.map((f) => f.name).join(' | '));
}

// 自适应深度：从 N=1 起找第一个把边缘亮度压到 110 以下的深度（白边被切干净）；
// 白色机身本来边缘就不亮，找不到则用默认 2。至少切 2px，保证过渡带去净。
const TARGET_EDGE_LUM = 110;
function autoRadius(png) {
    const base = maskFrom(png);
    const guard = holeGuard(png);
    for (let n = 1; n <= 4; n++) {
        const m = erodeMask(base, png.width, png.height, n, guard);
        if (edgeLuminance(png, m).avg < TARGET_EDGE_LUM) return Math.max(2, n);
    }
    return 2;
}

function write(radius) {
    const backup = '.tmp/edge-backup';
    fs.mkdirSync(backup, { recursive: true });
    for (const { name, file, png } of loadFiles()) {
        fs.copyFileSync(file, path.join(backup, name));
        const n = radius === 0 ? autoRadius(png) : radius;
        const fixed = fixPng(png, n);
        fs.writeFileSync(file, PNG.sync.write(fixed));
        console.log('修复:', name, `erode=${n}${radius === 0 ? ' (自适应)' : ''}`);
    }
    console.log('原图备份:', backup);
}

const args = process.argv.slice(2);
if (args[0] === '--measure') measure();
else if (args[0] === '--preview') preview(Number(args[1]) || 2);
else if (args[0] === '--write') write(args[1] === undefined ? 0 : Number(args[1]));
else console.log('用法: --measure | --preview [N] | --write [N](省略N则自适应)');
