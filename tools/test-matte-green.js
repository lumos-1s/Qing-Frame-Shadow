// 回归：绿幕抠图核心（tools/matting-green.js）
// 用法：node tools/test-matte-green.js（纯 Node，不需要 electron）
//
// 这个文件存在的理由是两条实测过的坑：
//   ① 只用亮度泛洪 → 银机身高光与绿幕亮度重叠，边缘被咬；
//   ② 用 un-matting 反解 f=(c-(1-a)·bg)/a → a 略高估时 G 被钳到 0、R/B 被放大，
//      机身边缘整条变洋红（A6000 银色第一版底边就是紫的）。despill 只压 G，
//      数学上造不出洋红，这条断言就是守它的。
'use strict';

const green = require('./matting-green.js');

let fails = 0;
function ok(cond, label, extra) {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra == null ? '' : ' | ' + extra}`);
    if (!cond) fails++;
}

const W = 200, H = 120;
const d = new Uint8ClampedArray(W * H * 4);
const put = (x, y, r, g, b, a) => {
    const i = (y * W + x) * 4;
    d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a == null ? 255 : a;
};

// 绿幕背景
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, 40, 150, 50);

// 银色机身（中性，K≈0）
for (let y = 30; y <= 100; y++) for (let x = 40; x <= 160; x++) put(x, y, 200, 200, 198);

// 屏幕（深色部件，不能当背景）
for (let y = 45; y <= 85; y++) for (let x = 55; x <= 125; x++) put(x, y, 15, 15, 15);

// 机身内部被围住的反绿高光：K=80 ≥ coreK，但四邻都是银色，泛洪进不来
for (let y = 62; y <= 78; y++) for (let x = 142; x <= 156; x++) put(x, y, 150, 230, 160);

// 一圈 1px 抗锯齿边（真实素材的边缘就是机身/绿幕各一半）
for (let x = 40; x <= 160; x++) {
    for (const y of [29, 101]) {
        const r = 200, g = 200, b = 198;
        put(x, y, Math.round((r + 40) / 2), Math.round((g + 150) / 2), Math.round((b + 50) / 2));
    }
}
for (let y = 29; y <= 101; y++) {
    for (const x of [39, 161]) {
        put(x, y, Math.round((200 + 40) / 2), Math.round((200 + 150) / 2), Math.round((198 + 50) / 2));
    }
}

const info = green.matteGreenBackground(d, W, H);
const A = (x, y) => d[(y * W + x) * 4 + 3];
const K = (x, y) => {
    const i = (y * W + x) * 4;
    return d[i + 1] - Math.max(d[i], d[i + 2]);
};

console.log('── 背景 / 前景');
ok(A(1, 1) === 0, '四角绿幕被去掉', String(A(1, 1)));
ok(A(W - 2, H - 2) === 0, '右下角绿幕被去掉', String(A(W - 2, H - 2)));
ok(A(100, 65) === 255, '机身中心保持实心', String(A(100, 65)));
ok(A(90, 65) === 255, '屏幕（深色部件）没被误伤', String(A(90, 65)));

console.log('── 边缘');
const edge = [A(39, 65), A(161, 65), A(100, 29), A(100, 101)];
ok(edge.some((a) => a > 0 && a < 255), '边缘是软过渡，不是 1px 硬台阶', JSON.stringify(edge));
ok(edge.every((a) => a < 200), '边缘没有整块残留（alpha 都被压低）', JSON.stringify(edge));
ok(A(40, 65) === 255 && A(160, 65) === 255, '机身本体边界不被咬', `${A(40, 65)}/${A(160, 65)}`);

console.log('── 机身内部反绿高光（连通性保护）');
ok(A(149, 70) === 255, '被围住的绿块保留为实心（没被打成洞）', String(A(149, 70)));
ok(info.trappedPx >= 200, 'trappedPx 计数到了这块', String(info.trappedPx));

console.log('── 溢色修正');
let magenta = 0, stillGreen = 0;
for (let p = 0; p < W * H; p++) {
    if (d[p * 4 + 3] === 0) continue;
    const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
    if (r - g > 4 && b - g > 4) magenta++;
    if (g - Math.max(r, b) > 12) stillGreen++;
}
ok(magenta === 0, '没有任何洋红/紫边（un-matting 方案的招牌故障）', String(magenta));
ok(stillGreen === 0, '不透明区域不再留绿（K ≤ 12）', String(stillGreen));
ok(info.spillFixed > 0, 'spillFixed 有计数（说明真的在修边缘）', String(info.spillFixed));

console.log('── alpha 与 bbox 自洽');
let opaque = 0, soft = 0;
for (let p = 0; p < W * H; p++) {
    const a = d[p * 4 + 3];
    if (a === 255) opaque++;
    else if (a > 0) soft++;
}
ok(opaque > 7000 && opaque < 20000, '机身面积没有被整体削掉', String(opaque));
ok(soft > 100, '软边像素存在', String(soft));
console.log('   统计', JSON.stringify(info));

console.log('\n' + (fails ? '失败 ' + fails + ' 项' : '全部通过'));
process.exitCode = fails ? 1 : 0;
