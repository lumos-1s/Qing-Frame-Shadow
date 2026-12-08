// 画布标尺（四周数值卡尺）—— 纯屏幕覆盖层，坐标从 app-view.js 的缩放/平移派生。
//
// 口径：1 单位 = 画布逻辑像素，也就是成品图像的 1px。原点在画布左上角，
// 画布之外显示负数（画布比舞台小时，四周留白就是负坐标），与 PS / AI 一致。
//
// 为什么单独一层：标尺只画在 #rulerBox 的四个 <canvas> 上，完全不触碰 previewCanvas，
// 也不进入任何导出路径 —— 所以开不开标尺，导出像素与视觉基线都不会变。
window.App = Object.assign(window.App || {}, {
    // 默认开：这次需求就是要这个"卡尺感"，默认关用户根本发现不了。
    // 关一次就记住（localStorage），不会反复打扰。
    rulersEnabled: false,
    _rulerCorner: 20,      // 左上角方块边长（同时也是上/左两条的起点）
    _rulerThin: 20,        // 标尺条厚度
    // 刻度步长候选：保证相邻数字间距 ≥ 56px，否则小图上数字会挤成一片
    _rulerSteps: [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000],

    initRulers() {
        const stage = this.dom && this.dom.stage;
        if (!stage || this._rulerBox) return;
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
        this._rulerBox = box;
        this._rulerEls = {
            t: box.querySelector('.ruler-t'),
            l: box.querySelector('.ruler-l'),
            r: box.querySelector('.ruler-r'),
            b: box.querySelector('.ruler-b'),
            corner: box.querySelector('.ruler-corner')
        };
        // 窗口拉伸 / 侧栏收放都会改覆盖层尺寸，backing store 要跟着重设
        if (typeof ResizeObserver === 'function') {
            this._rulerRO = new ResizeObserver(() => this.syncRulers());
            this._rulerRO.observe(box);
        }
        // 光标游标：只在标尺上画一条高亮短线，不弹文字（弹文字会挡住画面）
        const pane = this.dom.canvasPane || stage;
        pane.addEventListener('pointermove', (e) => {
            if (!this.rulersEnabled) return;
            this._rulerCursor = { cx: e.clientX, cy: e.clientY };
            this.syncRulers();
        });
        pane.addEventListener('pointerleave', () => {
            if (!this.rulersEnabled) return;
            this._rulerCursor = null;
            this.syncRulers();
        });
        // 首次启动默认显示；用户关掉后按保存值来
        let saved = null;
        try { saved = localStorage.getItem('qfs_rulers'); } catch (_) { /* 隐私模式 */ }
        this.setRulers(saved === null ? true : saved === '1', { silent: true });
    },

    setRulers(on, opts = {}) {
        const box = this._rulerBox;
        if (!box) return;
        this.rulersEnabled = !!on;
        // 显不显示由 _applyRulerVisibility 一处决定：铺满（cover）时即便开关是「开」，
        // 尺子也要让位——cover 的短边必然溢出，20px 宽的尺子压在上面等于把照片切掉一条边。
        this._applyRulerVisibility();
        // 关了就把让出来的 40px 还给画面：停在「适应」状态时重算一次
        if (this.image && this._followFit) {
            setTimeout(() => this.fitZoom(), 24);
        } else {
            this.syncRulers();
        }
        if (opts.silent) return;
        try { localStorage.setItem('qfs_rulers', this.rulersEnabled ? '1' : '0'); } catch (_) { /* 隐私模式 */ }
        this.setStatus(this.rulersEnabled
            ? '已显示标尺（Ctrl+Alt+R 关闭）'
            : '已隐藏标尺（Ctrl+Alt+R 开启）');
    },

    // 尺子的可见性只从这一处算：开关意图（rulersEnabled）× 取景方式（fitMode）。
    // 铺满时 rulersEnabled 不动，只是此刻不画——退出铺满自动回来，不用记临时状态。
    // 按钮亮灭跟着"眼前到底有没有尺子"走，而不是跟着那个意图走，否则会出现
    // 「按钮是亮的、尺子却不在」这种自相矛盾的画面。
    _applyRulerVisibility() {
        const box = this._rulerBox;
        if (!box) return false;
        const visible = !!this.rulersEnabled && this.fitMode !== 'cover';
        box.hidden = !visible;
        const btn = document.getElementById('btnRuler');
        if (btn) {
            btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
            btn.classList.toggle('on', visible);
        }
        return visible;
    },

    toggleRulers() {
        // 铺满时尺子是让位的：这时按开关键，意图一定是"我要看尺子"，
        // 直接回适合屏幕把尺子叫回来，比"按了没反应"清楚。
        if (this.fitMode === 'cover') {
            this.setFitMode('contain');
            if (!this.rulersEnabled) this.setRulers(true);
            return;
        }
        this.setRulers(!this.rulersEnabled);
    },

    // 坐标换算：屏幕点 → 成品坐标（整像素）。画布外返回负数，不做夹取。
    rulerPointOf(clientX, clientY) {
        const canvas = this.dom && this.dom.canvas;
        if (!canvas) return null;
        const cr = canvas.getBoundingClientRect();
        const z = this.zoom || 1;
        return {
            x: Math.round((clientX - cr.left) / z),
            y: Math.round((clientY - cr.top) / z),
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
        // 沉浸全屏是另一套舞台，标尺跟过去只会添乱；这里只是不画，不动 hidden，
        // 否则退出沉浸后要额外恢复一次状态。
        if (this._immersionOpen) return;
        const logW = canvas._logW || canvas.width;
        if (!canvas.width || !logW) return;

        const br = box.getBoundingClientRect();
        if (!br.width || !br.height) return;
        const cr = canvas.getBoundingClientRect();
        const thick = this._rulerThin, corner = this._rulerCorner;
        const z = this.zoom || 1;
        // 画布左上角相对覆盖层的偏移：flex 居中 + pan 平移都已经含在 rect 差值里
        const left = cr.left - br.left;
        const top = cr.top - br.top;

        const cs = getComputedStyle(box);
        // 刻度线颜色不能再取 --border-strong：深色主题下它是 #3C433F，标尺底是
        // #272C2A，两者几乎同明度——刻度等于看不见，整条尺子沦为"灰带 + 几个淡数字"。
        // 现在刻度取 --text-3 靠透明度分主次，数字取 --text-2，层级在、量感也在。
        const ink = cs.getPropertyValue('--text-2').trim() || '#525752';
        const tickInk = cs.getPropertyValue('--text-3').trim() || '#666';
        const bgc = cs.getPropertyValue('--surface-alt').trim() || '#f1ede3';
        const hot = cs.getPropertyValue('--primary').trim() || '#129e78';
        const dpr = window.devicePixelRatio || 1;

        const step = this._rulerSteps.find(s => s * z >= 56) || 50000;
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

        // 横向轴（顶/底）：x 方向是图像 x，刻度线竖着从边缘往里伸
        const paintX = (cv, ox, oy, fromBottom) => {
            const cw = cv.clientWidth, ch = cv.clientHeight;
            const g = prep(cv, cw, ch);
            if (!g) return;
            const i0 = Math.ceil((ox - left) / z / minor);
            const i1 = Math.floor((ox + cw - left) / z / minor);
            g.strokeStyle = tickInk;
            g.fillStyle = ink;
            g.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
            g.textAlign = 'center';
            g.textBaseline = fromBottom ? 'top' : 'bottom';
            g.lineWidth = 1;
            for (let i = i0; i <= i1; i++) {
                const v = i * minor;
                const sx = Math.round(left + v * z - ox) + 0.5;
                const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
                const len = major ? 8 : 4;
                // 主次刻度靠透明度分层：主刻度 90%、次刻度 45%。同色不同浓，
                // 比"两种灰"更像一把尺子，也不会让次刻度消失。
                g.globalAlpha = major ? 0.9 : 0.45;
                g.beginPath();
                g.moveTo(sx, fromBottom ? 0 : ch);
                g.lineTo(sx, fromBottom ? len : ch - len);
                g.stroke();
                if (major) {
                    g.globalAlpha = 1;
                    g.fillText(String(Math.round(v)), sx, fromBottom ? len + 1 : ch - len - 1);
                }
            }
            g.globalAlpha = 1;
            // 指针游标：只画在刻度那一段（长度≈主刻度），不再整条竖穿数字。
            // 之前整条贯通，压住数字时像帖子上划了一道绿线，读都读不清。
            if (this._rulerCursor) {
                const px = this._rulerCursor.cx - br.left - ox + 0.5;
                if (px >= 0 && px <= cw) {
                    g.strokeStyle = hot;
                    g.lineWidth = 2;
                    g.beginPath();
                    g.moveTo(px, fromBottom ? 0 : ch);
                    g.lineTo(px, fromBottom ? 8 : ch - 8);
                    g.stroke();
                }
            }
        };

        // 纵向轴（左/右）：y 方向是图像 y，刻度线横着从边缘往里伸，数字旋转 -90°
        const paintY = (cv, ox, oy, fromRight) => {
            const cw = cv.clientWidth, ch = cv.clientHeight;
            const g = prep(cv, cw, ch);
            if (!g) return;
            const i0 = Math.ceil((oy - top) / z / minor);
            const i1 = Math.floor((oy + ch - top) / z / minor);
            g.strokeStyle = tickInk;
            g.fillStyle = ink;
            g.font = '10px ui-monospace, monospace';
            g.lineWidth = 1;
            for (let i = i0; i <= i1; i++) {
                const v = i * minor;
                const sy = Math.round(top + v * z - oy) + 0.5;
                const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
                // 竖条第 20px 太窄：主刻度取 7（横向条取 8），旋转后的数字才挤得下。
                // 取 8 时数字与刻度重叠 2~3px，看着就是"字压在线上"。
                const len = major ? 7 : 4;
                g.globalAlpha = major ? 0.9 : 0.45;
                g.beginPath();
                // 刻度线一律从「靠近画布的那一侧」往里伸：
                // 左条贴 stage 左边，靠画布的是它的右边缘；右条反过来。
                g.moveTo(fromRight ? 0 : cw, sy);
                g.lineTo(fromRight ? len : cw - len, sy);
                g.stroke();
                if (major) {
                    g.globalAlpha = 1;
                    g.save();
                    g.translate(fromRight ? cw - len - 1 : len + 1, sy);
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
                    g.lineTo(fromRight ? 7 : cw - 7, py);
                    g.stroke();
                }
            }
        };

        // 四条各自在覆盖层里的偏移（顶条从角块右边起，左条从角块下边起）
        paintX(els.t, corner, 0, false);
        paintX(els.b, corner, br.height - thick, true);
        paintY(els.l, 0, corner, false);
        paintY(els.r, br.width - thick, corner, true);

        // 左上角方块留空（PS / AI / Figma 都是空角块）。
        // 之前塞了一个 8.5px 的 "px"：20px 见方里既看不清，又紧挨着第一个刻度数字，
        // 视觉上像一块污点；单位本来就是像素，不需要写出来。
    }
});
