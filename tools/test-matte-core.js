// 白底抠图 · 核心回归（纯 Node，不启 Electron）
//
// 病根（A6100 实物素材上撞到的）：银色/白色机身靠光那一侧会有一圈**近乎纯白的高光边**
// （实测亮度 220-250，而白底 238-255），两者在亮度上完全重叠；只按亮度做泛洪，
// 洪水就顺着这条 1-2px 的亮脊钻进机身，把轮廓咬出一片 20-45px 的缺口。
// 合成到深色卡纸/上下拼背景上一眼就能看见，在白底上却完全看不出来（所以早期自检全绿）。
//
// 判据：白底是中性灰（chroma = max-min 通道差 ≈ 0-3），机身受环境光总带一点暖调（4-8）。
// matteWhiteBackground 的 maxChroma 参数就是把"白底"的定义从「够亮」收紧到「够亮且中性」。
//
// 这里用合成图跑真实实现，断言：
//   ① 不传 maxChroma 时确实会被咬出缺口 —— 证明用例抓得住这个 bug（防空跑）；
//   ② 传 maxChroma 后机身完整、背景依旧清干净；
//   ③ maxChroma 不能把真正的白底判成机身（四角必须 alpha=0）。
'use strict';
const { matteWhiteBackground, trimBottom, trimBottomCap } = require('./matting-core.js');

const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'PASS  ' : 'FAIL  ') + label + (extra == null ? '' : '   ' + extra));
    if (!ok) fails.push(label);
};

// 合成一张「白底 + 银色机身」：底子 250 中性灰；机身 232-244 带暖调；
// 左侧一条 3px 的高光亮边 246/chroma 4，与底子几乎同亮 —— 这就是会漏洪水的亮脊。
function makeSilver(W = 420, H = 300) {
    const d = new Uint8ClampedArray(W * H * 4);
    const put = (x, y, r, g, b) => {
        const i = (y * W + x) * 4;
        d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
    };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        // 底子：250 附近轻微渐变（模拟商品图的光照不均）
        const v = 249 + ((x * 3 + y * 2) % 3);
        put(x, y, v, v, v - 1);
    }
    const bx0 = 90, bx1 = 330, by0 = 70, by1 = 230;
    for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
        const edge = x < bx0 + 3;                   // 左侧高光亮边
        if (edge) put(x, y, 246, 245, 242);         // 亮 + 微暖：亮度落在底子容差里
        else if (x < bx0 + 8) put(x, y, 236, 234, 230);
        else put(x, y, 233, 231, 227);              // 机身面：亮但带暖调
    }
    // 屏幕：极暗，绝不能被动
    for (let y = by0 + 25; y <= by1 - 25; y++) for (let x = bx0 + 55; x <= bx1 - 55; x++) put(x, y, 30, 32, 33);
    return { d, W, H, box: { bx0, bx1, by0, by1 } };
}

function alphaRun(px, y, x0, x1) {
    let holes = 0;
    for (let x = x0; x <= x1; x++) if (px.d[(y * px.W + x) * 4 + 3] <= 8) holes++;
    return holes;
}

function run(opts) {
    const px = makeSilver();
    const before = Buffer.from(px.d);
    matteWhiteBackground(px.d, px.W, px.H, opts);
    const { bx0, bx1, by0, by1 } = px.box;
    const midY = Math.round((by0 + by1) / 2);
    const A = (x, y) => px.d[(y * px.W + x) * 4 + 3];
    return {
        px,
        before,
        // 高光亮边那一列（bx0..bx0+2）在若干行上是否还在
        rim: A(bx0 + 1, midY),
        rimHoles: alphaRun(px, midY, bx0, bx1),
        bodyFace: A(bx0 + 30, midY),
        screen: A(Math.round((bx0 + bx1) / 2), midY),
        corner: [A(2, 2), A(px.W - 3, 2), A(2, px.H - 3), A(px.W - 3, px.H - 3)],
        // 被清掉的像素里有多少原本是机身（亮且有彩）
        bodyEaten: (() => {
            let n = 0;
            for (let i = 0; i < px.W * px.H; i++) {
                if (before[i * 4 + 3] > 8 && px.d[i * 4 + 3] <= 8) {
                    const r = before[i * 4], g = before[i * 4 + 1], b = before[i * 4 + 2];
                    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
                    if (chroma >= 4 && r > 225) n++;
                }
            }
            return n;
        })()
    };
}

// ① 旧行为（不传 maxChroma）：亮脊被当背景，机身被咬出缺口
const old = run({ tolerance: 18 });
check(old.rimHoles > 0 || old.rim < 128,
    '① 复现：不卡色度时，银色高光边会被当成白底啃掉',
    `rim=${old.rim} 该行透明像素=${old.rimHoles} 被吃机身=${old.bodyEaten}`);

// ② 卡色度：机身轮廓完整、背景照样清干净
const fixed = run({ tolerance: 18, maxChroma: 3 });
check(fixed.rim >= 128, '② 卡色度后，最靠外的 1px 高光亮边仍在', `alpha=${fixed.rim}`);
check(fixed.rimHoles === 0, '② 机身扫描线上没有透明缺口', `holes=${fixed.rimHoles}`);
check(fixed.bodyFace === 255, '② 机身正面完整', `alpha=${fixed.bodyFace}`);
check(fixed.screen === 255, '② 屏幕（深色部件）没被误伤', `alpha=${fixed.screen}`);
check(fixed.corner.every((a) => a === 0), '② 四角白底依旧是背景（alpha=0）', fixed.corner.join(','));
check(fixed.bodyEaten < old.bodyEaten, '② 被吃掉的机身边缘像素显著减少',
    `${old.bodyEaten} → ${fixed.bodyEaten}`);

// ③ 默认参数（不传选项）行为不变：老调用点不受影响
const plain = run();
check(plain.corner.every((a) => a === 0), '③ 默认参数下背景照常去掉（老调用点零影响）', plain.corner.join(','));
check(plain.bodyFace === 255, '③ 默认参数下机身正面完整', `alpha=${plain.bodyFace}`);

// ④ trimBottom：裁掉暗色机身底缘下方的浅色接触影；白/银机身自动跳过
(function () {
    const W = 200, H = 120;
    const mk = (bodyLum) => {
        const d = new Uint8ClampedArray(W * H * 4);
        const put = (x, y, lum) => { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = lum; d[i + 3] = 255; };
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const inBody = x >= 20 && x < W - 20 && y >= 30 && y < 90;
            const inCorner = (x < 26 || x >= W - 26) && y >= 30 && y < 84; // 圆角列底缘更高
            if (inBody || inCorner) put(x, y, bodyLum);
        }
        // 机身下方 8px 浅色接触影（圆角列也从各自底缘往下延伸）
        for (let x = 20; x < W - 20; x++) {
            const edge = (x < 26 || x >= W - 26) ? 84 : 90;
            for (let y = edge; y < edge + 8; y++) put(x, y, 190);
        }
        return d;
    };
    const A = (d, x, y) => d[(y * W + x) * 4 + 3];

    const dark = mk(25);
    const r1 = trimBottom(dark, W, H);
    check(!r1.skipped && r1.baseY >= 86 && r1.baseY <= 90, '④ 黑色机身识别到底缘 baseY', r1.baseY + ' cov=' + r1.coverage.toFixed(2));
    check(A(dark, 100, 88) === 255 && A(dark, 100, 91) === 0, '④ 机身保留、下方浅色接触影清零',
        `y88=${A(dark, 100, 88)} y91=${A(dark, 100, 91)}`);
    check(A(dark, 22, 83) === 255 && A(dark, 22, 85) === 0, '④ 圆角列按本列底缘裁，不吃圆角机身',
        `y83=${A(dark, 22, 83)} y85=${A(dark, 22, 85)}`);
    const r2 = trimBottom(dark, W, H);
    check(r2.removed === 0, '④ 重复执行幂等', 'removed=' + r2.removed);

    const white = mk(235);
    const rw = trimBottom(white, W, H);
    check(!!rw.skipped && rw.removed === 0 && A(white, 100, 95) === 255, '④ 白/银机身暗边覆盖率不足，自动跳过不动 alpha',
        String(rw.skipped));
})();

// ⑤ trimBottomCap：圆角矩形底帽裁掉整块底部投影（含机身两侧外溢的阴影翼）
(function () {
    const W = 120, H = 90, cap = { straightY: 50, xL: 30, xR: 90, bottomY: 64 };
    const d = new Uint8ClampedArray(W * H * 4);
    const R = cap.bottomY - cap.straightY;
    const setA = (x, y, a, lum) => { const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = lum == null ? 200 : lum; d[i + 3] = a; };
    // 机身主体：直边 + 圆角底帽
    for (let y = 0; y <= cap.bottomY; y++) for (let x = 0; x < W; x++) {
        let inside = x >= cap.xL && x <= cap.xR;
        if (inside && y > cap.straightY) {
            if (x < cap.xL + R) { const dx = x - (cap.xL + R), dy = y - cap.straightY; inside = dx * dx + dy * dy <= R * R; }
            else if (x > cap.xR - R) { const dx = x - (cap.xR - R), dy = y - cap.straightY; inside = dx * dx + dy * dy <= R * R; }
        }
        if (inside) setA(x, y, 255, 180);
    }
    // 机身外溢阴影翼 + 机身下方投影（都在 straightY 以下）
    const shadow = [];
    for (const [x, y] of [[10, 52], [18, 58], [105, 55], [112, 60], [60, 66], [60, 70], [34, 62]]) {
        setA(x, y, 255, 120); shadow.push([x, y]);
    }
    setA(22, 40, 255, 120); // straightY 以上的像素不应被底帽清理碰到
    const caps = trimBottomCap(d, W, H, cap);
    check(caps.radius === R && caps.removed === shadow.length, '⑤ 只清 straightY 以下的投影像素', 'R=' + caps.radius + ' removed=' + caps.removed);
    check(shadow.every(([x, y]) => d[(y * W + x) * 4 + 3] === 0), '⑤ 两侧外溢阴影翼与机身下方投影都清掉');
    check(d[(30 * W + 50) * 4 + 3] === 255 && d[(52 * W + 35) * 4 + 3] === 255 && d[(64 * W + 60) * 4 + 3] === 255,
        '⑤ 直边与圆角底帽机身完整保留', `y52x35=${d[(52 * W + 35) * 4 + 3]} y64x60=${d[(64 * W + 60) * 4 + 3]}`);
    check(d[(40 * W + 22) * 4 + 3] === 255, '⑤ straightY 以上的像素不受底帽影响');
})();

console.log(fails.length ? `\n共 ${fails.length} 项失败` : '\n全部通过');
process.exit(fails.length ? 1 : 0);
