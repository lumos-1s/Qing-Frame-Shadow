'use strict';
/* 手机版「编辑 › 边框」面板：把桌面散在「画布基本 / 画布边框」两处的控件合成一页。
   只读写 state.template 上的既有字段（layerList/fillConfig/...），
   渲染交给同步过来的引擎；本文件不碰桌面 app.js 的 DOM。 */
(function () {
    let tmpl = null;
    let style = '';
    let ctls = [];
    let selectedText = 0;
    let selectedEl = '';
    let multiSelect = false;
    let selectedKeys = new Set();
    let draftLogoText = '';
    let info = {};
    // 分边边距正在编辑哪一条：all | top | bottom | left | right
    let edgeTarget = 'all';

    // mobile.js 的 hint 在它自己的闭包里，本文件直接调会 ReferenceError（
    // 之前「保存模板」提示/列表刷新、删除提示全因此静默失败）。统一走这个转接。
    const hint = (text, ms) => {
        if (typeof window.qfHint === 'function') window.qfHint(text, ms);
    };

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function num(v, d) { const n = Number(v); return isFinite(n) ? n : d; }
    function color(v, d) {
        const s = String(v || '').replace('#', '');
        return /^[0-9a-f]{6}$/i.test(s) ? '#' + s : d;
    }

    // 与桌面 app.js applyGlobalMargin 同口径：按参考值等比缩放四边，
    // 缺省参考值取当前边距，保证没有 ref* 的老预设也能直接拖。
    function applyGlobalMargin(t, scale) {
        const m = t.baseMargin || (t.baseMargin = {});
        if (m.refTop == null) {
            m.refTop = m.marginTop != null ? m.marginTop : 80;
            m.refBottom = m.marginBottom != null ? m.marginBottom : 120;
            m.refLeft = m.marginLeft != null ? m.marginLeft : 80;
            m.refRight = m.marginRight != null ? m.marginRight : 80;
        }
        m.marginTop = Math.round((m.refTop || 0) * scale);
        m.marginBottom = Math.round((m.refBottom || 0) * scale);
        m.marginLeft = Math.round((m.refLeft || 0) * scale);
        m.marginRight = Math.round((m.refRight || 0) * scale);
        m.globalMargin = scale;
    }

    // 相框风格读 t.signBgBlur（签名/头像/叠字底模糊），图层模板走 baseMargin.bgBlurEnable
    // 切卡片管线。此前手机端两个路径都写 baseMargin，导致相框预设里开关完全没反应。
    function isFrameTpl(t) {
        const pf = String((t && t.photoFrameStyle) || '').toUpperCase();
        return !!(pf && pf !== 'NONE');
    }
    function blurOnOf(t) {
        return isFrameTpl(t)
            ? (Number(t.signBgBlur) || 0) === 1
            : (Number((t.baseMargin || {}).bgBlurEnable) || 0) === 1;
    }

    // 分边边距：引擎按 baseMargin.marginTop/Bottom/Left/Right 画，
    // 桌面一直只有「整体百分比」一个滑杆，想做「拍立得下边留白更多」只能改预设。
    // 这里把四边拆开，直接写绝对值（px），同时把 ref* 跟着改，
    // 免得回头拖整体百分比时被旧基准拉回去。
    function edgeVals(t) {
        const m = t.baseMargin || (t.baseMargin = {});
        return {
            top: Math.round(num(m.marginTop, 0)),
            bottom: Math.round(num(m.marginBottom, 0)),
            left: Math.round(num(m.marginLeft, 0)),
            right: Math.round(num(m.marginRight, 0))
        };
    }
    function edgeCur(t) {
        const v = edgeVals(t);
        return edgeTarget === 'all' ? v.top : (v[edgeTarget] || 0);
    }
    function setEdge(t, val) {
        const m = t.baseMargin || (t.baseMargin = {});
        const v = Math.max(0, Math.round(val));
        if (edgeTarget === 'all') {
            m.marginTop = m.marginBottom = m.marginLeft = m.marginRight = v;
            m.refTop = m.refBottom = m.refLeft = m.refRight = v;
        } else {
            const suf = edgeTarget.charAt(0).toUpperCase() + edgeTarget.slice(1);
            m['margin' + suf] = v;
            m['ref' + suf] = v;
        }
        // 已按绝对值摆好，再乘一次比例会翻倍
        m.globalMargin = 1;
    }
    // 画布比例：引擎早就认 canvasRatio（只扩大补边、不裁照片），
    // 手机面板一直没入口，等于这个能力白放着。
    const RATIOS = [['original', '原图'], ['1:1', '1:1'], ['4:3', '4:3'], ['3:4', '3:4'],
        ['16:9', '16:9'], ['2:3', '2:3'], ['3:2', '3:2']];
    function ratioRowHtml(t) {
        const cur = t.canvasRatio || 'original';
        const chips = RATIOS.map(([v, l]) =>
            `<button type="button" class="chip ratio-chip${cur === v ? ' active' : ''}" data-ratio="${v}">${l}</button>`
        ).join('');
        return `<div class="ctl-row ctl-row-first"><label>画布比例</label></div>`
            + `<div class="chips ratio-chips">${chips}</div>`;
    }
    function bindRatio(panel, onChange) {
        const chips = panel.querySelectorAll('[data-ratio]');
        if (!chips.length) return;
        chips.forEach((b) => b.addEventListener('click', () => {
            const cv = document.getElementById('previewCanvas');
            const before = cv ? cv.width + 'x' + cv.height : '';
            tmpl.canvasRatio = b.dataset.ratio;
            chips.forEach((x) => x.classList.toggle('active', x === b));
            onChange();
            // 有些相框预设把版式钉死了，比例改不动。与其让人以为没反应，
            // 不如点完确认一次：尺寸没变就说清楚。
            if (b.dataset.ratio === 'original' || !before) return;
            setTimeout(() => {
                const cv2 = document.getElementById('previewCanvas');
                if (cv2 && cv2.width + 'x' + cv2.height === before) {
                    hint('这个预设的版式是固定的，改比例不会变');
                }
            }, 520);
        }));
    }

    // 相机参数组：手动镜头 / 胶片机拍出来的照片没有 EXIF，
    // 每次换照片重填六项太烦。存成一组，点一下就填回去。
    const CAMLIB_KEY = 'qfm_cam_lib';
    function getCamLib() {
        try {
            const v = JSON.parse(localStorage.getItem(CAMLIB_KEY) || '[]');
            return Array.isArray(v) ? v : [];
        } catch (_) { return []; }
    }
    function setCamLib(arr) {
        try { localStorage.setItem(CAMLIB_KEY, JSON.stringify(arr)); } catch (_) {}
    }
    function camLibRowHtml(t) {
        const lib = getCamLib();
        const chips = lib.map((e, i) =>
            `<button type="button" class="chip camlib-chip" data-camlib="${i}" title="长按删除">${esc(e.name)}</button>`
        ).join('');
        return `<div class="ctl-row ctl-row-first"><label>参数组</label></div>`
            + `<div class="chips camlib-chips">${chips}`
            + `<button type="button" class="chip camlib-save" data-camlib-save="1">＋ 存当前</button></div>`
            + (lib.length
                ? '<p class="ctl-hint">点一下填入这组参数 · 长按可删除</p>'
                : '<p class="ctl-hint">手动镜头没有 EXIF？存好常用参数，下次一点就填</p>');
    }
    function bindCamLib(panel, onChange, onRebuild) {
        // 存/删/填入都会重排面板，重排后 EXIF 组是收起的 —— 用户看不到刚存的胶囊。
        // 这里重排完把 EXIF 组重新展开并滚到眼前。
        const rebuildKeepExif = () => {
            onRebuild();
            setTimeout(() => {
                const g = Array.from(panel.querySelectorAll('details')).find((d) => {
                    const sum = d.querySelector('summary');
                    return sum && /EXIF/.test(sum.textContent);
                });
                if (g) { g.open = true; g.scrollIntoView({ block: 'center' }); }
            }, 120);
        };
        const saveBtn = panel.querySelector('[data-camlib-save]');
        if (saveBtn) saveBtn.addEventListener('click', () => {
            const man = (tmpl.manualExif && typeof tmpl.manualExif === 'object') ? tmpl.manualExif : {};
            const auto = (() => {
                const im = (window.App && window.App.image) || null;
                return (im && im.exif && typeof im.exif === 'object') ? im.exif : {};
            })();
            const pick = (mk, ak) => String(man[mk] || auto[ak] || '').trim();
            const entry = {
                brand: pick('brand', 'make'), model: pick('model', 'model'),
                focal: pick('focal', 'focal'), aperture: pick('aperture', 'aperture'),
                iso: pick('iso', 'iso'), shutter: pick('shutter', 'shutter')
            };
            if (!entry.brand && !entry.model && !entry.focal && !entry.aperture) {
                hint('还没有可存的参数，先填几项');
                return;
            }
            entry.name = [entry.brand, entry.model, entry.focal].filter(Boolean).join(' ') || '未命名参数组';
            const lib = getCamLib().filter((x) => x.name !== entry.name);
            lib.unshift(entry);
            setCamLib(lib.slice(0, 12));
            hint('已存「' + entry.name + '」');
            rebuildKeepExif();
        });
        panel.querySelectorAll('[data-camlib]').forEach((b) => {
            let hold = 0, fired = false;
            b.addEventListener('pointerdown', () => {
                fired = false;
                hold = setTimeout(() => {
                    fired = true;
                    const lib = getCamLib();
                    lib.splice(Number(b.dataset.camlib), 1);
                    setCamLib(lib);
                    hint('已删除这组参数');
                    rebuildKeepExif();
                }, 550);
            });
            ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
                b.addEventListener(ev, () => clearTimeout(hold)));
            b.addEventListener('click', () => {
                if (fired) { fired = false; return; }
                const e = getCamLib()[Number(b.dataset.camlib)];
                if (!e) return;
                const dst = tmpl.manualExif || (tmpl.manualExif = {});
                ['brand', 'model', 'focal', 'aperture', 'iso', 'shutter'].forEach((k) => {
                    if (e[k]) dst[k] = e[k];
                });
                hint('已填入「' + e.name + '」');
                rebuildKeepExif();
            });
        });
    }

    function edgeRowHtml(t) {        const v = edgeVals(t);
        const chips = [['all', '全部'], ['top', '上'], ['bottom', '下'], ['left', '左'], ['right', '右']]
            .map(([k, label]) => `<button type="button" class="edge-chip${k === edgeTarget ? ' active' : ''}"`
                + ` data-edge="${k}">${label}${k === 'all' ? '' : `<b>${v[k]}</b>`}</button>`).join('');
        return `<div class="ctl-row ctl-row-first"><label>边距大小</label></div>`
            + `<div class="edge-chips">${chips}</div>`
            + `<div class="ctl-row edge-slider-row"><input type="range" id="edgeSlider" data-reset="${edgeCur(t)}" min="0" max="400" step="1"`
            + ` value="${edgeCur(t)}"><output id="edgeOut">${edgeCur(t)}</output></div>`
            + `<p class="ctl-hint">点「全部」四边同时改；选上/下/左/右只调那一条</p>`;
    }
    function bindEdge(panel, onChange) {
        const slider = panel.querySelector('#edgeSlider');
        if (!slider) return;
        const out = panel.querySelector('#edgeOut');
        panel.querySelectorAll('[data-edge]').forEach((b) => {
            b.addEventListener('click', () => {
                edgeTarget = b.dataset.edge;
                panel.querySelectorAll('[data-edge]').forEach((x) => {
                    x.classList.toggle('active', x.dataset.edge === edgeTarget);
                });
                const cur = edgeCur(tmpl);
                slider.value = cur;
                if (out) out.textContent = cur;
            });
        });
        slider.addEventListener('input', () => {
            const v = Number(slider.value);
            setEdge(tmpl, v);
            if (out) out.textContent = v;
            const vals = edgeVals(tmpl);
            panel.querySelectorAll('[data-edge]').forEach((x) => {
                const k = x.dataset.edge;
                const bEl = k === 'all' ? null : x.querySelector('b');
                if (bEl) bEl.textContent = vals[k];
            });
            onChange();
        });
    }

    function layerOf(t) {
        const list = t.layerList || (t.layerList = []);
        let l = list.find((x) => x && x.visible !== false);
        if (!l) {
            l = list[0] || {};
            list[0] = l; // 样式型预设可能没有 layerList：补一个空层，否则改动写不回模板
        }
        return l;
    }

    function defs(t) {
        const m = t.baseMargin || (t.baseMargin = {});
        const c = t.cornerConfig || (t.cornerConfig = {});
        const l = layerOf(t);
        const f = l.fillConfig || (l.fillConfig = {});
        const s = l.strokeConfig || (l.strokeConfig = {});
        const lc = l.cornerConfig || (l.cornerConfig = {});
        const sg = l.shadowGlowConfig || (l.shadowGlowConfig = {});
        const set = (fn) => (v) => fn(v, t);
        return [
            { g: 'basic', type: 'ratio', label: '画布比例', tpl: t },
            // 相框风格只认 globalMargin 比例，摆不了分边；图层/卡片才是四边独立
            { g: 'basic', label: '边距大小', type: isFrameTpl(t) ? 'range' : 'edge',
              min: 20, max: 200, step: 5, unit: '%', tpl: t,
              only: 'rowGlobalMargin',
              value: Math.round((m.globalMargin == null ? 1 : m.globalMargin) * 100),
              set: set((v, o) => applyGlobalMargin(o, v / 100)) },
            { g: 'basic', label: '照片缩放', type: 'range', min: 50, max: 200, step: 5, unit: '%',
              only: 'rowImgScale',
              value: Math.round((m.imgScale == null ? 1 : m.imgScale) * 100),
              set: set((v, o) => { (o.baseMargin || (o.baseMargin = {})).imgScale = v / 100; }) },
            { g: 'pos', label: '照片位移 X', type: 'range', min: -200, max: 200, step: 5, unit: '',
              value: Math.round(num(m.imgOffsetX, 0)),
              set: set((v, o) => { (o.baseMargin || (o.baseMargin = {})).imgOffsetX = v; }) },
            { g: 'pos', label: '照片位移 Y', type: 'range', min: -200, max: 200, step: 5, unit: '',
              value: Math.round(num(m.imgOffsetY, 0)),
              set: set((v, o) => { (o.baseMargin || (o.baseMargin = {})).imgOffsetY = v; }) },
            { g: 'basic', label: '照片圆角', type: 'range', min: 0, max: 200, step: 2, unit: '',
              only: 'rowCornerRadius', value: Math.round(num(c.cornerRadiusAll, 0)),
              set: set((v, o) => {
                  const cc = o.cornerConfig || (o.cornerConfig = {});
                  cc.cornerRadiusAll = v;
                  cc.cornerRadiusTL = cc.cornerRadiusTR = cc.cornerRadiusBL = cc.cornerRadiusBR = v;
              }) },

            { g: 'blur', label: '开启背景模糊', type: 'check', only: 'rowBgBlur',
              value: blurOnOf(t),
              set: set((v, o) => {
                  if (isFrameTpl(o)) o.signBgBlur = v ? 1 : 0;
                  else (o.baseMargin || (o.baseMargin = {})).bgBlurEnable = v ? 1 : 0;
              }) },
            { g: 'blur', label: '模糊程度', type: 'range', min: 0, max: 100, step: 1, unit: '%',
              only: 'rowBgBlurInt',
              value: Math.round(num(t.blurIntensity, 50)),
              set: set((v, o) => { o.blurIntensity = v; }) },
            { g: 'blur', label: '背景明暗', type: 'range', min: 0, max: 80, step: 2, unit: '%',
              only: 'rowBlurBackdropDim',
              value: t.blurBackdropDim == null ? 40 : Math.round(num(t.blurBackdropDim, 40)),
              set: set((v, o) => { o.blurBackdropDim = v; }) },
            { g: 'blur', label: '文字上下', type: 'range', min: -100, max: 100, step: 5, unit: '%',
              only: 'rowBlurTextOffset',
              value: Math.round(num(t.blurTextOffset, 0)),
              set: set((v, o) => { o.blurTextOffset = v; }) },
            { g: 'blur', label: '文字行距', type: 'range', min: 0, max: 300, step: 5, unit: '%',
              only: 'rowBlurTextGap',
              value: t.blurTextGap == null ? 100 : Math.round(num(t.blurTextGap, 100)),
              set: set((v, o) => { o.blurTextGap = v; }) },

            { g: 'fill', label: '填充方式', type: 'select',
              options: [['transparent', '透明'], ['solid', '纯色'], ['gradient', '渐变'],
                  ['photo', '照片配色'], ['blur', '图片模糊'], ['texture', '纹理']],
              value: f.fillType || 'transparent',
              set: set((v, o) => { layerOf(o).fillConfig.fillType = v; }),
              // 切到模糊/纯色这类会影响行数，重排一次面板
              rebuild: true },
            { g: 'fill', label: '模糊半径', type: 'range', min: 4, max: 120, step: 2, unit: '',
              only: 'rowFillBlur',
              value: Math.round(num(f.blurRadius, 40)),
              set: set((v, o) => { layerOf(o).fillConfig.blurRadius = v; }) },
            { g: 'fill', label: '填充颜色', type: 'color', value: color(f.fillHex, '#eeeeee'),
              set: set((v, o) => { layerOf(o).fillConfig.fillHex = v.replace('#', ''); }) },
            { g: 'fill', label: '填充透明度', type: 'range', min: 0, max: 100, step: 1, unit: '%',
              value: Math.round(num(f.fillOpacity, 100)),
              set: set((v, o) => { layerOf(o).fillConfig.fillOpacity = v; }) },
            { g: 'fill', label: '渐变角度', type: 'range', min: 0, max: 360, step: 5, unit: '°',
              value: Math.round(num(f.gradientAngle, 45)),
              set: set((v, o) => { layerOf(o).fillConfig.gradientAngle = v; }) },

            { g: 'stroke', label: '描边宽度', type: 'range', min: 0, max: 80, step: 1, unit: '',
              value: Math.round(num(s.strokeWidth, 0)),
              set: set((v, o) => { layerOf(o).strokeConfig.strokeWidth = v; }) },
            { g: 'stroke', label: '描边位置', type: 'select',
              options: [['inside', '内侧'], ['center', '居中'], ['outside', '外侧']],
              value: s.strokePos || 'inside',
              set: set((v, o) => { layerOf(o).strokeConfig.strokePos = v; }) },
            { g: 'stroke', label: '描边颜色', type: 'color', value: color(s.strokeColorHex, '#000000'),
              set: set((v, o) => { layerOf(o).strokeConfig.strokeColorHex = v.replace('#', ''); }) },
            { g: 'stroke', label: '描边透明度', type: 'range', min: 0, max: 100, step: 1, unit: '%',
              value: Math.round(num(s.strokeOpacity, 100)),
              set: set((v, o) => { layerOf(o).strokeConfig.strokeOpacity = v; }) },

            { g: 'corner', label: '边框圆角', type: 'range', min: 0, max: 200, step: 2, unit: '',
              value: Math.round(num(lc.cornerRadiusAll, 0)),
              set: set((v, o) => {
                  const cc = layerOf(o).cornerConfig || (layerOf(o).cornerConfig = {});
                  cc.cornerRadiusAll = v;
                  cc.cornerRadiusTL = cc.cornerRadiusTR = cc.cornerRadiusBL = cc.cornerRadiusBR = v;
              }) },

            { g: 'shadow', label: '阴影透明度', type: 'range', min: 0, max: 100, step: 1, unit: '%',
              value: Math.round(num(sg.shadowOpacity, 35)),
              set: set((v, o) => {
                  const g = layerOf(o).shadowGlowConfig || (layerOf(o).shadowGlowConfig = {});
                  g.shadowOpacity = v; g.shadowEnable = v > 0 ? 1 : 0;
              }) },
            { g: 'shadow', label: '阴影颜色', type: 'color', value: color(sg.shadowColorHex, '#000000'),
              set: set((v, o) => { layerOf(o).shadowGlowConfig.shadowColorHex = v.replace('#', ''); }) },
            { g: 'shadow', label: '阴影模糊', type: 'range', min: 0, max: 100, step: 2, unit: '',
              value: Math.round(num(sg.shadowBlur, 20)),
              set: set((v, o) => { layerOf(o).shadowGlowConfig.shadowBlur = v; }) },
            { g: 'shadow', label: '阴影 X 偏移', type: 'range', min: -60, max: 60, step: 2, unit: '',
              value: Math.round(num(sg.shadowOffsetX, 0)),
              set: set((v, o) => { layerOf(o).shadowGlowConfig.shadowOffsetX = v; }) },
            { g: 'shadow', label: '阴影 Y 偏移', type: 'range', min: -60, max: 60, step: 2, unit: '',
              value: Math.round(num(sg.shadowOffsetY, 8)),
              set: set((v, o) => { layerOf(o).shadowGlowConfig.shadowOffsetY = v; }) },
            { g: 'shadow', label: '发光透明度', type: 'range', min: 0, max: 100, step: 1, unit: '%',
              value: Math.round(num(sg.glowOpacity, 60)),
              set: set((v, o) => {
                  const g = layerOf(o).shadowGlowConfig || (layerOf(o).shadowGlowConfig = {});
                  g.glowOpacity = v; g.glowEnable = v > 0 ? 1 : 0;
              }) },
            { g: 'shadow', label: '发光颜色', type: 'color', value: color(sg.glowColorHex, '#ffffff'),
              set: set((v, o) => { layerOf(o).shadowGlowConfig.glowColorHex = v.replace('#', ''); }) },
            { g: 'shadow', label: '发光模糊', type: 'range', min: 0, max: 120, step: 2, unit: '',
              value: Math.round(num(sg.glowBlur, 30)),
              set: set((v, o) => { layerOf(o).shadowGlowConfig.glowBlur = v; }) }
        ];
    }

    const GROUPS = [
        ['basic', '基础'],
        ['blur', '背景模糊'],
        ['pos', '位置微调'],
        ['fill', '填充'],
        ['stroke', '描边'],
        ['corner', '边框圆角'],
        ['shadow', '阴影 / 发光']
    ];

    const TEXT_GROUPS = [
        ['free', '自由文字'],
        ['style2', '字体与描边'],
        ['more', '文字位置与效果'],
        ['sign', '签名 / 头像'],
        ['apple', '苹果信息卡'],
        ['xm', '联名水印'],
        ['exif', 'EXIF 参数'],
        ['param', '参数带']
    ];

    function addText(t) {
        const decor = t.decorConfig || (t.decorConfig = {});
        const lines = decor.textLines || (decor.textLines = []);
        // 自由文字的 x/y 和字号都是「逻辑显示像素」口径（与 engine 的 textScl、桌面端一致），
        // 不是原图基准像素 —— 用 baseW 的话，大图上新建的文字会被画到画布外。
        const bw = Math.max(100, Number(info.logW) || Number(info.baseW) || 1000);
        const bh = Math.max(100, Number(info.logH) || Number(info.baseH) || 1000);
        const fs = Math.max(12, Math.round(Math.min(bw, bh) * 0.06));
        lines.push({
            text: '文字', align: 'free',
            x: Math.round(bw / 2), y: Math.round(bh / 2),
            fontFamily: 'Microsoft YaHei', fontSize: fs, fontWeight: 400, letterSpacing: 0,
            colorHex: '#ffffff', opacity: 100, rotation: 0,
            enableShadow: 1, shadowColorHex: '#000000', shadowOpacity: 45,
            shadowBlur: Math.max(2, Math.round(fs * 0.18)),
            shadowOffsetX: 0, shadowOffsetY: Math.max(1, Math.round(fs * 0.05))
        });
        selectedText = lines.length - 1;
    }

    function textDefs(t) {
        const decor = t.decorConfig || (t.decorConfig = {});
        const lines = decor.textLines || (decor.textLines = []);
        const line = lines[selectedText] || null;
        const man = t.manualExif || (t.manualExif = {});
        // 与 addText 同口径：位置滑杆的上限必须是文字所在的那套空间
        const bw = Math.max(100, Number(info.logW) || Number(info.baseW) || 1000);
        const bh = Math.max(100, Number(info.logH) || Number(info.baseH) || 1000);
        const out = [];
        const S = (g, label, type, value, setter, extra) =>
            out.push(Object.assign({ g, label, type, value, set: setter }, extra || {}));

        if (line) {
            S('free', '内容', 'text', line.text || '', (v) => { line.text = v; });
            S('free', '字号', 'range', line.fontSize || 48, (v) => {
                line.fontSize = v;
                delete line._qfAutoFs; // 用户手动调过就不再跟随图片大小
            }, { min: 12, max: 240, step: 1, unit: '' });
            S('free', '颜色', 'color', color(line.colorHex, '#ffffff'), (v) => { line.colorHex = v; });
            S('more', '位置 X', 'range', num(line.x, 0), (v) => { line.x = v; },
                { min: 0, max: bw, step: 5, unit: '' });
            S('more', '位置 Y', 'range', num(line.y, 0), (v) => { line.y = v; },
                { min: 0, max: bh, step: 5, unit: '' });
            S('more', '旋转', 'range', num(line.rotation, 0), (v) => { line.rotation = v; },
                { min: -180, max: 180, step: 5, unit: '°' });
            S('more', '透明度', 'range', num(line.opacity, 100), (v) => { line.opacity = v; },
                { min: 0, max: 100, step: 1, unit: '%' });
            // 引擎的 drawTextLine 早就支持字体/字重/描边/阴影/自动对比，
            // 面板一直只给了字号和颜色 —— 白字压在亮画面上根本读不清。
            S('style2', '字体', 'select', line.fontFamily || 'Microsoft YaHei', (v) => { line.fontFamily = v; },
                { options: [['Microsoft YaHei', '微软雅黑'], ['PingFang SC', '苹方'], ['SimSun', '宋体'],
                    ['SimHei', '黑体'], ['Courier New', 'Courier'], ['Arial', 'Arial'], ['Georgia', 'Georgia']] });
            S('style2', '字重', 'select', String(Number(line.fontWeight) || 400),
                (v) => { line.fontWeight = Number(v) || 400; },
                { options: [['300', '细'], ['400', '常规'], ['500', '中黑'], ['700', '粗']] });
            S('style2', '自动对比色', 'check', Number(line.autoContrast) === 1,
                (v) => { line.autoContrast = v ? 1 : 0; },
                { hint: '压在亮处自动转深色字，看不清时先开这个' });
            S('style2', '文字描边', 'check', Number(line.strokeEnable) === 1,
                (v) => { line.strokeEnable = v ? 1 : 0; });
            S('style2', '描边宽度', 'range', Number(line.strokeWidth) || 6,
                (v) => { line.strokeWidth = v; }, { min: 1, max: 24, step: 1, unit: '' });
            S('style2', '描边颜色', 'color', color(line.strokeColorHex, '#000000'),
                (v) => { line.strokeColorHex = v; });
            S('style2', '文字阴影', 'check', Number(line.enableShadow) === 1,
                (v) => { line.enableShadow = v ? 1 : 0; });
            S('style2', '阴影模糊', 'range', num(line.shadowBlur, 8),
                (v) => { line.shadowBlur = v; }, { min: 0, max: 40, step: 1, unit: '' });
            S('style2', '阴影 X', 'range', num(line.shadowOffsetX, 0),
                (v) => { line.shadowOffsetX = v; }, { min: -30, max: 30, step: 1, unit: '' });
            S('style2', '阴影 Y', 'range', num(line.shadowOffsetY, 3),
                (v) => { line.shadowOffsetY = v; }, { min: -30, max: 30, step: 1, unit: '' });
            S('style2', '阴影颜色', 'color', color(line.shadowColorHex, '#000000'),
                (v) => { line.shadowColorHex = v; });
        }
        S('sign', '署名内容', 'text', t.userSignature || '', (v) => { t.userSignature = v; },
            { only: 'rowSignText' });
        S('sign', '署名字体', 'select', t.signFont || 'Courier New', (v) => { t.signFont = v; },
            { options: [['Courier New', 'Courier New'], ['Microsoft YaHei', '微软雅黑'], ['SimSun', '宋体'], ['Trebuchet MS', 'Trebuchet']],
              only: 'rowSignFont' });
        S('sign', '署名颜色', 'color', color(t.signColor, '#555555'), (v) => { t.signColor = v; },
            { only: 'rowSignColor' });
        S('sign', '署名大小', 'range', Math.round((t.signSize == null ? 1 : t.signSize) * 100),
            (v) => { t.signSize = v / 100; }, { min: 50, max: 200, step: 5, unit: '%', only: 'rowSignSize' });
        S('sign', '显示头像', 'check', t.avatarShow !== 0, (v) => { t.avatarShow = v ? 1 : 0; },
            { only: 'rowAvatarShow' });
        S('sign', '头像大小', 'range', Math.round((t.avatarScale == null ? 0.85 : t.avatarScale) * 100),
            (v) => { t.avatarScale = v / 100; }, { min: 50, max: 160, step: 5, unit: '%', only: 'rowAvatarScale' });

        // 苹果信息卡 / 联名水印：字段与烘焙引擎一致（appleCard / xmLeica），
        // 此前手机版只能套用预设默认值，改不了日期、联名品牌与配色。
        // 分组靠 StyleCaps 的 DECLARED 行显隐，选别的风格时不会摆一堆无效控件。
        const ac = t.appleCard || (t.appleCard = {});
        const xc = t.xmLeica || (t.xmLeica = {});
        const ASET = (k) => (v) => { ac[k] = v; };
        const XSET = (k) => (v) => { xc[k] = v; };
        const PCT = (k, def) => [Math.round((ac[k] == null ? def : ac[k]) * 100), (v) => { ac[k] = v / 100; }];
        const XPCT = (k, def) => [Math.round((xc[k] == null ? def : xc[k]) * 100), (v) => { xc[k] = v / 100; }];
        const [aModel, setAModel] = PCT('modelScale', 1);
        const [aParam, setAParam] = PCT('paramScale', 1);
        const [aDate, setADate] = PCT('dateScale', 1);
        const [aLogo, setALogo] = PCT('logoScale', 1);
        const [aLine, setALine] = PCT('lineScale', 1);
        const [aOpacity, setAOpacity] = PCT('logoOpacity', 1);
        const [xBrand, setXBrand] = XPCT('brandScale', 1);
        const [xLine, setXLine] = XPCT('lineScale', 1);
        const [xLogo, setXLogo] = XPCT('logoScale', 1);
        const [xOpacity, setXOpacity] = XPCT('logoOpacity', 1);
        const [xPad, setXPad] = XPCT('padScale', 1);
        const [xScrim, setXScrim] = XPCT('scrim', 1);
        const [xTrack, setXTrack] = XPCT('brandTracking', 1);
        const FONT = [['Arial', 'Arial'], ['Microsoft YaHei', '微软雅黑'],
            ['PingFang SC', '苹方'], ['Courier New', 'Courier New']];

        S('apple', '日期文字', 'text', ac.dateText || '', ASET('dateText'), { only: 'rowAppleDate' });
        S('apple', '字体', 'select', ac.fontFamily || 'Arial', ASET('fontFamily'),
            { options: FONT, only: 'rowAppleFont' });
        [['showBrand', '品牌'], ['showModel', '型号'], ['showParams', '参数'],
            ['showDate', '日期'], ['showLogo', 'Logo'], ['showLine', '竖线']].forEach(([k, label]) => {
            S('apple', '显示' + label, 'check', ac[k] !== 0, (v) => { ac[k] = v ? 1 : 0; },
                { only: 'rowAppleShow' });
        });
        [['modelScale', '型号字号', aModel, setAModel, 'rowAppleModelSize'],
            ['paramScale', '参数字号', aParam, setAParam, 'rowAppleParamSize'],
            ['dateScale', '日期字号', aDate, setADate, 'rowAppleDateSize'],
            ['logoScale', 'Logo 大小', aLogo, setALogo, 'rowAppleLogoSize'],
            ['logoOpacity', 'Logo 不透明度', aOpacity, setAOpacity, 'rowAppleLogoOpacity'],
            ['lineScale', '竖线长度', aLine, setALine, 'rowAppleLineWidth']].forEach(([, label, v, set, only]) => {
            S('apple', label, 'range', v, set, { min: 0, max: 200, step: 5, unit: '%', only });
        });
        [['textColor', '主文字', '#ffffff'], ['subColor', '副文字', '#cccccc'],
            ['lineColor', '竖线', '#ffffff'], ['barBg', '背景条', '#000000']].forEach(([k, label, def]) => {
            S('apple', label, 'color', color(ac[k], def), ASET(k), { only: 'rowAppleColors' });
        });

        S('xm', '品牌字标', 'text', xc.brandText || '', XSET('brandText'), { only: 'rowXmText1' });
        S('xm', '主文案', 'text', xc.line1 || '', XSET('line1'), { only: 'rowXmText1' });
        S('xm', '副文案', 'text', xc.line2 || '', XSET('line2'), { only: 'rowXmText2' });
        S('xm', '联名 Logo 品牌', 'text', xc.partnerBrand || '', XSET('partnerBrand'),
            { only: 'rowXmPartner', hint: '如 Leica；留空 = 跟随相机品牌' });
        S('xm', '显示竖线', 'check', xc.showDiv !== 0, (v) => { xc.showDiv = v ? 1 : 0; },
            { only: 'rowXmShow' });
        S('xm', '底部渐变', 'check', xc.showScrim !== 0, (v) => { xc.showScrim = v ? 1 : 0; },
            { only: 'rowXmShow' });
        S('xm', '对齐', 'select', String(xc.align == null ? 0 : xc.align),
            (v) => { xc.align = Number(v) || 0; },
            { options: [['0', '左下'], ['1', '底部居中'], ['2', '右下']], only: 'rowXmAlign' });
        S('xm', '字体', 'select', xc.fontFamily || 'Arial', XSET('fontFamily'),
            { options: FONT, only: 'rowXmFont' });
        [['brandScale', '字标字号', xBrand, setXBrand, 'rowXmBrandSize'],
            ['lineScale', '文案字号', xLine, setXLine, 'rowXmLineSize'],
            ['logoScale', 'Logo 大小', xLogo, setXLogo, 'rowXmLogoSize'],
            ['logoOpacity', 'Logo 不透明度', xOpacity, setXOpacity, 'rowXmLogoOpacity'],
            ['padScale', '离边缘距离', xPad, setXPad, 'rowXmPad'],
            ['scrim', '渐变强度', xScrim, setXScrim, 'rowXmScrim'],
            ['brandTracking', '字标字距', xTrack, setXTrack, 'rowXmBrandTrack']].forEach(([, label, v, set, only]) => {
            S('xm', label, 'range', v, set, { min: 0, max: 200, step: 5, unit: '%', only });
        });
        S('xm', '文案字重', 'select', String(xc.lineWeight || 600),
            (v) => { xc.lineWeight = Number(v) || 600; },
            { options: [['400', '常规'], ['500', '中黑'], ['600', '半粗'], ['700', '粗']], only: 'rowXmLineWeight' });
        S('xm', 'Logo 原色', 'check', (xc.logoRaw || 0) === 1, (v) => { xc.logoRaw = v ? 1 : 0; },
            { only: 'rowXmLogoColor' });
        [['textColor', '主文字', '#ffffff'], ['subColor', '副文字', '#cccccc'],
            ['divColor', '竖线', '#ffffff'], ['logoColor', 'Logo 上色', '#ffffff']].forEach(([k, label, def]) => {
            S('xm', label, 'color', color(xc[k], def), XSET(k), { only: 'rowXmColors' });
        });

        S('exif', 'EXIF 参数条', 'check', (decor.exifAutoText || 0) === 1,
            (v) => { decor.exifAutoText = v ? 1 : 0; }, { only: 'rowExifText' });
        S('exif', '等效焦距', 'check', (t.focalEq || 0) === 1, (v) => { t.focalEq = v ? 1 : 0; },
            { only: 'rowFocalEq' });
        S('exif', '参数组', 'camlib', '', () => {});
        [['brand', '品牌'], ['model', '型号'], ['focal', '焦距'], ['aperture', '光圈'],
            ['iso', 'ISO'], ['shutter', '快门']].forEach(([k, label]) => {
            S('exif', label, 'text', man[k] || '', (v) => { man[k] = v; });
        });

        S('param', '参数字号', 'range', t.paramFontSize == null ? 33 : t.paramFontSize,
            (v) => { t.paramFontSize = v; },
            { min: 0, max: 160, step: 1, unit: '', only: 'rowParamFontSize',
              hint: '0 = 跟随照片短边自动缩放' });
        S('param', '参数位置', 'select', t.paramPosition || 'CENTER', (v) => { t.paramPosition = v; },
            { options: [['CENTER', '居中'], ['LEFT', '左'], ['RIGHT', '右'], ['TOP', '上']], only: 'rowParamPos' });
        return out;
    }

    function textHtml(t) {
        const decor = t.decorConfig || (t.decorConfig = {});
        const lines = decor.textLines || (decor.textLines = []);
        if (selectedText >= lines.length) selectedText = Math.max(0, lines.length - 1);
        let out = `<div class="text-acts">`
            + `<button id="btnAddText" type="button">＋ 添加文字</button>`
            + (lines.length ? `<button id="btnDeleteText" type="button">删除选中</button>` : '')
            + `</div><div class="text-acts">`
            + `<button id="btnTextAutoFont" type="button">文字跟随图片</button>`
            + `<button id="btnParamFsAuto" type="button">参数字号自动</button></div>`;
        if (lines.length) {
            const cur = lines[Math.max(0, Math.min(lines.length - 1, selectedText))] || {};
            out += `<p class="ctl-sub">正在编辑：<b>${esc(String(cur.text || '文字').slice(0, 16))}</b>`
                + ` · 点画布或「图层」换行</p>`;
        }
        // 选哪一行走到画布上点，或在底部「图层」里选；这里不再重复一排文字行胶囊。
        // 与边框页同一张能力表：当前风格不画的署名/头像/参数行不再摆出来
        const vis = (window.StyleCaps && window.StyleCaps.visibleRows)
            ? Object.assign({}, window.StyleCaps.visibleRows(style)) : {};
        const pfName = String(t.photoFrameStyle || '').toUpperCase();
        const frame = !!(pfName && pfName !== 'NONE');
        // 图层 / 卡片路径（engine.js）不读参数字号、参数位置与 35mm 换算；
        // 相框路径（engine-styles）才读。与上面的 EXIF 参数条正好相反。
        if (!frame) { vis.rowParamFontSize = false; vis.rowParamPos = false; }
        vis.rowFocalEq = frame;
        vis.rowExifText = !frame;
        const list = textDefs(t).filter((c) => !(c.only && vis[c.only] === false));
        for (const [key, title] of TEXT_GROUPS) {
            const rows = list.filter((c) => c.g === key);
            if (!rows.length) continue;
            const body = rows.map((c) => {
                c.id = ctls.length;
                if (c.def == null) c.def = c.value;
                ctls.push(c);
                return rowHtml(c);
            }).join('');
            out += `<details class="ctl-group"${key === 'free' ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
        }
        return out;
    }

    const SYMBOLS = ['★', '♥', '✦', '✓', '●', '☀'];

    function elemsOf(t) {
        const decor = t.decorConfig || (t.decorConfig = {});
        const logos = t.logoElements || (t.logoElements = []);
        const stickers = decor.stickers || (decor.stickers = []);
        const texts = decor.textLines || (decor.textLines = []);
        const out = [];
        logos.forEach((o, i) => out.push({ key: `logo:${i}`, kind: 'logo', obj: o,
            label: String(o.name || 'Logo').slice(0, 8) }));
        stickers.forEach((o, i) => out.push({ key: `sticker:${i}`, kind: 'sticker', obj: o, label: '贴纸 ' + (i + 1) }));
        texts.forEach((o, i) => {
            if (o.align === 'free') out.push({ key: `text:${i}`, kind: 'text', obj: o,
                label: String(o.text || '文字').slice(0, 8) });
        });
        if (!out.some((e) => e.key === selectedEl)) selectedEl = out.length ? out[0].key : '';
        selectedKeys = new Set(Array.from(selectedKeys).filter((k) => out.some((e) => e.key === k)));
        return out;
    }

    function findEl(list, key) { return list.find((e) => e.key === key) || null; }

    function setElPos(e, x, y) {
        const o = e.obj;
        if (e.kind === 'logo') { o.rel = 0; o.x = Math.round(x); o.y = Math.round(y); }
        else { o.x = Math.round(x); o.y = Math.round(y); }
    }

    function targets() {
        const all = elemsOf(tmpl);
        if (multiSelect && selectedKeys.size) return all.filter((e) => selectedKeys.has(e.key));
        const cur = findEl(all, selectedEl);
        return cur ? [cur] : [];
    }

    // Logo / 贴纸的 x/y 是「画布像素」口径（引擎原样绘制，拖动也直接写指针像素），
    // 和自由文字的逻辑显示像素不是一套；用 baseW 会让它们在大图上落到画布外。
    function pxSpace() {
        return {
            w: Math.max(100, Number(info.pxW) || Number(info.baseW) || 1000),
            h: Math.max(100, Number(info.pxH) || Number(info.baseH) || 1000)
        };
    }

    function elPos(e) {
        const o = e.obj;
        if (e.kind === 'logo' && !(typeof o.x === 'number' && typeof o.y === 'number')) {
            const ps = pxSpace();
            return {
                x: Math.round((o.rx == null ? 0.5 : o.rx) * ps.w),
                y: Math.round((o.ry == null ? 0.5 : o.ry) * ps.h)
            };
        }
        return { x: num(o.x, 0), y: num(o.y, 0) };
    }

    function badge(text, symbol) {
        const c = document.createElement('canvas');
        const w = symbol ? 96 : 320, h = 96;
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        g.font = symbol ? '64px sans-serif' : 'bold 44px "Microsoft YaHei", sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.lineWidth = symbol ? 2 : 6;
        g.strokeStyle = 'rgba(0,0,0,.55)';
        g.fillStyle = '#ffffff';
        g.strokeText(symbol || text, w / 2, h / 2);
        g.fillText(symbol || text, w / 2, h / 2);
        return c.toDataURL('image/png');
    }

    function addBadge(t, text, symbol) {
        const ps = pxSpace();
        const bw = ps.w, bh = ps.h;
        const list = t.logoElements || (t.logoElements = []);
        list.push({
            dataUrl: badge(text, symbol),
            name: symbol ? `标记 ${symbol}` : `文字 ${text || 'Logo'}`,
            size: symbol ? 90 : Math.min(240, Math.round(bw * 0.22)),
            opacity: 100, rotation: 0,
            x: Math.round(bw / 2), y: Math.round(bh / 2), z: list.length + 1
        });
        selectedEl = `logo:${list.length - 1}`;
    }

    function addSticker(t, symbol) {
        const decor = t.decorConfig || (t.decorConfig = {});
        const list = decor.stickers || (decor.stickers = []);
        const ps = pxSpace();
        list.push({
            src: badge('', symbol), x: Math.round(ps.w / 2),
            y: Math.round(ps.h / 2),
            scale: 1, opacity: 100, rotation: 0, z: list.length + 1
        });
        selectedEl = `sticker:${list.length - 1}`;
    }

    function elDefs(t, cur) {
        const o = cur.obj;
        const pos = elPos(cur);
        const ps = pxSpace();
        const bw = ps.w, bh = ps.h;
        const bwRange = bw * 2, bhRange = bh * 2;
        const out = [];
        const S = (label, type, value, setter, extra) =>
            out.push(Object.assign({ g: 'geo', label, type, value, set: setter }, extra || {}));
        S('位置 X', 'range', pos.x, (v) => {
            if (cur.kind === 'logo') { o.rel = 0; o.x = v; }
            else o.x = v;
        }, { min: -bw, max: bwRange, step: 5, unit: '' });
        S('位置 Y', 'range', pos.y, (v) => {
            if (cur.kind === 'logo') { o.rel = 0; o.y = v; }
            else o.y = v;
        }, { min: -bh, max: bhRange, step: 5, unit: '' });
        S('透明度', 'range', num(o.opacity, 100), (v) => { o.opacity = v; },
            { min: 0, max: 100, step: 1, unit: '%' });
        S('旋转', 'range', num(o.rotation, 0), (v) => { o.rotation = v; },
            { min: -180, max: 180, step: 5, unit: '°' });
        if (cur.kind === 'logo') {
            S('大小', 'range', num(o.size, 80), (v) => { o.size = v; },
                { min: 10, max: bwRange, step: 5, unit: '' });
        } else if (cur.kind === 'sticker') {
            S('大小', 'range', Math.round(num(o.scale, 1) * 100), (v) => { o.scale = v / 100; },
                { min: 10, max: 400, step: 5, unit: '%' });
        } else {
            S('字号', 'range', num(o.fontSize, 48), (v) => { o.fontSize = v; },
                { min: 12, max: 240, step: 1, unit: '' });
        }
        return out;
    }

    function elementHtml(t) {
        const list = elemsOf(t);
        const cur = findEl(list, selectedEl);
        let out = `<div class="text-acts">`
            + `<button id="btnImportLogo" type="button">＋ 导入图片 Logo</button>`
            + `<button id="btnAddTextLogo" type="button">＋ 用文字做 Logo</button>`
            + `<button id="btnAddSticker" type="button">＋ 贴纸 ★</button></div>`
            + `<div class="ctl-row"><label>Logo 文字</label><input type="text" data-draft-logo value="${esc(draftLogoText)}"></div>`
            + `<p class="ctl-sub">或加个内置标记 / 贴纸：</p><div class="chips">`
            + SYMBOLS.map((s) => `<button class="chip" data-symbol="${esc(s)}">${esc(s)}</button>`).join('')
            + `</div>`;
        if (!list.length) {
            return out + '<p class="panel-note">还没有 Logo / 贴纸 / 自由文字。添加一个，或去「文字」页加自由文字。</p>';
        }
        const activeCls = (k) => ((multiSelect ? selectedKeys.has(k) : k === selectedEl) ? ' active' : '');
        // 选择 / 批量操作和下方的几何滑杆都收起来：画布点选、图层清单和顶部检查器
        // 已经能完成日常操作；这里只留「添加」和「高级」两类入口，首屏更干净。
        out += `<details class="ctl-group"><summary>选择与批量操作</summary>`
            + `<div class="chips">` + list.map((e) =>
                `<button class="chip${activeCls(e.key)}" data-el-key="${esc(e.key)}">${esc(e.label)}</button>`
            ).join('') + `</div><div class="text-acts">`
            + `<button id="btnMultiEl" type="button">${multiSelect ? '退出多选' : '多选'}</button>`
            + `<button id="btnCopyEl" type="button">复制</button>`
            + `<button id="btnDeleteEl" type="button">删除</button>`
            + `<button id="btnClearEls" type="button">清空</button></div>`
            + `<div class="text-acts"><button id="btnZUp" type="button">上移一层</button>`
            + `<button id="btnZDown" type="button">下移一层</button></div>`;
        if (multiSelect && selectedKeys.size > 1) {
            out += `<p class="ctl-sub">对齐选中元素</p><div class="text-acts">`
                + [['left', '左对齐'], ['hcenter', '水平居中'], ['right', '右对齐'],
                    ['top', '顶端对齐'], ['vcenter', '垂直居中'], ['bottom', '底端对齐']]
                    .map(([k, label]) => `<button data-align="${k}" type="button">${label}</button>`).join('')
                + `</div>`;
        }
        out += `</details>`;
        if (cur) {
            const rows = elDefs(t, cur).map((c) => {
                c.id = ctls.length;
                if (c.def == null) c.def = c.value;
                ctls.push(c);
                return rowHtml(c);
            }).join('');
            out += `<details class="ctl-group"><summary>${cur.kind === 'logo' ? 'Logo' : cur.kind === 'sticker' ? '贴纸' : '文字'} 位置与大小（精细）</summary>${rows}</details>`;
        }
        return out;
    }

    function jsonToB64(json) {
        const bytes = new TextEncoder().encode(json);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return btoa(bin);
    }

    function b64ToJson(b64) {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(bytes);
    }

    async function copyText(text) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                return;
            }
        } catch (_) { /* 退回 execCommand */ }
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0;left:0;top:0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (_) {}
        ta.remove();
    }

    function validTemplate(d) {
        if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
        // 桌面版只认 photoFrameStyle 字符串；手机上「无相框风格」的预设压根没有这个键，
        // 分享码会被误判为无效。放宽到任何带模板字段的对象。
        return !!(Array.isArray(d.layerList) || Array.isArray(d.aiLayers) || Array.isArray(d.layers)
            || d.decorConfig || d.baseMargin || typeof d.templateName === 'string'
            || typeof d.photoFrameStyle === 'string');
    }

    function templateHtml(t) {
        return `<div class="ctl-row"><label>名称</label><input type="text" data-tpl-name value="${esc(t.templateName || '')}"></div>`
            + `<div class="text-acts">`
            + `<button id="btnTplReset" type="button">恢复预设默认</button>`
            + `<button id="btnTplSave" type="button">保存模板</button>`
            + `<button id="btnTplDelete" type="button">删除模板</button></div>`
            + `<div class="text-acts">`
            + `<button id="btnTplExport" type="button">导出配置</button>`
            + `<button id="btnTplImport" type="button">导入配置</button></div>`
            + `<div class="text-acts">`
            + `<button id="btnTplShare" type="button">复制分享码</button>`
            + `<button id="btnTplPaste" type="button">导入分享码</button></div>`
            + `<p class="ctl-sub">粘贴分享码（QFSCFG1: 开头）</p>`
            + `<textarea class="share-input" data-share-input rows="3" placeholder="QFSCFG1:..."></textarea>`
            + `<details class="ctl-group" open><summary>已保存的模板</summary>`
            + `<div id="savedTemplates" class="chips"></div></details>`;
    }

    let fxCtls = [];

    // 调色页「效果」：暗角/漏光/颗粒，字段与桌面 app.js 的这组滑块完全一致
    function fxHtml(t) {
        const le = t.lightEffect || (t.lightEffect = {});
        fxCtls = [];
        const rows = [
            { label: '暗角强度', type: 'range', min: -100, max: 100, step: 1, unit: '',
              value: Math.round(num(le.vignetteStrength, 0)),
              set: (v) => { le.vignetteStrength = v; le.vignetteEnable = Math.abs(v) > 0 ? 1 : 0; } },
            { label: '暗角羽化', type: 'range', min: 0, max: 100, step: 1, unit: '%',
              value: Math.round(num(le.vignetteFeather, 50)),
              set: (v) => { le.vignetteFeather = v; } },
            { label: '漏光透明度', type: 'range', min: 0, max: 100, step: 1, unit: '%',
              value: Math.round(num(le.lightLeakOpacity, 0)),
              set: (v) => { le.lightLeakOpacity = v; le.lightLeakEnable = v > 0 ? 1 : 0; } },
            { label: '漏光类型', type: 'select', value: le.lightLeakType || 'warm',
              options: [['warm', '暖色'], ['cool', '冷色'], ['green', '绿色']],
              set: (v) => { le.lightLeakType = v; } },
            { label: '漏光角度', type: 'range', min: 0, max: 360, step: 5, unit: '°',
              value: Math.round(num(le.lightLeakAngle, 225)),
              set: (v) => { le.lightLeakAngle = v; } },
            { label: '颗粒强度', type: 'range', min: 0, max: 100, step: 1, unit: '',
              value: Math.round(num(le.filmGrainIntensity, 0)),
              set: (v) => { le.filmGrainIntensity = v; le.filmGrainEnable = v > 0 ? 1 : 0; } }
        ];
        const body = rows.map((c) => {
            c.id = fxCtls.length;
            fxCtls.push(c);
            return rowHtml(c);
        }).join('');
        return `<details class="ctl-group" open><summary>效果</summary>${body}`
            + `<div class="puzzle-acts"><button id="btnFxReset" type="button">重置效果</button></div></details>`;
    }

    // tpl 必须由调用方传入当前模板：调色页直接调 fxHtml 而不走 html()，
    // 内部 tmpl 还停在上一张编辑子页，拿它重置会改了个寂寞。
    function bindFx(panel, onChange, onRebuild, tpl) {
        panel.querySelectorAll('[data-ctl]').forEach((el) => {
            const c = fxCtls[Number(el.dataset.ctl)];
            if (!c) return;
            const ev = c.type === 'select' ? 'change' : 'input';
            el.addEventListener(ev, () => {
                const v = c.type === 'range' ? Number(el.value) : el.value;
                c.set(v);
                const out = panel.querySelector(`[data-out="${c.id}"]`);
                if (out && c.type === 'range') out.textContent = v + (c.unit || '');
                onChange();
            });
        });
        const reset = panel.querySelector('#btnFxReset');
        if (reset) reset.addEventListener('click', () => {
            const target = tpl || tmpl;
            const le = target.lightEffect || (target.lightEffect = {});
            le.vignetteStrength = 0; le.vignetteEnable = 0; le.vignetteFeather = 50;
            le.lightLeakOpacity = 0; le.lightLeakEnable = 0;
            le.lightLeakType = 'warm'; le.lightLeakAngle = 225;
            le.filmGrainIntensity = 0; le.filmGrainEnable = 0;
            onRebuild();
        });
    }

    function rowHtml(c) {
        const id = c.id;
        let input = '';
        if (c.type === 'edge') return edgeRowHtml(c.tpl);
        if (c.type === 'ratio') return ratioRowHtml(c.tpl);
        if (c.type === 'camlib') return camLibRowHtml(c.tpl);
        if (c.type === 'range') {
            const shown = (c.label === '参数字号' && Number(c.value) === 0) ? '自动' : c.value + (c.unit || '');
            // 没有 data-reset 时 defaultValue 就是当前值，双击复位会变成空操作
            const def = c.def != null ? c.def : c.value;
            input = `<input type="range" data-ctl="${id}" data-reset="${def}" min="${c.min}" max="${c.max}" step="${c.step}" value="${c.value}">`
                + `<output data-out="${id}">${shown}</output>`;
        } else if (c.type === 'select') {
            input = `<select data-ctl="${id}">` + c.options.map(([v, label]) =>
                `<option value="${v}"${v === c.value ? ' selected' : ''}>${label}</option>`).join('') + `</select>`;
        } else if (c.type === 'color') {
            input = `<input type="color" data-ctl="${id}" value="${c.value}">`;
        } else if (c.type === 'text') {
            input = `<input type="text" data-ctl="${id}" value="${esc(c.value)}">`;
        } else if (c.type === 'check') {
            input = `<input type="checkbox" data-ctl="${id}"${c.value ? ' checked' : ''}>`;
        }
        return `<div class="ctl-row"><label>${c.label}</label>${input}</div>`
            + (c.hint ? `<p class="ctl-hint">${c.hint}</p>` : '');
    }

    function html(sub, tpl, styleName, extra) {
        tmpl = tpl;
        style = String(styleName || '');
        info = extra || {};
        ctls = [];
        if (sub === 'text') return textHtml(tmpl);
        if (sub === 'element') return elementHtml(tmpl);
        if (sub === 'style') return templateHtml(tmpl);
        if (sub !== 'border') return '<p class="panel-note">未知编辑子页</p>';
        const rows = window.StyleParams || {};
        const vis = (window.StyleCaps && window.StyleCaps.visibleRows)
            ? Object.assign({}, window.StyleCaps.visibleRows(style)) : {};
        const caps = (window.StyleCaps && window.StyleCaps.caps)
            ? window.StyleCaps.caps(style) : {};
        const pfName = String(tmpl.photoFrameStyle || '').toUpperCase();
        const frame = !!(pfName && pfName !== 'NONE');
        const card = !frame && (Number((tmpl.baseMargin || {}).bgBlurEnable) || 0) === 1;
        // 图层组只服务「默认模板」：相框/卡片管线不画 layerList，这四组拖了也不会变
        const showLayers = !frame && !card;
        // 卡片与图层模板都读背景模糊；相框风格按能力表决定
        if (!frame) { vis.rowBgBlur = true; vis.rowBgBlurInt = true; }
        else if (!vis.rowBgBlurInt) {
            // 与桌面同口径：支持「开/关模糊」的风格，打开后才出现程度滑块
            vis.rowBgBlurInt = !!caps.bi || (vis.rowBgBlur === true && blurOnOf(tmpl));
        }
        // 背景明暗 / 底部文字排版只服务「背景模糊·经典 / 日期」
        const blurAdv = (window.StyleCaps && window.StyleCaps.BLUR_STYLES || []).indexOf(pfName) >= 0;
        vis.rowBlurBackdropDim = blurAdv;
        vis.rowBlurTextOffset = blurAdv;
        vis.rowBlurTextGap = blurAdv;
        // EXIF 参数条只对图层/卡片有效；相框风格自己画参数，勾了也不会变
        vis.rowExifText = !frame;
        // 模糊程度只在「图片模糊」这种填充下才有意义
        const curLayer = layerOf(tmpl);
        vis.rowFillBlur = String(((curLayer.fillConfig || {}).fillType) || '') === 'blur';
        const posOK = !frame || ((window.StyleCaps && window.StyleCaps.supportsOffset)
            ? window.StyleCaps.supportsOffset(pfName) : true);
        let out = '';
        for (const [key, title] of GROUPS) {
            if (!showLayers && (key === 'fill' || key === 'stroke' || key === 'corner' || key === 'shadow')) continue;
            if (key === 'pos' && !posOK) continue;
            if (key === 'blur' && !vis.rowBgBlur && !vis.rowBgBlurInt) continue;
            const list = defs(tmpl).filter((c) => c.g === key && (!c.only || vis[c.only] !== false));
            if (!list.length) continue;
            const body = list.map((c) => {
                c.id = ctls.length;
                // 记住「进入面板时的值」供双击复位用（之后拖动不会改这个快照）
                if (c.def == null) c.def = c.value;
                ctls.push(c);
                return rowHtml(c);
            }).join('');
            out += `<details class="ctl-group"${key === 'basic' ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
        }
        if (!showLayers) {
            // 组直接消失会让人以为面板坏了：像桌面一样说明「谁在画边框、下一步去哪」。
            // 被能力表收起的留白/缩放/位移也一并交代，避免用户以为漏做了控件。
            const fixed = [];
            if (vis.rowGlobalMargin === false) fixed.push('留白');
            if (vis.rowImgScale === false) fixed.push('照片缩放');
            if (!posOK) fixed.push('照片位移');
            out += `<p class="panel-note">「${esc(tmpl.templateName || '当前预设')}」的边框由预设自己绘制`
                + (fixed.length ? `；${fixed.join('、')}也由预设固定` : '')
                + `；填充 / 描边 / 边框圆角 / 阴影不可用。换成图层模板预设后可逐项编辑。</p>`;
        }
        // 样式私有参数：缺省不写字段，拖过才写进 t.styleParams[STYLE]
        const params = rows.forStyle ? rows.forStyle(style) : [];
        if (params.length) {
            const byGroup = new Map();
            params.forEach((p) => {
                const g = p.group || '样式参数';
                if (!byGroup.has(g)) byGroup.set(g, []);
                byGroup.get(g).push(p);
            });
            let phtml = '';
            byGroup.forEach((list, g) => {
                phtml += `<p class="ctl-sub">${g}</p>`;
                list.forEach((p) => {
                    const c = {
                        id: ctls.length, type: 'range', label: p.label,
                        min: p.min, max: p.max, step: p.step, unit: p.unit || '%',
                        def: p.def != null ? p.def : rows.get(tmpl, style, p),
                        value: rows.get(tmpl, style, p), hint: p.hint,
                        set: (v) => rows.set(tmpl, style, p, v)
                    };
                    ctls.push(c);
                    phtml += rowHtml(c);
                });
            });
            phtml += `<div class="puzzle-acts"><button id="btnBorderParamReset" type="button">恢复样式默认</button></div>`;
            out += `<details class="ctl-group" open><summary>样式参数</summary>${phtml}</details>`;
        }
        return out || '<p class="panel-note">这个风格没有可调参数</p>';
    }

    function bind(panel, onChange, onRebuild, onReplaced, onImportLogo) {
        panel.querySelectorAll('[data-ctl]').forEach((el) => {
            const c = ctls[Number(el.dataset.ctl)];
            if (!c) return;
            const ev = (c.type === 'select' || c.type === 'check') ? 'change' : 'input';
            el.addEventListener(ev, () => {
                const v = c.type === 'range' ? Number(el.value)
                    : (c.type === 'check' ? el.checked : el.value);
                c.set(v);
                const out = panel.querySelector(`[data-out="${c.id}"]`);
                if (out && c.type === 'range') {
                    out.textContent = (c.label === '参数字号' && Number(v) === 0) ? '自动' : v + (c.unit || '');
                }
                onChange();
                // 开关背景模糊会切换渲染管线（图层 → 卡片），图层组是否可见要跟着重排
                if (c.label === '开启背景模糊') onRebuild();
                // 填充方式决定「模糊程度」在不在，必须重排
                if (c.label === '填充方式') onRebuild();
            });
        });
        const reset = panel.querySelector('#btnBorderParamReset');
        if (reset) reset.addEventListener('click', () => {
            if (window.StyleParams && window.StyleParams.reset) window.StyleParams.reset(tmpl, style);
            onRebuild();
        });
        bindEdge(panel, onChange);
        bindRatio(panel, onChange);
        bindCamLib(panel, onChange, onRebuild);
        const add = panel.querySelector('#btnAddText');
        if (add) add.addEventListener('click', () => { addText(tmpl); onRebuild(); });
        const del = panel.querySelector('#btnDeleteText');
        if (del) del.addEventListener('click', () => {
            const lines = (tmpl.decorConfig || {}).textLines || [];
            if (lines.length) lines.splice(selectedText, 1);
            selectedText = Math.max(0, selectedText - 1);
            onRebuild();
        });
        panel.querySelectorAll('[data-text-index]').forEach((b) => {
            b.addEventListener('click', () => {
                selectedText = Number(b.dataset.textIndex) || 0;
                onRebuild();
            });
        });

        const importLogo = panel.querySelector('#btnImportLogo');
        if (importLogo) importLogo.addEventListener('click', () => { if (onImportLogo) onImportLogo(); });
        const draft = panel.querySelector('[data-draft-logo]');
        if (draft) draft.addEventListener('input', () => { draftLogoText = draft.value; });
        const addLogo = panel.querySelector('#btnAddTextLogo');
        if (addLogo) addLogo.addEventListener('click', () => { addBadge(tmpl, draftLogoText); onRebuild(); });
        const addStickerBtn = panel.querySelector('#btnAddSticker');
        if (addStickerBtn) addStickerBtn.addEventListener('click', () => { addSticker(tmpl, '★'); onRebuild(); });
        panel.querySelectorAll('[data-symbol]').forEach((b) => {
            b.addEventListener('click', () => { addBadge(tmpl, '', b.dataset.symbol); onRebuild(); });
        });
        panel.querySelectorAll('[data-el-key]').forEach((b) => {
            b.addEventListener('click', () => {
                selectElement(b.dataset.elKey, multiSelect);
                onRebuild();
            });
        });
        const multiBtn = panel.querySelector('#btnMultiEl');
        if (multiBtn) multiBtn.addEventListener('click', () => {
            multiSelect = !multiSelect;
            selectedKeys = new Set();
            if (selectedEl) selectedKeys.add(selectedEl);
            onRebuild();
        });

        const listFor = (kind) => {
            const decor = tmpl.decorConfig || (tmpl.decorConfig = {});
            if (kind === 'logo') return tmpl.logoElements || (tmpl.logoElements = []);
            if (kind === 'sticker') return decor.stickers || (decor.stickers = []);
            return decor.textLines || (decor.textLines = []);
        };
        const copyEl = panel.querySelector('#btnCopyEl');
        if (copyEl) copyEl.addEventListener('click', () => {
            const cur = findEl(elemsOf(tmpl), selectedEl);
            if (cur) {
                const list = listFor(cur.kind);
                const dup = JSON.parse(JSON.stringify(cur.obj));
                const pos = elPos(cur);
                if (cur.kind === 'logo') { dup.rel = 0; dup.x = pos.x + 30; dup.y = pos.y + 30; }
                else { dup.x = pos.x + 30; dup.y = pos.y + 30; }
                list.push(dup);
                selectedEl = `${cur.kind}:${list.length - 1}`;
            }
            onRebuild();
        });
        const autoFont = panel.querySelector('#btnTextAutoFont');
        if (autoFont) autoFont.addEventListener('click', () => {
            const cur = findEl(elemsOf(tmpl), selectedEl);
            const line = cur && cur.kind === 'text' ? cur.obj : null;
            if (!line || line._qfAutoFs == null) { hint('这是手动添加的文字，没有预设基准字号'); return; }
            const im = window.App && window.App.image;
            const el = (im && im.el) || {};
            const edge = Math.min(Number(im && im.srcW) || Number(el.naturalWidth) || 2000,
                Number(im && im.srcH) || Number(el.naturalHeight) || 2000) || 2000;
            const k = Math.max(0.5, Math.min(2.5, edge / 2000));
            // 与导入时同一口径：再乘「预览代理 / 原图」，否则预览里的字会比成片大一截。
            const pk = (typeof window.qfProxyRatio === 'function' && im)
                ? window.qfProxyRatio(im) : 1;
            line.fontSize = Math.max(6, Math.round(line._qfAutoFs * k * pk));
            onChange(); onRebuild();
            hint('已恢复跟随图片大小');
        });
        const paramAuto = panel.querySelector('#btnParamFsAuto');
        if (paramAuto) paramAuto.addEventListener('click', () => {
            tmpl.paramFontSize = 0;
            onChange(); onRebuild();
            hint('参数字号已设为自动');
        });

        const delEl = panel.querySelector('#btnDeleteEl');
        if (delEl) delEl.addEventListener('click', () => {
            const picked = targets().map((e) => ({ kind: e.kind, i: Number(e.key.split(':')[1]) }))
                .sort((a, b) => b.i - a.i);
            picked.forEach((p) => listFor(p.kind).splice(p.i, 1));
            selectedEl = ''; selectedKeys = new Set();
            onRebuild();
        });
        const zUp = panel.querySelector('#btnZUp');
        const zDown = panel.querySelector('#btnZDown');
        const shiftZ = (d) => {
            targets().forEach((e) => { e.obj.z = num(e.obj.z, 0) + d; });
            onChange(); onRebuild();
        };
        if (zUp) zUp.addEventListener('click', () => shiftZ(1));
        if (zDown) zDown.addEventListener('click', () => shiftZ(-1));
        panel.querySelectorAll('[data-align]').forEach((b) => {
            b.addEventListener('click', () => {
                const list = targets();
                if (list.length < 2) return;
                const pts = list.map((e) => elPos(e));
                const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
                const minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
                const minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
                list.forEach((e) => {
                    const p = elPos(e);
                    let x = p.x, y = p.y;
                    switch (b.dataset.align) {
                        case 'left': x = minX; break;
                        case 'hcenter': x = (minX + maxX) / 2; break;
                        case 'right': x = maxX; break;
                        case 'top': y = minY; break;
                        case 'vcenter': y = (minY + maxY) / 2; break;
                        case 'bottom': y = maxY; break;
                    }
                    setElPos(e, x, y);
                });
                onChange(); onRebuild();
            });
        });
        const clearEls = panel.querySelector('#btnClearEls');
        if (clearEls) clearEls.addEventListener('click', () => {
            const decor = tmpl.decorConfig || (tmpl.decorConfig = {});
            tmpl.logoElements = [];
            decor.stickers = [];
            decor.textLines = (decor.textLines || []).filter((l) => l.align !== 'free');
            selectedEl = '';
            selectedText = 0;
            onRebuild();
        });

        const hint = (s) => { if (window.qfHint) window.qfHint(s); };
        const nameEl = panel.querySelector('[data-tpl-name]');
        if (nameEl) nameEl.addEventListener('input', () => { tmpl.templateName = nameEl.value; });

        const applyData = (data) => {
            if (!validTemplate(data)) { hint('配置无法识别'); return; }
            Object.keys(tmpl).forEach((k) => delete tmpl[k]);
            Object.assign(tmpl, JSON.parse(JSON.stringify(data)));
            if (typeof onReplaced === 'function') onReplaced();
            onChange();
            onRebuild();
            hint('已导入「' + (tmpl.templateName || '未命名配置') + '」');
        };
        const parseConfig = (text) => {
            const s = String(text || '').trim();
            if (!s) return null;
            if (s.indexOf('QFSCFG1:') === 0) {
                const d = JSON.parse(b64ToJson(s.slice(8).replace(/\s+/g, '')));
                return (d && d.kind === 'qfs-config' && d.template) ? d.template : d;
            }
            const d = JSON.parse(s);
            return (d && d.kind === 'qfs-config' && d.template) ? d.template : d;
        };
        const bundle = () => ({
            v: 1, kind: 'qfs-config', app: 'qingframe-web',
            name: tmpl.templateName || '我的配置',
            exportedAt: new Date().toISOString(),
            template: JSON.parse(JSON.stringify(tmpl))
        });

        const refreshSaved = async () => {
            const box = panel.querySelector('#savedTemplates');
            if (!box) return;
            let names = [];
            try { names = await window.qfsNative.listTemplates(); } catch (_) {}
            box.innerHTML = names.length
                ? names.map((n) => `<button class="chip" data-load-template="${esc(n)}">${esc(n)}</button>`).join('')
                : '<span class="panel-note">还没有保存的模板</span>';
            box.querySelectorAll('[data-load-template]').forEach((b) => {
                b.addEventListener('click', async () => {
                    try {
                        const d = await window.qfsNative.loadTemplate(b.dataset.loadTemplate);
                        if (d) applyData(d);
                    } catch (e) { hint('载入失败：' + ((e && e.message) || e)); }
                });
            });
        };
        refreshSaved();

        const btnResetTpl = panel.querySelector('#btnTplReset');
        if (btnResetTpl) btnResetTpl.addEventListener('click', () => {
            // 把当前模板还原成「刚套用这个预设」的样子；照片和已导入的素材不动
            if (typeof window.qfmResetPreset === 'function') window.qfmResetPreset();
            else hint('当前没有可恢复的预设');
        });

        const btnSave = panel.querySelector('#btnTplSave');
        if (btnSave) btnSave.addEventListener('click', async () => {
            const name = (nameEl && nameEl.value.trim()) || tmpl.templateName || '我的配置';
            tmpl.templateName = name;
            try {
                await window.qfsNative.saveTemplate(name, JSON.parse(JSON.stringify(tmpl)));
                hint('已保存模板「' + name + '」');
                refreshSaved();
            } catch (e) { hint('保存失败：' + ((e && e.message) || e)); }
        });
        const btnDelete = panel.querySelector('#btnTplDelete');
        if (btnDelete) btnDelete.addEventListener('click', async () => {
            const name = (nameEl && nameEl.value.trim()) || tmpl.templateName;
            if (!name) { hint('先填模板名称'); return; }
            try {
                await window.qfsNative.deleteTemplate(name);
                hint('已删除模板「' + name + '」');
                refreshSaved();
            } catch (e) { hint('删除失败：' + ((e && e.message) || e)); }
        });
        const btnExport = panel.querySelector('#btnTplExport');
        if (btnExport) btnExport.addEventListener('click', async () => {
            const name = tmpl.templateName || '我的配置';
            const json = JSON.stringify(bundle(), null, 2);
            const r = await window.qfsNative.saveText(json, name + '.json', 'application/json');
            hint(r && r.ok ? '配置已导出' : ('导出失败：' + ((r && r.error) || '未知错误')));
        });
        const btnImport = panel.querySelector('#btnTplImport');
        if (btnImport) btnImport.addEventListener('click', async () => {
            const r = await window.qfsNative.pickJson();
            if (!r) return;
            if (r.error) { hint('读取失败：' + r.error); return; }
            try { applyData(parseConfig(r.text)); }
            catch (e) { hint('配置解析失败：' + ((e && e.message) || e)); }
        });
        const btnShare = panel.querySelector('#btnTplShare');
        if (btnShare) btnShare.addEventListener('click', async () => {
            const code = 'QFSCFG1:' + jsonToB64(JSON.stringify(bundle()));
            await copyText(code);
            hint('分享码已复制（约 ' + Math.round(code.length / 1024) + ' KB）');
        });
        const btnPaste = panel.querySelector('#btnTplPaste');
        if (btnPaste) btnPaste.addEventListener('click', () => {
            const ta = panel.querySelector('[data-share-input]');
            if (!ta || !ta.value.trim()) { hint('先粘贴分享码'); return; }
            try { applyData(parseConfig(ta.value)); }
            catch (e) { hint('分享码无效：' + ((e && e.message) || e)); }
        });
    }

    // 画布点选元素后，让编辑页的列表高亮到同一个对象
    function selectElement(key, additive) {
        if (additive) {
            const k = String(key || '');
            if (!k) return;
            if (selectedKeys.has(k)) selectedKeys.delete(k); else selectedKeys.add(k);
            selectedEl = Array.from(selectedKeys).pop() || '';
        } else {
            selectedKeys = new Set();
            selectedEl = String(key || '');
            if (selectedEl) selectedKeys.add(selectedEl);
        }
        if (selectedEl && selectedEl.split(':')[0] === 'text') {
            selectedText = Number(selectedEl.split(':')[1]) || 0;
        }
    }

    window.QF_EditPanel = {
        html, bind, fxHtml, bindFx, selectElement,
        isMulti: () => multiSelect,
        getSelectedKeys: () => Array.from(selectedKeys)
    };
})();
