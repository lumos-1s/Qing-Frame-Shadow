// 放大某张机型图的边缘做 before/after 显微镜对比。
// 用法: node tools/edge-zoom.js <文件名> <N> [输出路径]
'use strict';
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const { execSync } = require('child_process');

const name = process.argv[2] || 'sony-a7s2.png';
const N = Number(process.argv[3]) || 2;
const OUT = process.argv[4] || `.tmp/edge-zoom-${name}-n${N}.png`;

// 复用 fix-device-edge 的算法（通过临时 require 技巧：把它的函数抠出来不现实，直接内联核心）
const DIR = 'src/renderer/assets/devices';
const src = PNG.sync.read(fs.readFileSync(path.join(DIR, name)));
const W = src.width, H = src.height, SOLID = 250;
function erode(mask, radius) {
    let cur = mask;
    for (let r = 0; r < radius; r++) {
        const next = new Uint8Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const p = y * W + x; if (!cur[p]) continue;
            let ok = true;
            for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= W || ny >= H || !cur[ny * W + nx]) { ok = false; break; }
            }
            next[p] = ok ? 1 : 0;
        }
        cur = next;
    }
    return cur;
}
function fix() {
    const out = new PNG({ width: W, height: H });
    const mask = erode(Uint8Array.from({ length: W * H }, (_, i) => src.data[i*4+3] >= SOLID ? 1 : 0), N);
    let alpha = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) alpha[i] = mask[i] ? 255 : (src.data[i*4+3] > 0 && src.data[i*4+3] < SOLID ? src.data[i*4+3] : 0);
    const next = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let s = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            s += alpha[ny * W + nx]; c++;
        }
        next[y*W+x] = s / c;
    }
    out.data.set(src.data);
    for (let i = 0; i < W * H; i++) out.data[i*4+3] = Math.round(next[i]);
    return out;
}

// 裁顶部区域（机身轮廓最复杂处），放大 3 倍，合成到中灰，上下排 before/after
const cropW = Math.min(560, W), cropH = Math.min(180, H), Z = 3;
const BG = [122, 122, 122];
function zoom(png) {
    const zw = cropW * Z, zh = cropH * Z;
    const out = new PNG({ width: zw, height: zh });
    for (let i = 0; i < zw * zh; i++) { out.data[i*4]=BG[0]; out.data[i*4+1]=BG[1]; out.data[i*4+2]=BG[2]; out.data[i*4+3]=255; }
    const sx = Math.floor((W - cropW) / 2), sy = 0;
    for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
        const srcX = sx + Math.floor(x / Z), srcY = sy + Math.floor(y / Z);
        const si = (srcY * W + srcX) * 4, di = (y * zw + x) * 4;
        const a = png.data[si+3] / 255;
        for (let c = 0; c < 3; c++) out.data[di+c] = Math.round(png.data[si+c] * a + BG[c] * (1 - a));
    }
    return out;
}
const b = zoom(src), a = zoom(fix());
const sheet = new PNG({ width: b.width, height: b.height * 2 + 8 });
PNG.bitblt(b, sheet, 0, 0, b.width, b.height, 0, 0);
PNG.bitblt(a, sheet, 0, 0, a.width, a.height, 0, b.height + 8);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, PNG.sync.write(sheet));
console.log('写:', OUT, '上半=修复前 下半=修复后', `erode=${N}`);
