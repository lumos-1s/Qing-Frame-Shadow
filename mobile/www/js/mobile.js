'use strict';
/* 手机版：导入 → 选风格 → 引擎渲染 → 保存/分享；拼图 / 调色 / 切图。 */
(function () {
    const panel = document.getElementById('panel');
    const canvas = document.getElementById('previewCanvas');
    const stageEmpty = document.getElementById('stageEmpty');
    const toast = document.getElementById('toast');
    const A = window.App;
    const state = {
        image: null, images: [], preset: null, template: window.qfsNative.defaultTemplate(),
        page: 'home', homeQuery: '', homeTag: 'all',
        tab: 'style', editSub: 'border', selectedElement: '', editingText: null,
        selectedLayers: [], layerMulti: false, snapLines: null,
        deviceQuery: '', deviceBrand: '全部', deviceLayout: 'stack', deviceStackStyle: 'split', devicePrev: null,
        deviceDel: '',
        wbPick: false, gradeClip: null,
        filter: '全部', topic: '全部', activeSlot: 0, importing: false, exporting: false,
        query: '', favOnly: false, pendingDel: -1, panelScroll: {},
        puzzle: { enabled: 1, layout: 'grid4', gap: 6, bgMode: 0, canvasRatio: 'auto', borderColor: 'ffffff', slots: {} },
        crop: { rows: 3, cols: 3, pad: 0, offX: 0, offY: 0, picked: new Set(), blocks: [], touched: false }
    };

    // 手机内存红线：每张照片常驻 1600px 代理，RAW 还有半尺寸原图。
    // 照片库不设上限的话，连拔几十张再导出必崩。按设备内存分档：
    // 8GB 及以上 24 张，4GB 及以上 20 张，其余/拿不到 deviceMemory 的机型保守 16 张。
    // deviceMemory 只会报 2 的幂（6GB 机型通常报 4），所以不设 6GB 档。
    function photoCap() {
        let mem = 0;
        try { mem = Number(navigator.deviceMemory) || 0; } catch (_) { mem = 0; }
        if (mem >= 8) return 24;
        if (mem >= 4) return 20;
        return 16;
    }
    // 所有本地持久化都走这层：原生端会同时镜像到 Capacitor Preferences，
    // 避免 iOS WebView 清掉 localStorage 后「我的风格 / 收藏 / 草稿」凭空消失。
    const Store = {
        get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_) { return d; } },
        set(k, v) {
            if (window.qfsNative && typeof window.qfsNative.persistLocal === 'function') {
                window.qfsNative.persistLocal(k, String(v));
            } else { try { localStorage.setItem(k, String(v)); } catch (_) {} }
        },
        remove(k) {
            if (window.qfsNative && typeof window.qfsNative.removeLocal === 'function') {
                window.qfsNative.removeLocal(k);
            } else { try { localStorage.removeItem(k); } catch (_) {} }
        }
    };

    // ── 自建机型：内置库在 window.QF_DEVICES（构建期生成），自建机型存本机。
    // 大图不塞进每个模板：模板里的 image.src 用 qfmdev:<id> 占位，
    // 渲染前由 resolveDeviceTemplate 换成 assets 里的 data URL，草稿/撤销只存占位符。
    const CUSTOM_DEVICES_KEY = 'qfm_custom_devices';
    const CUSTOM_DEVICES_MAX = 8;
    const customDeviceAssets = Object.create(null);
    const builtInDevices = Array.isArray(window.QF_DEVICES) ? window.QF_DEVICES.slice() : [];
    let customDevices = [];

    // 非当前照片只留 160×160 缩略图；封面缓存和调色逐像素缓存是内存大头，切走就删。
    function trimPhotoCaches(list) {
        (list || []).forEach((im) => {
            if (!im || im === state.image) return;
            Object.keys(im).forEach((k) => { if (k.indexOf('_cover') === 0) delete im[k]; });
            if (im._gradeCache) delete im._gradeCache;
            if (typeof A.invalidateGrade === 'function') A.invalidateGrade(im);
        });
    }

    const textEditor = document.getElementById('textEditor');
    let textOrig = '';

    // ── 撤销 / 重做：模板 + 调色各存一份快照 ─────────────────────────────
    // 快照在「动手之前」压栈（面板 pointerdown / 元素按下 / 套预设前），
    // 拖一次滑块只算一步；撤销时跳过与当前状态相同的空步。
    const UNDO_MAX = 20;
    let undoStack = [];
    let redoStack = [];
    // ── 照片方向：把用户点的旋转/翻转记成操作序列，导出时在全尺寸上重放 ────
    // 不直接把角度写进模板：模板是「相框/文字」的容器，方向属于照片本身。
    // 代理画布旋转后按 im.base 重建，撤销就能靠操作序列回到任意一步。
    const IMG_OPS = { r: 1, l: 1, f: 1, v: 1 };
    function bakeOps(src, ops) {
        let cur = src;
        for (let i = 0; i < ops.length; i++) {
            const op = ops[i];
            const w = cur.width, h = cur.height;
            const out = document.createElement('canvas');
            // 裁剪：{ t:'crop', x,y,w,h } 全是相对当前画面的 0~1，
            // 预览和全尺寸重放用同一组比例，不会因为尺寸不同裁歪
            if (op && op.t === 'crop') {
                const sx = Math.round(w * op.x), sy = Math.round(h * op.y);
                const sw = Math.max(1, Math.round(w * op.w)), sh = Math.max(1, Math.round(h * op.h));
                out.width = sw; out.height = sh;
                out.getContext('2d').drawImage(cur, sx, sy, sw, sh, 0, 0, sw, sh);
                out.naturalWidth = sw; out.naturalHeight = sh; out.complete = true;
                cur = out;
                continue;
            }
            if (op === 'r' || op === 'l') { out.width = h; out.height = w; }
            else { out.width = w; out.height = h; }
            const g = out.getContext('2d');
            if (op === 'r' || op === 'l') {
                g.translate(out.width / 2, out.height / 2);
                g.rotate((op === 'r' ? 1 : -1) * Math.PI / 2);
                g.drawImage(cur, -w / 2, -h / 2);
            } else if (op === 'f') {
                g.translate(w, 0); g.scale(-1, 1); g.drawImage(cur, 0, 0);
            } else {
                g.translate(0, h); g.scale(1, -1); g.drawImage(cur, 0, 0);
            }
            out.naturalWidth = out.width; out.naturalHeight = out.height; out.complete = true;
            cur = out;
        }
        return cur;
    }
    function ensureImgBase(im) {
        if (im.base) return;
        const el = im.el;
        im.base = el;
        // 旋转是「在 90° 网格上翻面」，原图逻辑尺寸也要跟着换宽高，
        // 否则 proxyRatio 会认为长边变了，把相框边距算错。
        im.baseSrcW = Number(im.srcW) || Number(el && el.naturalWidth) || (el && el.width) || 0;
        im.baseSrcH = Number(im.srcH) || Number(el && el.naturalHeight) || (el && el.height) || 0;
    }
    function rebuildImageCanvas(im) {
        if (!im || !im.base) return;
        const ops = im.ops || [];
        im.el = ops.length ? bakeOps(im.base, ops) : im.base;
        im.w = im.el.naturalWidth || im.el.width;
        im.h = im.el.naturalHeight || im.el.height;
        const quarter = ops.filter((o) => o === 'r' || o === 'l').length % 2 === 1;
        let sw = quarter ? im.baseSrcH : im.baseSrcW;
        let sh = quarter ? im.baseSrcW : im.baseSrcH;
        // 裁掉一半不能还按原图长边算字号/相框边距
        ops.forEach((o) => {
            if (o && o.t === 'crop') { sw *= o.w; sh *= o.h; }
        });
        im.srcW = sw;
        im.srcH = sh;
        delete im._gradeCache;
        // 缩略图是按 el 画的，转过之后缓存就过期了（照片条/拼图格会显示旧方向）
        delete im._thumb;
        Object.keys(im).forEach((k) => { if (k.indexOf('_cover') === 0) delete im[k]; });
        if (typeof A.invalidateGrade === 'function') A.invalidateGrade(im);
    }
    function applyImageOp(op) {
        const im = state.image;
        if (!im || !im.el || !IMG_OPS[op]) { hint('先导入照片'); return; }
        pushUndo();
        ensureImgBase(im);
        im.ops = (im.ops || []).concat(op);
        // 先裁后转，宽高比会变成倒数；标签继续亮着会误导
        im.cropRatio = '';
        rebuildImageCanvas(im);
        scalePresetFonts(state.template, im);
        if (state.tab !== 'edit') state.tab = 'edit';
        state.editSub = 'border';
        render('edit');
        // 方向按钮在基础页底部默认折叠，操作后展开，别让用户以为没生效。
        revealPhotoOrient();
        const label = { r: '右转 90°', l: '左转 90°', f: '水平翻转', v: '垂直翻转' }[op];
        hint(`已${label}`);
    }
    // 居中按比例裁剪：不追求自由裁剪，先把「发社交用的方图 / 4:5」这类高频需求解决，
    // 仍然是操作序列里的一步，撤销和导出都和旋转同一套逻辑。
    function setCropRatio(ratio) {
        const im = state.image;
        if (!im || !im.el) { hint('先导入照片'); return; }
        // 「自由裁剪」不是一步裁切，而是进交互取景框
        if (ratio === 'free') { openFreeCrop(); return; }
        pushUndo();
        ensureImgBase(im);
        // 保留旋转/翻转，替换掉旧的裁剪
        const baseOps = (im.ops || []).filter((o) => typeof o === 'string');
        if (!ratio || ratio === 'orig') {
            im.ops = baseOps;
            im.cropRatio = '';
            rebuildImageCanvas(im);
            scalePresetFonts(state.template, im);
            render(state.tab);
            hint('已恢复完整画面');
            return;
        }
        const wh = String(ratio).split(':').map(Number);
        if (!(wh[0] > 0 && wh[1] > 0)) return;
        const target = wh[0] / wh[1];
        // 用旋转/翻转后的画面算裁剪框，否则先转再裁会裁错方向
        const turned = bakeOps(im.base, baseOps);
        const w = turned.width, h = turned.height;
        let cw = w, ch = Math.round(w / target);
        if (ch > h) { ch = h; cw = Math.round(h * target); }
        cw = Math.max(1, Math.min(w, cw));
        ch = Math.max(1, Math.min(h, ch));
        im.ops = baseOps.concat({
            t: 'crop',
            x: (w - cw) / 2 / w,
            y: (h - ch) / 2 / h,
            w: cw / w,
            h: ch / h
        });
        im.cropRatio = ratio;
        rebuildImageCanvas(im);
        scalePresetFonts(state.template, im);
        render(state.tab);
        revealPhotoOrient();
        hint(`已居中裁成 ${ratio}`);
    }
    function resetImageOps() {
        const im = state.image;
        if (!im || !(im.ops || []).length) { hint('方向没有改过'); return; }
        pushUndo();
        im.ops = [];
        im.cropRatio = '';
        rebuildImageCanvas(im);
        scalePresetFonts(state.template, im);
        render(state.tab);
        revealPhotoOrient();
        hint('已恢复照片原始方向');
    }
    const CROP_RATIOS = [['orig', '原图'], ['free', '自由裁剪'], ['1:1', '1:1'], ['4:5', '4:5'], ['3:2', '3:2'], ['16:9', '16:9']];
    function revealPhotoOrient() {
        setTimeout(() => {
            const g = document.getElementById('photoOrientGroup');
            if (!g) return;
            g.open = true;
            const pr = panel.getBoundingClientRect(), gr = g.getBoundingClientRect();
            if (gr.top < pr.top || gr.bottom > pr.bottom) panel.scrollTop += gr.top - pr.top - 8;
        }, 0);
    }
    function photoOrientHtml() {
        const im = state.image;
        const ops = (im && im.ops) || [];
        const cur = (im && im.cropRatio) || 'orig';
        const ratioChips = CROP_RATIOS.map(([v, l]) =>
            `<button class="chip${cur === v ? ' active' : ''}" data-crop-ratio="${v}" type="button">${l}</button>`).join('');
        return `<div class="ctl-row"><label>比例</label><div class="chips crop-ratios">${ratioChips}</div></div>
            <p class="panel-note" style="margin-top:2px">按比例居中裁切，不移动取景框；选「原图」恢复完整画面。</p>
            <div class="orient-grid">
                <button type="button" data-img-op="l">↺ 左转 90°</button>
                <button type="button" data-img-op="r">↻ 右转 90°</button>
                <button type="button" data-img-op="f">⇆ 水平翻转</button>
                <button type="button" data-img-op="v">⇅ 垂直翻转</button>
            </div>
            <p class="panel-note">方向存在照片上：预览、导出、切图都是同一个方向。已放进拼图的照片，请在拼图页单独旋转那一格。</p>
            ${ops.length ? `<div class="puzzle-acts"><button id="btnImgReset" type="button">恢复原始方向</button></div>` : ''}`;
    }

    /* ── 自由裁剪：只在「照片」子页用。进裁剪时画布切成「只画照片」，
          框的坐标就是照片的坐标，导出时按同一组比例重放。 ── */
    const cropLayer = document.getElementById('cropLayer');
    const cropBar = document.getElementById('cropBar');
    const cropBoxEl = document.getElementById('cropBox');
    const cropRatiosEl = document.getElementById('cropRatios');
    const CROP_LOCKS = [['free', '自由'], ['1:1', '1:1'], ['4:5', '4:5'], ['3:2', '3:2'], ['16:9', '16:9']];
    let cropEdit = null;

    function renderPhotoOnly() {
        Object.assign(A, { dom: { canvas }, image: state.image, images: state.images, template: state.template }, renderStubs, { displayMax: 1600, uiDprOverride: 1 });
        delete A.exportScale;
        try {
            if (typeof window.__render === 'function') window.__render(A, true);
        } catch (e) {
            console.warn('[mobile] crop preview failed', e);
        }
    }
    // 按锁定比例取最大内接矩形并居中；free 时就是整幅（fill 用来留一点边）
    function fitCropRect(w, h, ratio, fill) {
        const k = fill || 1;
        if (!ratio || ratio === 'free') {
            const bw = w * k, bh = h * k;
            return { x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh };
        }
        const wh = String(ratio).split(':').map(Number);
        const t = (wh[0] > 0 && wh[1] > 0) ? wh[0] / wh[1] : 1;
        let bw = w, bh = w / t;
        if (bh > h) { bh = h; bw = h * t; }
        bw *= k; bh *= k;
        return { x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh };
    }
    function paintCropBox() {
        if (!cropEdit || !cropBoxEl) return;
        const b = cropEdit.box;
        const W = cropEdit.w, H = cropEdit.h;
        cropBoxEl.style.left = b.x + 'px';
        cropBoxEl.style.top = b.y + 'px';
        cropBoxEl.style.width = b.w + 'px';
        cropBoxEl.style.height = b.h + 'px';
        // 框外四条压暗带
        const dim = (k, x, y, w, h) => {
            const el = cropLayer.querySelector('[data-dim="' + k + '"]');
            if (!el) return;
            el.style.left = Math.max(0, x) + 'px';
            el.style.top = Math.max(0, y) + 'px';
            el.style.width = Math.max(0, w) + 'px';
            el.style.height = Math.max(0, h) + 'px';
        };
        dim('t', 0, 0, W, b.y);
        dim('b', 0, b.y + b.h, W, H - (b.y + b.h));
        dim('l', 0, b.y, b.x, b.h);
        dim('r', b.x + b.w, b.y, W - (b.x + b.w), b.h);
        cropRatiosEl.querySelectorAll('[data-crop-lock]').forEach((el) => {
            el.classList.toggle('active', el.dataset.cropLock === cropEdit.ratio);
        });
    }
    function openFreeCrop() {
        if (!state.image || !state.image.el) { hint('先导入照片'); return; }
        if (state.exporting) return;
        // 手势缩放会改变画布的显示矩形：进裁剪前先复位，框才不会画偏
        viewZoom = 1; viewPan = { x: 0, y: 0 }; applyView();
        // 先给底部操作条腾出位置，再测量画布：否则框会被按钮压住
        const stageEl0 = document.getElementById('stage');
        stageEl0.classList.add('cropping');
        renderPhotoOnly();
        // 同步量：隐藏窗口/后台标签页里 requestAnimationFrame 可能一直不触发，
        // 裁剪框就会“点了没反应”。getBoundingClientRect 本身会强制一次布局。
        {
            const stageEl = document.getElementById('stage');
            const sr = stageEl.getBoundingClientRect();
            const cr = canvas.getBoundingClientRect();
            // 尺寸不取整：取整会让「方图」少裁/多裁 1~2px（1600×1200 裁出 1202×1200）
            const w = Math.max(40, cr.width);
            const h = Math.max(40, cr.height);
            // 层只盖住照片本身（画布盒子=照片显示框），四周留白不参与裁剪
            cropLayer.style.left = (cr.left - sr.left) + 'px';
            cropLayer.style.top = (cr.top - sr.top) + 'px';
            cropLayer.style.width = w + 'px';
            cropLayer.style.height = h + 'px';
            cropLayer.hidden = false;
            const im = state.image;
            const ratio = (im.cropRatio && im.cropRatio !== 'free') ? im.cropRatio : 'free';
            // 已有裁剪时，画面上看到的就是裁过的部分：框从「整幅」开始
            cropEdit = { w, h, ratio, box: fitCropRect(w, h, ratio, 1), drag: null };
            cropRatiosEl.innerHTML = CROP_LOCKS.map(([v, l]) =>
                `<button class="chip${ratio === v ? ' active' : ''}" type="button" data-crop-lock="${v}">${l}</button>`).join('');
            paintCropBox();
            cropBar.hidden = false;
        }
    }
    function closeCropEdit(restore) {
        cropEdit = null;
        const stageEl = document.getElementById('stage');
        if (stageEl) stageEl.classList.remove('cropping');
        if (cropLayer) cropLayer.hidden = true;
        if (cropBar) cropBar.hidden = true;
        if (restore) { try { renderPreview(true); } catch (_) {} }
    }
    function applyFreeCrop() {
        const im = state.image;
        if (!cropEdit || !im || !im.el) { closeCropEdit(true); return; }
        const R = {
            x: cropEdit.box.x / cropEdit.w,
            y: cropEdit.box.y / cropEdit.h,
            w: cropEdit.box.w / cropEdit.w,
            h: cropEdit.box.h / cropEdit.h
        };
        // 框几乎盖满整幅时不记这一步，免得序列里堆一堆「没裁」的操作
        const full = R.x < 0.004 && R.y < 0.004 && R.w > 0.992 && R.h > 0.992;
        const ratio = cropEdit.ratio;
        closeCropEdit(false);
        if (full) { render(state.tab); hint('裁剪框没有变化'); return; }
        pushUndo();
        ensureImgBase(im);
        const baseOps = (im.ops || []).filter((o) => typeof o === 'string');
        const prev = (im.ops || []).find((o) => o && o.t === 'crop');
        let crop = { t: 'crop', ...R };
        if (prev) {
            // 本次是在「已经裁过的画面」上再裁：两次裁切换算成一次，
            // 否则基准变成裁剪后的画面，叠加后越裁越小
            crop = {
                t: 'crop',
                x: prev.x + R.x * prev.w,
                y: prev.y + R.y * prev.h,
                w: R.w * prev.w,
                h: R.h * prev.h
            };
        }
        im.ops = baseOps.concat(crop);
        im.cropRatio = (ratio && ratio !== 'free') ? ratio : 'free';
        rebuildImageCanvas(im);
        scalePresetFonts(state.template, im);
        render(state.tab);
        hint('裁剪已应用');
    }

    if (cropLayer) {
        cropLayer.addEventListener('pointerdown', (e) => {
            if (!cropEdit) return;
            const lr = cropLayer.getBoundingClientRect();
            const px = e.clientX - lr.left, py = e.clientY - lr.top;
            const handle = e.target.closest('[data-ch]');
            const b = cropEdit.box;
            const inBox = px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h;
            if (!handle && !inBox) return;
            e.preventDefault();
            try { cropLayer.setPointerCapture(e.pointerId); } catch (_) {}
            cropEdit.drag = {
                id: e.pointerId, mode: handle ? 'resize' : 'move',
                corner: handle ? handle.dataset.ch : '',
                sx: px, sy: py, box: { ...b }
            };
        });
        cropLayer.addEventListener('pointermove', (e) => {
            const d = cropEdit && cropEdit.drag;
            if (!d || d.id !== e.pointerId) return;
            const lr = cropLayer.getBoundingClientRect();
            const px = Math.min(cropEdit.w, Math.max(0, e.clientX - lr.left));
            const py = Math.min(cropEdit.h, Math.max(0, e.clientY - lr.top));
            const W = cropEdit.w, H = cropEdit.h;
            if (d.mode === 'move') {
                cropEdit.box = {
                    x: Math.min(W - d.box.w, Math.max(0, d.box.x + (px - d.sx))),
                    y: Math.min(H - d.box.h, Math.max(0, d.box.y + (py - d.sy))),
                    w: d.box.w, h: d.box.h
                };
            } else {
                const ax = d.corner.indexOf('w') >= 0 ? d.box.x + d.box.w : d.box.x;
                const ay = d.corner.indexOf('n') >= 0 ? d.box.y + d.box.h : d.box.y;
                const maxW = px < ax ? ax : W - ax;
                const maxH = py < ay ? ay : H - ay;
                let bw = Math.abs(px - ax), bh = Math.abs(py - ay);
                const wh = String(cropEdit.ratio || 'free').split(':').map(Number);
                const t = (cropEdit.ratio && cropEdit.ratio !== 'free' && wh[0] > 0 && wh[1] > 0)
                    ? wh[0] / wh[1] : 0;
                if (t) {
                    // 锁定比例：以指针更贴近的那条边为准，另一边等比跟
                    if (bw / Math.max(1, bh) > t) bh = bw / t; else bw = bh * t;
                    if (bw > maxW) { bw = maxW; bh = bw / t; }
                    if (bh > maxH) { bh = maxH; bw = bh * t; }
                } else {
                    bw = Math.min(bw, maxW);
                    bh = Math.min(bh, maxH);
                }
                bw = Math.max(24, bw);
                bh = Math.max(24, bh);
                cropEdit.box = {
                    x: Math.min(W - bw, Math.max(0, px < ax ? ax - bw : ax)),
                    y: Math.min(H - bh, Math.max(0, py < ay ? ay - bh : ay)),
                    w: bw, h: bh
                };
            }
            paintCropBox();
        });
        const endDrag = (e) => {
            if (cropEdit && cropEdit.drag && cropEdit.drag.id === e.pointerId) cropEdit.drag = null;
        };
        cropLayer.addEventListener('pointerup', endDrag);
        cropLayer.addEventListener('pointercancel', endDrag);
        cropRatiosEl.addEventListener('click', (e) => {
            const b = e.target.closest('[data-crop-lock]');
            if (!b || !cropEdit) return;
            cropEdit.ratio = b.dataset.cropLock;
            // 保留用户已经框好的位置和大致范围：中心不动，按新比例收一档
            const box = cropEdit.box;
            if (cropEdit.ratio !== 'free') {
                const wh = cropEdit.ratio.split(':').map(Number);
                const t = (wh[0] > 0 && wh[1] > 0) ? wh[0] / wh[1] : 1;
                let bw = Math.min(box.w, box.h * t);
                let bh = bw / t;
                const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
                bw = Math.min(bw, cropEdit.w);
                bh = Math.min(bh, cropEdit.h);
                cropEdit.box = {
                    x: Math.min(cropEdit.w - bw, Math.max(0, cx - bw / 2)),
                    y: Math.min(cropEdit.h - bh, Math.max(0, cy - bh / 2)),
                    w: bw, h: bh
                };
            }
            paintCropBox();
        });
        document.getElementById('btnCropCancel').addEventListener('click', () => closeCropEdit(true));
        document.getElementById('btnCropApply').addEventListener('click', applyFreeCrop);
    }

    let photoSeq = 0;
    function photoKey(im) {
        if (!im) return '';
        return String(im.__qfsId || (im.file && im.file.__qfsStored)
            || (im.name + '|' + (im.srcW || '') + 'x' + (im.srcH || '')));
    }
    function snapNow() {
        const pz = state.puzzle;
        return JSON.stringify({
            t: state.template,
            // 快照必须绑定照片：换照片后撤销不能把 A 的调色/方向写到 B 上
            i: photoKey(state.image),
            g: state.image ? (state.image.grade || null) : null,
            p: state.preset ? (state.preset._fileName || '') : '',
            // 拼图的版式、槽位和版式设置都得进快照，否则改间距会被误撤成改风格
            z: pz ? {
                layout: pz.layout, slots: pz.slots, gap: pz.gap,
                bgMode: pz.bgMode, canvasRatio: pz.canvasRatio,
                borderColor: pz.borderColor, axisVals: pz.axisVals,
                flowCount: pz.flowCount, flowCols: pz.flowCols,
                flowMinPhotos: pz.flowMinPhotos, flowRows: pz.flowRows,
                flowRects: pz.flowRects, overlays: pz.overlays
            } : null,
            r: state.image ? (state.image.ops || []) : null,
            c: state.image ? (state.image.cropRatio || '') : ''
        });
    }
    function updateUndoUI() {
        const u = document.getElementById('btnUndo');
        const r = document.getElementById('btnRedo');
        if (u) u.disabled = undoStack.length === 0;
        if (r) r.disabled = redoStack.length === 0;
        // 没有任何历史时整颗胶囊都不出现，画布上不多一块东西
        const dock = document.getElementById('historyDock');
        if (dock) dock.hidden = undoStack.length === 0 && redoStack.length === 0;
    }
    function stepLabel() {
        const name = state.preset && (state.preset.templateName || state.preset._fileName);
        const tab = ({ style: '风格', edit: '版式', grade: '调色', puzzle: '拼图', crop: '切图' })[state.tab] || state.tab;
        return `${tab}${name ? ' · ' + name : ''}`;
    }
    let panelBaselinePush = false;
    let pendingRedoClear = false;
    function pushUndoSnap(s) {
        if (undoStack.length && undoStack[undoStack.length - 1].s === s) return false;
        undoStack.push({ s, label: stepLabel(), t: Date.now() });
        if (undoStack.length > UNDO_MAX) undoStack.shift();
        // 面板按下时压的只是「基线」，此时还不知道用户会不会真改；
        // 重做栈要等 input/change 真的发生才清，撤销后轻点面板才不会丢掉重做。
        if (panelBaselinePush) pendingRedoClear = true;
        else redoStack.length = 0;
        updateUndoUI();
        return true;
    }
    function pushUndo() { return pushUndoSnap(snapNow()); }
    function applySnap(s) {
        const o = JSON.parse(s);
        state.template = o.t;
        normalizeDeviceBgFit(state.template);
        A.template = state.template;
        state.preset = o.p ? ((window.QF_PRESETS || []).find((p) => p._fileName === o.p) || null) : null;
        // 只有快照里的照片仍是当前照片时才还原照片相关字段
        const sameImage = !!state.image && o.i === photoKey(state.image);
        if (sameImage && o.r) {
            const cur = JSON.stringify(state.image.ops || []);
            if (cur !== JSON.stringify(o.r)) {
                state.image.ops = o.r.slice();
                rebuildImageCanvas(state.image);
                scalePresetFonts(state.template, state.image);
            }
            state.image.cropRatio = o.c || '';
        }
        if (o.z && state.puzzle) {
            if (o.z.layout) state.puzzle.layout = o.z.layout;
            if (o.z.slots) state.puzzle.slots = o.z.slots;
            ['gap', 'bgMode', 'canvasRatio', 'borderColor', 'axisVals',
                'flowCount', 'flowCols', 'flowMinPhotos', 'flowRows', 'flowRects', 'overlays',
                'collageTemplate', 'collageGap', 'collageBorder'].forEach((k) => {
                if (o.z[k] !== undefined) state.puzzle[k] = o.z[k];
            });
            clampActiveSlot();
        }
        if (sameImage) {
            if (o.g) state.image.grade = o.g; else delete state.image.grade;
            if (typeof A.invalidateGrade === 'function') A.invalidateGrade(state.image);
        }
        render(state.tab);   // 面板与画布一起回到快照（render 内部会重画预览）
        updateUndoUI();
    }
    function undo() {
        const cur = snapNow();
        let s = null;
        while (undoStack.length) {
            const c = undoStack.pop();
            if (c.s !== cur) { s = c.s; break; }
        }
        if (s == null) { updateUndoUI(); hint('没有可撤销的操作'); return; }
        redoStack.push({ s: cur, label: stepLabel(), t: Date.now() });
        applySnap(s);
        hint('已撤销');
    }
    function redo() {
        const cur = snapNow();
        let s = null;
        while (redoStack.length) {
            const c = redoStack.pop();
            if (c.s !== cur) { s = c.s; break; }
        }
        if (s == null) { updateUndoUI(); hint('没有可重做的操作'); return; }
        undoStack.push({ s: cur, label: stepLabel(), t: Date.now() });
        applySnap(s);
        hint('已重做');
    }

    // 长按撤销 = 打开操作历史，可跳到任意一步（短按仍是单步撤销）
    function openHistoryModal() {
        const fmt = (t) => {
            const d = new Date(t);
            return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
        };
        const past = undoStack.map((it, i) =>
            `<button class="hist-item" data-hist-undo="${i}" type="button">↶ ${esc(it.label)}<small>${fmt(it.t)}</small></button>`).reverse().join('');
        const future = redoStack.map((it, i) =>
            `<button class="hist-item" data-hist-redo="${i}" type="button">↷ ${esc(it.label)}<small>${fmt(it.t)}</small></button>`).reverse().join('');
        const el = openStyleModal({
            title: '操作历史',
            body: `<div class="hist-list">${past}${future}${past || future ? '' : '<p class="panel-note">还没有操作步骤</p>'}</div>`
                + '<p class="panel-note">点任意一步直接跳过去，后面的步骤会进入重做列表。</p>',
            actions: [{ label: '关闭', primary: true, onClick: () => closeStyleModal() }]
        });
        el.querySelectorAll('[data-hist-undo]').forEach((b) => b.addEventListener('click', () => {
            const i = Number(b.dataset.histUndo);
            const target = undoStack[i];
            if (!target) return;
            const cur = snapNow();
            if (cur === target.s) { closeStyleModal(); return; }
            const rest = undoStack.slice(i + 1);
            undoStack.length = i + 1;
            // redoStack 是「栈底=最远未来，栈顶=最近未来」。跳到过去某步后，
            // 原来的未来（包括当前状态）必须整体接在后面，否则重做会丢步骤。
            redoStack = redoStack.concat(
                [{ s: cur, label: stepLabel(), t: Date.now() }],
                rest.reverse()
            );
            closeStyleModal();
            applySnap(target.s);
            hint(`已跳到「${target.label}」`);
        }));
        el.querySelectorAll('[data-hist-redo]').forEach((b) => b.addEventListener('click', () => {
            const i = Number(b.dataset.histRedo);
            const target = redoStack[i];
            if (!target) return;
            const cur = snapNow();
            if (cur === target.s) { closeStyleModal(); return; }
            const nearer = redoStack.slice(i + 1);
            // 往前跳也要把「当前状态」和中间跳过的未来步骤记进撤销栈，
            // 否则跳完一次之后撤销会直接跳回更早的模板。
            undoStack = undoStack.concat(
                [{ s: cur, label: stepLabel(), t: Date.now() }],
                nearer.reverse()
            );
            redoStack = redoStack.slice(0, i);
            closeStyleModal();
            applySnap(target.s);
            hint(`已跳到「${target.label}」`);
        }));
    }
    const undoBtn = document.getElementById('btnUndo');
    let undoHold = 0, undoHoldFired = false;
    undoBtn.addEventListener('pointerdown', () => {
        undoHoldFired = false;
        clearTimeout(undoHold);
        undoHold = setTimeout(() => { undoHoldFired = true; undoHold = 0; openHistoryModal(); }, 550);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
        undoBtn.addEventListener(ev, () => clearTimeout(undoHold)));
    undoBtn.addEventListener('click', () => {
        clearTimeout(undoHold);
        if (undoHoldFired) { undoHoldFired = false; return; }
        undo();
    });
    document.getElementById('btnRedo').addEventListener('click', redo);
    // 导出/导入期间锁住面板：切图导出时改参数会把全尺寸画布重画成预览，
    // 后续块就从 1600px 低清帧切出来。
    ['input', 'change', 'click'].forEach((ev) => panel.addEventListener(ev, (e) => {
        if (state.exporting || state.importing) {
            e.stopImmediatePropagation();
            e.preventDefault();
        }
    }, true));
    // 面板按下时压一版基线；只有真的改了值才清重做栈
    let rangeGesture = null;
    panel.addEventListener('pointerdown', (e) => {
        state.panelInteracting = true;
        const before = undoStack.length;
        panelBaselinePush = true;
        pushUndo();
        const r = rangeFromTarget(e.target);
        if (r) rangeGesture = {
            el: r, x: e.clientX, y: e.clientY, val: String(r.value),
            undoLen: before, decided: null
        };
    }, true);
    panel.addEventListener('input', () => {
        if (pendingRedoClear) {
            pendingRedoClear = false;
            redoStack.length = 0;
            updateUndoUI();
        }
    }, true);
    // 纵向滑屏时手指很容易压在滑块上：一旦竖向位移占优就还原值并撤掉这一步历史，
    // 让这一下变成「滚面板」而不是「调参数」。
    panel.addEventListener('pointermove', (e) => {
        const g = rangeGesture;
        if (!g || g.decided) return;
        const dx = e.clientX - g.x, dy = e.clientY - g.y;
        if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 1.2) {
            g.decided = 'scroll';
            if (String(g.el.value) !== g.val) {
                g.el.value = g.val;
                g.el.dispatchEvent(new Event('input', { bubbles: true }));
            }
            if (undoStack.length > g.undoLen) {
                undoStack.length = g.undoLen;
                updateUndoUI();
            }
            lastRangeTap = { el: null, t: 0 };
            rangeResetPending = null;
        } else if (Math.abs(dx) > 6) {
            g.decided = 'adjust';
        }
    }, true);
    // 松手后再补一帧，保证拖动中的 RAF 合并帧与最终值一致
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
        panel.addEventListener(ev, (e) => {
            const g = rangeGesture;
            if (g && ev === 'pointercancel' && g.decided !== 'adjust' && String(g.el.value) !== g.val) {
                g.el.value = g.val;
                g.el.dispatchEvent(new Event('input', { bubbles: true }));
            }
            if (g && ev === 'pointercancel' && undoStack.length > g.undoLen) {
                undoStack.length = g.undoLen;
                updateUndoUI();
            }
            rangeGesture = null;
            panelBaselinePush = false;
            pendingRedoClear = false;
            if (!state.panelInteracting) return;
            state.panelInteracting = false;
            renderPreviewSoon();
        }, true);
    });
    panel.addEventListener('focusin', (e) => {
        const t = e.target;
        if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) {
            panelBaselinePush = true;
            pushUndo();   // 键盘操作时没有 pointerdown，靠 focus 兜一版基线
        }
    }, true);

    // 双击滑块（或它的标签/数值）复位：调色回到 0，细节回到 LR 默认，
    // 其余控件回到进入面板时的值。触屏 dblclick 不可靠，用 pointerdown 时间差兜底。
    let lastRangeTap = { el: null, t: 0 };
    let lastRangeReset = 0;
    let rangeResetPending = null, rangeDown = null;
    function rangeFromTarget(t) {
        if (!t) return null;
        if (t.tagName === 'INPUT' && t.type === 'range') return t;
        if (typeof t.closest === 'function') {
            const row = t.closest('.ctl-row, .grade-row, .avatar-zoom-row');
            if (row) return row.querySelector('input[type="range"]');
        }
        return null;
    }
    function resetRange(input) {
        if (!input) return false;
        const def = input.dataset.reset != null ? input.dataset.reset : input.defaultValue;
        if (def == null || def === '') return false;
        const row = input.closest && input.closest('.ctl-row, .grade-row, .avatar-zoom-row');
        const lab = row && row.querySelector('label');
        const name = lab ? lab.textContent.trim() : '该项';
        if (String(input.value) === String(def)) { hint(`「${name}」已是默认档`); return true; }
        input.value = def;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        lastRangeReset = Date.now();
        hint(`已复位「${name}」`);
        return true;
    }
    panel.addEventListener('dblclick', (e) => {
        if (Date.now() - lastRangeReset < 400) return; // 触屏兜底已处理，别重复提示
        const r = rangeFromTarget(e.target);
        if (r && resetRange(r)) { e.preventDefault(); e.stopPropagation(); }
    });
    panel.addEventListener('pointerdown', (e) => {
        const r = rangeFromTarget(e.target);
        if (!r) { lastRangeTap = { el: null, t: 0 }; rangeResetPending = null; rangeDown = null; return; }
        const now = Date.now();
        rangeDown = { el: r, x: e.clientX, y: e.clientY };
        if (lastRangeTap.el === r && now - lastRangeTap.t < 520 && now - lastRangeReset > 420) {
            // 第二下：禁止原生滑杆把滑块挪到手指位置，真正的复位放到 pointerup 做，
            // 避免 click 的默认行为又把值写回去（真机上偶发「双击没反应」就是这个）。
            e.preventDefault();
            rangeResetPending = r;
            lastRangeTap = { el: null, t: 0 };
        } else {
            rangeResetPending = null;
            lastRangeTap = { el: r, t: now };
        }
    }, true);
    panel.addEventListener('pointerup', (e) => {
        const r = rangeFromTarget(e.target) || rangeResetPending;
        if (rangeResetPending && r === rangeResetPending) {
            rangeResetPending = null;
            rangeDown = null;
            resetRange(r);
            return;
        }
        // 拖过就不算双击，免得下一次轻点被误判成复位
        if (rangeDown && r === rangeDown.el
            && Math.hypot(e.clientX - rangeDown.x, e.clientY - rangeDown.y) > 10) {
            lastRangeTap = { el: null, t: 0 };
        }
        rangeDown = null;
    }, true);

    let lastTap = { t: 0, key: '' };
    let lastEmptyTap = 0;
    // 上一次空白触摸是不是拖动过：拖完马上再按不该被当成双击复位
    let lastTapMoved = false;
    // 双指缩放/平移预览（只改 CSS transform，不碰导出画布）
    let viewZoom = 1;
    let viewPan = { x: 0, y: 0 };
    let pinch = null;
    let puzzlePinch = null;   // 拼图页双指缩放的是「选中格里的那张照片」，不是整张画布
    let elementPinch = null;  // 编辑页双指变换选中的文字 / Logo / 贴纸
    let gestureSelection = ''; // 双指第一根手指落在空白处时会清选中，先缓存
    // 单指在画布空白处拖动 = 平移整个预览（照片、边框、文字作为一张成片一起动），
    // 和桌面版一致；导出仍是原来的居中构图。改照片在边框里的位置请用「版式 › 边框」的位移滑杆。
    let viewDrag = null;
    const activePointers = new Map();
    function rememberView() {
        // 每张照片记住自己的缩放/平移，切回来时不再继承上一张的构图
        if (state.image) {
            state.image._view = { z: viewZoom, x: viewPan.x, y: viewPan.y };
        }
    }
    function restoreView(im) {
        const v = im && im._view;
        if (v && Number.isFinite(Number(v.z))) {
            viewZoom = Math.max(1, Math.min(5, Number(v.z)));
            viewPan = { x: Number(v.x) || 0, y: Number(v.y) || 0 };
        } else {
            viewZoom = 1;
            viewPan = { x: 0, y: 0 };
        }
        applyView();
    }
    // 平移到底也不能把成片拖出屏幕：至少留一半画布（放大后至少留半屏）可见，
    // 否则画布完全滑出舞台后连双击复位都点不到。
    function clampViewPan(px, py) {
        const st = document.getElementById('stage');
        const vw = (canvas.offsetWidth || 0) * viewZoom;
        const vh = (canvas.offsetHeight || 0) * viewZoom;
        if (!st || !vw || !vh) return { x: px, y: py };
        const needX = Math.min(vw, st.clientWidth) / 2;
        const needY = Math.min(vh, st.clientHeight) / 2;
        const mx = Math.max(0, (st.clientWidth + vw) / 2 - needX);
        const my = Math.max(0, (st.clientHeight + vh) / 2 - needY);
        return { x: Math.max(-mx, Math.min(mx, px)), y: Math.max(-my, Math.min(my, py)) };
    }
    function applyView() {
        viewPan = clampViewPan(viewPan.x, viewPan.y);
        canvas.style.transformOrigin = 'center center';
        canvas.style.transform = `translate(${viewPan.x}px, ${viewPan.y}px) scale(${viewZoom})`;
        rememberView();
        // 标尺贴着画布的显示框，缩放/平移后要重画刻度
        if (A && typeof A.syncRulers === 'function') A.syncRulers();
        // 分屏对比覆盖层要跟着画布的缩放/平移一起动
        if (typeof window.__qfSyncCompareBox === 'function') window.__qfSyncCompareBox();
        // 溢出警示层贴着画布的视觉矩形，缩放/平移后要跟着重贴
        if (window.QfsClip && window.QfsClip.isOn && window.QfsClip.isOn()) {
            try { window.QfsClip.sync(); } catch (_) {}
        }
    }
    function resetView() {
        viewZoom = 1; viewPan = { x: 0, y: 0 };
        applyView();
        hint('预览已复位');
    }
    let toastTimer = 0;
    // 面板模块（edit-panel.js）在自己的闭包里，够不到这里的 hint；
    // 挂一个入口出去，否则它那边的保存/删除提示全是静默失败。
    function hint(text, ms) {
        if (!text) return;
        if (!toast) {
            const span = stageEmpty && stageEmpty.querySelector('span');
            if (span) span.textContent = text;
            return;
        }
        toast.textContent = text;
        toast.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toast.hidden = true; }, ms || 2800);
    }
    // 原生适配层（HEIC 兜底解码）在 mobile.js 之前加载，通过它复用同一个 toast
    window.qfHint = hint;

    // 耗时操作统一进度条：导入/导出/切图都走这里，进度文字和百分比同时更新。
    // 显示进度时把 toast 收起来，避免两条提示叠在顶部同一位置。
    const progressBar = document.getElementById('progressBar');
    function showProgress(label, pct) {
        if (!progressBar) return;
        progressBar.hidden = false;
        // pct 不传 = 不确定进度（原生下载没有分段回调），别让用户盯着 0% 以为卡死
        const indeterminate = pct == null || pct === '';
        const n = indeterminate ? 0 : Math.max(0, Math.min(100, Number(pct) || 0));
        progressBar.classList.toggle('indeterminate', indeterminate);
        const lab = document.getElementById('progressLabel');
        if (lab) lab.textContent = label || '正在处理…';
        const pctEl = document.getElementById('progressPct');
        if (pctEl) pctEl.textContent = indeterminate ? '…' : Math.round(n) + '%';
        const fill = document.getElementById('progressFill');
        if (fill) fill.style.width = indeterminate ? '' : n + '%';
        if (indeterminate) progressBar.removeAttribute('aria-valuenow');
        else progressBar.setAttribute('aria-valuenow', String(Math.round(n)));
        // 同步文本到 toast 节点但不显示它：既让读屏/测试拿得到当前文案，也不和进度条重叠
        if (toast) { toast.textContent = label || ''; toast.hidden = true; clearTimeout(toastTimer); }
    }
    function hideProgress() {
        if (progressBar) { progressBar.hidden = true; progressBar.classList.remove('indeterminate'); }
        releaseWakeLock();
    }
    // 导出较久，尽量保持屏幕常亮；切后台被系统暂停时给个提示。
    // request() 是异步的：导出很快结束时 release 可能先于 resolve，
    // 所以用 wakeWanted 标记，resolve 后再发现已经不需要就立刻释放，避免屏幕一直亮着。
    let wakeLock = null, wakeWanted = false, wakePending = false;
    function acquireWakeLock() {
        wakeWanted = true;
        if (wakeLock || wakePending) return;
        try {
            if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return;
            wakePending = true;
            navigator.wakeLock.request('screen').then((w) => {
                wakePending = false;
                if (!wakeWanted) { try { w.release(); } catch (_) {} return; }
                wakeLock = w;
                if (w && typeof w.addEventListener === 'function') {
                    w.addEventListener('release', () => { if (wakeLock === w) wakeLock = null; });
                }
            }).catch(() => { wakePending = false; });
        } catch (_) { wakePending = false; }
    }
    function releaseWakeLock() {
        wakeWanted = false;
        try { if (wakeLock) { wakeLock.release(); wakeLock = null; } } catch (_) {}
    }

    function clone(v) { return JSON.parse(JSON.stringify(v)); }
    function numv(v, d) { const n = Number(v); return isFinite(n) ? n : d; }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }
    function dimsOf(im) { return im ? `${im.w}×${im.h}` : '未导入照片'; }
    // 缩略图按图缓存：拼图页/当前照片条每次重绘都重新 toDataURL 一张 1600px
    // 的图，会明显卡顿；缓存后只在首次生成。
    function thumbOf(im, q) {
        if (!im || !im.el) return '';
        if (im._thumb) return im._thumb;
        try {
            const iw = im.el.naturalWidth || im.el.width || 0;
            const ih = im.el.naturalHeight || im.el.height || 0;
            if (!iw || !ih) return '';
            const k = Math.min(1, 160 / Math.max(iw, ih));
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(iw * k));
            c.height = Math.max(1, Math.round(ih * k));
            c.getContext('2d').drawImage(im.el, 0, 0, c.width, c.height);
            im._thumb = c.toDataURL('image/jpeg', q || 0.6);
            return im._thumb;
        } catch (_) { return ''; }
    }
    // 风格/调色/切图页的当前照片条：导入是追加到照片库的，没有这条的话
    // 第二张之后的照片只能在拼图页看到，主流程里永远切不回去。
    // 照片条从面板搬到画布下方（全局一条）：面板换页签时它不跟着重建，
    // 切换照片也不会把面板滚动位置顶回顶部。
    function currentStrip() {
        const host = document.getElementById('filmstrip');
        if (!host) return '';
        // 拼图页自己有「格子条 + 照片库」两层，下面再挂一条全局照片条会让人
        // 误以为它也是拼图格子；切到拼图时整条收起。
        if (state.tab === 'puzzle' || state.images.length < 2) {
            host.hidden = true;
            host.innerHTML = '';
            document.getElementById('app').classList.remove('has-strip');
            return '';
        }
        host.hidden = false;
        // 照片条出来了，顶栏那个＋才算重复，这时才收起
        document.getElementById('app').classList.add('has-strip');
        host.innerHTML = state.images.map((im, i) => {
            const active = im === state.image ? ' active' : '';
            return `<button class="photo-thumb${active}" data-current="${i}" title="${esc(im.name)}">`
                + `<img src="${thumbOf(im, 0.5)}" alt=""><small>${i + 1}</small></button>`;
        }).join('') + '<button class="film-add" data-film-add="1" type="button" aria-label="添加照片">＋</button>';
        return '';
    }
    function presetLabel() {
        return (state.preset && (state.preset.templateName || state.preset._fileName)) || '已套用风格';
    }
    // 顶栏就是新的「状态条」：风格名 + 尺寸/张数，导出固定在右侧。
    // 保留 stageBar(name, meta) 这个老接口，各页签的调用一行都不用改。
    function stageBar(name, meta) {
        // 首页/我的有自己的标题，编辑页的进度回调不能把它们覆盖掉
        if (state.page && state.page !== 'edit') return;
        const n = document.getElementById('hdrName');
        const m = document.getElementById('hdrMeta');
        if (n) n.textContent = name || '未选择风格';
        if (m) m.textContent = meta || '—';
        const th = document.getElementById('hdrThumbImg');
        if (th) {
            const src = state.image ? thumbOf(state.image, 0.5) : '';
            if (src) th.src = src; else th.removeAttribute('src');
        }
        updateExifBadge();
    }

    // EXIF 是这 App 的招牌，但设置藏在「版式 › 文字」最底部。
    // 画布右上角挂一枚浮标：角标数字 = 当前生效的参数项，一点直达。
    function exifActiveCount() {
        const t = state.template || {};
        const decor = t.decorConfig || {};
        const man = t.manualExif || {};
        let n = 0;
        ['brand', 'model', 'focal', 'aperture', 'iso', 'shutter']
            .forEach((k) => { if (String(man[k] || '').trim()) n += 1; });
        if (Number(decor.exifAutoText) === 1) n += 1;
        return n;
    }
    function updateExifBadge() {
        // 按钮已经在顶栏：只更新角标与可用状态，不再需要算画布位置
        const el = document.getElementById('exifTopBtn');
        if (!el) return;
        const n = exifActiveCount();
        // 拼图/切图页点它没有可编辑的文字，直接收起
        el.hidden = !state.image || state.tab === 'puzzle' || state.tab === 'crop';
        el.classList.toggle('off', n === 0);
        const num = document.getElementById('exifTopNum');
        if (num) num.textContent = String(n);
        el.title = n ? `${n} 项相机参数正在显示 · 点开编辑` : '还没加相机参数 · 点开添加';
    }
    // 画布上不再有浮动按钮（会压照片），这里只剩一个空壳给旧调用点兜底
    function placeExifBadge() { placeGrid(); }

    // 顶栏「更多」：把低频工具收进一个弹层，顶栏只留常用入口。
    function openHeaderMore() {
        if (!state.image) { hint('先导入一张照片'); return; }
        const splitBtn = document.getElementById('btnSplitCompare');
        const splitOn = !!(splitBtn && splitBtn.classList.contains('active'));
        const splitable = state.tab !== 'crop' && state.tab !== 'puzzle';
        const gridable = state.tab !== 'puzzle';
        const rulable = state.page === 'edit' && state.tab !== 'puzzle' && state.tab !== 'crop';
        const rows = [];
        if (splitable) {
            rows.push(`<button type="button" class="mine-row" data-hmenu="split">`
                + `<span class="mine-ico">◫</span><span class="mine-label">分屏对比</span>`
                + `<em>${splitOn ? '已开' : '关'}</em><span class="mine-arrow">›</span></button>`);
        }
        rows.push(`<button type="button" class="mine-row" data-hmenu="style">`
            + `<span class="mine-ico">▣</span><span class="mine-label">保存 / 分享风格</span>`
            + `<em>模板 · 分享码</em><span class="mine-arrow">›</span></button>`);
        if (gridable) {
            rows.push(`<button type="button" class="mine-row" data-hmenu="grid">`
                + `<span class="mine-ico">▦</span><span class="mine-label">构图参考线</span>`
                + `<em>${gridOn ? '已开' : '关'}</em><span class="mine-arrow">›</span></button>`);
        }
        if (rulable) {
            rows.push(`<button type="button" class="mine-row" data-hmenu="ruler">`
                + `<span class="mine-ico">⌗</span><span class="mine-label">画布标尺</span>`
                + `<em>${A.rulersEnabled ? '已开' : '关'}</em><span class="mine-arrow">›</span></button>`);
        }
        rows.push(`<button type="button" class="mine-row" data-hmenu="reset">`
            + `<span class="mine-ico">⟲</span><span class="mine-label">复位预览</span>`
            + `<em>双击画布同效</em><span class="mine-arrow">›</span></button>`);
        const el = openStyleModal({
            title: '更多工具',
            body: `<div class="mine-group" style="margin-bottom:0">${rows.join('')}</div>`,
            actions: [{ label: '关闭' }]
        });
        el.querySelectorAll('[data-hmenu]').forEach((b) => b.addEventListener('click', () => {
            const k = b.dataset.hmenu;
            closeStyleModal();
            if (k === 'split') {
                const sb = document.getElementById('btnSplitCompare');
                if (sb) sb.click();
            } else if (k === 'grid') {
                const gb = document.getElementById('btnGrid');
                if (gb && !gb.hidden) gb.click();
            } else if (k === 'ruler') {
                if (A && typeof A.toggleRulers === 'function') A.toggleRulers();
            } else if (k === 'reset') {
                resetView();
            } else if (k === 'style') {
                state.tab = 'edit';
                state.editSub = 'style';
                render('edit');
                hint('保存 / 分享风格');
            }
        }));
    }

    // ── 构图参考线 ────────────────────────────────────────────────
    // 贴在照片本身而不是整块舞台：黑边不属于成片，按舞台画会误导读图。
    let gridOn = false;
    function snapToGuide(v, size, tol) {
        const pts = [size / 3, size / 2, size * 2 / 3];
        for (const p of pts) { if (Math.abs(v - p) <= tol) return p; }
        return v;
    }
    window.__qfSnapToGuide = snapToGuide;   // 测试用：吸附是纯计算，单独验比模拟拖动稳
    function placeGrid() {
        const ov = document.getElementById('gridOverlay');
        const btn = document.getElementById('btnGrid');
    if (!ov) return;
    const has = !!state.image;
    // 蒙版轮廓复用同一套 canvas rect：非调色页/无蒙版时收起，有则实时贴合
    const mo = document.getElementById('maskOverlay');
    const masksOn = has && state.tab === 'grade' && !!(state.image.grade
        && Array.isArray(state.image.grade.masks) && state.image.grade.masks.length);
    if (mo && !masksOn) mo.hidden = true;
    else if (mo && window.QF_GradeMask) window.QF_GradeMask.place();
    if (btn) btn.hidden = !has || state.tab === 'puzzle';
        if (!gridOn || !has || state.tab === 'puzzle' || !canvas || !canvas.width) {
            ov.hidden = true;
            ov.classList.remove('on');
            return;
        }
        const st = document.getElementById('stage');
        if (!st) return;
        const sr = st.getBoundingClientRect();
        const cr = canvas.getBoundingClientRect();
        if (!cr.width || !cr.height) { ov.hidden = true; return; }
        ov.hidden = false;
        ov.style.left = Math.round(cr.left - sr.left) + 'px';
        ov.style.top = Math.round(cr.top - sr.top) + 'px';
        ov.style.width = Math.round(cr.width) + 'px';
        ov.style.height = Math.round(cr.height) + 'px';
        ov.classList.add('on');
    }

    // EXIF 信息面板：顶栏那颗按钮先给一张「这张照片有什么参数」的清单，
    // 再决定要不要去改水印文字。以前点它直接跳文字页，等于跳过了「看」这一步。
    function openExifInfo() {
        const im = state.image;
        if (!im) { hint('先导入照片'); return; }
        const tpl = state.template || {};
        const man = (tpl.manualExif && typeof tpl.manualExif === 'object') ? tpl.manualExif : {};
        const auto = (im.exif && typeof im.exif === 'object') ? im.exif : {};
        const pick = (mk, ak) => {
            const m = String(man[mk] == null ? '' : man[mk]).trim();
            if (m) return { v: m, src: '手动' };
            const a = String(auto[ak] == null ? '' : auto[ak]).trim();
            if (a) return { v: a, src: '自动' };
            return { v: '', src: '' };
        };
        const cam = pick('brand', 'make'), model = pick('model', 'model');
        const rows = [
            ['相机', [cam.v, model.v].filter(Boolean).join(' '), cam.v && model.v ? cam.src : (cam.src || model.src)],
            ['制造商', cam.v, cam.src],
            ['型号', model.v, model.src],
            ['焦距', pick('focal', 'focal').v, pick('focal', 'focal').src],
            ['35mm 等效', (man.focal35 || auto.focal35) ? ((man.focal35 || auto.focal35) + 'mm') : '',
                man.focal35 ? '手动' : (auto.focal35 ? '自动' : '')],
            ['光圈', pick('aperture', 'aperture').v, pick('aperture', 'aperture').src],
            ['ISO', pick('iso', 'iso').v, pick('iso', 'iso').src],
            ['快门', pick('shutter', 'shutter').v, pick('shutter', 'shutter').src],
            ['拍摄时间', man.captureTime || auto.dateTime || '',
                man.captureTime ? '手动' : (auto.dateTime ? '自动' : '')],
            ['位置', man.location || auto.location || '',
                man.location ? '手动' : (auto.location ? '自动' : '')]
        ];
        const known = Object.keys(auto).filter((k) => auto[k] != null && String(auto[k]).trim() !== '').length;
        const manCount = ['brand', 'model', 'focal', 'aperture', 'iso', 'shutter']
            .filter((k) => String(man[k] == null ? '' : man[k]).trim()).length;
        const stateText = known
            ? `已从这张照片读到 ${known} 项参数，水印优先用手动值`
            : (manCount
                ? `这张照片没有自动 EXIF · 水印用你填的 ${manCount} 项`
                : '该照片不包含 EXIF 信息 · 可在下面手动填，或从另一张照片导入');
        const body = `<p class="panel-note exif-state${known || manCount ? '' : ' warn'}">${stateText}</p>`
            + `<div class="exif-table">${rows.map(([k, v, src]) => `<div class="exif-line">`
                + `<span>${esc(k)}</span><b>${v ? esc(v) : '—'}</b>`
                + `${src ? `<i class="exif-src">${esc(src)}</i>` : ''}</div>`).join('')}</div>`
            + `<div class="exif-line exif-status"><span>水印参数条</span><b>${Number((tpl.decorConfig || {}).exifAutoText) === 1 ? '已开启' : '已关闭'}</b></div>`
            + otherExifHtml();
        const el = openStyleModal({
            title: 'EXIF 信息',
            body,
            actions: [
                { label: '关闭', onClick: () => closeStyleModal() },
                { label: '编辑水印文字', primary: true, onClick: () => { closeStyleModal(); openExifPanel(); } }
            ]
        });
        // 参数/位置写进 template 后，文字页的输入框是上一次渲染的旧值——
        // 不重排面板，用户回去看到空框会以为没导入成功。
        const afterImport = (msg) => {
            closeStyleModal();
            hint(msg);
            if (state.tab === 'edit') {
                render('edit');
                setTimeout(() => {
                    const g = Array.from(panel.querySelectorAll('details')).find((d) => {
                        const sum = d.querySelector('summary');
                        return sum && /EXIF/.test(sum.textContent);
                    });
                    if (g) { g.open = true; g.scrollIntoView({ block: 'center' }); }
                }, 120);
            }
            renderPreviewSoon();
            updateExifBadge();
            setTimeout(openExifInfo, 320);
        };
        el.querySelectorAll('[data-exif-from]').forEach((b) => b.addEventListener('click', () => {
            const src = state.images[Number(b.dataset.exifFrom)];
            if (!src || !src.exif) return;
            const dst = state.template.manualExif || (state.template.manualExif = {});
            const map = { brand: 'make', model: 'model', focal: 'focal',
                aperture: 'aperture', iso: 'iso', shutter: 'shutter', focal35: 'focal35' };
            Object.keys(map).forEach((k) => {
                const v = src.exif[map[k]];
                if (v != null && String(v).trim()) dst[k] = String(v).trim();
            });
            afterImport('已从第 ' + (Number(b.dataset.exifFrom) + 1) + ' 张照片导入参数');
        }));
        el.querySelectorAll('[data-exif-geo]').forEach((b) => b.addEventListener('click', () => {
            const src = state.images[Number(b.dataset.exifGeo)];
            if (!src || !src.exif) return;
            const dst = state.template.manualExif || (state.template.manualExif = {});
            // 位置/时间单独导：只覆盖来源里真的有的字段，不把别的照片的空值写进来
            if (src.exif.location) dst.location = String(src.exif.location);
            if (src.exif.dateTime) dst.captureTime = String(src.exif.dateTime);
            if (src.exif.latitude != null) dst.latitude = src.exif.latitude;
            if (src.exif.longitude != null) dst.longitude = src.exif.longitude;
            afterImport('已从第 ' + (Number(b.dataset.exifGeo) + 1) + ' 张照片导入位置 / 时间');
        }));
    }
    // 同一组照片往往只有第一张带 EXIF：允许把别的照片的参数抄过来
    function otherExifHtml() {
        const list = (state.images || []).map((im, i) => ({ im, i }))
            .filter(({ im, i }) => im !== state.image && im.exif && Object.keys(im.exif).length);
        if (!list.length) return '';
        let html = `<p class="ctl-hint">从其他照片导入参数</p><div class="chips exif-from">`
            + list.map(({ i }) => `<button type="button" class="chip" data-exif-from="${i}">第 ${i + 1} 张</button>`).join('')
            + `</div>`;
        // 有 GPS 的照片单独列一组：位置不随参数一起导，避免把别的照片的坐标悄悄盖到当前照片
        const geo = list.filter(({ im }) => im.exif.location || im.exif.dateTime);
        if (geo.length) {
            html += `<p class="ctl-hint">从其他照片导入位置 / 拍摄时间</p><div class="chips exif-from">`
                + geo.map(({ i }) => `<button type="button" class="chip" data-exif-geo="${i}">第 ${i + 1} 张</button>`).join('')
                + `</div>`;
        }
        return html;
    }
    function openExifPanel() {
        if (!state.image) { hint('先导入照片'); return; }
        state.editSub = 'text';
        render('edit');
        // render 是同步的，但紧接着预览重绘可能再动一次面板；
        // 等一拍再展开分组，免得刚设的 open 被后一次重画冲掉。
        setTimeout(() => {
            const groups = panel.querySelectorAll('details');
            for (const g of groups) {
                const s = g.querySelector('summary');
                if (s && /EXIF/.test(s.textContent)) {
                    g.open = true;
                    g.scrollIntoView({ block: 'center' });
                    break;
                }
            }
        }, 80);
    }

    function updateEmpty() {
        const has = !!state.image;
        stageEmpty.hidden = has;
        placeGrid();
        syncRulerContext();
        if (!has) {
            const b = stageEmpty.querySelector('b');
            const s = stageEmpty.querySelector('span');
            if (b) b.textContent = '先导入一张照片';
            if (s) s.textContent = '点下方照片条的 ＋ 选图';
        }
    }

    // 标尺只在编辑页的正常预览里出现：拼图和切图有自己的取景框，量四边会误导。
    // 开关意图由 app-rulers.js 记住，这里只告诉它「此刻能不能显示」。
    function syncRulerContext() {
        if (!A || typeof A.setRulerAvailable !== 'function') return;
        const ok = state.page === 'edit' && !!state.image
            && state.tab !== 'puzzle' && state.tab !== 'crop';
        A.setRulerAvailable(ok);
    }

    const renderStubs = {
        fitZoom() {}, applyZoomStyle() {},
        // 机型机身的 PNG、内置纹理是异步 <img>：引擎首帧拿不到图时会等 onload 再要一帧。
        // 手机端没有桌面那套 App.requestRender 循环，这里接到下一帧的合并渲染上，
        // 否则「套用机型后机身一直不出现/只出现屏幕照片」直到用户碰一下画布。
        requestRender() { renderPreviewSoon(); },
        scheduleRender() { renderPreviewSoon(); },
        logoMaxSize() { return 120; },
        _gesture: false, _forceFitNext: true, selectedEls: [], displayMax: 1600, uiDprOverride: 1
    };

    // 调色滑块 input 事件一秒能来几十次，每次都跑一遍 1600px 引擎渲染会直接把
    // 手机拖到个位数帧率。合并到下一帧，一帧最多渲染一次。
    let previewRaf = 0;
    function renderPreviewSoon() {
        if (previewRaf) return;
        previewRaf = requestAnimationFrame(() => {
            previewRaf = 0;
            // 拖动/调参时必须走与成片同一条渲染管线。之前用 800px 代理换流畅度，
            // 但锐化半径/颗粒/阴影等效果按像素尺度计算，预览和套用后对不上。
            // RAF 合并已经把一帧内的多次输入压成一次，不需要再降尺度。
            renderPreview(false);
        });
    }

    // 显影：只在「导入新照片 / 套新预设」这类整幅变化的时刻播一次，
    // 拖滑块和撤销不播，否则每次都闪一下反而廉价。
    let developTimer = 0;
    function playDevelop() {
        if (!canvas) return;
        canvas.classList.remove('dev-anim');
        void canvas.offsetWidth;
        canvas.classList.add('dev-anim');
        clearTimeout(developTimer);
        developTimer = setTimeout(() => canvas.classList.remove('dev-anim'), 620);
    }

    // 把当前页签的内容画到预览画布。puzzle 走独立管线；其余页签都画「照片 + 风格 + 调色」。
    // opts 可临时覆盖 displayMax/exportScale 等渲染档位（导出原尺寸时用），
    // 不传则回到 1600px 预览档，并清掉上一次导出残留的 exportScale。
    function renderPreview(skipHistogram, opts) {
        // 预览用代理图渲染：把模板里「原图口径」的绝对像素（边距/描边/齿孔/圆角/阴影）
        // 折成代理尺度；导出时 el 就是原图，比例回到 1，拿到的是未改动的模板。
        // 只浅拷贝要缩的那几层，文字/贴纸/Logo 仍引用原对象 —— 拖动与就地编辑靠对象身份跳过重绘。
        const tpl = state.tab === 'puzzle' ? state.template : renderTemplate(state.template, state.image);
        Object.assign(A, { dom: { canvas }, image: state.image, images: state.images, template: tpl }, renderStubs, opts || {});
        if (!opts || !('exportScale' in opts)) delete A.exportScale;
        if (state.tab === 'puzzle') {
            if (!state.images.length) { updateEmpty(); return; }
            state.template.puzzle = state.puzzle;
            A.template = state.template;
            // 画布上直接点格子：让引擎把选中格描出来（与面板网格同一个 activeSlot）
            A._activePuzzleSlot = state.activeSlot;
            // 预览画选中框（点哪格选哪格），导出帧（带 opts）不画，免得蓝边被烤进成品
            try { window.__renderPuzzle(A, false, !!opts); }
            catch (e) { console.warn('[mobile] puzzle render failed', e); paintFallback(); }
            updateEmpty();
            return;
        }
        if (!state.image) { updateEmpty(); return; }
        scheduleDraftSave();
        try {
            if (typeof window.__render === 'function') window.__render(A, false);
            else paintFallback();
        } catch (e) {
            console.warn('[mobile] render failed', e);
            paintFallback();
        } finally {
            // 缩放副本只在这一次同步渲染里用；面板/测试/后续操作读到的仍是可编辑的原模板
            A.template = state.template;
        }
        updateEmpty();
        // 导出帧（带 opts）不画选中框，避免把它烤进成品
        if (!opts) drawSelection();
        if (!skipHistogram && state.tab === 'grade' && window.QfsHistogram && state.image) {
            try { window.QfsHistogram.refresh(state.image); } catch (_) { /* 直方图可选 */ }
        }
        // 预览重画后同步分屏对比：裁切/旋转/换风格会改 _photoRect，原图覆盖层必须跟着更新
        if (!opts && typeof window.__qfRefreshCompare === 'function') window.__qfRefreshCompare();
        // 溢出警示开着时跟着重扫调色后的像素（模块内部有节流，不影响连续拖动）
        if (!opts && window.QfsClip && window.QfsClip.isOn && window.QfsClip.isOn()) {
            try { window.QfsClip.refresh(state.image); } catch (_) {}
        }
        // 画布尺寸/内容变了，标尺的 backing store 与刻度要跟着重画
        if (!opts && typeof A.syncRulers === 'function') A.syncRulers();
    }

    // 画布上直接点选 / 拖动元素：坐标口径跟引擎一致
    // Logo/贴纸的 x/y 是画布像素；自由文字的 x/y 是「逻辑显示像素」（_logW/_logH 口径）。
    // 自由文字的 scl 必须用 engine.js 里那条 textScl = cw / _logW，不能用 cw / _canvasBaseW：
    // 大图会先缩到 1600 预览（uiScale<1），两者差一个 uiScale，用错就是
    // 「框在画面中间、字跑到右边」甚至整段字被画到画布外（3000px 图差 700px，4000px 直接出界）。
    function textSclNow() {
        const cw = canvas.width;
        const lw = canvas._logW;
        return (lw > 1) ? cw / lw : 1;
    }
    // 自由文字的坐标空间尺寸（面板新建文字、滑杆上限都按它）。
    // _logW 由引擎渲染时写入；面板可能先于本次渲染构造，这时按 displayMax 自己折算一档，
    // 免得新文字落在「上一张图的逻辑尺寸」上。
    function textSpace() {
        const lw = canvas._logW, lh = canvas._logH;
        if (lw > 1 && lh > 1) return { w: lw, h: lh };
        const bw = A._canvasBaseW || canvas.width || 1000;
        const bh = A._canvasBaseH || canvas.height || 1000;
        const sc = Math.min(1, (renderStubs.displayMax || 1600) / Math.max(1, bw, bh));
        return { w: Math.max(1, Math.round(bw * sc)), h: Math.max(1, Math.round(bh * sc)) };
    }
    function elGeom(kind, o) {
        const cw = canvas.width, ch = canvas.height;
        const baseW = A._canvasBaseW || cw, baseH = A._canvasBaseH || ch;
        const scl = cw / Math.max(1, baseW);
        const n = (v, d) => { const x = Number(v); return isFinite(x) ? x : d; };
        if (kind === 'text') {
            const ts = textSclNow();
            const m = window.textLineMetrics && window.textLineMetrics(o, cw, ch, false, 0, 0, ts);
            if (!m) return null;
            return { x: m.x, y: m.y, w: m.w, h: m.h, cx: m.x + m.w / 2, cy: m.y + m.h / 2, scl: ts };
        }
        if (kind === 'sticker') {
            const img = window.getElementBitmap && window.getElementBitmap(o.src);
            if (!img || !img.complete || !img.naturalWidth) return null;
            const w = img.naturalWidth * (n(o.scale, 1)), h = img.naturalHeight * (n(o.scale, 1));
            const cx = n(o.x, cw / 2), cy = n(o.y, ch / 2);
            return { x: cx - w / 2, y: cy - h / 2, w, h, cx, cy, scl: 1 };
        }
        const img = window.getElementBitmap && window.getElementBitmap(o.dataUrl);
        const ratio = (img && img.naturalWidth) ? img.naturalHeight / img.naturalWidth : (n(o.ratio, 1) || 1);
        const size = Math.max(2, Math.min(n(o.size, 60), Math.min(cw, ch / Math.max(0.01, ratio))));
        const w = size, h = size * ratio;
        let cx, cy;
        if (o.rel && typeof o.rx === 'number' && typeof o.ry === 'number') {
            cx = o.rx * cw; cy = o.ry * ch;
        } else if (typeof o.x === 'number' && typeof o.y === 'number') {
            cx = o.x; cy = o.y;
        } else {
            cx = cw - 20 - w / 2; cy = ch - 20 - h / 2;
        }
        return { x: cx - w / 2, y: cy - h / 2, w, h, cx, cy, scl: 1 };
    }
    // 测试用：选中框与命中共用同一份几何，导出它比在测试里复算更可信
    window.__qfElGeom = elGeom;
    window.__qfTextScl = textSclNow;
    // 测试用只读钩子：导出是异步的，固定 sleep 猜不到写盘何时收尾，
    // 让用例轮询到 state.exporting 真正复位再点下一次导出。
    window.__qfExporting = () => state.exporting;

    function elementAt(key) {
        const t = state.template || {};
        const parts = String(key || '').split(':');
        const i = Number(parts[1]);
        const decor = t.decorConfig || {};
        const kind = parts[0];
        if (kind === 'border') {
            const b = (t.layerList || [])[i];
            return b ? { kind, key, obj: b, rect: null } : null;
        }
        const o = kind === 'logo' ? (t.logoElements || [])[i]
            : kind === 'sticker' ? (decor.stickers || [])[i]
                : (decor.textLines || [])[i];
        return o ? { kind, key, obj: o, rect: elGeom(kind, o) } : null;
    }

    function hitElement(pt) {
        // 统一按 layerOrder 从上到下命中：清单最上面的图层优先。
        // 隐藏 / 锁定 / 边框层不参与画布点选（边框只能从清单里选）。
        const items = layerItems();
        for (const it of items) {
            if (it.fixed || !it.visible || it.locked) continue;
            if (it.kind === 'text' && (!it.obj || !it.obj.text)) continue;
            if (it.kind === 'logo' && (!it.obj || !it.obj.dataUrl)) continue;
            if (it.kind === 'sticker' && (!it.obj || !it.obj.src)) continue;
            const g = elGeom(it.kind, it.obj);
            if (g && pt.x >= g.x && pt.x <= g.x + g.w && pt.y >= g.y && pt.y <= g.y + g.h) {
                return { key: it.key, obj: it.obj, rect: g };
            }
        }
        return null;
    }
    // 拖动元素时和其它图层的中心对齐：比单纯三分线更符合「把署名对齐到 Logo」的直觉。
    // 只吸中心点，阈值按画布尺寸缩放；返回命中的 x/y 供画布画临时参考线。
    function snapToLayerCenters(nx, ny, skipKey) {
        const tol = Math.max(3, canvas.width * 0.01);
        let bx = null, by = null, dx = tol + 1, dy = tol + 1;
        layerItems().forEach((it) => {
            if (it.fixed || !it.visible || it.locked || it.key === skipKey) return;
            const g = elGeom(it.kind, it.obj);
            if (!g) return;
            const ax = Math.abs(nx - g.cx), ay = Math.abs(ny - g.cy);
            if (ax <= tol && ax < dx) { dx = ax; bx = g.cx; }
            if (ay <= tol && ay < dy) { dy = ay; by = g.cy; }
        });
        return { x: bx == null ? nx : bx, y: by == null ? ny : by, sx: bx, sy: by };
    }

    function handlePos(g) {
        const r = Math.max(12, canvas.width * 0.018);
        return {
            r,
            rotate: { x: g.cx, y: g.y - 28 },
            resize: { x: g.x + g.w, y: g.y + g.h }
        };
    }

    function handleHit(pt) {
        if (state.tab !== 'edit' || !state.selectedElement) return null;
        const hit = elementAt(state.selectedElement);
        if (hit && hit.obj && hit.obj.locked) return null;
        const g = hit && hit.rect;
        if (!g || !g.w || !g.h) return null;
        const hp = handlePos(g);
        if (Math.abs(pt.x - hp.rotate.x) <= hp.r && Math.abs(pt.y - hp.rotate.y) <= hp.r) {
            return { mode: 'rotate', hit };
        }
        if (Math.abs(pt.x - hp.resize.x) <= hp.r && Math.abs(pt.y - hp.resize.y) <= hp.r) {
            return { mode: 'resize', hit };
        }
        return null;
    }

    function drawSelection() {
        if (!state.selectedElement || state.exporting || state.tab !== 'edit') return;
        const hit = elementAt(state.selectedElement);
        const g = hit && hit.rect;
        if (!g || !g.w || !g.h) return;
        // 隐藏的图层不画选中框：清单里仍可选中它，但画布上不该留一个空框。
        if (hit.obj && hit.obj.visible === false) return;
        const locked = !!(hit.obj && hit.obj.locked);
        const hp = handlePos(g);
        const ctx2 = canvas.getContext('2d');
        ctx2.save();
        ctx2.setTransform(1, 0, 0, 1, 0, 0);
        ctx2.strokeStyle = locked ? 'rgba(255,193,7,.95)' : 'rgba(61,217,176,.95)';
        ctx2.lineWidth = 2;
        ctx2.setLineDash([6, 4]);
        ctx2.strokeRect(g.x, g.y, g.w, g.h);
        if (!locked) {
            // 旋转手柄：框上方圆点 + 连线；缩放手柄：右下角方块
            ctx2.beginPath();
            ctx2.moveTo(hp.rotate.x, hp.rotate.y);
            ctx2.lineTo(g.cx, g.y);
            ctx2.stroke();
            ctx2.setLineDash([]);
            ctx2.beginPath();
            ctx2.arc(hp.rotate.x, hp.rotate.y, hp.r * 0.7, 0, Math.PI * 2);
            ctx2.fillStyle = '#3DD9B0'; ctx2.fill();
            ctx2.strokeStyle = 'rgba(12,25,20,.9)'; ctx2.lineWidth = 1.5; ctx2.stroke();
            ctx2.fillStyle = '#3DD9B0';
            ctx2.fillRect(hp.resize.x - hp.r * 0.6, hp.resize.y - hp.r * 0.6, hp.r * 1.2, hp.r * 1.2);
            ctx2.strokeRect(hp.resize.x - hp.r * 0.6, hp.resize.y - hp.r * 0.6, hp.r * 1.2, hp.r * 1.2);
        }
        // 跨图层中心吸附线：拖动时短暂显示，让「和上面的 Logo 对齐」看得见。
        if (state.snapLines) {
            ctx2.setLineDash([4, 6]);
            ctx2.strokeStyle = 'rgba(255,193,7,.85)';
            ctx2.lineWidth = 1.5;
            ctx2.beginPath();
            if (state.snapLines.x != null) {
                ctx2.moveTo(state.snapLines.x, 0);
                ctx2.lineTo(state.snapLines.x, canvas.height);
            }
            if (state.snapLines.y != null) {
                ctx2.moveTo(0, state.snapLines.y);
                ctx2.lineTo(canvas.width, state.snapLines.y);
            }
            ctx2.stroke();
        }
        ctx2.restore();
    }

    // 双击文字就地编辑：引擎看到 App._textEditor 会跳过同一元素，避免画布字形和输入框重影
    function openTextEditor(line) {
        if (!textEditor || !line) return;
        if (line.locked) { hint('文字图层已锁定，先解锁再编辑'); return; }
        // 自定义双击和 canvas 的 dblclick 可能都走到这里；重入会覆盖监听闭包
        if (state.editingText === line && !textEditor.hidden) return;
        if (state.editingText) closeTextEditor(false);
        pushUndo();
        state.editingText = line;
        textOrig = String(line.text || '');
        A._textEditor = { el: line };
        const g = elGeom('text', line);
        const rect = canvas.getBoundingClientRect();
        const stage = canvas.parentElement.getBoundingClientRect();
        const sx = rect.width / Math.max(1, canvas.width);
        const sy = rect.height / Math.max(1, canvas.height);
        // 字号也要走文字那条 scl，否则大图上输入框的字比画布上的字小一圈
        const scl = textSclNow();
        textEditor.value = textOrig;
        textEditor.style.left = (rect.left - stage.left + g.x * sx) + 'px';
        // 软键盘弹起后 visualViewport 会变矮（Android）或整体上移（iOS），
        // 靠下的文字框不做偏移就会被键盘盖住。
        const baseTop = rect.top - stage.top + g.y * sy;
        const vv = window.visualViewport;
        const keyboardOffset = () => (vv ? Math.max(0, window.innerHeight - vv.height) : 0);
        const place = () => { textEditor.style.top = Math.max(2, baseTop - keyboardOffset()) + 'px'; };
        place();
        // 先摘掉上一次的重定位监听，避免重开编辑器后残留旧闭包
        if (vv && textEditor._qfVvPlace) vv.removeEventListener('resize', textEditor._qfVvPlace);
        textEditor._qfVvPlace = place;
        if (vv) vv.addEventListener('resize', place);
        textEditor.style.width = Math.max(60, g.w * sx + 12) + 'px';
        textEditor.style.height = Math.max(28, g.h * sy + 8) + 'px';
        textEditor.style.fontSize = Math.max(10, (line.fontSize || 48) * scl * sx) + 'px';
        textEditor.style.fontFamily = line.fontFamily || 'Microsoft YaHei';
        textEditor.style.fontWeight = String(line.fontWeight || 400);
        textEditor.style.color = line.colorHex || '#ffffff';
        textEditor.style.transform = `rotate(${numv(line.rotation, 0)}deg)`;
        textEditor.hidden = false;
        textEditor.focus();
        textEditor.select();
    }

    function closeTextEditor(commit) {
        if (!state.editingText) return;
        if (!commit) state.editingText.text = textOrig;
        state.editingText = null;
        A._textEditor = null;
        if (textEditor) {
            if (window.visualViewport && textEditor._qfVvPlace) {
                window.visualViewport.removeEventListener('resize', textEditor._qfVvPlace);
                textEditor._qfVvPlace = null;
            }
            textEditor.hidden = true; textEditor.blur();
        }
        renderPreviewSoon();
    }

    if (textEditor) {
        textEditor.addEventListener('input', () => {
            if (!state.editingText) return;
            state.editingText.text = textEditor.value;
            renderPreviewSoon();
        });
        textEditor.addEventListener('blur', () => closeTextEditor(true));
        textEditor.addEventListener('keydown', (e) => {
            // 停掉冒泡：全局返回键还要处理弹层/页返回，Esc 关文字框只算这一层
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTextEditor(false); }
            else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); closeTextEditor(true); }
        });
    }

    let elDrag = null;

    // ── 长按画布 = 看原图（松手返回）────────────────────────────────────
    // 只在可编辑页签生效；按住 420ms 且没有位移/捏合才触发，避免和点选、拖动打架。
    let pressTimer = 0, pressStart = null, pressComparing = false;
    function clearPressTimer() {
        if (pressTimer) { clearTimeout(pressTimer); pressTimer = 0; }
        pressStart = null;
    }
    function startPressTimer(e) {
        if (!state.image || state.tab === 'puzzle' || state.tab === 'crop') return;
        if (state.tab === 'edit' && state.selectedElement) return;
        pressStart = { x: e.clientX, y: e.clientY };
        window.qfCompareActive = false;
        clearTimeout(pressTimer);
        pressTimer = setTimeout(() => {
            pressTimer = 0;
            if (elDrag || pinch || state.editingText || !state.image) return;
            closeSplitCompare();
            pressComparing = true;
            window.qfCompareActive = true;
            try { window.__render(A, true); }
            catch (_) {
                pressComparing = false;
                window.qfCompareActive = false;
            }
            if (pressComparing) hint('原图 · 松开返回');
        }, 420);
    }
    function endPressCompare() {
        clearPressTimer();
        if (!pressComparing) return;
        pressComparing = false;
        window.qfCompareActive = false;
        renderPreview();
    }
    function pointerPos(e) {
        const r = canvas.getBoundingClientRect();
        return {
            x: (r.width > 0 ? (e.clientX - r.left) / r.width : 0) * canvas.width,
            y: (r.height > 0 ? (e.clientY - r.top) / r.height : 0) * canvas.height
        };
    }
    // 编辑页选中文字/Logo/贴纸后，双指直接变换它；没有选元素时才是缩放整个预览
    function pinchTarget() {
        if (state.tab !== 'edit' || !state.selectedElement) return null;
        const kind = state.selectedElement.split(':')[0];
        if (kind !== 'text' && kind !== 'logo' && kind !== 'sticker') return null;
        const hit = elementAt(state.selectedElement);
        if (!hit || !hit.obj || !hit.rect || hit.obj.locked) return null;
        const o = hit.obj, g = hit.rect;
        // 用引擎算出的显示中心当变换中心，避免非自由文字没有 x/y 时跳到 (0,0)
        const center = kind === 'text'
            ? { x: g.cx / textSclNow(), y: g.cy / textSclNow() }
            : { x: g.cx, y: g.cy };
        return { key: state.selectedElement, kind, obj: o, center,
            orig: JSON.parse(JSON.stringify(o)) };
    }
    canvas.addEventListener('pointerdown', (e) => {
        if (state.exporting || !state.image) return;
        // 蒙版正在画布上拖形状/涂抹时，交给蒙版模块（捕获阶段已处理，这里是双保险）
        if (window.QF_GradeMask && window.QF_GradeMask.isDrawing()) return;
        // 白平衡吸管：点一下中性色就反解色温/色调；取一次即退出，不挡住后续手势
        if (state.wbPick) {
            e.preventDefault();
            e.stopPropagation();
            setWbPick(false);
            runWbPick(e);
            return;
        }
        // 混色器「点颜色」取样优先消费：不进入元素选中/拖动，也不污染双指状态
        if (window.QF_GradeMix && window.QF_GradeMix.pendingPick()) {
            const rect = canvas.getBoundingClientRect();
            const px = Math.max(0, Math.min(canvas.width - 1,
                Math.round((e.clientX - rect.left) / Math.max(1, rect.width) * canvas.width)));
            const py = Math.max(0, Math.min(canvas.height - 1,
                Math.round((e.clientY - rect.top) / Math.max(1, rect.height) * canvas.height)));
            try {
                const d = canvas.getContext('2d').getImageData(px, py, 1, 1).data;
                window.QF_GradeMix.pickRgb(d[0], d[1], d[2]);
                hint('已取样 · 可单独调这个颜色');
            } catch (_) {
                window.QF_GradeMix.pickRgb(0, 0, 0);
            }
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        if (activePointers.size === 0) gestureSelection = state.selectedElement || '';
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        startPressTimer(e);
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        if (activePointers.size === 2) {
            clearPressTimer();
            elDrag = null;
            viewDrag = null;
            // 双指手势结束后的第一次单指触摸不该被算作双击
            lastEmptyTap = 0;
            lastTapMoved = true;
            const [p1, p2] = Array.from(activePointers.values());
            const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1;
            // 拼图页：双指只缩放当前选中格里那张照片，画布本身的预览缩放不动
            const sc0 = state.puzzle.slots[state.activeSlot];
            if (state.tab === 'puzzle' && sc0 && state.images[sc0.imageIndex]) {
                puzzlePinch = {
                    dist, slot: state.activeSlot,
                    startZoom: sc0.zoom == null ? 100 : (Number(sc0.zoom) || 100),
                    pushed: false
                };
                hint('单格缩放中 · 松手结束');
                return;
            }
            // 第一根手指落在画布空白处会走「取消选中」，第二指到来时把选中项恢复回来
            if (gestureSelection && gestureSelection !== state.selectedElement) {
                state.selectedElement = gestureSelection;
                if (window.QF_EditPanel) window.QF_EditPanel.selectElement(gestureSelection);
            }
            const target = pinchTarget();
            if (target) {
                elementPinch = Object.assign(target, {
                    dist,
                    angle: Math.atan2(p2.y - p1.y, p2.x - p1.x),
                    mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
                    pushed: false
                });
                elDrag = null;
                clearPressTimer();
                hint('双指缩放 / 旋转图层 · 松手结束');
                return;
            }
            pinch = {
                dist,
                mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
                zoom: viewZoom, pan: { x: viewPan.x, y: viewPan.y }
            };
            hint('缩放预览中');
            return;
        }
        if (activePointers.size > 2) return;
        const pt = pointerPos(e);
        // 拼图 / 切图：画布本身就是操作区，点哪格选哪格，不用再低头找面板里的同名网格
        if (state.tab === 'puzzle' && state.images.length) {
            const nx = pt.x / Math.max(1, canvas.width), ny = pt.y / Math.max(1, canvas.height);
            const rects = (typeof window.__buildPuzzleSlots === 'function')
                ? window.__buildPuzzleSlots(state.puzzle.layout, state.puzzle.axisVals || {}, state.puzzle) : [];
            let idx = -1, photo = 0;
            rects.forEach((r) => {
                // 年份砖夹在照片格之间，不占槽位；点它不改变选中格。
                if (r[4] === 'year') return;
                if (nx >= r[0] && nx <= r[0] + r[2] && ny >= r[1] && ny <= r[1] + r[3]) idx = photo;
                photo++;
            });
            if (idx >= 0) {
                state.activeSlot = idx;
                // 只更选中态 + 重画画布，别整页重建（2×2/3×3 网格重建会闪一下）
                panel.querySelectorAll('[data-slot]').forEach((b) => {
                    b.classList.toggle('active', Number(b.dataset.slot) === idx);
                });
                renderPreview();
                hint(`已选第 ${idx + 1} 格`);
            }
            return;
        }
        if (state.tab === 'crop') {
            const nx = pt.x / Math.max(1, canvas.width), ny = pt.y / Math.max(1, canvas.height);
            const { rows, cols } = state.crop;
            const c = Math.max(0, Math.min(cols - 1, Math.floor(nx * cols)));
            const r = Math.max(0, Math.min(rows - 1, Math.floor(ny * rows)));
            const i = r * cols + c;
            state.crop.touched = true;
            if (state.crop.picked.has(i)) state.crop.picked.delete(i); else state.crop.picked.add(i);
            const box = panel.querySelector('[data-block="' + i + '"]');
            if (box) box.checked = state.crop.picked.has(i);
            const note = panel.querySelector('.panel-note');
            if (note && state.crop.blocks.length) {
                note.textContent = `已勾选 ${state.crop.picked.size}/${state.crop.blocks.length} 块 · 点右上角「导出块」逐块保存/分享`;
            }
            stageBar(`切图 · ${state.crop.rows}×${state.crop.cols}`,
                `${state.crop.picked.size}/${state.crop.blocks.length} 块`);
            hint(`第 ${i + 1} 块${state.crop.picked.has(i) ? '已勾选' : '已取消'}`);
            return;
        }
        const hh = handleHit(pt);
        if (hh) {
            clearPressTimer();
            pushUndo();
            const o = hh.hit.obj;
            elDrag = {
                mode: hh.mode, obj: o, kind: hh.hit.key.split(':')[0],
                cx: hh.hit.rect.cx, cy: hh.hit.rect.cy,
                startDist: Math.hypot(pt.x - hh.hit.rect.cx, pt.y - hh.hit.rect.cy) || 1,
                origRotation: numv(o.rotation, 0),
                origSize: numv(o.size, 60), origScale: numv(o.scale, 1), origFs: numv(o.fontSize, 48)
            };
            try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
            hint(hh.mode === 'rotate' ? '旋转元素' : '缩放元素');
            return;
        }
        const hit = hitElement(pt);
        if (hit) { clearPressTimer(); pushUndo(); }
        if (!hit) {
            // 空白区域：单指拖动平移整个预览，照片+边框+文字跟着一起走。
            // 调色页有蒙版时手势归蒙版（抓端点/涂抹），别把画面一起推走。
            const maskBusy = state.tab === 'grade' && window.QF_GradeMask
                && ((typeof window.QF_GradeMask.isArmed === 'function' && window.QF_GradeMask.isArmed())
                    || (typeof window.QF_GradeMask.masks === 'function'
                        && (window.QF_GradeMask.masks(state.image && state.image.grade) || []).length > 0));
            const wantViewDrag = activePointers.size === 1 && !maskBusy
                && (state.tab === 'style' || state.tab === 'edit' || state.tab === 'grade');
            const nowEmpty = Date.now();
            if (!lastTapMoved && nowEmpty - lastEmptyTap < 400 && (viewZoom !== 1 || viewPan.x || viewPan.y)) {
                lastEmptyTap = 0;
                viewDrag = null;
                resetView();
                return;
            }
            // 没缩放时双击 = 改画面上的字；缩放或平移中双击 = 复位
            if (!lastTapMoved && nowEmpty - lastEmptyTap < 400 && state.tab !== 'puzzle' && state.tab !== 'crop') {
                lastEmptyTap = 0;
                openTextQuick();
                return;
            }
            lastTapMoved = false;
            lastEmptyTap = nowEmpty;
            if (wantViewDrag) {
                // 不清长按计时器：手指按住不动仍是「长按看原图」，移动超过阈值才由 pointermove 取消
                viewDrag = {
                    pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
                    ox: viewPan.x, oy: viewPan.y, moved: false
                };
                try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
                return;
            }
            state.selectedElement = '';
            state.selectedLayers = [];
            state.layerMulti = false;
            if (window.QF_EditPanel) window.QF_EditPanel.selectElement('');
            if (state.tab === 'edit') render('edit');
            return;
        }
        const now = Date.now();
        const hitKind = hit.key.split(':')[0];
        if (hitKind === 'text' && lastTap.key === hit.key && now - lastTap.t < 400) {
            lastTap = { t: 0, key: '' };
            elDrag = null;
            openTextEditor(hit.obj);
            return;
        }
        lastTap = { t: now, key: hit.key };
        state.selectedElement = hit.key;
        state.selectedLayers = [hit.key];
        state.layerMulti = false;
        if (window.QF_EditPanel) window.QF_EditPanel.selectElement(hit.key);
        state.tab = 'edit'; state.editSub = layerEditSub(hitKind);
        haptic(6);
        render('edit');
        revealLayerInspector();
        elDrag = {
            mode: 'move', key: hit.key, obj: hit.obj, kind: hitKind,
            startX: pt.x, startY: pt.y, cx: hit.rect.cx, cy: hit.rect.cy, snapped: false
        };
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        hint('已选中' + ({ logo: 'Logo', sticker: '贴纸', text: '文字' }[elDrag.kind] || '元素') + '，可拖动');
    });
    canvas.addEventListener('pointermove', (e) => {
        if (pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 6) clearPressTimer();
        if (activePointers.has(e.pointerId)) {
            activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }
        if (viewDrag && e.pointerId === viewDrag.pointerId && activePointers.size === 1) {
            const dx = e.clientX - viewDrag.startX;
            const dy = e.clientY - viewDrag.startY;
            viewPan.x = viewDrag.ox + dx;
            viewPan.y = viewDrag.oy + dy;
            if (!viewDrag.moved && Math.hypot(dx, dy) > 4) {
                viewDrag.moved = true;
                hint('拖动画布 · 双击复位');
            }
            lastTapMoved = true;
            clearPressTimer();
            applyView();
            return;
        }
        if (elementPinch && activePointers.size >= 2) {
            const [p1, p2] = Array.from(activePointers.values()).slice(0, 2);
            const d = Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1;
            const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
            if (!elementPinch.pushed) { elementPinch.pushed = true; pushUndo(); }
            const factor = Math.max(0.15, Math.min(6, d / elementPinch.dist));
            const rot = Math.round((ang - elementPinch.angle) * 180 / Math.PI);
            const dx = (p1.x + p2.x) / 2 - elementPinch.mid.x;
            const dy = (p1.y + p2.y) / 2 - elementPinch.mid.y;
            const r = canvas.getBoundingClientRect();
            const o = elementPinch.obj, o0 = elementPinch.orig;
            if (elementPinch.kind === 'text') {
                const per = (canvas._logW || Math.max(1, canvas.width / textSclNow()))
                    / Math.max(1, r.width);
                o.align = 'free';
                o.x = Math.round(elementPinch.center.x + dx * per);
                o.y = Math.round(elementPinch.center.y + dy * per);
                o.fontSize = Math.max(8, Math.round((Number(o0.fontSize) || 48) * factor));
                o.rotation = Math.round((Number(o0.rotation) || 0) + rot);
            } else {
                const per = canvas.width / Math.max(1, r.width);
                o.x = Math.round(elementPinch.center.x + dx * per);
                o.y = Math.round(elementPinch.center.y + dy * per);
                o.rotation = Math.round((Number(o0.rotation) || 0) + rot);
                if (elementPinch.kind === 'logo') {
                    o.size = Math.max(10, Math.round((Number(o0.size) || 60) * factor));
                } else {
                    o.scale = Math.max(0.1, Math.min(6, (Number(o0.scale) || 1) * factor));
                }
            }
            drawSelection();
            renderPreviewSoon();
            return;
        }
        if (puzzlePinch && activePointers.size >= 2) {
            const [p1, p2] = Array.from(activePointers.values()).slice(0, 2);
            const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
            if (!puzzlePinch.pushed) { puzzlePinch.pushed = true; pushUndo(); }
            const sc = state.puzzle.slots[puzzlePinch.slot];
            if (sc) {
                let z = Math.round((puzzlePinch.startZoom * d / puzzlePinch.dist) / 5) * 5;
                z = Math.max(50, Math.min(300, z));
                sc.zoom = z;
                paintSlotControls();
                renderPreviewSoon();
            }
            return;
        }
        if (pinch && activePointers.size >= 2) {
            const [p1, p2] = Array.from(activePointers.values()).slice(0, 2);
            const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
            viewZoom = Math.min(5, Math.max(1, pinch.zoom * d / pinch.dist));
            const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
            viewPan.x = pinch.pan.x + (mid.x - pinch.mid.x);
            viewPan.y = pinch.pan.y + (mid.y - pinch.mid.y);
            applyView();
            return;
        }
        if (!elDrag) return;
        const pt = pointerPos(e);
        const o = elDrag.obj;
        if (elDrag.mode === 'rotate') {
            const a = Math.atan2(pt.y - elDrag.cy, pt.x - elDrag.cx) * 180 / Math.PI;
            o.rotation = Math.round(a + 90);
            renderPreviewSoon();
            return;
        }
        if (elDrag.mode === 'resize') {
            const d = Math.hypot(pt.x - elDrag.cx, pt.y - elDrag.cy);
            const f = Math.min(4, Math.max(0.15, d / elDrag.startDist));
            if (elDrag.kind === 'logo') o.size = Math.max(10, Math.round(elDrag.origSize * f));
            else if (elDrag.kind === 'sticker') o.scale = Math.max(0.1, Math.min(4, elDrag.origScale * f));
            else o.fontSize = Math.max(12, Math.min(240, Math.round(elDrag.origFs * f)));
            renderPreviewSoon();
            return;
        }
        const dx = pt.x - elDrag.startX, dy = pt.y - elDrag.startY;
        let nx = elDrag.cx + dx, ny = elDrag.cy + dy;
        // 开了参考线就吸附：元素中心靠近三分线/中线时自动对齐
        if (gridOn) {
            const tol = Math.max(3, canvas.width * 0.012);
            nx = snapToGuide(nx, canvas.width, tol);
            ny = snapToGuide(ny, canvas.height, tol);
        }
        // 跨图层中心吸附：靠近其它可见图层的中心时自动对齐，并显示黄色参考线。
        const snap = snapToLayerCenters(nx, ny, elDrag.key);
        nx = snap.x; ny = snap.y;
        state.snapLines = (snap.sx != null || snap.sy != null) ? { x: snap.sx, y: snap.sy } : null;
        if (state.snapLines && !elDrag.snapped) { elDrag.snapped = true; haptic(6); }
        if (elDrag.kind === 'text') {
            // 拖任意文字行 = 把它变成自由文字，之后和 Logo/贴纸一样直接跟手
            o.align = 'free';
            // 自由文字的 x/y 是逻辑显示像素，和引擎同口径；除以 textScl 才能「跟手」
            o.x = Math.round(nx / textSclNow());
            o.y = Math.round(ny / textSclNow());
        } else {
            if (elDrag.kind === 'logo') o.rel = 0;
            o.x = Math.round(nx);
            o.y = Math.round(ny);
        }
        renderPreviewSoon();
    });
    // 双击画布空白：直达文字编辑。预设自己画的署名/日期/EXIF 没法单独命中，
    // 但用户双击的意图很清楚 —— 就是要改画面上的字，先把他送到能改的地方并聚焦。
    function openTextQuick() {
        if (!state.image) { hint('先导入照片'); return; }
        state.tab = 'edit';
        state.editSub = 'text';
        render('edit');
        setTimeout(() => {
            const rows = Array.from(panel.querySelectorAll('.ctl-row'));
            const byLabel = (name) => rows.find((r) => {
                const l = r.querySelector('label');
                return l && l.textContent.trim() === name;
            });
            const target = byLabel('署名内容')
                || ['品牌', '型号', '焦距', '光圈', 'ISO', '快门'].map(byLabel).find(Boolean);
            // 无头测试窗口拿不到系统焦点，focus 是否成功只能靠这份记录判断
            window.__qfTextQuick = { rows: rows.length, found: !!target,
                label: target ? (target.querySelector('label') || {}).textContent : '' };
            if (!target) { hint('这个风格没有可编辑的文字'); return; }
            const inp = target.querySelector('input[type="text"]');
            window.__qfTextQuick.input = !!inp;
            if (!inp) return;
            hint('已定位到「' + (target.querySelector('label') || {}).textContent + '」');
            target.scrollIntoView({ block: 'center' });
            const grab = () => { inp.focus(); inp.select(); };
            setTimeout(() => {
                grab();
                // 键盘弹起会重新布局，个别 WebView 第一下会被吞，补一次
                if (document.activeElement !== inp) setTimeout(grab, 140);
                window.__qfTextQuick.focused = document.activeElement === inp;
            }, 140);
        }, 120);
    }
    const endElDrag = (e) => {
        if (e && e.pointerId != null) activePointers.delete(e.pointerId);
        if (!activePointers.size) gestureSelection = '';
        if (activePointers.size < 2) {
            pinch = null;
            if (elementPinch) {
                if (elementPinch.pushed) hint('已调整图层 · 双指缩放旋转完成');
                elementPinch = null;
            }
            if (puzzlePinch) {
                if (puzzlePinch.pushed) {
                    const sc = state.puzzle.slots[puzzlePinch.slot];
                    hint(`第 ${puzzlePinch.slot + 1} 格缩放 ${sc && sc.zoom != null ? sc.zoom : 100}%`);
                }
                puzzlePinch = null;
            }
        }
        if (viewDrag && (!e || e.pointerId === viewDrag.pointerId)) {
            const tapped = !viewDrag.moved;
            viewDrag = null;
            // 空白处轻点仍等于「取消选中」；长按看原图后的松手不算。
            if (tapped && !pressComparing) {
                state.selectedElement = '';
                state.selectedLayers = [];
                state.layerMulti = false;
                if (window.QF_EditPanel) window.QF_EditPanel.selectElement('');
                if (state.tab === 'edit') render('edit');
            }
        }
        elDrag = null;
        if (state.snapLines) {
            state.snapLines = null;
            state.snapLinesDirty = true;
        }
        endPressCompare();
        if (state.snapLinesDirty) {
            state.snapLinesDirty = false;
            try { renderPreview(); } catch (_) {}
        }
    };
    canvas.addEventListener('pointerup', endElDrag);
    canvas.addEventListener('pointercancel', endElDrag);
    canvas.addEventListener('dblclick', (e) => {
        const hit = hitElement(pointerPos(e));
        if (hit && hit.key.split(':')[0] === 'text') openTextEditor(hit.obj);
    });

    function paintFallback() {
        const g = canvas.getContext('2d');
        canvas.width = 720; canvas.height = 960;
        const grad = g.createLinearGradient(0, 0, canvas.width, canvas.height);
        grad.addColorStop(0, '#202422'); grad.addColorStop(1, '#181B1A');
        g.fillStyle = grad; g.fillRect(0, 0, canvas.width, canvas.height);
        g.strokeStyle = 'rgba(61,217,176,.25)'; g.lineWidth = 2;
        g.strokeRect(40, 40, canvas.width - 80, canvas.height - 80);
        if (state.image && state.image.el) g.drawImage(state.image.el, 60, 60, canvas.width - 120, canvas.height - 120);
    }

    async function importPhotos() {
        // 连点两次「导入」会同时挂两个 file picker，第一个 Promise 永远不 resolve。
        if (state.exporting || state.importing) return;
        state.importing = true;
        showProgress('正在选择照片…', 0);
        try {
            let list = [];
            try {
                list = await window.qfsNative.pickImages((done, total) => {
                    showProgress(total ? `正在导入 ${done}/${total}…` : '正在导入…',
                        total ? done / total * 100 : 0);
                });
            } catch (e) { hint('选图失败：' + ((e && e.message) || e), 4200); return; }
            const errs = (typeof window.qfsNative.getPickErrors === 'function')
                ? window.qfsNative.getPickErrors() : [];
            if (!list.length) {
                if (errs.length) hint(`导入失败：${errs[0].name}（${errs[0].error}）`, 4800);
                return;
            }
            const firstImport = state.images.length === 0;
            // 内存红线：代理图 + 缩略图 + RAW 半尺寸都是常驻的，照片库必须有上限。
            const cap = photoCap();
            const room = Math.max(0, cap - state.images.length);
            let capped = false;
            if (list.length > room) {
                capped = true;
                list = list.slice(0, room);
                if (!list.length) { hint(`照片库最多 ${cap} 张（本机按内存分档）`, 4800); return; }
            }
            // 给每张照片一个稳定 id：撤销快照靠它判断是否仍是同一张照片
            list.forEach((im) => { if (!im.__qfsId) im.__qfsId = 'im' + (++photoSeq); });
            // 追加而不是替换：拼图照片库要能继续攒图；换照片也不该把已选风格一起清掉。
            state.images = state.images.concat(list);
            trimPhotoCaches(state.images.slice(0, -list.length));
            closeSplitCompare();
            state.image = list[0];
            if (firstImport) {
                state.puzzle.slots = {};
                state.images.forEach((im, i) => { state.puzzle.slots[i] = { imageIndex: i }; });
                state.activeSlot = 0;
            } else {
                clampActiveSlot();
            }
            state.crop.picked = new Set();
            state.crop.blocks = [];
            state.crop.touched = false;
            Object.assign(A, { image: state.image, images: state.images, template: state.template });
            scalePresetFonts(state.template, state.image);
            // 新导入的照片没有视图记忆，用默认 1×；旧照片各自的记忆保留
            restoreView(list[0]);
            const b = stageEmpty.querySelector('b');
            if (b) b.textContent = state.image.name;
            const capNote = capped ? ` · 已达本机 ${cap} 张上限，多余照片未导入` : '';
            if (errs.length) hint(`已导入 ${list.length} 张，${errs.length} 张失败：${errs[0].name}${capNote}`, 4800);
            else hint(`已导入 ${list.length} 张 · 照片库共 ${state.images.length} 张${capNote}`, 4800);
            updateEmpty();
            if (state.page !== 'edit') showPage('edit');
            render(state.tab);
            playDevelop();
        } finally {
            hideProgress();
            state.importing = false;
        }
    }

    function selectCurrent(i) {
        const im = state.images[i];
        if (!im || im === state.image) return;
        closeSplitCompare();
        state.image = im;
        trimPhotoCaches(state.images);
        state.crop.picked = new Set();
        state.crop.blocks = [];
        state.crop.touched = false;
        Object.assign(A, { image: im, images: state.images, template: state.template });
        scalePresetFonts(state.template, im);
        // trimPhotoCaches 把其他图的 lowKey 作废了（但留着那张小图省内存）。
        // 切回来时若不重建，gradeSource() 会因为 lowKey 为空直接返回 im.el 原图 ——
        // 表现就是「调色没了，碰一下滑块又回来了」。这里按当前图参数重建 low 缓存。
        if (typeof A.rebuildGrade === 'function') A.rebuildGrade('low');
        // 恢复这张照片自己的视图；没记过就回到默认 1×，不继承上一张的构图
        restoreView(im);
        render(state.tab);
    }

    // 照片库移除：第一下「上膛」，2.8 秒内再点一下才真删。
    // 只动内存里的照片库，手机相册的原图不受影响；槽位索引会跟着前移。
    function removePhoto(i) {
        if (!state.images[i]) return;
        if (state.pendingDel !== i) {
            state.pendingDel = i;
            render('puzzle');
            hint('再点一次 × 移除这张照片');
            setTimeout(() => {
                if (state.pendingDel !== i) return;
                state.pendingDel = -1;
                panel.querySelectorAll('.photo-cell.armed').forEach((c) => {
                    c.classList.remove('armed');
                    const b = c.querySelector('.photo-del');
                    if (b) b.textContent = '×';
                });
            }, 2800);
            return;
        }
        state.pendingDel = -1;
        const gone = state.images[i];
        if (gone && gone.file && gone.file.__qfsStored
            && window.qfsNative && typeof window.qfsNative.removeStashed === 'function') {
            window.qfsNative.removeStashed(gone.file.__qfsStored);
        }
        state.images.splice(i, 1);
        // 槽位里的 imageIndex 跟着前移；指向被删照片的格子直接清空
        const slots = {};
        Object.keys(state.puzzle.slots || {}).forEach((k) => {
            const sc = state.puzzle.slots[k];
            if (!sc) return;
            const idx = Number(sc.imageIndex);
            if (!Number.isFinite(idx)) { slots[k] = sc; return; }
            if (idx === i) return;
            slots[k] = Object.assign({}, sc, { imageIndex: idx > i ? idx - 1 : idx });
        });
        state.puzzle.slots = slots;
        clampActiveSlot();
        state.crop.picked = new Set();
        state.crop.blocks = [];
        state.crop.touched = false;
        if (state.image === gone) {
            closeSplitCompare();
            state.image = state.images[0] || null;
            if (state.image) {
                scalePresetFonts(state.template, state.image);
                viewZoom = 1; viewPan = { x: 0, y: 0 }; applyView();
            }
        }
        Object.assign(A, { image: state.image, images: state.images, template: state.template });
        render('puzzle');
        if (!state.image) {
            // render 在拼图页不会重画画布；照片删空时手动清成占位底
            paintFallback();
            stageBar('照片库已空', '点 ＋ 重新导入');
            hint('照片库已空，点 ＋ 重新导入');
        } else {
            hint(`已移除 1 张 · 还剩 ${state.images.length} 张`);
        }
    }

    // 预设里的文字字号是按参考短边写死的；换到不同尺寸的照片要跟着缩放，
    // 否则同一款预设在小图上字巨大、在 24MP 原片上字小得看不见。
    const TEXT_REF_EDGE = 2000;
    // 手机预览常驻一张 1600px 代理（im.el 是代理，im.srcW/H 才是原图）。
    // 字号必须按「代理 / 原图」再缩一次，否则预览里的字比最终成片大好几倍；
    // 导出时 withFullImage 把 el 换成全尺寸，下面的 proxy 比例自动回到 1，成片口径不变。
    function proxyRatio(im) {
        const el = (im && im.el) || {};
        const ew = Number(el.naturalWidth) || Number(el.width) || 0;
        const eh = Number(el.naturalHeight) || Number(el.height) || 0;
        const sw = Number(im && im.srcW) || ew;
        const sh = Number(im && im.srcH) || eh;
        if (!ew || !eh || !sw || !sh) return 1;
        return Math.max(0.05, Math.min(1, Math.min(ew, eh) / Math.min(sw, sh)));
    }
    // 面板「文字跟随图片」也要用同一个比例，否则点一次就把预览字号改成成片口径。
    window.qfProxyRatio = proxyRatio;

    // ── 模板绝对像素 → 预览代理尺度 ───────────────────────────────────────
    // 模板里的边距 / 描边 / 齿孔 / 圆角 / 阴影都是按原图像素写的。预览拿 1600 代理当画布，
    // 不折的话 NOMO 这类预设的胶片边会比成片厚 2~3 倍（同一个模板，两种观感）。
    // 导出时 el 即原图，proxyRatio()=1，直接返回原模板，成片一个像素都不动。
    function scaleTplPx(obj, keys, k, min) {
        if (!obj) return;
        for (const key of keys) {
            if (typeof obj[key] !== 'number' || !isFinite(obj[key])) continue;
            const v = Math.round(obj[key] * k);
            obj[key] = min == null ? v : Math.max(min, v);
        }
    }
    // 自建机型的机身图是一份大 data URL，只存在 customDeviceAssets 里；
    // 模板/草稿里是 qfmdev:<id>。所有渲染入口都经过 renderTemplate，在这里解析，
    // 导出、批量导出、封面与小图就都能拿到真实图，不用各自记得补一遍。
    function resolveDeviceSrc(src) {
        if (typeof src !== 'string' || src.indexOf('qfmdev:') !== 0) return src;
        return customDeviceAssets[src.slice(7)] || src;
    }
    function resolveDeviceTemplate(tpl) {
        if (!tpl) return tpl;
        const key = Array.isArray(tpl.layers) ? 'layers'
            : (Array.isArray(tpl.aiLayers) ? 'aiLayers' : '');
        if (!key) return tpl;
        const layers = tpl[key];
        let hit = false;
        const out = layers.map((l) => {
            if (!l || l.type !== 'image') return l;
            const next = resolveDeviceSrc(l.src);
            if (next === l.src) return l;
            hit = true;
            return Object.assign({}, l, { src: next });
        });
        if (!hit) return tpl;
        const copy = Object.assign({}, tpl);
        copy[key] = out;
        return copy;
    }

    function renderTemplate(tpl, im) {
        if (!tpl) return tpl;
        tpl = resolveDeviceTemplate(tpl);
        const k = proxyRatio(im);
        if (!(k > 0) || k >= 0.999) return tpl;
        const out = Object.assign({}, tpl);
        if (tpl.baseMargin) {
            out.baseMargin = Object.assign({}, tpl.baseMargin);
            scaleTplPx(out.baseMargin, ['marginTop', 'marginBottom', 'marginLeft', 'marginRight',
                'refTop', 'refBottom', 'refLeft', 'refRight', 'imgOffsetX', 'imgOffsetY'], k);
        }
        if (tpl.cornerConfig) {
            out.cornerConfig = Object.assign({}, tpl.cornerConfig);
            scaleTplPx(out.cornerConfig, ['cornerRadiusAll', 'cornerRadiusTL', 'cornerRadiusTR',
                'cornerRadiusBL', 'cornerRadiusBR'], k, 0);
        }
        if (tpl.filmTearConfig) {
            out.filmTearConfig = Object.assign({}, tpl.filmTearConfig);
            scaleTplPx(out.filmTearConfig, ['filmPerforationSize', 'filmPerforationSpacing'], k, 1);
        }
        if (Array.isArray(tpl.layerList)) {
            out.layerList = tpl.layerList.map((l) => {
                if (!l) return l;
                const nl = Object.assign({}, l);
                scaleTplPx(nl, ['marginTop', 'marginBottom', 'marginLeft', 'marginRight'], k);
                if (l.strokeConfig) {
                    nl.strokeConfig = Object.assign({}, l.strokeConfig);
                    if (typeof nl.strokeConfig.strokeWidth === 'number') {
                        nl.strokeConfig.strokeWidth = Math.max(0, Math.round(nl.strokeConfig.strokeWidth * k * 100) / 100);
                    }
                    if (Array.isArray(nl.strokeConfig.strokeDashArray)) {
                        nl.strokeConfig.strokeDashArray = nl.strokeConfig.strokeDashArray
                            .map((v) => (typeof v === 'number' ? Math.round(v * k * 100) / 100 : v));
                    }
                }
                if (l.shadowGlowConfig) {
                    nl.shadowGlowConfig = Object.assign({}, l.shadowGlowConfig);
                    scaleTplPx(nl.shadowGlowConfig, ['shadowBlur', 'shadowOffsetX', 'shadowOffsetY', 'glowBlur'], k);
                }
                if (l.cornerConfig) {
                    nl.cornerConfig = Object.assign({}, l.cornerConfig);
                    scaleTplPx(nl.cornerConfig, ['cornerRadiusAll', 'cornerRadiusTL', 'cornerRadiusTR',
                        'cornerRadiusBL', 'cornerRadiusBR'], k, 0);
                }
                return nl;
            });
        }
        // decorConfig（文字/贴纸）与 logoElements 是「显示画布口径」的元素，不跟着缩：
        // 字号由 scalePresetFonts 单独换算，坐标是拖动/命中检测用的显示像素。
        return out;
    }
    // 留给回归测试直接验「代理尺度模板」，不用去偷看渲染中途的临时副本
    window.qfScaledTemplate = renderTemplate;
    function scalePresetFonts(tpl, im) {
        if (!tpl || !im) return;
        const el = im.el || {};
        const w = Number(im.srcW) || Number(el.naturalWidth) || Number(im.w) || 0;
        const h = Number(im.srcH) || Number(el.naturalHeight) || Number(im.h) || 0;
        const edge = Math.min(w, h) || TEXT_REF_EDGE;
        const k = Math.max(0.5, Math.min(2.5, edge / TEXT_REF_EDGE));
        const pk = proxyRatio(im);
        // 相框风格里的品牌水印走 autoExifSize(paramFs, 图宽) 做「按图宽自适应」。
        // 这里若把默认 33 改成引擎的 0 档，会再叠加一次 autoPf，宽图上品牌字会大出一倍。
        // 所以预设的 paramFontSize 保持原样，自适应交给引擎已有的那一次换算。
        const lines = (tpl.decorConfig && tpl.decorConfig.textLines) || [];
        lines.forEach((line) => {
            if (!line || line.align === 'exif') return; // exif 行引擎自己有 2000px 基准缩放
            // 自由文字是用户在字面画布上放的，x/y/字号都已是「逻辑显示像素」口径，
            // 换方向/裁切时画布显示尺寸没变，再乘一次 k 会让它突然变大。
            if (line.align === 'free') return;
            if (line._qfAutoFs == null) line._qfAutoFs = Number(line.fontSize) || 12;
            line.fontSize = Math.max(6, Math.round(line._qfAutoFs * k * pk));
        });
    }

    // 票券/电影票这类风格在预设里显式写空签名，表示「本预设默认不带署名/头像行」，
    // 不能用用户签名把它带出来。名单与桌面同源（StyleCaps）。
    function sigRowOffOf(t) {
        return !!(t && window.StyleCaps && window.StyleCaps.sigRowDefaultOff
            && window.StyleCaps.sigRowDefaultOff(t.photoFrameStyle));
    }

    // 「样式 › 恢复预设默认」：回到刚套用这个预设时的参数，照片和素材不动。
    // 走 applyPreset 是为了顺手压一步撤销 —— 手滑点错了还能退回来。
    window.qfmResetPreset = function () {
        if (!state.preset) { hint('当前没有套用预设'); return; }
        applyPreset(state.preset, { reset: true });
        if (state.page === 'edit') render('edit');
        hint('已恢复「' + (state.preset.templateName || '预设') + '」的默认参数');
    };
    function applyPreset(p, opts) {
        if (!p) return;
        if (p.puzzle && p.puzzle.layout === 'flow') {
            const min = flowMinPhotosOf(p.puzzle);
            if (state.images.length < min) {
                hint(`年度照片墙至少需要 ${min} 张照片，当前 ${state.images.length} 张；先多导入一些再套用`);
                return;
            }
        }
        pushUndo();
        if (!(opts && opts.skipRecent)) rememberRecent(p);
        // 普通风格顶掉机型卡之后，「取消机型」不该再退回一张早就过期的旧模板。
        if (!(p && p.device)) state.devicePrev = null;
        // 签名/头像参数：预设没写的键沿用用户当前值，与桌面 mergePreset 同口径。
        // 「头像纪念 / 签名+参数」等预设显式写 avatarShow:1，表示这套风格要带头像；
        // 票根类显式写 avatarShow:0，表示默认不带，不能被上一份模板盖回去。
        const prevT = state.template;
        state.preset = p;
        state.template = clone(p);
        normalizeDeviceBgFit(state.template);
        state.template.templateName = p.templateName || p._fileName || '';
        // 恢复默认时不继承上一份模板的任何值，完全按预设原样来
        const carry = !(opts && opts.reset);
        if (carry) {
            ['userSignature', 'signFont', 'signColor', 'avatarScale', 'signSize',
                'signIncludeModel', 'avatarShow', 'creditMode'].forEach((k) => {
                if (prevT[k] !== undefined && (state.template[k] === undefined || state.template[k] === null)) {
                    state.template[k] = prevT[k];
                }
            });
        }
        // 与桌面 mergePreset 同口径：预设里显式写的空签名不能一律当作「不带署名」。
        // 票券/电影票类的空签名是设计的一部分，保持空白；其余风格只是「预设没自带签名」，
        // 用户在「我的 → 昵称与签名」里填的署名要带过去。
        // 署名单独存一份本机偏好：从票券类（空签名）切回签名类时，上一份模板里已经没有
        // 可继承的签名了，只有这份偏好能把用户署名找回来。
        if (!sigRowOffOf(state.template)) {
            const mine = getUserSignature();
            if (mine) state.template.userSignature = mine;
            else if (carry && !state.template.userSignature && prevT && prevT.userSignature) {
                state.template.userSignature = prevT.userSignature;
            }
            if (!state.template.userSignature) state.template.userSignature = '清框影';
        }
        // 不要给没有 photoFrameStyle 的预设补一个风格名：引擎会把未知名字当成
        // 相框风格去查表，结果 23 个「默认图层」预设全变成灰色占位图。
        // 相机参数是「用户自己的东西」不是画风：换风格不该把填好的品牌/光圈清空。
        // 开关同理 —— 预设都显式写了 exifAutoText:0，只有「用户当前是开着的」才算意图，
        // 否则永远继承不到（都被预设的 0 盖掉）。
        const prevExif = carry && prevT && prevT.manualExif;
        if (prevExif && typeof prevExif === 'object' && Object.keys(prevExif).length) {
            state.template.manualExif = Object.assign({}, prevExif, state.template.manualExif || {});
        }
        if (carry && Number((prevT && prevT.decorConfig || {}).exifAutoText) === 1) {
            const dec = state.template.decorConfig || (state.template.decorConfig = {});
            dec.exifAutoText = 1;
        }
        A.template = state.template;
        scalePresetFonts(state.template, state.image);
        let jumpPuzzle = false;
        if (state.template.puzzle) {
            state.puzzle = state.template.puzzle;
            if (state.puzzle.layout === 'flow') {
                if (!state.puzzle.flowCount) state.puzzle.flowCount = 72;
                if (!state.puzzle.flowCols) state.puzzle.flowCols = 10;
                if (!state.puzzle.flowMinPhotos) state.puzzle.flowMinPhotos = 20;
                if (!state.puzzle.canvasRatio || state.puzzle.canvasRatio === 'auto') state.puzzle.canvasRatio = '16:9';
                if (!state.puzzle.flowYear) state.puzzle.flowYear = defaultFlowYear();
                rebuildFlowRects();
                state.puzzle.slots = {};
                if (state.images.length) {
                    for (let i = 0; i < puzzleCount(); i++) {
                        state.puzzle.slots[i] = { imageIndex: i, rotate: 0 };
                    }
                }
                state.tab = 'puzzle';
                state.activeSlot = 0;
                jumpPuzzle = true;
            }
        }
        const name = p.templateName || p._fileName || '已套用风格';
        if (state.image) {
            const b = stageEmpty.querySelector('b');
            if (b) b.textContent = name;
            hint(`已套用「${name}」`);
            renderPreview(true);
            playDevelop();
            stageBar(name, dimsOf(state.image));
        } else {
            hint(`已套用「${name}」，导入照片后生效`);
            stageBar(name, '未导入照片');
        }
        updateEmpty();
        // 只改高亮，不重建整面风格墙：重建会把滚动位置弹回顶部，
        // 用户挑到列表下半部分时每点一次就跳一次。
        panel.querySelectorAll('[data-preset]').forEach((b) => {
            const q = (window.QF_PRESETS || [])[Number(b.dataset.preset)];
            b.classList.toggle('active', q === p);
        });
        const plainBtn = document.getElementById('btnPlainStyle');
        if (plainBtn) plainBtn.classList.remove('active');
        if (jumpPuzzle) render('puzzle');
    }

    // 回到原图：清空边框/文字/Logo，但保留拼图配置——用户可能只是想去掉相框
    function applyPlainStyle() {
        pushUndo();
        state.devicePrev = null;
        const keepPuzzle = state.template && state.template.puzzle;
        const t = window.qfsNative.defaultTemplate();
        if (keepPuzzle) t.puzzle = keepPuzzle;
        state.preset = null;
        state.template = t;
        A.template = t;
        if (state.image) {
            renderPreview(true);
            stageBar('原图 · 无边框', dimsOf(state.image));
            hint('已去掉风格，回到原图');
        } else {
            stageBar('原图 · 无边框', '未导入照片');
            hint('已回到原图，导入照片后生效');
        }
        updateEmpty();
        panel.querySelectorAll('[data-preset]').forEach((b) => b.classList.remove('active'));
        const plain = document.getElementById('btnPlainStyle');
        if (plain) plain.classList.add('active');
    }

    // 临时把当前照片换成全尺寸源，渲染导出帧后立即还原。
    // 预览/调色缓存都按 im.el 的尺寸烘焙，换源后必须 invalidateGrade + ensureFullGrade，
    // 否则导出的仍是 1600px 代理放大的糊图。
    async function withFullImage(im, fn) {
        let full = null;
        let prevEl = null, prevW = 0, prevH = 0;
        try {
            if (!im || typeof window.qfFullSource !== 'function') {
                return await fn(1600, false, false);
            }
            hint('正在准备原尺寸…', 12000);
            full = await window.qfFullSource(im);
            if (!full || !full.canvas) return await fn(1600, false, false);
            // 方向：全尺寸重新解出来的是「没转过」的原图，导出前把用户点过的旋转/翻转重放一遍。
            // 先转出新画布再把原画布还回去，避免两张 6000px 同时驻留太久。
            if (im.ops && im.ops.length) {
                const baseCv = full.canvas;
                const turned = bakeOps(baseCv, im.ops);
                if (full.changed && baseCv !== im.el) {
                    try { baseCv.width = 0; baseCv.height = 0; } catch (_) {}
                }
                full = {
                    canvas: turned, changed: true,
                    fallback: !!full.fallback, capped: !!full.capped,
                    release() { try { turned.width = 0; turned.height = 0; } catch (_) {} }
                };
            }
            if (full.changed) {
                prevEl = im.el; prevW = im.w; prevH = im.h;
                im.el = full.canvas;
                im.w = full.canvas.naturalWidth || full.canvas.width;
                im.h = full.canvas.naturalHeight || full.canvas.height;
                // 字体是按代理比例缩过的，换回全尺寸后必须按成片口径重算，
                // 否则导出的字会沿用预览那份缩小后的字号（成片上字变小一半）。
                scalePresetFonts(state.template, im);
                if (typeof A.invalidateGrade === 'function') A.invalidateGrade(im);
                if (typeof window.ensureFullGrade === 'function') window.ensureFullGrade(im);
            }
            const target = Math.max(Number(im.w) || 0, Number(im.h) || 0) || 1600;
            return await fn(target, !!full.fallback, !!full.capped);
        } finally {
            if (prevEl) {
                im.el = prevEl; im.w = prevW; im.h = prevH;
                scalePresetFonts(state.template, im);
                if (typeof A.invalidateGrade === 'function') A.invalidateGrade(im);
            }
            if (full && full.release) full.release();
        }
    }

    // ── 导出选项：长边 / 格式 / 画质，记住上次选择 ───────────────────────
    const EXPORT_PREF_KEY = 'qfm_export';
    // scope: current = 当前照片，all = 照片库里每一张都按现在的风格导一遍
    const exportOpts = { maxEdge: 0, format: 'jpeg', quality: 0.92, scope: 'current', colorSpace: 'srgb', keepExif: 0, keepGps: 0, targetKb: 0 };
    // 只用于提示文案，不进偏好（免得 localStorage 里多一个会过期的张数）
    let exportAllCount = 0;
    // 「存相册」按钮只影响本次导出：原生直写相册，失败退系统分享；用完即清
    let pendingAlbumSave = false;
    async function deliverExport(data, filename, album) {
        // album 由导出入口决定并传进来；不能在这里消费全局标志，
        // 否则切图/批量的第 2 块起就退回系统分享。
        if (album && window.qfsNative && typeof window.qfsNative.saveToAlbum === 'function') {
            const r = await window.qfsNative.saveToAlbum(data, filename);
            if (r && r.ok) return r;
            if (r && !r.canceled) hint('直存相册失败：' + ((r && r.error) || '未知错误') + '，改用系统分享', 4800);
        }
        return window.qfsNative.saveImage(data, filename);
    }
    try {
        const saved = JSON.parse(Store.get(EXPORT_PREF_KEY, '{}'));
        if (saved && typeof saved === 'object') Object.assign(exportOpts, saved);
    } catch (_) { /* 坏数据就用默认 */ }
    if (['jpeg', 'png', 'webp'].indexOf(exportOpts.format) < 0) exportOpts.format = 'jpeg';
    if (['srgb', 'p3', 'adobergb'].indexOf(exportOpts.colorSpace) < 0) exportOpts.colorSpace = 'srgb';
    if (['current', 'all'].indexOf(exportOpts.scope) < 0) exportOpts.scope = 'current';
    if (!(Number(exportOpts.quality) > 0 && Number(exportOpts.quality) <= 1)) exportOpts.quality = 0.92;
    exportOpts.keepExif = Number(exportOpts.keepExif) === 1 ? 1 : 0;
    exportOpts.keepGps = Number(exportOpts.keepGps) === 1 ? 1 : 0;
    // 目标体积档位：0=不限制。只认 UI 里真实存在的档，防止手改 localStorage 塞进天文数字
    const TARGET_KB = [0, 500, 1024, 2048, 5120];
    exportOpts.targetKb = Math.max(0, Number(exportOpts.targetKb) || 0);
    if (TARGET_KB.indexOf(exportOpts.targetKb) < 0) {
        exportOpts.targetKb = TARGET_KB.reduce((a, b) =>
            Math.abs(b - exportOpts.targetKb) < Math.abs(a - exportOpts.targetKb) ? b : a, 0);
    }
    // 只认弹层里真实存在的档位；旧版本/手改 localStorage 的 1234 会让整排 chip 都没有选中态
    const EXPORT_SIZES = [0, 8192, 4096, 4000, 2000, 1080];
    exportOpts.maxEdge = Math.max(0, Number(exportOpts.maxEdge) || 0);
    if (EXPORT_SIZES.indexOf(exportOpts.maxEdge) < 0) {
        exportOpts.maxEdge = EXPORT_SIZES.reduce((a, b) =>
            Math.abs(b - exportOpts.maxEdge) < Math.abs(a - exportOpts.maxEdge) ? b : a, 0);
    }
    function saveExportOpts() {
        Store.set(EXPORT_PREF_KEY, JSON.stringify(exportOpts));
    }
    window.__qfExportOpts = exportOpts;   // 测试探针：只读引用
    function exportMime() {
        return exportOpts.format === 'png' ? 'image/png'
            : exportOpts.format === 'webp' ? 'image/webp' : 'image/jpeg';
    }
    function exportExt() {
        return exportOpts.format === 'png' ? 'png'
            : exportOpts.format === 'webp' ? 'webp' : 'jpg';
    }
    // WebP 编码器不写 ICC，硬转像素只会得到没有配置的错色文件；与桌面同口径。
    function effectiveColorSpace() {
        return exportOpts.format === 'webp' ? 'srgb' : exportOpts.colorSpace;
    }
    function canvasForExport(cv) {
        const cs = effectiveColorSpace();
        if (!cv || cs === 'srgb') return cv;
        const out = document.createElement('canvas');
        out.width = cv.width; out.height = cv.height;
        const ctx = out.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(cv, 0, 0);
        try {
            const img = ctx.getImageData(0, 0, out.width, out.height);
            if (window.QfsColorSpace && window.QfsColorSpace.convertRgbaInPlace(img.data, cs)) {
                ctx.putImageData(img, 0, 0);
                return out;
            }
        } catch (_) { /* 取不到像素就退回 sRGB，不输出错色文件 */ }
        return cv;
    }
    function exportTarget(srcLong) {
        const cap = Number(exportOpts.maxEdge) || 0;
        return cap > 0 ? Math.min(srcLong || cap, cap) : (srcLong || 0);
    }
    // 全尺寸画布走 toBlob（异步、可中途让出主线程），不再 toDataURL 出几十 MB 的字符串。
    // 宽色域 ICC 直接吃 Blob 的字节，省掉 dataURL → bytes → dataURL 两次 base64 往返。
    function canvasToBlob(cv, mime, quality) {
        return new Promise((resolve) => {
            try { cv.toBlob((b) => resolve(b), mime, quality); }
            catch (_) { resolve(null); }
        });
    }
    // 目标体积：对 JPEG quality 做有限次二分，命中后返回；始终留一档兜底。
    // 每次 toBlob 都是重活，最多迭代 5 次；质量下限 0.35 再压就糊得没有意义。
    // 注意命中后 quality 写回 exportOpts：下次同设置导出不必再二分。
    async function fitBlobToTarget(cv, mime, blob, targetKb) {
        const limit = targetKb * 1024;
        if (!blob || !limit || mime !== 'image/jpeg' || blob.size <= limit) return blob;
        let lo = 0.35, hi = exportOpts.quality > 0.35 ? exportOpts.quality : 0.92;
        let best = blob, bestQ = exportOpts.quality;
        // 质量已经很低还超限：直接试最低档，够不着就如实返回
        if (hi <= lo + 0.01) {
            const b = await canvasToBlob(cv, mime, lo);
            return b && b.size < blob.size ? (exportOpts.quality = lo, b) : blob;
        }
        for (let i = 0; i < 5; i++) {
            const mid = Math.round((lo + hi) / 2 * 100) / 100;
            if (mid <= lo || mid >= hi) break;
            const b = await canvasToBlob(cv, mime, mid);
            if (!b) break;
            if (b.size <= limit) { best = b; bestQ = mid; lo = mid; }  // 够小，试着再提质量
            else hi = mid;                                             // 太大，降质量
        }
        if (best.size <= limit) {
            exportOpts.quality = Math.round(bestQ * 100) / 100;
            // 命中档存回偏好：同设置再导出时一开始就用合适质量，不必每次都二分
            try { saveExportOpts(); } catch (_) {}
        }
        return best;
    }
    async function encodeImageCanvas(src, image) {
        const cv = canvasForExport(src);
        const mime = exportMime();
        let blob = await canvasToBlob(cv, mime, exportOpts.quality);
        // 老 WebView 不认 webp 时会悄悄回退 PNG；按实际类型回退 JPEG，保证后缀与内容一致
        if (mime === 'image/webp' && (!blob || blob.type !== 'image/webp')) {
            blob = await canvasToBlob(cv, 'image/jpeg', exportOpts.quality);
        }
        // 目标体积压缩：只在 JPEG 且超限时才反复编码；PNG/WebP 走各自的固定画质档
        if (blob && exportOpts.targetKb > 0) blob = await fitBlobToTarget(cv, mime, blob, exportOpts.targetKb);
        const cs = effectiveColorSpace();
        if (blob && mime === 'image/jpeg' && cs !== 'srgb' && window.QfsIcc) {
            try {
                const bytes = new Uint8Array(await blob.arrayBuffer());
                const withIcc = window.QfsIcc.applyIccToJpeg(bytes, cs);
                blob = new Blob([withIcc], { type: 'image/jpeg' });
            } catch (_) { /* 嵌入失败就按原 JPEG 出，不让导出整体失败 */ }
        }
        // 保留原拍摄时间：把原图 APP1/Exif 整段移植进成品。
        // GPS 默认剥离（隐私），只有显式勾选 keepGps 才带位置。任何失败都不阻断导出。
        if (blob && mime === 'image/jpeg' && exportOpts.keepExif === 1 && window.QfsExifWrite) {
            const app1 = image && image.exif && image.exif.__app1;
            if (app1) {
                try {
                    const bytes = new Uint8Array(await blob.arrayBuffer());
                    const withExif = window.QfsExifWrite.applyExifToJpeg(bytes, app1, exportOpts.keepGps !== 1);
                    blob = new Blob([withExif], { type: 'image/jpeg' });
                } catch (_) { /* 写回失败按原 JPEG 出 */ }
            }
        }
        return blob;
    }
    function encodeCanvas(image) { return encodeImageCanvas(canvas, image); }
    // 批量导出写进 CACHE 的文件名带时间戳，避免同名互相覆盖
    let exportSeq = 0;
    function uniqueExportName(base, suffix) {
        exportSeq += 1;
        return `${base}_${Date.now().toString(36)}_${exportSeq}.${suffix}`;
    }
    const exportSheetEl = document.getElementById('exportSheet');
    function srcLongEdge() {
        const im = state.image;
        if (!im) return 0;
        return Math.max(Number(im.srcW) || 0, Number(im.srcH) || 0)
            || Math.max(Number(im.w) || 0, Number(im.h) || 0);
    }
    function paintExportOpts() {
        const scopeRow = document.getElementById('rowScope');
        if (scopeRow) {
            // 拼图/切图的「全部」语义不同（拼图是整张版式、切图是逐块），不混在一起
            const multi = state.images.length > 1 && state.tab !== 'puzzle' && state.tab !== 'crop';
            scopeRow.hidden = !multi;
            if (!multi) exportOpts.scope = 'current';
            exportAllCount = state.images.length;
            document.querySelectorAll('#optScope .chip').forEach((b) => {
                b.classList.toggle('active', b.dataset.scope === (multi ? exportOpts.scope : 'current'));
                if (b.dataset.scope === 'all') b.textContent = `全部 ${state.images.length} 张`;
            });
        }
        const size = Number(exportOpts.maxEdge) || 0;
        document.querySelectorAll('#optSize .chip').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.size) === size);
        });
        // 成片比例是模板字段：高亮当前画布比例，导出时按它出图（只补边不裁照片）
        const curRatio = (state.template && state.template.canvasRatio) || 'original';
        document.querySelectorAll('#optRatio .chip').forEach((b) => {
            b.classList.toggle('active', b.dataset.ratio === curRatio);
        });
        document.querySelectorAll('#optFormat .chip').forEach((b) => {
            b.classList.toggle('active', b.dataset.format === exportOpts.format);
        });
        document.querySelectorAll('#optColorSpace .chip').forEach((b) => {
            b.classList.toggle('active', b.dataset.colorspace === exportOpts.colorSpace);
        });
        document.querySelectorAll('#optQuality .chip').forEach((b) => {
            b.classList.toggle('active', Math.abs(Number(b.dataset.quality) - exportOpts.quality) < 0.001);
        });
        // 保留拍摄时间只对 JPEG 生效，且要有原图 APP1 才值得给选项
        const app1 = state.image && state.image.exif && state.image.exif.__app1;
        const canKeepExif = exportOpts.format === 'jpeg' && !!app1;
        const rowKeep = document.getElementById('rowKeepExif');
        if (rowKeep) rowKeep.hidden = !canKeepExif;
        document.querySelectorAll('#optKeepExif .chip').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.keepexif) === exportOpts.keepExif);
        });
        document.querySelectorAll('#optTargetKb .chip').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.targetkb) === exportOpts.targetKb);
        });
        const rowQ = document.getElementById('rowQuality');
        if (rowQ) rowQ.hidden = exportOpts.format === 'png';
        const rowCs = document.getElementById('rowColorSpace');
        if (rowCs) rowCs.hidden = exportOpts.format !== 'jpeg';
        // 主按钮跟着范围走：选「全部」时写清楚要出几张，避免点下去才发现是一整批
        const go = document.getElementById('btnExportGo');
        if (go) {
            const many = exportOpts.scope === 'all' && state.images.length > 1
                && state.tab !== 'puzzle' && state.tab !== 'crop';
            go.textContent = many ? `导出全部 ${state.images.length} 张` : '保存 / 分享';
            // 没有照片也能进来改导出设置，只是不能真的导出
            go.disabled = !state.image && !state.images.length;
            const albumBtn = document.getElementById('btnExportAlbum');
            if (albumBtn) albumBtn.disabled = go.disabled;
        }
        const src = srcLongEdge();
        const out = exportTarget(src) || 0;
        const hintEl = document.getElementById('exportHint');
        if (hintEl) {
            const tab = state.tab;
            const fmt = exportOpts.format.toUpperCase();
            const quality = exportOpts.format === 'png' ? ' · 无损'
                : ` · 画质 ${Math.round(exportOpts.quality * 100)}%`;
            const cs = effectiveColorSpace() === 'srgb' ? ''
                : effectiveColorSpace() === 'p3' ? ' · Display P3' : ' · Adobe RGB';
            const ex = (exportOpts.keepExif === 1 && exportOpts.format === 'jpeg')
                ? (exportOpts.keepGps === 1 ? ' · 保留拍摄时间+位置' : ' · 保留拍摄时间') : '';
            const sizeGoal = (exportOpts.targetKb > 0 && exportOpts.format === 'jpeg')
                ? ` · 目标 ≤${exportOpts.targetKb >= 1024 ? (exportOpts.targetKb / 1024) + 'MB' : exportOpts.targetKb + 'KB'}` : '';
            let text = '先导入一张照片';
            if (src) {
                if (tab === 'crop') {
                    // 切图是整张成品按行列切，单块长边约为成片长边的 1/max(rows, cols)
                    const rows = Math.max(1, state.crop.rows), cols = Math.max(1, state.crop.cols);
                    const each = Math.max(1, Math.round(out / Math.max(rows, cols)));
                    text = `切图 ${rows}×${cols} · 原图长边 ${out}px · 每块约 ${each}px · ${fmt}${quality}${cs}${ex}${sizeGoal}`;
                } else if (exportOpts.scope === 'all' && exportAllCount > 1 && tab !== 'puzzle') {
                    // 批量导出每张按自己的尺寸来，不能拿当前照片的长边冒充「每张」
                    text = (exportOpts.maxEdge
                        ? `全部 ${exportAllCount} 张 · 每张长边不超过 ${exportOpts.maxEdge}px · ${fmt}${quality}${cs}`
                        : `全部 ${exportAllCount} 张 · 每张按原尺寸 · ${fmt}${quality}${cs}`) + ex + sizeGoal;
                } else {
                    const subject = tab === 'puzzle' ? '拼图' : '成品';
                    text = `${subject}长边 ${out}px · ${fmt}${quality}${cs}${ex}${sizeGoal}`;
                }
            }
            hintEl.textContent = text;
        }
        // 「我的 → 导出画质」的摘要要跟着改，不能等下次进页面才刷新
        refreshMine();
    }
    function openExportSheet() {
        if (state.exporting || state.importing) { hint('正在处理照片，稍等一下'); return; }
        // 设置项必须随时可改：0 张照片时也打开，只把主按钮置灰
        if (cropEdit) closeCropEdit(true);
        if (!state.image && !state.images.length) hint('先导入照片，再回来导出');
        paintExportOpts();
        exportSheetEl.hidden = false;
    }
    function closeExportSheet() { exportSheetEl.hidden = true; }
    if (exportSheetEl) {
        exportSheetEl.addEventListener('click', (e) => {
            const t = e.target;
            if (t.closest('[data-export-close]') || t.id === 'btnExportCancel') { closeExportSheet(); return; }
            const ratioBtn = t.closest('[data-ratio]');
            if (ratioBtn) {
                const before = canvas.width + 'x' + canvas.height;
                state.template.canvasRatio = ratioBtn.dataset.ratio;
                A.template = state.template;
                renderPreview(true);
                paintExportOpts();
                // 部分相框预设把版式钉死了；点完尺寸没变就说清楚，别让人以为没反应
                if (ratioBtn.dataset.ratio !== 'original') {
                    setTimeout(() => {
                        if (canvas.width + 'x' + canvas.height === before) {
                            hint('这个预设的版式是固定的，改比例不会变');
                        }
                    }, 420);
                }
                return;
            }
            const sizeBtn = t.closest('[data-size]');
            if (sizeBtn) { exportOpts.maxEdge = Number(sizeBtn.dataset.size) || 0; saveExportOpts(); paintExportOpts(); return; }
            const fmtBtn = t.closest('[data-format]');
            if (fmtBtn) { exportOpts.format = fmtBtn.dataset.format; saveExportOpts(); paintExportOpts(); return; }
            const csBtn = t.closest('[data-colorspace]');
            if (csBtn) { exportOpts.colorSpace = csBtn.dataset.colorspace; saveExportOpts(); paintExportOpts(); return; }
            const qBtn = t.closest('[data-quality]');
            if (qBtn) { exportOpts.quality = Number(qBtn.dataset.quality) || 0.92; saveExportOpts(); paintExportOpts(); return; }
            const keBtn = t.closest('[data-keepexif]');
            if (keBtn) { exportOpts.keepExif = Number(keBtn.dataset.keepexif) === 1 ? 1 : 0; saveExportOpts(); paintExportOpts(); return; }
            const tkBtn = t.closest('[data-targetkb]');
            if (tkBtn) {
                exportOpts.targetKb = Math.max(0, Number(tkBtn.dataset.targetkb) || 0);
                saveExportOpts(); paintExportOpts();
                if (exportOpts.targetKb && exportOpts.format !== 'jpeg') hint('目标大小只对 JPEG 生效');
                return;
            }
            const scBtn = t.closest('[data-scope]');
            if (scBtn) { exportOpts.scope = scBtn.dataset.scope === 'all' ? 'all' : 'current'; saveExportOpts(); paintExportOpts(); return; }
            if (t.id === 'btnExportGo' || t.id === 'btnExportAlbum') {
                pendingAlbumSave = t.id === 'btnExportAlbum';
                closeExportSheet();
                if (state.tab === 'crop') exportGrid();
                else if (exportOpts.scope === 'all' && state.tab !== 'puzzle' && state.images.length > 1) exportBatch();
                else exportCurrent();
            }
        });
    }

    async function exportCurrent() {
        if (state.exporting || state.importing) return;
        const wantAlbum = pendingAlbumSave;
        pendingAlbumSave = false;
        closeSplitCompare();
        if (state.editingText) closeTextEditor(true);
        const isPuzzle = state.tab === 'puzzle';
        if (isPuzzle) {
            if (!state.images.length) { hint('先导入照片'); return; }
        } else if (!state.image) { hint('先导入照片'); return; }
        state.exporting = true;
        acquireWakeLock();
        let blob = null;
        let note = '';
        try {
            if (isPuzzle) {
                showProgress('正在渲染拼图…', 15);
                // 拼图版式坐标固定在 1000 单位，只有 exportScale 能把成品真正放大到目标长边
                const target = exportTarget(4000) || 4000;
                renderPreview(true, { displayMax: target, uiDprOverride: 1, exportScale: target });
                if (target !== 4000) note = ` · 长边 ${target}px`;
                showProgress('正在编码拼图…', 55);
                // 拼图是跨照片的版式，不属于任何单张的 EXIF，这里不写回
                try { blob = await encodeCanvas(); }
                catch (e) { hint('导出失败：' + ((e && e.message) || e), 4200); return; }
            } else {
                // 先渲染全尺寸帧，再释放原图、编码。编码期间不再占着两张 6000px 画布。
                showProgress('正在准备原尺寸…', 10);
                await withFullImage(state.image, async (targetPx, fallback, capped) => {
                    if (fallback) note = ' · 全尺寸解码失败，已用预览尺寸';
                    else if (capped) note = ` · 已按 ${window.qfFullMaxEdge || 6000}px 上限导出`;
                    const out = Math.max(1, exportTarget(targetPx) || targetPx);
                    if (out !== targetPx) note = ` · 长边 ${out}px`;
                    showProgress('正在渲染成品…', 45);
                    renderPreview(true, { displayMax: out, uiDprOverride: 1, exportScale: out });
                });
                showProgress('正在编码…', 65);
                try { blob = await encodeCanvas(state.image); }
                catch (e) { hint('导出失败：' + ((e && e.message) || e), 4200); return; }
            }
            if (!blob || blob.size < 32) { hint('导出失败：画布为空'); return; }
            const base = String((state.image && state.image.name) || 'photo')
                .replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_');
            const suffix = isPuzzle ? '_拼图' : '_清框影';
            showProgress('正在保存…', 88);
            const r = await deliverExport(blob, uniqueExportName(base + suffix, exportExt()), wantAlbum);
            hideProgress();
            if (r && r.canceled) hint('已取消保存');
            else if (r && r.ok) hint((r.mode === 'album' ? '已保存到相册'
                : r.mode === 'share-fallback' ? '已调起系统分享，可存到相册'
                : r.mode === 'native' ? '已调起系统分享，可存到相册' : '已下载到本机') + note);
            else hint('保存失败：' + ((r && r.error) || '未知错误'), 4800);
        } catch (e) {
            hint('保存失败：' + ((e && e.message) || e), 4800);
        } finally {
            hideProgress();
            delete A.exportScale;
            // 导出帧可能是 4000px 拼图/原尺寸，保存结束后切回 1600px 预览，别让大画布常驻
            try { renderPreview(true); } catch (_) {}
            state.exporting = false;
        }
    }

    // 给「不是当前照片」的那一张渲染一帧：renderPreview 读的是 state.image，
    // 批量导出不能为了渲染把界面切来切去（面板会跟着重建、滚动位置也会跳）。
    function renderFrameFor(im, opts) {
        const tpl = renderTemplate(state.template, im);
        Object.assign(A, { dom: { canvas }, image: im, images: state.images, template: tpl }, renderStubs, opts || {});
        if (!opts || !('exportScale' in opts)) delete A.exportScale;
        try {
            if (typeof window.__render === 'function') window.__render(A, false);
        } catch (e) {
            console.warn('[mobile] batch render failed', e);
        } finally {
            A.template = state.template;
        }
    }

    // 批量导出：照片库里每张照片按当前风格（和当前导出设置）各导一张。
    // 原生端先把文件写进缓存、最后一次性调起分享面板——逐张分享会连着弹 N 次系统框。
    async function exportBatch() {
        if (state.exporting || state.importing) return;
        const wantAlbum = pendingAlbumSave;
        pendingAlbumSave = false;
        closeSplitCompare();
        const list = state.images.slice();
        if (!list.length) { hint('先导入照片'); return; }
        if (state.editingText) closeTextEditor(true);
        state.exporting = true;
        acquireWakeLock();
        state.batchRunning = true;
        state.batchCancel = false;
        const uris = [];
        let ok = 0, fail = 0;
        const suffix = exportExt();
        // 只有原生端能「先攒文件、最后分享一次」；浏览器里 writeCacheFile 返回空，
        // 退回逐张下载（本地调试用）
        const collect = typeof window.qfsNative.writeCacheFile === 'function'
            && typeof window.qfsNative.platform === 'function'
            && window.qfsNative.platform() !== 'web';
        try {
            for (let n = 0; n < list.length; n++) {
                if (state.batchCancel) break;
                const im = list[n];
                showProgress(`正在导出 ${n + 1}/${list.length}…（再点一次可取消）`, n / list.length * 100);
                // 让出一帧：全尺寸解码是同步重活，不 yield 的话进度条根本刷不出来
                await new Promise((r) => setTimeout(r, 0));
                try {
                    await withFullImage(im, async (targetPx) => {
                        const out = Math.max(1, exportTarget(targetPx) || targetPx);
                        renderFrameFor(im, { displayMax: out, uiDprOverride: 1, exportScale: out });
                    });
                    const data = await encodeCanvas(im);
                    if (!data || data.size < 32) throw new Error('画布为空');
                    const base = String(im.name || ('photo' + (n + 1)))
                        .replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_');
                    const filename = uniqueExportName(base + '_清框影', suffix);
                    if (collect) {
                        const uri = await window.qfsNative.writeCacheFile(data, filename);
                        if (!uri) throw new Error('写入失败');
                        uris.push(uri);
                    } else {
                        const r = await deliverExport(data, filename, wantAlbum);
                        if (!r || !r.ok) throw new Error((r && r.error) || '保存失败');
                    }
                    ok += 1;
                } catch (e) {
                    fail += 1;
                    console.warn('[mobile] batch item failed', im && im.name, e);
                }
            }
            if (uris.length) {
                showProgress('正在打开分享…', 96);
                const r = await window.qfsNative.shareFiles(uris, `清框影 · ${uris.length} 张`);
                // 无论成功、取消还是失败，临时文件都不留在 CACHE 里
                if (window.qfsNative.removeCacheFiles) await window.qfsNative.removeCacheFiles(uris);
                if (r && r.canceled) hint(`已取消分享（${ok} 张已生成，未保留缓存）`, 4200);
                else if (r && r.ok) hint(`已导出 ${ok} 张${fail ? `，${fail} 张失败` : ''}，可存相册或直接发`);
                else hint(`分享失败：${(r && r.error) || '未知错误'}`, 4800);
            } else if (ok) {
                hint(`已导出 ${ok} 张${fail ? `，${fail} 张失败` : ''}`);
            } else if (state.batchCancel) {
                hint('已取消批量导出');
            } else {
                hint('批量导出失败：没有成功的照片', 4800);
            }
        } finally {
            hideProgress();
            delete A.exportScale;
            // 批量渲染改过 A.image/template，也按别的照片重算过字号：切回当前照片的预览
            try {
                scalePresetFonts(state.template, state.image);
                renderPreview(true);
            } catch (_) {}
            state.exporting = false;
            state.batchRunning = false;
            state.batchCancel = false;
        }
    }

    // 从成品画布切一块（与 app-export.js 的 _sliceGrid 同口径：行优先、无留白）。
    // 逐块生成而不是一次切 9 块：6000px 画布上 9 块加起来又是一整张全尺寸图。
    function sliceOne(src, rows, cols, index, pad, offX, offY) {
        const rn = Math.max(1, Math.min(12, Math.round(rows) || 1));
        const cn = Math.max(1, Math.min(12, Math.round(cols) || 1));
        const p = Math.max(0, pad || 0);
        const ox = Math.max(-40, Math.min(40, Number(offX) || 0)) / 100;
        const oy = Math.max(-40, Math.min(40, Number(offY) || 0)) / 100;
        const sx = Math.round((ox > 0 ? ox : 0) * src.width);
        const sy = Math.round((oy > 0 ? oy : 0) * src.height);
        const sw = Math.max(1, src.width - Math.round(Math.abs(ox) * src.width));
        const sh = Math.max(1, src.height - Math.round(Math.abs(oy) * src.height));
        const r = Math.floor(index / cn), c = index % cn;
        const x = sx + Math.round(c * sw / cn), x2 = sx + Math.round((c + 1) * sw / cn);
        const y = sy + Math.round(r * sh / rn), y2 = sy + Math.round((r + 1) * sh / rn);
        const w = Math.max(1, x2 - x), h = Math.max(1, y2 - y);
        const cv = document.createElement('canvas');
        const g = cv.getContext('2d');
        if (p > 0) {
            cv.width = w + p * 2; cv.height = h + p * 2;
            g.fillStyle = '#ffffff'; g.fillRect(0, 0, cv.width, cv.height);
            g.drawImage(src, x, y, w, h, p, p, w, h);
        } else {
            cv.width = w; cv.height = h;
            g.drawImage(src, x, y, w, h, 0, 0, w, h);
        }
        return cv;
    }

    // 切图块放大预览：用当前成品画布现切一块，弹层里双指缩放 / 拖动 / 双击复位
    function openCropPreview(i) {
        const src = (canvas && canvas.width) ? canvas : (state.image && state.image.el);
        if (!src) { hint('先导入照片'); return; }
        let block = null, w = 0, h = 0;
        try {
            block = sliceOne(src, state.crop.rows, state.crop.cols, i,
                state.crop.pad, state.crop.offX, state.crop.offY);
            w = block.width; h = block.height;
            if (!w || !h) throw new Error('空画布');
            const url = block.toDataURL('image/jpeg', 0.85);
            openStyleModal({
                title: `第 ${i + 1} 块 · ${w}×${h}`,
                body: `<div class="crop-preview-stage"><img id="cropPreviewImg" src="${url}" alt="第 ${i + 1} 块"></div>`
                    + '<p class="panel-note">双指缩放 · 放大后拖动 · 双击复位</p>',
                actions: [{ label: '关闭', primary: true, onClick: () => closeStyleModal() }]
            });
            bindCropPreviewZoom(document.getElementById('cropPreviewImg'));
        } catch (e) {
            hint('这块还没生成预览：' + ((e && e.message) || e), 4200);
        } finally {
            if (block) { block.width = 0; block.height = 0; }
        }
    }
    function bindCropPreviewZoom(img) {
        if (!img) return;
        let z = 1, pan = { x: 0, y: 0 }, pinch = null;
        const pts = new Map();
        const apply = () => {
            img.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${z})`;
        };
        img.addEventListener('pointerdown', (e) => {
            pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
            try { img.setPointerCapture(e.pointerId); } catch (_) {}
            if (pts.size === 2) {
                const [a, b] = Array.from(pts.values());
                pinch = { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), z, pan: Object.assign({}, pan) };
            }
        });
        img.addEventListener('pointermove', (e) => {
            if (!pts.has(e.pointerId)) return;
            pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (pts.size >= 2 && pinch) {
                const [a, b] = Array.from(pts.values());
                z = Math.max(1, Math.min(6, pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
                apply();
            } else if (pts.size === 1 && z > 1) {
                const prev = img._qfLastPoint;
                if (prev) { pan.x += e.clientX - prev.x; pan.y += e.clientY - prev.y; apply(); }
                img._qfLastPoint = { x: e.clientX, y: e.clientY };
            }
        });
        const end = (e) => {
            pts.delete(e.pointerId);
            if (pts.size < 2) pinch = null;
            if (!pts.size) img._qfLastPoint = null;
        };
        ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => img.addEventListener(ev, end));
        img.addEventListener('dblclick', (e) => {
            e.preventDefault();
            z = 1; pan = { x: 0, y: 0 }; apply();
        });
    }

    // ── 风格收藏：91 款风格横滑找太慢，收藏与搜索都存本地 ─────────────────
    const FAV_KEY = 'qfm_favs';
    const favSet = new Set();
    try {
        (JSON.parse(Store.get(FAV_KEY, '[]')) || []).forEach((k) => {
            if (k) favSet.add(String(k));
        });
    } catch (_) { /* 坏数据就当没收藏过 */ }
    function favKey(p) { return p ? String(p._fileName || p.templateName || '') : ''; }

    // ── 自定义封面：内置预设的封面可以在本机换成自己的照片。
    // 不改动随包预设文件，只按预设 key 存一张小图覆盖显示；换设备不影响别人。
    const COVER_KEY = 'qfm_cover_overrides';
    let coverOverrides = {};
    try {
        const raw = JSON.parse(Store.get(COVER_KEY, '{}'));
        if (raw && typeof raw === 'object') coverOverrides = raw;
    } catch (_) { coverOverrides = {}; }
    function coverFor(key, fallback) { return (key && coverOverrides[key]) || fallback || ''; }
    function setCoverOverride(key, dataUrl) {
        if (!key) return false;
        coverOverrides[key] = String(dataUrl);
        try { Store.set(COVER_KEY, JSON.stringify(coverOverrides)); return true; }
        catch (_) { delete coverOverrides[key]; return false; }
    }
    function clearCoverOverride(key) {
        if (!key) return;
        delete coverOverrides[key];
        try { Store.set(COVER_KEY, JSON.stringify(coverOverrides)); } catch (_) {}
    }
    function saveFavs() {
        Store.set(FAV_KEY, JSON.stringify(Array.from(favSet)));
    }

    // ── 我的风格：把调好的模板存下来，换照片直接复用，也能用分享码发给别人 ────
    // 存的是「当前模板去掉拼图槽位」：槽位存的是照片索引，换一批照片就会指错人。
    const MY_STYLE_KEY = 'qfm_styles';
    const MY_STYLE_MAX = 12;
    const MY_STYLE_BYTES = 512 * 1024;
    let myStyles = [];
    try {
        const raw = JSON.parse(Store.get(MY_STYLE_KEY, '[]'));
        if (Array.isArray(raw)) {
            myStyles = raw.filter((x) => x && x.name && x.tpl && typeof x.tpl === 'object').slice(0, MY_STYLE_MAX);
        }
    } catch (_) { myStyles = []; }
    function saveMyStyles() {
        try { Store.set(MY_STYLE_KEY, JSON.stringify(myStyles)); return true; }
        catch (_) { return false; }
    }
    // 风格列表变化后统一刷新：在设计室就重画设计室，在风格墙才重画面板
    function afterStyleListChange() {
        if (state.page === 'design') renderDesign();
        else render('style');
        if (state.page === 'home') renderHome();
        refreshMine();
    }
    function myStyleNameSet() { return new Set(myStyles.map((x) => x.name)); }
    function nextStyleName() {
        const used = myStyleNameSet();
        let n = 1;
        while (used.has(`我的风格 ${n}`)) n += 1;
        return `我的风格 ${n}`;
    }
    // 同名时补「2」「3」，导入别人的风格不会把本地的顶掉
    function uniqueStyleName(name) {
        const base = String(name || '导入的风格').trim().slice(0, 18) || '导入的风格';
        const used = myStyleNameSet();
        if (!used.has(base)) return base;
        let n = 2;
        while (used.has(`${base} ${n}`)) n += 1;
        return `${base} ${n}`;
    }
    function styleForSave(name) {
        const t = JSON.parse(JSON.stringify(state.template || {}));
        delete t.puzzle;
        t.templateName = name;
        return t;
    }
    // 封面用离屏画布渲一张小图：存的时候渲一次，之后长廊里不用为了缩略图反复重绘
    function renderStyleCover(tpl) {
        if (!state.image || typeof window.__render !== 'function') return '';
        try {
            const tmp = document.createElement('canvas');
            // 引擎会调 applyZoomStyle/fitZoom，离屏渲染也得带上这组桩，否则相框管线直接抛
            window.__render(Object.assign({
                dom: { canvas: tmp }, image: state.image, images: state.images,
                template: renderTemplate(tpl, state.image)
            }, renderStubs, { displayMax: 260, uiDprOverride: 1 }), false);
            if (!tmp.width || !tmp.height) return '';
            return tmp.toDataURL('image/jpeg', 0.7);
        } catch (e) {
            console.warn('[mobile] cover render failed', e);
            return '';
        }
    }
    // 长按风格卡换封面：选一张照片，居中裁成 4:3 小图，按预设 key 覆盖本机显示
    async function pickCustomCover(key, name) {
        if (state.importing || state.exporting) { hint('正在处理照片，请稍候'); return; }
        let list = [];
        try { list = await window.qfsNative.pickImages(); }
        catch (e) { hint('选图失败：' + ((e && e.message) || e), 4200); return; }
        if (!list.length) return;
        const el = list[0] && list[0].el;
        if (!el) { hint('这张照片读不出来'); return; }
        try {
            const iw = el.naturalWidth || el.width || 0;
            const ih = el.naturalHeight || el.height || 0;
            if (!iw || !ih) throw new Error('图片尺寸无效');
            const cv = document.createElement('canvas');
            cv.width = 400; cv.height = 300;
            const g = cv.getContext('2d');
            let sw = iw, sh = iw * 3 / 4;
            if (sh > ih) { sh = ih; sw = ih * 4 / 3; }
            g.drawImage(el, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, 400, 300);
            if (!setCoverOverride(key, cv.toDataURL('image/jpeg', 0.78))) {
                hint('本机空间不足，封面没存上', 4200); return;
            }
            render(state.tab);
            if (state.page === 'home') renderHome();
            hint(`已把「${name}」的封面换成你的照片`);
        } catch (e) { hint('换封面失败：' + ((e && e.message) || e), 4200); }
    }
    // 风格卡是固定尺寸横滑卡，封面会被裁；这个弹层显示完整例图，可缩放/拖动
    function openCoverPreview(src, name) {
        if (!src) { hint('这个风格还没有例图'); return; }
        openStyleModal({
            title: name || '风格例图',
            body: `<div class="cover-preview-stage"><img id="coverPreviewImg" src="${esc(src)}" alt="${esc(name || '风格例图')}"></div>`
                + '<p class="panel-note">双指缩放 · 放大后拖动 · 双击复位</p>',
            actions: [{ label: '关闭', primary: true, onClick: () => closeStyleModal() }]
        });
        bindCropPreviewZoom(document.getElementById('coverPreviewImg'));
    }
    // 预设详情：全图例图 + 参数摘要 + 直接套用。
    // 与「⤢ 看大图」的区别是这里回答「这个风格到底改了什么」，避免盲选。
    function openPresetDetail(idx) {
        const p = (window.QF_PRESETS || [])[idx];
        if (!p) return;
        const items = (window.QF_WALL && window.QF_WALL.items) || [];
        const wall = items.find((x) => x.preset === p._fileName || x.name === p.templateName);
        const name = p.templateName || p._fileName || '这个风格';
        const cover = coverFor(favKey(p), wall && wall.cover ? wall.cover : '');
        const bm = p.baseMargin || {}, cc = p.cornerConfig || {}, le = p.lightEffect || {}, dc = p.decorConfig || {};
        const pad = [bm.marginTop, bm.marginRight, bm.marginBottom, bm.marginLeft]
            .map((v) => Number(v) || 0);
        const rows = [
            ['分类', p.templateTag || wall && wall.tag || '—'],
            ['相框', p.photoFrameStyle || '无'],
            ['边距', pad.some((v) => v) ? `上 ${pad[0]} · 右 ${pad[1]} · 下 ${pad[2]} · 左 ${pad[3]}` : '满幅'],
            ['圆角', Number(cc.cornerRadiusAll) > 0 ? String(cc.cornerRadiusAll) : '直角'],
            ['暗角', Number(le.vignetteEnable) === 1 ? `开 · ${le.vignetteStrength || 0}%` : '关'],
            ['漏光', Number(le.lightLeakEnable) === 1 ? `开 · ${le.lightLeakType || '暖'}` : '关'],
            ['颗粒', Number(le.filmGrainEnable) === 1 ? `开 · ${le.filmGrainIntensity || 0}%` : '关'],
            ['文字', `${(dc.textLines || []).length} 行${Number(dc.exifAutoText) === 1 ? ' · 含参数条' : ''}`],
            ['Logo / 图层', `${(p.logoElements || []).length} / ${(p.layerList || []).length}`]
        ];
        const body = (cover ? `<div class="cover-preview-stage compact"><img id="presetDetailImg" src="${esc(cover)}" alt="${esc(name)}"></div>` : '')
            + `<div class="exif-table">${rows.map(([k, v]) => `<div class="exif-line">`
                + `<span>${esc(k)}</span><b>${esc(String(v))}</b></div>`).join('')}</div>`
            + '<p class="panel-note">参数是这一款预设的初始设定，套用后都能在「版式 / 调色」里继续改。</p>';
        openStyleModal({
            title: name, body,
            actions: [
                { label: '关闭' },
                { label: '套用这个风格', primary: true, onClick: () => { closeStyleModal(); applyPreset(p); } }
            ]
        });
        const img = document.getElementById('presetDetailImg');
        if (img) bindCropPreviewZoom(img);
    }
    function openCoverActions(idx) {
        const p = (window.QF_PRESETS || [])[idx];
        if (!p) return;
        const key = favKey(p);
        const name = p.templateName || p._fileName || '这个风格';
        const has = !!(key && coverOverrides[key]);
        const acts = [{ label: '取消', onClick: () => closeStyleModal() }];
        if (has) acts.push({ label: '恢复默认封面', onClick: () => {
            clearCoverOverride(key);
            closeStyleModal();
            render(state.tab);
            if (state.page === 'home') renderHome();
            hint('已恢复默认封面');
        } });
        acts.push({ label: '选照片换封面', primary: true, onClick: () => {
            closeStyleModal();
            pickCustomCover(key, name);
        } });
        openStyleModal({
            title: name,
            body: '<p class="panel-note">封面只在这台设备上替换，风格本身不变。选一张照片后会居中裁成 4:3 小图。</p>',
            actions: acts
        });
    }

    function saveMyStyle(name) {
        if (!state.template) { hint('先套一个风格再存'); return; }
        const finalName = String(name || '').trim().slice(0, 18) || nextStyleName();
        const tpl = styleForSave(finalName);
        let size = 0;
        try { size = JSON.stringify(tpl).length; } catch (_) { size = 0; }
        if (size > MY_STYLE_BYTES) {
            hint('这个样式带较大的自定义 Logo（超过 512KB），暂不能存到本机', 4200);
            return;
        }
        const entry = { name: finalName, tpl, cover: renderStyleCover(tpl), at: Date.now() };
        const dup = myStyles.findIndex((x) => x.name === finalName);
        if (dup >= 0) myStyles[dup] = entry;
        else myStyles.unshift(entry);
        if (myStyles.length > MY_STYLE_MAX) myStyles.length = MY_STYLE_MAX;
        if (!saveMyStyles()) { hint('本机存储已满，删掉几个旧风格再试', 4200); return; }
        afterStyleListChange();
        hint(`已存为「${finalName}」，换照片也能直接套`);
    }
    // 复制风格：保留原条目，另存一份「XXX 副本」。名字冲突时再加序号，
    // 不覆盖原风格 —— 光影印记的「另存为我的模板」就是这个语义。
    function duplicateMyStyle(i) {
        const s = myStyles[i];
        if (!s) return;
        let name = String(s.name || '风格').slice(0, 12) + ' 副本';
        name = name.slice(0, 18);
        let n = 2;
        while (myStyles.some((x) => x.name === name)) {
            const suffix = ' 副本' + n;
            name = String(s.name || '风格').slice(0, 18 - suffix.length) + suffix;
            n += 1;
        }
        let tpl;
        try { tpl = JSON.parse(JSON.stringify(s.tpl || {})); }
        catch (_) { hint('这个风格的数据读不出来，复制失败'); return; }
        tpl.templateName = name;
        let size = 0;
        try { size = JSON.stringify(tpl).length; } catch (_) {}
        if (size > MY_STYLE_BYTES) { hint('本机空间不足，复制不了这一份', 4200); return; }
        myStyles.unshift({ name, tpl, cover: s.cover || renderStyleCover(tpl), at: Date.now() });
        if (myStyles.length > MY_STYLE_MAX) myStyles.length = MY_STYLE_MAX;
        if (!saveMyStyles()) { hint('本机存储已满，复制失败', 4200); return; }
        afterStyleListChange();
        hint(`已复制为「${name}」`);
    }
    function applyMyStyle(i) {
        const s = myStyles[i];
        if (!s) return;
        pushUndo();
        const t = JSON.parse(JSON.stringify(s.tpl));
        t.templateName = s.name;
        // 拼图槽位属于「这一批照片」，套样式时保留当前配置
        if (state.template && state.template.puzzle) t.puzzle = state.template.puzzle;
        state.preset = null;
        state.template = t;
        A.template = t;
        scalePresetFonts(t, state.image);
        if (state.image) {
            renderPreview(true);
            stageBar(s.name, dimsOf(state.image));
        } else {
            stageBar(s.name, '未导入照片');
        }
        updateEmpty();
        document.querySelectorAll('[data-preset]').forEach((b) => b.classList.remove('active'));
        const plain = document.getElementById('btnPlainStyle');
        if (plain) plain.classList.remove('active');
        panel.querySelectorAll('[data-my-style]').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.myStyle) === i);
        });
        hint(`已套用「${s.name}」`);
    }
    function removeMyStyle(i) {
        const s = myStyles[i];
        if (!s) return;
        myStyles.splice(i, 1);
        saveMyStyles();
        afterStyleListChange();
        hint(`已删除「${s.name}」`);
    }

    /* ── 分享码：与桌面端同一套 QFSCFG1:<base64> 格式，互导互通 ── */
    function styleShareCode(name) {
        const bundle = {
            v: 1, kind: 'qfs-config', app: 'qingframe-web', name,
            exportedAt: new Date().toISOString(), template: styleForSave(name)
        };
        const bytes = new TextEncoder().encode(JSON.stringify(bundle));
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return 'QFSCFG1:' + btoa(bin);
    }
    function decodeShareCode(text) {
        const raw = String(text || '').replace(/\s+/g, '');
        if (!raw) throw new Error('分享码为空');
        if (raw.indexOf('QFSCFG1:') !== 0) throw new Error('不是有效的分享码（应以 QFSCFG1: 开头）');
        let data;
        try {
            const bin = atob(raw.slice(8));
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            data = JSON.parse(new TextDecoder().decode(bytes));
        } catch (_) { throw new Error('分享码内容无法识别，可能没复制完整'); }
        let tpl = data, name = '';
        if (data && data.kind === 'qfs-config' && data.template && typeof data.template === 'object') {
            tpl = data.template; name = String(data.name || '');
        }
        // 模板有三种形态：相框风格(photoFrameStyle)、图层预设(layerList)、
        // 以及贴纸/文字型(layers/aiLayers)。只认前两种会把「极简细线」这类
        // 图层预设误判成坏码，导入静默失败。
        const usable = tpl && typeof tpl === 'object' && (
            typeof tpl.photoFrameStyle === 'string'
            || (Array.isArray(tpl.layerList) && tpl.layerList.length)
            || (Array.isArray(tpl.layers) && tpl.layers.length)
            || (Array.isArray(tpl.aiLayers) && tpl.aiLayers.length)
            || !!tpl.baseMargin || !!tpl.decorConfig || !!tpl.cornerConfig);
        if (!usable) throw new Error('分享码里没有可用的样式');
        return { tpl, name: name || String(tpl.templateName || '导入的风格') };
    }
    function importStyleCode(text) {
        const { tpl, name } = decodeStyleCodeSafe(text);
        if (!tpl) return false;
        tpl.puzzle && delete tpl.puzzle;
        const finalName = uniqueStyleName(name);
        myStyles.unshift({ name: finalName, tpl, cover: renderStyleCover(tpl), at: Date.now() });
        if (myStyles.length > MY_STYLE_MAX) myStyles.length = MY_STYLE_MAX;
        if (!saveMyStyles()) { hint('本机存储已满，删掉几个旧风格再试', 4200); return false; }
        afterStyleListChange();
        hint(`已导入「${finalName}」`);
        return true;
    }
    function decodeStyleCodeSafe(text) {
        try { return decodeShareCode(text); }
        catch (e) { hint((e && e.message) || '分享码无法识别', 4200); return { tpl: null, name: '' }; }
    }

    /* ── 小弹层：命名 / 分享码 / 删除确认都走这一个，样式复用导出面板那套 ── */
    let styleModalEl = null;
    function closeStyleModal() {
        if (styleModalEl) styleModalEl.remove();
        styleModalEl = null;
    }
    function openStyleModal(spec) {
        closeStyleModal();
        const el = document.createElement('div');
        el.className = 'modal';
        el.id = 'styleModal';
        el.innerHTML = `<div class="modal-mask" data-modal-close></div>
            <div class="modal-card" role="dialog" aria-modal="true" aria-label="${esc(spec.title)}">
                <h2>${esc(spec.title)}</h2>${spec.body || ''}
                <div class="modal-acts">${(spec.actions || []).map((a, i) =>
                    `<button type="button" class="act-btn${a.primary ? ' primary' : ''}" data-modal-act="${i}">${esc(a.label)}</button>`).join('')}</div>
            </div>`;
        document.body.appendChild(el);
        styleModalEl = el;
        el.addEventListener('click', (e) => {
            if (e.target.closest('[data-modal-close]')) { closeStyleModal(); return; }
            const b = e.target.closest('[data-modal-act]');
            if (!b) return;
            const act = (spec.actions || [])[Number(b.dataset.modalAct)];
            if (act && typeof act.onClick === 'function') act.onClick(el);
        });
        return el;
    }
    function openSaveStyleModal() {
        const def = nextStyleName();
        const el = openStyleModal({
            title: '存为我的风格',
            body: `<input id="styleNameInput" class="modal-input name-input" value="${esc(def)}" maxlength="18" enterkeyhint="done">`
                + `<p class="modal-note">只存边框 / 文字 / 参数，不含照片和拼图槽位；套到别的照片上会按新照片尺寸重算字号。</p>`,
            actions: [
                { label: '取消' },
                { label: '保存', primary: true, onClick: (root) => {
                    const v = (root.querySelector('#styleNameInput').value || '').trim() || def;
                    closeStyleModal();
                    saveMyStyle(v);
                } }
            ]
        });
        const inp = el.querySelector('#styleNameInput');
        if (inp) {
            inp.focus(); inp.select();
            inp.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                const v = (inp.value || '').trim() || def;
                closeStyleModal();
                saveMyStyle(v);
            });
        }
    }
    async function openShareCodeModal() {
        if (!state.template) { hint('先套一个风格'); return; }
        const name = (state.template.templateName || '我的风格').trim() || '我的风格';
        let code = '';
        try { code = styleShareCode(name); }
        catch (e) { hint('生成分享码失败：' + ((e && e.message) || e), 4200); return; }
        const el = openStyleModal({
            title: '样式分享码',
            body: `<textarea id="styleCodeBox" class="modal-input code-box" readonly>${esc(code)}</textarea>`
                + `<p class="modal-note" id="styleCodeNote">约 ${Math.round(code.length / 1024)} KB。复制发给朋友，对方在「我的 → 从分享码导入」里粘贴即可。</p>`,
            actions: [
                { label: '关闭' },
                { label: '复制', primary: true, onClick: async () => {
                    try {
                        await navigator.clipboard.writeText(code);
                        hint('分享码已复制');
                        closeStyleModal();
                    } catch (_) {
                        const box = document.getElementById('styleCodeBox');
                        if (box) { box.select(); box.setSelectionRange(0, code.length); }
                        const note = document.getElementById('styleCodeNote');
                        if (note) note.textContent = '自动复制被系统拦下了，已全选，长按「拷贝」即可。';
                    }
                } }
            ]
        });
        try {
            await navigator.clipboard.writeText(code);
            const note = el.querySelector('#styleCodeNote');
            if (note) note.textContent = `约 ${Math.round(code.length / 1024)} KB，已复制到剪贴板。`;
        } catch (_) { /* 拿不到剪贴板就让用户手动复制，不算失败 */ }
    }
    function openImportCodeModal() {
        openStyleModal({
            title: '从分享码导入',
            body: `<textarea id="styleImportBox" class="modal-input code-box" placeholder="粘贴 QFSCFG1: 开头的分享码"></textarea>`
                + `<p class="modal-note">导入后出现在「我的风格」，不会动当前照片。</p>`,
            actions: [
                { label: '取消' },
                { label: '导入', primary: true, onClick: async (root) => {
                    const box = root.querySelector('#styleImportBox');
                    let text = (box && box.value) || '';
                    if (!text.trim()) {
                        try { text = await navigator.clipboard.readText(); } catch (_) { text = ''; }
                    }
                    if (!text.trim()) { hint('先粘贴分享码'); return; }
                    if (importStyleCode(text)) closeStyleModal();
                } }
            ]
        });
    }
    function renameMyStyle(i, name) {
        const s = myStyles[i];
        if (!s) return;
        const finalName = String(name || '').trim().slice(0, 18);
        if (!finalName) { hint('名字不能为空'); return; }
        if (finalName === s.name) return;
        if (myStyles.some((x, k) => k !== i && x.name === finalName)) {
            hint('已经有同名风格了，换个名字'); return;
        }
        s.name = finalName;
        if (s.tpl) s.tpl.templateName = finalName;
        saveMyStyles();
        afterStyleListChange();
        hint(`已改名为「${finalName}」`);
    }
    function openRenameStyleModal(i) {
        const s = myStyles[i];
        if (!s) return;
        const el = openStyleModal({
            title: '重命名风格',
            body: `<input id="styleRenameInput" class="modal-input name-input" value="${esc(s.name)}" maxlength="18" enterkeyhint="done">`
                + `<p class="modal-note">改完名字后，卡片与分享码都会用新名字。</p>`,
            actions: [
                { label: '取消' },
                { label: '保存', primary: true, onClick: (root) => {
                    const v = (root.querySelector('#styleRenameInput').value || '').trim() || s.name;
                    closeStyleModal();
                    renameMyStyle(i, v);
                } }
            ]
        });
        const inp = el.querySelector('#styleRenameInput');
        if (inp) {
            inp.focus(); inp.select();
            inp.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                const v = (inp.value || '').trim() || s.name;
                closeStyleModal();
                renameMyStyle(i, v);
            });
        }
    }
    async function pickMyCover(i) {
        const s = myStyles[i];
        if (!s) return;
        if (state.importing || state.exporting) { hint('正在处理照片，请稍候'); return; }
        let list = [];
        try { list = await window.qfsNative.pickImages(); }
        catch (e) { hint('选图失败：' + ((e && e.message) || e), 4200); return; }
        if (!list.length) return;
        const el = list[0] && list[0].el;
        if (!el) return;
        try {
            const iw = el.naturalWidth || el.width || 0;
            const ih = el.naturalHeight || el.height || 0;
            if (!iw || !ih) throw new Error('图片尺寸无效');
            const cv = document.createElement('canvas');
            cv.width = 400; cv.height = 300;
            const g = cv.getContext('2d');
            let sw = iw, sh = iw * 3 / 4;
            if (sh > ih) { sh = ih; sw = ih * 4 / 3; }
            g.drawImage(el, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, 400, 300);
            s.cover = cv.toDataURL('image/jpeg', 0.78);
            if (!saveMyStyles()) { hint('本机空间不足，封面没存上', 4200); return; }
            render(state.tab);
            if (state.page === 'home') renderHome();
            hint(`已换「${s.name}」的封面`);
        } catch (e) { hint('换封面失败：' + ((e && e.message) || e), 4200); }
    }
    function openMyStyleActions(i) {
        const s = myStyles[i];
        if (!s) return;
        openStyleModal({
            title: `管理「${s.name}」`,
            body: '<p class="modal-note">可以复制一份再改、改名或换封面；删除不可撤销，之后只能靠分享码找回。</p>',
            actions: [
                { label: '取消' },
                { label: '删除', primary: true, onClick: () => { closeStyleModal(); removeMyStyle(i); } },
                { label: '重命名', onClick: () => { closeStyleModal(); openRenameStyleModal(i); } },
                { label: '复制', onClick: () => { closeStyleModal(); duplicateMyStyle(i); } },
                { label: '换封面', onClick: () => { closeStyleModal(); pickMyCover(i); } }
            ]
        });
    }
    // 搜索只隐藏卡片、不重建整面墙，输入焦点和滚动位置都不会跳
    function applyStyleQuery() {
        const q = state.query.trim().toLowerCase();
        // 分母取当前面板实际渲染出来的卡数：自建风格也在这里，收藏/分类筛选后也会变，
        // 不能拿内置预设总数硬除，否则会出现「0 / 91 款」却还有卡可见。
        const cells = panel.querySelectorAll('.style-cell[data-q]');
        let n = 0;
        cells.forEach((cell) => {
            const hit = !q || String(cell.dataset.q || '').indexOf(q) >= 0;
            cell.hidden = !hit;
            if (hit) n += 1;
        });
        // 「原图」卡不是风格，搜索时先收起来，免得占着结果位
        const plain = panel.querySelector('[data-plain]');
        if (plain) plain.hidden = !!q;
        const cnt = document.getElementById('styleCount');
        if (cnt) cnt.textContent = `${n} / ${cells.length} 款`;
        const empty = document.getElementById('styleEmpty');
        if (empty) empty.hidden = n > 0;
    }

    // 风格专题：比 tag 更贴近「我要找边框」的意图。按风格名/相框类型/分类词匹配，
    // 与 tag 筛选可叠加（先选「边框」专题，再点「胶片」tag 取交集）。
    const STYLE_TOPICS = [
        ['全部', null],
        ['边框', /frame|border|card|stamp|ticket|邮票|票根|报纸|双线|画框|相框|拍立得|胶片|电影|宽荧幕|卡片/i],
        ['胶片', /film|胶片|菲林|portra|kodak|颗粒|漏光|撕边|双胶片/i],
        ['极简', /minimal|极简|白边|黑边|留白|纯色|白框|黑框|白底/i],
        ['电影', /movie|ticket|cinema|电影|票根|宽荧幕|letterbox/i],
        ['拍立得', /polaroid|拍立得|手写/i]
    ];
    function topicMatch(x, topic) {
        const def = STYLE_TOPICS.find(([k]) => k === topic);
        if (!def || !def[1]) return true;
        return def[1].test(`${x.p.photoFrameStyle || ''} ${x.name} ${x.tag}`);
    }

    function stylePage() {
        const presets = window.QF_PRESETS || [];
        const items = (window.QF_WALL && window.QF_WALL.items) || [];
        const byName = new Map(items.map((it) => [it.preset, it]));
        const tags = ['全部', ...Array.from(new Set(items.map((it) => it.tag).filter(Boolean)))];
        const q = state.query.trim().toLowerCase();
        const all = presets.map((p, i) => {
            const name = p.templateName || p._fileName || ('风格 ' + (i + 1));
            const wall = byName.get(p.templateName || p._fileName);
            return { p, i, wall, name, tag: (wall && wall.tag) || '', key: favKey(p) };
        });
        let shown = state.filter === '全部' ? all : all.filter((x) => x.tag === state.filter);
        if (state.topic !== '全部') shown = shown.filter((x) => topicMatch(x, state.topic));
        if (state.favOnly) shown = shown.filter((x) => favSet.has(x.key));
        if (q) shown = shown.filter((x) => (x.name + ' ' + x.tag).toLowerCase().indexOf(q) >= 0);
        const chips = tags.filter((t) => t !== '全部' && STYLE_TOPICS.every(([k]) => k !== t))
            .map((t) => `<button class="chip${state.filter === t ? ' active' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('');
        // 专题和标签合成一排：两排都带「全部」、还都有「胶片」，看着像两套层级，
        // 而且能同时选中两个分类取交集，很容易点出 0 结果。
        const topicChips = STYLE_TOPICS.map(([k]) => {
            const on = k === '全部'
                ? (state.topic === '全部' && state.filter === '全部')
                : state.topic === k;
            return `<button class="chip topic-chip${on ? ' active' : ''}" data-topic="${esc(k)}">${esc(k)}</button>`;
        }).join('');
        const favChip = `<button class="fav-chip${state.favOnly ? ' on' : ''}" data-fav-toggle="1" aria-pressed="${state.favOnly}">★ ${favSet.size}</button>`;
        // 套了风格之后也要能回到「无边框」：放在长廊最前面，用当前照片当封面
        const plainCover = state.image ? thumbOf(state.image, 0.5) : '';
        // dataURL 已经有几十上百 KB，再塞进 background-image 等于把字符串翻倍；
        // 这类卡只用纯色底，文件封面才铺虚化层。
        const shotBg = (u) => (u && u.indexOf('data:') !== 0) ? ` style="background-image:url('${esc(u)}')"` : '';
        const plainCard = (!q && !state.favOnly && state.filter === '全部' && state.topic === '全部')
            ? `<div class="style-cell" data-plain="1">
                   <button class="style-big${!state.preset ? ' active' : ''}" id="btnPlainStyle" type="button" aria-label="原图，无边框">
                       ${plainCover ? `<span class="style-shot"${shotBg(plainCover)}><img src="${esc(plainCover)}" alt=""></span>` : ''}<span>原图 · 无边框</span>
                   </button>
               </div>`
            : '';
        // 横向大卡：封面就是风格效果，点一下立刻套到画布上（实时预览）
        const cards = shown.map(({ p, i, wall, name, tag, key }) => {
            const active = state.preset && state.preset._fileName === p._fileName;
            const cover = coverFor(key, wall && wall.cover ? wall.cover : '');
            const on = favSet.has(key);
            return `<div class="style-cell" data-q="${esc((name + ' ' + tag).toLowerCase())}">`
                + `<button class="style-big${active ? ' active' : ''}" data-preset="${i}" aria-label="${esc(name)}">`
                + `${cover ? `<span class="style-shot"${shotBg(cover)}><img src="${esc(cover)}" loading="lazy" alt=""></span>` : ''}<span>${esc(name)}</span></button>`
                + (cover ? `<button class="style-zoom" data-zoom-preset="${i}" type="button" aria-label="看完整例图 ${esc(name)}" title="看完整例图">⤢</button>` : '')
                + `<button class="style-detail" data-detail-preset="${i}" type="button" aria-label="看 ${esc(name)} 的参数详情" title="风格详情">ⓘ</button>`
                + `<button class="fav-btn${on ? ' on' : ''}" data-fav="${esc(key)}" aria-label="${on ? '取消收藏' : '收藏'} ${esc(name)}" title="收藏">★</button>`
                + `</div>`;
        }).join('');
        // 我存下来的风格排在内置风格前面（同一根长廊，不额外占一段高度）：
        // 收藏/分类筛选时不掺进来；搜索时按名字一起筛，自建风格不该在结果里隐身。
        const showMine = myStyles.length && !state.favOnly && state.filter === '全部';
        const mineCards = showMine ? myStyles.map((s2, i) =>
            `<div class="style-cell" data-q="${esc((s2.name + ' 我的').toLowerCase())}" data-mine="1">
                <button class="style-big" data-my-style="${i}" aria-label="我的风格 ${esc(s2.name)}">
                    ${s2.cover ? `<span class="style-shot"${shotBg(s2.cover)}><img src="${esc(s2.cover)}" alt=""></span>` : ''}<span>${esc(s2.name)}</span>
                    <small class="own-badge">我的</small>
                </button>
                ${s2.cover ? `<button class="style-zoom" data-zoom-my="${i}" type="button" aria-label="看完整例图 ${esc(s2.name)}" title="看完整例图">⤢</button>` : ''}
            </div>`).join('') : '';
        return `
            <div class="style-head"><h2>选一个风格</h2>
                <div class="head-acts">
                    <span class="style-count" id="styleCount">${shown.length} / ${presets.length} 款</span>
                    <button class="mini-act" id="btnSaveStyle" type="button" aria-label="把当前样式存为我的风格">＋ 存当前</button>
                </div>
            </div>
            ${currentStrip()}
            <div class="style-search">
                <input id="styleQuery" type="search" enterkeyhint="search" placeholder="搜风格或分类，如 拍立得 / 胶片" value="${esc(state.query)}">
                ${favChip}
            </div>
            <div class="chips style-topics">${topicChips}${chips}</div>
            <div class="style-rail">${plainCard}${mineCards}${cards}</div>
            <p class="panel-note" id="styleEmpty"${shown.length ? ' hidden' : ''}>没有匹配的风格，换个关键词，或点「★ 收藏」看已收藏的风格。</p>`;
    }

    const PUZZLE_N = { single: 1, h2: 2, v2: 2, as2: 2, h3: 3, v3: 3, grid4: 4, as4: 4, h4: 4, v4: 4, grid6: 6, grid9: 9 };
    const PUZZLE_LABEL = {
        single: '单张', h2: '左右两格', v2: '上下两格', as2: '一大一小',
        h3: '横三格', v3: '竖三格', grid4: '四宫格', as4: '一大多小',
        h4: '横四格', v4: '竖四格', grid6: '六宫格', grid9: '九宫格', flow: '照片墙', collage: '拼贴墙（不规则）'
    };
    function puzzleLabel(layout) { return PUZZLE_LABEL[layout] || layout; }
    function puzzleCount() {
        if (state.puzzle && state.puzzle.layout === 'flow') {
            const actual = Array.isArray(state.puzzle.flowRects) ? state.puzzle.flowRects.length : 0;
            const n = Math.round(Number(actual || state.puzzle.flowCount) || 72);
            return Math.max(1, Math.min(120, n));
        }
        return PUZZLE_N[state.puzzle && state.puzzle.layout] || 1;
    }
    function flowMinPhotosOf(pz) {
        return Math.max(8, Math.min(120, Math.round(Number(pz && pz.flowMinPhotos) || 20)));
    }
    function clampActiveSlot() {
        const n = puzzleCount();
        const i = Number(state.activeSlot) || 0;
        state.activeSlot = Math.min(Math.max(0, i), n - 1);
    }

    // 年份是巨大厚笔画渐变数字，笔画镂空处透出照片；width = 数字块占画布宽比例。
    function defaultFlowYear() {
        return { text: '2026', width: 0.9, from: '#ff7898', to: '#ffc94f' };
    }

    function rebuildFlowRects() {
        const pz = state.puzzle;
        if (!pz || pz.layout !== 'flow' || typeof window.__buildFlowRects !== 'function') return false;
        const all = state.images.map((im) => ({
            w: im.w || (im.el && im.el.naturalWidth) || 1,
            h: im.h || (im.el && im.el.naturalHeight) || 1
        }));
        if (all.length < flowMinPhotosOf(pz)) {
            pz.flowRects = [];
            pz.slots = {};
            return false;
        }
        const target = Math.max(1, Math.min(120, Math.round(Number(pz.flowCount) || 72)));
        pz.flowRects = window.__buildFlowRects(pz, all.slice(0, Math.min(target, all.length)));
        return true;
    }

    function reflowWall() {
        if (!state.puzzle || state.puzzle.layout !== 'flow' || !state.images.length) { hint('先导入照片'); return; }
        const min = flowMinPhotosOf(state.puzzle);
        if (state.images.length < min) { hint(`年度照片墙至少需要 ${min} 张照片，当前 ${state.images.length} 张`); return; }
        pushUndo();
        if (!rebuildFlowRects()) return;
        state.puzzle.slots = {};
        const n = puzzleCount();
        for (let i = 0; i < n; i++) state.puzzle.slots[i] = { imageIndex: i, rotate: 0 };
        state.activeSlot = 0;
        render('puzzle');
        hint(`照片墙已重排为 ${n} 格，每张照片只出现一次`);
    }

    function paintSlotControls() {
        if (state.tab !== 'puzzle') return;
        const sc = state.puzzle.slots[state.activeSlot] || {};
        const z = sc.zoom == null ? 100 : (Number(sc.zoom) || 100);
        const ox = Number(sc.offsetX) || 0, oy = Number(sc.offsetY) || 0;
        const zi = document.getElementById('slotZoom');
        if (zi) {
            zi.value = String(z);
            const out = document.getElementById('outSlotZoom');
            if (out) out.textContent = z + '%';
        }
        [['slotOffX', 'outSlotOffX', ox], ['slotOffY', 'outSlotOffY', oy]].forEach(([id, oid, v]) => {
            const el = document.getElementById(id);
            if (el) el.value = String(v);
            const out = document.getElementById(oid);
            if (out) out.textContent = String(v);
        });
    }

    function puzzlePage() {
        const layouts = Object.keys(window.PUZZLE_LAYOUT_TYPES || {});
        const n = puzzleCount();
        const chips = layouts.map((l) => `<button class="chip${state.puzzle.layout === l ? ' active' : ''}" data-layout="${l}">${puzzleLabel(l)}</button>`).join('');
        const cells = Array.from({ length: n }, (_, i) => {
            const sc = state.puzzle.slots[i] || {};
            const im = state.images[sc.imageIndex];
            const t = thumbOf(im, 0.6);
            const thumb = t ? `<img src="${t}" alt="">` : '';
            return `<button class="slot-mini${state.activeSlot === i ? ' active' : ''}" data-slot="${i}" aria-label="第 ${i + 1} 格">`
                + `${thumb}<small>${i + 1}</small></button>`;
        }).join('');
        const photos = state.images.map((im, i) => {
            const armed = state.pendingDel === i;
            return `<span class="photo-cell${armed ? ' armed' : ''}">`
                + `<button class="photo-thumb" data-photo="${i}" title="放入第 ${state.activeSlot + 1} 格"><img src="${thumbOf(im, 0.5)}" alt=""><small>${i + 1}</small></button>`
                + `<button class="photo-del" data-del-photo="${i}" aria-label="移除第 ${i + 1} 张">${armed ? '!' : '×'}</button>`
                + `</span>`;
        }).join('') + '<button class="photo-add" id="btnAddPhotos" type="button" aria-label="添加照片">＋</button>';
        return `
            <div class="chips">${chips}</div>
            <div class="slot-strip">${cells}</div>
            <div class="puzzle-acts">
                <button id="btnRotateSlot">旋转选中格</button>
                <button id="btnClearSlot">清空选中格</button>
                <button id="btnFillAll">一键铺满</button>
            </div>
            ${state.puzzle.layout === 'flow' ? `<details class="ctl-group" open><summary>年度照片墙</summary>
                <p class="panel-note">巨大渐变 2026 压在照片墙上，数字镂空处透出照片；照片错落拼贴，每张只出现一次。</p>
                <p class="panel-note">${(() => {
                    const min = flowMinPhotosOf(state.puzzle);
                    const actual = Array.isArray(state.puzzle.flowRects) ? state.puzzle.flowRects.length : 0;
                    return `至少导入 ${min} 张；当前 ${state.images.length} 张，实际铺 ${actual} 张。`;
                })()}</p>
                <div class="ctl-row"><label>年份数字</label><input type="text" id="wallYear" maxlength="4" value="${esc((state.puzzle.flowYear || {}).text || '2026')}"></div>
                <div class="ctl-row"><label>数字占宽</label><input type="range" id="wallSize" min="50" max="100" step="1" value="${Math.max(50, Math.min(100, Math.round(((state.puzzle.flowYear || {}).width == null ? 0.9 : state.puzzle.flowYear.width) * 100)))}"><output id="outWallSize">${Math.max(50, Math.min(100, Math.round(((state.puzzle.flowYear || {}).width == null ? 0.9 : state.puzzle.flowYear.width) * 100)))}%</output></div>
                <div class="ctl-row"><label>最多用图</label><input type="range" id="wallCount" min="20" max="120" step="1" value="${Number(state.puzzle.flowCount) || 72}"><output id="outWallCount">${Array.isArray(state.puzzle.flowRects) && state.puzzle.flowRects.length ? state.puzzle.flowRects.length : (Number(state.puzzle.flowCount) || 72)}</output></div>
                <div class="ctl-row"><label>最多列数</label><input type="range" id="wallCols" min="4" max="12" step="1" value="${Number(state.puzzle.flowCols) || 10}"><output id="outWallCols">${Number(state.puzzle.flowCols) || 10}</output></div>
                <button id="btnWallReflow" type="button">按照片重排照片墙</button>
            </details>` : ''}
            <details class="ctl-group" open><summary>选中格 · 单张调整</summary>
                ${(() => {
                    const sc = state.puzzle.slots[state.activeSlot] || {};
                    const nv = (v, d) => { const n = Number(v); return isFinite(n) ? Math.max(-100, Math.min(100, n)) : d; };
                    const z = sc.zoom == null ? 100 : Number(sc.zoom) || 100;
                    const ox = nv(sc.offsetX, 0);
                    const oy = nv(sc.offsetY, 0);
                    return `<p class="panel-note">第 ${state.activeSlot + 1} 格 · 双指在这张照片上缩放，单指拖动可平移</p>`
                        + `<div class="ctl-row"><label>单格缩放</label><input type="range" id="slotZoom" data-reset="100" min="50" max="300" step="5" value="${z}"><output id="outSlotZoom">${z}%</output></div>`
                        + `<div class="ctl-row"><label>单格位移 X</label><input type="range" id="slotOffX" data-reset="0" min="-100" max="100" step="5" value="${ox}"><output id="outSlotOffX">${ox}</output></div>`
                        + `<div class="ctl-row"><label>单格位移 Y</label><input type="range" id="slotOffY" data-reset="0" min="-100" max="100" step="5" value="${oy}"><output id="outSlotOffY">${oy}</output></div>`;
                })()}
            </details>
            <details class="ctl-group"><summary>版式设置</summary>
                <div class="ctl-row"><label>格子间距</label><input type="range" data-puzzle-opt="gap" data-reset="0" min="0" max="30" step="1" value="${Number(state.puzzle.gap) || 0}"><output>${Number(state.puzzle.gap) || 0}</output></div>
                <div class="ctl-row"><label>模糊底色</label><input type="checkbox" data-puzzle-opt="bgMode"${(state.puzzle.bgMode || 0) === 1 ? ' checked' : ''}></div>
                <div class="ctl-row"><label>画布比例</label><select data-puzzle-opt="canvasRatio">
                    ${[['auto', '跟随格子'], ['1:1', '1:1'], ['3:4', '3:4'], ['4:3', '4:3'], ['9:16', '9:16'], ['16:9', '16:9']]
                        .map(([v, l]) => `<option value="${v}"${(state.puzzle.canvasRatio || 'auto') === v ? ' selected' : ''}>${l}</option>`).join('')}
                </select></div>
                <div class="ctl-row"><label>底色</label><input type="color" data-puzzle-opt="borderColor" value="#${String(state.puzzle.borderColor || 'ffffff').replace('#', '')}"></div>
            </details>
            <h2 style="margin-top:14px">照片库 <span class="style-count">${state.images.length} / ${photoCap()} 张</span></h2>
            <div class="photo-strip">${photos}</div>
            <p class="panel-note">点缩略图放进当前格 · 点 × 两下移除（不会动手机原图）· 本机上限 ${photoCap()} 张</p>`;
    }

    function setLayout(name) {
        if (!window.PUZZLE_LAYOUT_TYPES || !(name in window.PUZZLE_LAYOUT_TYPES) || state.puzzle.layout === name) return;
        if (name === 'flow') {
            const min = flowMinPhotosOf(state.puzzle);
            if (state.images.length < min) { hint(`年度照片墙至少需要 ${min} 张照片，当前 ${state.images.length} 张`); return; }
        }
        pushUndo();
        state.puzzle.layout = name;
        state.puzzle.axisVals = {};
        if (name === 'flow') {
            if (!state.puzzle.flowCount) state.puzzle.flowCount = 72;
            if (!state.puzzle.flowCols) state.puzzle.flowCols = 10;
            if (!state.puzzle.flowMinPhotos) state.puzzle.flowMinPhotos = 20;
            if (!state.puzzle.canvasRatio || state.puzzle.canvasRatio === 'auto') state.puzzle.canvasRatio = '16:9';
            if (state.puzzle.gap == null || state.puzzle.gap > 8) state.puzzle.gap = 0;
            if (state.puzzle.borderColor == null) state.puzzle.borderColor = '000000';
            if (!state.puzzle.flowYear) state.puzzle.flowYear = defaultFlowYear();
            rebuildFlowRects();
            state.puzzle.slots = {};
            for (let i = 0; i < puzzleCount(); i++) state.puzzle.slots[i] = { imageIndex: i, rotate: 0 };
        }
        clampActiveSlot();
        render('puzzle');
    }
    function assignSlot(i, imageIndex) {
        if (!state.images[imageIndex]) return;
        const n = puzzleCount();
        if (i < 0 || i >= n) return;
        pushUndo();
        state.puzzle.slots[i] = { imageIndex, rotate: 0 };
        state.activeSlot = i;
        render('puzzle');
    }
    function fillAll() {
        const n = puzzleCount();
        if (!state.images.length) { hint('先导入照片'); return; }
        if (state.puzzle.layout === 'flow' && state.images.length < flowMinPhotosOf(state.puzzle)) {
            hint(`年度照片墙至少需要 ${flowMinPhotosOf(state.puzzle)} 张照片，当前 ${state.images.length} 张`);
            return;
        }
        const empty = [];
        for (let i = 0; i < n; i++) if (!state.puzzle.slots[i]) empty.push(i);
        if (!empty.length) { hint('格子已经铺满了 · 点单格可换照片'); return; }
        pushUndo();
        if (state.puzzle.layout === 'flow') {
            const used = new Set();
            for (let i = 0; i < n; i++) {
                const sc = state.puzzle.slots[i];
                if (sc && sc.imageIndex != null) used.add(sc.imageIndex);
            }
            const pool = [];
            for (let i = 0; i < state.images.length; i++) if (!used.has(i)) pool.push(i);
            empty.forEach((i) => {
                const idx = pool.shift();
                if (idx != null) state.puzzle.slots[i] = { imageIndex: idx, rotate: 0 };
            });
        } else {
            empty.forEach((i) => {
                state.puzzle.slots[i] = { imageIndex: i % state.images.length, rotate: 0 };
            });
        }
        clampActiveSlot();
        render('puzzle');
    }

    const GRADE_UI = [
        ['exp', '曝光', -5, 5, 0.01], ['con', '对比度', -100, 100, 1],
        ['hi', '高光', -100, 100, 1], ['sh', '阴影', -100, 100, 1],
        ['white', '白色', -100, 100, 1], ['black', '黑色', -100, 100, 1],
        ['gam', '中间调', -100, 100, 1], ['temp', '色温', -100, 100, 1],
        ['tint', '色调', -100, 100, 1], ['vib', '自然饱和度', -100, 100, 1], ['sat', '饱和度', -100, 100, 1]
    ];

    // 细节/锐化：桌面「调色 → 效果 + 锐化」那两组，字段与 app-grade.js 的
    // defaultDet() 完全一致。半径/细节/蒙版是锐化的配套参数，单独拉没有意义，
    // 所以和锐化量放在同一个分组里，重置也一起回到 LR 默认。
    const DETAIL_UI = [
        ['tex', '纹理', -100, 100, 1, 0],
        ['clar', '清晰度', -100, 100, 1, 0],
        ['dhz', '去除薄雾', -100, 100, 1, 0],
        ['shp', '锐化', 0, 150, 1, 0],
        ['shr', '锐化半径', 0.3, 3, 0.1, 1],
        ['shd', '锐化细节', 0, 100, 1, 25],
        ['shm', '锐化蒙版', 0, 100, 1, 0]
    ];
    function defaultDet() {
        return { clar: 0, tex: 0, dhz: 0, shp: 0, shr: 1, shd: 25, shm: 0 };
    }

    // ── 我的调色：把当前照片的全局调色存成预设，跨照片复用 ────────────────
    const GRADE_STORE = 'qfm_grades';
    let gradePresets = [];
    try {
        const raw = JSON.parse(Store.get(GRADE_STORE, '[]'));
        if (Array.isArray(raw)) gradePresets = raw.filter((x) => x && x.name && x.grade).slice(0, 12);
    } catch (_) { gradePresets = []; }
    function saveGradePresets() {
        try { Store.set(GRADE_STORE, JSON.stringify(gradePresets)); } catch (_) {}
    }
    function gradeHasLook(g) {
        if (!g) return false;
        if (GRADE_UI.some(([k]) => Math.abs(Number(g[k]) || 0) > 1e-6)) return true;
        if (Array.isArray(g.masks) && g.masks.length) return true;
        return ['curve', 'cal', 'det', 'mix', 'cg', 'bw', 'cb', 'gm', 'lc'].some((k) => {
            const v = g[k];
            return v != null && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
        });
    }
    function nextGradeName() {
        const used = new Set(gradePresets.map((p) => p.name));
        let n = 1;
        while (used.has(`调色 ${n}`)) n += 1;
        return `调色 ${n}`;
    }
    function saveGradePreset() {
        if (!state.image) { hint('先导入照片'); return; }
        // 蒙版是「按这张照片的几何」画的，跨图复用会错位；与桌面端一致，不存进预调
        const g = JSON.parse(JSON.stringify(state.image.grade || {}));
        g.masks = [];
        if (!gradeHasLook(g)) { hint('蒙版不会存进预调，先调两下滑块'); return; }
        const name = nextGradeName();
        gradePresets.unshift({ name, grade: g, at: Date.now() });
        gradePresets = gradePresets.slice(0, 12);
        saveGradePresets();
        render('grade');
        hint(`已存为「${name}」`);
    }
    function applyGradePreset(i) {
        const p = gradePresets[i];
        if (!p) return;
        if (!state.image) { hint('先导入一张照片，再套用调色'); return; }
        pushUndo();
        // 整套替换（不是合并）：避免上一张照片残留的曲线/混色器混进新预调；
        // 旧数据里的蒙版也一并丢掉，防止贴到尺寸不同的照片上。
        const g = JSON.parse(JSON.stringify(p.grade || {}));
        g.masks = [];
        state.image.grade = g;
        delete state.image._gradeCache;
        if (typeof A.invalidateGrade === 'function') A.invalidateGrade(state.image);
        render('grade');
        hint(`已套用「${p.name}」`);
    }
    function removeGradePreset(i) {
        const p = gradePresets[i];
        if (!p) return;
        gradePresets.splice(i, 1);
        saveGradePresets();
        render('grade');
        hint(`已删除「${p.name}」`);
    }

    function gradePresetsHtml() {
        const chips = gradePresets.map((p, i) =>
            `<button class="grade-chip" data-grade-preset="${i}" title="点一下套用，长按删除">${esc(p.name)}</button>`).join('');
        return `<div class="style-head"><h2>我的调色</h2><span class="style-count">${gradePresets.length}/12</span></div>
            <div class="grade-strip">
                <button class="grade-save" id="btnSaveGrade" type="button">＋ 存当前调色</button>
                ${chips}
            </div>`;
    }

    // 随机配方：在「不把照片调坏」的范围内随机走一组参数，再随机决定是否上颗粒/晕影。
    // 与自动调色互补——自动求稳，随机求惊喜；结果仍可继续拖滑块微调。
    function randomRecipe() {
        if (!state.image) { hint('先导入一张照片'); return; }
        if (typeof A.setGrade !== 'function') { hint('调色模块未就绪'); return; }
        pushUndo();
        const r = (a, b) => a + Math.random() * (b - a);
        const ri = (a, b) => Math.round(r(a, b));
        const det = Object.assign(defaultDet(),
            (state.image.grade && state.image.grade.det) || {});
        det.tex = ri(-8, 12);
        det.clar = ri(-10, 12);
        det.dhz = ri(0, 12);
        A.setGrade({
            exp: +r(-0.3, 0.3).toFixed(2),
            con: ri(-16, 16), sat: ri(-18, 20), vib: ri(-8, 18),
            temp: ri(-12, 12), tint: ri(-6, 6),
            hi: ri(-16, 10), sh: ri(-10, 18),
            white: ri(-6, 6), black: ri(-6, 8), gam: ri(-6, 6),
            det
        });
        // 颗粒/晕影是模板字段，顺手随机一下
        const le = state.template.lightEffect || (state.template.lightEffect = {});
        const grain = Math.random() < 0.55;
        if (grain) { le.filmGrainEnable = 1; le.filmGrainIntensity = ri(6, 22); }
        if (Math.random() < 0.5) { le.vignetteEnable = 1; le.vignetteStrength = ri(10, 30); }
        A.template = state.template;
        renderPreview(true);
        const tone = state.image.grade && state.image.grade.temp > 4 ? '暖调'
            : state.image.grade && state.image.grade.temp < -4 ? '冷调' : '中性';
        hint(`已生成随机配方 · ${tone}${grain ? ' · 胶片颗粒' : ''}，可继续微调`);
        render('grade');
    }

    /* ── 配色方案库：方案持久化 + 四色位 + 图层绑定 ─────────────── */
    let colorSchemeApi = null;
    try {
        colorSchemeApi = (window.QfsColorSchemes && window.QfsColorSchemes.api) ? window.QfsColorSchemes.api() : null;
        if (colorSchemeApi && colorSchemeApi.ensure) colorSchemeApi.ensure();
    } catch (_) { colorSchemeApi = null; }
    function colorSchemesHtml() {
        if (!colorSchemeApi || !window.QfsColorSchemes) return '';
        const tpl = state.template || {};
        return window.QfsColorSchemes.html(colorSchemeApi, tpl.colorSchemeId || '');
    }
    // 一键绑定：按图层当前颜色最接近的色位归类（同色系归主色/辅色，深色归文字色）
    function bindAllLayers(scheme) {
        const C = window.QfsColorBinding;
        const tpl = (window.App && window.App.template) || state.template;
        if (!C || !tpl || !scheme || !Array.isArray(tpl.layerList)) return 0;
        let n = 0;
        const nearest = (hex) => {
            const hsl = C.hexToHsl(hex);
            if (!hsl) return 'primary';
            if (hsl.light < 0.28 && hsl.sat < 0.45) return 'text';
            if (hsl.sat > 0.65 && hsl.light > 0.4) return 'accent';
            if (hsl.light > 0.68) return 'secondary';
            return 'primary';
        };
        tpl.layerList.forEach((layer) => {
            if (!layer) return;
            const fill = layer.fillConfig && layer.fillConfig.fillHex;
            if (fill) { C.bind(layer, 'fill', nearest(fill)); n++; }
            const stroke = layer.strokeConfig && layer.strokeConfig.strokeColorHex;
            if (stroke) { C.bind(layer, 'stroke', nearest(stroke)); n++; }
        });
        (tpl.decorConfig && tpl.decorConfig.textLines || []).forEach((line) => {
            if (line && line.colorHex) {
                const b = C.bind(line, 'fill', 'text');
                if (b) n++;
            }
        });
        if (n) {
            C.applyScheme(tpl, scheme);
            scheduleDraftSave();
            renderPreview(true);
        }
        return n;
    }
    function bindColorSchemePanel(panel) {
        if (!colorSchemeApi || !window.QfsColorSchemes) return;
        window.QfsColorSchemes.bind(panel, colorSchemeApi, {
            getTemplate: () => (window.App && window.App.template) || state.template,
            applyScheme: (scheme) => {
                const tpl = (window.App && window.App.template) || state.template;
                if (!tpl) return 0;
                const n = window.QfsColorBinding.applyScheme(tpl, scheme);
                if (n) { scheduleDraftSave(); renderPreview(true); }
                return n;
            },
            unbindAll: () => {
                const tpl = (window.App && window.App.template) || state.template;
                if (!tpl) return 0;
                const n = window.QfsColorBinding.unbindAll(tpl);
                if (n) { scheduleDraftSave(); renderPreview(true); }
                return n;
            },
            bindAll: (scheme) => bindAllLayers(scheme),
            hint,
            refresh: () => { render('grade'); }
        });
    }

    // ── 调色工具：白平衡吸管 / 溢出警示 / 调色复制粘贴 ─────────────────
    // 这三样桌面都挂在 initGrade() 里或右键菜单里；手机端 UI 自建，单独接过来。
    function setWbPick(on) {
        state.wbPick = !!on;
        const b = document.getElementById('btnWbPick');
        if (b) {
            b.classList.toggle('active', state.wbPick);
            b.setAttribute('aria-pressed', state.wbPick ? 'true' : 'false');
        }
        if (state.wbPick) hint('点一下画面里的中性色（灰墙 / 白纸 / 阴天天空）');
    }
    // 与桌面 initGrade 的吸管入口同一套反解：_pickWbAt 用原图 5×5 取样反解 temp/tint。
    // 桌面把提示写进 setStatus，手机端状态栏在 canvas 顶部，临时把 setStatus 接到 hint。
    function runWbPick(e) {
        if (!state.image) { hint('先导入照片'); return; }
        if (!A || typeof A._pickWbAt !== 'function') { hint('白平衡吸管未就绪'); return; }
        const g0 = state.image.grade || {};
        const before = String(g0.temp == null ? '' : g0.temp) + '|' + String(g0.tint == null ? '' : g0.tint);
        const oldStatus = A.setStatus;
        // _applyWb 只在真正落值时压撤销；临时挂上移动端的 pushUndo，避免无效点击也多一步历史。
        const oldPush = A.pushUndo;
        let msg = '';
        A.setStatus = (s) => { msg = s || ''; };
        A.pushUndo = () => pushUndo();
        try { A._pickWbAt(e); } catch (_) { /* 取不到像素时保持原样 */ }
        finally {
            A.setStatus = oldStatus;
            if (oldPush === undefined) delete A.pushUndo; else A.pushUndo = oldPush;
        }
        const g1 = state.image.grade || {};
        const after = String(g1.temp == null ? '' : g1.temp) + '|' + String(g1.tint == null ? '' : g1.tint);
        if (after !== before) {
            hint(msg || '已按取样点校正白平衡');
            render('grade');
        } else if (msg) {
            hint(msg);
        }
    }
    function toggleClipWarn() {
        if (!window.QfsClip || typeof window.QfsClip.setOn !== 'function') { hint('溢出警示模块未就绪'); return; }
        if (!state.image) { hint('先导入照片'); return; }
        const next = !(window.QfsClip.isOn && window.QfsClip.isOn());
        const oldStatus = A.setStatus;
        const oldPush = A.pushUndo;
        let msg = '';
        A.setStatus = (s) => { msg = s || ''; };
        try { window.QfsClip.setOn(next); } catch (_) {}
        finally {
            A.setStatus = oldStatus;
            if (oldPush === undefined) delete A.pushUndo; else A.pushUndo = oldPush;
        }
        const b = document.getElementById('btnClipWarn');
        if (b) {
            b.classList.toggle('is-on', !!(window.QfsClip.isOn && window.QfsClip.isOn()));
            b.setAttribute('aria-pressed', (window.QfsClip.isOn && window.QfsClip.isOn()) ? 'true' : 'false');
        }
        if (msg) hint(msg);
    }
    function copyGradeSettings() {
        if (!state.image) { hint('先导入照片'); return; }
        // 只存内存、不写系统剪贴板（与桌面「复制设置」同一口径）；粘贴目标就是当前照片。
        state.gradeClip = clone(state.image.grade || {});
        render('grade');
        hint('已复制当前调色，可切到别的照片粘贴');
    }
    function pasteGradeSettings() {
        if (!state.image) { hint('先导入照片'); return; }
        if (!state.gradeClip) { hint('先点「复制调色」'); return; }
        pushUndo();
        state.image.grade = clone(state.gradeClip);
        delete state.image._gradeCache;
        if (typeof A.invalidateGrade === 'function') A.invalidateGrade(state.image);
        if (typeof A.rebuildGrade === 'function') A.rebuildGrade('low');
        render('grade');
        hint('已粘贴调色（可撤销）');
    }
    function applyGradeToAllPhotos() {
        if (!state.image) { hint('先导入照片'); return; }
        if (!Array.isArray(state.images) || state.images.length < 2) { hint('只有一张照片，无需批量应用'); return; }
        if (typeof A._applyGradeTo !== 'function') { hint('调色模块未就绪'); return; }
        const oldStatus = A.setStatus;
        const oldPush = A.pushUndo;
        let n = 0;
        A.setStatus = () => {};
        A.pushUndo = () => {};
        try {
            A.image = state.image;
            A.images = state.images;
            // 复用桌面同一份深拷贝逻辑（曲线 / 混色器 / 分级 / 蒙版都独立复制，不串图）
            A._applyGradeTo(state.images.map((_, i) => i), null);
            n = state.images.filter((im) => im && im !== state.image).length;
        } finally {
            A.setStatus = oldStatus;
            if (oldPush === undefined) delete A.pushUndo; else A.pushUndo = oldPush;
        }
        render('grade');
        hint(n ? `已把当前调色应用到其余 ${n} 张照片` : '只有一张照片，无需批量应用');
    }

    // 导入 Lightroom / Camera Raw 导出的 .xmp 预设：解析用同步来的 app-xmp.js，
    // 落值走 setGrade(replace) 整套替换，避免上一套参数残留。
    async function importXmpMobile() {
        if (!state.image) { hint('先导入照片，再导入 XMP 预设'); return; }
        if (!window.AppXmp || typeof window.AppXmp.mapXmp !== 'function') { hint('XMP 导入模块未就绪'); return; }
        const pick = window.qfsNative && window.qfsNative.pickXmp;
        if (typeof pick !== 'function') { hint('当前环境不支持选择 XMP 文件'); return; }
        let f = null;
        try { f = await pick(); }
        catch (e) { hint('导入失败：' + String((e && e.message) || e)); return; }
        if (!f) return;
        if (f.error) { hint('读取 XMP 失败：' + f.error); return; }
        try { if (window.QfsAcr && window.QfsAcr.ensure) await window.QfsAcr.ensure(); } catch (_) {}
        let res = null;
        try { res = window.AppXmp.mapXmp(f.text || ''); }
        catch (e) { hint('解析 XMP 失败：' + String((e && e.message) || e)); return; }
        if (!res || !res.hasAdjust) {
            hint(`「${f.name || 'XMP'}」里没有可识别的调色参数（请用 Lightroom / Camera Raw 导出的 .xmp）`);
            return;
        }
        pushUndo();
        if (typeof A.setGrade === 'function') A.setGrade(res.patch, { replace: true });
        else state.image.grade = res.patch;
        render('grade');
        const presetName = String(f.name || '').replace(/\.xmp$/i, '');
        const skipped = (res.skipped && res.skipped.length) ? `；未导入 ${res.skipped.join('、')}` : '';
        hint(`已导入 LR 预设「${presetName}」并替换当前调色${skipped}`, 4200);
    }

    function gradePage() {
        // 没有照片也要能看到/管理已存预调；调色滑块本身要有图才有意义
        if (!state.image) {
            return `${gradePresetsHtml()}
                ${colorSchemesHtml()}
                <p class="panel-note">先导入一张照片，才能调整调色；已存的预调可以先长按删除。</p>`;
        }
        const g = state.image.grade || {};
        const rows = GRADE_UI.map(([k, label, min, max, step]) => {
            const v = Number(g[k]) || 0;
            return `<div class="grade-row"><label title="双击复位">${label}</label>`
                + `<input type="range" data-grade="${k}" data-reset="0" min="${min}" max="${max}" step="${step}" value="${v}">`
                + `<output data-out="${k}">${v}</output></div>`;
        }).join('');
        const d = g.det || {};
        const detRows = DETAIL_UI.map(([k, label, min, max, step, def]) => {
            const v = Number(d[k] === undefined ? def : d[k]);
            return `<div class="grade-row"><label title="双击复位">${label}</label>`
                + `<input type="range" data-det="${k}" data-reset="${def}" min="${min}" max="${max}" step="${step}" value="${v}">`
                + `<output data-out="det-${k}">${v}</output></div>`;
        }).join('');
        return `${currentStrip()}
            ${gradePresetsHtml()}
            <div class="text-acts grade-acts">
                <button id="btnGradeAuto" type="button">自动调色</button>
                <button id="btnGradeRandom" type="button">随机配方</button>
                <button id="btnWbPick" type="button"${state.wbPick ? ' class="active"' : ''} aria-pressed="${state.wbPick ? 'true' : 'false'}">白平衡吸管</button>
                <button id="btnClipWarn" type="button" aria-pressed="${(window.QfsClip && window.QfsClip.isOn && window.QfsClip.isOn()) ? 'true' : 'false'}">溢出警示</button>
            </div>
            <div class="histo-card"><canvas id="gradeHisto" width="600" height="180"></canvas></div>
            <div class="grade-sliders">${rows}</div>
            <details class="ctl-group" open><summary>细节与锐化</summary>
                <div class="grade-sliders">${detRows}</div>
                <div class="puzzle-acts"><button id="btnDetReset" type="button">重置细节</button></div>
            </details>
            ${(window.QF_GradeExtra && window.QF_GradeExtra.html(g)) || ''}
            ${(window.QF_GradeMix && window.QF_GradeMix.html(g)) || ''}
            ${colorSchemesHtml()}
            ${(window.QF_GradeMask && window.QF_GradeMask.html(g)) || ''}
            ${(window.QF_EditPanel && window.QF_EditPanel.fxHtml(state.template)) || ''}
            <div class="text-acts grade-acts">
                <button id="btnGradeCopy" type="button">复制调色</button>
                <button id="btnGradePaste" type="button"${state.gradeClip ? '' : ' disabled'}>粘贴调色</button>
                ${state.images.length > 1 ? '<button id="btnGradeApplyAll" type="button">应用到全部</button>' : ''}
                <button id="btnGradeImportXmp" type="button">导入 XMP</button>
            </div>
            <div class="puzzle-acts"><button id="btnGradeReset">重置调色</button></div>
            <p class="panel-note">滑块来自桌面调色引擎；直方图实时读取调色后像素。点预调套用，长按删除。</p>`;
    }

    async function exportGrid() {
        if (state.exporting || state.importing) return;
        const wantAlbum = pendingAlbumSave;
        pendingAlbumSave = false;
        closeSplitCompare();
        if (!state.image) { hint('先导入照片'); return; }
        const rows = state.crop.rows, cols = state.crop.cols;
        const total = rows * cols;
        const picks = Array.from(state.crop.picked)
            .filter((i) => i >= 0 && i < total)
            .sort((a, b) => a - b);
        if (!picks.length) { hint('至少勾选一块'); return; }
        const base = String(state.image.name || 'photo')
            .replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_');
        const tag = `${rows}x${cols}`;
        state.exporting = true;
        acquireWakeLock();
        // 与批量导出同一组标志：切图导出途中再点一次「导出块」就能停下。
        state.batchRunning = true;
        state.batchCancel = false;
        let ok = 0, fail = 0, canceled = false;
        let note = '';
        try {
            // 切图必须从「加风格/调色后的全尺寸成品」上切；预览画布只有 1600px，
            // 9 块放大到手机相册尺寸会明显糊。渲染完立即还原代理，逐块编码。
            showProgress('正在准备成品…', 8);
            await withFullImage(state.image, async (targetPx, fallback, capped) => {
                if (fallback) note = ' · 全尺寸解码失败，已用预览尺寸';
                else if (capped) note = ` · 已按 ${window.qfFullMaxEdge || 6000}px 上限导出`;
                // 长边档位同样要生效：先从成片切块，再按 maxEdge 缩放整张成片
                const out = Math.max(1, exportTarget(targetPx) || targetPx);
                if (out !== targetPx) note += ` · 长边 ${out}px`;
                showProgress('正在渲染成品…', 35);
                renderPreview(true, { displayMax: out, uiDprOverride: 1, exportScale: out });
            });
            for (let n = 0; n < picks.length; n++) {
                if (state.batchCancel) { canceled = true; break; }
                const i = picks[n];
                showProgress(`正在导出 ${n + 1}/${picks.length} 块…（再点一次可取消）`,
                    35 + n / picks.length * 60);
                let block = null;
                try {
                    block = sliceOne(canvas, rows, cols, i, state.crop.pad, state.crop.offX, state.crop.offY);
                    const data = await encodeImageCanvas(block, state.image);
                    const r = await deliverExport(data,
                        uniqueExportName(`${base}_${tag}_${i + 1}`, exportExt()), wantAlbum);
                    if (r && r.canceled) { canceled = true; break; }
                    if (r && r.ok) ok++; else fail++;
                } catch (_) { fail++; }
                finally {
                    if (block) { block.width = 0; block.height = 0; }
                }
            }
            hint((canceled ? `已取消（已导出 ${ok} 块）`
                : `已导出 ${ok}/${picks.length} 块${fail ? `，${fail} 块失败` : ''}`) + note,
            canceled || fail ? 4200 : 2800);
        } finally {
            hideProgress();
            delete A.exportScale;
            try { renderPreview(true); } catch (_) {}
            state.exporting = false;
            state.batchRunning = false;
            state.batchCancel = false;
        }
    }

    function cropPage() {
        if (!state.image) {
            state.crop.blocks = [];
            return `<p class="panel-note">请先导入照片</p>`;
        }
        const { rows, cols } = state.crop;
        // 切的是当前成品画布（含风格/调色），不是未处理的原图。
        const src = (canvas && canvas.width) ? canvas : state.image.el;
        const blocks = (typeof A._sliceGrid === 'function' && src)
            ? A._sliceGrid(src, rows, cols, state.crop.pad, state.crop.offX, state.crop.offY) : [];
        state.crop.blocks = blocks;
        if (!state.crop.touched) {
            state.crop.picked = new Set(blocks.map((_, i) => i));
        }
        const valid = new Set(blocks.map((_, i) => i));
        state.crop.picked = new Set(Array.from(state.crop.picked).filter((i) => valid.has(i)));
        const presets = [[3, 3], [2, 2], [4, 4], [3, 4]].map(([r, c]) =>
            `<button class="chip${rows === r && cols === c ? ' active' : ''}" data-grid="${r}x${c}">${r}×${c}</button>`).join('');
        const opts = `<details class="ctl-group"><summary>切图设置</summary>
            <div class="ctl-row"><label>行 / 列</label>
                <input type="number" id="cropRows" min="1" max="12" value="${rows}">
                <input type="number" id="cropCols" min="1" max="12" value="${cols}"></div>
            <div class="ctl-row"><label>留白</label><input type="range" id="cropPad" data-reset="0" min="0" max="40" step="1" value="${state.crop.pad}"><output>${state.crop.pad}px</output></div>
            <div class="ctl-row"><label>左右偏移</label><input type="range" id="cropOffX" data-reset="0" min="-40" max="40" step="1" value="${state.crop.offX}"><output>${state.crop.offX}%</output></div>
            <div class="ctl-row"><label>上下偏移</label><input type="range" id="cropOffY" data-reset="0" min="-40" max="40" step="1" value="${state.crop.offY}"><output>${state.crop.offY}%</output></div>
        </details>`;
        const cells = blocks.map((cv, i) => {
            const t = document.createElement('canvas'); t.width = 96; t.height = 96;
            const g = t.getContext('2d');
            const s = Math.min(cv.width, cv.height);
            if (s > 0) g.drawImage(cv, (cv.width - s) / 2, (cv.height - s) / 2, s, s, 0, 0, 96, 96);
            const checked = state.crop.picked.has(i) ? ' checked' : '';
            return `<label class="crop-cell"><input type="checkbox" data-block="${i}"${checked}>`
                + `<img src="${t.toDataURL('image/jpeg', 0.5)}" alt=""><small>${i + 1}</small>`
                + `<button class="crop-zoom" data-zoom-block="${i}" type="button" aria-label="放大预览第 ${i + 1} 块" title="放大预览">⤢</button></label>`;
        }).join('');
        return `${currentStrip()}
            <div class="chips">${presets}</div>
            ${opts}
            <div class="crop-blocks">${cells}</div>
            <p class="panel-note">已勾选 ${state.crop.picked.size}/${blocks.length} 块 · 点右上角「导出块」逐块保存/分享</p>`;
    }

    // 版式保留常用页；照片方向并进「基础」，机型卡片是独立一页，保存/分享从「更多」临时进入。
    const EDIT_SUBS = [['border', '基础'], ['text', '文字'], ['element', '元素'], ['device', '机型']];
    // 统一图层清单：边框/背景、文字/署名、Logo/贴纸都在同一张表里。
    // 页签继续按功能分组，但「选中谁、显隐、顺序、删除」共用这一套。
    // 真正的 z 序存 template.layerOrder（UI 从上到下）；元素对象用 _lid 作为稳定身份，
    // 旧模板没有 _lid / layerOrder 时按引擎旧口径补一份，不改动原有观感。
    const LAYER_KIND_LABEL = { border: '边框', text: '文字', logo: 'Logo', sticker: '贴纸' };
    let layerSeq = 0;
    // 轻触反馈：能震动就震一下，拿不到 API 的浏览器静默跳过。
    // 自动化/无手势上下文里 Chromium 会对 vibrate 打 "Blocked call" 警告，
    // 所以先确认页面已经有过用户手势，再触发。
    function haptic(ms) {
        try {
            if (!navigator.vibrate) return;
            const ua = navigator.userActivation;
            if (ua && !ua.hasBeenActive) return;
            navigator.vibrate(Math.max(1, Number(ms) || 8));
        } catch (_) {}
    }
    function newLid(kind) {
        layerSeq = (layerSeq + 1) % 1296;
        return String(kind || 'x').charAt(0) + Date.now().toString(36) + layerSeq.toString(36);
    }
    function ensureLayerIds(t) {
        if (!t) return;
        const d = t.decorConfig || {};
        const tag = (arr) => (arr || []).forEach((o) => {
            if (o && typeof o === 'object' && !o._lid) o._lid = newLid('x');
        });
        tag(d.textLines);
        tag(d.stickers);
        tag(t.logoElements);
    }
    function legacyLayerOrder(t) {
        const d = (t && t.decorConfig) || {};
        // 与引擎旧口径一致：勾选 EXIF 参数条时，底部替换行是在贴纸之后、
        // Logo 之前画的（rank 1.5），不能简单按文字数组顺序归到文字组里。
        const exifOn = (d.exifAutoText || 0) === 1;
        const exifLineIdx = exifOn
            ? (d.textLines || []).findIndex(l => l && l.text && (l.align === 'bottom' || l.align === 'exif'))
            : -1;
        const list = [];
        (d.textLines || []).forEach((o, i) => {
            if (o && o._lid) list.push({ lid: o._lid, kind: 'text', index: i });
        });
        (d.stickers || []).forEach((o, i) => {
            if (o && o._lid) list.push({ lid: o._lid, kind: 'sticker', index: i });
        });
        ((t && t.logoElements) || []).forEach((o, i) => {
            if (o && o._lid) list.push({ lid: o._lid, kind: 'logo', index: i, z: Number(o.z) || 0 });
        });
        // 引擎旧口径从下到上：文字数组顺序 → 贴纸 → EXIF 替换行 → Logo z 升序。清单展示要反过来。
        const rankOf = (it) => it.kind === 'text' ? (it.index === exifLineIdx ? 1.5 : 0)
            : it.kind === 'sticker' ? 1 : 2;
        list.sort((a, b) => {
            const ga = rankOf(a), gb = rankOf(b);
            if (ga !== gb) return ga - gb;
            if (a.kind === 'logo') return (a.z - b.z) || (a.index - b.index);
            return a.index - b.index;
        });
        return list.reverse().map((it) => it.lid);
    }
    function ensureLayerOrder(t) {
        if (!t) return [];
        ensureLayerIds(t);
        const d = t.decorConfig || {};
        const all = [];
        (d.textLines || []).forEach((o) => { if (o && o._lid) all.push(o._lid); });
        (d.stickers || []).forEach((o) => { if (o && o._lid) all.push(o._lid); });
        (t.logoElements || []).forEach((o) => { if (o && o._lid) all.push(o._lid); });
        const valid = Object.create(null);
        all.forEach((lid) => { valid[lid] = 1; });
        const seen = Object.create(null);
        const order = [];
        if (Array.isArray(t.layerOrder)) {
            t.layerOrder.forEach((lid) => {
                if (!valid[lid] || seen[lid]) return;
                seen[lid] = 1;
                order.push(lid);
            });
        }
        if (!order.length) {
            legacyLayerOrder(t).forEach((lid) => {
                if (valid[lid] && !seen[lid]) { seen[lid] = 1; order.push(lid); }
            });
        }
        // 新加图层 / 旧模板缺 ID：放到最上层，和引擎把缺失 ID 当最上层的口径一致。
        const missing = all.filter((lid) => !seen[lid]);
        const finalOrder = missing.length ? missing.concat(order) : order;
        t.layerOrder = finalOrder;
        return finalOrder;
    }
    function layerArray(key) {
        const kind = String(key || '').split(':')[0];
        const t = state.template || {}, d = t.decorConfig || {};
        if (kind === 'border') return t.layerList || (t.layerList = []);
        if (kind === 'text') return d.textLines || (d.textLines = []);
        if (kind === 'logo') return t.logoElements || (t.logoElements = []);
        if (kind === 'sticker') return d.stickers || (d.stickers = []);
        return null;
    }
    function layerFind(key) {
        const parts = String(key || '').split(':');
        if (parts.length !== 2 || parts[1] === '') return null;
        const kind = parts[0], i = Number(parts[1]);
        if (!isFinite(i) || i < 0) return null;
        const arr = layerArray(key);
        const obj = arr && arr[i];
        // 检查器/菜单都直接读这些派生字段：缺了 visible 会把可见图层显示成「已隐藏」，
        // 点显隐按钮就会反着来；缺了 fixed 会让边框层也弹出几何检查器。
        return obj ? {
            key, kind, index: i, obj, lid: obj._lid || '',
            name: layerName(kind, obj, i),
            visible: obj.visible !== false,
            locked: !!obj.locked,
            fixed: kind === 'border'
        } : null;
    }
    function layerName(kind, obj, i) {
        const clean = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
        if (kind === 'text') return clean(obj._name) || clean(obj.text).slice(0, 14) || '文字';
        if (kind === 'logo') return clean(obj._name) || clean(obj.name) || ('Logo ' + (i + 1));
        if (kind === 'sticker') return clean(obj._name) || ('贴纸 ' + (i + 1));
        return clean(obj._name) || clean(obj.name) || ('边框 ' + (i + 1));
    }
    function layerItems() {
        const t = state.template || {};
        ensureLayerIds(t);
        const order = ensureLayerOrder(t);
        const d = t.decorConfig || {};
        const byLid = Object.create(null);
        const add = (kind, obj, i) => {
            if (!obj || !obj._lid) return;
            byLid[obj._lid] = {
                key: kind + ':' + i, kind, index: i, lid: obj._lid, obj,
                name: layerName(kind, obj, i),
                visible: obj.visible !== false,
                locked: !!obj.locked, fixed: false
            };
        };
        (d.textLines || []).forEach((o, i) => add('text', o, i));
        (d.stickers || []).forEach((o, i) => add('sticker', o, i));
        (t.logoElements || []).forEach((o, i) => add('logo', o, i));
        const used = Object.create(null);
        const items = [];
        order.forEach((lid) => {
            const rec = byLid[lid];
            if (rec && !used[lid]) { used[lid] = 1; items.push(rec); }
        });
        Object.keys(byLid).forEach((lid) => {
            if (!used[lid]) items.unshift(byLid[lid]);
        });
        // 边框仍作为固定「框底」组放在清单末尾：本次迭代不把边框层插进照片中间。
        (t.layerList || []).forEach((l, i) => {
            if (!l) return;
            items.push({
                key: 'border:' + i, kind: 'border', index: i, lid: '',
                obj: l, name: layerName('border', l, i),
                visible: l.visible !== false, locked: false, fixed: true
            });
        });
        return items;
    }
    function layerThumbHtml(it) {
        const o = it.obj || {};
        if (it.kind === 'text') {
            const c = /^#[0-9a-f]{3,8}$/i.test(String(o.colorHex || '')) ? o.colorHex : '';
            return `<span class="layer-thumb layer-thumb-text"${c ? ` style="color:${esc(c)}"` : ''}>${esc((String(o.text || '文').replace(/\s+/g, '') || '文').slice(0, 1))}</span>`;
        }
        if (it.kind === 'logo' && o.dataUrl) {
            return `<span class="layer-thumb"><img src="${esc(o.dataUrl)}" alt="" draggable="false"></span>`;
        }
        if (it.kind === 'sticker' && o.src) {
            return `<span class="layer-thumb"><img src="${esc(o.src)}" alt="" draggable="false"></span>`;
        }
        if (it.kind === 'border') return '<span class="layer-thumb layer-thumb-border">▭</span>';
        return '<span class="layer-thumb layer-thumb-empty">·</span>';
    }
    function layerRowHtml(it, selSet) {
        const active = !!selSet[it.key];
        const sub = LAYER_KIND_LABEL[it.kind] || it.kind;
        const badges = (it.locked ? ' · 已锁定' : '') + (it.fixed ? ' · 固定底层' : '');
        return `<div class="layer-row${active ? ' active' : ''}${it.locked ? ' locked' : ''}${it.fixed ? ' layer-fixed' : ''}" data-layer="${it.key}" data-lid="${esc(it.lid)}" data-kind="${it.kind}">`
            + `<button type="button" class="layer-drag" data-layer-drag="${it.key}"${it.fixed ? ' disabled' : ''} aria-label="拖动排序" title="拖动排序">≡</button>`
            + layerThumbHtml(it)
            + `<span class="layer-name">${esc(it.name)}<small>${esc(sub + badges)}</small></span>`
            + (it.fixed ? '' : `<button type="button" class="layer-lock${it.locked ? ' on' : ''}" data-layer-lock="${it.key}" aria-label="${it.locked ? '解锁图层' : '锁定图层'}" title="${it.locked ? '解锁' : '锁定'}">${it.locked ? '🔒' : '🔓'}</button>`)
            + `<button type="button" class="layer-eye${it.visible ? '' : ' off'}" data-layer-eye="${it.key}" aria-label="显示或隐藏">${it.visible ? '◉' : '○'}</button>`
            + `<button type="button" class="layer-more" data-layer-more="${it.key}" aria-label="更多图层操作">⋯</button>`
            + `</div>`;
    }
    // 触屏检查器：选中单个可移动图层后，位置 / 大小 / 旋转 / 透明度都在这排大按钮里，
    // 不用再切到「文字 / 元素」子页去找同名滑杆。写的是同一份对象字段，画布即时重绘。
    function layerInspectorHtml(it) {
        const o = it.obj || {};
        const sub = LAYER_KIND_LABEL[it.kind] || it.kind;
        const locked = !!o.locked;
        const dis = locked ? ' disabled' : '';
        // 文字的位置与字号在「逻辑显示空间」，Logo/贴纸在画布像素空间，显示时各按各的口径折算。
        const scl = it.kind === 'text' ? textSclNow() : 1;
        const view = (v) => Math.round((Number(v) || 0) / (scl || 1));
        const g = elGeom(it.kind, o);
        const cx = g ? view(g.cx) : 0;
        const cy = g ? view(g.cy) : 0;
        const cw = Math.max(1, canvas.width), ch = Math.max(1, canvas.height);
        let size;
        if (it.kind === 'text') {
            size = { label: '字号', min: 12, max: 240, step: 1, value: Math.round(numv(o.fontSize, 48)), unit: '' };
        } else if (it.kind === 'sticker') {
            size = { label: '缩放', min: 10, max: 400, step: 5, value: Math.round(numv(o.scale, 1) * 100), unit: '%' };
        } else {
            const img = o.dataUrl && window.getElementBitmap && window.getElementBitmap(o.dataUrl);
            const ratio = (img && img.naturalWidth) ? img.naturalHeight / img.naturalWidth : (numv(o.ratio, 1) || 1);
            const max = Math.max(40, Math.round(Math.min(cw, ch / Math.max(0.05, ratio))));
            size = { label: '宽度', min: 10, max, step: 1, value: Math.min(max, Math.round(numv(o.size, 60))), unit: '' };
        }
        size.value = Math.max(size.min, Math.min(size.max, size.value));
        const rot = Math.round(numv(o.rotation, 0));
        const op = Math.round(numv(o.opacity, 100));
        const nudge = (axis, val) => `<div class="layer-nudge">`
            + `<button type="button" data-li-step="${axis}" data-dir="-1" aria-label="${axis === 'x' ? '左移' : '上移'}"${dis}>−</button>`
            + `<input type="number" inputmode="numeric" data-li-pos="${axis}" value="${val}" aria-label="${axis === 'x' ? 'X 位置' : 'Y 位置'}"${dis}>`
            + `<button type="button" data-li-step="${axis}" data-dir="1" aria-label="${axis === 'x' ? '右移' : '下移'}"${dis}>＋</button>`
            + `</div>`;
        return `<div class="layer-insp${locked ? ' locked' : ''}" data-insp="${it.key}">`
            + `<div class="layer-insp-head">${layerThumbHtml(it)}`
            + `<span class="layer-insp-title">${esc(it.name)}<small>${esc(sub)}${locked ? ' · 已锁定' : ''}${it.visible ? '' : ' · 已隐藏'}</small></span>`
            + `<button type="button" class="layer-insp-center" data-li-act="center"${dis}>居中</button></div>`
            + `<div class="layer-insp-acts">`
            + `<button type="button" data-li-act="duplicate">复制</button>`
            + `<button type="button" data-li-act="lock">${locked ? '解锁' : '锁定'}</button>`
            + `<button type="button" data-li-act="visible">${it.visible ? '隐藏' : '显示'}</button>`
            + `<button type="button" class="danger" data-li-act="del">删除</button>`
            + `</div>`
            + (locked ? `<p class="layer-insp-note">已锁定：先点「解锁」才能调整位置和大小。</p>` : '')
            + (!it.visible ? `<p class="layer-insp-note">已隐藏：点「显示」后才能在画布上看到调整效果。</p>` : '')
            + `<div class="layer-insp-row layer-insp-pos"><span class="layer-insp-label">位置</span>${nudge('x', cx)}${nudge('y', cy)}</div>`
            + `<div class="layer-insp-row"><span class="layer-insp-label">${size.label}</span>`
            + `<input type="range" data-li-range="size" min="${size.min}" max="${size.max}" step="${size.step}" value="${size.value}" aria-label="${size.label}"${dis}>`
            + `<output data-li-out="size">${size.value}${size.unit}</output></div>`
            + `<div class="layer-insp-row"><span class="layer-insp-label">旋转</span>`
            + `<input type="range" data-li-range="rotation" min="-180" max="180" step="1" value="${rot}" aria-label="旋转"${dis}>`
            + `<output data-li-out="rotation">${rot}°</output></div>`
            + `<div class="layer-insp-row"><span class="layer-insp-label">透明</span>`
            + `<input type="range" data-li-range="opacity" min="0" max="100" step="1" value="${op}" aria-label="不透明度"${dis}>`
            + `<output data-li-out="opacity">${op}%</output></div>`
            + `</div>`;
    }
    function layerListHtml() {
        const items = layerItems();
        const keys = Object.create(null);
        items.forEach((it) => { keys[it.key] = 1; });
        state.selectedLayers = state.selectedLayers.filter((k) => keys[k]);
        if (!state.selectedLayers.length && state.selectedElement && keys[state.selectedElement]) {
            state.selectedLayers = [state.selectedElement];
        }
        const selSet = Object.create(null);
        if (state.layerMulti) {
            state.selectedLayers.forEach((k) => { selSet[k] = 1; });
        } else if (state.selectedElement && keys[state.selectedElement]) {
            selSet[state.selectedElement] = 1;
        }
        const userRows = items.filter((it) => !it.fixed);
        const borderRows = items.filter((it) => it.fixed);
        const selected = items.filter((it) => selSet[it.key]);
        const movable = selected.filter((it) => !it.fixed && !it.locked);
        const body = userRows.map((it) => layerRowHtml(it, selSet)).join('')
            || '<p class="ctl-sub">还没有文字 / Logo / 贴纸图层</p>';
        const borderBlock = borderRows.length
            ? `<p class="layer-sep">边框层 · 固定在底部</p>${borderRows.map((it) => layerRowHtml(it, selSet)).join('')}`
            : '';
        const tools = `<div class="layer-tools">`
            + `<button type="button" class="layer-tool${state.layerMulti ? ' on' : ''}" data-layer-multi>${state.layerMulti ? '完成' : '多选'}</button>`
            + (state.layerMulti ? `<span class="layer-selcount">已选 ${selected.length}</span>` : '')
            + (state.layerMulti && selected.length ? `<button type="button" class="layer-tool" data-layer-bulk-lock>${selected.every((it) => it.locked) ? '解锁' : '锁定'}</button><button type="button" class="layer-tool danger" data-layer-bulk-del>删除</button>` : '')
            + `</div>`;
        const align = (state.layerMulti && movable.length >= 2)
            ? `<div class="layer-align">`
                + [['left', '左'], ['hcenter', '水平中'], ['right', '右'],
                    ['top', '上'], ['vcenter', '垂直中'], ['bottom', '下']]
                    .map(([k, label]) => `<button type="button" data-layer-align="${k}">${label}</button>`).join('')
                + `<button type="button" data-layer-dist="h">横向分布</button>`
                + `<button type="button" data-layer-dist="v">纵向分布</button>`
                + `</div>`
            : '';
        // 抽屉里只放清单本身；标题「图层 · N 层」在抽屉头上，不再占面板首屏。
        return tools
            + `<div class="layer-list">${body}${borderBlock}</div>`
            + align
            + `<p class="ctl-sub">拖动 ≡ 排序 · 点图层选中 · 🔒 锁定防误触；画布上双指可缩放旋转。</p>`;
    }
    // 图层抽屉：画布左下角一个入口，点开在底部列出所有图层。
    // DOM 常驻（隐藏时也更新），拖拽/显隐等旧用例和画布点选都还能直接拿到行。
    let layerDrawerOpen = false;
    function updateLayerFab() {
        const b = document.getElementById('btnLayerDrawer');
        if (!b) return;
        // 只有「版式」页在编辑图层；风格/调色页把它收起来，别压住预览画面。
        const show = state.page === 'edit' && state.tab === 'edit' && !!state.image;
        b.hidden = !show;
        if (!show) return;
        const c = document.getElementById('layerFabCount');
        if (c) c.textContent = String(layerItems().length);
    }
    function renderLayerDrawer() {
        const el = document.getElementById('layerDrawer');
        const body = document.getElementById('layerDrawerBody');
        if (!el || !body) return;
        if (state.tab !== 'edit' || !state.image) {
            layerDrawerOpen = false;
            el.hidden = true;
            return;
        }
        body.innerHTML = layerListHtml();
        const n = body.querySelectorAll('[data-layer]').length;
        const title = document.getElementById('layerDrawerTitle');
        if (title) title.textContent = `图层 · ${n} 层`;
        el.hidden = !layerDrawerOpen;
        // 即使抽屉收起也绑定：画布点选/旧入口仍能直接操作隐藏的行，
        // 下次 render 换掉 DOM 时事件不会丢。
        bindLayerDrawer(body);
    }
    function openLayerDrawer() {
        if (!state.image || state.tab !== 'edit') return;
        layerDrawerOpen = true;
        renderLayerDrawer();
        haptic(6);
    }
    function closeLayerDrawer() {
        layerDrawerOpen = false;
        const el = document.getElementById('layerDrawer');
        if (el) el.hidden = true;
    }
    function bindLayerDrawer(root) {
        if (!root) return;
        root.querySelectorAll('[data-layer]').forEach((row) => {
            row.addEventListener('click', (e) => {
                if (e.target.closest('[data-layer-eye],[data-layer-lock],[data-layer-more],[data-layer-drag]')) return;
                selectLayerKey(row.dataset.layer, state.layerMulti);
            });
        });
        root.querySelectorAll('[data-layer-eye]').forEach((b) => b.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleLayerVisible(b.dataset.layerEye);
        }));
        root.querySelectorAll('[data-layer-lock]').forEach((b) => b.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleLayerLock(b.dataset.layerLock);
        }));
        root.querySelectorAll('[data-layer-more]').forEach((b) => b.addEventListener('click', (e) => {
            e.stopPropagation();
            openLayerMenu(b.dataset.layerMore);
        }));
        const multiBtn = root.querySelector('[data-layer-multi]');
        if (multiBtn) multiBtn.addEventListener('click', () => {
            state.layerMulti = !state.layerMulti;
            state.selectedLayers = state.selectedElement ? [state.selectedElement] : [];
            haptic(6);
            render('edit');
        });
        const bulkLockBtn = root.querySelector('[data-layer-bulk-lock]');
        if (bulkLockBtn) bulkLockBtn.addEventListener('click', bulkLayerLock);
        const bulkDelBtn = root.querySelector('[data-layer-bulk-del]');
        if (bulkDelBtn) bulkDelBtn.addEventListener('click', () => deleteLayerKeys(state.selectedLayers.slice()));
        root.querySelectorAll('[data-layer-align]').forEach((b) => b.addEventListener('click', () => alignLayers(b.dataset.layerAlign)));
        root.querySelectorAll('[data-layer-dist]').forEach((b) => b.addEventListener('click', () => distributeLayers(b.dataset.layerDist)));
        bindLayerDrag(root.querySelector('.layer-list'));
    }
    // 检查器放在子页导航下方：选中谁，就先给谁的位置 / 大小 / 旋转 / 透明，
    // 不用往下滚过整张图层清单。
    function layerInspectorBlock() {
        if (state.layerMulti || !state.selectedElement) return '';
        const it = layerFind(state.selectedElement);
        if (!it || it.fixed || !it.obj) return '';
        // 只在该对象对应的子页里出现：切到「边框」时不该还压着一张文字检查器。
        if (state.editSub !== layerEditSub(it.kind)) return '';
        return layerInspectorHtml(it);
    }
    function layerEditSub(kind) {
        return kind === 'border' ? 'border' : (kind === 'text' ? 'text' : 'element');
    }
    // 检查器在子页导航下方；从清单中部选中时把它滚进视野，避免「点了没反应」。
    // 子页 chips 是 sticky 的，滚动时要把它盖住的高度让出来，否则检查器标题会被压住。
    function revealLayerInspector() {
        const insp = panel.querySelector('.layer-insp');
        if (!insp) return;
        const pr = panel.getBoundingClientRect();
        const ir = insp.getBoundingClientRect();
        const sub = panel.querySelector('.edit-subs');
        const subBottom = sub ? Math.max(pr.top, sub.getBoundingClientRect().bottom) : pr.top;
        if (ir.top < subBottom + 4 || ir.bottom > pr.bottom) {
            panel.scrollTop += ir.top - subBottom - 8;
        }
    }
    // 图层清单是选中态的唯一入口之一；画布点选仍走 state.selectedElement。
    function selectLayerKey(key, additive) {
        const it = layerFind(key);
        if (!it) return;
        if (additive) {
            const at = state.selectedLayers.indexOf(key);
            if (at >= 0) state.selectedLayers.splice(at, 1);
            else state.selectedLayers.push(key);
        } else {
            state.selectedLayers = [key];
        }
        state.selectedElement = state.selectedLayers[state.selectedLayers.length - 1] || '';
        if (window.QF_EditPanel) window.QF_EditPanel.selectElement(state.selectedElement);
        state.editSub = layerEditSub(it.kind);
        haptic(6);
        render('edit');
        // 单选后收起抽屉，回到面板里调检查器；多选保持打开继续勾。
        if (!additive) closeLayerDrawer();
        revealLayerInspector();
        drawSelection();
    }
    function toggleLayerVisible(key) {
        const it = layerFind(key);
        if (!it) return;
        pushUndo();
        it.obj.visible = it.obj.visible === false;
        haptic(8);
        render('edit');
        renderPreviewSoon();
    }
    function toggleLayerLock(key) {
        const it = layerFind(key);
        if (!it || it.fixed) return;
        pushUndo();
        it.obj.locked = !it.obj.locked;
        if (it.obj.locked) {
            state.snapLines = null;
            hint('图层已锁定 · 画布上不会误触');
        }
        haptic(10);
        render('edit');
        drawSelection();
    }
    function bulkLayerLock() {
        const items = state.selectedLayers.map(layerFind).filter((it) => it && !it.fixed);
        if (!items.length) return;
        const lock = !items.every((it) => it.obj.locked);
        pushUndo();
        items.forEach((it) => { it.obj.locked = lock; });
        haptic(12);
        render('edit');
        drawSelection();
        hint(lock ? '已锁定选中图层' : '已解锁选中图层');
    }
    function deleteLayerKeys(keys) {
        const items = [];
        const seen = Object.create(null);
        (keys || []).forEach((k) => {
            if (seen[k]) return;
            seen[k] = 1;
            const it = layerFind(k);
            if (it) items.push(it);
        });
        if (!items.length) return;
        pushUndo();
        const deleted = Object.create(null);
        const byKind = Object.create(null);
        items.forEach((it) => {
            if (it.lid) deleted[it.lid] = 1;
            (byKind[it.kind] || (byKind[it.kind] = [])).push(it);
        });
        Object.keys(byKind).forEach((kind) => {
            const arr = layerArray(kind + ':0');
            if (!arr) return;
            byKind[kind].sort((a, b) => b.index - a.index).forEach((it) => {
                if (it.obj === arr[it.index]) arr.splice(it.index, 1);
            });
        });
        const t = state.template || {};
        if (Array.isArray(t.layerOrder)) t.layerOrder = t.layerOrder.filter((lid) => !deleted[lid]);
        state.selectedLayers = [];
        state.selectedElement = '';
        if (window.QF_EditPanel) window.QF_EditPanel.selectElement('');
        haptic(14);
        render('edit');
        renderPreviewSoon();
        hint(items.length > 1 ? `已删除 ${items.length} 个图层` : '已删除图层');
    }
    function duplicateLayer(key) {
        const it = layerFind(key);
        if (!it || it.fixed) return;
        pushUndo();
        const arr = layerArray(key);
        const dup = clone(it.obj);
        dup._lid = newLid(it.kind);
        dup._name = (it.name || '图层') + ' 副本';
        delete dup.locked;
        const ts = textSclNow();
        if (it.kind === 'text') {
            if (dup.align === 'free' && typeof dup.x === 'number' && typeof dup.y === 'number') {
                dup.x = Math.round(dup.x + 24 / ts);
                dup.y = Math.round(dup.y + 24 / ts);
            } else {
                const g = elGeom('text', it.obj);
                if (g) {
                    dup.align = 'free';
                    dup.x = Math.round((g.cx + 24) / ts);
                    dup.y = Math.round((g.cy + 24) / ts);
                }
            }
        } else {
            const g = elGeom(it.kind, it.obj);
            if (g) {
                if (it.kind === 'logo') dup.rel = 0;
                dup.x = Math.round(g.cx + 24);
                dup.y = Math.round(g.cy + 24);
            }
        }
        arr.splice(it.index + 1, 0, dup);
        const order = ensureLayerOrder(state.template);
        const at = order.indexOf(it.lid);
        if (at >= 0) order.splice(at, 0, dup._lid);
        else order.unshift(dup._lid);
        state.layerMulti = false;
        state.selectedLayers = [it.kind + ':' + (it.index + 1)];
        state.selectedElement = state.selectedLayers[0];
        if (window.QF_EditPanel) window.QF_EditPanel.selectElement(state.selectedElement);
        haptic(10);
        render('edit');
        revealLayerInspector();
        renderPreviewSoon();
        hint('已复制图层');
    }
    function moveLayer(key, where) {
        const it = layerFind(key);
        if (!it || it.fixed) return;
        const order = ensureLayerOrder(state.template);
        const i = order.indexOf(it.lid);
        if (i < 0) return;
        const j = where === 'top' ? 0
            : where === 'bottom' ? order.length - 1
                : i + (where === 'up' ? -1 : 1);
        if (j < 0 || j >= order.length || j === i) { hint('已经到边界'); return; }
        pushUndo();
        order.splice(i, 1);
        order.splice(j, 0, it.lid);
        haptic(8);
        render('edit');
        renderPreviewSoon();
    }
    function openRenameLayer(key) {
        const it = layerFind(key);
        if (!it) return;
        const el = openStyleModal({
            title: it.fixed ? '重命名边框' : '重命名图层',
            body: `<input id="layerNameInput" class="modal-input name-input" value="${esc(it.name)}" maxlength="18" enterkeyhint="done">`
                + `<p class="modal-note">只改图层清单里的名字，不改画面内容。</p>`,
            actions: [
                { label: '取消' },
                { label: '保存', primary: true, onClick: (root) => {
                    const inp = root.querySelector('#layerNameInput');
                    const v = (inp && inp.value || '').trim();
                    if (!v) return;
                    closeStyleModal();
                    pushUndo();
                    it.obj._name = v;
                    render('edit');
                    hint('图层已改名');
                } }
            ]
        });
        const inp = el.querySelector('#layerNameInput');
        if (inp) {
            inp.focus(); inp.select();
            inp.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                const v = (inp.value || '').trim();
                if (!v) return;
                closeStyleModal();
                pushUndo();
                it.obj._name = v;
                render('edit');
            });
        }
    }
    function openLayerMenu(key) {
        const it = layerFind(key);
        if (!it) return;
        if (it.fixed) {
            openStyleModal({
                title: it.name,
                body: '<p class="modal-note">边框层固定在照片底部，不参与照片前后的 z 序；可以单独隐藏。</p>',
                actions: [
                    { label: '关闭' },
                    { label: it.visible ? '隐藏边框' : '显示边框', primary: true, onClick: () => {
                        closeStyleModal();
                        toggleLayerVisible(key);
                    } }
                ]
            });
            return;
        }
        const el = openStyleModal({
            title: it.name,
            body: `<div class="layer-menu-grid">`
                + `<button type="button" data-lm="rename">重命名</button>`
                + `<button type="button" data-lm="duplicate">复制一层</button>`
                + `<button type="button" data-lm="lock">${it.locked ? '解锁图层' : '锁定图层'}</button>`
                + `<button type="button" data-lm="top">置顶</button>`
                + `<button type="button" data-lm="up">上移一层</button>`
                + `<button type="button" data-lm="down">下移一层</button>`
                + `<button type="button" data-lm="bottom">置底</button>`
                + `<button type="button" class="danger" data-lm="del">删除图层</button>`
                + `</div>`,
            actions: [{ label: '关闭' }]
        });
        el.addEventListener('click', (e) => {
            const b = e.target.closest('[data-lm]');
            if (!b) return;
            const act = b.dataset.lm;
            closeStyleModal();
            if (act === 'rename') openRenameLayer(key);
            else if (act === 'duplicate') duplicateLayer(key);
            else if (act === 'lock') toggleLayerLock(key);
            else if (act === 'del') deleteLayerKeys([key]);
            else moveLayer(key, act);
        });
    }
    function movableLayerSelection() {
        return state.selectedLayers.map(layerFind)
            .filter((it) => it && !it.fixed && !it.locked && it.obj);
    }
    function moveLayerCenter(it, cx, cy) {
        const o = it.obj;
        if (it.kind === 'text') {
            o.align = 'free';
            o.x = Math.round(cx / textSclNow());
            o.y = Math.round(cy / textSclNow());
        } else {
            if (it.kind === 'logo') o.rel = 0;
            o.x = Math.round(cx);
            o.y = Math.round(cy);
        }
    }
    // 检查器的事件层：滑动期间只改对象 + 重绘画布，不重建面板，
    // 否则滑块会在手指底下被替换掉。一次拖动只压一次撤销快照。
    function bindLayerInspector() {
        const box = panel.querySelector('.layer-insp');
        if (!box) return;
        const key = box.dataset.insp;
        const it = layerFind(key);
        if (!it || it.fixed) return;
        const o = it.obj;
        const isText = it.kind === 'text';
        const scaleNow = () => (isText ? textSclNow() : 1);
        const step = Math.max(1, Math.round(Math.min(canvas.width, canvas.height) * 0.02));
        const posInputs = {
            x: box.querySelector('[data-li-pos="x"]'),
            y: box.querySelector('[data-li-pos="y"]')
        };
        const refreshPos = () => {
            const g = elGeom(it.kind, o);
            if (!g) return;
            const sc = scaleNow() || 1;
            if (posInputs.x) posInputs.x.value = String(Math.round(g.cx / sc));
            if (posInputs.y) posInputs.y.value = String(Math.round(g.cy / sc));
        };
        const moveBy = (dx, dy) => {
            const g = elGeom(it.kind, o);
            if (!g) return;
            moveLayerCenter(it, g.cx + dx, g.cy + dy);
            refreshPos();
            renderPreviewSoon();
        };
        box.querySelectorAll('[data-li-act]').forEach((b) => b.addEventListener('click', () => {
            const act = b.dataset.liAct;
            if (act === 'duplicate') duplicateLayer(key);
            else if (act === 'lock') toggleLayerLock(key);
            else if (act === 'visible') toggleLayerVisible(key);
            else if (act === 'del') deleteLayerKeys([key]);
            else if (act === 'center') {
                if (o.locked) return;
                pushUndo();
                moveLayerCenter(it, canvas.width / 2, canvas.height / 2);
                haptic(8);
                render('edit');
                renderPreviewSoon();
                hint('已居中');
            }
        }));
        // −/＋ 支持按住连点：轻点走一步，按住 320ms 后每 70ms 走一步。
        box.querySelectorAll('[data-li-step]').forEach((btn) => {
            const axis = btn.dataset.liStep;
            const dir = Number(btn.dataset.liDir) || 1;
            let timer = 0, repeat = 0;
            const once = () => moveBy(axis === 'x' ? step * dir : 0, axis === 'y' ? step * dir : 0);
            const stop = () => {
                clearTimeout(timer);
                clearInterval(repeat);
                timer = 0; repeat = 0;
            };
            btn.addEventListener('pointerdown', (e) => {
                if (o.locked) return;
                e.preventDefault();
                pushUndo();
                haptic(5);
                once();
                timer = setTimeout(() => { repeat = setInterval(once, 70); }, 320);
                document.addEventListener('pointerup', stop, { once: true });
                document.addEventListener('pointercancel', stop, { once: true });
            });
            btn.addEventListener('pointerleave', stop);
        });
        Object.keys(posInputs).forEach((axis) => {
            const inp = posInputs[axis];
            if (!inp) return;
            inp.addEventListener('change', () => {
                if (o.locked) return;
                const g = elGeom(it.kind, o);
                let v = Number(inp.value);
                if (!g || !isFinite(v)) { refreshPos(); return; }
                // 手输的数值夹在可见画布内，避免把元素移到画布外再也点不到。
                const lim = Math.max(1, Math.round((axis === 'x' ? canvas.width : canvas.height) / (scaleNow() || 1)));
                v = Math.max(0, Math.min(lim, Math.round(v)));
                const sc = scaleNow() || 1;
                pushUndo();
                moveLayerCenter(it, axis === 'x' ? v * sc : g.cx, axis === 'y' ? v * sc : g.cy);
                refreshPos();
                renderPreviewSoon();
            });
        });
        box.querySelectorAll('[data-li-range]').forEach((r) => {
            const prop = r.dataset.liRange;
            const out = box.querySelector(`[data-li-out="${prop}"]`);
            const fmt = (v) => prop === 'size' ? `${v}${it.kind === 'sticker' ? '%' : ''}`
                : prop === 'rotation' ? `${v}°` : `${v}%`;
            const apply = () => {
                if (o.locked) return;
                if (r.dataset.undo !== '1') { pushUndo(); r.dataset.undo = '1'; }
                const v = Math.round(Number(r.value));
                if (!isFinite(v)) return;
                if (prop === 'size') {
                    if (it.kind === 'logo') o.size = Math.max(10, v);
                    else if (it.kind === 'sticker') o.scale = Math.max(0.1, Math.min(4, v / 100));
                    else o.fontSize = Math.max(12, Math.min(240, v));
                } else if (prop === 'rotation') {
                    o.rotation = Math.max(-180, Math.min(180, v));
                } else if (prop === 'opacity') {
                    o.opacity = Math.max(0, Math.min(100, v));
                }
                if (out) out.textContent = fmt(v);
                renderPreviewSoon();
            };
            const reset = () => { delete r.dataset.undo; };
            r.addEventListener('pointerdown', reset);
            r.addEventListener('input', apply);
            r.addEventListener('change', reset);
            r.addEventListener('blur', reset);
        });
    }
    function alignLayers(mode) {
        const items = movableLayerSelection();
        if (items.length < 2) { hint('至少选中两个可移动图层'); return; }
        const geos = items.map((it) => ({ it, g: elGeom(it.kind, it.obj) })).filter((x) => x.g);
        if (geos.length < 2) return;
        pushUndo();
        const minX = Math.min.apply(null, geos.map((x) => x.g.x));
        const maxX = Math.max.apply(null, geos.map((x) => x.g.x + x.g.w));
        const minY = Math.min.apply(null, geos.map((x) => x.g.y));
        const maxY = Math.max.apply(null, geos.map((x) => x.g.y + x.g.h));
        geos.forEach(({ it, g }) => {
            let cx = g.cx, cy = g.cy;
            if (mode === 'left') cx = minX + g.w / 2;
            else if (mode === 'hcenter') cx = (minX + maxX) / 2;
            else if (mode === 'right') cx = maxX - g.w / 2;
            else if (mode === 'top') cy = minY + g.h / 2;
            else if (mode === 'vcenter') cy = (minY + maxY) / 2;
            else if (mode === 'bottom') cy = maxY - g.h / 2;
            moveLayerCenter(it, cx, cy);
        });
        haptic(10);
        render('edit');
        renderPreviewSoon();
        hint('已对齐选中图层');
    }
    function distributeLayers(axis) {
        const items = movableLayerSelection();
        if (items.length < 3) { hint('分布至少需要三个图层'); return; }
        const geos = items.map((it) => ({ it, g: elGeom(it.kind, it.obj) })).filter((x) => x.g);
        if (geos.length < 3) return;
        geos.sort((a, b) => (axis === 'h' ? a.g.cx - b.g.cx : a.g.cy - b.g.cy));
        const first = axis === 'h' ? geos[0].g.cx : geos[0].g.cy;
        const last = axis === 'h' ? geos[geos.length - 1].g.cx : geos[geos.length - 1].g.cy;
        const step = (last - first) / (geos.length - 1);
        pushUndo();
        geos.forEach(({ it, g }, i) => {
            const v = first + step * i;
            moveLayerCenter(it, axis === 'h' ? v : g.cx, axis === 'h' ? g.cy : v);
        });
        haptic(10);
        render('edit');
        renderPreviewSoon();
        hint(axis === 'h' ? '已横向均匀分布' : '已纵向均匀分布');
    }
    // 图层拖拽排序：只改 layerOrder，不重排底层数组，选中 key / 文字索引保持稳定。
    function bindLayerDrag(list) {
        if (!list) return;
        list.querySelectorAll('[data-layer-drag]').forEach((handle) => {
            handle.addEventListener('pointerdown', (e) => {
                if (e.button != null && e.button !== 0) return;
                const key = handle.dataset.layerDrag;
                const it = layerFind(key);
                if (!it || it.fixed) return;
                if (it.locked) { hint('图层已锁定，先解锁再拖动'); return; }
                e.preventDefault();
                e.stopPropagation();
                const row = handle.closest('.layer-row');
                if (!row) return;
                const rows = Array.from(list.querySelectorAll('.layer-row:not(.layer-fixed)'));
                const from = rows.indexOf(row);
                if (from < 0) return;
                const rects = rows.map((r) => r.getBoundingClientRect());
                const ghost = row.cloneNode(true);
                ghost.classList.add('layer-ghost');
                ghost.style.width = rects[from].width + 'px';
                ghost.style.height = rects[from].height + 'px';
                ghost.style.left = rects[from].left + 'px';
                ghost.style.top = rects[from].top + 'px';
                document.body.appendChild(ghost);
                row.classList.add('layer-dragging');
                let target = from, moved = false, done = false, lastHover = from;
                const paint = (t) => {
                    rows.forEach((r, i) => r.classList.toggle('layer-drop', i === t));
                };
                paint(from);
                const move = (ev) => {
                    const dy = ev.clientY - rects[from].top;
                    if (Math.abs(dy) > 4) moved = true;
                    ghost.style.transform = `translateY(${dy}px)`;
                    let t = rows.length;
                    for (let i = 0; i < rects.length; i++) {
                        if (ev.clientY < rects[i].top + rects[i].height / 2) { t = i; break; }
                    }
                    target = t;
                    if (t !== lastHover) {
                        lastHover = t;
                        paint(t);
                        if (moved) haptic(4);
                    }
                };
                const up = () => {
                    if (done) return;
                    done = true;
                    document.removeEventListener('pointermove', move);
                    document.removeEventListener('pointerup', up);
                    document.removeEventListener('pointercancel', up);
                    ghost.remove();
                    row.classList.remove('layer-dragging');
                    rows.forEach((r) => r.classList.remove('layer-drop'));
                    if (!moved) return;
                    const ins = target > from ? target - 1 : target;
                    if (ins === from) return;
                    const order = ensureLayerOrder(state.template);
                    const i = order.indexOf(it.lid);
                    if (i < 0) return;
                    pushUndo();
                    order.splice(i, 1);
                    order.splice(Math.max(0, Math.min(order.length, ins)), 0, it.lid);
                    haptic(12);
                    render('edit');
                    renderPreviewSoon();
                    hint('图层顺序已更新');
                };
                document.addEventListener('pointermove', move);
                document.addEventListener('pointerup', up);
                document.addEventListener('pointercancel', up);
            });
        });
    }

    // ── 机型卡片：桌面机型库的手机端入口 ─────────────────────────────
    // 桌面端由主进程读 assets/devices 并编译三种版式；手机端在构建期用同一份
    // shared/device-layouts.js 预编译成 device-bundle.js，这里只负责挑选、套用与文案。
    const DEVICE_ROW_LABEL = { brand: '品牌', model: '型号', lens: '镜头', spec: '参数', date: '日期' };
    function deviceList() {
        return Array.isArray(window.QF_DEVICES) ? window.QF_DEVICES : [];
    }
    function deviceName(d) {
        return String((d && (d.name || d.templateName)) || '').replace(/^机型卡片\s*·\s*/, '').trim();
    }
    function deviceBrandLabel(brand) {
        const list = (window.QfsDeviceSchema && window.QfsDeviceSchema.BRANDS) || [];
        const hit = list.find((b) => b && b.brand === brand);
        return hit && hit.words && hit.words.length ? hit.words[hit.words.length - 1] : brand;
    }
    // 自建机型排在内置库前面，新加的那台一眼能看到；数量很少，不必分组。
    function refreshDeviceList() {
        window.QF_DEVICES = customDevices.concat(builtInDevices);
    }
    function customDevicesPayload() {
        const list = customDevices.map((d) => ({
            id: d.id, name: d.name, brand: d.brand, model: d.model,
            category: d.category, size: d.size, aliases: d.aliases,
            thumb: d.thumb, template: d.template
        }));
        const assets = {};
        for (const d of customDevices) assets[d.id] = customDeviceAssets[d.id] || '';
        return JSON.stringify({ v: 1, list, assets });
    }
    // 先写 localStorage 才能知道有没有超配额（Store 会吞掉异常）；
    // 成功后再镜像到原生 Preferences，iOS 清 localStorage 时还能恢复。
    function saveCustomDevices() {
        let json = '';
        try { json = customDevicesPayload(); }
        catch (_) { hint('自建机型保存失败：数据读不出来'); return false; }
        try { localStorage.setItem(CUSTOM_DEVICES_KEY, json); }
        catch (_) {
            hint('本机存储不足：换一张小一点的机身图，或先删掉几台自建机型', 4600);
            return false;
        }
        if (window.qfsNative && typeof window.qfsNative.persistLocal === 'function') {
            try { window.qfsNative.persistLocal(CUSTOM_DEVICES_KEY, json); } catch (_) {}
        }
        return true;
    }
    function loadCustomDevices() {
        let data = null;
        try { data = JSON.parse(Store.get(CUSTOM_DEVICES_KEY, '') || 'null'); }
        catch (_) { data = null; }
        if (!data || !Array.isArray(data.list)) return;
        const assets = data.assets && typeof data.assets === 'object' ? data.assets : {};
        const seen = new Set();
        for (const rec of data.list) {
            const id = String((rec && rec.id) || '');
            const asset = String(assets[id] || '');
            if (!/^custom-[a-z0-9]+$/i.test(id) || seen.has(id) || !asset) continue;
            const tpl = rec.template;
            if (!tpl || !Array.isArray(tpl.layers)) continue;
            seen.add(id);
            customDeviceAssets[id] = asset;
            const d = {
                id,
                name: String(rec.name || '我的机型'),
                brand: String(rec.brand || '其他'),
                model: String(rec.model || rec.name || ''),
                color: '',
                category: String(rec.category || '自定义'),
                group: id,
                body: id,
                aliases: Array.isArray(rec.aliases) ? rec.aliases.slice() : [String(rec.name || '')],
                size: rec.size && Number(rec.size.w) > 0 && Number(rec.size.h) > 0
                    ? { w: Number(rec.size.w), h: Number(rec.size.h) }
                    : { w: 1, h: 1 },
                thumb: String(rec.thumb || ''),
                custom: true,
                template: tpl
            };
            // 只存经典模板；上下拼/左右拼按和内置机型同一套编译器现场补
            if (window.QfsDeviceLayouts && typeof window.QfsDeviceLayouts.attachLayouts === 'function') {
                window.QfsDeviceLayouts.attachLayouts([d], []);
            }
            customDevices.push(d);
        }
        refreshDeviceList();
    }
    function addCustomDevice(rec) {
        const id = rec && rec.id;
        if (!id || !rec.template || !Array.isArray(rec.template.layers)) return false;
        if (customDevices.length >= CUSTOM_DEVICES_MAX) {
            hint(`本机最多保存 ${CUSTOM_DEVICES_MAX} 台自建机型，先长按删掉一台`, 4200);
            return false;
        }
        if (customDevices.some((d) => d.id === id)) return false;
        const S = window.QfsDeviceSchema;
        const meta = (S && typeof S.normalizeDevice === 'function')
            ? S.normalizeDevice({ templateName: rec.name, category: '自定义' }, id, { custom: true })
            : { id, name: rec.name, brand: '其他', model: rec.name, category: '自定义', aliases: [] };
        const d = Object.assign({}, meta, {
            id,
            name: String(rec.name || meta.name || '我的机型'),
            brand: String(meta.brand || '其他'),
            model: String(meta.model || rec.name || ''),
            category: '自定义',
            group: id,
            body: id,
            aliases: (Array.isArray(meta.aliases) && meta.aliases.length ? meta.aliases : [rec.name])
                .filter(Boolean),
            size: rec.size,
            thumb: String(rec.thumb || ''),
            custom: true,
            template: rec.template
        });
        if (window.QfsDeviceLayouts && typeof window.QfsDeviceLayouts.attachLayouts === 'function') {
            window.QfsDeviceLayouts.attachLayouts([d], []);
        }
        customDevices.unshift(d);
        customDeviceAssets[id] = String(rec.asset || '');
        refreshDeviceList();
        if (!saveCustomDevices()) {
            customDevices = customDevices.filter((x) => x.id !== id);
            delete customDeviceAssets[id];
            refreshDeviceList();
            return false;
        }
        return true;
    }
    function deleteCustomDevice(id) {
        const d = customDevices.find((x) => x.id === id);
        if (!d) return;
        customDevices = customDevices.filter((x) => x.id !== id);
        delete customDeviceAssets[id];
        refreshDeviceList();
        saveCustomDevices();
        if (state.template && state.template.device && state.template.device.id === id) clearDevice();
        if (state.tab === 'edit') render('edit');
        hint(`已删除自建机型「${deviceName(d)}」`);
    }
    // 长按先「上膛」，3 秒内再点一下才删；误触只多一个红框，不会丢机型。
    let deviceDelTimer = 0;
    function disarmCustomDeviceDelete() {
        clearTimeout(deviceDelTimer);
        state.deviceDel = '';
        panel.querySelectorAll('.device-card.armed').forEach((el) => el.classList.remove('armed'));
    }
    function armCustomDeviceDelete(id) {
        clearTimeout(deviceDelTimer);
        state.deviceDel = id;
        panel.querySelectorAll('.device-card[data-custom="1"]').forEach((el) => {
            el.classList.toggle('armed', el.dataset.device === id);
        });
        hint('再点一下这张卡删除自建机型（3 秒内有效）', 3000);
        deviceDelTimer = setTimeout(() => {
            if (state.deviceDel === id) disarmCustomDeviceDelete();
        }, 3000);
    }
    loadCustomDevices();
    function currentDevice() {
        const id = state.template && state.template.device && state.template.device.id;
        return id ? deviceList().find((d) => d.id === id) || null : null;
    }
    function deviceLayoutOf(t) {
        const d = (t && t.device) || {};
        return d.variant === 'stack' || d.variant === 'side' ? d.variant : 'classic';
    }
    function deviceStackStyleOf(t) {
        const d = (t && t.device) || {};
        return d.stackStyle === 'aside' ? 'aside' : 'split';
    }
    function deviceDefaultRows(layout, style) {
        const L = window.QfsDeviceLayouts;
        const key = layout === 'side' ? 'side' : ('stack:' + (style === 'aside' ? 'aside' : 'split'));
        const dflt = L && L.DEFAULT_ROWS && L.DEFAULT_ROWS[key];
        return Array.isArray(dflt) ? dflt.slice() : [];
    }
    function deviceRowsOf(t, layout, style) {
        const L = window.QfsDeviceLayouts;
        const fallback = deviceDefaultRows(layout, style);
        // 用户挑过的行存在 template.device.rows 里；空数组也是「一行都不要」，不能当没选过。
        const saved = t && t.device && Array.isArray(t.device.rows) ? t.device.rows : null;
        if (L && typeof L.rowKeysFor === 'function') return L.rowKeysFor(saved == null ? fallback : saved, fallback);
        return saved == null ? fallback : saved.slice();
    }
    function devicePhotoLayer(tpl) {
        const layers = tpl && (tpl.layers || tpl.aiLayers);
        if (!Array.isArray(layers)) return null;
        for (const l of layers) {
            if (l && l.type === 'photo' && String(l.role || '').toLowerCase() !== 'bg') return l;
        }
        return null;
    }
    // 老工程的背景底纸写死 contain/整张或放大，统一改为 cover 铺满槽位：
    // 上下拼的上半背景与下半前景要几何一致、同一基准；左右拼的柔焦纸只画一层
    // （auto 会先垫 cover 底再叠居中整图，左栏会看出两层照片）。
    function normalizeDeviceBgFit(tpl) {
        const layers = tpl && (tpl.layers || tpl.aiLayers);
        if (!Array.isArray(layers)) return false;
        let changed = false;
        for (const l of layers) {
            if (!l || l.type !== 'photo') continue;
            const isBg = String(l.role || '').toLowerCase() === 'bg';
            const fullW = Math.abs((Number(l.w) || 0) - 1) < 1e-6;
            const isStackBg = isBg && l.x === 0 && fullW;
            const isStackLow = !isBg && l.x === 0 && fullW
                && l.y >= 0.45 && l.y <= 0.55 && l.h >= 0.4 && l.h <= 0.6;
            if (isStackBg || isStackLow) {
                if (l.fit !== 'cover') { l.fit = 'cover'; changed = true; }
                if (l.fitBasis) { delete l.fitBasis; changed = true; }
            } else if (isBg) {
                if (l.fit !== 'cover') { l.fit = 'cover'; changed = true; }
            }
            if (isBg && Number(l.zoom) !== 1) { l.zoom = 1; changed = true; }
            if (isStackBg && Math.abs((Number(l.h) || 0) - 1) < 1e-6) {
                l.h = 0.5; changed = true;
            }
        }
        return changed;
    }
    // 拼图版式里铺满的虚化底；经典版的米色纸底没有这一层
    function deviceBgPhotoLayer(tpl) {
        const layers = tpl && (tpl.layers || tpl.aiLayers);
        if (!Array.isArray(layers)) return null;
        for (const l of layers) {
            if (l && l.type === 'photo' && String(l.role || '').toLowerCase() === 'bg') return l;
        }
        return null;
    }
    function deviceExifYearMonth(v) {
        const m = String(v || '').trim().match(/^(\d{4})[:\-./](\d{1,2})/);
        return m ? m[1] + '.' + String(m[2]).padStart(2, '0') : '';
    }
    // 参数行 / 日期行 / 镜头行接照片真实 EXIF；没 EXIF 时回落到模板自带占位文案。
    // 与桌面 app-device-panel.js 的 _applyExifToCard 同一个口径。
    function fillDeviceExif(tpl, im) {
        const layers = tpl && (tpl.layers || tpl.aiLayers);
        if (!Array.isArray(layers)) return;
        const texts = layers.filter((l) => l && l.type === 'text');
        let spec = texts.find((l) => l.bind === 'exif.spec') || null;
        let date = texts.find((l) => l.bind === 'exif.date') || null;
        const lens = texts.find((l) => l.bind === 'exif.lens') || null;
        const tagged = texts.some((l) => l.row);
        if (!tagged && (!spec || !date) && texts.length >= 3) {
            const tail = texts.slice(1).slice(-2);
            if (!spec) spec = tail[0];
            if (!date) date = tail[1];
        }
        const ex = (im && im.exif && typeof im.exif === 'object') ? im.exif : {};
        if (spec) {
            // 老模板没有 placeholder 字段：它原本写死的文字就是占位文案，先留一份再覆盖。
            const dflt = String(spec.placeholder || spec.text || '').trim();
            const parts = [ex.aperture, ex.shutter, ex.iso]
                .map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
            spec.text = parts.join(' · ') || dflt;
            spec.visible = spec.text ? 1 : 0;
        }
        if (lens) {
            const line = String(ex.lens || '').trim();
            lens.text = line;
            lens.visible = line ? 1 : 0;
        }
        if (date) {
            const dflt = String(date.placeholder || date.text || '').trim();
            const place = String(date.place || '').trim();
            const ym = String(date.ym || '').trim() || deviceExifYearMonth(ex.dateTime);
            const line = ym ? (place ? ym + ' · ' + place : ym) : (date.placeCustom && place ? place : '');
            date.text = line || dflt;
            date.visible = date.text ? 1 : 0;
        }
    }
    // 经典版式：把除画布底色外的图层当成一整块垂直居中。与桌面 _centerDeviceCard 同口径：
    // 只位移、不缩放，重复调用不会累计漂移。
    function deviceIsFullBleed(l) {
        if (!l) return false;
        if (l.role === 'bg') return true;
        return Number(l.x) <= 0.0001 && Number(l.y) <= 0.0001
            && Number(l.w) >= 0.9999 && Number(l.h) >= 0.9999;
    }
    function deviceLayerBox(l) {
        if (!l) return null;
        if (l.type === 'line') {
            const a = Number(l.y1), b = Number(l.y2);
            if (!isFinite(a) || !isFinite(b)) return null;
            return { top: Math.min(a, b), bottom: Math.max(a, b) };
        }
        if (l.type === 'text') {
            const y = Number(l.y), s = Number(l.size) || 0.014;
            if (!isFinite(y)) return null;
            return { top: y - s * 0.95, bottom: y + s * 0.25 };
        }
        const y = Number(l.y), h = Number(l.h);
        if (!isFinite(y) || !isFinite(h)) return null;
        return { top: y, bottom: y + h };
    }
    function centerDeviceCard(tpl) {
        const layers = tpl && tpl.layers;
        if (!Array.isArray(layers)) return false;
        let top = Infinity, bottom = -Infinity;
        for (const l of layers) {
            if (deviceIsFullBleed(l)) continue;
            const b = deviceLayerBox(l);
            if (!b) continue;
            if (b.top < top) top = b.top;
            if (b.bottom > bottom) bottom = b.bottom;
        }
        if (!isFinite(top) || !isFinite(bottom)) return false;
        const d = (1 - bottom - top) / 2;
        if (!isFinite(d) || Math.abs(d) < 0.0005) return false;
        const r4 = (v) => Math.round((Number(v) + d) * 10000) / 10000;
        for (const l of layers) {
            if (deviceIsFullBleed(l)) continue;
            if (l.type === 'line') {
                if (typeof l.y1 === 'number') l.y1 = r4(l.y1);
                if (typeof l.y2 === 'number') l.y2 = r4(l.y2);
            } else if (typeof l.y === 'number') {
                l.y = r4(l.y);
            }
        }
        return true;
    }
    function devicePanelHtml() {
        const list = deviceList();
        const cur = currentDevice();
        const t = state.template || {};
        const has = { classic: true, stack: !!(cur && cur.stackTemplate), side: !!(cur && cur.sideTemplate) };
        const layout = deviceLayoutOf(t);
        const style = deviceStackStyleOf(t);
        const rows = cur ? deviceRowsOf(t, layout, style) : [];
        const chip = (on, dis, attr) => `class="chip${on ? ' active' : ''}"${dis ? ' disabled' : ''} ${attr}`;
        let curHtml = '';
        if (cur) {
            curHtml = `<div class="device-current">
                <div class="device-current-head">
                    <b>${esc(deviceName(cur))}</b>
                    <button id="btnDeviceClear" type="button">取消机型</button>
                </div>
                <p class="device-label">版式</p>
                <div class="device-chip-row">
                    <button type="button" ${chip(layout === 'classic', false, 'data-device-layout="classic"')}>经典</button>
                    <button type="button" ${chip(layout === 'stack', !has.stack, 'data-device-layout="stack"')}>上下拼</button>
                    <button type="button" ${chip(layout === 'side', !has.side, 'data-device-layout="side"')}>左右拼</button>
                </div>
                ${layout === 'stack' ? `<p class="device-label">排版</p>
                <div class="device-chip-row">
                    <button type="button" ${chip(style === 'split', false, 'data-device-stack="split"')}>上下居中</button>
                    <button type="button" ${chip(style === 'aside', !cur.stackTemplateAside, 'data-device-stack="aside"')}>左机右文</button>
                </div>` : ''}
                ${(() => {
                    const S = window.QfsDeviceSchema;
                    const v = S && typeof S.deviceBgBlurOf === 'function' ? S.deviceBgBlurOf(t) : 100;
                    const bright = S && typeof S.deviceBgBrightOf === 'function' ? S.deviceBgBrightOf(t) : 100;
                    const classic = layout === 'classic';
                    const paperOn = !!String(t.canvasColor || '').trim()
                        || !!(t.canvasBg && (t.canvasBg.mode === 'texture' || t.canvasBg.mode === 'image'));
                    const on = (classic ? t.deviceBgOn === true : t.deviceBgOn !== false) && !paperOn;
                    return `<p class="device-label">相机背景模糊</p>
                <div class="device-chip-row"><button type="button" class="chip${on ? ' active' : ''}" id="btnDeviceBgOn" data-device-bg-toggle aria-pressed="${on ? 'true' : 'false'}">${on ? '已开启' : '已关闭'}</button></div>
                <div class="ctl-row"><input type="range" id="deviceBgBlur" data-reset="100" min="0" max="100" step="5" value="${v}" aria-label="相机背景模糊"><output id="outDeviceBgBlur">${v}%</output></div>
                <div class="ctl-row"><input type="range" id="deviceBgBright" data-reset="100" min="0" max="200" step="5" value="${bright}" aria-label="虚化背景亮度"><output id="outDeviceBgBright">${bright}%</output></div>
                <p class="panel-note">模糊：100% = 预设原样（最糊，默认），0% 全清；亮度：100% = 原样，0% 全黑，200% 两倍亮（只影响虚化背景）。与画布底纸二选一：有底纸时背景模糊失效，开启背景模糊会清除底纸。</p>`;
                })()}
                ${layout !== 'classic' ? `<p class="device-label">文案行</p>
                <div class="device-chip-row">${((window.QfsDeviceLayouts && window.QfsDeviceLayouts.ROW_KEYS) || [])
                    .map((k) => `<button type="button" class="chip${rows.indexOf(k) >= 0 ? ' active' : ''}" data-device-row="${k}">${DEVICE_ROW_LABEL[k] || k}</button>`).join('')}</div>
                <p class="panel-note">点一下加减这一行，卡片会按行数重新排版。</p>` : ''}
            </div>`;
        }
        const brands = ['全部'].concat(Array.from(new Set(list.map((d) => d.brand).filter(Boolean))));
        const brandChips = brands.map((b) => `<button type="button" class="chip${state.deviceBrand === b ? ' active' : ''}" data-device-brand="${esc(b)}">${esc(b === '全部' ? b : deviceBrandLabel(b))}</button>`).join('');
        const cards = list.map((d) => {
            const name = deviceName(d);
            const active = cur && cur.id === d.id;
            const mine = !!d.custom;
            const search = `${name} ${d.brand || ''} ${deviceBrandLabel(d.brand)} ${d.model || ''} ${d.category || ''}`.toLowerCase();
            return `<button type="button" class="device-card${active ? ' active' : ''}${mine ? ' custom' : ''}${state.deviceDel === d.id ? ' armed' : ''}" data-device="${esc(d.id)}"
                data-brand="${esc(d.brand || '')}" data-search="${esc(search)}" data-custom="${mine ? '1' : ''}">
                <span class="device-thumb"><img src="${esc(d.thumb)}" alt="" loading="lazy" decoding="async"></span>
                <span class="device-name">${esc(name)}${mine ? '<em class="device-mine">自建</em>' : ''}</span>
                <span class="device-meta">${esc([deviceBrandLabel(d.brand), d.category].filter(Boolean).join(' · '))}</span>
            </button>`;
        }).join('');
        return `${curHtml}
            <div class="device-tools">
                <label class="style-search device-search"><input id="deviceQuery" type="search" placeholder="搜品牌或型号" aria-label="搜索机型" spellcheck="false" autocomplete="off" value="${esc(state.deviceQuery)}"></label>
                <button id="btnDeviceAuto" class="mini-act" type="button" title="按照片 EXIF 的厂商 / 型号挑一台">按 EXIF 识别</button>
            </div>
            <div class="device-add-row">
                <button id="btnDeviceAdd" class="device-add-btn" type="button">＋ 添加机型</button>
                <span>白底图最好 · 点三个角框住屏幕</span>
            </div>
            <div class="chips device-brands" id="deviceBrands">${brandChips}</div>
            <div class="style-head"><h2>机型库</h2><span class="style-count" id="deviceCount">${list.length} 台</span></div>
            <p class="panel-note">选一台相机，照片会装进机身屏幕；机身与照片都在本机处理。自建机型长按卡片可删除。</p>
            ${list.length ? '' : '<p class="panel-note">机型库没有加载成功，重新打开应用试试。</p>'}
            <div class="device-grid" id="deviceList">${cards}</div>`;
    }
    function filterDeviceCards() {
        const q = String(state.deviceQuery || '').trim().toLowerCase();
        const brand = state.deviceBrand || '全部';
        let n = 0;
        panel.querySelectorAll('#deviceList [data-device]').forEach((b) => {
            const ok = (brand === '全部' || b.dataset.brand === brand)
                && (!q || String(b.dataset.search || '').indexOf(q) >= 0);
            b.hidden = !ok;
            if (ok) n++;
        });
        const cnt = document.getElementById('deviceCount');
        if (cnt) cnt.textContent = `${n} 台`;
        panel.querySelectorAll('[data-device-brand]').forEach((b) => {
            b.classList.toggle('active', b.dataset.deviceBrand === brand);
        });
    }
    function applyDevice(id, layout, opts) {
        const d = deviceList().find((x) => x.id === id);
        if (!d) return;
        if (!state.image) { hint('先导入一张照片，再套用机型'); return; }
        const o = opts || {};
        const prevT = state.template || {};
        const sameDevice = !!(prevT.device && prevT.device.id === id);
        const want = layout || (sameDevice ? deviceLayoutOf(prevT) : (state.deviceLayout || 'stack'));
        const has = { classic: true, stack: !!d.stackTemplate, side: !!d.sideTemplate };
        const nextLayout = (want !== 'classic' && has[want]) ? want : 'classic';
        const useStack = nextLayout === 'stack';
        const wantStyle = (o.style === 'aside' || o.style === 'split') ? o.style
            : (sameDevice ? deviceStackStyleOf(prevT) : (state.deviceStackStyle || 'split'));
        const nextStyle = (useStack && wantStyle === 'aside' && d.stackTemplateAside) ? 'aside' : 'split';
        const rows = deviceRowsOf(prevT, nextLayout, nextStyle);
        const L = window.QfsDeviceLayouts;
        let built = (L && typeof L.compileLayout === 'function') ? L.compileLayout(d, nextLayout, nextStyle, rows) : null;
        if (!built) {
            if (nextLayout === 'stack') built = nextStyle === 'aside' ? d.stackTemplateAside : d.stackTemplate;
            else if (nextLayout === 'side') built = d.sideTemplate;
            else built = d.template;
        }
        if (!built) return;
        const next = clone(built);
        next.device = { id, variant: nextLayout, stackStyle: useStack ? nextStyle : '' };
        if (prevT.device && Array.isArray(prevT.device.rows)) next.device.rows = rows;
        // 经典版式的内容块垂直居中；两种拼图版式的居中已在编译器里算好，不能再叠一次。
        if (nextLayout === 'classic') centerDeviceCard(next);
        // 同一台机器换版式：纸色 / 底纹 / 取景是用户对着这张卡手调的，不能清掉；
        // 换到别的机型才重新从模板起算。与桌面 applyDevice 同口径。
        if (sameDevice) {
            if (typeof prevT.canvasColor === 'string') next.canvasColor = prevT.canvasColor;
            if (prevT.canvasBg) next.canvasBg = clone(prevT.canvasBg);
            // 背景模糊跟着这台机器走：换版式不清零，换机型才回到默认 100；先换算旧刻度
            const blurS = window.QfsDeviceSchema;
            if (blurS && typeof blurS.migrateDeviceBgBlur === 'function') blurS.migrateDeviceBgBlur(prevT);
            if (typeof prevT.deviceBgBlur === 'number') {
                next.deviceBgBlur = prevT.deviceBgBlur;
                next.deviceBgBlurV = (blurS && blurS.DEVICE_BG_BLUR_VERSION) || 2;
            }
            if (typeof prevT.deviceBgBright === 'number') next.deviceBgBright = prevT.deviceBgBright;
            // 经典版开关随版式带着走；老工程拼图版没写这个字段时按「开着」继承
            next.deviceBgOn = typeof prevT.deviceBgOn === 'boolean'
                ? prevT.deviceBgOn : deviceLayoutOf(prevT) !== 'classic';
            const from = devicePhotoLayer(prevT);
            const to = devicePhotoLayer(next);
            if (from && to) {
                ['zoom', 'offsetX', 'offsetY'].forEach((k) => {
                    if (from[k] != null) to[k] = from[k];
                });
            }
        } else {
            next.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
            next.canvasColor = '';
            // 经典版默认米色纸（背景模糊关）；拼图版自带虚化底默认开
            next.deviceBgOn = nextLayout !== 'classic';
        }
        const layers = next.layers || next.aiLayers || [];
        const base = Array.isArray(layers) ? layers.find((l) => l && l.type === 'rect'
            && l.x === 0 && l.y === 0 && l.w === 1 && l.h === 1) : null;
        next.aiBackground = (base && typeof base.fill === 'string' && base.fill) || '#F7F4EC';
        fillDeviceExif(next, state.image);
        // 只在「从普通风格进入机型」时记下退路；机型之间互换不该把退路改成上一台机器。
        if (!sameDevice && !(prevT.device && prevT.device.id)) state.devicePrev = clone(prevT);
        state.deviceLayout = nextLayout;
        if (useStack) state.deviceStackStyle = nextStyle;
        state.editSub = 'device';
        applyPreset(next, { skipRecent: true });
        if (state.tab === 'edit') render('edit');
        const suffix = nextLayout === 'stack' ? (' · 上下拼' + (nextStyle === 'aside' ? ' · 左机右文' : ''))
            : (nextLayout === 'side' ? ' · 左右拼' : '');
        hint(`已套用机型：${deviceName(d)}${suffix}`);
    }
    function clearDevice() {
        const prev = state.devicePrev;
        if (prev && !(prev.device && prev.device.id)) {
            applyPreset(prev, { skipRecent: true });
            state.devicePrev = null;
            if (state.tab === 'edit') render('edit');
            hint('已取消机型卡片');
            return;
        }
        state.devicePrev = null;
        applyPlainStyle();
        if (state.tab === 'edit') render('edit');
    }

    // ── 添加机型：选白底机身图 → 点屏幕三个角 → 抠底、挖洞、存本机 ─────
    // 机位选择与桌面 app-device-panel.js 一致：三个点取外接框，框夹进机身轮廓；
    // 差别只在输入方式（手机是手指点/拖）和持久化（手机没有安装目录，写 localStorage）。
    const daSheet = document.getElementById('deviceAddSheet');
    const daStage = document.getElementById('daStage');
    const daCanvas = document.getElementById('daCanvas');
    const daStat = document.getElementById('daStat');
    const daTip = document.getElementById('daTip');
    const daName = document.getElementById('daName');
    const daPickBtn = document.getElementById('daPickImg');
    const daSaveBtn = document.getElementById('daSave');
    const da = { img: null, pts: [], drag: -1, s: 1, busy: false };

    function daIsOpen() { return !!(daSheet && !daSheet.hidden); }
    function daDefaultTip() {
        return '选一张白底（或纯色底）机身图，机身背景会自动抠掉。';
    }
    function daReset() {
        da.img = null;
        da.pts = [];
        da.drag = -1;
        da.s = 1;
        da.busy = false;
        if (daName) daName.value = '';
        if (daStat) daStat.textContent = '还没有选图';
        if (daTip) daTip.textContent = daDefaultTip();
        if (daSaveBtn) {
            daSaveBtn.disabled = true;
            daSaveBtn.textContent = '保存机型';
        }
        const daUndoBtn = document.getElementById('daUndo');
        if (daUndoBtn) daUndoBtn.disabled = true;
        const daAgain = document.getElementById('daPickAgain');
        if (daAgain) daAgain.hidden = true;
        if (daCanvas) {
            daCanvas.hidden = true;
            daCanvas.width = 10;
            daCanvas.height = 10;
        }
        if (daPickBtn) {
            daPickBtn.hidden = false;
            daPickBtn.textContent = '选择机身图';
        }
    }
    function daFit() {
        if (!da.img) return;
        const iw = da.img.naturalWidth || da.img.width || 0;
        const ih = da.img.naturalHeight || da.img.height || 0;
        if (!iw || !ih) return;
        const box = daStage ? daStage.getBoundingClientRect() : { width: 360, height: 260 };
        const maxW = Math.max(160, box.width - 18);
        const maxH = Math.max(150, box.height - 18);
        const s = Math.min(maxW / iw, maxH / ih, 1);
        da.s = s;
        daCanvas.width = Math.max(1, Math.round(iw * s));
        daCanvas.height = Math.max(1, Math.round(ih * s));
        daCanvas.hidden = false;
        if (daPickBtn) daPickBtn.hidden = true;
        const daAgain = document.getElementById('daPickAgain');
        if (daAgain) daAgain.hidden = false;
        daPaint();
    }
    function daBox() {
        if (da.pts.length < 3) return null;
        const xs = da.pts.map((p) => p.x), ys = da.pts.map((p) => p.y);
        const x = Math.min.apply(null, xs), y = Math.min.apply(null, ys);
        return { x, y, w: Math.max.apply(null, xs) - x, h: Math.max.apply(null, ys) - y };
    }
    function daPaint() {
        if (!daCanvas || !da.img) return;
        const g = daCanvas.getContext('2d');
        const s = da.s;
        const iw = da.img.naturalWidth || da.img.width;
        const ih = da.img.naturalHeight || da.img.height;
        g.clearRect(0, 0, daCanvas.width, daCanvas.height);
        g.fillStyle = '#070605';
        g.fillRect(0, 0, daCanvas.width, daCanvas.height);
        g.drawImage(da.img, 0, 0, iw * s, ih * s);
        const b = daBox();
        if (b) {
            g.save();
            g.strokeStyle = '#E9A857';
            g.lineWidth = 2;
            g.strokeRect(b.x * s + .5, b.y * s + .5, b.w * s, b.h * s);
            g.globalAlpha = .14;
            g.fillStyle = '#E9A857';
            g.fillRect(b.x * s, b.y * s, b.w * s, b.h * s);
            g.globalAlpha = 1;
            da.pts.forEach((p, i) => {
                g.beginPath();
                g.arc(p.x * s, p.y * s, 9, 0, Math.PI * 2);
                g.fillStyle = '#E9A857';
                g.fill();
                g.fillStyle = '#0B0A09';
                g.font = '600 12px ui-monospace, monospace';
                g.textAlign = 'center';
                g.textBaseline = 'middle';
                g.fillText(String(i + 1), p.x * s, p.y * s + .5);
            });
            g.restore();
        }
        const n = da.pts.length;
        if (daStat) {
            daStat.textContent = !da.img ? '还没有选图'
                : n < 3 ? `再点 ${3 - n} 个角（屏幕任意三个角即可）`
                    : `屏幕 ${Math.round(b.w)}×${Math.round(b.h)} · 拖圆点可微调`;
        }
        if (daSaveBtn) daSaveBtn.disabled = !(da.img && n === 3 && !da.busy);
        const daUndoBtn = document.getElementById('daUndo');
        if (daUndoBtn) daUndoBtn.disabled = !(da.img && n > 0 && !da.busy);
        if (daTip && da.img) {
            daTip.textContent = '点屏幕的任意三个角；框小一点会露边，大一点会被机身轮廓裁齐。';
        }
    }
    function daPoint(e) {
        const r = daCanvas.getBoundingClientRect();
        const x = (e.clientX - r.left) * (daCanvas.width / Math.max(1, r.width));
        const y = (e.clientY - r.top) * (daCanvas.height / Math.max(1, r.height));
        return { x: x / da.s, y: y / da.s };
    }
    async function pickBodyImage() {
        if (da.busy) return;
        const api = window.qfsNative;
        if (!api || typeof api.pickImages !== 'function') { hint('当前环境不支持选择图片'); return; }
        let list = [];
        try { list = await api.pickImages(); }
        catch (e) {
            hint('选择图片失败：' + String((e && e.message) || e));
            return;
        }
        const f = Array.isArray(list) ? list[0] : null;
        if (!f || !f.el) {
            if (list && list.length) hint('这张图读不出来，换一张 PNG / JPG 再试');
            return;
        }
        if (!(f.el.naturalWidth || f.el.width)) {
            hint('这张图读不出来，换一张 PNG / JPG 再试');
            return;
        }
        if (list.length > 1) hint('添加机型只用第一张图');
        // 机身图会转成 WebP 存进本机库，选图时落进 CACHE 的原件不再需要，顺手清掉。
        const stashed = f.file && f.file.__qfsStored;
        if (stashed && window.qfsNative && typeof window.qfsNative.removeStashed === 'function') {
            window.qfsNative.removeStashed(stashed);
        }
        da.img = f.el;
        da.pts = [];
        da.drag = -1;
        if (daName && !daName.value.trim()) {
            const guess = String(f.name || '').replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
            if (guess) daName.value = guess.slice(0, 30);
        }
        daFit();
    }
    function openDeviceAdd() {
        if (!daSheet) { hint('添加机型面板未就绪'); return; }
        if (customDevices.length >= CUSTOM_DEVICES_MAX) {
            hint(`本机最多保存 ${CUSTOM_DEVICES_MAX} 台自建机型，先长按删掉一台`, 4200);
            return;
        }
        daReset();
        daSheet.hidden = false;
        // 弹层刚显示时尺寸还是 0，等一帧再按实际 stage 大小铺画布
        requestAnimationFrame(() => { if (daIsOpen()) daFit(); });
    }
    function closeDeviceAdd() {
        if (!daSheet) return;
        // 正在抠底时关掉弹层会丢掉这次生成；等「保存机型」跑完再关。
        if (da.busy) return;
        daSheet.hidden = true;
        daReset();
    }
    async function saveDeviceFromSheet() {
        if (da.busy) return;
        if (!da.img) { hint('先选一张机身图'); return; }
        if (da.pts.length < 3) { hint('还差角：点一下屏幕的另外几个角'); return; }
        const name = String(daName && daName.value || '').trim();
        if (!name) { hint('先给机型起个名字，如 NIKON Z6 III'); if (daName) daName.focus(); return; }
        if (!window.QF_DeviceBuilder || typeof window.QF_DeviceBuilder.build !== 'function') {
            hint('机型生成器未就绪，重新打开应用试试');
            return;
        }
        if (customDevices.length >= CUSTOM_DEVICES_MAX) {
            hint(`本机最多保存 ${CUSTOM_DEVICES_MAX} 台自建机型，先长按删掉一台`, 4200);
            return;
        }
        da.busy = true;
        daSaveBtn.disabled = true;
        daSaveBtn.textContent = '处理中…';
        // 先让「处理中」落到屏幕上，再跑抠底（1600px 图要几十到几百毫秒）
        await new Promise((r) => setTimeout(r, 40));
        let built = null;
        try {
            built = window.QF_DeviceBuilder.build({ image: da.img, pts: da.pts, name });
        } catch (e) {
            console.warn('[mobile] device build failed', e);
        }
        if (!built || !built.asset) {
            da.busy = false;
            daSaveBtn.textContent = '保存机型';
            daPaint();
            hint('生成失败：屏幕框太小或图片读不出来；换一张白底图再试', 4600);
            return;
        }
        const id = 'custom-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const token = 'qfmdev:' + id;
        const template = {
            templateName: name,
            templateTag: '机型',
            canvasRatio: '2:3',
            layers: built.layers.map((l) => (l && l.type === 'image'
                ? Object.assign({}, l, { src: token }) : l))
        };
        const ok = addCustomDevice({
            id, name, asset: built.asset, thumb: built.thumb,
            size: built.size, template
        });
        da.busy = false;
        daSaveBtn.textContent = '保存机型';
        if (!ok) { daSaveBtn.disabled = false; daPaint(); return; }
        closeDeviceAdd();
        applyDevice(id);
        hint(`已添加机型「${name}」 · 长按机型卡可删除`, 3800);
    }

    if (daSheet) {
        daSheet.addEventListener('click', (e) => {
            const t = e.target;
            if (t.closest('[data-device-add-close]') || t.id === 'daClose') closeDeviceAdd();
        });
        const pick = document.getElementById('daPickImg');
        if (pick) pick.addEventListener('click', pickBodyImage);
        const again = document.getElementById('daPickAgain');
        if (again) again.addEventListener('click', pickBodyImage);
        const undo = document.getElementById('daUndo');
        if (undo) undo.addEventListener('click', () => {
            if (!da.pts.length) return;
            da.pts.pop();
            daPaint();
            haptic(4);
        });
        if (daSaveBtn) daSaveBtn.addEventListener('click', saveDeviceFromSheet);
        if (daCanvas) {
            daCanvas.addEventListener('pointerdown', (e) => {
                if (!da.img || da.busy) return;
                e.preventDefault();
                const p = daPoint(e);
                const r = daCanvas.getBoundingClientRect();
                const cssScale = r.width / Math.max(1, daCanvas.width);
                const hit = 24 / (da.s * Math.max(.2, cssScale));
                const gi = da.pts.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) <= hit);
                if (gi >= 0) {
                    da.drag = gi;
                    try { daCanvas.setPointerCapture(e.pointerId); } catch (_) {}
                    return;
                }
                if (da.pts.length >= 3) return;
                const iw = da.img.naturalWidth || da.img.width;
                const ih = da.img.naturalHeight || da.img.height;
                if (p.x < 0 || p.y < 0 || p.x > iw || p.y > ih) return;
                da.pts.push(p);
                haptic(4);
                daPaint();
            });
            daCanvas.addEventListener('pointermove', (e) => {
                if (da.drag < 0 || !da.img) return;
                const p = daPoint(e);
                const iw = da.img.naturalWidth || da.img.width;
                const ih = da.img.naturalHeight || da.img.height;
                da.pts[da.drag] = {
                    x: Math.max(0, Math.min(iw, p.x)),
                    y: Math.max(0, Math.min(ih, p.y))
                };
                daPaint();
            });
            const endDrag = () => { da.drag = -1; };
            daCanvas.addEventListener('pointerup', endDrag);
            daCanvas.addEventListener('pointercancel', endDrag);
        }
        window.addEventListener('resize', () => { if (daIsOpen() && da.img) daFit(); });
    }
    // 测试与调试入口：只读状态，不改行为
    window.QF_DeviceAdd = {
        open: openDeviceAdd,
        close: closeDeviceAdd,
        isOpen: daIsOpen,
        state: () => ({
            hasImage: !!da.img, points: da.pts.length,
            saved: customDevices.map((d) => d.id)
        })
    };

    function editPage() {
        // 旧草稿/旧入口可能还留着 photo；统一并到基础页，避免出现空面板。
        if (!state.editSub || state.editSub === 'photo') state.editSub = 'border';
        const saveMode = state.editSub === 'style';
        const chips = EDIT_SUBS.map(([k, label]) =>
            `<button class="chip${state.editSub === k ? ' active' : ''}" data-edit-sub="${k}">${label}</button>`).join('')
            + (saveMode ? `<button class="chip active" data-edit-sub="border">完成 / 返回</button>` : '');
        if (!state.image) {
            const what = state.editSub === 'device' ? '再选一台机型' : '再选一个风格';
            return `<div class="chips edit-subs">${chips}</div><p class="panel-note">先导入一张照片，${what}</p>`;
        }
        // 元素坐标有两套口径，面板要各用各的：
        //   自由文字 → 逻辑显示空间（_logW/_logH，引擎按 textScl 放大后落到画布上）
        //   Logo/贴纸 → 画布像素（引擎原样绘制，拖动也是拿指针像素直接写）
        // 早先统一用 _canvasBaseW，大图上新建的文字/贴纸会落到画布外或者离框很远。
        const ts = textSpace();
        const info = {
            baseW: A._canvasBaseW || (state.image && state.image.el && state.image.el.naturalWidth) || 1000,
            baseH: A._canvasBaseH || (state.image && state.image.el && state.image.el.naturalHeight) || 1000,
            logW: ts.w,
            logH: ts.h,
            pxW: canvas.width || ts.w,
            pxH: canvas.height || ts.h
        };
        const panelHtml = (sub) => (window.QF_EditPanel && window.QF_EditPanel.html(sub, state.template, state.template.photoFrameStyle, info))
            || '<p class="panel-note">编辑面板尚未就绪</p>';
        // 照片方向不再单独占一个子页，收进「基础」底部，默认折叠；
        // 元素页额外挂「本机 Logo」池，批量导入后从这里取用。
        let body;
        if (state.editSub === 'device') {
            body = devicePanelHtml();
        } else if (state.editSub === 'border') {
            body = panelHtml('border') + `<details class="ctl-group" id="photoOrientGroup"><summary>照片方向</summary>${photoOrientHtml()}</details>`;
        } else if (state.editSub === 'element') {
            // 批量导入入口和本机 Logo 池放最上面：导入后就在同一屏里点缩略图。
            body = logoPoolHtml() + panelHtml('element');
        } else {
            body = panelHtml(state.editSub);
        }
        const insp = state.editSub === 'device' ? '' : layerInspectorBlock();
        return `${currentStrip()}
            <div class="chips edit-subs">${chips}</div>
            ${saveMode ? '<p class="ctl-sub">保存 / 分享当前风格 · 改完点「完成 / 返回」</p>' : ''}
            ${insp}
            ${body}`;
    }

    const PAGES = {
        style: stylePage,
        edit: editPage,
        puzzle: puzzlePage,
        grade: gradePage,
        crop: cropPage
    };

    function render(name) {
        if (state.editingText) closeTextEditor(true);
        // 切页签/切照片/撤销都会走到这里：裁剪取景框是临时的，先收掉再重画
        if (cropEdit) closeCropEdit(false);
        const oldTab = state.tab;
        if (panel && panel.scrollTop) state.panelScroll[oldTab] = panel.scrollTop;
        state.tab = name || state.tab;
        // 离开调色页就收起白平衡吸管，避免切回来时还停在「点一下取色」状态
        if (state.tab !== 'grade' && state.wbPick) state.wbPick = false;
        syncRulerContext();
        scheduleDraftSave();
        if (state.tab === 'puzzle') clampActiveSlot();
        // 切页签先把画布画回当前照片，否则从拼图切回风格/调色时会继续显示拼图，
        // 此时点「保存」导出的是上一页的拼图。
        if (state.tab !== 'puzzle' && state.image) renderPreview(true);
        // 切到拼图时全局照片条必须立刻收起（currentStrip 只在非拼图页调用）
        if (state.tab === 'puzzle') currentStrip();
        const keepScroll = state.panelScroll[state.tab] || 0;
        panel.innerHTML = (PAGES[state.tab] || PAGES.style)();
        panel.scrollTop = keepScroll;
        // 搜索词存在时重画面板（切 tab / 套风格 / 撤销）也要重新收起不匹配的卡，
        // 否则输入框还在显示关键词，墙上的卡却全回来了。
        if (state.tab === 'style') applyStyleQuery();
        document.querySelectorAll('#tabs .tab').forEach((b) => {
            b.classList.toggle('active', b.dataset.tab === state.tab);
        });
        panel.querySelectorAll('[data-zoom-preset]').forEach((b) => {
            b.addEventListener('click', (e) => {
                e.preventDefault(); e.stopPropagation();
                const p = (window.QF_PRESETS || [])[Number(b.dataset.zoomPreset)];
                if (!p) return;
                const key = favKey(p), name = p.templateName || p._fileName || '风格例图';
                const wall = wallOf(name);
                openCoverPreview(coverFor(key, wall && wall.cover ? wall.cover : ''), name);
            });
        });
        panel.querySelectorAll('[data-zoom-my]').forEach((b) => {
            b.addEventListener('click', (e) => {
                e.preventDefault(); e.stopPropagation();
                const s = myStyles[Number(b.dataset.zoomMy)];
                if (s) openCoverPreview(s.cover, s.name);
            });
        });
        panel.querySelectorAll('[data-detail-preset]').forEach((b) => {
            b.addEventListener('click', (e) => {
                e.preventDefault(); e.stopPropagation();
                openPresetDetail(Number(b.dataset.detailPreset));
            });
        });
        panel.querySelectorAll('[data-preset]').forEach((b) => {
            // 轻点套用；长按 650ms 打开封面管理（换自己的封面 / 恢复默认）
            const idx = Number(b.dataset.preset);
            let hold = 0, fired = false;
            b.addEventListener('pointerdown', () => {
                fired = false;
                clearTimeout(hold);
                hold = setTimeout(() => { fired = true; hold = 0; openCoverActions(idx); }, 650);
            });
            ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
                b.addEventListener(ev, () => clearTimeout(hold)));
            b.addEventListener('click', () => {
                clearTimeout(hold);
                if (fired) { fired = false; return; }
                applyPreset((window.QF_PRESETS || [])[idx]);
            });
        });
        const plainBtn = document.getElementById('btnPlainStyle');
        if (plainBtn) plainBtn.addEventListener('click', applyPlainStyle);
        panel.querySelectorAll('[data-img-op]').forEach((b) => {
            b.addEventListener('click', () => applyImageOp(b.dataset.imgOp));
        });
        const imgReset = document.getElementById('btnImgReset');
        if (imgReset) imgReset.addEventListener('click', resetImageOps);
        panel.querySelectorAll('[data-crop-ratio]').forEach((b) => {
            b.addEventListener('click', () => setCropRatio(b.dataset.cropRatio));
        });
        const saveStyleBtn = document.getElementById('btnSaveStyle');
        if (saveStyleBtn) saveStyleBtn.addEventListener('click', openSaveStyleModal);
        // 我的风格：轻点套用，长按 650ms 问一句再删（删样式比删调色贵，给一次确认）
        panel.querySelectorAll('[data-my-style]').forEach((b) => {
            const idx = Number(b.dataset.myStyle);
            let hold = 0, fired = false;
            b.addEventListener('pointerdown', () => {
                fired = false;
                clearTimeout(hold);
                hold = setTimeout(() => { fired = true; hold = 0; openMyStyleActions(idx); }, 650);
            });
            ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
                b.addEventListener(ev, () => clearTimeout(hold)));
            b.addEventListener('click', () => {
                clearTimeout(hold);
                if (fired) { fired = false; return; }
                applyMyStyle(idx);
            });
        });
        panel.querySelectorAll('[data-topic]').forEach((b) => {
            b.addEventListener('click', () => {
                // 一排分类：选专题就清掉标签，避免两套筛选叠加出 0 结果
                state.topic = b.dataset.topic;
                state.filter = '全部';
                render('style');
            });
        });
        panel.querySelectorAll('[data-tag]').forEach((b) => {
            b.addEventListener('click', () => {
                state.filter = b.dataset.tag;
                state.topic = '全部';
                render('style');
            });
        });
        const qEl = document.getElementById('styleQuery');
        if (qEl) {
            const onQuery = () => { state.query = qEl.value; applyStyleQuery(); };
            qEl.addEventListener('input', onQuery);
            qEl.addEventListener('search', onQuery);
        }
        panel.querySelectorAll('[data-fav-toggle]').forEach((b) => {
            b.addEventListener('click', () => { state.favOnly = !state.favOnly; render('style'); });
        });
        panel.querySelectorAll('[data-fav]').forEach((b) => {
            b.addEventListener('click', () => {
                const k = b.dataset.fav;
                if (!k) return;
                if (favSet.has(k)) favSet.delete(k); else favSet.add(k);
                saveFavs();
                const on = favSet.has(k);
                b.classList.toggle('on', on);
                b.setAttribute('aria-label', on ? '取消收藏' : '收藏');
                const chip = panel.querySelector('[data-fav-toggle]');
                if (chip) {
                    chip.textContent = `★ ${favSet.size}`;
                    chip.classList.toggle('on', state.favOnly);
                }
                // 「只看收藏」里取消收藏，卡片要立刻退场
                if (state.favOnly) render('style');
            });
        });
        panel.querySelectorAll('[data-del-photo]').forEach((b) => {
            b.addEventListener('click', () => removePhoto(Number(b.dataset.delPhoto)));
        });
        const addPhotos = document.getElementById('btnAddPhotos');
        if (addPhotos) addPhotos.addEventListener('click', () => {
            if (state.exporting) return;
            importPhotos();
        });
        panel.querySelectorAll('[data-edit-sub]').forEach((b) => {
            b.addEventListener('click', () => { state.editSub = b.dataset.editSub; render('edit'); });
        });
        // 机型卡片：卡片直接套用；顶部控制条换版式 / 排版 / 文案行。
        const deviceQuery = document.getElementById('deviceQuery');
        if (deviceQuery) {
            deviceQuery.addEventListener('input', () => {
                state.deviceQuery = deviceQuery.value;
                filterDeviceCards();
            });
        }
        panel.querySelectorAll('[data-device-brand]').forEach((b) => {
            b.addEventListener('click', () => {
                state.deviceBrand = b.dataset.deviceBrand;
                filterDeviceCards();
            });
        });
        panel.querySelectorAll('[data-device]:not([data-device-layout]):not([data-device-stack]):not([data-device-row])').forEach((b) => {
            const id = b.dataset.device;
            const mine = b.dataset.custom === '1';
            let fired = false;
            let hold = 0;
            let sx = 0, sy = 0;
            if (mine) {
                b.addEventListener('pointerdown', (e) => {
                    if (e.button && e.button !== 0) return;
                    fired = false;
                    sx = e.clientX; sy = e.clientY;
                    clearTimeout(hold);
                    hold = setTimeout(() => {
                        fired = true;
                        hold = 0;
                        armCustomDeviceDelete(id);
                    }, 650);
                });
                // 手指在卡片上滑动是在滚面板，不能当成「按住不松」把删除上膛
                b.addEventListener('pointermove', (e) => {
                    if (!hold) return;
                    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) {
                        clearTimeout(hold);
                        hold = 0;
                    }
                });
                ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
                    b.addEventListener(ev, () => { clearTimeout(hold); hold = 0; }));
            }
            b.addEventListener('click', (e) => {
                clearTimeout(hold);
                if (fired) { fired = false; e.preventDefault(); return; }
                // 长按上膛后再点这张卡 = 确认删除，不会顺手套用
                if (mine && state.deviceDel === id) {
                    disarmCustomDeviceDelete();
                    deleteCustomDevice(id);
                    return;
                }
                if (state.deviceDel) disarmCustomDeviceDelete();
                applyDevice(id);
            });
        });
        panel.querySelectorAll('[data-device-layout]').forEach((b) => {
            b.addEventListener('click', () => {
                if (b.disabled) return;
                const d = currentDevice();
                if (d) applyDevice(d.id, b.dataset.deviceLayout);
            });
        });
        panel.querySelectorAll('[data-device-stack]').forEach((b) => {
            b.addEventListener('click', () => {
                if (b.disabled) return;
                const d = currentDevice();
                if (d) applyDevice(d.id, 'stack', { style: b.dataset.deviceStack });
            });
        });
        panel.querySelectorAll('[data-device-row]').forEach((b) => {
            b.addEventListener('click', () => {
                const d = currentDevice();
                const L = window.QfsDeviceLayouts;
                if (!d || !L || !Array.isArray(L.ROW_KEYS)) return;
                const layout = deviceLayoutOf(state.template);
                const style = deviceStackStyleOf(state.template);
                const now = deviceRowsOf(state.template, layout, style);
                const key = b.dataset.deviceRow;
                const next = now.indexOf(key) >= 0 ? now.filter((k) => k !== key) : now.concat([key]);
                state.template.device = Object.assign({}, state.template.device || {}, {
                    rows: L.ROW_KEYS.filter((k) => next.indexOf(k) >= 0)
                });
                applyDevice(d.id, layout, { style });
            });
        });
        const devAdd = document.getElementById('btnDeviceAdd');
        if (devAdd) devAdd.addEventListener('click', openDeviceAdd);
        const devAuto = document.getElementById('btnDeviceAuto');
        if (devAuto) {
            devAuto.addEventListener('click', () => {
                if (!state.image) { hint('先导入一张照片'); return; }
                const S = window.QfsDeviceSchema;
                const hit = (S && typeof S.matchDeviceByExif === 'function')
                    ? S.matchDeviceByExif(deviceList(), state.image.exif || {}) : null;
                if (!hit) { hint('这张照片没带机型信息，或机型库没有对应型号；手动选一台吧'); return; }
                if (hit.ambiguous) { hint('照片信息对上多台机型，请手动选一台'); return; }
                applyDevice(hit.id, state.deviceLayout);
            });
        }
        const devClear = document.getElementById('btnDeviceClear');
        if (devClear) devClear.addEventListener('click', clearDevice);
        const devBgOn = document.getElementById('btnDeviceBgOn');
        if (devBgOn) devBgOn.addEventListener('click', () => {
            if (!state.template) return;
            const t = state.template;
            const classic = deviceLayoutOf(t) === 'classic';
            const paperOn = !!String(t.canvasColor || '').trim()
                || !!(t.canvasBg && (t.canvasBg.mode === 'texture' || t.canvasBg.mode === 'image'));
            const curOn = (classic ? t.deviceBgOn === true : t.deviceBgOn !== false) && !paperOn;
            const want = !curOn;
            if (want) {
                // 有背景模糊时纸面失效：清掉底纸；有纸面时背景模糊失效：开关显示关闭
                t.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
                t.canvasColor = '';
                const S = window.QfsDeviceSchema;
                if (S && typeof S.migrateDeviceBgBlur === 'function') S.migrateDeviceBgBlur(t);
            }
            t.deviceBgOn = want;
            scheduleDraftSave();
            render('edit');
        });
        const devBgBlur = document.getElementById('deviceBgBlur');
        if (devBgBlur) devBgBlur.addEventListener('input', () => {
            const n = Number(devBgBlur.value);
            if (!isFinite(n) || !state.template) return;
            const classic = deviceLayoutOf(state.template) === 'classic';
            if (!classic && !deviceBgPhotoLayer(state.template)) return;
            const v = Math.max(0, Math.min(100, Math.round(n / 5) * 5));
            const S = window.QfsDeviceSchema;
            state.template.deviceBgOn = true;
            // 拖滑块自动开启背景模糊，同时清掉会让其失效的画布底纸
            state.template.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
            state.template.canvasColor = '';
            if (S && typeof S.setDeviceBgBlur === 'function') S.setDeviceBgBlur(state.template, v);
            else {
                state.template.deviceBgBlur = v;
                state.template.deviceBgBlurV = 2;
            }
            const tg = document.getElementById('btnDeviceBgOn');
            if (tg) { tg.textContent = '已开启'; tg.classList.add('active'); tg.setAttribute('aria-pressed', 'true'); }
            const out = document.getElementById('outDeviceBgBlur');
            if (out) out.textContent = v + '%';
            renderPreviewSoon();
            scheduleDraftSave();
        });
        const devBgBright = document.getElementById('deviceBgBright');
        if (devBgBright) devBgBright.addEventListener('input', () => {
            const n = Number(devBgBright.value);
            if (!isFinite(n) || !state.template) return;
            const classic = deviceLayoutOf(state.template) === 'classic';
            if (!classic && !deviceBgPhotoLayer(state.template)) return;
            const v = Math.max(0, Math.min(200, Math.round(n / 5) * 5));
            const S = window.QfsDeviceSchema;
            state.template.deviceBgOn = true;
            state.template.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
            state.template.canvasColor = '';
            if (S && typeof S.setDeviceBgBright === 'function') S.setDeviceBgBright(state.template, v);
            else state.template.deviceBgBright = v;
            const tg = document.getElementById('btnDeviceBgOn');
            if (tg) { tg.textContent = '已开启'; tg.classList.add('active'); tg.setAttribute('aria-pressed', 'true'); }
            const out = document.getElementById('outDeviceBgBright');
            if (out) out.textContent = v + '%';
            renderPreviewSoon();
            scheduleDraftSave();
        });
        // 本机 Logo 池：批量导入只入池；点缩略图加到画面，长按删除。
        const batchLogoBtn = document.getElementById('btnBatchLogo');
        if (batchLogoBtn) batchLogoBtn.addEventListener('click', importLogoBatch);
        const zipLogoBtn = document.getElementById('btnZipLogo');
        if (zipLogoBtn) zipLogoBtn.addEventListener('click', importLogoZip);
        panel.querySelectorAll('[data-pool-logo]').forEach((b) => {
            let hold = 0, fired = false;
            b.addEventListener('pointerdown', () => {
                fired = false;
                hold = setTimeout(() => { fired = true; hold = 0; deletePoolLogo(Number(b.dataset.poolLogo)); }, 650);
            });
            ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
                b.addEventListener(ev, () => clearTimeout(hold)));
            b.addEventListener('click', (e) => {
                clearTimeout(hold);
                if (fired) { fired = false; e.preventDefault(); return; }
                addPoolLogo(Number(b.dataset.poolLogo));
            });
        });
        bindLayerInspector();
        renderLayerDrawer();
        updateLayerFab();
        if (state.tab === 'edit' && window.QF_EditPanel) {
            window.QF_EditPanel.bind(panel, () => { syncSignaturePref(); updateExifBadge(); renderPreviewSoon(); },
                () => { render('edit'); renderPreviewSoon(); },
                () => { state.preset = null; A.template = state.template; },
                () => { importLogoImage(); });
        }
        panel.querySelectorAll('[data-layout]').forEach((b) => {
            b.addEventListener('click', () => setLayout(b.dataset.layout));
        });
        panel.querySelectorAll('[data-slot]').forEach((b) => {
            b.addEventListener('click', () => { state.activeSlot = Number(b.dataset.slot); render('puzzle'); });
        });
        panel.querySelectorAll('[data-photo]').forEach((b) => {
            b.addEventListener('click', () => assignSlot(state.activeSlot, Number(b.dataset.photo)));
        });
        panel.querySelectorAll('[data-current]').forEach((b) => {
            b.addEventListener('click', () => selectCurrent(Number(b.dataset.current)));
        });
        const rot = document.getElementById('btnRotateSlot');
        if (rot) rot.addEventListener('click', () => {
            const sc = state.puzzle.slots[state.activeSlot];
            if (!sc) { hint('先选一个已放照片的格子'); return; }
            pushUndo();
            // 引擎里 rotate 是「90° 的倍数」(0..3)，不是角度值。
            sc.rotate = ((Number(sc.rotate) || 0) + 1) % 4;
            renderPreview();
            hint(`第 ${state.activeSlot + 1} 格旋转 ${sc.rotate * 90}°`);
        });
        const clr = document.getElementById('btnClearSlot');
        if (clr) clr.addEventListener('click', () => {
            if (!state.puzzle.slots[state.activeSlot]) { hint('这个格子本来就是空的'); return; }
            pushUndo();
            delete state.puzzle.slots[state.activeSlot];
            render('puzzle');
        });
        const fill = document.getElementById('btnFillAll');
        if (fill) fill.addEventListener('click', fillAll);
        const wallReflow = document.getElementById('btnWallReflow');
        if (wallReflow) wallReflow.addEventListener('click', reflowWall);
        const wallYear = document.getElementById('wallYear');
        if (wallYear) wallYear.addEventListener('input', () => {
            if (!state.puzzle.flowYear) state.puzzle.flowYear = defaultFlowYear();
            const digits = wallYear.value.replace(/\D/g, '').slice(0, 4).padStart(4, '0');
            state.puzzle.flowYear.text = digits || '2026';
            rebuildFlowRects();
            renderPreviewSoon();
        });
        const wallSize = document.getElementById('wallSize');
        if (wallSize) wallSize.addEventListener('input', () => {
            if (!state.puzzle.flowYear) state.puzzle.flowYear = defaultFlowYear();
            const pct = Math.max(50, Math.min(100, Number(wallSize.value) || 90));
            state.puzzle.flowYear.width = pct / 100;
            rebuildFlowRects();
            const out = document.getElementById('outWallSize');
            if (out) out.textContent = pct + '%';
            renderPreviewSoon();
        });
        const wallCount = document.getElementById('wallCount');
        if (wallCount) wallCount.addEventListener('change', () => {
            state.puzzle.flowCount = Math.max(20, Math.min(120, Number(wallCount.value) || 72));
            const out = document.getElementById('outWallCount');
            if (out) out.textContent = String(state.puzzle.flowCount);
            reflowWall();
        });
        const wallCols = document.getElementById('wallCols');
        if (wallCols) wallCols.addEventListener('change', () => {
            state.puzzle.flowCols = Math.max(4, Math.min(12, Number(wallCols.value) || 10));
            const out = document.getElementById('outWallCols');
            if (out) out.textContent = String(state.puzzle.flowCols);
            reflowWall();
        });
        // 单格缩放/位移：只写当前选中格，不改别的格子
        [['slotZoom', 'zoom'], ['slotOffX', 'offsetX'], ['slotOffY', 'offsetY']].forEach(([id, key]) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('input', () => {
                const sc = state.puzzle.slots[state.activeSlot]
                    || (state.puzzle.slots[state.activeSlot] = {});
                sc[key] = Number(el.value) || 0;
                paintSlotControls();
                renderPreviewSoon();
            });
        });
        paintSlotControls();
        panel.querySelectorAll('[data-puzzle-opt]').forEach((el) => {
            const ev = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
            el.addEventListener(ev, () => {
                const k = el.dataset.puzzleOpt;
                if (k === 'gap') {
                    state.puzzle.gap = Number(el.value) || 0;
                    const out = panel.querySelector('.ctl-row input[data-puzzle-opt="gap"] + output');
                    if (out) out.textContent = String(state.puzzle.gap);
                } else if (k === 'bgMode') state.puzzle.bgMode = el.checked ? 1 : 0;
                else if (k === 'canvasRatio') state.puzzle.canvasRatio = el.value;
                else if (k === 'borderColor') state.puzzle.borderColor = el.value.replace('#', '');
                renderPreviewSoon();
            });
        });

        panel.querySelectorAll('[data-grade]').forEach((b) => {
            b.addEventListener('input', () => {
                const key = b.dataset.grade, v = Number(b.value);
                if (typeof A.setGrade === 'function') A.setGrade({ [key]: v });
                else if (state.image) {
                    state.image.grade = state.image.grade || {};
                    state.image.grade[key] = v;
                }
                const out = panel.querySelector(`[data-out="${key}"]`);
                if (out) out.textContent = String(v);
                renderPreviewSoon();
            });
        });
        // 细节/锐化：normalizeGrade 会把全 0 的 det 收成 null，所以每次都从
        // 当前 grade 复制一份完整字段再写回，避免半径/细节掉回默认值。
        panel.querySelectorAll('[data-det]').forEach((b) => {
            b.addEventListener('input', () => {
                const k = b.dataset.det, v = Number(b.value);
                const det = Object.assign(defaultDet(),
                    (state.image && state.image.grade && state.image.grade.det) || {});
                det[k] = v;
                if (typeof A.setGrade === 'function') A.setGrade({ det });
                else if (state.image) {
                    state.image.grade = state.image.grade || {};
                    state.image.grade.det = det;
                }
                const out = panel.querySelector(`[data-out="det-${k}"]`);
                if (out) out.textContent = b.value;
                renderPreviewSoon();
            });
        });
        const dreset = document.getElementById('btnDetReset');
        if (dreset) dreset.addEventListener('click', () => {
            if (typeof A.setGrade !== 'function') { hint('调色模块未就绪'); return; }
            A.setGrade({ det: defaultDet() });
            hint('已重置细节与锐化');
            render('grade');
        });
        const saveG = document.getElementById('btnSaveGrade');
        if (saveG) saveG.addEventListener('click', saveGradePreset);
        // 预调：轻点套用，长按 650ms 删除（删除前不弹窗，靠 toast 告知）
        panel.querySelectorAll('[data-grade-preset]').forEach((b) => {
            const idx = Number(b.dataset.gradePreset);
            let hold = 0, fired = false;
            b.addEventListener('pointerdown', () => {
                fired = false;
                clearTimeout(hold);
                hold = setTimeout(() => { fired = true; hold = 0; removeGradePreset(idx); }, 650);
            });
            ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
                b.addEventListener(ev, () => clearTimeout(hold)));
            b.addEventListener('click', () => {
                clearTimeout(hold);
                if (fired) { fired = false; return; }
                applyGradePreset(idx);
            });
        });
        const gauto = document.getElementById('btnGradeAuto');
        if (gauto) gauto.addEventListener('click', () => {
            if (typeof A.autoGrade !== 'function') { hint('自动调色模块未就绪'); return; }
            if (A.autoGrade() !== false) {
                hint('已按直方图自动调色（可撤销）');
                renderPreviewSoon();
                render('grade');
            }
        });
        const grand = document.getElementById('btnGradeRandom');
        if (grand) grand.addEventListener('click', randomRecipe);
        const wbBtn = document.getElementById('btnWbPick');
        if (wbBtn) wbBtn.addEventListener('click', () => setWbPick(!state.wbPick));
        const clipBtn = document.getElementById('btnClipWarn');
        if (clipBtn) clipBtn.addEventListener('click', toggleClipWarn);
        const gcopy = document.getElementById('btnGradeCopy');
        if (gcopy) gcopy.addEventListener('click', copyGradeSettings);
        const gpaste = document.getElementById('btnGradePaste');
        if (gpaste) gpaste.addEventListener('click', pasteGradeSettings);
        const gall = document.getElementById('btnGradeApplyAll');
        if (gall) gall.addEventListener('click', applyGradeToAllPhotos);
        const gxmp = document.getElementById('btnGradeImportXmp');
        if (gxmp) gxmp.addEventListener('click', importXmpMobile);
        if (state.tab === 'grade') bindColorSchemePanel(panel);
        if (state.tab === 'grade' && window.QF_GradeExtra) {
            window.QF_GradeExtra.bind(panel, (patch) => {
                if (typeof A.setGrade === 'function') A.setGrade(patch);
                else if (state.image) {
                    state.image.grade = Object.assign({}, state.image.grade, patch);
                }
                renderPreviewSoon();
            }, () => (state.image && state.image.grade) || {});
        }
        if (state.tab === 'grade' && window.QF_GradeMix) {
            window.QF_GradeMix.bind(panel, (patch) => {
                if (typeof A.setGrade === 'function') A.setGrade(patch, { global: true });
                else if (state.image) {
                    state.image.grade = Object.assign({}, state.image.grade, patch);
                }
                renderPreviewSoon();
            }, () => (state.image && state.image.grade) || {});
        }
        if (state.tab === 'grade' && window.QF_GradeMask) {
            window.QF_GradeMask.bind(panel, (patch) => {
                if (typeof A.setGrade === 'function') A.setGrade(patch, { global: true });
                else if (state.image) {
                    state.image.grade = Object.assign({}, state.image.grade, patch);
                }
                renderPreviewSoon();
            }, () => (state.image && state.image.grade) || {}, {
                canvas, overlay: document.getElementById('maskOverlay'), hint, app: A
            });
        }
        if (state.tab === 'grade' && window.QF_EditPanel) {
            window.QF_EditPanel.bindFx(panel, () => renderPreviewSoon(), () => render('grade'), state.template);
        }
        const greset = document.getElementById('btnGradeReset');
        if (greset) greset.addEventListener('click', () => {
            if (typeof A.resetGrade !== 'function') { hint('重置调色模块未就绪'); return; }
            A.resetGrade();
            hint('已重置调色');
            render('grade');
        });
        if (state.tab === 'grade' && window.QfsHistogram && state.image) {
            setTimeout(() => { try { window.QfsHistogram.refresh(state.image); } catch (_) {} }, 30);
        }
        panel.querySelectorAll('[data-grid]').forEach((b) => {
            b.addEventListener('click', () => {
                const [r, c] = b.dataset.grid.split('x').map(Number);
                state.crop.rows = r; state.crop.cols = c;
                state.crop.picked = new Set();
                state.crop.blocks = [];
                state.crop.touched = false;
                const ic = document.getElementById('inpGridCols');
                const ir = document.getElementById('inpGridRows');
                if (ic) ic.value = String(c);
                if (ir) ir.value = String(r);
                render('crop');
            });
        });
        ['cropRows', 'cropCols', 'cropPad', 'cropOffX', 'cropOffY'].forEach((id) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('change', () => {
                const key = id === 'cropRows' ? 'rows' : id === 'cropCols' ? 'cols'
                    : id === 'cropPad' ? 'pad' : id === 'cropOffX' ? 'offX' : 'offY';
                let v = Number(el.value) || 0;
                if (key === 'rows' || key === 'cols') v = Math.max(1, Math.min(12, v));
                if (key === 'offX' || key === 'offY') v = Math.max(-40, Math.min(40, v));
                state.crop[key] = v;
                state.crop.picked = new Set();
                state.crop.touched = false;
                render('crop');
            });
        });
        panel.querySelectorAll('[data-zoom-block]').forEach((b) => {
            b.addEventListener('click', (e) => {
                // 按钮在 label 里，必须拦住默认行为，否则会顺手切换勾选框
                e.preventDefault(); e.stopPropagation();
                openCropPreview(Number(b.dataset.zoomBlock));
            });
        });
        panel.querySelectorAll('[data-block]').forEach((b) => {
            b.addEventListener('change', () => {
                const i = Number(b.dataset.block);
                state.crop.touched = true;
                if (b.checked) state.crop.picked.add(i); else state.crop.picked.delete(i);
                const note = panel.querySelector('.panel-note');
                if (note) note.textContent = `已勾选 ${state.crop.picked.size}/${state.crop.blocks.length} 块 · 点右上角「导出块」逐块保存/分享`;
                stageBar(`切图 · ${state.crop.rows}×${state.crop.cols}`,
                    `${state.crop.picked.size}/${state.crop.blocks.length} 块`);
            });
        });

        const pick = document.getElementById('btnPick');
        pick.textContent = '＋';
        const pickLabel = state.tab === 'puzzle' ? '加照片' : '导入照片';
        pick.setAttribute('aria-label', pickLabel);
        pick.title = pickLabel;
        const ex = document.getElementById('btnExport');
        ex.textContent = state.tab === 'crop' ? '导出块'
            : (state.tab === 'puzzle' ? '存拼图' : '导出');
        ex.setAttribute('aria-label', state.tab === 'crop' ? '导出选中块'
            : (state.tab === 'puzzle' ? '保存拼图' : '保存或分享'));
        updateEmpty();
        if (state.tab === 'puzzle') {
            stageBar('拼图 · ' + puzzleLabel(state.puzzle.layout),
                state.images.length ? `${PUZZLE_N[state.puzzle.layout] || 1} 格 · ${state.images.length} 张照片` : '未导入照片');
            if (state.images.length) renderPreview();
        } else if (state.tab === 'crop') {
            stageBar(`切图 · ${state.crop.rows}×${state.crop.cols}`,
                state.image ? `${state.crop.picked.size}/${state.crop.blocks.length} 块` : '未导入照片');
        } else if (state.tab === 'edit') {
            // 子页名由面板里的胶囊高亮表达，顶栏再写一遍只是噪音
            stageBar(state.image ? (state.preset ? presetLabel() : state.image.name) : '编辑',
                state.image ? `${dimsOf(state.image)} · ${state.images.length} 张` : '未导入照片');
        } else if (state.tab === 'grade') {
            stageBar(state.image ? (state.preset ? presetLabel() : state.image.name) : '调色',
                state.image ? dimsOf(state.image) : '未导入照片');
        } else {
            // 面板标题已经是「选一个风格」，顶栏说清「现在套的是什么」就够了
            stageBar(state.preset ? presetLabel() : '原图',
                state.image ? `${dimsOf(state.image)} · ${state.images.length} 张` : '未导入照片');
        }
    }

    // 顶栏导出常驻：切页签只换面板，不换导出按钮的位置
    document.getElementById('btnPick').addEventListener('click', () => {
        if (state.exporting) return;
        importPhotos();
    });
    // 轻点 = 按上次的设置直接导出；长按 = 打开选项（长边/格式/画质）
    const exportBtn = document.getElementById('btnExport');
    let exportHoldTimer = 0;
    let exportHeld = false;
    exportBtn.addEventListener('pointerdown', (e) => {
        if (e.button != null && e.button !== 0) return;
        // 导出/导入中不挂长按：这时候点它是「取消批量」，不该再弹设置面板
        if (state.exporting || state.importing) return;
        exportHeld = false;
        clearTimeout(exportHoldTimer);
        exportHoldTimer = setTimeout(() => { exportHeld = true; openExportSheet(); }, 450);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) =>
        exportBtn.addEventListener(ev, () => clearTimeout(exportHoldTimer)));
    exportBtn.addEventListener('click', () => {
        clearTimeout(exportHoldTimer);
        if (exportHeld) { exportHeld = false; return; }
        if (state.importing) { hint('正在导入照片，稍等一下再导出'); return; }
        // 批量导出跑到一半时，再点一次导出 = 停在第 n 张
        if (state.exporting) {
            if (state.batchRunning) {
                state.batchCancel = true;
                hint('已取消导出，正在收尾…', 8000);
            }
            return;
        }
        // 短按「导出」= 直接存相册（用户点导出就是想要成品进相册）。
        // 长按 620ms 才进设置面板，那里可以改尺寸/格式或选「系统分享」。
        pendingAlbumSave = true;
        if (state.tab === 'crop') exportGrid();
        else if (exportOpts.scope === 'all' && state.tab !== 'puzzle' && state.images.length > 1) exportBatch();
        else exportCurrent();
    });

    document.getElementById('tabs').addEventListener('click', (e) => {
        // 导出/切图途中切工具会把画布重画回预览，正在编码的那一帧就废了
        if (state.exporting) return;
        const tab = e.target.closest('.tab');
        if (!tab || !tab.dataset.tab) return;
        if (state.page !== 'edit') showPage('edit');
        // 面板被下滑收起后，用户又去点工具页签，说明要用控件了，自动展开
        if (document.getElementById('pageEdit').classList.contains('panel-hidden')) {
            document.getElementById('pageEdit').classList.remove('panel-hidden');
            if (panel.style.height) panel.style.height = '';
        }
        render(tab.dataset.tab);
        // 拼图/切图不是单张成片对比，覆盖层留着会挡住画布且没有意义
        if (tab.dataset.tab === 'puzzle' || tab.dataset.tab === 'crop') closeSplitCompare();
    });

    /* ── 草稿：编辑状态存本机，照片本体由原生沙盒文件恢复。
          不存画布本身（太大且解码结果不可序列化），只存模板 / 调色 / 方向序列 /
          拼图槽位和每张照片的沙盒文件名。 ── */
    const DRAFT_KEY = 'qfm_draft';
    let draftTimer = 0;
    function scheduleDraftSave() {
        if (state.restoring || draftTimer) return;
        draftTimer = setTimeout(() => { draftTimer = 0; saveDraft(); }, 700);
    }
    function saveDraft() {
        if (state.restoring) return;
        if (!state.image || !state.images.length) { Store.remove(DRAFT_KEY); return; }
        try {
            Store.set(DRAFT_KEY, JSON.stringify({
                v: 1,
                photos: state.images.map((im) => ({
                    name: im.name, stored: (im.file && im.file.__qfsStored) || '',
                    isRaw: !!im.isRaw, ops: im.ops || [], grade: im.grade || null,
                    cropRatio: im.cropRatio || '', view: im._view || null
                })),
                current: Math.max(0, state.images.indexOf(state.image)),
                template: state.template,
                presetFile: state.preset && state.preset._fileName,
                puzzle: state.puzzle,
                crop: {
                    rows: state.crop.rows, cols: state.crop.cols, pad: state.crop.pad,
                    offX: state.crop.offX, offY: state.crop.offY,
                    picked: Array.from(state.crop.picked)
                },
                tab: state.tab, editSub: state.editSub
            }));
        } catch (e) { console.warn('[mobile] 草稿保存失败', e); }
    }
    async function restoreDraft() {
        if (state.images.length || typeof window.qfsNative.restoreStashedFiles !== 'function') return;
        const raw = Store.get(DRAFT_KEY, '');
        if (!raw) return;
        let d;
        try { d = JSON.parse(raw); } catch (_) { return; }
        if (!d || d.v !== 1 || !Array.isArray(d.photos) || !d.photos.length) return;
        state.restoring = true;
        try {
            const files = await window.qfsNative.restoreStashedFiles();
            if (!files.length) return;
            const byName = new Map(files.map((f) => [f.__qfsStored || f.name, f]));
            const imgs = [];
            // 草稿里可能存着旧版本更多的照片；只按硬上限截断，不按当前机型降档，
            // 避免 4GB 机型打开 8GB 机型存的草稿时丢照片。
            for (const p of d.photos.slice(0, 24)) {
                const f = byName.get(p.stored);
                if (!f) continue;
                let im = null;
                try {
                    if (p.isRaw && typeof window.qfRawDecode === 'function') {
                        im = await window.qfRawDecode(f);
                    } else {
                        const dec = await window.qfsNative.decodeStill(f);
                        im = {
                            el: dec.el, name: f.name, w: dec.el.width, h: dec.el.height,
                            srcW: dec.srcW, srcH: dec.srcH, heic: dec.heic,
                            exif: dec.exif || {}, grade: null, file: f
                        };
                    }
                } catch (_) { continue; }
                im.name = p.name || f.name;
                im.file = f;
                im.ops = p.ops || [];
                im.cropRatio = p.cropRatio || '';
                if (p.grade) im.grade = p.grade;
                if (p.view) im._view = p.view;
                ensureImgBase(im);
                rebuildImageCanvas(im);
                imgs.push(im);
            }
            if (!imgs.length) return;
            imgs.forEach((im) => { im.__qfsId = 'im' + (++photoSeq); });
            state.images = imgs;
            state.image = imgs[Math.min(Math.max(0, Number(d.current) || 0), imgs.length - 1)];
            restoreView(state.image);
            Object.assign(A, { image: state.image, images: state.images });
            if (d.template) {
                state.template = d.template;
                normalizeDeviceBgFit(state.template);
                A.template = state.template;
            }
            state.preset = (d.presetFile && (window.QF_PRESETS || []).find((p) => p._fileName === d.presetFile)) || null;
            if (d.puzzle) state.puzzle = Object.assign(state.puzzle, d.puzzle);
            if (d.crop) {
                state.crop.rows = Math.max(1, Number(d.crop.rows) || 3);
                state.crop.cols = Math.max(1, Number(d.crop.cols) || 3);
                state.crop.pad = Number(d.crop.pad) || 0;
                state.crop.offX = Number(d.crop.offX) || 0;
                state.crop.offY = Number(d.crop.offY) || 0;
                state.crop.picked = new Set(Array.isArray(d.crop.picked) ? d.crop.picked : []);
                state.crop.blocks = [];
                state.crop.touched = false;
            }
            state.tab = d.tab || 'style';
            state.editSub = (d.editSub === 'text' || d.editSub === 'element' || d.editSub === 'style')
                ? d.editSub : 'border';
            scalePresetFonts(state.template, state.image);
            updateEmpty();
            render(state.tab);
            hint('已恢复上次编辑');
        } catch (e) { console.warn('[mobile] 草稿恢复失败', e); }
        finally { state.restoring = false; }
    }

    /* ══ 页面路由：首页 / 编辑 / 我的 ═══════════════════════════════
       首页负责「发现」，编辑页负责「调整」，我的负责「资产与设置」。
       三页共用一条顶栏和一粒胶囊导航，画布只存在于编辑页。 */
    const appEl = document.getElementById('app');
    const pageHome = document.getElementById('pageHome');
    const pageEdit = document.getElementById('pageEdit');
    const pageDesign = document.getElementById('pageDesign');
    const pageMine = document.getElementById('pageMine');
    let homePrevPage = 'home';

    function setHeader(title, meta) {
        const n = document.getElementById('hdrName');
        const m = document.getElementById('hdrMeta');
        if (n) n.textContent = title || '';
        if (m) m.textContent = meta || '';
        const img = document.getElementById('hdrThumbImg');
        if (img) {
            const src = state.image ? thumbOf(state.image, 0.5) : '';
            if (src) img.src = src; else img.removeAttribute('src');
        }
    }
    function showPage(page) {
        if (['home', 'design', 'edit', 'mine'].indexOf(page) < 0) page = 'home';
        if (page !== 'edit') closeSplitCompare();
        if (page !== 'home' && state.page !== page) homePrevPage = state.page || 'home';
        // 离开编辑页要把画布从「只画照片」的取景态还原，否则首页封面会抓到无边框原图
        if (page !== 'edit' && cropEdit) closeCropEdit(true);
        state.page = page;
        appEl.dataset.page = page;
        syncRulerContext();
        if (page !== 'edit') closeLayerDrawer();
        updateLayerFab();
        pageHome.hidden = page !== 'home';
        pageEdit.hidden = page !== 'edit';
        if (pageDesign) pageDesign.hidden = page !== 'design';
        pageMine.hidden = page !== 'mine';
        document.querySelectorAll('#tabbar .nav-item').forEach((b) => {
            b.classList.toggle('active', b.dataset.page === page);
        });
        if (page === 'home') {
            setHeader('清框影', '为摄影爱好者提供最好的边框');
            renderHome();
            return;
        }
        if (page === 'design') {
            setHeader('设计室', '我的模板 · 只存本机');
            renderDesign();
            return;
        }
        if (page === 'mine') {
            setHeader('我的', '本地处理 · 无账号');
            refreshMine();
            return;
        }
        // 编辑页：重画一次画布，并把顶栏切回「风格名 + 尺寸」
        currentStrip();
        renderPreview(true);
        const styleName = (state.template && state.template.templateName) || '';
        stageBar(state.image ? (styleName || state.image.name) : '未选择风格',
            state.image ? `${dimsOf(state.image)} · ${state.images.length} 张照片` : '先导入一张照片');
        updateUndoUI();
        renderLayerDrawer();
    }

    /* ── 首页：一条纵向信息流，每段是一排横滑卡 ─────────────────── */
    function coverOf(im, edge) {
        if (!im || !im.el) return '';
        const key = '_cover' + edge;
        if (im[key]) return im[key];
        try {
            const iw = im.el.naturalWidth || im.el.width || 0;
            const ih = im.el.naturalHeight || im.el.height || 0;
            if (!iw || !ih) return '';
            const k = Math.min(1, edge / Math.max(iw, ih));
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(iw * k));
            c.height = Math.max(1, Math.round(ih * k));
            c.getContext('2d').drawImage(im.el, 0, 0, c.width, c.height);
            im[key] = c.toDataURL('image/jpeg', 0.72);
            return im[key];
        } catch (_) { return ''; }
    }
    // 首页大图直接用画布上的「成品帧」：用户看到的就是刚才那张带边框的照片，
    // 而不是原始底图 —— 比再开一条离屏渲染便宜，也更符合「继续编辑」的语义。
    function styledCover() {
        try {
            if (!canvas || !canvas.width || !state.image) return '';
            const k = Math.min(1, 720 / Math.max(canvas.width, canvas.height));
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(canvas.width * k));
            c.height = Math.max(1, Math.round(canvas.height * k));
            c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
            return c.toDataURL('image/jpeg', 0.72);
        } catch (_) { return ''; }
    }
    function wallOf(name) {
        const items = (window.QF_WALL && window.QF_WALL.items) || [];
        return items.find((it) => it.preset === name) || null;
    }
    // 每个分类配一句「适合拍什么」。比只给分类名更有逛的欲望，
    // 也顺手把「这个风格到底干嘛用」说清楚了。
    const TAG_LINES = {
        '胶片': '富士与柯达的颗粒，一卷一段旧时光',
        '水印': '把相机型号和参数，安静地留在画面一角',
        '拍立得': '白光边框与手写日期，等它慢慢显影',
        '极简': '只留一条细线，让照片自己说话',
        '复古': '褪色的边缘，像刚从旧相册里抽出来',
        '黑白': '去掉颜色，只剩光线和形状',
        '艺术': '画意、拼贴与错位，把照片变成作品',
        '个性': '不按套路的框法，留给不想太规整的那张',
        '高级感': '克制的留白与质感，撑得住大屏',
        '氛围': '光影与渐变，先把情绪铺满',
        '光影': '逆光、漏光、暗角，都是光留下的痕迹',
        '创意': '换个框法，照片就有了新讲法',
        '质感': '纸纹、布纹、金属，摸得到的表面',
        '邮票': '齿孔与邮戳，把瞬间寄给未来',
        '票根': '把旅行做成票根，每个瞬间都有独一无二的名字',
        '手作': '剪贴与拼合，留下手工的温度',
        '潮流': '现在最流行的那几种框法',
        '杂志': '刊头、版式与留白，像翻开一页内页',
        '星空': '深空底色，托住夜色里的那点亮',
        '现代': '干净的几何，适合城市与建筑',
        '影院': '宽银幕与字幕条，给画面加一点戏',
        '奢华': '金线、暗纹与深色，压得住场面'
    };
    function tagLine(tag) { return TAG_LINES[tag] || ''; }
    // 品牌区右侧的斜排相纸：取墙上前几张封面，有成品就压在最上面
    function brandStackHtml(topCover) {
        const items = (window.QF_WALL && window.QF_WALL.items) || [];
        const covers = items.map((it) => it && it.cover).filter(Boolean).slice(0, 4);
        if (topCover) {
            if (covers.length >= 4) covers[3] = topCover; else covers.push(topCover);
        }
        return covers.slice(0, 4).map((c) => `<img src="${esc(c)}" alt="">`).join('');
    }
    function homeCardHtml(idx, name, cover, tag) {
        const p = (window.QF_PRESETS || [])[idx];
        const shownCover = coverFor(p ? favKey(p) : '', cover);
        return `<button class="home-card" type="button" data-home-preset="${idx}" aria-label="${esc(name)}">`
            + `${shownCover ? `<img src="${esc(shownCover)}" loading="lazy" alt="">` : ''}`
            + `${tag ? `<span class="home-card-badge">${esc(tag)}</span>` : ''}`
            + `<span class="home-card-name">${esc(name)}</span></button>`;
    }
    function myCardHtml(i, s2) {
        return `<button class="home-card" type="button" data-home-my="${i}" aria-label="${esc(s2.name)}">`
            + `${s2.cover ? `<img src="${esc(s2.cover)}" loading="lazy" alt="">` : ''}`
            + `<span class="home-card-badge">我的</span>`
            + `<span class="home-card-name">${esc(s2.name)}</span></button>`;
    }
    function homeSection(title, tag, cards, more, muted, filterTag, line) {
        if (!cards) return '';
        return `<section class="home-section">
            <div class="home-sec-head"><h3>${esc(title)}</h3>${tag ? `<span class="home-sec-tag${muted ? ' muted' : ''}">${esc(tag)}</span>` : ''}
            ${more ? `<button class="home-sec-more" type="button" data-open-styles data-tag="${esc(filterTag || '')}">${esc(more)}</button>` : ''}</div>
            ${line ? `<p class="home-sec-line">${esc(line)}</p>` : ''}
            <div class="home-grid">${cards}</div></section>`;
    }
    const RECENT_KEY = 'qfm_recent';
    let recentKeys = [];
    try { recentKeys = JSON.parse(Store.get(RECENT_KEY, '[]')).filter(Boolean).slice(0, 8); }
    catch (_) { recentKeys = []; }
    function rememberRecent(p) {
        const key = favKey(p);
        if (!key) return;
        recentKeys = [key, ...recentKeys.filter((k) => k !== key)].slice(0, 8);
        try { Store.set(RECENT_KEY, JSON.stringify(recentKeys)); } catch (_) {}
    }
    function homeRecentHtml() {
        if (!recentKeys.length) return '';
        const presets = window.QF_PRESETS || [];
        const byKey = new Map(presets.map((p, i) => [favKey(p), i]));
        const cards = recentKeys.map((k) => {
            const i = byKey.get(k);
            if (i == null) return '';
            const p = presets[i];
            const name = p.templateName || p._fileName || ('风格 ' + (i + 1));
            const wall = wallOf(name);
            return homeCardHtml(i, name, wall && wall.cover, '');
        }).join('');
        return homeSection('最近使用', '', cards, '全部风格 ›');
    }
    function homeMineHtml() {
        if (!myStyles.length) return '';
        const cards = myStyles.slice(0, 8).map((s2, i) => myCardHtml(i, s2)).join('');
        return homeSection('我的风格', `${myStyles.length} 个`, cards, '管理 ›');
    }
    // 分类清单：按「编辑推荐」而不是纯数量排序，数量排序会让「个性」这种泛分类排最前
    function homeTagList() {
        const items = (window.QF_WALL && window.QF_WALL.items) || [];
        const counts = new Map();
        items.forEach((it) => { if (it.tag) counts.set(it.tag, (counts.get(it.tag) || 0) + 1); });
        const pref = ['经典', '胶片', '拍立得', '水印', '极简', '复古', '黑白', '艺术', '个性'];
        const rank = (t) => { const i = pref.indexOf(t); return i < 0 ? 99 : i; };
        return Array.from(counts.entries())
            .sort((a, b) => (rank(a[0]) - rank(b[0])) || (b[1] - a[1]))
            .map(([tag, n]) => ({ tag, n }));
    }
    // 顶部横滑分类条：只做筛选，不替代完整目录
    function renderHomeTags() {
        const host = document.getElementById('homeTags');
        if (!host) return;
        const cur = state.homeTag || 'all';
        const chip = (k, label, n) => `<button class="home-tag${k === cur ? ' active' : ''}" type="button"`
            + ` role="tab" aria-selected="${k === cur}" data-home-tag="${esc(k)}">${esc(label)}`
            + (n ? `<i>${n}</i>` : '') + '</button>';
        host.innerHTML = [
            chip('all', '全部', (window.QF_PRESETS || []).length),
            recentKeys.length ? chip('recent', '最近', recentKeys.length) : '',
            myStyles.length ? chip('mine', '我的', myStyles.length) : '',
            ...homeTagList().map(({ tag, n }) => chip(tag, tag, n))
        ].filter(Boolean).join('');
    }
    function homeTagSections(onlyTag) {
        const presets = window.QF_PRESETS || [];
        const items = (window.QF_WALL && window.QF_WALL.items) || [];
        const byName = new Map(items.map((it) => [it.preset, it]));
        // 首页就是完整风格目录：所有分类、每组全部预设都要露出，网格换行而不是横滑裁掉
        return homeTagList().filter(({ tag }) => !onlyTag || tag === onlyTag)
            .map(({ tag, n }) => {
                const cards = [];
                presets.forEach((p, i) => {
                    const name = p.templateName || p._fileName || '';
                    const wall = byName.get(name);
                    if (!wall || wall.tag !== tag) return;
                    cards.push(homeCardHtml(i, name, wall.cover, ''));
                });
                return homeSection(tag, `${n} 款`, cards.join(''), '全部 ›', true, tag, tagLine(tag));
            }).join('');
    }
    function homeSearchHtml(q) {
        const presets = window.QF_PRESETS || [];
        const items = (window.QF_WALL && window.QF_WALL.items) || [];
        const byName = new Map(items.map((it) => [it.preset, it]));
        const hits = [];
        presets.forEach((p, i) => {
            const name = p.templateName || p._fileName || '';
            const wall = byName.get(name);
            const tag = (wall && wall.tag) || '';
            if ((name + ' ' + tag).toLowerCase().indexOf(q) >= 0) hits.push(homeCardHtml(i, name, wall && wall.cover, tag));
        });
        myStyles.forEach((s2, i) => {
            if (s2.name.toLowerCase().indexOf(q) >= 0) hits.push(myCardHtml(i, s2));
        });
        if (!hits.length) return '<p class="home-empty">没有匹配的风格，换个关键词试试。</p>';
        return `<section class="home-section">
            <div class="home-sec-head"><h3>搜索结果</h3><span class="home-sec-tag">${hits.length}</span></div>
            <div class="home-grid">${hits.join('')}</div></section>`;
    }
    function renderHome() {
        const hero = document.getElementById('homeHero');
        const im = state.image;
        if (hero) {
            if (im) {
                // 继续编辑：标题换成当前预设，右侧相纸堆最上面那张就是刚做的成品
                hero.className = 'home-brand resume';
                hero.style.backgroundImage = '';
                hero.innerHTML = `<div class="home-brand-txt">
                        <div class="brand-kicker">继续编辑</div>
                        <h1>${esc((state.template && state.template.templateName) || '选个风格开始')}</h1>
                        <p class="brand-line">${esc(dimsOf(im))} · ${state.images.length} 张照片</p>
                        <button class="brand-btn" type="button" data-goto-edit>回到编辑</button>
                    </div>
                    <div class="brand-stack">${brandStackHtml(styledCover())}</div>`;
            } else {
                const n = (window.QF_PRESETS || []).length;
                // 风格库就绪后品牌区收成一条：首屏应该先看到分类和网格，不是一大块口号
                hero.className = 'home-brand' + (n ? ' compact' : '');
                hero.style.backgroundImage = '';
                hero.innerHTML = `<div class="home-brand-txt">
                        <h1>给照片一个边框</h1>
                        <p class="brand-line">相机参数水印 · 胶片质感 · 本地处理</p>
                        <p class="brand-meta">${n} 款风格</p>
                        <button class="brand-btn" type="button" data-pick>导入照片</button>
                    </div>
                    ${n ? '' : `<div class="brand-stack">${brandStackHtml('')}</div>`}`;
            }
        }
        const host = document.getElementById('homeSections');
        if (!host) return;
        renderHomeTags();
        const q = (state.homeQuery || '').trim().toLowerCase();
        if (q) { host.innerHTML = homeSearchHtml(q); return; }
        const tag = state.homeTag || 'all';
        if (tag === 'recent') {
            host.innerHTML = homeRecentHtml() || '<p class="home-empty">还没有最近使用，先挑一个风格试试。</p>';
            return;
        }
        if (tag === 'mine') {
            host.innerHTML = homeMineHtml() || '<p class="home-empty">还没有保存自己的风格，调好照片后点「保存当前」。</p>';
            return;
        }
        if (tag !== 'all') {
            host.innerHTML = homeTagSections(tag) || '<p class="home-empty">这个分类还没有风格。</p>';
            return;
        }
        host.innerHTML = [homeRecentHtml(), homeMineHtml(), homeTagSections()].filter(Boolean).join('')
            || '<p class="home-empty">风格库还没加载好，稍后再试。</p>';
    }

    /* ── 设计室：我的模板 / 调色 / 照片库 ───────────────────────── */
    function renderDesign() {
        const body = document.getElementById('designBody');
        if (!body) return;
        const sum = document.getElementById('designSum');
        if (sum) {
            sum.textContent = (myStyles.length || gradePresets.length || state.images.length)
                ? `${myStyles.length} 个风格 · ${gradePresets.length} 组调色 · ${state.images.length} 张照片`
                : '还没有保存过风格，调好一张照片就能存下来复用';
        }
        const sec = (title, count, inner) => `<section class="home-section design-sec">
            <div class="home-sec-head"><h3>${esc(title)}</h3><span class="home-sec-tag">${esc(String(count))}</span></div>
            ${inner}</section>`;

        const myInner = myStyles.length
            ? `<div class="home-grid">${myStyles.map((s, i) => `
                <div class="design-card">
                    <button class="home-card" type="button" data-design-my="${i}" aria-label="套用 ${esc(s.name)}">
                        ${s.cover ? `<img src="${esc(s.cover)}" alt="">` : ''}
                        <span class="home-card-name">${esc(s.name)}</span>
                    </button>
                    <button class="design-more" type="button" data-design-manage="${i}" aria-label="管理 ${esc(s.name)}">⋯</button>
                </div>`).join('')}</div>`
            : '<p class="design-empty">还没有保存的风格。调好照片后点右上「保存当前」，就能在这里复用。</p>';

        const gradeInner = gradePresets.length
            ? `<div class="design-rows">${gradePresets.map((p, i) => `
                <div class="design-row">
                    <button class="design-row-main" type="button" data-design-grade="${i}">${esc(p.name)}</button>
                    <button class="design-row-del" type="button" data-design-grade-del="${i}" aria-label="删除 ${esc(p.name)}">✕</button>
                </div>`).join('')}</div>`
            : '<p class="design-empty">还没有保存的调色。在调色页点「＋ 存当前调色」即可存下来。</p>';

        const photoInner = state.images.length
            ? `<div class="design-photos">${state.images.map((im, i) => {
                const cover = coverOf(im, 240);
                return `<button class="design-photo${im === state.image ? ' active' : ''}" type="button"`
                    + ` data-design-photo="${i}" aria-label="打开第 ${i + 1} 张">`
                    + (cover ? `<img src="${esc(cover)}" alt="">` : '<span>—</span>') + '</button>';
            }).join('')}</div>`
            : '<p class="design-empty">照片库还是空的。从首页或顶栏「＋」导入照片。</p>';

        body.innerHTML = sec('我的风格', myStyles.length, myInner)
            + sec('我的调色', gradePresets.length, gradeInner)
            + sec('照片库', `${state.images.length} / ${photoCap()}`, photoInner)
            + `<section class="home-section design-sec">
                <div class="home-sec-head"><h3>导入与分享</h3></div>
                <div class="puzzle-acts">
                    <button type="button" id="btnDesignSave2">＋ 保存当前风格</button>
                    <button type="button" id="btnDesignImport">从分享码导入</button>
                </div>
                <p class="design-empty">分享码由你手动复制给对方，是否发送完全由你决定。</p>
            </section>`;
    }

    /* ── 我的：资产与设置 ───────────────────────────────────────── */
    function refreshMine() {
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        set('mineDesignSum', (myStyles.length || gradePresets.length || state.images.length)
            ? `${myStyles.length} 风格 · ${state.images.length} 照片`
            : '模板与照片');
        const cs = effectiveColorSpace();
        set('mineExportSum', `${exportOpts.maxEdge ? exportOpts.maxEdge + 'px' : '原图'} · ${exportOpts.format.toUpperCase()}`
            + (cs === 'p3' ? ' · P3' : cs === 'adobergb' ? ' · AdobeRGB' : ''));
        const nick = getUserName(), sig = getUserSignature();
        set('mineProfileSum', [nick, sig && sig !== nick ? sig : ''].filter(Boolean).join(' · ') || '未设置');
        const sigs = getSignatures();
        set('mineSignSum', sigs.length ? `${sigs.length} 条` : '未添加');
        set('mineFocalSum', (state.template && state.template.focalEq === 1) ? '等效焦距' : '原始焦距');
        const logos = (state.template && state.template.logoElements) || [];
        const poolN = getLogoPool().length;
        set('mineLogoSum', (logos.length || poolN)
            ? `${logos.length} 个 · 本机池 ${poolN}`
            : '到元素页添加');
        const plat = window.qfsNative.platform();
        set('mineCacheSum', plat === 'android' || plat === 'ios' ? '查看与清理' : '无本机缓存');
        set('minePlatform', window.qfsNative.platform());
    }

    /* ── 用户资料：昵称/署名只存本机，头像沿用 QF_Avatar ─────────── */
    const USER_NAME_KEY = 'qfm_user_name';
    const USER_SIGN_KEY = 'qfm_user_signature';
    function getUserName() {
        try { return Store.get(USER_NAME_KEY, '') || ''; } catch (_) { return ''; }
    }
    function setUserName(v) {
        try { Store.set(USER_NAME_KEY, v); } catch (_) {}
    }
    function getUserSignature() {
        try { return Store.get(USER_SIGN_KEY, '') || ''; } catch (_) { return ''; }
    }
    function setUserSignature(v) {
        try {
            if (v) Store.set(USER_SIGN_KEY, v);
            else Store.remove(USER_SIGN_KEY);
        } catch (_) {}
    }
    // 编辑页「署名内容」也能改署名，改完同步回偏好，切预设时才不会退回旧值。
    // 票券类的空签名是设计的一部分，不参与同步。
    function syncSignaturePref() {
        const t = state.template;
        if (!t || sigRowOffOf(t)) return;
        setUserSignature(String(t.userSignature || ''));
    }
    function openProfileModal() {
        const name = getUserName();
        const sig = getUserSignature() || (state.template && state.template.userSignature) || '';
        const el = openStyleModal({
            title: '昵称与签名',
            body: `<input id="profileName" class="modal-input name-input" value="${esc(name)}" maxlength="18" placeholder="昵称（只存在本机）">`
                + `<textarea id="profileSign" class="modal-input" rows="2" maxlength="24" placeholder="照片署名，如 © 2026 张三">${esc(sig)}</textarea>`
                + `<p class="modal-note">昵称只存在本机；署名写进当前风格，供「签名 + 头像」等预设使用。票券类预设默认不显示署名。</p>`,
            actions: [
                { label: '取消' },
                { label: '保存', primary: true, onClick: (root) => {
                    const n = (root.querySelector('#profileName').value || '').trim().slice(0, 18);
                    const s = (root.querySelector('#profileSign').value || '').trim().slice(0, 24);
                    closeStyleModal();
                    saveProfile(n, s);
                } }
            ]
        });
        const inp = el.querySelector('#profileName');
        if (inp) { inp.focus(); inp.select(); }
    }
    function saveProfile(name, signature) {
        setUserName(name);
        setUserSignature(signature);
        if (state.template) {
            // 署名优先；没填署名时用昵称；两者都清空则回到默认「清框影」。
            // 用户手动清空输入框就是明确要清掉旧署名，不该悄悄留着上一版。
            state.template.userSignature = signature || name || '清框影';
            A.template = state.template;
            renderPreview(true);
        }
        refreshMine();
        if (window.QF_Avatar) window.QF_Avatar.updateUI();
        hint(name || signature ? '昵称与署名已保存到本机' : '已清空昵称与署名');
    }

    /* ── 签名库：多条常用署名，一键套到当前风格 ─────────────────── */
    const SIG_LIB_KEY = 'qfm_signatures';
    const SIGN_FONTS = [
        { v: 'Courier New', label: '等宽 Courier' },
        { v: 'Georgia, serif', label: '衬线 Georgia' },
        { v: 'system-ui, sans-serif', label: '无衬线' },
        { v: 'KaiTi, STKaiti, serif', label: '楷体（系统）' }
    ];
    function getSignatures() {
        try {
            const raw = Store.get(SIG_LIB_KEY, '');
            const list = raw ? JSON.parse(raw) : [];
            if (!Array.isArray(list)) return [];
            return list.filter((s) => s && String(s.text || '').trim())
                .map((s) => ({ text: String(s.text).trim().slice(0, 24), font: s.font || '' }));
        } catch (_) { return []; }
    }
    function saveSignatures(list) {
        try { Store.set(SIG_LIB_KEY, JSON.stringify(list.slice(0, 20))); } catch (_) {}
    }
    function applySignature(s) {
        if (!s || !s.text) return;
        setUserSignature(s.text);
        if (state.template) {
            state.template.userSignature = s.text;
            if (s.font) state.template.signFont = s.font;
            A.template = state.template;
            renderPreview(true);
        }
        refreshMine();
        hint(`已套用签名「${s.text}」`);
    }
    function openSignatureLibrary() {
        const list = getSignatures();
        const cur = getUserSignature();
        const items = list.length ? list.map((s, i) => `
            <div class="sign-lib-item${s.text === cur ? ' active' : ''}" data-sign-i="${i}">
                <span class="sign-lib-text" style="font-family:${esc(s.font || 'Courier New')}">${esc(s.text)}</span>
                <button type="button" class="chip" data-sign-use="${i}">套用</button>
                <button type="button" class="chip sign-lib-del" data-sign-del="${i}" aria-label="删除 ${esc(s.text)}">✕</button>
            </div>`).join('') : '<p class="modal-note">还没有签名。在下面输入一个，点「存入库」。</p>';
        const fonts = SIGN_FONTS.map((f) => `<option value="${esc(f.v)}">${esc(f.label)}</option>`).join('');
        const el = openStyleModal({
            title: '签名库',
            body: `<div class="sign-lib-list">${items}</div>`
                + `<input id="signNewText" class="modal-input" maxlength="24" placeholder="新签名，如 © 2026 张三">`
                + `<select id="signNewFont" class="modal-input sign-new-font">${fonts}</select>`
                + `<p class="modal-note">签名只存在本机；套用后写进当前风格，供「签名 + 头像」等预设使用。</p>`,
            actions: [
                { label: '关闭' },
                { label: '存入库', primary: true, onClick: (root) => {
                    const text = (root.querySelector('#signNewText').value || '').trim().slice(0, 24);
                    if (!text) { hint('先输入签名内容'); return; }
                    const font = root.querySelector('#signNewFont').value || '';
                    const arr = getSignatures().filter((s) => s.text !== text);
                    arr.unshift({ text, font });
                    saveSignatures(arr);
                    closeStyleModal();
                    refreshMine();
                    openSignatureLibrary();
                    hint('已存入签名库');
                } }
            ]
        });
        el.querySelectorAll('[data-sign-use]').forEach((b) => b.addEventListener('click', () => {
            const s = getSignatures()[Number(b.dataset.signUse)];
            if (!s) return;
            closeStyleModal();
            applySignature(s);
        }));
        el.querySelectorAll('[data-sign-del]').forEach((b) => b.addEventListener('click', () => {
            const arr = getSignatures();
            arr.splice(Number(b.dataset.signDel), 1);
            saveSignatures(arr);
            closeStyleModal();
            refreshMine();
            openSignatureLibrary();
            hint('已删除签名');
        }));
    }

    /* ── 存储与缓存：只清 CACHE 目录里的导出临时文件 ─────────────── */
    async function openCacheModal() {
        const plat = window.qfsNative.platform();
        const native = plat === 'android' || plat === 'ios';
        let files = [];
        if (native && typeof window.qfsNative.listCacheFiles === 'function') {
            try { files = await window.qfsNative.listCacheFiles(); } catch (_) { files = []; }
        }
        const bytes = files.reduce((a, f) => a + (Number(f.size) || 0), 0);
        const human = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB'
            : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B');
        const body = native
            ? `<p class="panel-note">导出临时文件 <b>${files.length}</b> 个，共 <b>${human(bytes)}</b>。`
                + '清理只删这些临时文件，不动照片、风格、调色和偏好设置。</p>'
                + (files.length ? '' : '<p class="panel-note">目前没有可清理的缓存。</p>')
            : '<p class="panel-note">浏览器版没有本机缓存目录，导出直接走下载，不会留下临时文件。</p>';
        const acts = [{ label: '关闭', onClick: () => closeStyleModal() }];
        if (native) acts.push({ label: '清理缓存', primary: true, onClick: async () => {
            let n = 0;
            try { n = await window.qfsNative.clearCacheDir(); } catch (_) {}
            closeStyleModal();
            hint(n ? `已清理 ${n} 个缓存文件` : '没有可清理的缓存');
            refreshMine();
        } });
        openStyleModal({ title: '存储与缓存', body, actions: acts });
    }

    function toggleFocalType() {        if (!state.template) { hint('先套一个风格'); return; }
        pushUndo();
        state.template.focalEq = state.template.focalEq === 1 ? 0 : 1;
        A.template = state.template;
        renderPreview(true);
        refreshMine();
        hint(state.template.focalEq === 1 ? '已启用 35mm 等效焦距' : '已恢复原始焦距');
    }

    /* ── 自定义 Logo：选图（PNG 透明底最佳）→ 叠到画布的可拖动元素 ─────── */
    async function importLogoImage() {
        if (!state.template) { hint('先套一个风格'); return; }
        let list = [];
        try { list = await window.qfsNative.pickImages(); }
        catch (_) { hint('选图失败'); return; }
        if (!list || !list.length) return;
        const src = list[0];
        let dataUrl = '';
        try {
            const el = src.el;
            if (el && typeof el.getContext === 'function') {
                // 选图给的是 canvas，直接出 PNG 保留 alpha，别用 JPEG 把透明底刷成黑块
                dataUrl = el.toDataURL('image/png');
            } else {
                const c = document.createElement('canvas');
                c.width = (el && (el.naturalWidth || el.width)) || 1;
                c.height = (el && (el.naturalHeight || el.height)) || 1;
                c.getContext('2d').drawImage(el, 0, 0);
                dataUrl = c.toDataURL('image/png');
            }
        } catch (_) { hint('图片读取失败'); return; }
        const bmp = window.qfsImage();
        await new Promise((res) => { bmp.onload = res; bmp.onerror = res; bmp.src = dataUrl; });
        if (!bmp.naturalWidth) { hint('图片加载失败'); return; }
        const ratio = (bmp.naturalHeight / bmp.naturalWidth) || 1;
        const cw = Math.max(1, (canvas && canvas.width) || 1000);
        const ch = Math.max(1, (canvas && canvas.height) || 1000);
        const size = Math.max(40, Math.min(Math.round(cw * 0.16), 500,
            Math.round(ch * 0.5 / Math.max(ratio, 0.05))));
        const name = (String(src.name || '').replace(/\.[a-z0-9]+$/i, '').trim() || '我的 Logo').slice(0, 24);
        const el = {
            name, dataUrl, img: null,
            x: Math.round(cw / 2), y: Math.round(ch / 2),
            size, opacity: 100, rotation: 0, z: 10, free: 1, ratio
        };
        state.template.logoElements = state.template.logoElements || [];
        state.template.logoElements.push(el);
        A.template = state.template;
        try { if (typeof window.getElementBitmap === 'function') window.getElementBitmap(dataUrl); } catch (_) {}
        // 存进本机图标池，换风格/重启后还能再找回来（与桌面 qfs_custom_icons 同键）。
        // 池里存 512px 的压缩副本：画布元素保留原图，池不会因为一张大图把存储写满。
        try {
            const poolUrl = await logoToPng(src.el, 512) || dataUrl;
            const saved = getLogoPool();
            if (!saved.some((x) => x.dataUrl === poolUrl)) {
                saved.push({ name, dataUrl: poolUrl, custom: true });
                saveLogoPool(saved);
            }
        } catch (_) {}
        state.editSub = 'element';
        render('edit');
        renderPreview(true);
        refreshMine();
        hint(`已导入 Logo「${name}」· 画布上可拖动缩放`);
    }

    /* ── 本机 Logo 池：批量导入多张图，先入库，再点缩略图加到画面 ─────── */
    const LOGO_POOL_KEY = 'qfs_custom_icons';
    function getLogoPool() {
        try {
            const arr = JSON.parse(Store.get(LOGO_POOL_KEY, '[]'));
            return Array.isArray(arr) ? arr.filter((x) => x && x.dataUrl) : [];
        } catch (_) { return []; }
    }
    function saveLogoPool(list) {
        let out = (list || []).filter((x) => x && x.dataUrl);
        let json = JSON.stringify(out);
        // localStorage 容量有限：最多 80 个；超过约 4.2MB 时丢最旧的，避免整池写不进去。
        while (out.length > 80 || (json.length > 4200000 && out.length > 1)) {
            out = out.slice(1);
            json = JSON.stringify(out);
        }
        Store.set(LOGO_POOL_KEY, json);
        return out;
    }
    function logoToPng(el, max) {
        return new Promise((resolve) => {
            try {
                const iw = (el && (el.naturalWidth || el.width)) || 0;
                const ih = (el && (el.naturalHeight || el.height)) || 0;
                if (!iw || !ih) { resolve(''); return; }
                const k = Math.min(1, (max || 512) / Math.max(iw, ih));
                const c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(iw * k));
                c.height = Math.max(1, Math.round(ih * k));
                const g = c.getContext('2d');
                g.clearRect(0, 0, c.width, c.height);
                g.drawImage(el, 0, 0, c.width, c.height);
                resolve(c.toDataURL('image/png'));
            } catch (_) { resolve(''); }
        });
    }
    function logoPoolHtml() {
        const pool = getLogoPool();
        const items = pool.map((p, i) => {
            const name = String(p.name || 'Logo');
            return `<button type="button" class="logo-pool-item" data-pool-logo="${i}"`
                + ` title="${esc(name)}" aria-label="添加 ${esc(name)}">`
                + `<img src="${esc(p.dataUrl)}" alt="" loading="lazy" decoding="async"></button>`;
        }).join('');
        return `<div class="text-acts"><button id="btnBatchLogo" type="button">＋ 批量导入 Logo</button>`
            + `<button id="btnZipLogo" type="button">从 ZIP / Eaglepack 导入</button></div>`
            + `<details class="ctl-group logo-pool-group" open><summary>本机 Logo · ${pool.length}</summary>`
            + (pool.length ? `<div class="logo-pool">${items}</div>`
                : '<p class="design-empty">还没有本机 Logo。批量导入后，点缩略图就能加到画面。</p>')
            + `<p class="ctl-sub">点缩略图加到画面；长按缩略图删除。只存本机，不上传。</p></details>`;
    }
    async function importLogoBatch() {
        if (!state.template) { hint('先套一个风格'); return; }
        let list = [];
        try { list = await window.qfsNative.pickImages(); }
        catch (_) { hint('选图失败'); return; }
        if (!list || !list.length) return;
        hint(`正在读取 ${list.length} 个 Logo…`);
        const pool = getLogoPool();
        let added = 0, dup = 0;
        for (const src of list) {
            try {
                // 批量入库压到 512px 长边：透明底保留，同时避免几十张图把本机存储写满。
                const dataUrl = await logoToPng(src.el, 512);
                if (!dataUrl) continue;
                if (pool.some((p) => p.dataUrl === dataUrl)) { dup += 1; continue; }
                const name = (String(src.name || '').replace(/\.[a-z0-9]+$/i, '').trim() || '我的 Logo').slice(0, 24);
                pool.push({ name, dataUrl, custom: true });
                added += 1;
            } catch (_) {}
        }
        saveLogoPool(pool);
        render('edit');
        refreshMine();
        if (!added) {
            hint(dup ? `没有新 Logo（跳过 ${dup} 个重复）` : '没有读到可用图片');
            return;
        }
        hint(`已导入 ${added} 个 Logo${dup ? ` · 跳过 ${dup} 个重复` : ''} · 点缩略图加到画面`);
    }

    /* ── ZIP / Eaglepack：只读取里面的图片，解到本机 Logo 池 ─────────── */
    function zipEntryName(bytes, flags) {
        try { return new TextDecoder((flags & 0x800) ? 'utf-8' : 'latin1').decode(bytes); }
        catch (_) { return new TextDecoder('utf-8').decode(bytes); }
    }
    function readZipEntries(buffer) {
        const u8 = new Uint8Array(buffer);
        const dv = new DataView(buffer);
        if (u8.length < 22) throw new Error('文件太小，不是 zip');
        let eocd = -1;
        const stop = Math.max(0, u8.length - 65557);
        for (let i = u8.length - 22; i >= stop; i--) {
            if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) { eocd = i; break; }
        }
        if (eocd < 0) throw new Error('不是有效的 zip');
        const count = dv.getUint16(eocd + 10, true);
        const cdSize = dv.getUint32(eocd + 12, true);
        const cdOff = dv.getUint32(eocd + 16, true);
        if (cdOff === 0xffffffff || count === 0xffff) throw new Error('暂不支持 ZIP64');
        if (cdOff + cdSize > u8.length) throw new Error('zip 目录越界');
        const out = [];
        let p = cdOff;
        for (let i = 0; i < count; i++) {
            if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) break;
            const flags = dv.getUint16(p + 8, true);
            const method = dv.getUint16(p + 10, true);
            const compSize = dv.getUint32(p + 20, true);
            const rawSize = dv.getUint32(p + 24, true);
            const nameLen = dv.getUint16(p + 28, true);
            const extraLen = dv.getUint16(p + 30, true);
            const commentLen = dv.getUint16(p + 32, true);
            const localOff = dv.getUint32(p + 42, true);
            const name = zipEntryName(u8.subarray(p + 46, p + 46 + nameLen), flags).replace(/\\/g, '/');
            out.push({ name, flags, method, compSize, rawSize, localOff });
            p += 46 + nameLen + extraLen + commentLen;
        }
        return out;
    }
    async function readZipEntry(buffer, entry) {
        const u8 = new Uint8Array(buffer);
        const dv = new DataView(buffer);
        const p = entry.localOff;
        if (p + 30 > u8.length || dv.getUint32(p, true) !== 0x04034b50) throw new Error('zip 本地头损坏');
        const nameLen = dv.getUint16(p + 26, true);
        const extraLen = dv.getUint16(p + 28, true);
        const start = p + 30 + nameLen + extraLen;
        if (start + entry.compSize > u8.length) throw new Error('zip 数据越界');
        const data = u8.slice(start, start + entry.compSize);
        if (entry.method === 0) return data;
        if (entry.method !== 8) throw new Error('不支持的压缩方式');
        if (typeof DecompressionStream === 'undefined') throw new Error('系统不支持解压');
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    function zipImageEntries(entries) {
        return entries.filter((e) => {
            if (e.flags & 1) return false;                 // 加密条目
            const n = String(e.name || '').replace(/\\/g, '/');
            if (!n || n.endsWith('/')) return false;
            if (/(^|\/)__MACOSX\//.test(n) || /(^|\/)\._/.test(n)) return false;
            if (/_thumbnail\.[a-z0-9]+$/i.test(n)) return false;
            if (!/\.(png|jpe?g|webp|svg)$/i.test(n)) return false;
            if (e.rawSize > 12 * 1024 * 1024) return false; // 单张图上限，防止坏包
            return true;
        });
    }
    function eagleEntryBase(name) {
        // Eagle 包里同一个 Logo 会同时存 SVG/PNG；按完整文件名去重，
        // 保留 _White / _Black / -1 这些变体，不要把它们合并掉。
        return String(name).split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
    }
    function preferEagleEntries(entries) {
        const groups = new Map();
        entries.forEach((e) => {
            const k = eagleEntryBase(e.name);
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(e);
        });
        const rank = (e) => {
            const ext = (e.name.split('.').pop() || '').toLowerCase();
            return ext === 'png' ? 0 : (ext === 'jpg' || ext === 'jpeg') ? 1 : ext === 'webp' ? 2 : 3;
        };
        return Array.from(groups.values()).map((g) => g.slice().sort((a, b) => rank(a) - rank(b))[0]);
    }
    async function zipEntryToDataUrl(bytes, name) {
        const ext = (String(name).split('.').pop() || '').toLowerCase();
        const type = ext === 'svg' ? 'image/svg+xml'
            : ext === 'webp' ? 'image/webp'
                : (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : 'image/png';
        const blob = new Blob([bytes], { type });
        const url = URL.createObjectURL(blob);
        try {
            const img = new Image();
            await new Promise((res, rej) => {
                img.onload = res;
                img.onerror = () => rej(new Error('图片解码失败'));
                img.src = url;
            });
            return await logoToPng(img, 512);
        } finally {
            try { URL.revokeObjectURL(url); } catch (_) {}
        }
    }
    async function importLogoZip() {
        if (!state.template) { hint('先套一个风格'); return; }
        let file = null;
        try { file = await window.qfsNative.pickZip(); }
        catch (_) { hint('选择文件失败'); return; }
        if (!file) return;
        if (file.error) { hint('读取失败：' + file.error); return; }
        if (!file.buffer || file.buffer.byteLength > 120 * 1024 * 1024) {
            hint('压缩包过大（上限 120MB）');
            return;
        }
        hint('正在解包…');
        try {
            const all = readZipEntries(file.buffer);
            const eagle = /\.eaglepack$/i.test(file.name || '')
                || all.some((e) => String(e.name).split('/').pop() === 'pack.json');
            const entries = zipImageEntries(all);
            if (!entries.length) { hint('压缩包里没有可用的 PNG / JPG / SVG'); return; }
            if (entries.some((e) => e.method === 8) && typeof DecompressionStream === 'undefined') {
                hint('当前系统不支持解压，请解压后批量导入');
                return;
            }
            const picked = (eagle ? preferEagleEntries(entries) : entries).slice(0, 80);
            const pool = getLogoPool();
            let added = 0, dup = 0, failed = 0;
            for (let i = 0; i < picked.length; i++) {
                if (i % 4 === 0) hint(`正在解包 ${i + 1}/${picked.length}…`);
                try {
                    const bytes = await readZipEntry(file.buffer, picked[i]);
                    const dataUrl = await zipEntryToDataUrl(bytes, picked[i].name);
                    if (!dataUrl) { failed += 1; continue; }
                    if (pool.some((p) => p.dataUrl === dataUrl)) { dup += 1; continue; }
                    const name = picked[i].name.split('/').pop().replace(/\.[^.]+$/, '').trim() || '我的 Logo';
                    pool.push({ name: name.slice(0, 24), dataUrl, custom: true });
                    added += 1;
                } catch (_) { failed += 1; }
            }
            saveLogoPool(pool);
            render('edit');
            refreshMine();
            if (!added) {
                hint(`没有导入新 Logo${dup ? ` · 跳过 ${dup} 个重复` : ''}${failed ? ` · ${failed} 个读取失败` : ''}`);
                return;
            }
            hint(`已从压缩包导入 ${added} 个 Logo${dup ? ` · 跳过 ${dup} 个重复` : ''}${failed ? ` · ${failed} 个失败` : ''} · 点缩略图加到画面`);
        } catch (e) {
            hint('解包失败：' + ((e && e.message) || e));
        }
    }

    async function addPoolLogo(index) {
        const pool = getLogoPool();
        const p = pool[index];
        if (!p) return;
        if (!state.template) { hint('先套一个风格'); return; }
        pushUndo();
        const bmp = window.qfsImage();
        await new Promise((res) => { bmp.onload = res; bmp.onerror = res; bmp.src = p.dataUrl; });
        if (!bmp.naturalWidth) { hint('Logo 加载失败'); return; }
        const ratio = (bmp.naturalHeight / bmp.naturalWidth) || 1;
        const cw = Math.max(1, canvas.width || 1000);
        const ch = Math.max(1, canvas.height || 1000);
        const size = Math.max(40, Math.min(Math.round(cw * 0.16), 500,
            Math.round(ch * 0.5 / Math.max(ratio, 0.05))));
        const els = state.template.logoElements || (state.template.logoElements = []);
        // 连续点多个时错开一点，别全部叠在正中间。
        const n = els.length;
        const el = {
            name: p.name || ('Logo ' + (n + 1)), dataUrl: p.dataUrl, img: null,
            x: Math.round(cw / 2 + ((n % 3) - 1) * 24),
            y: Math.round(ch / 2 + (Math.floor(n / 3) % 3 - 1) * 24),
            size, opacity: 100, rotation: 0, z: 10, free: 1, ratio
        };
        els.push(el);
        A.template = state.template;
        try { if (typeof window.getElementBitmap === 'function') window.getElementBitmap(p.dataUrl); } catch (_) {}
        state.editSub = 'element';
        render('edit');
        renderPreview(true);
        refreshMine();
        hint(`已添加 Logo「${el.name}」· 画布上可拖动缩放`);
    }
    function deletePoolLogo(index) {
        const pool = getLogoPool();
        const p = pool[index];
        if (!p) return;
        openStyleModal({
            title: '删除本机 Logo',
            body: `<p class="modal-note">从本机 Logo 池删除「${esc(p.name || 'Logo')}」？已经加到画面的 Logo 不受影响。</p>`,
            actions: [
                { label: '取消' },
                { label: '删除', primary: true, onClick: () => {
                    closeStyleModal();
                    const next = getLogoPool();
                    next.splice(index, 1);
                    saveLogoPool(next);
                    render('edit');
                    refreshMine();
                    hint('已删除本机 Logo');
                } }
            ]
        });
    }

    function openLegalModal(title, html) {
        openStyleModal({
            title,
            body: `<div class="legal-text">${html}</div>`,
            actions: [{ label: '知道了', primary: true, onClick: () => closeStyleModal() }]
        });
    }

    // 首页交互：卡片直接套用并进编辑页
    pageHome.addEventListener('click', (e) => {
        const card = e.target.closest('[data-home-preset]');
        if (card) {
            const p = (window.QF_PRESETS || [])[Number(card.dataset.homePreset)];
            if (p) { applyPreset(p); showPage('edit'); }
            return;
        }
        const mine = e.target.closest('[data-home-my]');
        if (mine) { applyMyStyle(Number(mine.dataset.homeMy)); showPage('edit'); return; }
        if (e.target.closest('[data-pick]')) { importPhotos(); return; }
        if (e.target.closest('[data-goto-edit]')) { showPage('edit'); return; }
        const more = e.target.closest('[data-open-styles]');
        if (more) {
            // 「全部 ›」带着分区名进风格工具，直接落到该分类，而不是回到「全部」
            state.filter = more.dataset.tag || '全部';
            showPage('edit');
            render('style');
        }
    });
    const homeQueryEl = document.getElementById('homeQuery');
    if (homeQueryEl) {
        homeQueryEl.addEventListener('input', () => {
            state.homeQuery = homeQueryEl.value || '';
            renderHome();
        });
    }
    const homeTagsEl = document.getElementById('homeTags');
    if (homeTagsEl) {
        homeTagsEl.addEventListener('click', (e) => {
            const b = e.target.closest('[data-home-tag]');
            if (!b) return;
            state.homeTag = b.dataset.homeTag || 'all';
            const sc = document.getElementById('homeScroll');
            if (sc) sc.scrollTop = 0;
            renderHome();
        });
    }

    // 导航 / 顶栏
    document.getElementById('tabbar').addEventListener('click', (e) => {
        const b = e.target.closest('.nav-item');
        if (b) showPage(b.dataset.page);
    });
    document.getElementById('btnBack').addEventListener('click', () => {
        // 已经在首页：返回键当作「回到顶部」，而不是点了个寂寞
        if (state.page === 'home') {
            const sc = document.getElementById('homeScroll');
            // 直接赋值：平滑滚动在隐藏窗口/原生 WebView 里可能不触发，点了就像没反应
            if (sc) sc.scrollTop = 0;
            return;
        }
        showPage(state.page === 'mine' ? (homePrevPage || 'home') : 'home');
    });
    document.getElementById('btnSettings').addEventListener('click', () => showPage('mine'));
    // 返回键只做「关一层」：弹层 → 裁剪 → 退回上一页；首页返回 false 交给系统退出。
    // 暴露给原生/测试挂钩调用，避免在 WebView 里再塞一条 history 记录。
    function handleBack() {
        if (daIsOpen()) { closeDeviceAdd(); return true; }
        if (state.editingText || (textEditor && !textEditor.hidden)) { closeTextEditor(true); return true; }
        if (styleModalEl) { closeStyleModal(); return true; }
        if (layerDrawerOpen) { closeLayerDrawer(); return true; }
        if (exportSheetEl && !exportSheetEl.hidden) { closeExportSheet(); return true; }
        const av = document.getElementById('avatarSheet');
        if (av && !av.hidden) { av.hidden = true; return true; }
        if (cropEdit) { closeCropEdit(true); return true; }
        if (state.page !== 'home') {
            showPage(state.page === 'mine' ? (homePrevPage || 'home') : 'home');
            return true;
        }
        return false;
    }
    window.QF_MOBILE_BACK = handleBack;
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && handleBack()) e.preventDefault();
    });
    // 把手既能点（三档），也能拖（任意高度）：下滑直接收起，上滑展开
    function setPanelHidden(hidden) {
        const page = document.getElementById('pageEdit');
        if (panel.style.height) panel.style.height = '';
        if (hidden) {
            page.classList.remove('expanded', 'panel-collapsed');
            page.classList.add('panel-hidden');
            hint('面板已下滑收起 · 点把手可展开');
        } else {
            page.classList.remove('panel-hidden');
            hint('面板已恢复');
        }
        requestAnimationFrame(() => { renderPreviewSoon(); placeExifBadge(); });
    }
    let gripJustDragged = false;
    let gripDrag = null;
    const gripEl = document.getElementById('panelGrip');
    gripEl.addEventListener('pointerdown', (e) => {
        gripDrag = {
            id: e.pointerId, y: e.clientY, lastY: e.clientY, lastT: Date.now(),
            vDown: 0, h: panel.getBoundingClientRect().height, moved: false
        };
        try { gripEl.setPointerCapture(e.pointerId); } catch (_) {}
    });
    gripEl.addEventListener('pointermove', (e) => {
        if (!gripDrag || e.pointerId !== gripDrag.id) return;
        const now = Date.now();
        if (e.clientY > gripDrag.lastY) {
            gripDrag.vDown = (e.clientY - gripDrag.lastY) / Math.max(1, now - gripDrag.lastT);
        }
        gripDrag.lastY = e.clientY;
        gripDrag.lastT = now;
        const dy = gripDrag.y - e.clientY;          // 手指往上 = 面板变高
        if (Math.abs(dy) < 5) return;
        gripDrag.moved = true;
        const page = document.getElementById('pageEdit');
        page.classList.remove('expanded', 'panel-collapsed', 'panel-hidden');
        // 上限 60%：再高画布就只剩一条缝，拖拽反而不好用了
        const max = Math.round(window.innerHeight * 0.6);
        const h = Math.max(118, Math.min(max, gripDrag.h + dy));
        panel.style.height = h + 'px';
        gripEl.classList.add('dragging');
        placeExifBadge();
    });
    const endGrip = (e) => {
        if (!gripDrag) return;
        const g = gripDrag;
        gripJustDragged = g.moved;
        gripDrag = null;
        gripEl.classList.remove('dragging');
        // 下滑一段距离或有一个向下的甩动就收起；上滑则展开
        const down = (e && e.clientY != null ? e.clientY : g.lastY) - g.y;
        // 上滑不需要额外动作：拖动过程中已经把 inline 高度调大了，松手就保留它
        if (down > 70 || g.vDown > 0.5) setPanelHidden(true);
        // click 一般紧跟着 pointerup 触发，用它消费掉拖拽标记；
        // 万一没有 click（某些 WebView），400ms 后自己清掉，别吞了下一次点击
        if (gripJustDragged) setTimeout(() => { gripJustDragged = false; }, 400);
        // 松手后再画一次：拖的过程中只改了盒子高度，画布尺寸变化要重排
        requestAnimationFrame(() => { renderPreviewSoon(); placeExifBadge(); });
    };
    gripEl.addEventListener('pointerup', endGrip);
    gripEl.addEventListener('pointercancel', endGrip);
    gripEl.addEventListener('click', () => {
        if (gripJustDragged) { gripJustDragged = false; return; }
        const page = document.getElementById('pageEdit');
        const small = window.matchMedia && window.matchMedia('(max-height: 700px)').matches;
        // 手动拖过高度后，三档切换要先把 inline 高度清掉，否则 class 不生效
        if (panel.style.height) panel.style.height = '';
        if (page.classList.contains('panel-hidden')) {
            setPanelHidden(false);
        } else if (page.classList.contains('panel-collapsed')) {
            page.classList.remove('panel-collapsed');
            hint('面板已恢复');
        } else if (!small && !page.classList.contains('expanded')) {
            page.classList.add('expanded');
            hint('面板已展开');
        } else {
            page.classList.remove('expanded');
            page.classList.add('panel-collapsed');
            hint('面板已收起 · 画布放大，可看清预览');
        }
        // 面板高度变了，画布跟着变高变矮，浮标也要重新贴
        requestAnimationFrame(() => { renderPreviewSoon(); placeExifBadge(); });
    });
    // 面板在顶部时，从任意位置（包括滑杆上）向下滑都能收起，像底部抽屉一样。
    // 横向调参不会被误判：down 只在纵向位移占优时累加。
    let panelSwipe = null;
    panel.addEventListener('pointerdown', (e) => {
        if (appEl.dataset.page !== 'edit' || panel.scrollTop > 2) return;
        panelSwipe = { id: e.pointerId, y: e.clientY, lastY: e.clientY, lastT: Date.now(),
            down: 0, vDown: 0 };
    }, true);
    panel.addEventListener('pointermove', (e) => {
        if (!panelSwipe || e.pointerId !== panelSwipe.id) return;
        const dy = e.clientY - panelSwipe.y;
        const now = Date.now();
        if (e.clientY > panelSwipe.lastY) {
            panelSwipe.vDown = (e.clientY - panelSwipe.lastY) / Math.max(1, now - panelSwipe.lastT);
        }
        panelSwipe.lastY = e.clientY;
        panelSwipe.lastT = now;
        if (dy < -6) { panelSwipe = null; return; }   // 上滑是滚动内容，不抢
        panelSwipe.down = Math.max(0, dy);
    }, true);
    ['pointerup', 'pointercancel'].forEach((ev) => panel.addEventListener(ev, (e) => {
        if (!panelSwipe || e.pointerId !== panelSwipe.id) return;
        const s = panelSwipe;
        panelSwipe = null;
        if (panel.scrollTop <= 2 && (s.down > 60 || s.vDown > 0.5)) setPanelHidden(true);
    }, true));
    // 缩略图只在编辑页露出；此时点它复位缩放/平移，而不是「跳到已经在的页面」
    document.getElementById('hdrThumb').addEventListener('click', () => {
        if (state.page === 'edit') resetView();
        else showPage('edit');
    });
    document.getElementById('exifTopBtn').addEventListener('click', openExifInfo);
    const hdrMoreBtn = document.getElementById('btnHdrMore');
    if (hdrMoreBtn) hdrMoreBtn.addEventListener('click', openHeaderMore);
    const layerFabBtn = document.getElementById('btnLayerDrawer');
    if (layerFabBtn) layerFabBtn.addEventListener('click', openLayerDrawer);
    document.querySelectorAll('[data-layer-drawer-close]').forEach((b) => {
        b.addEventListener('click', closeLayerDrawer);
    });
    document.getElementById('btnGrid').addEventListener('click', () => {
        gridOn = !gridOn;
        document.getElementById('btnGrid').classList.toggle('on', gridOn);
        placeGrid();
        hint(gridOn ? '参考线已开 · 拖动元素会吸附到三分线' : '参考线已关');
    });
    // 键盘收起 / 横竖屏切换 / 面板高度变化后，浮标要重新贴回照片右上角
    window.addEventListener('resize', () => { placeExifBadge(); });
    // 画布尺寸会随边距/比例/面板高度实时变，参考线要跟着照片走
    if (window.ResizeObserver) {
        new ResizeObserver(() => { if (gridOn) placeGrid(); }).observe(canvas);
    }
    const filmstripEl = document.getElementById('filmstrip');
    if (filmstripEl) {
        filmstripEl.addEventListener('click', (e) => {
            if (e.target.closest('[data-film-add]')) { importPhotos(); return; }
            const b = e.target.closest('[data-current]');
            if (b) selectCurrent(Number(b.dataset.current));
        });
    }

    // 我的页入口
    document.getElementById('btnOpenExport').addEventListener('click', openExportSheet);
    document.getElementById('btnShareStyle').addEventListener('click', openShareCodeModal);
    document.getElementById('btnImportStyle').addEventListener('click', openImportCodeModal);
    const mineDesignRow = document.getElementById('mineDesignRow');
    if (mineDesignRow) mineDesignRow.addEventListener('click', () => showPage('design'));
    // 设计室：模板 / 调色 / 照片库的统一入口
    const designSave = document.getElementById('btnDesignSave');
    if (designSave) designSave.addEventListener('click', () => {
        if (!state.template) { hint('先套一个风格再保存'); return; }
        openSaveStyleModal();
    });
    const designBody = document.getElementById('designBody');
    if (designBody) designBody.addEventListener('click', (e) => {
        const t = e.target;
        const my = t.closest('[data-design-my]');
        if (my) {
            // 从设计室套用：风格墙残留的搜索/收藏筛选会把手建风格藏起来，先清掉
            state.filter = '全部'; state.favOnly = false; state.query = '';
            applyMyStyle(Number(my.dataset.designMy));
            showPage('edit');
            render('style');
            return;
        }
        const mg = t.closest('[data-design-manage]');
        if (mg) { openMyStyleActions(Number(mg.dataset.designManage)); return; }
        const gr = t.closest('[data-design-grade]');
        if (gr) { showPage('edit'); applyGradePreset(Number(gr.dataset.designGrade)); return; }
        const gd = t.closest('[data-design-grade-del]');
        if (gd) {
            const i = Number(gd.dataset.designGradeDel);
            const p = gradePresets[i];
            gradePresets.splice(i, 1);
            saveGradePresets();
            renderDesign();
            if (p) hint(`已删除「${p.name}」`);
            return;
        }
        const ph = t.closest('[data-design-photo]');
        if (ph) { showPage('edit'); selectCurrent(Number(ph.dataset.designPhoto)); return; }
        if (t.closest('#btnDesignSave2')) {
            if (!state.template) { hint('先套一个风格再保存'); return; }
            openSaveStyleModal();
            return;
        }
        if (t.closest('#btnDesignImport')) { openImportCodeModal(); }
    });
    document.getElementById('mineProfileRow').addEventListener('click', openProfileModal);
    const signRow = document.getElementById('mineSignRow');
    if (signRow) signRow.addEventListener('click', openSignatureLibrary);
    const cacheRow = document.getElementById('mineCacheRow');
    if (cacheRow) cacheRow.addEventListener('click', openCacheModal);
    document.getElementById('mineFocalRow').addEventListener('click', toggleFocalType);
    document.getElementById('mineLogoRow').addEventListener('click', () => {
        showPage('edit');
        // 元素页不是独立 tab，是编辑 tab 下的一个子页；直接 render('element') 会掉回风格页
        state.tab = 'edit';
        state.editSub = 'element';
        render('edit');
        hint('点「＋ 导入图片 Logo」选图，或用文字做 Logo');
    });
    document.getElementById('btnUserTerms').addEventListener('click', () => openLegalModal('用户协议',
        '<b>使用范围</b>清框影是本地照片加框工具，供个人合法使用。导入的照片、调好的风格与署名都只处理在本机。'
        + '<b>你的内容</b>你保留照片与成片的所有权利。软件不上传照片、不要求账号，也不会替你发布内容。'
        + '<b>免责</b>软件按“现状”提供；请自行确认导出成片的使用场景符合当地法律与他人权利。'
        + '<b>反馈</b>问题与建议可通过项目 Issues 提出。'));
    document.getElementById('btnPrivacy').addEventListener('click', () => openLegalModal('隐私政策',
        '<b>照片与资料</b>照片、风格、昵称、头像与署名都在本机处理与保存，不上传本项目服务器。'
        + '<b>账号</b>没有账号体系，也不收集登录信息、分析数据或埋点。'
        + '<b>本机存储</b>设置、模板、头像等保存在应用数据目录；卸载时系统可能保留这些文件，需要可手动清除。'
        + '<b>网络</b>默认每天启动后最多向 GitHub 请求一次版本号（可在「我的 → 自动检查更新」里关闭，也可随时手动检查）；只读取版本信息，不上传照片或任何本机数据。只有你点「更新」时才会下载安装包，并校验 SHA-512 后交给系统安装器。分享码由你手动复制发给别人，是否发送完全由你决定。'
        + '<b>联系</b>隐私问题可通过项目 Issues 提出。'));
    document.getElementById('btnAbout').addEventListener('click', () => openLegalModal('关于我们',
        '<b>清框影</b>为摄影爱好者提供最好的边框。照片全程本地处理，不上传、不需要账号。'
        + '<b>版本</b>0.1.7 · 手机版内测。'
        + '<b>能力</b>风格墙、调色、拼图与切图、自定义署名与头像、分享码互通。'));
    document.getElementById('btnChangelog').addEventListener('click', () => {
        const list = Array.isArray(window.QF_CHANGELOG) ? window.QF_CHANGELOG : [];
        if (!list.length) { hint('暂无更新说明'); return; }
        // 数据里存 package.json 同款版本（0.1.0-mobile），展示时再收成用户看得懂的名字
        const verLabel = (v) => String(v || '').replace(/-mobile$/, ' · 手机版');
        const body = list.map((entry, i) => `<section class="cl-entry${i === 0 ? ' current' : ''}">`
            + `<div class="cl-head"><b>${esc(verLabel(entry.version))}</b><span>${esc(entry.date || '')}</span></div>`
            + (entry.groups || []).map((g) => `<div class="cl-group"><h4>${esc(g.title || '')}</h4>`
                + `<ul>${(g.items || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join('')
            + '</section>').join('');
        openStyleModal({
            title: '更新内容',
            body: `<div class="cl-list">${body}</div><p class="ctl-sub">离线内置，不联网。更多历史版本见项目主页 Releases。</p>`,
            actions: [{ label: '知道了', primary: true, onClick: () => closeStyleModal() }]
        });
    });

    // ── 更新检查：默认每天启动后最多查一次；手动检查忽略「跳过/每天」限制。
    // 只读取 version.json（版本、说明、APK 地址、SHA-512），不上传任何本机数据。
    const AUTO_KEY = 'qfm_auto_update';
    const LAST_KEY = 'qfm_update_checked';
    const SKIP_KEY = 'qfm_update_skipped';
    const DAY_MS = 24 * 60 * 60 * 1000;
    function autoUpdateMode() {
        const v = Store.get(AUTO_KEY, 'daily');
        return v === 'off' ? 'off' : 'daily';
    }
    function paintAutoUpdate() {
        const el = document.getElementById('autoUpdateSum');
        if (el) el.textContent = autoUpdateMode() === 'off' ? '已关闭' : '每天一次';
    }
    document.getElementById('btnAutoUpdate').addEventListener('click', () => {
        Store.set(AUTO_KEY, autoUpdateMode() === 'off' ? 'daily' : 'off');
        paintAutoUpdate();
        hint(autoUpdateMode() === 'off' ? '已关闭自动检查更新' : '已开启：每天启动后检查一次');
    });
    paintAutoUpdate();

    let checkSeq = 0;
    async function checkUpdateRun(force) {
        if (typeof window.qfsNative.checkUpdate !== 'function') {
            if (force) hint('当前版本不支持检查更新');
            return;
        }
        // 手动点不要排队：立即重查；旧的那次请求回来时会被序号丢弃，
        // 否则自动检查联网慢时按钮会像没反应一样。
        const seq = ++checkSeq;
        const sum = document.getElementById('updateSum');
        if (sum) sum.textContent = '正在检查…';
        let r;
        try {
            r = (await window.qfsNative.checkUpdate()) || { ok: false, error: '无响应', url: '' };
        } catch (e) {
            r = { ok: false, error: String((e && e.message) || e), url: '' };
        }
        if (seq !== checkSeq) return;
        // 失败时不要把「上次检查时间」写掉：否则一次断网就会让自动检查沉默一整天
        if (r && r.ok) Store.set(LAST_KEY, String(Date.now()));
        if (sum) sum.textContent = r.ok
            ? (r.hasUpdate ? `发现新版本 ${r.latest}`
                : r.pending ? `新版本 ${r.latest} 即将发布`
                : `已是最新 v${r.current}`)
            : '检查失败 · 可去 Releases 看';
        if (!force) {
            // 自动检查：无更新 / 失败 / 已跳过该版本时静默，不打扰用户
            if (!r.ok || !r.hasUpdate || Store.get(SKIP_KEY, '') === r.latest) return;
        }
        const body = r.ok
            ? `<p class="panel-note">当前版本 <b>v${esc(r.current || '0.1.0')}</b>，最新版本 <b>v${esc(r.latest || r.current || '—')}</b>。</p>`
                + (r.pending
                    ? '<p class="panel-note">新版本即将发布，安装包还没上架。请稍后再来检查，或先去 Releases 看看。</p>'
                    : r.hasUpdate
                    ? `<p class="panel-note">${esc(r.note || '有新版本可下载')}</p>`
                        + (r.canDownload
                            ? '<p class="panel-note">点「更新」下载安装包，校验 SHA-512 通过后交给系统安装器。</p>'
                            : '<p class="panel-note">当前版本清单未提供校验值，请打开 Releases 手动下载。</p>')
                    : '<p class="panel-note">没有新更新需要下载，当前已是最新版本。</p>'
                        + '<p class="panel-note">新版本通过 GitHub Releases 分发，应用商店里的版本可能滞后。</p>')
            : `<p class="panel-note">暂时无法连接版本服务器（${esc(r.error || '网络不可用')}）。可以打开 Releases 页面查看。</p>`;
        const acts = [{ label: '关闭', onClick: () => closeStyleModal() }];
        if (r.ok && r.hasUpdate) {
            if (r.canDownload) acts.push({ label: '更新', primary: true, onClick: async () => {
                closeStyleModal();
                // 原生下载没有分段进度回调，显示不确定进度而不是卡在 0%
                showProgress('正在下载更新…');
                let d;
                try { d = await window.qfsNative.downloadUpdate(r); }
                catch (e) { d = { ok: false, error: String((e && e.message) || e) }; }
                hideProgress();
                if (d && d.ok) hint(d.mode === 'browser'
                    ? '已打开发布页，请手动下载安装' : '已交给系统安装器，请确认安装');
                else hint(d && d.fallback
                    ? ((d && d.error) || '安装包暂未上架，已打开发布页')
                    : '更新失败：' + ((d && d.error) || '未知错误'), 4800);
            } });
            else acts.push({ label: '打开 Releases', primary: true, onClick: () => {
                window.qfsNative.openExternal(r.url);
                closeStyleModal();
            } });
            acts.push({ label: '稍后', onClick: () => closeStyleModal() });
            acts.push({ label: '跳过此版本', onClick: () => {
                Store.set(SKIP_KEY, String(r.latest || ''));
                closeStyleModal();
                hint(`已跳过 v${r.latest || ''}，下个版本才会再提醒`);
            } });
        } else if (!r.ok || !r.hasUpdate) {
            acts.push({ label: '打开 Releases', primary: true, onClick: () => {
                window.qfsNative.openExternal(r.url);
                closeStyleModal();
            } });
        }
        openStyleModal({ title: '检查更新', body, actions: acts });
    }
    function autoCheckOnBoot() {
        if (autoUpdateMode() !== 'daily') return;
        // 导出/导入途中不要弹更新框，忙完再补一次检查
        if (state.exporting || state.importing) { setTimeout(autoCheckOnBoot, 10000); return; }
        const last = Number(Store.get(LAST_KEY, '0')) || 0;
        if (last && Date.now() - last < DAY_MS) return;
        checkUpdateRun(false);
    }
    document.getElementById('btnCheckUpdate').addEventListener('click', () => checkUpdateRun(true));
    setTimeout(autoCheckOnBoot, 1500);

    // 分屏对比：原图与当前效果并排，中线可拖动；与「长按看原图」互不冲突。
    // 覆盖层必须严格贴住 canvas 的显示框（stage 是 flex 居中，画布可能比 stage 小），
    // 原图也只画在引擎记录的 _photoRect 里，不能拉伸整张画布——否则对比时原图会被拉变形。
    let splitCompare = false, splitAt = 0.5, lastCompareSig = '';
    let splitDrag = false, splitPointer = null;
    const stageEl = document.getElementById('stage');
    const cmpWrap = document.createElement('div');
    cmpWrap.id = 'compareWrap';
    cmpWrap.hidden = true;
    cmpWrap.innerHTML = '<canvas id="compareOrig"></canvas><div id="compareHandle" aria-label="拖动对比"><span></span></div>';
    stageEl.appendChild(cmpWrap);
    // 按钮在顶栏（画布上放浮动按钮会压住照片），这里只取引用
    const cmpBtn = document.getElementById('btnSplitCompare');
    const compareOrig = document.getElementById('compareOrig');
    const compareHandle = document.getElementById('compareHandle');
    function applySplit() {
        const pct = Math.round(splitAt * 100);
        compareOrig.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
        compareHandle.style.left = pct + '%';
    }
    function syncCompareBox() {
        if (!cmpWrap || !canvas) return;
        let left = canvas.offsetLeft, top = canvas.offsetTop;
        const op = canvas.offsetParent;
        if (op && op !== stageEl) {
            const pr = op.getBoundingClientRect(), sr = stageEl.getBoundingClientRect();
            left += pr.left - sr.left;
            top += pr.top - sr.top;
        }
        cmpWrap.style.left = left + 'px';
        cmpWrap.style.top = top + 'px';
        cmpWrap.style.width = canvas.offsetWidth + 'px';
        cmpWrap.style.height = canvas.offsetHeight + 'px';
        cmpWrap.style.transformOrigin = 'center center';
        cmpWrap.style.transform = canvas.style.transform || 'none';
    }
    function compareSignature() {
        const r = A._photoRect;
        return [
            state.image && state.image.name, state.image && state.image.srcW, state.image && state.image.srcH,
            canvas.width, canvas.height, A._canvasBaseW, A._canvasBaseH,
            r ? [r.x, r.y, r.w, r.h].join(',') : ''
        ].join('|');
    }
    function drawCover(g, img, x, y, w, h, iw, ih) {
        const k = Math.max(w / Math.max(1, iw), h / Math.max(1, ih));
        const dw = iw * k, dh = ih * k;
        g.save();
        g.beginPath(); g.rect(x, y, w, h); g.clip();
        g.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
        g.restore();
    }
    function drawContain(g, img, x, y, w, h, iw, ih) {
        const k = Math.min(w / Math.max(1, iw), h / Math.max(1, ih));
        const dw = iw * k, dh = ih * k;
        g.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    }
    function drawCompareOrig() {
        if (!splitCompare || !state.image || !state.image.el || !canvas.width || !canvas.height) return;
        syncCompareBox();
        compareOrig.width = canvas.width;
        compareOrig.height = canvas.height;
        const g = compareOrig.getContext('2d');
        g.clearRect(0, 0, compareOrig.width, compareOrig.height);
        const img = state.image.el;
        const iw = img.naturalWidth || img.width || 0;
        const ih = img.naturalHeight || img.height || 0;
        if (!iw || !ih) return;
        const baseW = Math.max(1, A._canvasBaseW || canvas.width);
        const baseH = Math.max(1, A._canvasBaseH || canvas.height);
        const sx = compareOrig.width / baseW, sy = compareOrig.height / baseH;
        const r = A._photoRect;
        if (r && r.w > 0 && r.h > 0) {
            drawCover(g, img, r.x * sx, r.y * sy, r.w * sx, r.h * sy, iw, ih);
        } else {
            drawContain(g, img, 0, 0, compareOrig.width, compareOrig.height, iw, ih);
        }
        applySplit();
        lastCompareSig = compareSignature();
    }
    function refreshSplitCompare() {
        if (!splitCompare) return;
        syncCompareBox();
        if (compareSignature() !== lastCompareSig) drawCompareOrig();
    }
    window.__qfSyncCompareBox = syncCompareBox;
    window.__qfRefreshCompare = refreshSplitCompare;
    function closeSplitCompare() {
        if (!splitCompare) return;
        if (splitDrag) endSplit();
        splitCompare = false;
        cmpWrap.hidden = true;
        cmpBtn.classList.remove('active');
        lastCompareSig = '';
    }
    cmpBtn.addEventListener('click', () => {
        if (!state.image) { hint('先导入照片'); return; }
        splitCompare = !splitCompare;
        cmpWrap.hidden = !splitCompare;
        cmpBtn.classList.toggle('active', splitCompare);
        if (splitCompare) { drawCompareOrig(); hint('拖动中线对比原图与效果'); }
        else { lastCompareSig = ''; }
    });
    function moveSplit(e) {
        if (!splitDrag || (splitPointer != null && e.pointerId !== splitPointer)) return;
        const r = cmpWrap.getBoundingClientRect();
        splitAt = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
        applySplit();
    }
    function endSplit(e) {
        if (splitPointer != null && e && e.pointerId !== splitPointer) return;
        splitDrag = false;
        splitPointer = null;
        window.removeEventListener('pointermove', moveSplit);
        window.removeEventListener('pointerup', endSplit);
        window.removeEventListener('pointercancel', endSplit);
    }
    compareHandle.addEventListener('pointerdown', (e) => {
        if (!splitCompare) return;
        splitDrag = true;
        splitPointer = e.pointerId;
        try { compareHandle.setPointerCapture(e.pointerId); } catch (_) {}
        // 用 window 级监听兜底：某些 WebView 里 setPointerCapture 对透明窄条不稳定
        window.addEventListener('pointermove', moveSplit);
        window.addEventListener('pointerup', endSplit);
        window.addEventListener('pointercancel', endSplit);
        e.preventDefault();
        e.stopPropagation();
    });
    window.addEventListener('resize', () => { if (splitCompare) refreshSplitCompare(); });

    // 用户头像：加载本机头像，换头像后重绘预览（引擎读 window.__qfsAvatarImg）
    if (window.QF_Avatar) window.QF_Avatar.bind({ onChange: () => renderPreview(true), hint });

    // 有引擎时先用它，否则降级自绘
    if (typeof window.__render !== 'function') paintFallback();
    updateEmpty();
    render('style');
    updateUndoUI();
    showPage('home');
    // 测试和「我的」页可以查当前机型的照片上限
    A.photoCap = photoCap;
    // 画布标尺：DOM 已就绪，先按本机保存的开关初始化；等照片/页签变化再决定可见性
    if (typeof A.initRulers === 'function') A.initRulers();
    // ACR 色表：app-acr.js 加载时已在后台解码；就绪后把当前图按真实表重烘一次。
    // 不用桌面的 App.ensureAcrTables()：它会在空闲时烘全分辨率（手机 24MP 原图太贵），
    // 这里只重烘 1600px 的 low 预览，全尺寸仍留给导出前 ensureFullGrade 懒烘。
    (function warmAcrForMobile() {
        const Q = window.QfsAcr;
        if (!Q || typeof Q.ensure !== 'function') return;
        Q.ensure().then((ok) => {
            if (!ok || !state.image) return;
            if (typeof A.invalidateGrade === 'function') A.invalidateGrade(state.image);
            if (typeof A.rebuildGrade === 'function') A.rebuildGrade('low');
            renderPreviewSoon();
        }).catch(() => {});
    })();
    window.QF_MOBILE_READY = true;
    // 退到后台 / 切页面时立刻落盘，别等 700ms 的防抖（系统可能直接杀进程）
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            saveDraft();
            if (state.exporting) state.exportInterrupted = true;
        } else {
            // 系统会在切后台时自动释放 Wake Lock；回到前台且还在导出就重新申请
            if (state.exporting) acquireWakeLock();
            if (state.exportInterrupted && state.exporting) {
                state.exportInterrupted = false;
                hint('刚才切到后台，导出可能已暂停；请保持在前台直到完成', 6000);
            } else {
                state.exportInterrupted = false;
            }
        }
    });
    window.addEventListener('pagehide', saveDraft);
    restoreDraft();
})();
