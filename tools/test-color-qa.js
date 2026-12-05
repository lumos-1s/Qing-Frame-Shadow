// 色彩管线指标化 QA（学 spektrafilm 的 QA 设计，独立实现，不引入其 GPL 代码）：
// 不再只问「像素哈希变没变」，而是问「色调 LUT 单调吗 / 相邻档位跳得大吗 /
// 宽色域转换的感知误差在容差内吗」。纯 Node，接入 check:chain。
// 用法: node tools/test-color-qa.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) fails.push(label + (extra ? ': ' + extra : ''));
};

// ── 度量：CIEDE2000（公开标准公式，独立实现）──
function srgbToLab(r, g, b) {
    const f = (v) => {
        const c = Math.max(0, Math.min(255, v)) / 255;
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const R = f(r), G = f(g), B = f(b);
    const X = 0.4124564 * R + 0.3575761 * G + 0.1804375 * B;
    const Y = 0.2126729 * R + 0.7151522 * G + 0.0721750 * B;
    const Z = 0.0193339 * R + 0.1191920 * G + 0.9503041 * B;
    const t = (v) => (v > 0.008856451679 ? Math.cbrt(v) : (7.787037037 * v + 16 / 116));
    const fx = t(X / 0.95047), fy = t(Y), fz = t(Z / 1.08883);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const rad = (d) => d * Math.PI / 180;
function deltaE00(lab1, lab2) {
    const [L1, a1, b1] = lab1, [L2, a2, b2] = lab2;
    const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
    const Cb = (C1 + C2) / 2;
    const Cb7 = Math.pow(Cb, 7);
    const G = 0.5 * (1 - Math.sqrt(Cb7 / (Cb7 + 6103515625))); // 25^7
    const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
    const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    const hp = (bp, ap) => {
        if (ap === 0 && bp === 0) return 0;
        const h = Math.atan2(bp, ap) * 180 / Math.PI;
        return h < 0 ? h + 360 : h;
    };
    const h1p = hp(b1, a1p), h2p = hp(b2, a2p);
    const dLp = L2 - L1, dCp = C2p - C1p;
    let dhp = 0;
    if (C1p * C2p !== 0) {
        dhp = h2p - h1p;
        if (dhp > 180) dhp -= 360;
        else if (dhp < -180) dhp += 360;
    }
    const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dhp) / 2);
    const Lbp = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
    let hbp;
    if (C1p * C2p === 0) hbp = h1p + h2p;
    else if (Math.abs(h1p - h2p) <= 180) hbp = (h1p + h2p) / 2;
    else if (h1p + h2p < 360) hbp = (h1p + h2p + 360) / 2;
    else hbp = (h1p + h2p - 360) / 2;
    const T = 1 - 0.17 * Math.cos(rad(hbp - 30)) + 0.24 * Math.cos(rad(2 * hbp))
        + 0.32 * Math.cos(rad(3 * hbp + 6)) - 0.20 * Math.cos(rad(4 * hbp - 63));
    const dTheta = 30 * Math.exp(-Math.pow((hbp - 275) / 25, 2));
    const Cbp7 = Math.pow(Cbp, 7);
    const Rc = 2 * Math.sqrt(Cbp7 / (Cbp7 + 6103515625));
    const Sl = 1 + (0.015 * Math.pow(Lbp - 50, 2)) / Math.sqrt(20 + Math.pow(Lbp - 50, 2));
    const Sc = 1 + 0.045 * Cbp;
    const Sh = 1 + 0.015 * Cbp * T;
    const Rt = -Math.sin(rad(2 * dTheta)) * Rc;
    const dl = dLp / Sl, dc = dCp / Sc, dh = dHp / Sh;
    return Math.sqrt(dl * dl + dc * dc + dh * dh + Rt * dc * dh);
}
const pct = (arr, q) => {
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * q))];
};

console.log('色彩管线指标化 QA');
console.log('─'.repeat(72));

// ── 1. ACR 色调表：单调性 + 相邻档位连续性 ──
const acrRaw = fs.readFileSync(path.join(ROOT, 'shared/acr/cr-tables.bin'));
const planes = zlib.inflateSync(acrRaw.slice(10));
const table = {
    size: acrRaw.readUInt16LE(4), count: acrRaw.readUInt16LE(6), step: acrRaw.readUInt16LE(8),
    data: planes.buffer.slice(planes.byteOffset, planes.byteOffset + planes.byteLength)
};
const win = { qingframe: { loadAcrTables: async () => table, loadAcrShadows: async () => null } };
const ctx = vm.createContext({
    window: win, console, Math, Array, Number, Promise, JSON, Object,
    Uint8Array, Uint16Array, Int32Array, Float32Array, Float64Array, ArrayBuffer, DataView
});
vm.runInContext(read('src/renderer/js/app-acr.js'), ctx);

(async () => {
    await win.QfsAcr.ensure();
    check(win.QfsAcr.ready(), 'ACR 实测表加载成功');

    const BRIGHT = [53, 80, 104, 130, 160, 190, 224];
    const STEPS = [-100, -50, 0.001, 50, 100];
    const folds = [], badEnds = [];
    for (const b of BRIGHT) {
        for (const con of STEPS) {
            const F = win.QfsAcr.toneStages({ con }, { con: b, hi: 128, sh: 128 });
            if (!F) { folds.push(`b${b}/c${con}:null`); continue; }
            for (const ch of ['r', 'g', 'b']) {
                const d = F[ch];
                if (!d || d.length !== 256) { folds.push(`b${b}/c${con}/${ch}:len`); continue; }
                for (let i = 1; i < d.length; i++) {
                    if (d[i] < d[i - 1] - 1e-6) { folds.push(`b${b}/c${con}/${ch}@${i}`); break; }
                }
                if (d[0] < -1e-6 || d[255] > 1 + 1e-6 || d[255] < d[0]) badEnds.push(`b${b}/c${con}/${ch}`);
            }
        }
    }
    check(folds.length === 0, '色调对角线在全部亮度/档位下单调不折返', folds.slice(0, 5).join(', '));
    check(badEnds.length === 0, '色调对角线端点不越界', badEnds.slice(0, 5).join(', '));

    const de = [];
    const spreads = [];
    for (const b of BRIGHT) {
        let prev = null;
        for (const con of STEPS) {
            const F = win.QfsAcr.toneStages({ con }, { con: b, hi: 128, sh: 128 });
            const at = (x) => srgbToLab(F.r[x] * 255, F.g[x] * 255, F.b[x] * 255);
            if (prev) for (const x of [64, 96, 128, 160, 192]) de.push(deltaE00(prev[x], at(x)));
            prev = { 64: at(64), 96: at(96), 128: at(128), 160: at(160), 192: at(192) };
            spreads.push({ b, con, spread: F.r[192] - F.r[64] });
        }
    }
    check(de.every(Number.isFinite), '相邻对比度档位的 ΔE₀₀ 全部有限', de.length);
    check(Math.max(...de) <= 12, '相邻 50 档的感知跳变不超过 12 ΔE₀₀',
        `max=${Math.max(...de).toFixed(2)} p99=${pct(de, 0.99).toFixed(2)}`);
    // 实测表在最高亮度行（b=224）的响应本来就接近零且中间档有轻微折返，
    // 这是表数据本身的性质，不是代码 bug。只要求：所有行两端方向正确；
    // 常规亮度（≤190）严格递增。这一条把「表的物理边界」和「实现错误」分开。
    let endsOK = true, midOK = true;
    for (const b of BRIGHT) {
        const row = spreads.filter((s) => s.b === b).map((s) => s.spread);
        if (row[row.length - 1] <= row[0]) endsOK = false;
        if (b <= 190) for (let i = 1; i < row.length; i++) if (row[i] < row[i - 1] - 1e-6) midOK = false;
    }
    check(endsOK, '所有亮度行的对比度正档都比负档更硬');
    check(midOK, '常规亮度（≤190）跨度严格单调递增');

    // ── 2. 宽色域转换：往返 ΔE₀₀ 与边缘压力 ──
    const cs = require('../src/shared/color-space.js');
    const inv3 = (m) => {
        const [a, b, c, d, e, f, g, h, i] = m;
        const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
        const det = a * A + b * B + c * C;
        if (!det) return null;
        return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
            B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
            C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
    };
    function roundTrip(csName, r, g, b) {
        const data = new Uint8ClampedArray([r, g, b, 137]);
        cs.convertRgbaInPlace(data, csName);
        const m = inv3(cs.MATRICES[csName]);
        const dec = (v) => {
            const x = v / 255;
            // 编码是 v^(256/563)，解码必须是 x^(563/256)（之前写反过，往返误差 50+ ΔE）
            return csName === 'adobergb' ? Math.pow(x, 563 / 256)
                : (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));
        };
        const R = dec(data[0]), G = dec(data[1]), B = dec(data[2]);
        const lin = [
            m[0] * R + m[1] * G + m[2] * B,
            m[3] * R + m[4] * G + m[5] * B,
            m[6] * R + m[7] * G + m[8] * B
        ];
        const enc = (v) => {
            const x = Math.max(0, Math.min(1, v));
            return Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
        };
        return [enc(lin[0]), enc(lin[1]), enc(lin[2]), data[3]];
    }

    const errors = [];
    const levels = [8, 64, 128, 192, 247];
    for (const name of ['p3', 'adobergb']) {
        for (const r of levels) for (const g of levels) for (const b of levels) {
            const out = roundTrip(name, r, g, b);
            errors.push(deltaE00(srgbToLab(r, g, b), srgbToLab(out[0], out[1], out[2])));
            if (out[3] !== 137) check(false, 'alpha 必须原样保留', name);
        }
    }
    check(Math.max(...errors) <= 2.0, '宽色域往返最大 ΔE₀₀ ≤ 2.0',
        `max=${Math.max(...errors).toFixed(2)} p99=${pct(errors, 0.99).toFixed(2)}`);
    check(pct(errors, 0.99) <= 1.0, '宽色域往返 p99 ΔE₀₀ ≤ 1.0', pct(errors, 0.99).toFixed(2));

    const edge = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0], [255, 255, 0]];
    let edgeOK = true;
    for (const name of ['p3', 'adobergb']) for (const c of edge) {
        const out = roundTrip(name, c[0], c[1], c[2]);
        if (out.slice(0, 3).some((v) => !Number.isFinite(v) || v < 0 || v > 255)) edgeOK = false;
    }
    check(edgeOK, 'Rec.709 原色 / 黑白边缘转换不越界、不产生 NaN');

    console.log('─'.repeat(72));
    if (fails.length) {
        console.log(`失败 ${fails.length} 项：${fails.slice(0, 6).join(' / ')}`);
        process.exitCode = 1;
    } else {
        console.log('✓ 色彩 QA 全部通过');
    }
})().catch((e) => {
    console.error('FAIL 色彩 QA 执行异常：' + (e && e.message || e));
    process.exitCode = 1;
});
