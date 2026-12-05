'use strict';
/* 手机版桌面对齐控件：混色器 + 点颜色。
 *
 * 字段（grade.mix / grade.samples）与烘焙引擎 app-grade.js + app-mix.js 已完成，
 * 手机版此前只是没有入口。本模块只生成控件、把 patch 交给调用方，
 * 不碰全局 App 状态；QfsMix.pass 由桌面同源脚本 app-mix.js 提供。
 */
(function () {
    const DEFAULT_BANDS = [
        { k: 'r', label: '红色' }, { k: 'o', label: '橙色' },
        { k: 'y', label: '黄色' }, { k: 'g', label: '绿色' },
        { k: 'a', label: '浅绿色' }, { k: 'b', label: '蓝色' },
        { k: 'p', label: '紫色' }, { k: 'm', label: '洋红' }
    ];
    const METRICS = [
        { k: 'h', label: '色相' }, { k: 's', label: '饱和度' }, { k: 'l', label: '明亮度' }
    ];
    const PC_MAX = 6;
    const PC_ROWS = [
        { k: 'dh', label: '色相', min: -100, max: 100, def: 0 },
        { k: 'ds', label: '饱和度', min: -100, max: 100, def: 0 },
        { k: 'dl', label: '明亮度', min: -100, max: 100, def: 0 },
        { k: 'dv', label: '变量', min: -100, max: 100, def: 0 },
        { k: 'range', label: '范围', min: 0, max: 100, def: 30 }
    ];

    let tab = 'mix';
    let metric = 'h';
    let sel = 0;
    let onPatch = () => {};
    let getGrade = () => ({});
    let panelRef = null;
    let pickCb = null;
    // 主题色板：记住上次选的主色/方案，切页签重建面板时不会回到默认
    let mainHue = 210, mainSat = 0.62, mainLight = 0.55, scheme = 'tones';
    const paletteApi = () => (typeof window !== 'undefined' ? window.QfsPalette : null);

    const bands = () => (window.App && window.App.MIX_BANDS && window.App.MIX_BANDS.length)
        ? window.App.MIX_BANDS : DEFAULT_BANDS;
    const clone = (o) => (o == null ? null : JSON.parse(JSON.stringify(o)));
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

    function defaultMix() {
        const out = {};
        bands().forEach((b) => { out[b.k] = { h: 0, s: 0, l: 0 }; });
        return out;
    }
    function fullMix(m) {
        const out = defaultMix();
        const src = m || {};
        Object.keys(out).forEach((k) => {
            ['h', 's', 'l'].forEach((x) => { out[k][x] = num((src[k] || {})[x], 0); });
        });
        return out;
    }
    function samples(g) {
        const list = Array.isArray(g && g.samples) ? g.samples.slice(0, PC_MAX) : [];
        return list.map((s) => Object.assign({ hue: 200, sat: 0.5, light: 0.5,
            range: 30, dh: 0, ds: 0, dl: 0, dv: 0 }, s));
    }
    function fmt(v) { return v > 0 ? '+' + v : String(v); }

    // RGB → HSL（与桌面 app-mix.js 取色同口径，0..1 的 sat/light、0..360 的 hue）
    function rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
        let h = 0, s = 0, l = (mx + mn) / 2;
        if (d > 1e-6) {
            s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
            if (mx === r) h = ((g - b) / d) % 6;
            else if (mx === g) h = (b - r) / d + 2;
            else h = (r - g) / d + 4;
            h *= 60;
            if (h < 0) h += 360;
        }
        return { hue: Math.round(h), sat: Math.round(s * 1000) / 1000,
            light: Math.round(l * 1000) / 1000 };
    }
    function dotColor(s) {
        // HSL → CSS，给取样圆点一个接近原色的底色
        const h = num(s.hue, 0), sat = num(s.sat, 0.5), l = num(s.light, 0.5);
        const c = (1 - Math.abs(2 * l - 1)) * sat;
        const x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
        let rgb = [c, x, 0];
        if (h >= 60 && h < 120) rgb = [x, c, 0];
        else if (h >= 120 && h < 180) rgb = [0, c, x];
        else if (h >= 180 && h < 240) rgb = [0, x, c];
        else if (h >= 240 && h < 300) rgb = [x, 0, c];
        else if (h >= 300) rgb = [c, 0, x];
        return 'rgb(' + rgb.map((v) => Math.round((v + m) * 255)).join(',') + ')';
    }

    function html(g) {
        const grade = g || {};
        const bs = bands();
        const mixRows = bs.map((b) => {
            const v = num((grade.mix || {})[b.k] && (grade.mix || {})[b.k][metric], 0);
            return `<div class="grade-row"><label>${b.label}</label>`
                + `<input type="range" data-mix-band="${b.k}" min="-100" max="100" step="1" value="${v}">`
                + `<output data-mix-out="${b.k}">${fmt(v)}</output></div>`;
        }).join('');
        const metricChips = METRICS.map((m) =>
            `<button type="button" class="chip${m.k === metric ? ' active' : ''}" data-mix-metric="${m.k}">${m.label}</button>`).join('');
        const tabs = [
            `<button type="button" class="chip${tab === 'mix' ? ' active' : ''}" data-mix-tab="mix">混色器</button>`,
            `<button type="button" class="chip${tab === 'pc' ? ' active' : ''}" data-mix-tab="pc">点颜色</button>`,
            `<button type="button" class="chip${tab === 'palette' ? ' active' : ''}" data-mix-tab="palette">主题色板</button>`
        ].join('');
        const list = samples(grade);
        const dots = pcStripHtml(list, sel);
        const pcRows = PC_ROWS.map((r) => {
            const v = list.length ? num(list[Math.min(sel, list.length - 1)][r.k], r.def) : r.def;
            return `<div class="grade-row"><label>${r.label}</label>`
                + `<input type="range" data-pc="${r.k}" min="${r.min}" max="${r.max}" step="1" value="${v}"${list.length ? '' : ' disabled'}>`
                + `<output data-pc-out="${r.k}">${v}</output></div>`;
        }).join('');
        const gl = (window.QfsMix && window.QfsMix.available && window.QfsMix.available());
        const pal = paletteApi();
        const schemeChips = (pal ? pal.SCHEMES : []).map((s) =>
            `<button type="button" class="chip${s.k === scheme ? ' active' : ''}" data-pal-scheme="${s.k}">${s.label}</button>`).join('');
        const preview = pal ? pal.makePalette({ hue: mainHue, sat: mainSat, light: mainLight }, scheme, 30) : [];
        const paletteDots = preview.map((s) =>
            `<i class="palette-dot" style="background:${pal.hslCss(s)}" title="${Math.round(s.hue)}°"></i>`).join('');
        return `<details class="ctl-group" open><summary>混色器 / 点颜色</summary>
            <div class="chips">${tabs}</div>
            <div data-mix-pane="mix"${tab === 'mix' ? '' : ' hidden'}>
                ${gl === false ? '<p class="ctl-sub">此环境不支持 WebGL，混色器不可用（其余调色不受影响）</p>' : ''}
                <div class="chips">${metricChips}</div>
                <div class="grade-sliders">${mixRows}</div>
                <div class="puzzle-acts"><button type="button" id="btnMixMReset">重置混色器</button></div>
            </div>
            <div data-mix-pane="pc"${tab === 'pc' ? '' : ' hidden'}>
                <div class="pc-pick-bar">
                    <button type="button" id="btnPcPickM">＋ 在照片上取样</button>
                    <div class="pc-strip" id="pcStripM">${dots}</div>
                </div>
                <p class="ctl-sub">最多 6 个样本 · 点圆点切换 · 长按圆点删除</p>
                <div class="grade-sliders">${pcRows}</div>
                <div class="puzzle-acts"><button type="button" id="btnPcResetM">清空样本</button></div>
            </div>
            <div data-mix-pane="palette"${tab === 'palette' ? '' : ' hidden'}>
                <p class="ctl-sub">选一个主色，一键生成整组配色；所有用到这组点颜色的地方一起变。</p>
                <div class="grade-sliders">
                    <div class="grade-row"><label>色相</label>
                        <input type="range" id="palHue" min="0" max="360" step="1" value="${Math.round(mainHue)}">
                        <output id="palHueOut">${Math.round(mainHue)}°</output></div>
                    <div class="grade-row"><label>饱和</label>
                        <input type="range" id="palSat" min="5" max="100" step="1" value="${Math.round(mainSat * 100)}">
                        <output id="palSatOut">${Math.round(mainSat * 100)}%</output></div>
                    <div class="grade-row"><label>明度</label>
                        <input type="range" id="palLight" min="20" max="90" step="1" value="${Math.round(mainLight * 100)}">
                        <output id="palLightOut">${Math.round(mainLight * 100)}%</output></div>
                </div>
                <div class="chips palette-schemes">${schemeChips}</div>
                <div class="palette-strip" id="paletteStrip">${paletteDots}</div>
                <div class="puzzle-acts"><button type="button" id="btnPaletteApply">应用配色</button></div>
            </div>
        </details>`;
    }

    function setTab(k) {
        tab = k;
        if (!panelRef) return;
        panelRef.querySelectorAll('[data-mix-tab]').forEach((x) =>
            x.classList.toggle('active', x.dataset.mixTab === tab));
        panelRef.querySelectorAll('[data-mix-pane]').forEach((x) =>
            x.hidden = x.dataset.mixPane !== tab);
    }
    function setMetric(k) {
        metric = k;
        if (!panelRef) return;
        panelRef.querySelectorAll('[data-mix-metric]').forEach((x) =>
            x.classList.toggle('active', x.dataset.mixMetric === metric));
        syncMix();
    }
    function syncMix() {
        if (!panelRef) return;
        const m = fullMix(getGrade().mix);
        panelRef.querySelectorAll('[data-mix-band]').forEach((el) => {
            const v = num(m[el.dataset.mixBand] && m[el.dataset.mixBand][metric], 0);
            el.value = String(v);
            const out = panelRef.querySelector(`[data-mix-out="${el.dataset.mixBand}"]`);
            if (out) out.textContent = fmt(v);
        });
    }
    function syncPc() {
        if (!panelRef) return;
        const list = samples(getGrade());
        sel = Math.min(sel, Math.max(0, list.length - 1));
        panelRef.querySelectorAll('[data-pc-i]').forEach((x) =>
            x.classList.toggle('active', Number(x.dataset.pcI) === sel));
        panelRef.querySelectorAll('[data-pc]').forEach((el) => {
            const v = list.length ? num(list[sel][el.dataset.pc], el.dataset.pc === 'range' ? 30 : 0) : 0;
            el.value = String(v);
            el.disabled = !list.length;
            const out = panelRef.querySelector(`[data-pc-out="${el.dataset.pc}"]`);
            if (out) out.textContent = String(v);
        });
    }

    function bind(panel, patch, get) {
        panelRef = panel;
        onPatch = patch;
        getGrade = get;
        sel = 0;
        panel.querySelectorAll('[data-mix-tab]').forEach((b) =>
            b.addEventListener('click', () => setTab(b.dataset.mixTab)));
        panel.querySelectorAll('[data-mix-metric]').forEach((b) =>
            b.addEventListener('click', () => setMetric(b.dataset.mixMetric)));
        panel.querySelectorAll('[data-mix-band]').forEach((el) => {
            el.addEventListener('input', () => {
                const m = fullMix(getGrade().mix);
                const v = num(el.value, 0);
                m[el.dataset.mixBand][metric] = v;
                const out = panel.querySelector(`[data-mix-out="${el.dataset.mixBand}"]`);
                if (out) out.textContent = fmt(v);
                onPatch({ mix: m });
            });
        });
        const mr = panel.querySelector('#btnMixMReset');
        if (mr) mr.addEventListener('click', () => {
            onPatch({ mix: defaultMix() });
            syncMix();
        });
        panel.querySelectorAll('[data-pc]').forEach((el) => {
            el.addEventListener('input', () => {
                const list = samples(getGrade());
                if (!list.length) return;
                const v = num(el.value, 0);
                list[sel][el.dataset.pc] = v;
                const out = panel.querySelector(`[data-pc-out="${el.dataset.pc}"]`);
                if (out) out.textContent = String(v);
                onPatch({ samples: list });
            });
        });
        const pick = panel.querySelector('#btnPcPickM');
        if (pick) pick.addEventListener('click', () => {
            pickCb = (r, g, b) => {
                const list = samples(getGrade());
                const c = rgbToHsl(r, g, b);
                // 与桌面一致：颜色接近（色相 <8°、饱和/明度接近）时切到已有样本，不重复建
                const near = list.findIndex((s) => Math.abs(s.hue - c.hue) < 8
                    && Math.abs(s.sat - c.sat) < 0.08 && Math.abs(s.light - c.light) < 0.15);
                if (near >= 0) { sel = near; syncPc(); return; }
                if (list.length >= PC_MAX) { sel = list.length - 1; syncPc(); return; }
                list.push(Object.assign(c, { range: 30, dh: 0, ds: 0, dl: 0, dv: 0 }));
                sel = list.length - 1;
                onPatch({ samples: list });
                syncPc();
            };
            pick.classList.add('active');
            setTimeout(() => pick.classList.remove('active'), 4000);
        });
        let hold = 0, fired = false;
        panel.querySelectorAll('[data-pc-i]').forEach((x) => {
            const i = Number(x.dataset.pcI);
            x.addEventListener('pointerdown', () => {
                fired = false;
                hold = setTimeout(() => {
                    fired = true;
                    const list = samples(getGrade());
                    list.splice(i, 1);
                    sel = Math.max(0, Math.min(i, list.length - 1));
                    onPatch({ samples: list });
                    const strip = panel.querySelector('#pcStripM');
                    if (strip) strip.innerHTML = pcStripHtml(list, sel);
                    // 重建后按钮没有绑定，直接再绑一轮（数量少，成本可忽略）
                    bindPcDots(panel);
                    syncPc();
                }, 650);
            });
            ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
                x.addEventListener(ev, () => clearTimeout(hold)));
            x.addEventListener('click', () => {
                clearTimeout(hold);
                if (fired) { fired = false; return; }
                sel = i; syncPc();
            });
        });
        const pr = panel.querySelector('#btnPcResetM');
        if (pr) pr.addEventListener('click', () => {
            onPatch({ samples: [] });
            sel = 0; syncPc();
        });

        // ── 主题色板：一个主色 → 一整组点颜色 ──────────────────────────
        const pal = paletteApi();
        const palDots = () => {
            const strip = panel.querySelector('#paletteStrip');
            if (!strip || !pal) return;
            const list = pal.makePalette({ hue: mainHue, sat: mainSat, light: mainLight }, scheme, 30);
            strip.innerHTML = list.map((s) =>
                `<i class="palette-dot" style="background:${pal.hslCss(s)}" title="${Math.round(s.hue)}°"></i>`).join('');
        };
        ['hue', 'sat', 'light'].forEach((k) => {
            const el = panel.querySelector('#pal' + k.charAt(0).toUpperCase() + k.slice(1));
            if (!el) return;
            el.addEventListener('input', () => {
                const v = num(el.value, 0);
                if (k === 'hue') mainHue = v; else if (k === 'sat') mainSat = v / 100; else mainLight = v / 100;
                const out = panel.querySelector('#pal' + k.charAt(0).toUpperCase() + k.slice(1) + 'Out');
                if (out) out.textContent = k === 'hue' ? v + '°' : v + '%';
                palDots();
            });
        });
        panel.querySelectorAll('[data-pal-scheme]').forEach((b) => {
            b.addEventListener('click', () => {
                scheme = b.dataset.palScheme;
                panel.querySelectorAll('[data-pal-scheme]').forEach((x) =>
                    x.classList.toggle('active', x.dataset.palScheme === scheme));
                palDots();
            });
        });
        const pa = panel.querySelector('#btnPaletteApply');
        if (pa) pa.addEventListener('click', () => {
            if (!pal) return;
            const list = pal.makePalette({ hue: mainHue, sat: mainSat, light: mainLight }, scheme, 30);
            if (!list.length) return;
            onPatch({ samples: list });
            sel = 0;
            const strip = panel.querySelector('#pcStripM');
            if (strip) strip.innerHTML = pcStripHtml(list, sel);
            bindPcDots(panel);
            // 不读 getGrade()：setGrade 落到 state.image.grade 可能晚一拍，
            // 这里直接用刚生成的色板点亮滑杆，避免「应用了但还是灰的」
            panel.querySelectorAll('[data-pc]').forEach((el) => {
                const v = num(list[0][el.dataset.pc], el.dataset.pc === 'range' ? 30 : 0);
                el.value = String(v);
                el.disabled = false;
                const out = panel.querySelector(`[data-pc-out="${el.dataset.pc}"]`);
                if (out) out.textContent = String(v);
            });
            pa.classList.add('active');
            setTimeout(() => pa.classList.remove('active'), 600);
        });

        syncMix(); syncPc();
    }
    // 点颜色圆点条：清空/长按删除/套用色板后都要整段重建
    function pcStripHtml(list, cur) {
        return list.map((s, i) =>
            `<button type="button" class="pc-dot${i === cur ? ' active' : ''}" data-pc-i="${i}"`
            + ` style="--pc-dot:${dotColor(s)}" title="${Math.round(s.hue)}° · 点选，长按删除">`
            + `<span>${i + 1}</span></button>`).join('');
    }
    function bindPcDots(panel) {
        panel.querySelectorAll('[data-pc-i]').forEach((x) => {
            if (x.dataset.bound) return;
            x.dataset.bound = '1';
            const i = Number(x.dataset.pcI);
            x.addEventListener('click', () => { sel = i; syncPc(); });
        });
    }

    // mobile.js 在画布 pointerdown 最前面消费取色请求
    function pendingPick() { return typeof pickCb === 'function'; }
    function pickRgb(r, g, b) {
        const cb = pickCb;
        pickCb = null;
        if (cb) cb(r, g, b);
        return true;
    }

    window.QF_GradeMix = {
        html, bind, defaultMix, rgbToHsl,
        pendingPick, pickRgb, samples
    };
})();
