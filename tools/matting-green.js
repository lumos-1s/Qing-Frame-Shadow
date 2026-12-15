// 绿幕抠图核心 · 浏览器 / Node 共用
//
// 病根：绿幕素材没有"白底"那种亮度台阶可用做泛洪条件。绿幕背景亮度和机身
//       高光完全重叠（银顶盖 200 左右，绿幕 130-170），只靠亮度必然咬边。
//       但绿幕有一样白底没有的东西：稳定的色偏。背景 K = G - max(R,B) 稳定在
//       90-110，中性银机身 K 在 ±5，两者之间几乎是空的（过渡带只占画面 0.4%）。
//       于是色度差既是"什么是背景"的定义，也是天然的抗锯齿过渡量。
//
// 方案：K 场 → 从画布边缘做连通泛洪（保护机身内部反射绿光的小块）
//       → K 在 [edgeK, coreK] 之间 smoothstep 出 alpha（软边就来自这里）
//       → despill 把边缘溢出的绿光压回中性（G ≤ max(R,B) + spill）
//       → 边缘回流：半透明像素朝邻近实心像素的色相靠，去掉杂色块。
//
// 为什么不做 un-matting 反解 f = (c-(1-a)·bg)/a：
//   全局 bg 估不准（绿幕有暗角 45-90），a 略高估时 G 会反解成负数被钳到 0，
//   而 R/B 被放大 —— 机身边缘会冒出一条洋红线。实测这台底边整条都紫了。
//   despill 只做"G 不超过 max(R,B)+spill"，数学上不可能造出洋红，更安全。
//
// 用法：
//   浏览器：<script src="matting-green.js"></script> → window.MattingGreen
//   Node：  const { matteGreenBackground } = require('./tools/matting-green.js');
//
//   matteGreenBackground(imageData.data, W, H) 原地修改 RGBA 的 alpha（并修正溢色）。
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MattingGreen = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // K = G - max(R,B)：中性灰/银为 0 附近，绿幕为正值且很大
    function greenKeyAt(d, p) {
        const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
        return g - (r > b ? r : b);
    }

    // 背景色估计：取四条边一圈像素的中位数（绿幕有暗角，用中位数比均值稳）
    function estimateGreen(d, W, H) {
        const rs = [], gs = [], bs = [];
        const push = (p) => { rs.push(d[p * 4]); gs.push(d[p * 4 + 1]); bs.push(d[p * 4 + 2]); };
        for (let x = 0; x < W; x += 2) { push(x); push((H - 1) * W + x); }
        for (let y = 0; y < H; y += 2) { push(y * W); push(y * W + W - 1); }
        const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
        return [med(rs), med(gs), med(bs)];
    }

    /**
     * 绿幕抠图主入口：原地修改 RGBA 数据的 alpha 通道，并把边缘溢色拉回中性。
     * @param {Uint8ClampedArray|Uint8Array} d RGBA 像素数据（长度 W*H*4）
     * @param {number} W 宽
     * @param {number} H 高
     * @param {{coreK?:number, edgeK?:number, spill?:number, bleed?:boolean, edgeDesat?:number, bg?:number[]}} [opts]
     *   coreK 纯背景门槛（K ≥ coreK 直接 alpha=0）；edgeK 过渡起点；
     *   spill 允许的残余绿色差；bleed 是否做边缘回流（默认 true）；
     *   edgeDesat 边缘青带的收色强度（0 关，默认 0.9）；
     *   band 青带宽度（像素，默认 8）
     * @returns {{bg:number[], bgPx:number, softPx:number, spillFixed:number, trappedPx:number, bled:number, desated:number}}
     */
    function matteGreenBackground(d, W, H, opts) {
        opts = opts || {};
        const coreK = opts.coreK == null ? 70 : opts.coreK;
        const edgeK = opts.edgeK == null ? 26 : opts.edgeK;
        const spill = opts.spill == null ? 8 : opts.spill;
        const bleed = opts.bleed !== false;
        const bg = opts.bg || estimateGreen(d, W, H);
        const N = W * H;

        // 0) 原始 K 先存一份：despill 会改颜色，改完就算不出背景了
        const K = new Float32Array(N);
        for (let p = 0; p < N; p++) K[p] = greenKeyAt(d, p);

        // 1) 连通泛洪：从画布边缘出发，只穿过 K ≥ edgeK 的像素。
        //    机身内部被 K≈0 的实心像素围住，即使有一块反绿高光也进不去。
        const reach = new Uint8Array(N);
        const stack = new Int32Array(N);
        let sp = 0;
        const seed = (p) => { if (!reach[p] && K[p] >= edgeK) { reach[p] = 1; stack[sp++] = p; } };
        for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
        for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
        while (sp) {
            const p = stack[--sp], x = p % W, y = (p - x) / W;
            if (x > 0) { const q = p - 1; if (!reach[q] && K[q] >= edgeK) { reach[q] = 1; stack[sp++] = q; } }
            if (x < W - 1) { const q = p + 1; if (!reach[q] && K[q] >= edgeK) { reach[q] = 1; stack[sp++] = q; } }
            if (y > 0) { const q = p - W; if (!reach[q] && K[q] >= edgeK) { reach[q] = 1; stack[sp++] = q; } }
            if (y < H - 1) { const q = p + W; if (!reach[q] && K[q] >= edgeK) { reach[q] = 1; stack[sp++] = q; } }
        }

        // 2) alpha：可达像素按 K 在 [edgeK, coreK] 上 smoothstep，未可达一律实心
        const alpha = new Uint8ClampedArray(N);
        let bgPx = 0, softPx = 0, trappedPx = 0;
        for (let p = 0; p < N; p++) {
            if (!reach[p]) {
                alpha[p] = 255;
                if (K[p] >= coreK) trappedPx++; // 被机身围住的绿块，保留但计数
                continue;
            }
            const k = K[p];
            if (k >= coreK) { alpha[p] = 0; bgPx++; continue; }
            const t = (k - edgeK) / (coreK - edgeK);
            alpha[p] = Math.round(255 * (1 - t * t * (3 - 2 * t)));
            softPx++;
        }

        // 3) despill：机身高光会反射绿幕，G 比 max(R,B) 高出一截就是溢色。
        //    G 只会被往下压，不可能压到低于 max(R,B)，所以不会造出洋红/紫边。
        let spillFixed = 0;
        for (let p = 0; p < N; p++) {
            if (alpha[p] === 0 || K[p] <= 4) continue;
            const i = p * 4, r = d[i], g = d[i + 1], b = d[i + 2];
            const mx = r > b ? r : b;
            if (g > mx + spill) { d[i + 1] = mx + spill; spillFixed++; }
        }

        // 4) 边缘回流：半透明像素的原色是"机身+绿幕"的混合，直接留着会有杂色。
        //    用邻域实心像素的均值替换颜色（alpha 不动），边缘就只剩干净的机身色。
        let bled = 0;
        if (bleed) {
            const src = Uint8ClampedArray.from(d);
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                const p = y * W + x, a = alpha[p];
                if (a === 0 || a > 230) continue;
                let r = 0, g = 0, b = 0, n = 0;
                for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
                    const nx = x + dx, ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                    const q = ny * W + nx;
                    if (alpha[q] < 240) continue;
                    const j = q * 4;
                    r += src[j]; g += src[j + 1]; b += src[j + 2]; n++;
                }
                if (!n) continue;
                const i = p * 4, w = 0.75; // 留 1/4 原色，避免边缘发灰变钝
                d[i] = src[i] * (1 - w) + (r / n) * w;
                d[i + 1] = src[i + 1] * (1 - w) + (g / n) * w;
                d[i + 2] = src[i + 2] * (1 - w) + (b / n) * w;
                bled++;
            }
        }

        for (let p = 0; p < N; p++) d[p * 4 + 3] = alpha[p];

        // 5) 边缘青带：绿幕的反光不是只染 1px 描边 —— 这台在 2.2× 图上从轮廓往里 5-6px
        //    都是 (191,216,208) 这种青绿（G-R 到 32、R-B 到 -21），连边缘取色都取不到干净邻居。
        //    做法：从透明区做多源 BFS 得到"到背景的距离"，越靠外收色越狠，按亮度收——
        //    只改色相不动明暗，银色/黑色机身本来就是中性的，收完就是干净银。
        //    彩色机身（橙/蓝壳）把 edgeDesat 调 0 关掉。
        const edgeDesat = opts.edgeDesat == null ? 0.9 : opts.edgeDesat;
        const band = opts.band == null ? 8 : opts.band;
        let desated = 0;
        if (edgeDesat > 0 && band > 0) {
            const dist = new Uint8Array(N).fill(255);
            const queue = new Int32Array(N);
            let head = 0, tail = 0;
            for (let p = 0; p < N; p++) if (alpha[p] === 0) { dist[p] = 0; queue[tail++] = p; }
            while (head < tail) {
                const p = queue[head++], d0 = dist[p];
                if (d0 >= band) continue;
                const x = p % W, y = (p - x) / W;
                const push = (q) => { if (alpha[q] > 0 && dist[q] > d0 + 1) { dist[q] = d0 + 1; queue[tail++] = q; } };
                if (x > 0) push(p - 1);
                if (x < W - 1) push(p + 1);
                if (y > 0) push(p - W);
                if (y < H - 1) push(p + W);
            }
            for (let p = 0; p < N; p++) {
                const d0 = dist[p];
                if (alpha[p] === 0 || d0 > band) continue;
                const w = edgeDesat * (1 - d0 / (band + 1));
                if (w <= 0.02) continue;
                const i = p * 4;
                const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
                const k = 1 - w;
                for (let c = 0; c < 3; c++) d[i + c] = lum + (d[i + c] - lum) * k;
                desated++;
            }
        }

        return { bg, bgPx, softPx, spillFixed, trappedPx, bled, desated };
    }

    return { matteGreenBackground, estimateGreen, greenKeyAt };
});
