// 端到端验证向导抠底算法：模拟"用户上传白底机身照 → 向导抠底"。
//
// 材料：.tmp/edge-backup/ 里是带白边的成品 PNG（透明底 + 边缘近白像素）。
// 把它们合成到纯白背景上，就还原了向导的真实输入（白底机身照）。
// 再喂给 matting-core.js（与向导共用同一份代码），检查：
//   1) 边缘白边是否消除  2) 半透明软边缘是否恢复  3) 机身是否完整没被误抠
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const { matteWhiteBackground } = require('./matting-core.js');

const BACKUP = '.tmp/edge-backup';
const OUT_DIR = '.tmp/marker-verify';

// 把透明 PNG 合成到纯白背景（还原用户上传的白底原图）
function onWhite(png) {
    const out = new PNG({ width: png.width, height: png.height });
    for (let i = 0; i < png.width * png.height; i++) {
        const a = png.data[i * 4 + 3] / 255;
        for (let c = 0; c < 3; c++) {
            out.data[i * 4 + c] = Math.round(png.data[i * 4 + c] * a + 255 * (1 - a));
        }
        out.data[i * 4 + 3] = 255;
    }
    return out;
}

// 统计边缘不透明像素偏白比例 + 半透明像素数（复用修复脚本的判据）
function edgeStats(png) {
    const { width: W, height: H, data: d } = png;
    const alpha = new Uint8Array(W * H);
    let semi = 0;
    for (let i = 0; i < W * H; i++) {
        const a = d[i * 4 + 3];
        alpha[i] = a >= 250 ? 1 : 0;
        if (a > 8 && a < 250) semi++;
    }
    let edgeWhite = 0, edgeTotal = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const p = y * W + x;
        if (!alpha[p]) continue;
        const edge = x === 0 || y === 0 || x === W - 1 || y === H - 1 ||
            !alpha[p - 1] || !alpha[p + 1] || !alpha[p - W] || !alpha[p + W];
        if (!edge) continue;
        const lum = d[p*4] * .299 + d[p*4+1] * .587 + d[p*4+2] * .114;
        edgeTotal++;
        if (lum > 200) edgeWhite++;
    }
    return { whitePct: edgeTotal ? (edgeWhite / edgeTotal * 100) : 0, semi, edgeTotal };
}

// 合成到中灰背景的拼图（可视化用）
function composeSheet(rows, outPath) {
    const TARGET_W = 620, PAD = 14, GAP = 10, BG = [122, 122, 122];
    const imgs = rows.map(({ png }) => {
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
}

if (!fs.existsSync(BACKUP)) {
    console.error('缺少备份素材目录:', BACKUP, '— 请先确认 .tmp/edge-backup/ 存在');
    process.exit(1);
}

const files = fs.readdirSync(BACKUP).filter((f) => /\.png$/i.test(f)).sort();
const rows = [];
console.log('向导抠底端到端验证（白底输入 → 新算法 → 边缘诊断）\n');
console.log('文件'.padEnd(22), '白边%'.padStart(8), '半透像素'.padStart(10), 'erode'.padStart(7), '边缘亮度'.padStart(9));
for (const name of files) {
    const original = PNG.sync.read(fs.readFileSync(path.join(BACKUP, name)));
    const before = edgeStats(original);                 // 修复前成品的白边情况（基准）
    const whiteInput = onWhite(original);               // 还原用户上传的白底原图
    const stat = matteWhiteBackground(whiteInput.data, whiteInput.width, whiteInput.height);
    const after = edgeStats(whiteInput);                // 向导新算法产出
    console.log(name.padEnd(22),
        `${before.whitePct.toFixed(1)}→${after.whitePct.toFixed(1)}`.padStart(10),
        String(after.semi).padStart(10),
        (stat.radius + 'px').padStart(7),
        String(stat.edgeLum).padStart(9));
    rows.push({ name, png: whiteInput });
}

composeSheet(rows, path.join(OUT_DIR, 'marker-result.png'));
console.log('\n产出拼图:', path.join(OUT_DIR, 'marker-result.png'));
console.log('顺序:', files.join(' | '));
