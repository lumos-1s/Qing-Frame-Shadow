// 机型一键入库：解码 → 抠白底 → 定 bbox → 挖屏幕洞 → 生成模板 → 2× 高清 → 缩略图 → 真管线预览 → 三端同步。
//
// 用法：
//   npm run device:ingest -- "<图片>" "<品牌 型号>" --hole x0,y0,x1,y1 [选项]
//
// 示例：
//   npm run device:ingest -- "D:/DouBao DownLoad/豆包 (2).png" "Nikon Z5II" --hole 327,701,984,1135
//
// 选项：
//   --id <id>            条目 id（默认由品牌+型号生成，如 nikon-z5ii）
//   --title <名称>       卡片标题（默认「品牌 型号」）
//   --brand <品牌>       覆盖品牌（默认从名字首词推断）
//   --category <分类>    覆盖分类（默认按型号启发式推断）
//   --color <颜色>       black/white/silver（默认 black）
//   --aliases <a,b,c>    追加 EXIF 别名
//   --tol <n>            抠白底容差（默认 26）
//   --chroma <n>         色度门（默认 12；银色机身可调大）
//   --white-lum <n>      白边清理亮度阈值（默认 160，0 关闭）
//   --trim-bottom        清掉暗色机身底缘下方的浅色/投影残影（需机身底缘为暗像素，白色/银色机身勿用）
//   --alpha <png>        复用已算好的 alpha 蒙版（与原图同尺寸，白=保留）；跳过自动抠底与白边清理
//   --probe              只量图：打印尺寸/背景/梯度峰，不写任何文件
//   --replace            原地重做：沿用现有条目的品牌/型号/分类/别名/分组，只换素材与槽位
//   --no-render          跳过真管线卡片预览（缩略图仍生成）
//   --no-sync            跳过三端资源同步
//
// 屏幕洞坐标指**原图**像素（不是抠图后的 bbox）。先用 --probe + 放大图定准内玻璃再入库。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const { PNG } = require('pngjs');

const ROOT = path.join(__dirname, '..');
const DEV = path.join(ROOT, 'src', 'renderer', 'assets', 'devices');
const TMP = path.join(ROOT, '.tmp');
const matting = require(path.join(ROOT, 'tools', 'matting-core.js'));
const layouts = require(path.join(ROOT, 'src', 'shared', 'device-layouts.js'));

const BRANDS = {
    nikon: 'NIKON', sony: 'SONY', canon: 'CANON', ricoh: 'RICOH', panasonic: 'PANASONIC',
    lumix: 'PANASONIC', leica: 'LEICA', fuji: 'FUJIFILM', fujifilm: 'FUJIFILM',
    dji: 'DJI', hasselblad: 'HASSELBLAD', sigma: 'SIGMA', olympus: 'OM SYSTEM', om: 'OM SYSTEM'
};
const r4 = (v) => Math.round(Number(v) * 10000) / 10000;

function usage(msg) {
    if (msg) console.error('错误: ' + msg);
    console.error(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 22).join('\n').replace(/^\/\/ ?/gm, ''));
    process.exit(msg ? 2 : 0);
}

function parseArgs(argv) {
    const o = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) { o._.push(a); continue; }
        const key = a.slice(2);
        if (key === 'probe' || key === 'no-render' || key === 'no-sync' || key === 'replace' || key === 'trim-bottom') { o[key] = true; continue; }
        if (i + 1 >= argv.length) usage('缺少参数值: ' + a);
        o[key] = argv[++i];
    }
    return o;
}

function normBrand(value) {
    const s = String(value || '').trim();
    return BRANDS[s.toLowerCase()] || s;
}
function inferBrand(name) {
    const first = String(name).trim().split(/\s+/)[0].toLowerCase();
    return BRANDS[first] || String(name).trim().split(/\s+/)[0].toUpperCase();
}
function inferCategory(brand, model) {
    const s = (brand + ' ' + model).toUpperCase().replace(/\s+/g, '');
    // APS-C 先判：全画幅的 R[3568] 会截胡 R50（R5+0）、R10 这类残幅机
    if (/A6\d{3}|Z50(?![0-9])|Z30|GR\d|R50|R10(?![0-9])|R100|X[TEH]\d|EOSM|D[357]\d{3}/.test(s)) return 'APS-C';
    if (/A7|A9|Z[56789]|S1|S5|R[3568](?![0-9])|D750|D8\d{2}|5D|6D|A7S|A7R/.test(s)) return '全画幅';
    if (/GH[0-9]|G[0-9]|E-M|OM-/.test(s)) return 'M4/3';
    return '其他';
}
function slug(brand, model) {
    const en = (brand + '-' + model).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return en || 'custom-' + Date.now();
}
function arrayUnique(arr) {
    const seen = new Set(), out = [];
    for (const v of arr) { const s = String(v || '').trim(); if (s && !seen.has(s)) { seen.add(s); out.push(s); } }
    return out;
}
function autoAliases(brand, model, extra) {
    const out = new Set();
    const compact = model.replace(/\s+/g, '');
    out.add(model); out.add(compact); out.add(brand + ' ' + model); out.add(brand + ' ' + compact);
    const m = model.match(/^([A-Za-z]+\s*\d+[A-Za-z]?)\s*(II|III|IV)$/i);
    if (m) {
        const base = m[1].replace(/\s+/g, '');
        const n = { II: '2', III: '3', IV: '4' }[m[2].toUpperCase()];
        out.add(base + m[2]); out.add(base.replace(/II$/, '') + '_' + n);
        out.add(brand + ' ' + base + '_' + n); out.add(base + n);
    }
    for (const a of (extra || '').split(',').map((s) => s.trim()).filter(Boolean)) out.add(a);
    return [...out].slice(0, 16);
}

function electron(mode, ...args) {
    const r = spawnSync(process.execPath, [
        path.join(__dirname, 'run-electron.js'), path.join(__dirname, 'device-ingest-electron.js')
    ], {
        cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, DEVICE_INGEST_ARGS: JSON.stringify([mode, ...args]) }
    });
    if (r.stdout) process.stdout.write(String(r.stdout).replace(/GPUPersistentCache|disk_cache|gpu_disk_cache|ERROR:(net|gpu)|can't open file for write/g, '').trim() + '\n');
    if (r.status !== 0) throw new Error(mode + ' 失败: ' + (r.stderr || 'exit ' + r.status));
}

function decodeInput(input, out) {
    if (/\.(png)$/i.test(input)) { fs.copyFileSync(input, out); console.log('decode PNG 直读', path.basename(input)); return; }
    electron('decode', input, out);
}

// ── probe：只量图，不写库 ──
function probe(png, file) {
    const { width: W, height: H, data: d } = png;
    const L = (x, y) => { const i = (y * W + x) * 4; return d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; };
    console.log('probe', path.basename(file), W + 'x' + H);
    console.log('背景四角', [[4, 4], [W - 5, 4], [4, H - 5], [W - 5, H - 5]].map(([x, y]) => L(x, y).toFixed(0)).join(' / '));
    const gx = new Array(W).fill(0), gy = new Array(H).fill(0);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        gx[x] += Math.abs(L(x + 1, y) - L(x - 1, y));
        gy[y] += Math.abs(L(x, y + 1) - L(x, y - 1));
    }
    const top = (a, n) => a.map((v, i) => [i, v]).sort((p, q) => q[1] - p[1]).slice(0, n).map(([i, v]) => i).sort((p, q) => p - q).join(',');
    console.log('横向梯度峰 x', top(gx, 12));
    console.log('纵向梯度峰 y', top(gy, 12));
    console.log('提示：用放大图确认内玻璃四缘，再以 --hole x0,y0,x1,y1 传原图坐标。');
}

// ── 抠白底 → bbox → 挖洞 → 1× 素材 + 模板 ──
function build(cfg, holeArg) {
    const hole0 = holeArg.split(',').map(Number);
    if (hole0.length !== 4 || hole0.some((n) => !Number.isFinite(n))) usage('--hole 需要 x0,y0,x1,y1 四个数字');
    let [SX0, SY0, SX1, SY1] = hole0;
    if (SX0 > SX1) [SX0, SX1] = [SX1, SX0];
    if (SY0 > SY1) [SY0, SY1] = [SY1, SY0];

    const img = PNG.sync.read(fs.readFileSync(cfg.decoded));
    const W = img.width, H = img.height;
    const d = Buffer.from(img.data);
    let info, whiteGone = 0;
    if (cfg.alphaPath) {
        // 复用外部 alpha 蒙版：白机身与白底亮度重叠时，自动抠底/白边清理会咬掉机身，改由蒙版精确定界
        const mask = PNG.sync.read(fs.readFileSync(cfg.alphaPath));
        if (mask.width !== W || mask.height !== H) throw new Error('--alpha 尺寸 ' + mask.width + 'x' + mask.height + ' 与原图 ' + W + 'x' + H + ' 不一致');
        let soft = 0;
        for (let i = 0; i < W * H; i++) {
            const a = Math.round(d[i * 4 + 3] * mask.data[i * 4 + 3] / 255);
            d[i * 4 + 3] = a;
            if (a > 0 && a < 250) soft++;
        }
        info = { mask: path.basename(cfg.alphaPath), feathered: soft };
    } else {
        info = matting.matteWhiteBackground(d, W, H, { tolerance: cfg.tol, maxChroma: cfg.chroma });
        if (cfg.whiteLum > 0) {
            const lum = (p) => 0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2];
            const seen = new Uint8Array(W * H), q = [];
            for (let p = 0; p < W * H; p++) if (d[p * 4 + 3] === 0) { seen[p] = 1; q.push(p); }
            while (q.length) {
                const p = q.pop(), x = p % W, y = (p - x) / W;
                for (const t of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1]) {
                    if (t < 0 || seen[t]) continue;
                    if (d[t * 4 + 3] === 0) { seen[t] = 1; q.push(t); continue; }
                    if (lum(t) >= cfg.whiteLum) { d[t * 4 + 3] = 0; seen[t] = 1; q.push(t); whiteGone++; }
                }
            }
        }
    }
    if (cfg.trimBottom) {
        // 底部浅色残影（原图接触投影/羽化残留）：裁到暗色机身底缘（只适用于暗色底缘机身）
        const t = matting.trimBottom(d, W, H);
        console.log('trimBottom baseY', t.baseY, 'cols', t.validCols, t.skipped ? '| 跳过: ' + t.skipped : '');
        console.log('trimBottom gone', t.removed);
    }
    // 清孤块：保留最大的一块连通机身
    const seen = new Uint8Array(W * H), stack = new Int32Array(W * H), blocks = [];
    for (let p0 = 0; p0 < W * H; p0++) {
        if (seen[p0] || d[p0 * 4 + 3] === 0) continue;
        let sp = 0; stack[sp++] = p0; seen[p0] = 1; const list = [];
        while (sp) {
            const p = stack[--sp]; list.push(p);
            const x = p % W, y = (p - x) / W;
            for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const n = ny * W + nx;
                if (seen[n] || d[n * 4 + 3] === 0) continue;
                seen[n] = 1; stack[sp++] = n;
            }
        }
        blocks.push(list);
    }
    let main = 0;
    blocks.forEach((b, i) => { if (b.length > blocks[main].length) main = i; });
    let killed = 0;
    blocks.forEach((b, i) => {
        if (i === main || b.length >= 150) return;
        for (const p of b) d[p * 4 + 3] = 0;
        killed += b.length;
    });
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < x0) throw new Error('抠图后没有不透明像素，检查背景是否为白底');
    const aw = x1 - x0 + 1, ah = y1 - y0 + 1;
    const src = new PNG({ width: aw, height: ah });
    for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) {
        const si = ((y + y0) * W + (x + x0)) * 4, di = (y * aw + x) * 4;
        for (let k = 0; k < 4; k++) src.data[di + k] = d[si + k];
    }
    fs.writeFileSync(path.join(DEV, cfg.id + '-src.png'), PNG.sync.write(src));
    console.log('matte', JSON.stringify(info), '| whiteGone', whiteGone, '| specks', killed, '| bbox', [x0, y0, x1, y1].join(','), '| asset', aw + 'x' + ah);

    const HX0 = SX0 - x0, HY0 = SY0 - y0, HX1 = SX1 - x0, HY1 = SY1 - y0;
    if (HX0 < 0 || HY0 < 0 || HX1 >= aw || HY1 >= ah) throw new Error('洞越界: 局部 ' + [HX0, HY0, HX1, HY1] + '，素材 ' + aw + 'x' + ah);
    const hw = HX1 - HX0 + 1, hh = HY1 - HY0 + 1;
    const cut = new PNG({ width: aw, height: ah });
    src.data.copy(cut.data);
    let cutN = 0;
    for (let y = HY0; y <= HY1; y++) for (let x = HX0; x <= HX1; x++) {
        const i = (y * aw + x) * 4 + 3;
        if (cut.data[i]) { cut.data[i] = 0; cutN++; }
    }
    fs.writeFileSync(path.join(DEV, cfg.id + '.png'), PNG.sync.write(cut));
    const hole = { x0: HX0, y0: HY0, x1: HX1, y1: HY1, W: aw, H: ah };
    fs.writeFileSync(path.join(TMP, cfg.id + '-hole.json'), JSON.stringify(hole));
    console.log('hole', [HX0, HY0, HX1, HY1].join(','), hw + 'x' + hh, '| 物理比', (hw / hh).toFixed(4), '| cut', cutN);

    const RATIO_H = 1.5;
    // 机身框：常规经典卡用共享函数限制高度，素材接近正方形时等比缩小，
    // 免得机身顶穿标题线 / 压住参数行（1DX 踩过）。异形机（Luna / GO3S / Pocket）
    // 参数行下移到 .85~.93、机身本就撑满中段，属配套设计，走原来的满宽公式不收。
    const isCompact = /luna|go3s|osmo-pocket|action/i.test(cfg.id);
    const frame = isCompact
        ? { x: 0.1, y: r4(0.494 - ((0.8 * (ah / aw)) / RATIO_H) / 2), w: 0.8, h: r4((0.8 * (ah / aw)) / RATIO_H) }
        : layouts.classicBodyFrame(aw / ah, { width: 0.8, centerY: 0.494 });
    const { x: IX, y: IY, w: IW, h: ih } = frame;
    const slot = {
        x: r4(IX + (HX0 / aw) * IW), y: r4(IY + (HY0 / ah) * ih),
        w: r4((hw / aw) * IW), h: r4((hh / ah) * ih)
    };
    const imgLayer = { type: 'image', src: 'assets/devices/' + cfg.id + '.png', x: IX, y: IY, w: IW, h: ih };
    console.log('机身框', JSON.stringify(frame), '| 槽物理比', (slot.w / (slot.h * RATIO_H)).toFixed(4));
    const tpl = {
        templateName: cfg.title, templateTag: '机型', canvasRatio: '2:3',
        brand: cfg.brand, model: cfg.model, color: cfg.color, group: cfg.group || cfg.id, body: cfg.body || cfg.id,
        category: cfg.category, aliases: cfg.aliases,
        layers: [
            { type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#F7F4EC' },
            { type: 'text', x: 0.5, y: 0.2, text: cfg.title, size: 0.019, color: '#202523', align: 'center', weight: 600, letterSpacing: 0.2, maxW: 0.88, maxLines: 1 },
            { type: 'line', x1: 0.22, y1: 0.228, x2: 0.78, y2: 0.228, color: '#D6D0C2', width: 1 },
            { type: 'photo', x: slot.x, y: slot.y, w: slot.w, h: slot.h, radius: 0.002, fit: 'cover' },
            { type: 'rect', x: slot.x, y: slot.y, w: slot.w, h: slot.h, radius: 0.002, fill: '#000000', fillOpacity: 0.06 },
            imgLayer,
            { type: 'text', x: 0.5, y: 0.783, text: 'f/4 · 1/160 s · ISO 200', size: 0.015, color: '#4A524C', align: 'center', weight: 500, letterSpacing: 0.02, maxW: 0.8, maxLines: 1, bind: 'exif.spec' },
            { type: 'text', x: 0.5, y: 0.811, text: '2026.12 · 杭州', size: 0.011, color: '#8C9289', align: 'center', weight: 400, letterSpacing: 0.02, maxW: 0.6, maxLines: 1, bind: 'exif.date', place: '杭州' }
        ]
    };
    fs.writeFileSync(path.join(DEV, cfg.id + '.json'), JSON.stringify(tpl, null, 1) + '\n');
    console.log('wrote', cfg.id + '.json');
    return hole;
}

// ── 2× 高清重采样（Lanczos3 + 预乘 alpha + unsharp + 振铃抹平）──
function lanczos(x) {
    if (x === 0) return 1;
    if (x <= -3 || x >= 3) return 0;
    const p = Math.PI * x;
    return (3 * Math.sin(p) * Math.sin(p / 3)) / (p * p);
}
function resample(src, W, H, nW, nH) {
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    const taps = (n, orig) => {
        const scale = n / orig, supp = scale < 1 ? 3 / scale : 3, out = [];
        for (let i = 0; i < n; i++) {
            const c = (i + 0.5) / scale - 0.5, lo = Math.ceil(c - supp), hi = Math.floor(c + supp);
            const w = []; let sum = 0;
            for (let k = lo; k <= hi; k++) { const t = lanczos((k - c) * Math.min(1, scale)); w.push(t); sum += t; }
            out.push({ lo, w: w.map((t) => t / sum) });
        }
        return out;
    };
    const hx = taps(nW, W), vy = taps(nH, H);
    const tmp = new Float32Array(nW * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < nW; x++) {
        const { lo, w } = hx[x]; let r = 0, g = 0, b = 0, a = 0;
        for (let k = 0; k < w.length; k++) {
            const si = (y * W + clamp(lo + k, 0, W - 1)) * 4;
            r += src[si] * w[k]; g += src[si + 1] * w[k]; b += src[si + 2] * w[k]; a += src[si + 3] * w[k];
        }
        const o = (y * nW + x) * 4;
        tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b; tmp[o + 3] = a;
    }
    const out = new Uint8ClampedArray(nW * nH * 4);
    for (let y = 0; y < nH; y++) {
        const { lo, w } = vy[y];
        for (let x = 0; x < nW; x++) {
            let r = 0, g = 0, b = 0, a = 0;
            for (let k = 0; k < w.length; k++) {
                const si = (clamp(lo + k, 0, H - 1) * nW + x) * 4;
                r += tmp[si] * w[k]; g += tmp[si + 1] * w[k]; b += tmp[si + 2] * w[k]; a += tmp[si + 3] * w[k];
            }
            const o = (y * nW + x) * 4;
            out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
        }
    }
    return out;
}
function premul(d, W, H) {
    const o = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
        const a = d[i * 4 + 3] / 255;
        o[i * 4] = d[i * 4] * a; o[i * 4 + 1] = d[i * 4 + 1] * a; o[i * 4 + 2] = d[i * 4 + 2] * a; o[i * 4 + 3] = d[i * 4 + 3];
    }
    return o;
}
function unpremul(d, W, H) {
    const o = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
        const a = d[i * 4 + 3], k = a > 0 ? 255 / a : 0;
        o[i * 4] = d[i * 4] * k; o[i * 4 + 1] = d[i * 4 + 1] * k; o[i * 4 + 2] = d[i * 4 + 2] * k; o[i * 4 + 3] = a;
    }
    return o;
}
function unsharp(d, W, H, amount) {
    const src = Uint8ClampedArray.from(d), kl = [1, 2, 1, 2, 4, 2, 1, 2, 1];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (src[i + 3] < 8) continue;
        let r = 0, g = 0, b = 0, ws = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = Math.min(W - 1, Math.max(0, x + dx)), ny = Math.min(H - 1, Math.max(0, y + dy));
            const j = (ny * W + nx) * 4, w = kl[(dy + 1) * 3 + (dx + 1)];
            r += src[j] * w; g += src[j + 1] * w; b += src[j + 2] * w; ws += w;
        }
        for (let k = 0; k < 3; k++) d[i + k] = src[i + k] + (src[i + k] - [r / ws, g / ws, b / ws][k]) * amount;
    }
}
function killRinging(d, n) {
    let hit = 0;
    for (let i = 0; i < n; i++) {
        const o = i * 4;
        if (d[o + 3] < 16) {
            if (d[o + 3]) hit++;
            d[o] = 0; d[o + 1] = 0; d[o + 2] = 0; d[o + 3] = 0;
        }
    }
    return hit;
}
// Lanczos 振铃被 killRinging 抹成 alpha=0 后，机身内部会留下若干极小透明孤块。
// 这些孤块不是屏幕洞，但会让「找内部透明区域」的测试/取景逻辑把整台机身当成洞。
// 只补面积小于阈值的内部孤块：大洞（屏幕）保留，机身外轮廓（连到画布边）不动。
function fillSmallInteriorHoles(d, W, H, maxArea) {
    const n = W * H;
    const tr = new Uint8Array(n);
    for (let i = 0; i < n; i++) tr[i] = d[i * 4 + 3] < 16 ? 1 : 0;
    const ext = new Uint8Array(n), stack = new Int32Array(n);
    let sp = 0;
    const seed = (p) => { if (tr[p] && !ext[p]) { ext[p] = 1; stack[sp++] = p; } };
    for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
    while (sp) {
        const p = stack[--sp], x = p % W, y = (p - x) / W;
        if (x > 0) seed(p - 1);
        if (x < W - 1) seed(p + 1);
        if (y > 0) seed(p - W);
        if (y < H - 1) seed(p + W);
    }
    const seen = new Uint8Array(n);
    let filled = 0;
    for (let p0 = 0; p0 < n; p0++) {
        if (!tr[p0] || ext[p0] || seen[p0]) continue;
        sp = 0; stack[sp++] = p0; seen[p0] = 1;
        const list = [];
        while (sp) {
            const p = stack[--sp]; list.push(p);
            const x = p % W, y = (p - x) / W;
            for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const q = ny * W + nx;
                if (tr[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
            }
        }
        if (list.length > maxArea) continue; // 大洞是屏幕，留着
        for (const p of list) {
            const x = p % W, y = (p - x) / W;
            let r = 0, g = 0, b = 0, c = 0;
            for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const q = ny * W + nx;
                if (d[q * 4 + 3] >= 16) { r += d[q * 4]; g += d[q * 4 + 1]; b += d[q * 4 + 2]; c++; }
            }
            if (!c) continue;
            d[p * 4] = r / c; d[p * 4 + 1] = g / c; d[p * 4 + 2] = b / c; d[p * 4 + 3] = 255;
            filled++;
        }
    }
    return filled;
}
function hires(cfg, hole) {
    const png = PNG.sync.read(fs.readFileSync(path.join(DEV, cfg.id + '-src.png')));
    const W = png.width, H = png.height, S = 2, nW = W * S, nH = H * S;
    if (W !== hole.W || H !== hole.H) throw new Error('素材尺寸与洞记录不符，先重跑 build');
    const hi = unpremul(resample(premul(png.data, W, H), W, H, nW, nH), nW, nH);
    let ring = killRinging(hi, nW * nH);
    unsharp(hi, nW, nH, 0.55);
    ring += killRinging(hi, nW * nH);
    const filled = fillSmallInteriorHoles(hi, nW, nH, 4000);
    console.log('hires interior specks filled', filled);
    const srcOut = new PNG({ width: nW, height: nH });
    hi.forEach((v, i) => { srcOut.data[i] = v; });
    fs.writeFileSync(path.join(DEV, cfg.id + '-src.png'), PNG.sync.write(srcOut, { colorType: 6 }));

    const cut = new PNG({ width: nW, height: nH });
    srcOut.data.copy(cut.data);
    const hx0 = hole.x0 * S, hy0 = hole.y0 * S, hx1 = (hole.x1 + 1) * S - 1, hy1 = (hole.y1 + 1) * S - 1;
    for (let y = hy0; y <= hy1; y++) for (let x = hx0; x <= hx1; x++) cut.data[(y * nW + x) * 4 + 3] = 0;
    for (let x = hx0; x <= hx1; x++) for (const y of [hy0 - 1, hy0 - 2, hy1 + 1, hy1 + 2]) if (y >= 0 && y < nH) cut.data[(y * nW + x) * 4 + 3] = 255;
    for (let y = hy0; y <= hy1; y++) for (const x of [hx0 - 1, hx0 - 2, hx1 + 1, hx1 + 2]) if (x >= 0 && x < nW) cut.data[(y * nW + x) * 4 + 3] = 255;
    fs.writeFileSync(path.join(DEV, cfg.id + '.png'), PNG.sync.write(cut, { colorType: 6 }));
    console.log('hires', W + 'x' + H, '→', nW + 'x' + nH, '| 振铃', ring, 'px | 洞(2x)', [hx0, hy0, hx1, hy1].join(','));
}

function sync() {
    const cmds = [
        ['npm', ['run', 'mobile:sync']],
        ['node', ['tools/check-mobile-bundles.js', '--sync']],
        ['npm', ['run', 'mobile:check']],
        ['npm', ['run', 'check:bundles']]
    ];
    for (const [exe, args] of cmds) {
        console.log('sync >', exe, args.join(' '));
        const r = spawnSync(exe, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
        if (r.status !== 0) throw new Error('同步失败: ' + exe + ' ' + args.join(' '));
    }
}

function main() {
    const o = parseArgs(process.argv.slice(2));
    if (o._.length < 2) usage('需要 <图片> 和 <品牌 型号> 两个位置参数');
    const input = path.resolve(o._[0]);
    if (!fs.existsSync(input)) usage('图片不存在: ' + input);
    const name = o._[1];
    const brand = normBrand(o.brand || inferBrand(name));
    const model = o.model || name.replace(/^\S+\s*/, '') || name;
    const cfg = {
        id: o.id || slug(brand, model),
        brand, model,
        title: o.title || (brand + ' ' + model).trim(),
        category: o.category || inferCategory(brand, model),
        color: o.color || 'black',
        aliases: autoAliases(brand, model, o.aliases),
        tol: Number(o.tol || 26), chroma: Number(o.chroma || 12), whiteLum: Number(o['white-lum'] === undefined ? 160 : o['white-lum']),
        alphaPath: o.alpha ? path.resolve(o.alpha) : null,
        trimBottom: !!o['trim-bottom'],
        decoded: path.join(TMP, 'device-ingest-' + (o.id || slug(brand, model)) + '-decoded.png')
    };
    if (o.replace) {
        const prevFile = path.join(DEV, cfg.id + '.json');
        if (!fs.existsSync(prevFile)) usage('--replace 需要已有条目: ' + cfg.id + '.json 不存在');
        const prev = JSON.parse(fs.readFileSync(prevFile, 'utf8'));
        cfg.brand = normBrand(prev.brand || cfg.brand);
        cfg.model = prev.model || cfg.model;
        // 兜底名「（我的）」不是真标题：去掉后缀再沿用，否则重做后卡片标题一直挂着占位后缀
        const prevTitle = String(prev.templateName || '').replace(/（我的）$/, '').trim();
        cfg.title = o.title || prevTitle || (cfg.brand + ' ' + cfg.model).trim();
        cfg.category = prev.category || cfg.category;
        cfg.color = o.color || prev.color || cfg.color; // 显式 --color 可改色（如黑 R50 换白 R50），否则沿用
        cfg.aliases = arrayUnique([...(prev.aliases || []), ...cfg.aliases]);
        cfg.group = prev.group; cfg.body = prev.body;
        console.log('replace 原地重建', cfg.id, '| 保留别名', cfg.aliases.length, '条');
    } else {
        cfg.group = cfg.id; cfg.body = cfg.id;
    }
    fs.mkdirSync(TMP, { recursive: true });
    console.log('机型', cfg.id, '|', cfg.brand, cfg.model, '|', cfg.category, '|', cfg.color);
    console.log('别名', cfg.aliases.join(' / '));

    decodeInput(input, cfg.decoded);
    const png = PNG.sync.read(fs.readFileSync(cfg.decoded));
    if (o.probe) { probe(png, input); return; }
    if (!o.hole) usage('缺少 --hole x0,y0,x1,y1；先加 --probe 量内玻璃四缘');
    const hole = build(cfg, o.hole);
    hires(cfg, hole);
    electron('thumb', cfg.id);
    if (!o['no-render']) electron('shot', cfg.id);
    if (!o['no-sync']) sync();
    console.log('完成：' + cfg.id + ' 已入库' + (o['no-sync'] ? '（未同步三端）' : '并同步三端') + '。');
    console.log('预览：.tmp/' + cfg.id + '-classic.png / .tmp/' + cfg.id + '-stack.png');
}

try { main(); } catch (e) { console.error('入库失败:', e.stack || e); process.exit(1); }
