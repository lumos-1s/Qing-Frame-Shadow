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
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const TYPES = ['rect', 'circle', 'line', 'text', 'image', 'photo'];
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const clamp01 = (v) => clamp(Number(v) || 0, 0, 1);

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

        const measure = (s) => {
            ctx.font = font();
            ctx.textAlign = 'left';
            // 整串测量：保留连字/emoji 组合/阿拉伯文 shaping；字距按字符数线性叠加
            const n = Array.from(s).length;
            return Math.max(0, ctx.measureText(s).width + tracking * Math.max(0, n - 1));
        };
        const wrap = (maxW) => {
            const lines = [];
            let cur = '';
            for (const ch of Array.from(text)) {
                if (ch === '\n') { lines.push(cur); cur = ''; continue; }
                const test = cur + ch;
                if (cur && measure(test) > maxW) { lines.push(cur); cur = ch; }
                else cur = test;
            }
            if (cur || !lines.length) lines.push(cur);
            return lines;
        };
        const truncate = (line, maxW) => {
            if (measure(line) <= maxW + 0.5) return line;
            const ell = '…';
            let out = '';
            for (const ch of Array.from(line)) {
                if (measure(out + ch + ell) > maxW) break;
                out += ch;
            }
            return out ? out + ell : '';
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
            const tooWide = lines.some((ln) => measure(ln) > maxW + 0.5);
            const tooMany = lines.length > maxLines;
            const lineH = size * 1.25;
            const blockH = (lines.length - 1) * lineH + size * 1.15;
            if (!tooWide && !tooMany && blockH <= H * 0.96) break;
            size *= 0.85;
            if (size <= 6) { size = 6; break; }
        }
        lines = wrap(maxW);
        if (lines.length > maxLines) lines.length = maxLines;
        lines = lines.map((ln) => truncate(ln, maxW)).filter((ln, i) => ln || i === 0);
        if (!lines.length) return null;

        const lineH = size * 1.25;
        const minY = size * 0.95;          // 预留 ascender
        const maxY = H - size * 0.25;      // 预留 descender，避免基线贴底被裁
        const firstY = clamp(y - (lines.length - 1) * lineH / 2, minY, Math.max(minY, maxY - (lines.length - 1) * lineH));
        const perLine = lines.map((ln, i) => {
            const w = measure(ln);
            let sx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
            if (!l.allowBleed) sx = w <= W ? clamp(sx, 0, W - w) : 0;
            return { text: ln, x: sx, w, y: clamp(firstY + i * lineH, minY, maxY) };
        });
        const left = Math.min(...perLine.map((p) => p.x));
        const right = Math.max(...perLine.map((p) => p.x + p.w));
        const top = firstY - size * 0.95;
        const bottom = (perLine.length - 1) * lineH + firstY + size * 0.25;
        return {
            x, y, align, size, font: font(), weight, fontFamily, tracking,
            opacity: l.opacity != null ? clamp01(l.opacity) : 1,
            color: l.color || '#ffffff',
            lines, perLine, lineH, firstY, minY, maxY, maxW,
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
                if (!m.tracking) {
                    // 没有额外字距时整行绘制，浏览器保留连字与组合字符
                    ctx.fillText(p.text, p.x, p.y);
                    continue;
                }
                let cx = p.x;
                for (const ch of Array.from(p.text)) {
                    ctx.fillText(ch, cx, p.y);
                    cx += ctx.measureText(ch).width + m.tracking;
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
    function resolvePhotoFit(slot, nw, nh, w, h) {
        const fit = slot && slot.fit;
        if (fit !== 'auto') return fit === 'contain' ? 'contain' : 'cover';
        if (!(nw > 0) || !(nh > 0) || !(w > 0) || !(h > 0)) return 'cover';
        const rp = nw / nh;
        // fitBasis：指定判定用的槽位比例（归一化 [w,h]），而不是各层自己的槽位。
        // 上下拼的上半背景（整张画布）和下半前景（半高横条）槽位比例不同，
        // 各自判 auto 会一个 contain 一个 cover；统一按画布比例判定，两处就必然一致。
        const basis = slot && slot.fitBasis;
        const rs = basis && basis[0] > 0 && basis[1] > 0 ? basis[0] / basis[1] : w / h;
        return Math.min(rp / rs, rs / rp) >= BG_AUTO_MIN_COVERAGE ? 'contain' : 'cover';
    }

    // blurScale 只作用于 role:'bg' 的虚化底片：机型卡背景模糊滑块用它把
    // 编译器写死的 blur 倍率化（100% = 1 倍 = 原样）。其它照片槽不受影响。
    function photoSlot(layer, blurScale) {
        const src = layer || {};
        let x = clamp01(src.x != null ? src.x : 0.08);
        let y = clamp01(src.y != null ? src.y : 0.08);
        let w = clamp(Number(src.w) || 0.84, 0.02, 1 - x);
        let h = clamp(Number(src.h) || 0.84, 0.02, 1 - y);
        if (!(w > 0.02)) w = Math.max(0.02, 1 - x);
        if (!(h > 0.02)) h = Math.max(0.02, 1 - y);
        return {
            x, y, w, h,
            radius: Number(src.radius) || 0,
            fit: src.fit === 'auto' ? 'auto' : (src.fit === 'contain' ? 'contain' : 'cover'),
            fitBasis: Array.isArray(src.fitBasis) && src.fitBasis.length === 2 ? src.fitBasis : null,
            isBg: String(src.role || '').toLowerCase() === 'bg',
            // 照片在槽位内部的取景：缩放倍数 + 相对槽宽高的偏移（0 = 居中）。
            // 相机卡片最需要这个——用户想把屏幕里的照片往上挪一点、露出更多天空。
            zoom: clamp(Number(src.zoom) || 1, 0.2, 6),
            // 槽位旋转（度，绕槽中心）：左右拼的机身倒过来时，屏幕里的照片必须一起倒。
            rotate: Number(src.rotate) || 0,
            // 照片内容旋转（度，顺时针，只转槽位里的照片，槽位本身不动）：
            // 上下拼 / 左右拼的每一侧可以单独转自己的照片，互不影响。
            photoRot: ((Number(src.photoRot) || 0) % 360 + 360) % 360,
            // 模糊：做「用照片自己当背景」时用，单位画布像素（<=1 按画布高比例）
            blur: clamp(Number(src.blur) || 0, 0, 120)
                * (String(src.role || '').toLowerCase() === 'bg' && isFinite(blurScale)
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
        const x = slot.x * W, y = slot.y * H, w = slot.w * W, h = slot.h * H;
        if (w <= 0 || h <= 0) return;
        // 背景 auto：照片放得下就整张显示，放不下（会缩成一条）就裁切铺满。
        const fit = resolvePhotoFit(slot, nw, nh, w, h);
        // 完整显示时四周可能留一点白：先用同一张照片铺一层同倍虚化的延展垫底，
        // 留白处就是同图的柔和外沿，不是画布底色。cover 时本来就铺满，无需垫底。
        if (slot.isBg && fit === 'contain') {
            drawPhoto(ctx, img, W, H, Object.assign({}, slot, { fit: 'cover', isBg: false }));
        }
        // 槽位带 rotate 时（左右拼的倒置机身），整槽绕中心转，照片跟着倒过去。
        // 转了之后槽内坐标从 (0,0) 起算，后面的 cover/偏移公式原样可用。
        const rot = Number(slot.rotate) || 0;
        ctx.save();
        try {
            beginRotate(ctx, x, y, w, h, rot);
            const bx = rot ? 0 : x, by = rot ? 0 : y;
            roundRectPath(ctx, bx, by, w, h, radiusPx(slot.radius, w, h));
            ctx.clip();
            // 这里刻意不铺底色：机型卡片把机身画在照片**之前**，照片缩小时
            // 露出来的就是相机屏幕本身（黑屏 + 反光），比人造的黑底/白底都真。
            // 普通边框底下没有图，露画布底色——那是它们自己的事，不在这里兜。
            const zoom = slot.zoom || 1;
            // 模糊值 <=1 按画布高比例算（0.02 ≈ 画布高 2%），>1 按像素。
            // 写死像素的话，预览 400px 和导出 4000px 会是两种模糊程度。
            const blurPx = slot.blur > 0 ? (slot.blur <= 1 ? slot.blur * H : slot.blur) : 0;
            ctx.filter = blurPx > 0 ? 'blur(' + blurPx + 'px)' : 'none';
            const ox = clamp(Number(slot.offsetX) || 0, -1, 1);
            const oy = clamp(Number(slot.offsetY) || 0, -1, 1);
            const prot = ((Number(slot.photoRot) || 0) % 360 + 360) % 360;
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
                    const dw = nw * k, dh = nh * k;
                    // 偏移分母按旋转后照片的外接框（铺在槽位平面上的实际宽高）算
                    const aw = boxW * k, ah = boxH * k;
                    const maxOx = Math.max(0, (aw - w) / 2);
                    const maxOy = Math.max(0, (ah - h) / 2);
                    slot._maxOx = maxOx;
                    slot._maxOy = maxOy;
                    ctx.translate(bx + w / 2 + ox * maxOx, by + h / 2 + oy * maxOy);
                    ctx.rotate(rad);
                    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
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
        TYPES, normalize, withAlpha, drawLayer, drawText, textLayout, render, loadImage, forgetImage,
        findPhotoIndex, findPhotoIndexes, fallbackPhotoIndex, photoSlot, resolvePhotoFit, BG_AUTO_MIN_COVERAGE,
        computeFrameSize, deviceCanvasBox, drawPhoto, renderToCanvas, parseCanvasRatio, preloadImages,
        layerBounds, hitTest, layerCenter, moveLayer, setLayerCenter, scaleLayer
    };
});
