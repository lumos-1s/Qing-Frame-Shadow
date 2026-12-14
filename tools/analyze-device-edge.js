// 机型素材白边诊断：统计 alpha 分布、边缘不透明像素颜色、白边宽度。
// 用法: node tools/analyze-device-edge.js [file.png ...]
'use strict';
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

const files = process.argv.slice(2).length ? process.argv.slice(2)
    : fs.readdirSync('src/renderer/assets/devices').filter((f) => /\.png$/i.test(f))
        .map((f) => path.join('src/renderer/assets/devices', f));

for (const file of files) {
    const png = PNG.sync.read(fs.readFileSync(file));
    const { width: W, height: H, data: d } = png;
    const A = (x, y) => d[(y * W + x) * 4 + 3];
    const RGB = (x, y) => [d[(y * W + x) * 4], d[(y * W + x) * 4 + 1], d[(y * W + x) * 4 + 2]];
    const lum = (r, g, b) => r * .299 + g * .587 + b * .114;

    // alpha 分布
    let a0 = 0, aMid = 0, a255 = 0;
    for (let i = 3; i < d.length; i += 4) {
        const a = d[i];
        if (a === 0) a0++;
        else if (a === 255) a255++;
        else aMid++;
    }
    const total = W * H;

    // 找不透明像素的 bbox（主体）
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (A(x, y) > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }

    // 沿主体外轮廓向内采样：找"紧贴透明区的不透明像素"，统计其亮度。
    // 如果这些边缘不透明像素普遍偏白（亮度>200），就是白边残留。
    let edgeCount = 0, edgeBright = 0, edgeLumSum = 0, edgeSamples = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        if (A(x, y) < 250) continue;
        // 四邻中有一个是透明或半透明 → 这是边缘不透明像素
        let isEdge = false;
        for (const [nx, ny] of [[x-1,y],[x+1,y],[x,y-1],[x,y+1]]) {
            if (nx < 0 || ny < 0 || nx >= W || ny >= H || A(nx, ny) < 250) { isEdge = true; break; }
        }
        if (!isEdge) continue;
        const [r, g, b] = RGB(x, y);
        const l = lum(r, g, b);
        edgeCount++;
        edgeLumSum += l;
        if (l > 200) edgeBright++;
        if (edgeSamples.length < 12) edgeSamples.push(`${r},${g},${b}(L${Math.round(l)})`);
    }

    // 统计半透明像素的颜色（预乘alpha污染检测：半透明像素RGB偏白=污染）
    let semiCount = 0, semiBright = 0, semiSamples = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const a = A(x, y);
        if (a === 0 || a === 255) continue;
        const [r, g, b] = RGB(x, y);
        const l = lum(r, g, b);
        semiCount++;
        if (l > 200) semiBright++;
        if (semiSamples.length < 8) semiSamples.push(`a${a}:${r},${g},${b}(L${Math.round(l)})`);
    }

    console.log('\n' + '='.repeat(78));
    console.log(path.basename(file), `${W}×${H}`);
    console.log('='.repeat(78));
    console.log(`alpha: 透明 ${(a0/total*100).toFixed(1)}% | 半透明 ${(aMid/total*100).toFixed(2)}% (${aMid}px) | 不透明 ${(a255/total*100).toFixed(1)}%`);
    console.log(`主体 bbox: (${x0},${y0})-(${x1},${y1})`);
    console.log(`边缘不透明像素: ${edgeCount} 个, 平均亮度 ${edgeCount?(edgeLumSum/edgeCount).toFixed(0):'-'}, 偏白(>200) ${edgeCount?(edgeBright/edgeCount*100).toFixed(1)+'%':'-'}`);
    console.log(`  样本: ${edgeSamples.join(' ')}`);
    console.log(`半透明像素: ${semiCount} 个, 偏白(>200) ${semiCount?(semiBright/semiCount*100).toFixed(1)+'%':'-'}`);
    console.log(`  样本: ${semiSamples.join(' ') || '(无半透明像素——硬阈值抠图特征)'}`);
}
