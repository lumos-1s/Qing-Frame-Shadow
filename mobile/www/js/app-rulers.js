// 手机版画布标尺（四周数值卡尺）—— 纯屏幕覆盖层，不进渲染，也不进导出。
//
// 与桌面 app-rulers.js 同一套口径：1 单位 = 成品图像 1px，原点在画布左上角，
// 画布外显示负数。唯一的差别是手机预览不用 App.zoom：画布由 CSS max-width/
// max-height 缩到屏幕里，再用 transform 做双指缩放/平移，所以缩放比直接取
// previewCanvas 的显示框与 _canvasBaseW/H 的比值。
//
// 为什么单独一层：标尺只画在 #rulerBox 的四条 <canvas> 上，完全不触碰
// previewCanvas；开不开标尺，导出像素与视觉基线都不会变。
window.App = Object.assign(window.App || {}, {
    // 手机屏幕小，默认关；用户开过一次就记住（qfm_rulers）。
    rulersEnabled: false,
    _rulerAvailable: false, // 当前页签/照片是否允许显示（拼图、切图页让位）
    _rulerCorner: 18,       // 左上角方块边长，同时也是上/左两条的起点
    _rulerThin: 18,         // 标尺条厚度
    // 刻度步长候选：保证相邻数字间距 ≥ 56px，否则小图上数字会挤成一片
    _rulerSteps: [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000],

    initRulers() {
        if (this._rulerBox) return;
        const stage = document.getElementById('stage');
        if (!stage) return;
        const box = document.createElement('div');
        box.id = 'rulerBox';
        box.className = 'ruler-box';
        box.hidden = true;
        box.innerHTML = [
            '<canvas class="ruler ruler-t"></canvas>',
            '<canvas class="ruler ruler-l"></canvas>',
            '<canvas class="ruler ruler-r"></canvas>',
            '<canvas class="ruler ruler-b"></canvas>',
            '<div class="ruler-corner" id="rulerCorner" aria-hidden="true"></div>'
        ].join('');
        stage.appendChild(box);
        this._rulerStage = stage;
        this._rulerBox = box;
        this._rulerEls = {
            t: box.querySelector('.ruler-t'),
            l: box.querySelector('.ruler-l'),
            r: box.querySelector('.ruler-r'),
            b: box.querySelector('.ruler-b'),
            corner: box.querySelector('.ruler-corner')
        };
        // 面板高度/横竖屏变化都会改舞台尺寸，backing store 要跟着重设
        if (typeof ResizeObserver === 'function') {
            this._rulerRO = new ResizeObserver(() => this.syncRulers());
            this._rulerRO.observe(box);
        }
        // 鼠标游标短线只在桌面浏览器预览里出现；触摸拖动时不画，
        // 否则每次单指平移都会在尺子上留下一条跟着手指跑的绿线。
        stage.addEventListener('pointermove', (e) => {
            if (!this.rulersEnabled || e.pointerType === 'touch') return;
            this._rulerCursor = { cx: e.clientX, cy: e.clientY };
            this.syncRulers();
        });
        stage.addEventListener('pointerleave', () => {
            if (!this.rulersEnabled) return;
            this._rulerCursor = null;
            this.syncRulers();
        });
        let saved = null;
        try { saved = localStorage.getItem('qfm_rulers'); } catch (_) { /* 隐私模式 */ }
        // 默认关；首次没有保存值时不要把它写成 0，留给以后改默认值。
        this.rulersEnabled = saved === '1';
        this._applyRulerVisibility();
    },

    // 手机 UI 在切页签 / 换照片时告知「此刻能不能显示标尺」。
    setRulerAvailable(on) {
        this._rulerAvailable = !!on;
        const visible = this._applyRulerVisibility();
        // 舞台边距刚变，立即按新布局画一次；rAF 再兜一次尺寸/DPI 变化
        if (visible) this.paintRulers();
        if (visible) this.syncRulers();
        return visible;
    },

    setRulers(on, opts = {}) {
        if (!this._rulerBox) return;
        this.rulersEnabled = !!on;
        this._applyRulerVisibility();
        // 开关是用户主动操作：同步画一帧，不依赖隐藏窗口里可能被节流的 rAF
        this.paintRulers();
        this.syncRulers();
        if (opts.silent) return;
        try { localStorage.setItem('qfm_rulers', this.rulersEnabled ? '1' : '0'); } catch (_) { /* 隐私模式 */ }
        if (window.qfsNative && typeof window.qfsNative.persistLocal === 'function') {
            try { window.qfsNative.persistLocal('qfm_rulers', this.rulersEnabled ? '1' : '0'); } catch (_) {}
        }
        const msg = this.rulersEnabled ? '已显示标尺 · 单位：成品像素' : '已隐藏标尺';
        if (typeof window.qfHint === 'function') window.qfHint(msg);
        else if (typeof this.setStatus === 'function') this.setStatus(msg);
    },

    // 可见性只从这一处算：开关意图 × 当前页签是否允许。
    // 拼图/切图页只是此刻不画，开关状态不动，切回来自动恢复。
    _applyRulerVisibility() {
        const box = this._rulerBox;
        if (!box) return false;
        const visible = !!this.rulersEnabled && !!this._rulerAvailable;
        box.hidden = !visible;
        if (this._rulerStage) this._rulerStage.classList.toggle('rulers-on', visible);
        const btn = document.getElementById('btnRuler');
        if (btn) {
            btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
            btn.classList.toggle('on', visible);
        }
        return visible;
    },

    toggleRulers() {
        this.setRulers(!this.rulersEnabled);
    },

    // 坐标换算：屏幕点 → 成品坐标（整像素）。画布外返回负数，不做夹取。
    rulerPointOf(clientX, clientY) {
        const canvas = this.dom && this.dom.canvas;
        if (!canvas) return null;
        const cr = canvas.getBoundingClientRect();
        const bw = this._canvasBaseW || canvas._logW || canvas.width;
        const bh = this._canvasBaseH || canvas._logH || canvas.height;
        const sx = cr.width / Math.max(1, bw);
        const sy = cr.height / Math.max(1, bh);
        return {
            x: Math.round((clientX - cr.left) / Math.max(0.0001, sx)),
            y: Math.round((clientY - cr.top) / Math.max(0.0001, sy)),
            inside: clientX >= cr.left && clientX <= cr.right && clientY >= cr.top && clientY <= cr.bottom
        };
    },

    syncRulers() {
        if (!this.rulersEnabled || !this._rulerBox) return;
        if (this._rulerRaf) return;
        this._rulerRaf = requestAnimationFrame(() => {
            this._rulerRaf = 0;
            this.paintRulers();
        });
    },

    paintRulers() {
        const box = this._rulerBox, els = this._rulerEls;
        const canvas = this.dom && this.dom.canvas;
        if (!box || !els || !canvas || box.hidden) return;
        if (!this._rulerAvailable) return;
        const baseW = this._canvasBaseW || canvas._logW || canvas.width;
        const baseH = this._canvasBaseH || canvas._logH || canvas.height;
        if (!canvas.width || !baseW || !baseH) return;

        const br = box.getBoundingClientRect();
        if (!br.width || !br.height) return;
        const cr = canvas.getBoundingClientRect();
        const thick = this._rulerThin, corner = this._rulerCorner;
        const sx = cr.width / Math.max(1, baseW);
        const sy = cr.height / Math.max(1, baseH);
        if (!sx || !sy) return;
        // 画布左上角相对覆盖层的偏移：flex 居中 + transform 平移/缩放都已含在 rect 差值里
        const left = cr.left - br.left;
        const top = cr.top - br.top;

        const cs = getComputedStyle(box);
        const ink = cs.getPropertyValue('--text-2').trim() || '#C3BFB5';
        const tickInk = cs.getPropertyValue('--text-3').trim() || '#97938B';
        const bgc = cs.getPropertyValue('--surface-alt').trim() || '#1A1815';
        const hot = cs.getPropertyValue('--primary').trim() || '#E9A857';
        const dpr = window.devicePixelRatio || 1;

        const step = this._rulerSteps.find(s => s * Math.min(sx, sy) >= 56) || 50000;
        const minor = step % 5 === 0 ? step / 5 : step / 4;

        const prep = (cv, cw, ch) => {
            if (!cw || !ch) return null;
            const bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
            if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
            const g = cv.getContext('2d');
            g.setTransform(dpr, 0, 0, dpr, 0, 0);
            g.clearRect(0, 0, cw, ch);
            g.fillStyle = bgc;
            g.fillRect(0, 0, cw, ch);
            return g;
        };

        // 横向轴（顶/底）：x 方向是成品 x，刻度线竖着从边缘往里伸
        const paintX = (cv, ox, oy, fromBottom) => {
            const cw = cv.clientWidth, ch = cv.clientHeight;
            const g = prep(cv, cw, ch);
            if (!g) return;
            const i0 = Math.ceil((ox - left) / sx / minor);
            const i1 = Math.floor((ox + cw - left) / sx / minor);
            g.strokeStyle = tickInk;
            g.fillStyle = ink;
            g.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
            g.textAlign = 'center';
            g.textBaseline = fromBottom ? 'top' : 'bottom';
            g.lineWidth = 1;
            for (let i = i0; i <= i1; i++) {
                const v = i * minor;
                const px = Math.round(left + v * sx - ox) + 0.5;
                const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
                const len = major ? 7 : 4;
                // 主次刻度同色不同浓：主刻度 90%、次刻度 45%
                g.globalAlpha = major ? 0.9 : 0.45;
                g.beginPath();
                g.moveTo(px, fromBottom ? 0 : ch);
                g.lineTo(px, fromBottom ? len : ch - len);
                g.stroke();
                if (major) {
                    g.globalAlpha = 1;
                    g.fillText(String(Math.round(v)), px, fromBottom ? len + 1 : ch - len - 1);
                }
            }
            g.globalAlpha = 1;
            // 游标只有刻度那一段长，压不住数字
            if (this._rulerCursor) {
                const px = this._rulerCursor.cx - br.left - ox + 0.5;
                if (px >= 0 && px <= cw) {
                    g.strokeStyle = hot;
                    g.lineWidth = 2;
                    g.beginPath();
                    g.moveTo(px, fromBottom ? 0 : ch);
                    g.lineTo(px, fromBottom ? 7 : ch - 7);
                    g.stroke();
                }
            }
        };

        // 纵向轴（左/右）：y 方向是成品 y，数字旋转 -90°
        const paintY = (cv, ox, oy, fromRight) => {
            const cw = cv.clientWidth, ch = cv.clientHeight;
            const g = prep(cv, cw, ch);
            if (!g) return;
            const i0 = Math.ceil((oy - top) / sy / minor);
            const i1 = Math.floor((oy + ch - top) / sy / minor);
            g.strokeStyle = tickInk;
            g.fillStyle = ink;
            g.font = '9px ui-monospace, monospace';
            g.lineWidth = 1;
            for (let i = i0; i <= i1; i++) {
                const v = i * minor;
                const py = Math.round(top + v * sy - oy) + 0.5;
                const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
                const len = major ? 6 : 4;
                g.globalAlpha = major ? 0.9 : 0.45;
                g.beginPath();
                // 刻度线一律从「靠近画布的那一侧」往里伸
                g.moveTo(fromRight ? 0 : cw, py);
                g.lineTo(fromRight ? len : cw - len, py);
                g.stroke();
                if (major) {
                    g.globalAlpha = 1;
                    g.save();
                    g.translate(fromRight ? cw - len - 1 : len + 1, py);
                    g.rotate(-Math.PI / 2);
                    g.textAlign = 'center';
                    g.textBaseline = 'middle';
                    g.fillText(String(Math.round(v)), 0, 0);
                    g.restore();
                }
            }
            g.globalAlpha = 1;
            if (this._rulerCursor) {
                const py = this._rulerCursor.cy - br.top - oy + 0.5;
                if (py >= 0 && py <= ch) {
                    g.strokeStyle = hot;
                    g.lineWidth = 2;
                    g.beginPath();
                    g.moveTo(fromRight ? 0 : cw, py);
                    g.lineTo(fromRight ? 6 : cw - 6, py);
                    g.stroke();
                }
            }
        };

        // 四条各自在覆盖层里的偏移（顶条从角块右边起，左条从角块下边起）
        paintX(els.t, corner, 0, false);
        paintX(els.b, corner, br.height - thick, true);
        paintY(els.l, 0, corner, false);
        paintY(els.r, br.width - thick, corner, true);

        // 调试/测试只读口径：确认标尺按成品像素画，而不是按 1600px 代理
        this._rulerInfo = { baseW, baseH, sx, sy, step, minor, left, top };
    }
});
