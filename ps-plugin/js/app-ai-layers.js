'use strict';
/* AI 自由图层渲染器：把一组图层描述画成边框。
 * 每个图层都是可编辑的数据（位置/大小/颜色/圆角/文字），不是一段画死的 JS。
 * 图元类型：rect / circle / line / text / image / photo。
 * 坐标用 0..1 的比例（相对画布宽高），换画布尺寸时自动等比缩放。
 *
 * 图层顺序 = 从底到顶。`photo` 是照片插入点：
 *   [背景层..., photo, 前景层...]
 * 这样“照片放哪、谁在照片前面”由 AI 的图层顺序直接决定，不再靠面积猜。
 *
 * 图层格式（数组，顺序 = 从底到顶）：
 * { type:'rect', x,y,w,h, radius, fill:'#rrggbb', fillOpacity, stroke, strokeWidth,
 *   shadow:{color,blur,offsetX,offsetY,opacity} }
 * { type:'circle', cx,cy,r, ...同 fill/stroke/shadow }
 * { type:'line', x1,y1,x2,y2, color, width, dash:[..] }
 * { type:'text', x,y, text, size(相对画布高; >1 视为像素), color, font, align, weight,
 *   letterSpacing(相对字号; >1 视为像素), maxW(相对宽; >1 视为像素), maxLines }
 * { type:'image', src(dataURL), x,y,w,h, radius, fit:'cover'|'contain' }
 * { type:'photo', x,y,w,h, radius, fit:'cover'|'contain' }  // 照片槽位，本身不画
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AiLayers = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
    'use strict';

    const TYPES = ['rect', 'circle', 'line', 'text', 'image', 'photo'];
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const clamp01 = (v) => clamp(Number(v) || 0, 0, 1);

    // 预旋转照片缓存（借鉴竞品 R6）：屏幕槽里 photoRot 的实时旋转，每次重绘都要把
    // 大图 ctx.rotate 缩放一遍；把「旋转后的位图」缓存下来，命中时直接 drawImage。
    // 缓存 key = 图片对象 + 角度 + 源尺寸（换图/烘焙旋转换位图后自动失效）；
    // 全局 LRU 上限 12 个变体，防内存膨胀。
    // 只在浏览器（有 document）启用：Node 单测的 mock ctx 走原实时旋转路径，零回归。
    const ROT_CACHE_MAX = 12;
    let _rotCache = null;   // Map<key, {img, canvas, w, h, t}>
    let _rotLru = 0;
    // 图片来源身份：缓存键必须带上「哪张图」，不能只看角度和尺寸。
    // 同一相机拍出的照片常常同尺寸（如 6000×4000），换照片后若键只剩角度+尺寸，
    // 会命中上一张图的预旋转位图，屏幕里继续显示旧照片。
    const _rotIds = new WeakMap();
    let _rotIdSeq = 0;

    function _rotKey(img, deg, nw, nh) {
        let id = _rotIds.get(img);
        if (!id) { id = ++_rotIdSeq; _rotIds.set(img, id); }
        return id + '|' + deg + '|' + nw + 'x' + nh;
    }

    // 取旋转后的离屏位图；返回 { canvas, w, h }，未启用/失败返回 null。
    function getRotatedBitmap(img, deg, nw, nh) {
        if (typeof document === 'undefined' || !img) return null;
        const d = ((Math.round(deg) % 360) + 360) % 360;
        if (!d) return null;
        if (!_rotCache) _rotCache = new Map();
        const key = _rotKey(img, d, nw, nh);
        const hit = _rotCache.get(key);
        if (hit) { hit.t = ++_rotLru; return hit; }
        // 生成：旋转 90/270 时外接框宽高互换
        const rad = (d > 180 ? d - 360 : d) * Math.PI / 180;
        const ca = Math.abs(Math.cos(rad)), sa = Math.abs(Math.sin(rad));
        const cw = Math.round(nw * ca + nh * sa);
        const ch = Math.round(nw * sa + nh * ca);
        let cv;
        try {
            cv = document.createElement('canvas');
            cv.width = cw; cv.height = ch;
            const c = cv.getContext('2d');
            c.imageSmoothingEnabled = true;
            c.imageSmoothingQuality = 'high';
            c.translate(cw / 2, ch / 2);
            c.rotate(rad);
            c.drawImage(img, -nw / 2, -nh / 2, nw, nh);
        } catch (_) { return null; }
        const entry = { img, canvas: cv, w: cw, h: ch, t: ++_rotLru };
        _rotCache.set(key, entry);
        // LRU：全局超限时淘汰最久未用的变体（Map 可遍历，按时间戳淘汰）。
        if (_rotCache.size > ROT_CACHE_MAX) {
            let oldestKey = null, oldestT = Infinity;
            for (const [k, v] of _rotCache) if (v.t < oldestT) { oldestT = v.t; oldestKey = k; }
            if (oldestKey != null) _rotCache.delete(oldestKey);
        }
        return entry;
    }

    function clearRotationCache() {
        _rotCache = null;
        _rotLru = 0;
        // _rotIds 不清空：图片身份号必须全局单调，否则清缓存后新图可能与仍在内存里的旧图撞号，
        // 在缓存重建后再次命中错误位图。
    }

    // 品牌字标样式：只给文字层开头的品牌词上色换字体，型号/后缀保留原样式。
    // 字体用各家 logo 的常见字体栈近似（系统自带，不依赖外挂字体文件）：
    //   尼康/富士/大疆/GoPro → 粗黑无衬线；索尼/佳能/徕卡/哈苏 → 衬线；松下/理光 → 中立无衬线。
    // 颜色是品牌标志色，浅米底上偏亮的黄/白做了压暗，保证可读（style.note）。
    const BRAND_STYLES = {
        NIKON: { font: '"Arial Black", "Helvetica Neue", Arial, sans-serif', weight: 900, color: '#A67C00', letterSpacing: 0.02 },
        SONY: { font: 'Georgia, "Times New Roman", serif', weight: 700, color: '#1A1A1A', letterSpacing: 0.05 },
        CANON: { font: 'Georgia, "Times New Roman", serif', weight: 700, color: '#C8102E', letterSpacing: 0.02 },
        FUJIFILM: { font: '"Arial Black", "Helvetica Neue", Arial, sans-serif', weight: 900, color: '#C8102E', letterSpacing: 0.02 },
        PANASONIC: { font: 'Arial, "Helvetica Neue", sans-serif', weight: 700, color: '#1B4F9C', letterSpacing: 0.01 },
        LEICA: { font: 'Georgia, "Times New Roman", serif', weight: 700, color: '#B31B1B', letterSpacing: 0.04 },
        HASSELBLAD: { font: 'Georgia, "Times New Roman", serif', weight: 700, color: '#1A1A1A', letterSpacing: 0.03 },
        DJI: { font: '"Arial Black", Arial, sans-serif', weight: 900, color: '#1A1A1A', letterSpacing: 0.04 },
        INSTA360: { font: 'Arial, "Helvetica Neue", sans-serif', weight: 700, color: '#1A1A1A', letterSpacing: 0.02 },
        GOPRO: { font: '"Arial Black", Arial, sans-serif', weight: 900, color: '#1A1A1A', letterSpacing: 0.02 },
        RICOH: { font: 'Arial, "Helvetica Neue", sans-serif', weight: 700, color: '#C8102E', letterSpacing: 0.02 }
    };

    // 从文字里拆出开头的品牌词：匹配最长的已知品牌（HASSELBLAD 要先于短词），
    // 品牌词后须是空白/结束，避免把 "NIKONIC" 之类误判。返回 null 表示这段不特殊处理。
    function brandPrefix(text, enabled) {
        if (!enabled) return null;
        const s = String(text == null ? '' : text);
        const keys = Object.keys(BRAND_STYLES).sort((a, b) => b.length - a.length);
        for (const key of keys) {
            if (s.slice(0, key.length).toUpperCase() !== key) continue;
            const rest = s.slice(key.length);
            if (rest && !/^\s/.test(rest)) continue;
            return { key, style: BRAND_STYLES[key], rest };
        }
        return null;
    }

    // 校验并规范化一层；不合法返回 null
    function normalize(layer) {
        if (!layer || typeof layer !== 'object') return null;
        const t = String(layer.type || '').toLowerCase();
        if (!TYPES.includes(t)) return null;
        const l = Object.assign({}, layer, { type: t });
        for (const k of ['x', 'y', 'w', 'h', 'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2',
            'radius', 'strokeWidth', 'width', 'size', 'letterSpacing', 'fillOpacity', 'opacity',
            'maxW', 'maxLines']) {
            if (l[k] != null) { const n = Number(l[k]); l[k] = Number.isFinite(n) ? n : 0; }
        }
        if (l.maxLines != null) l.maxLines = Math.max(1, Math.floor(l.maxLines) || 1);
        return l;
    }

    function hexToRgba(hex, alpha) {
        const h = String(hex || '').replace('#', '');
        if (!/^[0-9a-f]+$/i.test(h)) return null;
        let r, g, b, a = 1;
        if (h.length === 3 || h.length === 4) {
            r = parseInt(h[0] + h[0], 16); g = parseInt(h[1] + h[1], 16); b = parseInt(h[2] + h[2], 16);
            if (h.length === 4) a = parseInt(h[3] + h[3], 16) / 255;
        } else if (h.length === 6 || h.length === 8) {
            r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
            if (h.length === 8) a = parseInt(h.slice(6, 8), 16) / 255;
        } else return null;
        if (![r, g, b].every(Number.isFinite)) return null;
        return `rgba(${r},${g},${b},${clamp(a * alpha, 0, 1)})`;
    }

    // 把 hex / rgb() / rgba() 统一成 rgba；未知格式原样返回（不再画成黑色）。
    function withAlpha(color, alpha) {
        const a = alpha == null ? 1 : clamp(Number(alpha) || 0, 0, 1);
        let s = String(color == null ? '#000000' : color).trim();
        if (!s) s = '#000000';
        if (s[0] === '#') {
            const out = hexToRgba(s, a);
            if (out) return out;
        }
        const m = s.match(/^rgba?\(\s*([^)]+)\)$/i);
        if (m) {
            const parts = m[1].split(/[,/\s]+/).filter(Boolean).map(Number);
            if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
                const r = clamp(parts[0], 0, 255) | 0;
                const g = clamp(parts[1], 0, 255) | 0;
                const b = clamp(parts[2], 0, 255) | 0;
                const ca = parts.length >= 4 && Number.isFinite(parts[3]) ? clamp(parts[3], 0, 1) : 1;
                return `rgba(${r},${g},${b},${clamp(ca * a, 0, 1)})`;
            }
        }
        return s;
    }

    // 圆角：<1 视为相对短边，>=1 视为像素
    function radiusPx(v, w, h) {
        const n = Number(v) || 0;
        if (n <= 0) return 0;
        const max = Math.min(w, h) / 2;
        return n < 1 ? clamp(n * Math.min(w, h), 0, max) : clamp(n, 0, max);
    }

    // 字号：>1 视为像素，否则相对画布高；硬夹到 6..20% 画布高，AI 给错单位也不会画出天际。
    function sizePx(raw, H, maxFrac) {
        const n = Number(raw);
        const px = n > 1 ? n : (n > 0 ? n * H : 0.04 * H);
        return clamp(px, 6, H * clamp(Number(maxFrac) || 0.2, 0.05, 1));
    }

    function maxWidthPx(raw, W, fallback) {
        const n = Number(raw);
        const px = n > 1 ? n : (n > 0 ? n * W : fallback);
        return clamp(px, 1, W);
    }

    function applyShadow(ctx, sh, alpha, draw) {
        const blur = Number(sh && sh.blur) || 0;
        if (!sh || blur <= 0) { draw(); return; }
        ctx.save();
        try {
            const op = sh.opacity != null ? Number(sh.opacity) : 0.4;
            ctx.shadowColor = withAlpha(sh.color || '#000000', clamp(op, 0, 1) * alpha);
            ctx.shadowBlur = Math.max(0, blur);
            ctx.shadowOffsetX = Number(sh.offsetX) || 0;
            ctx.shadowOffsetY = Number(sh.offsetY) || 0;
            draw();
        } finally { ctx.restore(); }
    }

    function roundRectPath(ctx, x, y, w, h, r) {
        ctx.beginPath();
        if (ctx.roundRect) {
            if (r > 0) ctx.roundRect(x, y, w, h, r);
            else ctx.rect(x, y, w, h);
        } else {
            ctx.rect(x, y, w, h);
        }
    }

    // 图层旋转：把绘制坐标系挪到「框左上角」，转完再画 = 绕框中心转。
    // 转了之后框内坐标从 (0,0) 起算（返回 true），没转就还是原来的 x/y。
    // rotate 单位是度，正数顺时针（canvas 口径）；左右拼用 -90 把机身逆时针放倒。
    function beginRotate(ctx, x, y, w, h, rot) {
        if (!rot) return false;
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate(rot * Math.PI / 180);
        ctx.translate(-w / 2, -h / 2);
        return true;
    }

    // 旋转 90° 的整数倍时，视觉框 = 原框宽高互换（中心不变）
    function rotatedBox(x, y, w, h, rot) {
        const deg = ((Number(rot) || 0) % 360 + 360) % 360;
        if (deg !== 90 && deg !== 270) return { x, y, w, h };
        const cx = x + w / 2, cy = y + h / 2;
        return { x: cx - h / 2, y: cy - w / 2, w: h, h: w };
    }

    // 画一个图层（比例坐标 → 像素）。photo 只作为槽位标记，由合成器负责画照片。
    function drawLayer(ctx, raw, W, H, imageCache) {
        const l = normalize(raw);
        if (!l || l.type === 'photo') return;
        // allowBleed：年份大字要左右出血，坐标允许 0..1 之外；画布本身仍会裁掉画外的部分。
        const lo = l.allowBleed ? -0.5 : 0;
        const hi = l.allowBleed ? 1.5 : 1;
        const px = (v) => clamp(Number(v) || 0, lo, hi) * W;
        const py = (v) => clamp(Number(v) || 0, lo, hi) * H;
        const alpha = l.opacity != null ? clamp01(l.opacity) : 1;
        ctx.save();
        try {
            const BLENDS = ['source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
                'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference',
                'exclusion', 'hue', 'saturation', 'color', 'luminosity'];
            if (l.blend && BLENDS.indexOf(String(l.blend).toLowerCase()) >= 0) {
                ctx.globalCompositeOperation = String(l.blend).toLowerCase();
            }
            if (l.type === 'rect') {
                const x = px(l.x || 0), y = py(l.y || 0), w = px(l.w || 0), h = py(l.h || 0);
                if (w <= 0 || h <= 0) return;
                const r = radiusPx(l.radius, w, h);
                applyShadow(ctx, l.shadow, alpha, () => {
                    roundRectPath(ctx, x, y, w, h, r);
                    if (l.fill) {
                        ctx.fillStyle = withAlpha(l.fill, (l.fillOpacity != null ? clamp01(l.fillOpacity) : 1) * alpha);
                        ctx.fill();
                    }
                    if (l.stroke && (l.strokeWidth || 0) > 0) {
                        ctx.strokeStyle = withAlpha(l.stroke, alpha);
                        ctx.lineWidth = Math.max(0.5, Number(l.strokeWidth) || 0);
                        ctx.stroke();
                    }
                });
            } else if (l.type === 'circle') {
                const cx = px(l.cx || 0), cy = py(l.cy || 0);
                const rawR = Number(l.r) || 0;
                const r = clamp(rawR > 1 ? rawR : rawR * Math.min(W, H), 0, Math.min(W, H) / 2);
                if (r <= 0) return;
                applyShadow(ctx, l.shadow, alpha, () => {
                    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
                    if (l.fill) {
                        ctx.fillStyle = withAlpha(l.fill, (l.fillOpacity != null ? clamp01(l.fillOpacity) : 1) * alpha);
                        ctx.fill();
                    }
                    if (l.stroke && (l.strokeWidth || 0) > 0) {
                        ctx.strokeStyle = withAlpha(l.stroke, alpha);
                        ctx.lineWidth = Math.max(0.5, Number(l.strokeWidth) || 0);
                        ctx.stroke();
                    }
                });
            } else if (l.type === 'line') {
                const x1 = px(l.x1 || 0), y1 = py(l.y1 || 0), x2 = px(l.x2 || 0), y2 = py(l.y2 || 0);
                ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
                ctx.strokeStyle = withAlpha(l.color || l.stroke || '#000000', alpha);
                ctx.lineWidth = clamp(Number(l.width || l.strokeWidth) || 1, 0.5, 40);
                if (Array.isArray(l.dash) && ctx.setLineDash) ctx.setLineDash(l.dash.map(Number).filter((n) => n > 0));
                ctx.stroke();
            } else if (l.type === 'text') {
                drawText(ctx, l, W, H);
            } else if (l.type === 'image' && l.src) {
                const x = px(l.x || 0), y = py(l.y || 0), w = px(l.w || 0), h = py(l.h || 0);
                if (w <= 0 || h <= 0) return;
                let img = imageCache && imageCache.get(l.src);
                if (!img) { img = { pending: true }; if (imageCache) imageCache.set(l.src, img); loadImage(l.src, () => {}); }
                if (img && img.complete && img.naturalWidth) {
                    // rotate：绕矩形中心转（度，正数顺时针 = canvas 口径）。图层框仍是旋转前
                    // 的那一块，图片按框铺满后整体转过去——左右拼把机身逆时针放倒就靠这个。
                    const rot = Number(l.rotate) || 0;
                    ctx.save();
                    beginRotate(ctx, x, y, w, h, rot);
                    const bx = rot ? 0 : x, by = rot ? 0 : y;
                    roundRectPath(ctx, bx, by, w, h, radiusPx(l.radius, w, h));
                    ctx.clip();
                    ctx.globalAlpha = alpha;
                    if (l.fit === 'contain') {
                        const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
                        const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
                        ctx.drawImage(img, bx + (w - dw) / 2, by + (h - dh) / 2, dw, dh);
                    } else {
                        ctx.drawImage(img, bx, by, w, h);
                    }
                    ctx.restore();
                }
            }
        } finally { ctx.restore(); }
    }

    // 文字布局：measureText + 折行 + 缩字号 + 定位全部在这里算完并返回。
    // 「一处算、三处用」：drawText 用它画、layerBounds 用它框、画布内编辑器用它摆 textarea。
    // 以前这段埋在 drawText 里没有返回值，导致画布上的文字无法点选/编辑。
    function textLayout(ctx, raw, W, H) {
        const l = normalize(raw);
        if (!l || l.type !== 'text') return null;
        const x = clamp01(l.x || 0) * W;
        const y = clamp01(l.y || 0) * H;
        const align = ['left', 'center', 'right'].includes(l.align) ? l.align : 'left';
        let size = sizePx(l.size, H, l.maxSizeFrac);
        const weight = l.weight || 400;
        const fontFamily = l.font || 'sans-serif';
        const font = () => `${weight} ${size}px ${fontFamily}`;
        const rawTracking = Number(l.letterSpacing) || 0;
        const tracking = clamp(rawTracking > 1 ? rawTracking : rawTracking * size, 0, size * 0.5);
        const text = String(l.text == null ? '' : l.text);
        if (!text) return null;

        // 品牌词分段：只给开头的品牌词（NIKON/SONY/…）换字体/颜色，型号后缀照旧。
        // 品牌字体和字距与正文不同，测量必须按「全局字符下标」分段算，折行/居中才不会错位。
        const bp = brandPrefix(text, l.brandStyle);
        const headLen = bp ? bp.key.length : 0;
        const brandFont = () => bp ? `${bp.style.weight} ${size}px ${bp.style.font}` : font();
        const rawBrandTrack = bp ? (Number(bp.style.letterSpacing) || 0) : 0;
        const brandTrack = clamp(rawBrandTrack > 1 ? rawBrandTrack : rawBrandTrack * size, 0, size * 0.5);

        // 量一段字符串，base 是它在整串里的起始下标；无品牌时走原来的整串测量（保留连字）。
        const measure = (s, base) => {
            const chars = Array.from(s);
            base = base || 0;
            if (!bp) {
                ctx.font = font();
                ctx.textAlign = 'left';
                return Math.max(0, ctx.measureText(s).width + tracking * Math.max(0, chars.length - 1));
            }
            let w = 0;
            for (let k = 0; k < chars.length; k++) {
                const gi = base + k;
                ctx.font = gi < headLen ? brandFont() : font();
                w += ctx.measureText(chars[k]).width;
                if (k > 0) w += (base + k - 1 < headLen) ? brandTrack : tracking;
            }
            return Math.max(0, w);
        };
        const wrap = (maxW) => {
            const lines = [];
            let cur = '', lineBase = 0, gi = 0;
            for (const ch of Array.from(text)) {
                if (ch === '\n') { lines.push({ text: cur, base: lineBase }); cur = ''; gi++; lineBase = gi; continue; }
                const test = cur + ch;
                if (cur && measure(test, lineBase) > maxW) {
                    lines.push({ text: cur, base: lineBase });
                    cur = ch; lineBase = gi;
                } else cur = test;
                gi++;
            }
            if (cur || !lines.length) lines.push({ text: cur, base: lineBase });
            return lines;
        };
        const truncate = (obj, maxW) => {
            const line = obj.text;
            if (measure(line, obj.base) <= maxW + 0.5) return obj;
            const ell = '…';
            let out = '';
            for (const ch of Array.from(line)) {
                if (measure(out + ch + ell, obj.base) > maxW) break;
                out += ch;
            }
            return { text: out ? out + ell : '', base: obj.base };
        };

        // 出血文字的 maxW 按「画布宽的倍数」解释，不受 maxWidthPx 的 0..1 像素口径限制。
        const maxW = l.allowBleed
            ? clamp((Number(l.maxW) > 0 ? Number(l.maxW) : 1.2) * W, 1, W * 4)
            : maxWidthPx(l.maxW, W,
                align === 'center' ? Math.min(x, W - x) * 2 : align === 'right' ? x : W - x);
        const maxLines = Math.max(1, Math.floor(Number(l.maxLines) || 3));
        let lines = [];
        // 先缩字号，再截断；保证最终每一行都放得进 maxW，整块放得进画布。
        for (let attempt = 0; attempt < 16; attempt++) {
            lines = wrap(maxW);
            const tooWide = lines.some((o) => measure(o.text, o.base) > maxW + 0.5);
            const tooMany = lines.length > maxLines;
            const lineH = size * 1.25;
            const blockH = (lines.length - 1) * lineH + size * 1.15;
            if (!tooWide && !tooMany && blockH <= H * 0.96) break;
            size *= 0.85;
            if (size <= 6) { size = 6; break; }
        }
        lines = wrap(maxW);
        if (lines.length > maxLines) lines.length = maxLines;
        lines = lines.map((o) => truncate(o, maxW)).filter((o, i) => o.text || i === 0);
        if (!lines.length) return null;

        const lineH = size * 1.25;
        const minY = size * 0.95;          // 预留 ascender
        const maxY = H - size * 0.25;      // 预留 descender，避免基线贴底被裁
        const firstY = clamp(y - (lines.length - 1) * lineH / 2, minY, Math.max(minY, maxY - (lines.length - 1) * lineH));
        const perLine = lines.map((o, i) => {
            const w = measure(o.text, o.base);
            let sx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
            if (!l.allowBleed) sx = w <= W ? clamp(sx, 0, W - w) : 0;
            return { text: o.text, base: o.base, x: sx, w, y: clamp(firstY + i * lineH, minY, maxY) };
        });
        const left = Math.min(...perLine.map((p) => p.x));
        const right = Math.max(...perLine.map((p) => p.x + p.w));
        const top = firstY - size * 0.95;
        const bottom = (perLine.length - 1) * lineH + firstY + size * 0.25;
        return {
            x, y, align, size, font: font(), weight, fontFamily, tracking,
            opacity: l.opacity != null ? clamp01(l.opacity) : 1,
            color: l.color || '#ffffff',
            lines: lines.map((o) => o.text), perLine, lineH, firstY, minY, maxY, maxW,
            brand: bp ? { key: bp.key, color: bp.style.color, headLen, font: brandFont(), tracking: brandTrack } : null,
            left, top, lw: right - left, lh: bottom - top,
            cx: (left + right) / 2, cy: (top + bottom) / 2
        };
    }

    // 文字：布局结果直接绘制；measureText 的位置/折行/缩字号与 textLayout 完全一致。
    function drawText(ctx, raw, W, H) {
        const m = textLayout(ctx, raw, W, H);
        if (!m) return;
        const l = normalize(raw);
        ctx.save();
        try {
            ctx.beginPath();
            ctx.rect(0, 0, W, H);
            ctx.clip();
            ctx.font = m.font;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            const gr = l && l.gradient;
            if (gr && gr.from && gr.to) {
                // 渐变沿文字块本身铺开，不随画布尺寸漂移；角度 90 = 上到下。
                const rad = (Number(gr.angle) || 90) * Math.PI / 180;
                const dx = Math.cos(rad), dy = Math.sin(rad);
                const len = Math.max(2, Math.abs(dx) * m.lw + Math.abs(dy) * m.lh);
                const grad = ctx.createLinearGradient(
                    m.cx - dx * len / 2, m.cy - dy * len / 2,
                    m.cx + dx * len / 2, m.cy + dy * len / 2);
                grad.addColorStop(0, withAlpha(gr.from, m.opacity));
                grad.addColorStop(1, withAlpha(gr.to, m.opacity));
                ctx.fillStyle = grad;
            } else {
                ctx.fillStyle = withAlpha(m.color, m.opacity);
            }
            for (const p of m.perLine) {
                // 品牌词分段：逐字按各自的字体/颜色/字距画；拼接宽度与 measure 的分段计算一致。
                // 没有品牌时保持原来的整行/逐字两条路径（连字与组合字符不受影响）。
                const brand = m.brand;
                if (!brand && !m.tracking) {
                    ctx.fillText(p.text, p.x, p.y);
                    continue;
                }
                let cx = p.x;
                const chars = Array.from(p.text);
                for (let k = 0; k < chars.length; k++) {
                    const isBrand = !!brand && (p.base + k) < brand.headLen;
                    ctx.font = isBrand ? brand.font : m.font;
                    ctx.fillStyle = withAlpha(isBrand ? brand.color : m.color, m.opacity);
                    ctx.fillText(chars[k], cx, p.y);
                    cx += ctx.measureText(chars[k]).width + (isBrand ? brand.tracking : m.tracking);
                }
            }
        } finally { ctx.restore(); }
    }

    // ── 画布直接编辑用的纯几何工具（不碰渲染状态，Node 单测也能跑）──
    // 统一返回画布像素矩形；所有输入坐标都是 0..1 比例。
    function layerBounds(ctx, raw, W, H) {
        const l = normalize(raw);
        if (!l) return null;
        const px = (v) => clamp01(v) * W;
        const py = (v) => clamp01(v) * H;
        if (l.type === 'rect' || l.type === 'image' || l.type === 'photo') {
            const x = px(l.x || 0), y = py(l.y || 0), w = px(l.w || 0), h = py(l.h || 0);
            if (!(w > 0 && h > 0)) return null;
            // 转 90° 的图元在画布上宽高互换，命中框要贴「看得见的那一块」
            return l.type === 'rect' ? { x, y, w, h } : rotatedBox(x, y, w, h, l.rotate);
        }
        if (l.type === 'circle') {
            const r0 = Number(l.r) || 0;
            const r = clamp(r0 > 1 ? r0 : r0 * Math.min(W, H), 0, Math.min(W, H) / 2);
            if (r <= 0) return null;
            return { x: px(l.cx || 0) - r, y: py(l.cy || 0) - r, w: r * 2, h: r * 2 };
        }
        if (l.type === 'line') {
            const x1 = px(l.x1 || 0), y1 = py(l.y1 || 0), x2 = px(l.x2 || 0), y2 = py(l.y2 || 0);
            const lw = clamp(Number(l.width || l.strokeWidth) || 1, 0.5, 40) / 2;
            return {
                x: Math.min(x1, x2) - lw, y: Math.min(y1, y2) - lw,
                w: Math.abs(x2 - x1) + lw * 2, h: Math.abs(y2 - y1) + lw * 2
            };
        }
        if (l.type === 'text') {
            const m = textLayout(ctx, l, W, H);
            if (!m) return null;
            return { x: m.left, y: m.top, w: m.lw, h: m.lh };
        }
        return null;
    }

    // 从最上层往下找；数组顺序就是 z 序（见文件头）。
    function hitTest(ctx, layers, px, py, W, H, tol) {
        const arr = Array.isArray(layers) ? layers : [];
        const d = Math.max(0, Number(tol) || 0);
        for (let i = arr.length - 1; i >= 0; i--) {
            const b = layerBounds(ctx, arr[i], W, H);
            if (!b) continue;
            if (px >= b.x - d && px <= b.x + b.w + d && py >= b.y - d && py <= b.y + b.h + d) {
                return { index: i, layer: arr[i], bounds: b };
            }
        }
        return null;
    }

    // 图层的「可拖动锚点」（中心）：rect/image/photo/text 用自身中心，circle 用圆心，line 用中点。
    function layerCenter(raw, W, H) {
        const l = normalize(raw);
        if (!l) return null;
        const px = (v) => clamp01(v) * W;
        const py = (v) => clamp01(v) * H;
        if (l.type === 'circle') return { x: px(l.cx || 0), y: py(l.cy || 0) };
        if (l.type === 'line') {
            return { x: (px(l.x1 || 0) + px(l.x2 || 0)) / 2, y: (py(l.y1 || 0) + py(l.y2 || 0)) / 2 };
        }
        const w = px(l.w || 0), h = py(l.h || 0);
        return { x: px(l.x || 0) + (l.type === 'text' ? 0 : w / 2), y: py(l.y || 0) + (l.type === 'text' ? 0 : h / 2) };
    }

    // 写回中心（比例坐标）。直接改原对象，保证画布引用和 template.aiLayers 是同一份。
    function setLayerCenter(raw, cx, cy, W, H) {
        const l = raw;
        if (!l || typeof l !== 'object') return false;
        const u = clamp(Number(cx) / Math.max(1, W) || 0, 0, 1);
        const v = clamp(Number(cy) / Math.max(1, H) || 0, 0, 1);
        if (l.type === 'circle') { l.cx = u; l.cy = v; return true; }
        if (l.type === 'line') {
            const mx = (clamp01(l.x1 || 0) + clamp01(l.x2 || 0)) / 2;
            const my = (clamp01(l.y1 || 0) + clamp01(l.y2 || 0)) / 2;
            const dx = u - mx, dy = v - my;
            l.x1 = clamp01(clamp01(l.x1 || 0) + dx); l.x2 = clamp01(clamp01(l.x2 || 0) + dx);
            l.y1 = clamp01(clamp01(l.y1 || 0) + dy); l.y2 = clamp01(clamp01(l.y2 || 0) + dy);
            return true;
        }
        if (l.type === 'text') { l.x = u; l.y = v; return true; }
        const w = clamp01(l.w || 0), h = clamp01(l.h || 0);
        l.x = clamp(u - w / 2, 0, Math.max(0, 1 - w));
        l.y = clamp(v - h / 2, 0, Math.max(0, 1 - h));
        return true;
    }

    function moveLayer(raw, du, dv, W, H) {
        const c = layerCenter(raw, W, H);
        if (!c) return false;
        return setLayerCenter(raw, c.x + (Number(du) || 0), c.y + (Number(dv) || 0), W, H);
    }

    // 拖角缩放：文字改字号，圆改半径，线改端点，框类改 w/h 并保持中心。
    function scaleLayer(raw, ratio, W, H) {
        const l = raw;
        if (!l || typeof l !== 'object') return false;
        const r = clamp(Number(ratio) || 1, 0.05, 20);
        if (l.type === 'text') {
            const px = (Number(l.size) || 0.04) * H;
            const next = clamp(px * r, 6, H * 0.2);
            l.size = Math.round((next / H) * 10000) / 10000;
            return true;
        }
        if (l.type === 'circle') {
            const r0 = Number(l.r) || 0;
            l.r = r0 > 1 ? r0 * r : r0 * r;
            return true;
        }
        if (l.type === 'line') {
            const mx = (clamp01(l.x1 || 0) + clamp01(l.x2 || 0)) / 2;
            const my = (clamp01(l.y1 || 0) + clamp01(l.y2 || 0)) / 2;
            l.x1 = clamp(mx + (clamp01(l.x1 || 0) - mx) * r, 0, 1);
            l.x2 = clamp(mx + (clamp01(l.x2 || 0) - mx) * r, 0, 1);
            l.y1 = clamp(my + (clamp01(l.y1 || 0) - my) * r, 0, 1);
            l.y2 = clamp(my + (clamp01(l.y2 || 0) - my) * r, 0, 1);
            return true;
        }
        const w = clamp(clamp01(l.w || 0) * r, 0.02, 1);
        const h = clamp(clamp01(l.h || 0) * r, 0.02, 1);
        const c = layerCenter(l, W, H);
        l.w = w; l.h = h;
        setLayerCenter(l, c.x, c.y, W, H);
        return true;
    }

    const _imgs = new Map();
    const _bust = new Map();
    function loadImage(src, cb) {
        const key = String(src == null ? '' : src);
        if (_imgs.get(key) && _imgs.get(key).complete) return cb(_imgs.get(key));
        const img = new Image();
        img.onload = () => cb(img);
        img.onerror = () => cb(null);
        // 被 forgetImage 标记过的路径要带个版本号：同一路径重新 new Image 时，
        // 渲染进程的图像缓存可能直接把旧解码结果还回来（素材原地覆盖后就是旧洞）。
        const v = _bust.get(key);
        img.src = v ? key + (key.indexOf('?') >= 0 ? '&' : '?') + 'v=' + v : key;
        _imgs.set(key, img);
        return img;
    }

    // 丢掉某个 src 的缓存位图。素材文件被原地覆盖（重框屏幕 / 换机身图）时必须调一次：
    // 缓存是按路径存的、只认第一次解码的那张图，覆盖后再画还是旧洞，
    // 新模板的槽位配上旧洞就会出现「照片铺不满屏幕、边上露出底色」的缝。
    function forgetImage(src) {
        if (!src) return false;
        const key = String(src);
        _bust.set(key, String(Date.now()));
        return _imgs.delete(key);
    }

    // 画整组图层（从底到顶）。filter(layer) 为真才画，用于分阶段合成。
    function render(ctx, layers, W, H, onLoad, filter) {
        const arr = Array.isArray(layers) ? layers : [];
        for (const l of arr) if (!filter || filter(l)) drawLayer(ctx, l, W, H, _imgs);
        for (const l of arr) {
            if (l && l.type === 'image' && l.src) {
                const img = _imgs.get(l.src);
                if (img && !img.__notified && img.complete) { img.__notified = true; if (onLoad) onLoad(); }
                else if (img && !img.complete) { const old = img.onload; img.onload = () => { old && old(); if (onLoad) onLoad(); }; }
            }
        }
    }

    // 预加载 image 层（PNG / SVG 素材）。边框里的机身图是异步的，同步 render 会漏掉首帧，
    // 表现就是「套用后卡片空白，动一下参数机身才出现」。渲染入口先 await 这里再画。
    function preloadImages(layers, cb) {
        const arr = (Array.isArray(layers) ? layers : []).filter((l) => l && l.type === 'image' && l.src);
        let left = arr.length;
        if (!left) { if (cb) cb(); return; }
        arr.forEach((l) => {
            loadImage(l.src, () => { left -= 1; if (left === 0 && cb) cb(); });
        });
    }

    // 一张卡片可能有多个照片槽（上下拼图：屏幕缩略 + 下方原图）。
    // 返回全部索引，绘制时按图层顺序各画各的。
    function findPhotoIndexes(layers) {
        const arr = Array.isArray(layers) ? layers : [];
        const out = [];
        for (let i = 0; i < arr.length; i++) {
            const l = arr[i];
            if (l && String(l.type || '').toLowerCase() === 'photo') out.push(i);
        }
        return out;
    }

    function findPhotoIndex(layers) {
        const arr = Array.isArray(layers) ? layers : [];
        for (let i = 0; i < arr.length; i++) {
            const l = arr[i];
            if (!l || String(l.type || '').toLowerCase() !== 'photo') continue;
            // 背景照片（role:'bg'，做模糊底用的）不能当主槽：
            // 否则画布会按它反推，拖照片改取景也会跑去动背景。
            if (String(l.role || '').toLowerCase() === 'bg') continue;
            return i;
        }
        return -1;
    }

    // 没有 photo 槽位时的兜底：放在“开头的大面积卡纸”之后，避免文字被照片压住。
    function fallbackPhotoIndex(layers) {
        const arr = Array.isArray(layers) ? layers : [];
        let idx = 0;
        for (let i = 0; i < arr.length; i++) {
            const l = arr[i];
            if (!l) continue;
            if (l.type === 'rect') {
                const area = (Number(l.w) || 0) * (Number(l.h) || 0);
                const op = l.fillOpacity == null ? 1 : Number(l.fillOpacity);
                if (area > 0.45 && op > 0.5) idx = i + 1;
            } else if (l.type !== 'photo') break;
        }
        return idx;
    }

    // 背景层能否完整显示：contain 时照片面积 / 槽位面积 = min(rp/rs, rs/rp)。
    // 低于 0.6 说明照片会被缩成一小条、四周露白太多，改走 cover 裁切铺满。
    const BG_AUTO_MIN_COVERAGE = 0.6;
    // fit:auto 横竖不匹配时，照片沿「更宽的那一轴」撑到画布可用范围，每边留 4.5% 画布边距。
    const AUTO_GROW_MARGIN = 0.045;
    function resolvePhotoFit(slot, nw, nh, w, h) {
        const fit = slot && slot.fit;
        if (fit !== 'auto' && fit !== 'smart') return fit === 'contain' ? 'contain' : 'cover';
        if (!(nw > 0) || !(nh > 0) || !(w > 0) || !(h > 0)) return 'cover';
        const rp = nw / nh;
        // fitBasis：指定判定用的槽位比例（归一化 [w,h]），而不是各层自己的槽位。
        // 上下拼的上半背景（整张画布）和下半前景（半高横条）槽位比例不同，
        // 各自判 auto 会一个 contain 一个 cover；统一按画布比例判定，两处就必然一致。
        const basis = slot && slot.fitBasis;
        const rs = basis && basis[0] > 0 && basis[1] > 0 ? basis[0] / basis[1] : w / h;
        const close = Math.min(rp / rs, rs / rp) >= BG_AUTO_MIN_COVERAGE;
        if (fit === 'smart') {
            // smart（机身屏幕槽用）：比例接近（横图进横屏）就铺满屏幕；竖图/方图塞进
            // 横屏这类比例悬殊时完整显示，整张都在屏幕里、不再被裁成一条或只剩上半。
            // 照片转过 90/270 时，可见比例的横竖会互换（横图转 90° 变竖图），判定时
            // 必须按旋转后的有效比例，否则「横图转 90° 塞进横屏」会被误判成 cover 裁成一条。
            const prot = ((Number(slot && slot.photoRot) || 0) % 360 + 360) % 360;
            const quarter = prot === 90 || prot === 270;
            const effRp = quarter ? nh / nw : rp;
            const effClose = Math.min(effRp / rs, rs / effRp) >= BG_AUTO_MIN_COVERAGE;
            return effClose ? 'cover' : 'contain';
        }
        return close ? 'contain' : 'cover';
    }

    // fit:auto 的展示框（像素坐标）：决定照片画多大、裁不裁。
    //  - 横竖接近（覆盖率 ≥ 阈值）：原槽 contain 完整显示（与旧版一致）。
    //  - 横图进竖槽 / 竖图进横槽：不缩在窄槽里显小，也不硬裁得只剩中间一条；
    //    改为把展示框沿照片较宽的那一轴撑到画布可用宽度（保留边距），中心不动、
    //    按原比例完整显示。例：2:3 竖版海报里的 3:2 横图，从 74% 宽撑到约 91% 宽。
    //  - fitBasis / 非 auto：不参与（上下拼要靠统一比例判定）。
    // 返回 { x, y, w, h, fit, grown }；fit 为 null 时调用方按 resolvePhotoFit 判定。
    function autoPhotoBox(slot, nw, nh, W, H) {
        const sx = Number(slot && slot.x) || 0;
        const sy = Number(slot && slot.y) || 0;
        const sw = (Number(slot && slot.w) || 0) * W;
        const sh = (Number(slot && slot.h) || 0) * H;
        const base = { x: sx * W, y: sy * H, w: sw, h: sh, fit: null, grown: false };
        if (!slot || slot.fit !== 'auto' || slot.fitBasis) return base;
        if (!(nw > 0) || !(nh > 0) || !(sw > 0) || !(sh > 0) || !(W > 0) || !(H > 0)) return base;
        const rp = nw / nh, rs = sw / sh;
        if (Math.min(rp / rs, rs / rp) >= BG_AUTO_MIN_COVERAGE) { base.fit = 'contain'; return base; }
        const cx = base.x + sw / 2, cy = base.y + sh / 2;
        let nw2, nh2;
        if (rp > rs) {
            // 横图：横向撑开，高度按原比例（比原槽更矮，不挤占上下文字区）
            const avail = Math.max(sw, 2 * Math.min(cx, W - cx) - 2 * AUTO_GROW_MARGIN * W);
            nw2 = avail; nh2 = nw2 / rp;
        } else {
            // 竖图：纵向撑开，宽度按原比例
            const avail = Math.max(sh, 2 * Math.min(cy, H - cy) - 2 * AUTO_GROW_MARGIN * H);
            nh2 = avail; nw2 = nh2 * rp;
        }
        base.x = cx - nw2 / 2; base.y = cy - nh2 / 2; base.w = nw2; base.h = nh2;
        base.fit = 'contain'; base.grown = true;
        return base;
    }

    // blurScale 只作用于 role:'bg' 的虚化底片：机型卡背景模糊滑块用它把
    // 编译器写死的 blur 倍率化（100% = 1 倍 = 原样）。其它照片槽不受影响。
    function photoSlot(layer, blurScale, bgBrightScale) {
        const src = layer || {};
        let x = clamp01(src.x != null ? src.x : 0.08);
        let y = clamp01(src.y != null ? src.y : 0.08);
        let w = clamp(Number(src.w) || 0.84, 0.02, 1 - x);
        let h = clamp(Number(src.h) || 0.84, 0.02, 1 - y);
        if (!(w > 0.02)) w = Math.max(0.02, 1 - x);
        if (!(h > 0.02)) h = Math.max(0.02, 1 - y);
        const isBg = String(src.role || '').toLowerCase() === 'bg';
        const bright = isBg && bgBrightScale != null && isFinite(Number(bgBrightScale))
            ? Math.max(0, Number(bgBrightScale)) : 1;
        return {
            x, y, w, h,
            // 照片槽可选透明度：剪影里的「屏幕照片」要与机身剪影同淡，别在 16% 的机身上亮一块。
            opacity: src.opacity != null ? clamp01(Number(src.opacity)) : 1,
            radius: Number(src.radius) || 0,
            fit: src.fit === 'auto' ? 'auto' : (src.fit === 'smart' ? 'smart' : (src.fit === 'contain' ? 'contain' : 'cover')),
            fitBasis: Array.isArray(src.fitBasis) && src.fitBasis.length === 2 ? src.fitBasis : null,
            isBg,
            // 虚化底片亮度倍率：1 = 原样（默认），0 = 全黑，2 = 两倍亮；前景照片永远 1。
            bright,
            // 跟随机身联动的屏幕槽（link）：槽位会随机身一起转，但屏幕里的原图要始终正立，
            // drawPhoto 会把槽位旋转从内容角度里抵消（photoRot 仍表示画面最终的可见角度）。
            linked: !!(src.link && src.link.role),
            // 机身屏幕洞（机型卡片）：contain 露出的空位要铺 LCD 熄屏黑底，而不是画布底色。
            // 预设屏幕槽靠 linked 触发黑底；机型卡片不走 link，用显式 lcd 标记。
            lcd: !!(src.lcd),
            // 照片在槽位内部的取景：缩放倍数 + 相对槽宽高的偏移（0 = 居中）。
            // 相机卡片最需要这个——用户想把屏幕里的照片往上挪一点，露出更多天空。
            zoom: clamp(Number(src.zoom) || 1, 0.2, 6),
            // 槽位旋转（度，绕槽中心）：左右拼的机身倒过来时，屏幕里的照片必须一起倒。
            rotate: Number(src.rotate) || 0,
            // 照片内容旋转（度，顺时针，只转槽位里的照片，槽位本身不动）：
            // 上下拼 / 左右拼的每一侧可以单独转自己的照片，互不影响。
            photoRot: ((Number(src.photoRot) || 0) % 360 + 360) % 360,
            // 模糊：做「用照片自己当背景」时用，单位画布像素（<=1 按画布高比例）
            blur: clamp(Number(src.blur) || 0, 0, 120)
                * (isBg && isFinite(blurScale)
                    ? Math.max(0, blurScale) : 1),
            offsetX: clamp(Number(src.offsetX) || 0, -1, 1),
            offsetY: clamp(Number(src.offsetY) || 0, -1, 1)
        };
    }

    // 画布尺寸：默认让 photo 槽位的像素比例 = 照片比例（照片不被拉伸），
    // 再用 maxEdge / maxBase 限制预览/基准分辨率。
    //
    // opts.canvasRatio（"2:3"）是「海报型」边框的逃生口：相机卡片这类构图里照片只占
    // 画面中间一小块屏幕，若还按槽位反推，画布会跟着照片长宽比乱跳——竖图就成了方卡。
    // 给了固定比例就以它为准，槽位仍按自身 x/y/w/h 定位，照片 cover 进去。
    function parseCanvasRatio(v) {
        const m = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(String(v == null ? '' : v));
        if (!m) return 0;
        const a = Number(m[1]), b = Number(m[2]);
        return (a > 0 && b > 0) ? a / b : 0;
    }

    // 机型卡片画布框：卡片按固有条幅（baseW × baseH）构图，用户另选画布比例时
    // 只向外延展纸面，卡片内容仍按原尺寸居中（返回实际画布、基准框与居中偏移）。
    // 这样相机/文字/屏幕照片不会随画布宽高变化被拉伸。
    function deviceCanvasBox(baseW, baseH, targetRatio, maxBase) {
        let bw = Math.max(1, Math.round(Number(baseW) || 1));
        let bh = Math.max(1, Math.round(Number(baseH) || 1));
        let W = bw, H = bh;
        const r = parseCanvasRatio(targetRatio);
        const baseA = bw / bh;
        if (r > 0 && Math.abs(r - baseA) > 0.001) {
            if (r > baseA) W = Math.round(bh * r);
            else H = Math.round(bw / r);
        }
        const cap = Number(maxBase) || 0;
        if (cap > 0 && Math.max(W, H) > cap) {
            const k = cap / Math.max(W, H);
            W = Math.max(1, Math.round(W * k));
            H = Math.max(1, Math.round(H * k));
            bw = Math.max(1, Math.round(bw * k));
            bh = Math.max(1, Math.round(bh * k));
        }
        const offX = Math.max(0, Math.round((W - bw) / 2));
        const offY = Math.max(0, Math.round((H - bh) / 2));
        return { W, H, baseW: bw, baseH: bh, offX, offY };
    }

    function computeFrameSize(photoW, photoH, layers, opts) {
        const arr = Array.isArray(layers) ? layers : [];
        const pi = findPhotoIndex(arr);
        const slot = photoSlot(pi >= 0 ? arr[pi] : null);
        const nw = Math.max(1, Number(photoW) || 1);
        const nh = Math.max(1, Number(photoH) || 1);
        let W = nw / slot.w;
        let H;
        const ratio = parseCanvasRatio(opts && opts.canvasRatio);
        if (ratio) {
            H = W / ratio;
        } else {
            H = W * (slot.w / slot.h) * (nh / nw);
        }
        if (!Number.isFinite(W) || W <= 0) W = 1000;
        if (!Number.isFinite(H) || H <= 0) H = W * (nh / nw);
        const rawCap = Number((opts && (opts.maxEdge || opts.maxBase)) || 0);
        const cap = rawCap > 0 ? rawCap : 0;
        if (cap && Math.max(W, H) > cap) {
            const k = cap / Math.max(W, H);
            W *= k; H *= k;
        }
        return {
            W: Math.max(1, Math.round(W)),
            H: Math.max(1, Math.round(H)),
            slot,
            photoIndex: pi
        };
    }

    // 虚化底片的离屏画布：反复重绘时复用同一张，省得每帧分配几 MB 内存
    let _clampCv = null;
    // 带模糊的 cover 照片：先在离屏画布上按原取景画好照片，再把四周用图像边缘像素
    // 延展成实底，最后带着 ctx.filter=blur 整体贴回槽位。
    // 为什么：ctx.filter 的 blur 会把图像外沿的 alpha 一起虚化，而虚化底片的槽位
    // 和图像外沿是重合的——衰减带里半透明的像素把底下的米色纸露出来，虚化背景
    // 四周就泛出一圈白雾。离屏画布向外多铺 m 像素（实测 Chromium 的 canvas blur
    // 羽化能延伸到 ~3.5×blurPx，取 4×+2 保险），衰减带全落在槽位裁剪区之外，
    // 槽内每一像素都是不透明的照片色；取景、offset 换算（_maxOx/_maxOy）
    // 一像素不动，上下半区仍是同一张照片同一套几何。
    function drawBlurCoverClamped(ctx, img, nw, nh, dx, dy, dw, dh, sx, sy, sw, sh, m) {
        let kx = 1, ky = 1;
        try {
            const t = ctx.getTransform();
            kx = Math.hypot(t.a, t.b) || 1;
            ky = Math.hypot(t.c, t.d) || 1;
        } catch (_) {}
        const rx = sx - m, ry = sy - m, rw = sw + 2 * m, rh = sh + 2 * m;
        const ow = Math.max(1, Math.ceil(rw * kx)), oh = Math.max(1, Math.ceil(rh * ky));
        let octx = null;
        try {
            if (!_clampCv) _clampCv = document.createElement('canvas');
            if (_clampCv.width !== ow || _clampCv.height !== oh) {
                _clampCv.width = ow; _clampCv.height = oh;
            } else {
                const c0 = _clampCv.getContext('2d');
                c0.setTransform(1, 0, 0, 1, 0, 0);
                c0.clearRect(0, 0, ow, oh);
            }
            octx = _clampCv.getContext('2d');
        } catch (_) { octx = null; }
        if (!octx) return false;
        // 离屏坐标直接沿用主画布坐标（平移 + 等比缩放），省得两边换算
        octx.setTransform(kx, 0, 0, ky, -rx * kx, -ry * ky);
        if ('imageSmoothingQuality' in octx) octx.imageSmoothingQuality = 'high';
        // 1) 照片本体：与原 cover + offset 完全一致的取景
        octx.drawImage(img, dx, dy, dw, dh);
        // 2) 四边 + 四角：用图像最外一圈像素拉成实底（9 宫格外扩），保证离屏画布
        //    在整个 [rx,ry,rw,rh] 里不透明，模糊时往外采样的都是照片自己的延展色
        const ix0 = Math.max(rx, dx), ix1 = Math.min(rx + rw, dx + dw);
        const iy0 = Math.max(ry, dy), iy1 = Math.min(ry + rh, dy + dh);
        const pad = 0.5; // 相邻块多叠半像素，避免小数坐标的亚像素缝
        if (dx > rx) octx.drawImage(img, 0, 0, 1, nh, rx, iy0, dx - rx + pad, iy1 - iy0);
        if (dx + dw < rx + rw) octx.drawImage(img, nw - 1, 0, 1, nh, dx + dw - pad, iy0, rx + rw - (dx + dw) + pad, iy1 - iy0);
        if (dy > ry) octx.drawImage(img, 0, 0, nw, 1, ix0, ry, ix1 - ix0, dy - ry + pad);
        if (dy + dh < ry + rh) octx.drawImage(img, 0, nh - 1, nw, 1, ix0, dy + dh - pad, ix1 - ix0, ry + rh - (dy + dh) + pad);
        if (dx > rx && dy > ry) octx.drawImage(img, 0, 0, 1, 1, rx, ry, dx - rx + pad, dy - ry + pad);
        if (dx + dw < rx + rw && dy > ry) octx.drawImage(img, nw - 1, 0, 1, 1, dx + dw - pad, ry, rx + rw - (dx + dw) + pad, dy - ry + pad);
        if (dx > rx && dy + dh < ry + rh) octx.drawImage(img, 0, nh - 1, 1, 1, rx, dy + dh - pad, dx - rx + pad, ry + rh - (dy + dh) + pad);
        if (dx + dw < rx + rw && dy + dh < ry + rh) octx.drawImage(img, nw - 1, nh - 1, 1, 1, dx + dw - pad, dy + dh - pad, rx + rw - (dx + dw) + pad, ry + rh - (dy + dh) + pad);
        // 3) 带着当前 ctx 的 blur 滤镜贴回槽位（槽位 clip 仍在）
        ctx.drawImage(_clampCv, rx, ry, ow / kx, oh / ky);
        return true;
    }

    // 把照片 cover/contain 画进槽位（带圆角裁剪）
    function drawPhoto(ctx, img, W, H, slot) {
        if (!img) return;
        const nw = img.naturalWidth || img.width || 0;
        const nh = img.naturalHeight || img.height || 0;
        if (!nw || !nh) return;
        // fit:auto 横竖不匹配时展示框会撑大（见 autoPhotoBox）；槽位几何全部用展示框算。
        const pbox = autoPhotoBox(slot, nw, nh, W, H);
        let x = pbox.x, y = pbox.y, w = pbox.w, h = pbox.h;
        if (W > 0 && H > 0) slot._drawRect = { x, y, w, h };
        if (w <= 0 || h <= 0) return;
        // 背景 auto：照片放得下就整张显示，放不下（会缩成一条）就裁切铺满。
        const fit = pbox.fit || resolvePhotoFit(slot, nw, nh, w, h);
        // 完整显示时四周可能留一点白：用同一张照片铺一层同倍虚化的延展垫底（仅限
        // 虚化背景底片 role:'bg'）。机身屏幕槽走「原图优先」：完整显示原图、绝不裁切，
        // 也不拿虚化/同图填充去伪造留白；机身随图转向后屏幕本身就是竖槽，原图自然铺满。
        if (fit === 'contain' && slot.isBg) {
            drawPhoto(ctx, img, W, H, Object.assign({}, slot, { fit: 'cover', isBg: false }));
        }
        // 槽位带 rotate 时（左右拼的倒置机身），整槽绕中心转，照片跟着倒过去。
        // 转了之后槽内坐标从 (0,0) 起算，后面的 cover/偏移公式原样可用。
        const rot = Number(slot.rotate) || 0;
        ctx.save();
        try {
            if (slot.opacity != null && slot.opacity < 1) ctx.globalAlpha = clamp01(slot.opacity);
            beginRotate(ctx, x, y, w, h, rot);
            const bx = rot ? 0 : x, by = rot ? 0 : y;
            roundRectPath(ctx, bx, by, w, h, radiusPx(slot.radius, w, h));
            ctx.clip();
            // 机身素材的屏幕是「纯透明洞」（alpha=0），不是自带黑底的 LCD。
            // 照片 contain 缩小后，洞里漏出的会是画布底色（米色/白），不像相机。
            // 所以联动屏幕槽先铺一层真实 LCD 熄屏底：深黑渐变 + 极淡玻璃反光，
            // 再把完整原图叠上去——未填满的地方就是相机自己的黑屏，全机型通吃。
            // 普通边框的非联动照片槽不铺，继续露画布底色（它们底下本来就没有屏幕）。
            // 机型卡片屏幕洞用 lcd 标记（不走 link）同样铺底，让 contain 留白像真相机黑屏。
            if (slot.linked || slot.lcd) {
                const lcd = ctx.createLinearGradient(bx, by, bx + w * 0.35, by + h);
                lcd.addColorStop(0, '#131820');
                lcd.addColorStop(0.45, '#080b0f');
                lcd.addColorStop(1, '#030405');
                ctx.fillStyle = lcd;
                ctx.fillRect(bx, by, w, h);
                // 一道斜向玻璃反光，淡到几乎看不见，但能读出「这是屏幕不是洞」。
                const sheen = ctx.createLinearGradient(bx, by, bx + w, by + h * 0.55);
                sheen.addColorStop(0, 'rgba(255,255,255,0.055)');
                sheen.addColorStop(0.3, 'rgba(255,255,255,0.012)');
                sheen.addColorStop(0.31, 'rgba(255,255,255,0)');
                sheen.addColorStop(1, 'rgba(255,255,255,0)');
                ctx.fillStyle = sheen;
                ctx.fillRect(bx, by, w, h);
            }
            const zoom = slot.zoom || 1;
            // 模糊值 <=1 按画布高比例算（0.02 ≈ 画布高 2%），>1 按像素。
            // 写死像素的话，预览 400px 和导出 4000px 会是两种模糊程度。
            const blurPx = slot.blur > 0 ? (slot.blur <= 1 ? slot.blur * H : slot.blur) : 0;
            const filters = [];
            if (blurPx > 0) filters.push('blur(' + blurPx + 'px)');
            // 虚化底片亮度（机型卡「背景亮度」滑杆）：默认 1 时不入滤镜串，旧渲染逐像素不变。
            const bright = Number(slot.bright);
            if (isFinite(bright) && Math.abs(bright - 1) > 1e-6) filters.push('brightness(' + Math.max(0, bright) + ')');
            ctx.filter = filters.length ? filters.join(' ') : 'none';
            const ox = clamp(Number(slot.offsetX) || 0, -1, 1);
            const oy = clamp(Number(slot.offsetY) || 0, -1, 1);
            // linked 屏幕槽：机身/槽位转了 rotate，画面仍按 photoRot 的可见角度正立呈现，
            // 所以槽内实际要转的角 = photoRot - slot.rotate（默认 0 → 跟着抵消成 0° 正立）。
            const rawProt = ((Number(slot.photoRot) || 0) % 360 + 360) % 360;
            const prot = slot.linked ? ((rawProt - rot) % 360 + 360) % 360 : rawProt;
            const draw = (dw, dh) => {
                // 偏移按「还能挪多少」算：±1 = 照片边缘正好贴到槽边。
                // 用槽宽比例算会挪过头，屏幕边上就漏出底色了。
                const maxOx = Math.max(0, (dw - w) / 2);
                const maxOy = Math.max(0, (dh - h) / 2);
                // 拖拽换算要用：画布像素 → offset（-1..1）的分母
                slot._maxOx = maxOx;
                slot._maxOy = maxOy;
                ctx.drawImage(img,
                    bx + (w - dw) / 2 + ox * maxOx,
                    by + (h - dh) / 2 + oy * maxOy,
                    dw, dh);
            };
            let done = false;
            // 虚化底片（cover + blur，未旋转）：走边缘延展的离屏路径，避免四周泛白
            if (blurPx > 0 && !rot && !prot && fit !== 'contain' && typeof document !== 'undefined') {
                const s = Math.max(w / nw, h / nh) * zoom;
                const dw = nw * s, dh = nh * s;
                const maxOx = Math.max(0, (dw - w) / 2);
                const maxOy = Math.max(0, (dh - h) / 2);
                slot._maxOx = maxOx;
                slot._maxOy = maxOy;
                const dx = bx + (w - dw) / 2 + ox * maxOx;
                const dy = by + (h - dh) / 2 + oy * maxOy;
                const m = Math.ceil(blurPx * 4) + 2;
                done = drawBlurCoverClamped(ctx, img, nw, nh, dx, dy, dw, dh, bx, by, w, h, m);
            }
            if (!done) {
                if (!prot) {
                    // 没转：与旧版逐像素一致
                    if (fit === 'contain') {
                        const s = Math.min(w / nw, h / nh) * zoom;
                        draw(nw * s, nh * s);
                    } else {
                        const s = Math.max(w / nw, h / nh) * zoom;
                        draw(nw * s, nh * s);
                    }
                } else {
                    // 照片在槽位里绕中心转 prot 度：先按旋转后的外接框算铺满/完整显示的倍率，
                    // 保证 cover 时四角不露底、contain 时整张都在槽内，再以槽心为轴画。
                    // 270° 折成 -90° 再转，四分之一圈/半圈都是干净的弧度
                    const rad = (prot > 180 ? prot - 360 : prot) * Math.PI / 180;
                    const ca = Math.abs(Math.cos(rad));
                    const sa = Math.abs(Math.sin(rad));
                    const boxW = nw * ca + nh * sa;
                    const boxH = nw * sa + nh * ca;
                    const k = (fit === 'contain'
                        ? Math.min(w / boxW, h / boxH)
                        : Math.max(w / boxW, h / boxH)) * zoom;
                    // 偏移分母按旋转后照片的外接框（铺在槽位平面上的实际宽高）算
                    const aw = boxW * k, ah = boxH * k;
                    const maxOx = Math.max(0, (aw - w) / 2);
                    const maxOy = Math.max(0, (ah - h) / 2);
                    slot._maxOx = maxOx;
                    slot._maxOy = maxOy;
                    // 缓存命中（浏览器）：缓存位图已是「转正」的外接框，直接缩放 drawImage，
                    // 省掉每次重绘的 ctx.rotate + 大图重采样。视觉与下面的实时路径一致。
                    const cached = getRotatedBitmap(img, prot, nw, nh);
                    if (cached && cached.canvas) {
                        ctx.drawImage(cached.canvas,
                            bx + (w - aw) / 2 + ox * maxOx,
                            by + (h - ah) / 2 + oy * maxOy,
                            aw, ah);
                    } else {
                        // fallback（Node mock / 缓存失败）：原实时旋转路径，逐像素等价。
                        const dw = nw * k, dh = nh * k;
                        ctx.translate(bx + w / 2 + ox * maxOx, by + h / 2 + oy * maxOy);
                        ctx.rotate(rad);
                        ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
                    }
                }
            }
        } finally { ctx.restore(); }
    }

    // 预览合成：返回 canvas；与引擎使用同一套尺寸/槽位/图层顺序。
    function renderToCanvas(doc, img, opts) {
        if (!img) return null;
        const layers = Array.isArray(doc) ? doc
            : (doc && Array.isArray(doc.layers) ? doc.layers
                : (doc && Array.isArray(doc.aiLayers) ? doc.aiLayers : []));
        const nw = img.naturalWidth || img.width || 0;
        const nh = img.naturalHeight || img.height || 0;
        if (!nw || !nh) return null;
        const size = computeFrameSize(nw, nh, layers, opts || {});
        const cv = document.createElement('canvas');
        cv.width = size.W; cv.height = size.H;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = (opts && opts.background) || (doc && doc.aiBackground) || '#ffffff';
        ctx.fillRect(0, 0, size.W, size.H);
        const pi = size.photoIndex >= 0 ? size.photoIndex : fallbackPhotoIndex(layers);
        render(ctx, layers.slice(0, pi), size.W, size.H, null);
        drawPhoto(ctx, img, size.W, size.H, size.slot);
        render(ctx, layers.slice(pi + 1), size.W, size.H, null);
        return cv;
    }

    return {
        TYPES, BRAND_STYLES, brandPrefix, normalize, withAlpha, drawLayer, drawText, textLayout, render, loadImage, forgetImage,
        findPhotoIndex, findPhotoIndexes, fallbackPhotoIndex, photoSlot, resolvePhotoFit, autoPhotoBox, BG_AUTO_MIN_COVERAGE,
        computeFrameSize, deviceCanvasBox, drawPhoto, renderToCanvas, parseCanvasRatio, preloadImages,
        layerBounds, hitTest, layerCenter, moveLayer, setLayerCenter, scaleLayer,
        clearRotationCache
    };
});
