'use strict';
/* 配色方案库 · 阶段 2：持久化 + 四色位编辑 + 图层绑定面板。
 *
 * 本模块自带 localStorage 持久化（原生端由 qfsNative.persistLocal 镜像），
 * 不碰 window.App 内部状态；所有对模板的改动通过 ctx 回调交出去。
 * 数据层是纯函数，可单独 require 测试（把 localStorage 换成内存桩即可）。
 */
(function (root) {
    const KEY = 'qfm_color_schemes';
    const MAX = 20;
    const ROLES = [
        { k: 'primary', label: '主色', hint: '边框与主体' },
        { k: 'secondary', label: '辅色', hint: '底色与装饰' },
        { k: 'text', label: '文字色', hint: '标题与署名' },
        { k: 'accent', label: '强调色', hint: '点缀与标记' }
    ];
    const SCHEMES = [
        { k: 'tones', label: '同色深浅' },
        { k: 'analog', label: '邻近色' },
        { k: 'complement', label: '柔和互补' },
        { k: 'contrast', label: '对比色' }
    ];
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    const clone = (o) => (o == null ? null : JSON.parse(JSON.stringify(o)));

    // ── 存储层 ────────────────────────────────────────────────────
    function makeStore(backend) {
        const store = backend || (typeof localStorage !== 'undefined' ? localStorage : null);
        return {
            load() {
                try {
                    const raw = store ? store.getItem(KEY) : null;
                    const list = raw ? JSON.parse(raw) : [];
                    if (!Array.isArray(list)) return [];
                    return list.filter((s) => s && Array.isArray(s.slots) && s.slots.length)
                        .slice(0, MAX).map(normalize);
                } catch (_) { return []; }
            },
            save(list) {
                try {
                    const payload = JSON.stringify((list || []).slice(0, MAX).map(normalize));
                    if (store) store.setItem(KEY, payload);
                    if (typeof window !== 'undefined' && window.qfsNative
                        && typeof window.qfsNative.persistLocal === 'function') {
                        window.qfsNative.persistLocal(KEY, payload);
                    }
                    return true;
                } catch (_) { return false; }
            }
        };
    }

    function normalize(s) {
        const slots = ROLES.map((r) => {
            const src = (s.slots || []).find((x) => x && x.role === r.k) || {};
            return {
                role: r.k,
                hue: clamp(num(src.hue, 0), 0, 360),
                sat: clamp(num(src.sat, 0.5), 0, 1),
                light: clamp(num(src.light, 0.5), 0, 1)
            };
        });
        return {
            id: String(s.id || ('cs_' + Date.now())),
            name: String(s.name || '未命名配色').slice(0, 18),
            createdAt: num(s.createdAt, Date.now()),
            slots,
            linked: s.linked !== false,
            scheme: SCHEMES.some((x) => x.k === s.scheme) ? s.scheme : 'tones',
            range: clamp(num(s.range, 30), 5, 100)
        };
    }

    function makeId() { return 'cs_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

    function create(name, baseHue) {
        const h = clamp(num(baseHue, 28), 0, 360);
        return normalize({
            id: makeId(), name: name || '新配色', createdAt: Date.now(),
            slots: [
                { role: 'primary', hue: h, sat: 0.6, light: 0.48 },
                { role: 'secondary', hue: h + 20, sat: 0.35, light: 0.72 },
                { role: 'text', hue: h, sat: 0.12, light: 0.16 },
                { role: 'accent', hue: h + 180, sat: 0.7, light: 0.55 }
            ],
            linked: true, scheme: 'tones', range: 30
        });
    }

    // 关联模式：改主色时按 scheme 规则重算其余色位
    function relink(scheme) {
        if (!scheme || !scheme.linked) return scheme;
        const p = scheme.slots.find((s) => s.role === 'primary');
        if (!p) return scheme;
        const C = typeof window !== 'undefined' ? window.QfsPalette : null;
        const list = C && C.makePalette
            ? C.makePalette({ hue: p.hue, sat: p.sat, light: p.light }, scheme.scheme, scheme.range)
            : [];
        const pick = (i, fallback) => list[i] || fallback;
        const sec = pick(1, { hue: p.hue + 20, sat: p.sat * 0.6, light: clamp(p.light + 0.2, 0, 1) });
        const txt = pick(0, { hue: p.hue, sat: 0.12, light: 0.16 });
        const acc = pick(list.length - 1, { hue: p.hue + 180, sat: 0.7, light: p.light });
        scheme.slots = scheme.slots.map((s) => {
            if (s.role === 'secondary') return Object.assign({}, s, { hue: sec.hue, sat: sec.sat, light: sec.light });
            if (s.role === 'text') return Object.assign({}, s, { hue: txt.hue, sat: clamp(txt.sat * 0.2, 0, 0.3), light: 0.16 });
            if (s.role === 'accent') return Object.assign({}, s, { hue: acc.hue, sat: acc.sat, light: acc.light });
            return s;
        });
        return scheme;
    }

    // ── 数据 API（不依赖 DOM） ─────────────────────────────────────
    function api(backend) {
        const st = makeStore(backend);
        let list = st.load();
        const save = () => st.save(list);
        return {
            ROLES, SCHEMES, KEY, MAX,
            all: () => list,
            // 空库时给一份默认方案：用户进来就能编辑四色位，不必先 prompt 输入名字
            ensure() {
                if (!list.length) {
                    const s = create('我的配色', 28);
                    list.push(s);
                    save();
                }
                return list;
            },
            get(id) { return list.find((s) => s.id === id) || null; },
            add(name, hue) {
                const s = create(name, hue);
                list.unshift(s);
                if (list.length > MAX) list.length = MAX;
                save();
                return s;
            },
            duplicate(id) {
                const src = this.get(id);
                if (!src) return null;
                const s = normalize(Object.assign(clone(src), { id: makeId(), name: (src.name + ' 副本').slice(0, 18), createdAt: Date.now() }));
                list.unshift(s);
                if (list.length > MAX) list.length = MAX;
                save();
                return s;
            },
            rename(id, name) {
                const s = this.get(id);
                if (!s || !String(name || '').trim()) return false;
                s.name = String(name).trim().slice(0, 18);
                save();
                return true;
            },
            update(id, patch) {
                const s = this.get(id);
                if (!s) return null;
                Object.assign(s, patch);
                list[list.indexOf(s)] = normalize(s);
                save();
                return list[list.indexOf(s)];
            },
            setSlot(id, role, hsl) {
                const s = this.get(id);
                if (!s) return null;
                const slot = s.slots.find((x) => x.role === role);
                if (!slot) return null;
                Object.assign(slot, {
                    hue: clamp(num(hsl.hue, slot.hue), 0, 360),
                    sat: clamp(num(hsl.sat, slot.sat), 0, 1),
                    light: clamp(num(hsl.light, slot.light), 0, 1)
                });
                if (role === 'primary' && s.linked) relink(s);
                save();
                return s;
            },
            remove(id) {
                const i = list.findIndex((s) => s.id === id);
                if (i < 0) return false;
                list.splice(i, 1);
                save();
                return true;
            },
            reload() { list = st.load(); return list; },
            relink
        };
    }

    // ── UI 层 ─────────────────────────────────────────────────────
    function dotCss(slot) {
        const C = typeof window !== 'undefined' ? window.QfsPalette : null;
        return C && C.hslCss ? C.hslCss(slot) : 'hsl(0 0% 50%)';
    }

    function html(schemes, currentId) {
        const apiObj = schemes;
        const list = apiObj.all();
        const cur = apiObj.get(currentId) || list[0] || null;
        const schemeChips = list.length
            ? list.map((s) => `<button type="button" class="chip${cur && cur.id === s.id ? ' active' : ''}" data-cs-sel="${s.id}">${esc(s.name)}</button>`).join('')
            : '<span class="ctl-sub">还没有配色方案，点「＋ 新建」开始。</span>';
        const slotsHtml = cur ? cur.slots.map((s) => {
            const r = ROLES.find((x) => x.k === s.role) || ROLES[0];
            return `<div class="cs-slot" data-cs-role="${s.role}">
                <span class="cs-slot-dot" style="background:${dotCss(s)}"></span>
                <span class="cs-slot-name">${r.label}<small>${r.hint}</small></span>
                <button type="button" class="chip cs-pick" data-cs-pick="${s.role}" title="从照片取色">取色</button>
            </div>`;
        }).join('') : '';
        const editors = cur ? cur.slots.map((s) => {
            const r = ROLES.find((x) => x.k === s.role) || ROLES[0];
            return `<div class="cs-edit" data-cs-edit="${s.role}">
                <b>${r.label}</b>
                <div class="grade-row"><label>色相</label><input type="range" data-cs-h="hue" min="0" max="360" value="${Math.round(s.hue)}"><output>${Math.round(s.hue)}°</output></div>
                <div class="grade-row"><label>饱和</label><input type="range" data-cs-h="sat" min="0" max="100" value="${Math.round(s.sat * 100)}"><output>${Math.round(s.sat * 100)}%</output></div>
                <div class="grade-row"><label>明度</label><input type="range" data-cs-h="light" min="4" max="96" value="${Math.round(s.light * 100)}"><output>${Math.round(s.light * 100)}%</output></div>
            </div>`;
        }).join('') : '';
        const bindChips = SCHEMES.map((x) =>
            `<button type="button" class="chip${cur && cur.scheme === x.k ? ' active' : ''}" data-cs-scheme="${x.k}">${x.label}</button>`).join('');

        return `<details class="ctl-group"><summary>配色方案库（图层绑定）</summary>
            <div class="chips">${schemeChips}</div>
            <div class="puzzle-acts">
                <button type="button" id="csNew">＋ 新建</button>
                <button type="button" id="csCopy">复制</button>
                <button type="button" id="csRename">改名</button>
                <button type="button" id="csDel">删除</button>
            </div>
            ${cur ? `<div class="cs-slots">${slotsHtml}</div>
            <label class="cs-linked"><input type="checkbox" id="csLinked"${cur.linked ? ' checked' : ''}> 关联主色（改主色时其余色位自动重算）</label>
            <div class="chips">${bindChips}</div>
            <div class="cs-editors">${editors}</div>
            <div class="puzzle-acts">
                <button type="button" id="csApply" class="act-btn primary">应用到图层</button>
                <button type="button" id="csBindAll">一键绑定同类</button>
                <button type="button" id="csUnbind">解除全部绑定</button>
            </div>
            <p class="ctl-sub">绑定后改主色，所有关联图层的填充/描边/文字一起变；解除绑定会精确还原原来的颜色。</p>` : '<p class="ctl-sub">新建一个方案后即可编辑四色位。</p>'}
        </details>`;
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
            ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    }

    /**
     * bind(panel, ctx)
     * ctx: { getTemplate, setTemplate, applyScheme, unbindAll, bindAll, hint, refresh }
     */
    function bind(panel, schemes, ctx) {
        if (!panel) return;
        const getCur = () => schemes.get(panel.dataset.csCurrent) || schemes.all()[0] || null;
        const current = () => {
            const c = getCur();
            if (c) panel.dataset.csCurrent = c.id;
            return c;
        };
        current();

        const repaint = () => {
            if (ctx.refresh) ctx.refresh();
        };

        panel.querySelectorAll('[data-cs-sel]').forEach((b) => b.addEventListener('click', () => {
            panel.dataset.csCurrent = b.dataset.csSel;
            repaint();
        }));

        const ask = (title, def, cb) => {
            try {
                const v = typeof window.prompt === 'function' ? window.prompt(title, def || '') : null;
                if (v != null && String(v).trim()) cb(String(v).trim());
            } catch (_) {}
        };

        const nb = panel.querySelector('#csNew');
        if (nb) nb.addEventListener('click', () => {
            ask('新配色方案名称', '新配色', (name) => {
                const s = schemes.add(name, 28);
                panel.dataset.csCurrent = s.id;
                repaint();
                if (ctx.hint) ctx.hint('已新建配色方案');
            });
        });
        const cb = panel.querySelector('#csCopy');
        if (cb) cb.addEventListener('click', () => {
            const c = current(); if (!c) return;
            const s = schemes.duplicate(c.id);
            if (s) { panel.dataset.csCurrent = s.id; repaint(); if (ctx.hint) ctx.hint('已复制'); }
        });
        const rb = panel.querySelector('#csRename');
        if (rb) rb.addEventListener('click', () => {
            const c = current(); if (!c) return;
            ask('配色方案名称', c.name, (name) => { schemes.rename(c.id, name); repaint(); });
        });
        const db = panel.querySelector('#csDel');
        if (db) db.addEventListener('click', () => {
            const c = current(); if (!c) return;
            const tpl = ctx.getTemplate && ctx.getTemplate();
            const used = tpl && tpl.colorSchemeId === c.id ? 1 : 0;
            if (used && !confirm(`${used} 个模板正在使用这个方案，删除后它们会保留当前颜色但失去同步。仍要删除？`)) return;
            schemes.remove(c.id);
            panel.dataset.csCurrent = '';
            repaint();
            if (ctx.hint) ctx.hint('已删除配色方案');
        });

        const lk = panel.querySelector('#csLinked');
        if (lk) lk.addEventListener('change', () => {
            const c = current(); if (!c) return;
            schemes.update(c.id, { linked: lk.checked });
            if (lk.checked) schemes.relink(schemes.get(c.id));
            repaint();
        });
        panel.querySelectorAll('[data-cs-scheme]').forEach((b) => b.addEventListener('click', () => {
            const c = current(); if (!c) return;
            schemes.update(c.id, { scheme: b.dataset.csScheme });
            if (c.linked) schemes.relink(schemes.get(c.id));
            repaint();
        }));

        panel.querySelectorAll('[data-cs-edit]').forEach((box) => {
            const role = box.dataset.csEdit;
            box.querySelectorAll('[data-cs-h]').forEach((el) => {
                el.addEventListener('input', () => {
                    const c = current(); if (!c) return;
                    const slot = c.slots.find((s) => s.role === role);
                    if (!slot) return;
                    const k = el.dataset.csH;
                    const v = num(el.value, 0);
                    slot[k] = k === 'hue' ? v : v / 100;
                    const out = el.parentElement.querySelector('output');
                    if (out) out.textContent = k === 'hue' ? v + '°' : v + '%';
                    if (role === 'primary' && c.linked) schemes.relink(schemes.get(c.id));
                    const dot = panel.querySelector(`[data-cs-role="${role}"] .cs-slot-dot`);
                    if (dot) dot.style.background = dotCss(slot);
                    schemes.update(c.id, { slots: c.slots });
                });
            });
        });

        const apply = panel.querySelector('#csApply');
        if (apply) apply.addEventListener('click', () => {
            const c = current(); if (!c) return;
            if (!ctx.applyScheme) return;
            const n = ctx.applyScheme(c);
            repaint();
            if (ctx.hint) ctx.hint(n ? `已应用：${n} 处颜色同步更新` : '当前模板没有绑定任何图层');
        });
        const ba = panel.querySelector('#csBindAll');
        if (ba) ba.addEventListener('click', () => {
            if (!ctx.bindAll) return;
            const c = current();
            const n = ctx.bindAll(c);
            repaint();
            if (ctx.hint) ctx.hint(n ? `已绑定 ${n} 个图层` : '没有可绑定的图层');
        });
        const ub = panel.querySelector('#csUnbind');
        if (ub) ub.addEventListener('click', () => {
            if (!ctx.unbindAll) return;
            const n = ctx.unbindAll();
            repaint();
            if (ctx.hint) ctx.hint(n ? `已解绑 ${n} 处颜色并还原` : '当前没有绑定');
        });

        panel.querySelectorAll('[data-cs-pick]').forEach((b) => b.addEventListener('click', () => {
            if (ctx.hint) ctx.hint('取色功能将在下一阶段接入');
        }));
    }

    const apiExport = { api, html, bind, normalize, create, relink, ROLES, SCHEMES, KEY, MAX };
    if (typeof module !== 'undefined' && module.exports) module.exports = apiExport;
    root.QfsColorSchemes = apiExport;
})(typeof window !== 'undefined' ? window : globalThis);
