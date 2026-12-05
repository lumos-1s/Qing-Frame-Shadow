'use strict';
/* 主题色板生成：给一个主色，生成同色深浅 / 邻近 / 柔和互补 / 对比色组。
 * 输出直接写入 grade.samples（点颜色槽位），烘焙引擎 QfsMix 会据此重新着色，
 * 实现「选一个主色，所有用到这组配色的图层一起变」。
 * 纯计算、无 DOM、无全局 App 依赖，可单独测试。 */
(function () {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const wrapHue = (h) => ((h % 360) + 360) % 360;
    const round = (v, n) => Math.round(v * n) / n;

    const SCHEMES = [
        { k: 'tones', label: '同色深浅' },
        { k: 'analog', label: '邻近色' },
        { k: 'complement', label: '柔和互补' },
        { k: 'contrast', label: '对比色' }
    ];

    // 输入 { hue:0..360, sat:0..1, light:0..1 }，输出 samples 数组（最多 6 个）
    function makePalette(base, scheme, range) {
        const h0 = wrapHue(Number(base && base.hue) || 0);
        const s0 = clamp(Number(base && base.sat) || 0, 0, 1);
        const l0 = clamp(Number(base && base.light) || 0, 0.35, 0.85);
        const rg = clamp(Number(range) || 30, 5, 100);
        const out = [];
        const push = (h, s, l) => out.push({
            hue: round(wrapHue(h), 1),
            sat: round(clamp(s, 0.05, 1), 1000),
            light: round(clamp(l, 0.08, 0.96), 1000),
            range: rg, dh: 0, ds: 0, dl: 0, dv: 0
        });
        if (scheme === 'analog') {
            [-2, -1, 0, 1, 2].forEach((i) => push(h0 + i * rg * 0.5, s0, l0 + i * 0.03));
        } else if (scheme === 'complement') {
            push(h0, s0, l0);
            push(h0 + 180, s0 * 0.78, clamp(l0 + 0.06, 0, 1));
            push(h0 + 150, s0 * 0.6, clamp(l0 + 0.14, 0, 1));
            push(h0 + 210, s0 * 0.6, clamp(l0 - 0.08, 0, 1));
        } else if (scheme === 'contrast') {
            push(h0, s0, clamp(l0 - 0.18, 0, 1));
            push(h0, s0 * 0.9, l0);
            push(h0, s0, clamp(l0 + 0.18, 0, 1));
            push(h0 + 180, clamp(s0 * 0.9, 0.4, 1), clamp(l0 - 0.12, 0, 1));
        } else { // tones：同色深浅，光影印记最常见的「基础深浅」
            push(h0, s0 * 0.75, clamp(l0 - 0.22, 0, 1));
            push(h0, s0 * 0.9, clamp(l0 - 0.11, 0, 1));
            push(h0, s0, l0);
            push(h0, s0 * 0.9, clamp(l0 + 0.11, 0, 1));
            push(h0, s0 * 0.75, clamp(l0 + 0.22, 0, 1));
        }
        return out.slice(0, 6);
    }

    // HSL → 可展示的 CSS 颜色，供色板圆点用
    function hslCss(s) {
        return 'hsl(' + Math.round(s.hue) + ' ' + Math.round((s.sat || 0) * 100) + '% '
            + Math.round((s.light || 0) * 100) + '%)';
    }

    window.QfsPalette = { SCHEMES, makePalette, hslCss };
})();
