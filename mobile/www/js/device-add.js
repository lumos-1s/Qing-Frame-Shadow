'use strict';
/* 添加机型（手机端）：白底机身图 → 抠底 → 点三个角框出屏幕 → 挖空屏幕 →
   生成一版经典机型模板。版式编译、EXIF 回填、套用仍走 mobile.js 与
   shared/device-layouts.js，这里只负责「像素 → 模板层」这一段。
   桌面端的重框 / 原件缓存不在手机范围：手机只新建，不覆盖内置机型。 */
(function () {
    // 机身图先在 1800px 内工作：手机相册常见 24MP，整张做洪水填充会占几百 MB；
    // 机型卡最终只占 2:3 画布的 80%，1800px 足够 2000px 长边导出。
    const MAX_WORK_W = 1800;
    // 素材上限（data URL 字符数）。localStorage 一般 5MB，留足模板与草稿的空间。
    const MAX_ASSET = 1800000;
    const MAX_THUMB = 70000;

    function boxOf(pts) {
        if (!Array.isArray(pts) || !pts.length) return null;
        const xs = pts.map((p) => Number(p && p.x) || 0);
        const ys = pts.map((p) => Number(p && p.y) || 0);
        const x = Math.min.apply(null, xs), y = Math.min.apply(null, ys);
        return { x, y, w: Math.max.apply(null, xs) - x, h: Math.max.apply(null, ys) - y };
    }

    /* 纯色底 → 透明。与桌面 app-device-panel.js 的 _deviceCutBackground 同一套规则：
       容差跟着四边噪点走；中心被误判成背景时逐档收紧；边缘一圈半透明 + 1px 羽化。
       原图已经带透明底（抠过）就直接跳过，免得把机身当背景啃掉。 */
    function cutBackground(cv) {
        const W = cv.width, H = cv.height;
        if (!W || !H) return false;
        const g = cv.getContext('2d', { willReadFrequently: true });
        let id;
        try { id = g.getImageData(0, 0, W, H); } catch (_) { return false; }
        const d = id.data;
        const lum = (p) => d[p * 4] * .299 + d[p * 4 + 1] * .587 + d[p * 4 + 2] * .114;

        const border = [];
        let clear = 0;
        for (let x = 0; x < W; x++) {
            for (const p of [x, (H - 1) * W + x]) {
                border.push(lum(p));
                if (d[p * 4 + 3] < 8) clear++;
            }
        }
        for (let y = 0; y < H; y++) {
            for (const p of [y * W, y * W + W - 1]) {
                border.push(lum(p));
                if (d[p * 4 + 3] < 8) clear++;
            }
        }
        // 四边大半已经是透明像素：这张图抠过底了，再抠只会伤到机身边缘
        if (clear > border.length * 0.5) return false;

        border.sort((a, b) => a - b);
        const ref = border[border.length >> 1];
        const mad = border.map((v) => Math.abs(v - ref)).sort((a, b) => a - b)[border.length >> 1] || 0;
        const first = Math.max(3, Math.min(10, 2 + mad * 4));

        const fill = (tol) => {
            const bg = new Uint8Array(W * H);
            // 用定长 Int32Array 当栈：白底图整片连通，JS 数组 push 到几百万项会反复扩容。
            const stack = new Int32Array(W * H);
            let top = 0;
            const near = (p) => Math.abs(lum(p) - ref) <= tol;
            const seed = (x, y) => {
                const p = y * W + x;
                if (!bg[p] && near(p)) { bg[p] = 1; stack[top++] = p; }
            };
            for (let x = 0; x < W; x++) { seed(x, 0); seed(x, H - 1); }
            for (let y = 0; y < H; y++) { seed(0, y); seed(W - 1, y); }
            while (top) {
                const p = stack[--top], x = p % W, y = (p - x) / W;
                if (x > 0) {
                    const q = p - 1;
                    if (!bg[q] && near(q)) { bg[q] = 1; stack[top++] = q; }
                }
                if (x < W - 1) {
                    const q = p + 1;
                    if (!bg[q] && near(q)) { bg[q] = 1; stack[top++] = q; }
                }
                if (y > 0) {
                    const q = p - W;
                    if (!bg[q] && near(q)) { bg[q] = 1; stack[top++] = q; }
                }
                if (y < H - 1) {
                    const q = p + W;
                    if (!bg[q] && near(q)) { bg[q] = 1; stack[top++] = q; }
                }
            }
            return bg;
        };
        const mid = ((H >> 1) * W) + (W >> 1);
        let bg = null;
        for (const tol of [first, 2, 1, 0]) {
            const mask = fill(tol);
            if (!mask[mid]) { bg = mask; break; }
        }
        if (!bg) return false;

        // 贴着机身的背景像素：只让这一两圈参与羽化，整片背景入队太费内存
        const RIM = 2, RAMP = 18;
        const dist = new Uint8Array(W * H).fill(255);
        const q = [];
        for (let p = 0; p < W * H; p++) {
            if (!bg[p]) continue;
            const x = p % W, y = (p - x) / W;
            if ((x > 0 && !bg[p - 1]) || (x < W - 1 && !bg[p + 1])
                || (y > 0 && !bg[p - W]) || (y < H - 1 && !bg[p + W])) {
                dist[p] = 0; q.push(p);
            }
        }
        for (let head = 0; head < q.length; head++) {
            const p = q[head], dd = dist[p];
            if (dd >= RIM) continue;
            const x = p % W, y = (p - x) / W;
            const nb = [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1,
                y > 0 ? p - W : -1, y < H - 1 ? p + W : -1];
            for (const n of nb) {
                if (n < 0 || dist[n] <= dd + 1) continue;
                dist[n] = dd + 1; q.push(n);
            }
        }
        const alpha = new Uint8Array(W * H);
        for (let p = 0; p < W * H; p++) {
            if (bg[p]) continue;
            const a = d[p * 4 + 3];
            if (dist[p] <= RIM) {
                const ramp = Math.max(0, Math.min(1, (ref - lum(p)) / RAMP));
                alpha[p] = Math.round(a * (0.12 + 0.88 * ramp));
            } else alpha[p] = a;
        }
        const soft = new Uint8Array(alpha);
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const p = y * W + x;
                if (bg[p] || dist[p] > RIM + 1) continue;
                let s = 0, n = 0;
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const nx = x + dx, ny = y + dy;
                        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                        s += alpha[ny * W + nx]; n++;
                    }
                }
                soft[p] = Math.round(s / n);
            }
        }
        for (let p = 0; p < W * H; p++) d[p * 4 + 3] = bg[p] ? 0 : soft[p];
        g.putImageData(id, 0, 0);
        return true;
    }

    function alphaBox(g, W, H) {
        const d = g.getImageData(0, 0, W, H).data;
        let x0 = W, y0 = H, x1 = -1, y1 = -1;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                if (d[(y * W + x) * 4 + 3] > 8) {
                    if (x < x0) x0 = x;
                    if (x > x1) x1 = x;
                    if (y < y0) y0 = y;
                    if (y > y1) y1 = y;
                }
            }
        }
        if (x1 < 0 || y1 < 0) return null;
        return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    }

    function cropCanvas(src, x, y, w, h) {
        const out = document.createElement('canvas');
        out.width = w; out.height = h;
        out.getContext('2d').drawImage(src, -x, -y);
        return out;
    }

    function resizeCanvas(src, w) {
        const h = Math.max(1, Math.round(src.height * (w / src.width)));
        const out = document.createElement('canvas');
        out.width = w; out.height = h;
        const g = out.getContext('2d');
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(src, 0, 0, w, h);
        return out;
    }

    function encode(cv, type, quality) {
        try { return cv.toDataURL(type, quality); } catch (_) { return ''; }
    }

    // 机身素材：优先 WebP（带 alpha、体积只有 PNG 的几分之一），不支持时回落 PNG。
    function encodeAsset(cv) {
        let url = encode(cv, 'image/webp', 0.92);
        if (!url || url.indexOf('data:image/webp') !== 0) url = encode(cv, 'image/png');
        return url || '';
    }

    function fitAsset(src) {
        let cur = src;
        let url = encodeAsset(cur);
        // 超大图按 0.82 逐档缩，直到回到存储预算内；缩到 640px 还超就接受现状，
        // 上层会按 data URL 长度给出「换一张小图」的提示。
        while (url.length > MAX_ASSET && cur.width > 640) {
            cur = resizeCanvas(cur, Math.max(640, Math.round(cur.width * 0.82)));
            url = encodeAsset(cur);
        }
        return { canvas: cur, url };
    }

    function makeThumb(cv) {
        const max = 300;
        const k = Math.min(1, max / Math.max(cv.width, cv.height));
        const tw = Math.max(1, Math.round(cv.width * k));
        const th = Math.max(1, Math.round(cv.height * k));
        const out = document.createElement('canvas');
        out.width = tw; out.height = th;
        const g = out.getContext('2d');
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(cv, 0, 0, tw, th);
        let url = encode(out, 'image/webp', 0.8);
        if (!url || url.indexOf('data:image/webp') !== 0) url = encode(out, 'image/png');
        if (url.length > MAX_THUMB) url = encode(out, 'image/webp', 0.6) || url;
        return url || '';
    }

    /**
     * @param {{image: HTMLCanvasElement|HTMLImageElement, pts: Array<{x:number,y:number}>, name?: string}} opts
     * @returns {{layers:Array, size:{w:number,h:number}, asset:string, thumb:string, name:string, screen:Object}|null}
     */
    function build(opts) {
        const o = opts || {};
        const img = o.image;
        const rawPts = Array.isArray(o.pts) ? o.pts.slice(0, 3) : [];
        if (!img || rawPts.length < 3) return null;
        const SW = img.naturalWidth || img.width || 0;
        const SH = img.naturalHeight || img.height || 0;
        if (!SW || !SH) return null;
        // 点存的是原图坐标；工作画布缩到 1800px 内后同步缩放，框选比例不变。
        const k = Math.min(1, MAX_WORK_W / SW);
        const W = Math.max(1, Math.round(SW * k));
        const H = Math.max(1, Math.round(SH * k));
        const pts = rawPts.map((p) => ({ x: (Number(p && p.x) || 0) * k, y: (Number(p && p.y) || 0) * k }));
        const box = boxOf(pts);
        if (!box || box.w < 8 || box.h < 8) return null;

        const work = document.createElement('canvas');
        work.width = W; work.height = H;
        const g = work.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, W, H);
        cutBackground(work);

        const solid = alphaBox(g, W, H);
        if (!solid) return null;
        // 点歪了也不让照片露到机身轮廓外：屏幕框夹进机身外接框
        const bb = {
            x: Math.max(box.x, solid.x),
            y: Math.max(box.y, solid.y)
        };
        bb.w = Math.min(box.x + box.w, solid.x + solid.w) - bb.x;
        bb.h = Math.min(box.y + box.h, solid.y + solid.h) - bb.y;
        if (bb.w < 8 || bb.h < 8) return null;

        g.globalCompositeOperation = 'destination-out';
        g.fillRect(bb.x, bb.y, bb.w, bb.h);
        g.globalCompositeOperation = 'source-over';

        const cut = cropCanvas(work, solid.x, solid.y, solid.w, solid.h);
        const fitted = fitAsset(cut);
        if (!fitted.url) return null;
        const out = fitted.canvas;
        const bw = out.width, bh = out.height;
        const thumb = makeThumb(out);

        const name = String(o.name || '').trim() || '我的机型';
        // 与桌面 _deviceBuild 同一套 2:3 画布换算：机身宽 80%，竖直居中
        const IW = .80;
        const IH = IW * (bh / bw) / 1.5;
        const IX = .10;
        const IY = .40 - IH / 2;
        const px = IX + IW * ((bb.x - solid.x) / solid.w);
        const pw = IW * (bb.w / solid.w);
        const py = IY + IH * ((bb.y - solid.y) / solid.h);
        const ph = IH * (bb.h / solid.h);
        const ty = IY + IH + .062;
        const r4 = (v) => Math.round(v * 10000) / 10000;
        const ls = Math.max(.08, Math.min(.2, 3.2 / Math.max(6, name.length)));

        const layers = [
            { type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#F7F4EC' },
            { type: 'text', x: .5, y: .070, text: name, size: .019, color: '#202523',
                align: 'center', weight: 600, letterSpacing: ls,
                maxW: .88, maxLines: 1, bind: 'device.name' },
            { type: 'line', x1: .24, y1: .098, x2: .76, y2: .098, color: '#D6D0C2', width: 1 },
            { type: 'photo', x: r4(px), y: r4(py), w: r4(pw), h: r4(ph),
                radius: .002, fit: 'cover' },
            { type: 'rect', x: r4(px), y: r4(py), w: r4(pw), h: r4(ph),
                radius: .002, fill: '#000000', fillOpacity: .05 },
            // src 由上层换成稳定的 qfmdev:<id>，渲染时再解析成 data URL
            { type: 'image', src: fitted.url, x: IX, y: r4(IY), w: IW, h: r4(IH) },
            { type: 'text', x: .5, y: r4(ty), text: 'f/4.5 · 1/160 s · ISO 100', size: .014,
                color: '#4A524C', align: 'center', weight: 500, letterSpacing: .02,
                maxW: .8, maxLines: 1, bind: 'exif.spec',
                placeholder: 'f/4.5 · 1/160 s · ISO 100' },
            { type: 'text', x: .5, y: r4(ty + .028), text: '2026.12', size: .012,
                color: '#8C9289', align: 'center', weight: 400, letterSpacing: .08,
                maxW: .6, maxLines: 1, bind: 'exif.date',
                place: '', placeholder: '2026.12' }
        ];

        return {
            layers,
            size: { w: bw, h: bh },
            asset: fitted.url,
            thumb,
            name,
            screen: {
                x: Math.round((bb.x - solid.x) * bw / solid.w),
                y: Math.round((bb.y - solid.y) * bh / solid.h),
                w: Math.round(bb.w * bw / solid.w),
                h: Math.round(bb.h * bh / solid.h)
            },
            source: { w: SW, h: SH },
            work: { w: W, h: H }
        };
    }

    window.QF_DeviceBuilder = { build, boxOf, cutBackground, MAX_WORK_W, MAX_ASSET };
})();
