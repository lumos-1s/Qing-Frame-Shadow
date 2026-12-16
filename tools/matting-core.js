// 白底抠图核心 · 浏览器 / Node 共用
//
// 病根：旧的硬阈值 flood fill（亮度容差 14）只吃掉纯白背景，机身边缘那圈
//       抗锯齿过渡像素（亮度 220-240）逃过阈值被留成 alpha=255，
//       合成到深色卡纸上就现白边。
//
// 方案：连通性 flood fill 定背景（保护白色机身内部不被全局阈值误抠）
//       → 自适应 erode 砍掉边缘白边过渡带（2px 起，顽固机型 3-4px）
//       → 羽化恢复平滑软边缘。
//
// 用法：
//   浏览器：<script src="matting-core.js"></script> → window.MattingCore
//   Node：  const { matteWhiteBackground } = require('./tools/matting-core.js');
//
//   matteWhiteBackground(imageData.data, W, H) 原地修改 RGBA 的 alpha 通道。
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MattingCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const TARGET_EDGE_LUM = 110; // 边缘亮度低于此值视为白边已切净

    function lumAt(d, p) {
        return d[p * 4] * .299 + d[p * 4 + 1] * .587 + d[p * 4 + 2] * .114;
    }

    // 四边连通 flood fill：只吃与图像边缘连通、且亮度接近参考色（左上角）的像素。
    // 连通性是关键——白色机身内部不与边缘连通，所以不会被误抠成背景。
    //
    // stepMax（可选）：每步跨越亮度台阶的上限。传 Infinity（默认）即退回原行为。
    // maxChroma（可选）：可被当作背景的像素最大色度（max-min 通道差）。银色/白色机身
    //   受环境光影响总带一点暖调（A6100 机身 4-8），而白底背景是中性灰（0-3）。
    //   亮度上两者完全重叠（背景 238-255、机身高光边 220-250），只靠亮度泛洪会顺着
    //   机身亮边钻进去咬掉一片；限住色度就等于给"白底"下了一个更严格的定义。
    //   传 Infinity（默认）即退回原行为。
    function backgroundMask(d, W, H, tolerance, stepMax, maxChroma) {
        const bg = new Uint8Array(W * H), stack = [];
        const ref = lumAt(d, 0);
        const maxStep = stepMax == null ? Infinity : stepMax;
        const chromaCap = maxChroma == null ? Infinity : maxChroma;
        const chromaAt = (p) => {
            const r = d[p * 4], g = d[p * 4 + 1], b = d[p * 4 + 2];
            return Math.max(r, g, b) - Math.min(r, g, b);
        };
        const seed = (x, y) => {
            const p = y * W + x;
            if (!bg[p] && Math.abs(lumAt(d, p) - ref) <= tolerance && chromaAt(p) <= chromaCap) { bg[p] = 1; stack.push(p); }
        };
        const grow = (from, to) => {
            if (bg[to] || Math.abs(lumAt(d, to) - ref) > tolerance) return;
            if (Math.abs(lumAt(d, to) - lumAt(d, from)) > maxStep) return;
            if (chromaAt(to) > chromaCap) return;
            bg[to] = 1; stack.push(to);
        };
        for (let x = 0; x < W; x++) { seed(x, 0); seed(x, H - 1); }
        for (let y = 0; y < H; y++) { seed(0, y); seed(W - 1, y); }
        while (stack.length) {
            const p = stack.pop(), x = p % W, y = (p - x) / W;
            if (x > 0) grow(p, p - 1);
            if (x < W - 1) grow(p, p + 1);
            if (y > 0) grow(p, p - W);
            if (y < H - 1) grow(p, p + W);
        }
        return bg;
    }

    // 对二值 mask 做 radius 次 3x3 方形结构元腐蚀
    function erodeMask(mask, W, H, radius) {
        let cur = mask;
        for (let r = 0; r < radius; r++) {
            const next = new Uint8Array(W * H);
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                const p = y * W + x;
                if (!cur[p]) continue;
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

    // mask 边界不透明像素的平均亮度（白边会拉高它）
    function edgeLuminance(d, mask, W, H) {
        let sum = 0, n = 0;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const p = y * W + x;
            if (!mask[p]) continue;
            const edge = x === 0 || y === 0 || x === W - 1 || y === H - 1 ||
                !mask[p - 1] || !mask[p + 1] || !mask[p - W] || !mask[p + W];
            if (edge) { sum += lumAt(d, p); n++; }
        }
        return n ? sum / n : 0;
    }

    // 自适应收缩深度：边缘亮度压到 TARGET_EDGE_LUM 以下即认为白边切净。
    // 至少 2px；A7S II 那种顽固白边自动多吃到 3-4px。
    function autoRadius(d, mask, W, H) {
        for (let n = 2; n <= 4; n++) {
            if (edgeLuminance(d, erodeMask(mask, W, H, n), W, H) < TARGET_EDGE_LUM) return n;
        }
        return 4;
    }

    // 3x3 box blur 柔化 alpha 边界
    function feather(alpha, W, H) {
        const next = new Float32Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            let s = 0, c = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                s += alpha[ny * W + nx]; c++;
            }
            next[y * W + x] = s / c;
        }
        return next;
    }

    /**
     * 白底抠图主入口：原地修改 RGBA 数据的 alpha 通道。
     * @param {Uint8ClampedArray|Uint8Array} d RGBA 像素数据（长度 W*H*4）
     * @param {number} W 宽
     * @param {number} H 高
     * @param {{tolerance?:number, featherPasses?:number, stepMax?:number, maxChroma?:number}} [opts] 可选参数
     * @returns {{radius:number, removed:number, edgeLum:number, feathered:number}} 统计信息
     */
    function matteWhiteBackground(d, W, H, opts) {
        opts = opts || {};
        const tolerance = opts.tolerance == null ? 14 : opts.tolerance;
        const featherPasses = opts.featherPasses == null ? 1 : opts.featherPasses;

        // 1) 连通性背景
        const bg = backgroundMask(d, W, H, tolerance, opts.stepMax, opts.maxChroma);

        // 2) 机身实心 mask（原本就透明的像素不算机身）
        const mask = new Uint8Array(W * H);
        for (let i = 0; i < W * H; i++) mask[i] = (!bg[i] && d[i * 4 + 3] > 8) ? 1 : 0;

        // 3) 自适应收缩，砍掉白边过渡带
        const radius = autoRadius(d, mask, W, H);
        const solid = erodeMask(mask, W, H, radius);

        // 4) 组装 alpha：实心 255 / 原半透明保留 / 背景 0
        let alpha = new Float32Array(W * H);
        for (let i = 0; i < W * H; i++) {
            const a = d[i * 4 + 3];
            alpha[i] = solid[i] ? 255 : (!bg[i] && a > 0 ? a : 0);
        }

        // 5) 羽化软边缘；背景区强制回 0，避免 bbox 外扩污染屏幕槽坐标
        for (let k = 0; k < featherPasses; k++) alpha = feather(alpha, W, H);
        let removed = 0, feathered = 0;
        for (let i = 0; i < W * H; i++) {
            if (bg[i]) alpha[i] = 0; else if (alpha[i] > 0 && alpha[i] < 250) feathered++;
            d[i * 4 + 3] = Math.round(alpha[i]);
            if (bg[i]) removed++;
        }

        return { radius, removed, feathered, edgeLum: Math.round(edgeLuminance(d, solid, W, H)) };
    }

    /**
     * 裁掉暗色机身底缘下方的浅色/投影残影（白底商品图的接触影）：原地修改 alpha。
     *
     * 做法：从每列底部向上找连续 3 个暗像素行作为机身底缘；取所有列检测值的全局中位数
     * 作基准底缘 baseY（机身底缘应是一条平缓横线，个别列被阴影/噪点拉低时统一裁到基准），
     * 每列裁到 min(本列底缘, baseY) 以下全部清零（圆角列本列底缘更高，保持弧形）。
     *
     * 仅适用于底缘为暗色的黑色机身；白色/银色机身底缘不是暗像素，暗边覆盖率低，
     * 返回 skipped 而不动 alpha。opts.noMutate=true 时只算裁切线不写回。
     * @returns {{baseY:number, coverage:number, validCols:number, opaqueCols:number,
     *            colCut:Int32Array, removed:number, skipped:string|null}}
     */
    function trimBottom(d, W, H, opts) {
        opts = opts || {};
        const DARK = opts.dark == null ? 65 : opts.dark;
        const minCoverage = opts.minCoverage == null ? 0.5 : opts.minCoverage;
        const isOpaque = (p) => d[p * 4 + 3] > 8;
        const isDark = (p) => isOpaque(p) && lumAt(d, p) < DARK;
        const rawEdge = new Int32Array(W).fill(-1);
        let opaqueCols = 0;
        for (let x = 0; x < W; x++) {
            let bottom = -1;
            for (let y = H - 1; y >= 0; y--) if (isOpaque(y * W + x)) { bottom = y; break; }
            if (bottom < 0) continue;
            opaqueCols++;
            for (let y = Math.min(bottom, H - 3); y >= 2; y--) {
                const p = y * W + x;
                if (isDark(p) && isDark(p - W) && isDark(p - 2 * W)) { rawEdge[x] = y; break; }
            }
        }
        const valid = [];
        for (let x = 0; x < W; x++) if (rawEdge[x] >= 0) valid.push(rawEdge[x]);
        valid.sort((a, b) => a - b);
        const baseY = valid.length ? valid[valid.length >> 1] : -1;
        const coverage = opaqueCols ? valid.length / opaqueCols : 0;
        const colCut = new Int32Array(W).fill(-1);
        let removed = 0, skipped = null;
        if (baseY < 0) skipped = 'no-dark-edge';
        else if (coverage < minCoverage) skipped = 'dark-edge-coverage ' + coverage.toFixed(2);
        for (let x = 0; x < W && !skipped; x++) {
            const cut = Math.min(rawEdge[x] >= 0 ? rawEdge[x] : baseY, baseY);
            if (cut < 0) continue;
            colCut[x] = cut;
            if (opts.noMutate) continue;
            for (let y = cut + 1; y < H; y++) {
                const p = (y * W + x) * 4;
                if (d[p + 3] !== 0) { d[p + 3] = 0; removed++; }
            }
        }
        return { baseY, coverage, validCols: valid.length, opaqueCols, colCut, removed, skipped };
    }

    /**
     * 按「圆角矩形底帽」裁掉机身底部阴影：适合直边机身 + 底部接触投影向两侧外溢的素材
     * （如 Insta360 Luna 这类 Vlog 机身）。trimBottom 只能裁暗色底缘以下的列，
     * 遇到机身底缘本身被投影包裹/白色机身时不可靠，需手动给出底帽几何：
     *   straightY 直边结束行（此上方原样保留），xL/xR 该行机身左右边界，
     *   bottomY 机身底缘最低行；圆角半径 R = bottomY - straightY。
     * 只清 straightY 以下的蒙版外像素；原地修改 alpha。
     * @returns {{removed:number, radius:number}}
     */
    function trimBottomCap(d, W, H, opt) {
        const xL = opt.xL, xR = opt.xR, straightY = opt.straightY, bottomY = opt.bottomY;
        const R = bottomY - straightY;
        if (!(R > 0) || !(xR - xL > 2 * R)) throw new Error('trimBottomCap 参数不合法');
        let removed = 0;
        for (let y = straightY + 1; y < H; y++) {
            for (let x = 0; x < W; x++) {
                let inside = false;
                if (y <= bottomY && x >= xL && x <= xR) {
                    if (x < xL + R) {
                        const dx = x - (xL + R), dy = y - straightY;
                        inside = dx * dx + dy * dy <= R * R;
                    } else if (x > xR - R) {
                        const dx = x - (xR - R), dy = y - straightY;
                        inside = dx * dx + dy * dy <= R * R;
                    } else inside = true;
                }
                if (inside) continue;
                const p = (y * W + x) * 4 + 3;
                if (d[p] !== 0) { d[p] = 0; removed++; }
            }
        }
        return { removed, radius: R };
    }

    return { matteWhiteBackground, trimBottom, trimBottomCap, backgroundMask, erodeMask, edgeLuminance, feather };
});
