'use strict';
/* 手机版桌面对齐控件：局部蒙版调色。
 *
 * 字段（grade.masks）与烘焙引擎 app-grade.js + app-mask.js 已完成，
 * 手机版此前只是没有入口。本模块只生成控件、管理画布叠层、把 patch 交给调用方。
 * 纯算法（newMask/sanitizeMasks/render）来自桌面同源脚本 app-mask.js。
 */
(function () {
    const TYPES = [
        { k: 'linear', label: '渐变' }, { k: 'radial', label: '椭圆' },
        { k: 'brush', label: '画笔' }, { k: 'lum', label: '亮度' },
        { k: 'color', label: '颜色' }
    ];
    const MODES = [
        { k: 'new', label: '新建' }, { k: 'add', label: '添加' },
        { k: 'subtract', label: '减去' }, { k: 'intersect', label: '相交' }
    ];
    // 每种选区都要告诉用户「在照片上怎么拖」，否则线性蒙版添加后一片空白
    const HINTS = {
        linear: '空白处拖出方向；拖两端调过渡，拖线身移动',
        radial: '拖内部移动、拖边缘缩放、外侧圆点旋转',
        brush: '在照片上涂抹；Alt / 右键擦除',
        lum: '拖下面「暗部 / 亮部阈值」选区',
        color: '拖下面「色相 / 容差」选区'
    };
    const PARAMS = [
        { k: 'exp', label: '曝光', min: -5, max: 5, step: 0.01 },
        { k: 'con', label: '对比度', min: -100, max: 100, step: 1 },
        { k: 'sat', label: '饱和度', min: -100, max: 100, step: 1 },
        { k: 'vib', label: '自然饱和度', min: -100, max: 100, step: 1 },
        { k: 'temp', label: '色温', min: -100, max: 100, step: 1 },
        { k: 'tint', label: '色调', min: -100, max: 100, step: 1 },
        { k: 'hi', label: '高光', min: -100, max: 100, step: 1 },
        { k: 'sh', label: '阴影', min: -100, max: 100, step: 1 },
        { k: 'white', label: '白色', min: -100, max: 100, step: 1 },
        { k: 'black', label: '黑色', min: -100, max: 100, step: 1 },
        { k: 'gam', label: '中间调', min: -100, max: 100, step: 1 }
    ];

    let onPatch = () => {};
    let getGrade = () => ({});
    let notify = () => {};
    let panelRef = null, canvas = null, overlay = null, appRef = null;
    let sel = -1;
    let drawing = null;
    let copied = null;

    const clone = (o) => (o == null ? null : JSON.parse(JSON.stringify(o)));
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    const QM = () => window.QfsMask;

    // 必须返回原数组引用：patchMask / 画布拖动先改对象再 commit，
    // 若这里返回 sanitize 的深拷贝，改的是另一份对象，写回会静默丢失。
    // 引擎 setGrade() 自己会 sanitize，UI 侧拿到的数据已经是干净的。
    function masks() {
        const g = getGrade();
        return Array.isArray(g && g.masks) ? g.masks : [];
    }
    function current() {
        const list = masks();
        return sel >= 0 && sel < list.length ? list[sel] : null;
    }
    function commit(list, active) {
        sel = active == null ? sel : active;
        onPatch({ masks: list });
        draw();
    }
    function row(label, key, min, max, step, value, badge) {
        return `<div class="grade-row"><label>${label}</label>`
            + `<input type="range" data-mask-p="${key}" min="${min}" max="${max}" step="${step}" value="${value}">`
            + `<output data-mask-out="${key}">${value}</output></div>`;
    }

    function html(g) {
        const list = masks();
        const rows = list.map((m, i) => {
            const t = TYPES.find((x) => x.k === m.type) || { label: m.type };
            const mode = MODES.find((x) => x.k === m.mode) || { label: m.mode };
            return `<div class="mask-item${i === sel ? ' active' : ''}" data-mask-i="${i}">`
                + `<div class="mask-item-head">`
                + `<button type="button" class="mask-eye" data-mask-toggle="${i}" aria-label="${m.on ? '停用' : '启用'}">${m.on ? '◉' : '○'}</button>`
                + `<span class="mask-item-name">${i + 1}. ${t.label}${mode.k !== 'new' ? ' · ' + mode.label : ''}</span>`
                + `<button type="button" class="mask-del" data-mask-del="${i}" aria-label="删除">×</button>`
                + `</div><small class="mask-hint">${HINTS[m.type] || ''}</small></div>`;
        }).join('');
        const m = current() || {};
        const sh = m.shape || {};
        const p = m.p || {};
        const typeRows = m.type === 'radial'
            ? row('方向', '_rot', 0, 360, 1, num(sh.rot, 0))
            : m.type === 'brush'
                ? row('笔刷大小', '_size', 2, 80, 1, num(sh.size, 18))
                : m.type === 'lum'
                    ? row('暗部阈值', '_lo', 0, 95, 1, num(sh.lo, 0))
                        + row('亮部阈值', '_hi', 5, 100, 1, num(sh.hi, 45))
                    : m.type === 'color'
                        ? row('色相', '_hue', 0, 360, 1, num(sh.h, 210))
                            + row('容差', '_tol', 3, 90, 1, num(sh.tol, 28))
                            + row('最低饱和', '_minS', 0, 90, 1, num(sh.minS, 12))
                        : '';
        // 容器必须始终存在：html() 先于 bind() 执行，此时还没有选中蒙版。
        // 若这里不渲染 #maskOpts，后面 syncOpts() 找不到节点，加蒙版后参数滑块永远出不来。
        const opts = `<div class="mask-opts" id="maskOpts">${m.id ? `
                <div class="grade-row"><label>羽化</label><input type="range" data-mask-opt="feather" min="0" max="100" step="1" value="${num(m.feather, 50)}"><output data-mask-out="feather">${num(m.feather, 50)}</output></div>
                <div class="grade-row"><label>浓度</label><input type="range" data-mask-opt="density" min="0" max="100" step="1" value="${num(m.density, 100)}"><output data-mask-out="density">${num(m.density, 100)}</output></div>
                <div class="chips">${MODES.map((x) => `<button type="button" class="chip${m.mode === x.k ? ' active' : ''}" data-mask-mode="${x.k}">${x.label}</button>`).join('')}</div>
                <div class="chips"><button type="button" class="chip${m.inv ? ' active' : ''}" data-mask-inv="1">反相</button></div>
                ${typeRows}
                <div class="mask-params">${PARAMS.map((f) => row(f.label, f.k, f.min, f.max, f.step, num(p[f.k], 0))).join('')}</div>
            ` : '<p class="ctl-sub">选一种选区，再在照片上拖出范围；默认零参数，拖下面滑块才生效。</p>'}</div>`;
        return `<details class="ctl-group" open><summary>蒙版 · 局部调色</summary>
            <div class="chips">${TYPES.map((x) => `<button type="button" class="chip" data-mask-type="${x.k}">＋${x.label}</button>`).join('')}</div>
            <div class="mask-list">${rows || '<span class="ctl-sub">还没有蒙版</span>'}</div>
            <div class="puzzle-acts"><button type="button" id="btnMaskCopyM">复制</button><button type="button" id="btnMaskPasteM">粘贴</button><button type="button" id="btnMaskDelM">删除当前</button></div>
            ${opts}
        </details>`;
    }

    function refreshList() {
        if (!panelRef) return;
        const box = panelRef.querySelector('.mask-list');
        if (!box) return;
        const list = masks();
        box.innerHTML = list.map((m, i) => {
            const t = TYPES.find((x) => x.k === m.type) || { label: m.type };
            const mode = MODES.find((x) => x.k === m.mode) || { label: m.mode };
            return `<div class="mask-item${i === sel ? ' active' : ''}" data-mask-i="${i}">`
                + `<div class="mask-item-head">`
                + `<button type="button" class="mask-eye" data-mask-toggle="${i}">${m.on ? '◉' : '○'}</button>`
                + `<span class="mask-item-name">${i + 1}. ${t.label}${mode.k !== 'new' ? ' · ' + mode.label : ''}</span>`
                + `<button type="button" class="mask-del" data-mask-del="${i}">×</button>`
                + `</div><small class="mask-hint">${HINTS[m.type] || ''}</small></div>`;
        }).join('') || '<span class="ctl-sub">还没有蒙版</span>';
        bindList();
    }
    function bindList() {
        if (!panelRef) return;
        panelRef.querySelectorAll('[data-mask-toggle]').forEach((b) => {
            b.addEventListener('click', (e) => {
                e.stopPropagation();
                const i = Number(b.dataset.maskToggle), list = masks();
                if (!list[i]) return;
                list[i].on = list[i].on ? 0 : 1;
                commit(list, i);
                refreshList(); syncOpts();
            });
        });
        panelRef.querySelectorAll('[data-mask-del]').forEach((b) => {
            b.addEventListener('click', (e) => {
                e.stopPropagation();
                const i = Number(b.dataset.maskDel), list = masks();
                list.splice(i, 1);
                commit(list, Math.max(0, Math.min(i, list.length - 1)));
                refreshList(); syncOpts();
            });
        });
        panelRef.querySelectorAll('[data-mask-i]').forEach((x) => {
            x.addEventListener('click', () => {
                sel = Number(x.dataset.maskI);
                refreshList(); syncOpts(); draw();
            });
        });
    }
    function syncOpts() {
        if (!panelRef) return;
        const box = panelRef.querySelector('#maskOpts');
        if (!box) return;
        const m = current();
        if (!m) { box.innerHTML = '<p class="ctl-sub">选一种选区，再在照片上拖出范围；默认零参数，拖下面滑块才生效。</p>'; return; }
        const sh = m.shape || {}, p = m.p || {};
        const typeRows = m.type === 'radial'
            ? row('方向', '_rot', 0, 360, 1, num(sh.rot, 0))
            : m.type === 'brush'
                ? row('笔刷大小', '_size', 2, 80, 1, num(sh.size, 18))
                : m.type === 'lum'
                    ? row('暗部阈值', '_lo', 0, 95, 1, num(sh.lo, 0)) + row('亮部阈值', '_hi', 5, 100, 1, num(sh.hi, 45))
                    : m.type === 'color'
                        ? row('色相', '_hue', 0, 360, 1, num(sh.h, 210)) + row('容差', '_tol', 3, 90, 1, num(sh.tol, 28)) + row('最低饱和', '_minS', 0, 90, 1, num(sh.minS, 12))
                        : '';
        box.innerHTML = `<div class="grade-row"><label>羽化</label><input type="range" data-mask-opt="feather" min="0" max="100" step="1" value="${num(m.feather, 50)}"><output data-mask-out="feather">${num(m.feather, 50)}</output></div>
            <div class="grade-row"><label>浓度</label><input type="range" data-mask-opt="density" min="0" max="100" step="1" value="${num(m.density, 100)}"><output data-mask-out="density">${num(m.density, 100)}</output></div>
            <div class="chips">${MODES.map((x) => `<button type="button" class="chip${m.mode === x.k ? ' active' : ''}" data-mask-mode="${x.k}">${x.label}</button>`).join('')}</div>
            <div class="chips"><button type="button" class="chip${m.inv ? ' active' : ''}" data-mask-inv="1">反相</button></div>
            ${typeRows}
            <div class="mask-params">${PARAMS.map((f) => row(f.label, f.k, f.min, f.max, f.step, num(p[f.k], 0))).join('')}</div>`;
        bindOpts();
    }
    function patchMask(k, v) {
        const list = masks(), m = sel >= 0 ? list[sel] : null;
        if (!m) return;
        if (k === 'feather' || k === 'density' || k === 'inv' || k === 'mode') m[k] = v;
        else if (k.indexOf('_') === 0) {
            const key = k.slice(1);
            const map = { rot: 'rot', size: 'size', lo: 'lo', hi: 'hi', hue: 'h', tol: 'tol', minS: 'minS' };
            if (map[key]) m.shape[map[key]] = v;
        } else m.p[k] = v;
        const out = panelRef && panelRef.querySelector(`[data-mask-out="${k}"]`);
        if (out) out.textContent = String(v);
        commit(list, sel);
    }
    function bindOpts() {
        if (!panelRef) return;
        panelRef.querySelectorAll('[data-mask-opt]').forEach((el) => {
            el.addEventListener('input', () => patchMask(el.dataset.maskOpt, num(el.value, 0)));
        });
        panelRef.querySelectorAll('[data-mask-p]').forEach((el) => {
            el.addEventListener('input', () => patchMask(el.dataset.maskP, num(el.value, 0)));
        });
        panelRef.querySelectorAll('[data-mask-mode]').forEach((b) =>
            b.addEventListener('click', () => {
                patchMask('mode', b.dataset.maskMode);
                syncOpts(); refreshList();
            }));
        const inv = panelRef.querySelector('[data-mask-inv]');
        if (inv) inv.addEventListener('click', () => {
            patchMask('inv', current() && current().inv ? 0 : 1);
            syncOpts();
        });
    }

    function bind(panel, patch, get, opts) {
        panelRef = panel;
        onPatch = patch; getGrade = get;
        appRef = (opts && opts.app) || window.App || null;
        canvas = (opts && opts.canvas) || document.getElementById('previewCanvas');
        overlay = (opts && opts.overlay) || document.getElementById('maskOverlay');
        // 提示一律走全局 qfHint：bind 可能在面板重建时被多次调用，
        // 闭包里的 notify 容易变成旧的空实现，导致加了蒙版却没有 toast。
        const baseNotify = (opts && opts.notify) || (() => {});
        notify = (s) => {
            if (typeof window.qfHint === 'function') window.qfHint(s);
            else baseNotify(s);
        };
        sel = masks().length ? Math.min(sel, masks().length - 1) : -1;
        // 面板重建/切页签后不能再留着上一次的「待新建」状态，
        // 否则回到画布随手一按就会莫名画出新蒙版。
        drawing = null;
        bindList(); bindOpts();
        panel.querySelectorAll('[data-mask-type]').forEach((b) => {
            b.addEventListener('click', () => {
                const t = b.dataset.maskType;
                if (!QM() || !QM().newMask) { notify('蒙版模块未就绪'); return; }
                const m = QM().newMask(t);
                const list = masks(); list.push(m);
                commit(list, list.length - 1);
                refreshList(); syncOpts(); draw();
                const label = (TYPES.find((x) => x.k === t) || {}).label || '蒙版';
                notify('已加' + label + '蒙版 · ' + (HINTS[t] || '在照片上拖出范围'));
                if (t === 'lum' || t === 'color') drawing = null;
                else drawing = { mode: 'new', type: t };
            });
        });
        const cp = panel.querySelector('#btnMaskCopyM');
        if (cp) cp.addEventListener('click', () => {
            const m = current();
            copied = m ? clone(m) : null;
            notify(copied ? '已复制蒙版' : '先选中一个蒙版');
        });
        const ps = panel.querySelector('#btnMaskPasteM');
        if (ps) ps.addEventListener('click', () => {
            if (!copied) { notify('先复制一个蒙版'); return; }
            const m = QM() && QM().newMask ? QM().newMask(copied.type) : clone(copied);
            Object.assign(m, clone(copied));
            if (QM() && QM().sanitizeMask) m = QM().sanitizeMask(m);
            m.id = 'mk' + Date.now().toString(36);
            const list = masks(); list.push(m);
            commit(list, list.length - 1);
            refreshList(); syncOpts(); draw();
            notify('已粘贴蒙版');
        });
        const dl = panel.querySelector('#btnMaskDelM');
        if (dl) dl.addEventListener('click', () => {
            const list = masks();
            if (!list.length) return;
            list.splice(Math.max(0, sel), 1);
            commit(list, Math.max(0, Math.min(sel, list.length - 1)));
            refreshList(); syncOpts(); draw();
        });
        bindCanvas();
        draw();
    }

    // 画布交互：捕获阶段接管，只在「刚建好形状蒙版」时吃掉事件。
    // 亮度/颜色靠滑块选区，不需要在画布上拖。
    const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
    // 蒙版坐标必须和桌面引擎同口径：相对于「照片矩形」，不是整张画布。
    // 相框/留白/圆角都会让画布比照片大，用画布口径画出来的范围会整体偏移。
    function photoGeom() {
        const pr = appRef && appRef._photoRect;
        const bw = appRef && appRef._canvasBaseW, bh = appRef && appRef._canvasBaseH;
        if (pr && pr.w > 0 && pr.h > 0 && bw > 0 && bh > 0) {
            return { pr, baseW: bw, baseH: bh };
        }
        return null;
    }
    function rel(e) {
        const r = canvas.getBoundingClientRect();
        const g = photoGeom();
        if (!g) {
            return { x: clamp01((e.clientX - r.left) / Math.max(1, r.width)),
                y: clamp01((e.clientY - r.top) / Math.max(1, r.height)) };
        }
        // 屏幕 → 画布基准坐标 → 照片归一化坐标
        const bx = (e.clientX - r.left) / Math.max(1, r.width) * g.baseW;
        const by = (e.clientY - r.top) / Math.max(1, r.height) * g.baseH;
        return {
            x: clamp01((bx - g.pr.x) / Math.max(1, g.pr.w)),
            y: clamp01((by - g.pr.y) / Math.max(1, g.pr.h))
        };
    }
    // 照片归一化坐标 → 屏幕坐标（命中容差必须在 CSS 像素里算）
    function toClient(p) {
        const r = canvas.getBoundingClientRect();
        const g = photoGeom();
        if (!g) return { x: r.left + p.x * r.width, y: r.top + p.y * r.height };
        return {
            x: r.left + (g.pr.x + p.x * g.pr.w) / Math.max(1, g.baseW) * r.width,
            y: r.top + (g.pr.y + p.y * g.pr.h) / Math.max(1, g.baseH) * r.height
        };
    }
    function dist2(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
    function distToLine(p, s) {
        const a = toClient({ x: num(s.x1, 0.5), y: num(s.y1, 0.08) });
        const b = toClient({ x: num(s.x2, 0.5), y: num(s.y2, 0.62) });
        const q = toClient(p);
        const dx = b.x - a.x, dy = b.y - a.y;
        const len2 = dx * dx + dy * dy || 1e-6;
        let t = ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy);
    }
    // 点到旋转椭圆的单位圆距离：<1 内部，≈1 边缘
    function radialDist(p, s) {
        const rot = num(s.rot, 0) * Math.PI / 180;
        const px = (p.x - num(s.cx, 0.5)) / Math.max(0.02, num(s.rx, 0.34));
        const py = (p.y - num(s.cy, 0.42)) / Math.max(0.02, num(s.ry, 0.28));
        const cos = Math.cos(rot), sin = Math.sin(rot);
        return Math.hypot(px * cos + py * sin, -px * sin + py * cos);
    }
    function hitExisting(m, p) {
        const s = m.shape || {};
        if (m.type === 'brush') return 'paint';
        if (m.type === 'linear') {
            if (dist2(toClient(p), toClient({ x: num(s.x1, 0.5), y: num(s.y1, 0.08) })) <= 14) return 'p1';
            if (dist2(toClient(p), toClient({ x: num(s.x2, 0.5), y: num(s.y2, 0.62) })) <= 14) return 'p2';
            if (distToLine(p, s) <= 14) return 'move';
            return null;
        }
        if (m.type === 'radial') {
            const rr = radialDist(p, s);
            if (rr < 0.88) return 'move';
            if (rr <= 1.16) return 'edge';
        }
        return null;
    }
    function applyEdit(m, d, p) {
        const o = d.orig || {};
        if (d.type === 'brush') {
            m.shape.strokes = m.shape.strokes || [];
            m.shape.strokes.push([p.x, p.y]);
            return;
        }
        if (d.type === 'linear') {
            if (d.action === 'p1') { m.shape.x1 = clamp01(p.x); m.shape.y1 = clamp01(p.y); }
            else if (d.action === 'p2') { m.shape.x2 = clamp01(p.x); m.shape.y2 = clamp01(p.y); }
            else {
                const dx = p.x - d.start.x, dy = p.y - d.start.y;
                m.shape.x1 = clamp01(num(o.x1, 0.5) + dx);
                m.shape.y1 = clamp01(num(o.y1, 0.08) + dy);
                m.shape.x2 = clamp01(num(o.x2, 0.5) + dx);
                m.shape.y2 = clamp01(num(o.y2, 0.62) + dy);
            }
        } else if (d.type === 'radial') {
            if (d.action === 'move') {
                m.shape.cx = clamp01(num(o.cx, 0.5) + (p.x - d.start.x));
                m.shape.cy = clamp01(num(o.cy, 0.42) + (p.y - d.start.y));
            } else {
                const a = radialDist(d.start, o), b = radialDist(p, o);
                if (a > 0.05) {
                    const f = Math.max(0.15, Math.min(4, b / a));
                    m.shape.rx = Math.max(0.04, Math.min(1.5, num(o.rx, 0.34) * f));
                    m.shape.ry = Math.max(0.04, Math.min(1.5, num(o.ry, 0.28) * f));
                }
            }
        }
    }
    function bindCanvas() {
        if (!canvas || canvas.dataset.maskBound) return;
        canvas.dataset.maskBound = '1';
        // 只在调色页接管画布：切到风格/版式后手指落在蒙版区域也不该被它抢走，
        // 否则照片推不动、画面也平移不了，还看不出原因。
        const onGradeTab = () => {
            const b = document.querySelector('#tabs .tab.active');
            return !!b && b.dataset.tab === 'grade';
        };
        canvas.addEventListener('pointerdown', (e) => {
            if (!onGradeTab()) return;
            const m = current();
            if (!m) return;
            const p = rel(e);
            if (drawing) {
                // 刚点了「＋某蒙版」：在照片上拖出新形状
                if (m.type === 'brush') {
                    m.shape.strokes = m.shape.strokes || [];
                    m.shape.strokes.push([p.x, p.y]);
                    drawing = { mode: 'paint', type: 'brush', pointer: e.pointerId };
                } else {
                    drawing = { mode: 'shape', type: m.type, start: p, pointer: e.pointerId };
                }
            } else {
                // 已有蒙版：抓端点 / 抓线身 / 抓形状内部或边缘来修改
                const action = hitExisting(m, p);
                if (!action) return;
                drawing = { mode: 'edit', action, type: m.type, start: p,
                    orig: clone(m.shape) || {}, pointer: e.pointerId };
            }
            try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
            e.stopPropagation(); e.preventDefault();
        }, true);
        canvas.addEventListener('pointermove', (e) => {
            if (!drawing || drawing.pointer !== e.pointerId) return;
            const p = rel(e), m = current();
            if (!m) return;
            if (drawing.mode === 'edit') {
                applyEdit(m, drawing, p);
            } else if (drawing.mode === 'paint') {
                m.shape.strokes.push([p.x, p.y]);
            } else if (drawing.mode === 'shape') {
                const a = drawing.start;
                if (m.type === 'linear') {
                    m.shape.x1 = a.x; m.shape.y1 = a.y; m.shape.x2 = p.x; m.shape.y2 = p.y;
                } else if (m.type === 'radial') {
                    const cx = (a.x + p.x) / 2, cy = (a.y + p.y) / 2;
                    m.shape.cx = cx; m.shape.cy = cy;
                    m.shape.rx = Math.max(0.04, Math.abs(p.x - a.x) / 2);
                    m.shape.ry = Math.max(0.04, Math.abs(p.y - a.y) / 2);
                }
            }
            draw();
            e.stopPropagation(); e.preventDefault();
        }, true);
        const done = (e) => {
            if (!drawing || drawing.pointer !== e.pointerId) return;
            const edited = drawing.mode === 'edit' ? drawing.action : '';
            drawing = null;
            const list = masks();
            commit(list, sel);
            draw();
            if (edited) notify('已调整蒙版 · 松手生效');
            e.stopPropagation();
        };
        canvas.addEventListener('pointerup', done, true);
        canvas.addEventListener('pointercancel', done, true);
    }
    function isDrawing() { return !!drawing; }

    function place() {
        if (!overlay || !canvas) return;
        const st = document.getElementById('stage');
        if (!st) return;
        const sr = st.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
        if (!cr.width || !cr.height) { overlay.hidden = true; return; }
        overlay.hidden = false;
        overlay.style.left = Math.round(cr.left - sr.left) + 'px';
        overlay.style.top = Math.round(cr.top - sr.top) + 'px';
        overlay.style.width = Math.round(cr.width) + 'px';
        overlay.style.height = Math.round(cr.height) + 'px';
        if (overlay.width !== Math.round(cr.width) || overlay.height !== Math.round(cr.height)) {
            overlay.width = Math.round(cr.width);
            overlay.height = Math.round(cr.height);
        }
    }
    function draw() {
        if (!overlay || !canvas) return;
        place();
        const g = overlay.getContext('2d');
        g.clearRect(0, 0, overlay.width, overlay.height);
        const W = overlay.width, H = overlay.height;
        // 覆盖层贴在画布视觉矩形上；照片矩形换算到覆盖层像素的比例
        const geom = photoGeom();
        const k = geom ? W / Math.max(1, geom.baseW) : 1;
        const sx = geom ? geom.pr.x * k : 0;
        const sy = geom ? geom.pr.y * k : 0;
        const sw = geom ? geom.pr.w * k : W;
        const sh = geom ? geom.pr.h * k : H;
        // 作用边界就是照片本体：和桌面端一样把框画出来，便于自查是否对位
        g.save();
        g.setLineDash([4, 4]);
        g.lineWidth = 1;
        g.strokeStyle = 'rgba(255,255,255,.35)';
        g.strokeRect(sx + 0.5, sy + 0.5, Math.max(1, sw - 1), Math.max(1, sh - 1));
        g.restore();
        const list = masks();
        g.strokeStyle = 'rgba(61,217,176,.9)';
        g.fillStyle = 'rgba(61,217,176,.9)';
        g.lineWidth = 2;
        g.setLineDash([6, 4]);
        list.forEach((m, i) => {
            if (!m.on) return;
            const s = m.shape || {};
            if (m.type === 'linear') {
                g.beginPath();
                g.moveTo(sx + num(s.x1, 0.5) * sw, sy + num(s.y1, 0.08) * sh);
                g.lineTo(sx + num(s.x2, 0.5) * sw, sy + num(s.y2, 0.62) * sh);
                g.stroke();
            } else if (m.type === 'radial') {
                g.beginPath();
                g.ellipse(sx + num(s.cx, 0.5) * sw, sy + num(s.cy, 0.42) * sh,
                    Math.max(2, num(s.rx, 0.34) * sw), Math.max(2, num(s.ry, 0.28) * sh),
                    num(s.rot, 0) * Math.PI / 180, 0, Math.PI * 2);
                g.stroke();
            } else if (m.type === 'brush' && Array.isArray(s.strokes) && s.strokes.length) {
                g.beginPath();
                s.strokes.forEach((pt, j) => {
                    if (!Array.isArray(pt)) return;
                    const x = sx + num(pt[0], 0) * sw, y = sy + num(pt[1], 0) * sh;
                    if (!j) g.moveTo(x, y); else g.lineTo(x, y);
                });
                g.lineWidth = Math.max(2, num(s.size, 18) / 100 * Math.min(sw, sh));
                g.stroke();
                g.lineWidth = 2;
            }
            if (i === sel) {
                g.setLineDash([]);
                g.beginPath();
                g.arc(10, 10 + i * 18, 4, 0, Math.PI * 2);
                g.fill();
                g.setLineDash([6, 4]);
            }
        });
        g.setLineDash([]);
    }

    window.QF_GradeMask = {
        html, bind, isDrawing, place, draw, masks,
        // 已点「＋某蒙版」但还没在画布上落笔：这期间画布手势归蒙版，别让照片跟着动
        isArmed: () => !!drawing,
        TYPES, MODES, PARAMS
    };
})();
