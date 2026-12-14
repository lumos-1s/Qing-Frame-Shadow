// 把机型 PNG 合成到中灰背景并拼成一张对比图，让白边现形。
// 用法: node tools/edge-preview.js [输出路径]
'use strict';
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

const OUT = process.argv[2] || '.tmp/edge-before.png';
const DIR = 'src/renderer/assets/devices';
const files = fs.readdirSync(DIR).filter((f) => /\.png$/i.test(f)).sort();
const TARGET_W = 620;
const PAD = 14, GAP = 10, BG = [122, 122, 122];

const imgs = files.map((f) => {
    const src = PNG.sync.read(fs.readFileSync(path.join(DIR, f)));
    const scale = TARGET_W / src.width;
    const w = TARGET_W, h = Math.round(src.height * scale);
    const out = new PNG({ width: w, height: h });
    // 背景铺中灰（不透明）
    for (let i = 0; i < w * h; i++) {
        out.data[i*4] = BG[0]; out.data[i*4+1] = BG[1]; out.data[i*4+2] = BG[2]; out.data[i*4+3] = 255;
    }
    // nearest-neighbor 缩放并 alpha 混合到灰底
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx = Math.min(src.width - 1, Math.floor(x / scale));
        const sy = Math.min(src.height - 1, Math.floor(y / scale));
        const si = (sy * src.width + sx) * 4, di = (y * w + x) * 4;
        const a = src.data[si+3] / 255;
        for (let c = 0; c < 3; c++) out.data[di+c] = Math.round(src.data[si+c] * a + BG[c] * (1 - a));
    }
    return { name: f, png: out };
});

const W = TARGET_W + PAD * 2;
const H = PAD * 2 + imgs.reduce((s, im) => s + im.png.height + GAP, -GAP);
const sheet = new PNG({ width: W, height: H });
for (let i = 0; i < W * H; i++) {
    sheet.data[i*4] = 30; sheet.data[i*4+1] = 30; sheet.data[i*4+2] = 30; sheet.data[i*4+3] = 255;
}
let yCur = PAD;
for (const im of imgs) {
    PNG.bitblt(im.png, sheet, 0, 0, im.png.width, im.png.height, PAD, yCur);
    yCur += im.png.height + GAP;
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, PNG.sync.write(sheet));
console.log('写:', OUT, `${W}×${H}`);
console.log('从上到下:', imgs.map((x) => x.name).join(' | '));
