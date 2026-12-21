'use strict';
/* PS 插件的「机型卡片」面板。
 *
 * 数据来自构建期生成的 window.QF_DEVICES（桌面机型库 + 预编译版式），
 * 版式重编译与 EXIF 匹配复用 src/shared 的同一套纯函数，保证和桌面/手机端一致。
 * 这里只负责：选机型 / 切版式 / 挑文案行 / 调纸色与背景模糊，然后把整张卡片
 * 交给 main.js 已有的「预览 → 渲染 → 写回 PS」链路。
 */
(function () {
    const STATE_KEY = 'qfs_ps_device_v1';
    const ROW_LABEL = { brand: '品牌', model: '型号', lens: '镜头', spec: '参数', date: '日期' };

    const list = () => (Array.isArray(window.QF_DEVICES) ? window.QF_DEVICES : []);
    const L = () => window.QfsDeviceLayouts;
    const S = () => window.QfsDeviceSchema;

    let host = null;
    let tpl = null;
    let activeId = '';
    let layout = 'stack';
    let stackStyle = 'split';
    let rowsChosen = null;      // null = 按版式默认；数组 = 用户挑过的行
    let brand = '全部';
    let query = '';
    let onChange = null;
    let onMessage = null;
    let exifInfo = null;        // 当前照片 EXIF（main 在 syncImageExif 里同步进来）
    let recSig = '';            // 推荐区上次渲染的签名，避免重复重建
    let built = false;          // 机型网格是否已建：机型页默认隐藏，留到第一次切页再建

    // 机型列表是构建期常量：按引用缓存 id→机型索引，避免每次选中/刷新都线性扫 177 条。
    let devMap = null;
    let devMapSrc = null;
    // 匹配器只读 make/model：命中结果按这两个字段缓存，刷新时不再重复全量匹配。
    let recKey = '';
    let recSrc = null;
    let recHit = null;

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }
    function clone(o) { return JSON.parse(JSON.stringify(o)); }
    function isDevice(t) { return !!(t && (t.device || String(t.templateTag || '') === '机型') && (t.layers || t.aiLayers)); }
    function deviceById(id) {
        const all = list();
        if (devMapSrc !== all) {
            devMapSrc = all;
            devMap = new Map();
            all.forEach((d) => { if (d && d.id != null) devMap.set(String(d.id), d); });
        }
        return devMap.get(String(id)) || null;
    }
    function nameOf(d) {
        return String((d && (d.name || d.templateName)) || '').replace(/^机型卡片\s*·\s*/, '').trim();
    }
    function layoutOf(t) {
        const v = String((t && t.device && t.device.variant) || '');
        return v === 'stack' || v === 'side' ? v : 'classic';
    }
    function stackStyleOf(t) {
        return String((t && t.device && t.device.stackStyle) || '') === 'aside' ? 'aside' : 'split';
    }
    function defaultRows(which, style) {
        const Lb = L();
        const key = which === 'side' ? 'side' : ('stack:' + (style === 'aside' ? 'aside' : 'split'));
        const dflt = Lb && Lb.DEFAULT_ROWS && Lb.DEFAULT_ROWS[key];
        return Array.isArray(dflt) ? dflt.slice() : [];
    }
    function rowsOf(t, which, style) {
        const Lb = L();
        const dflt = defaultRows(which, style);
        const saved = t && t.device && Array.isArray(t.device.rows) ? t.device.rows : null;
        if (Lb && typeof Lb.rowKeysFor === 'function') return Lb.rowKeysFor(saved == null ? dflt : saved, dflt);
        return saved == null ? dflt : saved.slice();
    }
    function layersOf(t) {
        const l = t && (t.layers || t.aiLayers);
        return Array.isArray(l) ? l : [];
    }
    function photoLayersOf(t) {
        const A = window.AiLayers;
        let idxs = null;
        if (A && typeof A.findPhotoIndexes === 'function') idxs = A.findPhotoIndexes(layersOf(t));
        if (!idxs || !idxs.length) {
            const pi = A && typeof A.findPhotoIndex === 'function' ? A.findPhotoIndex(layersOf(t)) : -1;
            idxs = pi >= 0 ? [pi] : [];
        }
        const out = [];
        for (const i of idxs) {
            const layer = layersOf(t)[i];
            if (layer && String(layer.role || '').toLowerCase() !== 'bg') out.push(layer);
        }
        return out;
    }
    function bgPhotoOf(t) {
        return layersOf(t).find((l) => l && l.type === 'photo'
            && String(l.role || '').toLowerCase() === 'bg') || null;
    }
    function normDeg(d) { return ((Math.round(Number(d) || 0) % 360) + 360) % 360; }
    // 机身层：模板里唯一的 image 层（与桌面端 rotateDeviceBody 同一口径）。
    function bodyLayerOf(t) {
        return layersOf(t).find((l) => l && l.type === 'image' && l.src) || null;
    }
    // 用户转过的机身角度（0/90/180/270）：存在 t.device.bodyRot 里，
    // 不拿 body.rotate 直接当角度——左右拼的机身自带 -90° 基准朝向。
    function bodyDegOf(t) {
        const body = bodyLayerOf(t);
        if (!body) return 0;
        return normDeg(t && t.device && t.device.bodyRot);
    }
    // 机身旋转一步（dir>0 顺时针，<0 逆时针）：机身绕自身中心转 ±90°，屏幕槽以
    // 机身中心为支点做刚体旋转（位置按画布宽高比换算、w/h 交换），照片内容角度同步叠加，
    // 照片始终贴在屏幕洞里。几何与桌面端 app-device-panel.rotateDeviceBody 完全一致。
    function rotateBodyStep(t, dir) {
        if (!isDevice(t)) return false;
        const body = bodyLayerOf(t);
        if (!body) return false;
        const A = window.AiLayers;
        const screen = photoLayersOf(t)[0] || null;
        const step = dir < 0 ? -90 : 90;
        const bodyRot = normDeg(normDeg(body.rotate) + step);
        if (bodyRot) body.rotate = bodyRot; else delete body.rotate;
        if (screen) {
            const ratio = (A && typeof A.parseCanvasRatio === 'function'
                && A.parseCanvasRatio(t.canvasRatio)) || 1;
            const bcx = (Number(body.x) || 0) + (Number(body.w) || 0) / 2;
            const bcy = (Number(body.y) || 0) + (Number(body.h) || 0) / 2;
            const scx = (Number(screen.x) || 0) + (Number(screen.w) || 0) / 2;
            const scy = (Number(screen.y) || 0) + (Number(screen.h) || 0) / 2;
            const dx = (scx - bcx) * ratio, dy = scy - bcy;
            const rad = step * Math.PI / 180;
            const cos = Math.cos(rad), sin = Math.sin(rad);
            const ncx = bcx + (dx * cos - dy * sin) / ratio;
            const ncy = bcy + (dx * sin + dy * cos);
            // 槽位是归一化坐标：x 按画布宽、y 按画布高换算，必须在像素空间交换 w/h 再换回
            const nw = (Number(screen.h) || 0) / ratio;
            const nh = (Number(screen.w) || 0) * ratio;
            screen.x = +(ncx - nw / 2).toFixed(5);
            screen.y = +(ncy - nh / 2).toFixed(5);
            screen.w = +nw.toFixed(5);
            screen.h = +nh.toFixed(5);
            const photoRot = normDeg(normDeg(screen.photoRot) + step);
            if (photoRot) screen.photoRot = photoRot; else delete screen.photoRot;
        }
        return true;
    }
    function fullBleed(l) {
        return !!l && Number(l.x) <= 0.0001 && Number(l.y) <= 0.0001
            && Number(l.w) >= 0.9999 && Number(l.h) >= 0.9999;
    }
    function layerBox(l) {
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
    // 经典版：除铺满的纸底外，整块内容垂直居中。只位移、不缩放，重复调用不漂移。
    function centerCard(t) {
        const ls = layersOf(t);
        let top = Infinity, bottom = -Infinity;
        for (const l of ls) {
            if (fullBleed(l) || String(l && l.role || '').toLowerCase() === 'bg') continue;
            const b = layerBox(l);
            if (!b) continue;
            top = Math.min(top, b.top);
            bottom = Math.max(bottom, b.bottom);
        }
        if (!isFinite(top) || !isFinite(bottom)) return false;
        const d = (1 - bottom - top) / 2;
        if (!isFinite(d) || Math.abs(d) < 0.0005) return false;
        const r4 = (v) => Math.round((Number(v) + d) * 10000) / 10000;
        for (const l of ls) {
            if (fullBleed(l) || String(l && l.role || '').toLowerCase() === 'bg') continue;
            if (l.type === 'line') {
                if (typeof l.y1 === 'number') l.y1 = r4(l.y1);
                if (typeof l.y2 === 'number') l.y2 = r4(l.y2);
            } else if (typeof l.y === 'number') l.y = r4(l.y);
        }
        return true;
    }

    const ymOf = (v) => {
        const m = String(v || '').trim().match(/^(\d{4})[:\-./](\d{1,2})/);
        return m ? m[1] + '.' + String(m[2]).padStart(2, '0') : '';
    };
    const metaDefault = (layer, fallback) => {
        if (layer) {
            const s = String(layer.text || '').trim();
            if (s) return s;
        }
        return String(fallback || '').trim();
    };

    // 参数/日期/镜头行接照片的真实 EXIF；经典模板没写 placeholder 时，第一次填入前
    // 先把自带文案存成 placeholder，之后空 EXIF 才不会把上一次的型号当占位文案。
    // 逻辑对齐桌面端 app-device-panel._applyExifToCard。
    function fillExif(t, im) {
        if (!isDevice(t)) return false;
        const ls = layersOf(t);
        const texts = ls.filter((l) => l && l.type === 'text');
        let spec = texts.find((l) => l.bind === 'exif.spec') || null;
        let date = texts.find((l) => l.bind === 'exif.date') || null;
        const lens = texts.find((l) => l.bind === 'exif.lens') || null;
        // 带 row 标记的是编译器出的模板：行是用户挑的，少一行是「不要这一行」，不能按位置回填。
        const tagged = texts.some((l) => l.row);
        if (!tagged && (!spec || !date) && texts.length >= 3) {
            const tail = texts.slice(1).slice(-2);
            if (!spec) spec = tail[0];
            if (!date) date = tail[1];
        }
        const brandLayer = texts.find((l) => l && l.row === 'brand') || null;
        const modelLayer = texts.find((l) => l && l.row === 'model') || null;
        const titleLayer = texts.find((l) => l && !l.row && !l.bind
            && l !== spec && l !== date && l !== lens) || null;

        const ex = (im && im.exif && typeof im.exif === 'object') ? im.exif : {};
        const keepPlaceholder = (l) => {
            if (l && !('placeholder' in l)) l.placeholder = String(l.text || '').trim();
            return String((l && l.placeholder) || '').trim();
        };

        // 品牌 / 型号抬头：只有手填了 EXIF 品牌/型号才盖掉机型库默认值，清空后恢复。
        // 自动识别出来的相机型号不改卡片抬头（卡片印的是用户选的那台机型）。
        const dev = deviceById(t.device && t.device.id);
        const man = (t.manualExif && typeof t.manualExif === 'object') ? t.manualExif : {};
        const manualKeys = Array.isArray(t.__qfManualExifKeys) ? t.__qfManualExifKeys : [];
        const mBrand = manualKeys.indexOf('brand') >= 0 ? String(man.brand || '').trim() : '';
        const mModel = manualKeys.indexOf('model') >= 0 ? String(man.model || '').trim() : '';
        if (brandLayer || modelLayer || titleLayer) {
            const targets = [['brand', brandLayer], ['model', modelLayer], ['title', titleLayer]]
                .filter(([, l]) => l);
            let base = t.__qfDeviceMetaBase;
            if (!base) {
                base = {};
                targets.forEach(([k, l]) => { base[k] = { text: l.text, visible: l.visible }; });
            }
            if (mBrand || mModel) {
                if (!t.__qfDeviceMetaBase) t.__qfDeviceMetaBase = base;
                const defBrand = String((dev && dev.brand) || '').trim()
                    || metaDefault(brandLayer, base.brand && base.brand.text);
                const defModel = String((dev && dev.model) || '').trim()
                    || metaDefault(modelLayer, base.model && base.model.text)
                    || String((dev && dev.name) || '').replace(/^机型卡片\s*·\s*/, '').trim();
                if (brandLayer) {
                    brandLayer.text = mBrand || defBrand || String(brandLayer.text || '').trim();
                    brandLayer.visible = brandLayer.text ? 1 : 0;
                }
                if (modelLayer) {
                    modelLayer.text = mModel || defModel || String(modelLayer.text || '').trim();
                    modelLayer.visible = modelLayer.text ? 1 : 0;
                }
                if (titleLayer) {
                    const full = [mBrand || defBrand, mModel || defModel].filter(Boolean).join(' ');
                    titleLayer.text = full || metaDefault(titleLayer, base.title && base.title.text);
                    titleLayer.visible = titleLayer.text ? 1 : 0;
                }
            } else if (t.__qfDeviceMetaBase) {
                targets.forEach(([k, l]) => {
                    const rec = base[k];
                    if (rec) { l.text = rec.text; l.visible = rec.visible; }
                });
                delete t.__qfDeviceMetaBase;
            } else if (modelLayer) {
                // 编译版上下拼·左机右文 / 左右拼把型号单独拆成一层，跟着机型库走。
                const mt = String((dev && (dev.model || dev.name)) || '').trim();
                if (mt) { modelLayer.text = mt; modelLayer.visible = 1; }
            }
        }

        if (spec) {
            const dflt = keepPlaceholder(spec);
            let focal = String(ex.focal || '').trim();
            // 等效焦距换算（与普通水印同一口径：只认 0xA405）
            if ((t.focalEq || 0) === 1 && focal && window.FocalEq) {
                const f35 = Number(ex.focal35) || 0;
                if (f35 > 0) {
                    const eq = window.FocalEq.equivalentFor(focal, ex.focal, f35);
                    const conv = window.FocalEq.format(focal, eq);
                    if (conv && conv !== focal) focal = conv;
                }
            }
            // 带 focal 的版式（上下拼/左右拼）把焦距排最前；经典版没有 focal 标记，不印焦距。
            const parts = (spec.focal ? [focal] : [])
                .concat([ex.aperture, ex.shutter, ex.iso])
                .map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
            const line = parts.join(' · ');
            spec.text = line || dflt;
            spec.visible = spec.text ? 1 : 0;
        }
        if (lens) {
            const line = String(ex.lens || '').trim();
            lens.text = line;
            lens.visible = line ? 1 : 0;
        }
        if (date) {
            const dflt = keepPlaceholder(date);
            let place = String(date.place || '').trim();
            // 老模板没有 place 字段：从「2026.12 · 杭州」里把城市留下；字段存在（哪怕空）= 用户清过地点。
            if (!place && !('place' in date)) {
                const old = String(date.text || '').match(/·\s*(.+)$/);
                if (old) {
                    place = old[1].trim();
                    if (place) date.place = place;
                }
            }
            const ym = String(date.ym || '').trim() || ymOf(ex.dateTime);
            const line = ym ? (place ? ym + ' · ' + place : ym)
                : (date.placeCustom && place ? place : '');
            date.text = line || dflt;
            date.visible = date.text ? 1 : 0;
        }
        return true;
    }

    // 照片 EXIF 命中哪台机型：和桌面端同一个 shared 匹配器。
    function exifNow() {
        if (exifInfo && typeof exifInfo === 'object') return exifInfo;
        const im = window.App && window.App.image;
        return (im && im.exif && typeof im.exif === 'object') ? im.exif : {};
    }
    function recommendHit() {
        const Sb = S();
        if (!Sb || typeof Sb.matchDeviceByExif !== 'function') return null;
        const all = list();
        const ex = exifNow();
        const key = String(ex.make || '') + '\u0001' + String(ex.model || '');
        if (key === recKey && recSrc === all) return recHit;
        recKey = key;
        recSrc = all;
        const raw = Sb.matchDeviceByExif(all, ex);
        recHit = raw && deviceById(raw.id) ? raw : null;
        return recHit;
    }

    function fire(t, msg) {
        if (onChange) onChange(t, msg || '');
    }
    function notice(msg) { if (onMessage) onMessage(msg); }

    function saveState() {
        try {
            localStorage.setItem(STATE_KEY, JSON.stringify({
                id: activeId, layout, style: stackStyle, rows: rowsChosen, brand
            }));
        } catch (_) { /* 隐私模式忽略 */ }
    }
    function loadState() {
        try {
            const s = JSON.parse(localStorage.getItem(STATE_KEY) || 'null') || {};
            if (s.id) activeId = String(s.id);
            if (s.layout === 'classic' || s.layout === 'stack' || s.layout === 'side') layout = s.layout;
            if (s.style === 'aside' || s.style === 'split') stackStyle = s.style;
            if (Array.isArray(s.rows)) rowsChosen = s.rows.slice();
            if (s.brand) brand = String(s.brand);
        } catch (_) { /* 坏数据按默认来 */ }
    }

    // 选机型 = 换整张卡片：经典 / 上下拼 / 左右拼三种版式现场编译。
    // 同一台机器换版式时把纸色、背景模糊和取景带走；换机型才回到默认。
    function applyDevice(id, wantLayout, opts) {
        const o = opts || {};
        const dev = deviceById(id);
        if (!dev) return false;
        const prev = tpl;
        const same = !!(prev && prev.device && prev.device.id === id);
        const w = wantLayout || (same ? layoutOf(prev) : (o.layout || layout || 'stack'));
        const has = { classic: true, stack: !!dev.stackTemplate, side: !!dev.sideTemplate };
        const nextLayout = (w !== 'classic' && has[w]) ? w : 'classic';
        const useStack = nextLayout === 'stack';
        const wantStyle = (o.style === 'aside' || o.style === 'split') ? o.style
            : (same ? stackStyleOf(prev) : stackStyle);
        const nextStyle = (useStack && wantStyle === 'aside' && dev.stackTemplateAside) ? 'aside' : 'split';
        const chosen = (o.rows === true)
            ? (rowsChosen || rowsOf(prev, nextLayout, nextStyle))
            : (Array.isArray(o.rows) ? o.rows
                : (same ? rowsOf(prev, nextLayout, nextStyle) : rowsChosen));
        const nextRows = L() && typeof L().rowKeysFor === 'function'
            ? L().rowKeysFor(chosen || defaultRows(nextLayout, nextStyle), defaultRows(nextLayout, nextStyle))
            : (chosen || defaultRows(nextLayout, nextStyle));
        let built = L() && typeof L().compileLayout === 'function'
            ? L().compileLayout(dev, nextLayout, nextStyle, nextRows) : null;
        if (!built) {
            if (nextLayout === 'stack') built = nextStyle === 'aside' ? dev.stackTemplateAside : dev.stackTemplate;
            else if (nextLayout === 'side') built = dev.sideTemplate;
            else built = dev.template;
        }
        if (!built) return false;
        const next = clone(built);
        next.device = {
            id, variant: nextLayout, stackStyle: useStack ? nextStyle : ''
        };
        if (nextLayout !== 'classic' && Array.isArray(nextRows) && nextRows.length) {
            next.device.rows = nextRows.slice();
        }
        if (same) {
            if (typeof prev.canvasColor === 'string') next.canvasColor = prev.canvasColor;
            if (prev.canvasBg) next.canvasBg = clone(prev.canvasBg);
            const Sb = S();
            if (Sb && typeof Sb.migrateDeviceBgBlur === 'function') Sb.migrateDeviceBgBlur(prev);
            if (typeof prev.deviceBgBlur === 'number') {
                next.deviceBgBlur = prev.deviceBgBlur;
                next.deviceBgBlurV = (Sb && Sb.DEVICE_BG_BLUR_VERSION) || 2;
            }
            if (typeof prev.deviceBgBright === 'number') next.deviceBgBright = prev.deviceBgBright;
            next.deviceBgOn = typeof prev.deviceBgOn === 'boolean'
                ? prev.deviceBgOn : (layoutOf(prev) !== 'classic');
            // 同机型同版式重编译（增删文案行等）时保留机身旋转：新编译出来的是原始朝向，
            // 按累计角度重放同样的旋转步骤，屏幕槽位与照片角度一起复原。
            const sameLayout = prev && layoutOf(prev) === nextLayout
                && (nextLayout !== 'stack' || stackStyleOf(prev) === nextStyle);
            const prevBodyDeg = bodyDegOf(prev);
            const carryBody = sameLayout ? prevBodyDeg : 0;
            const from = photoLayersOf(prev)[0], to = photoLayersOf(next)[0];
            if (from && to) {
                ['zoom', 'offsetX', 'offsetY'].forEach((k) => {
                    if (from[k] != null) to[k] = from[k]; else delete to[k];
                });
            }
            if (carryBody) {
                for (let n = 0; n < carryBody / 90; n++) rotateBodyStep(next, 1);
                if (next.device) next.device.bodyRot = carryBody;
            }
            // 照片旋转放在机身旋转之后搬（机身旋转会顺带改屏幕层的 photoRot），
            // 两侧照片各自的角度都不丢。换版式时新模板从原始朝向编译、机身旋转不带过去，
            // 屏幕照片里混着的机身旋转也要扣掉，只保留用户自己转过的角度。
            const froms = photoLayersOf(prev), tos = photoLayersOf(next);
            for (let i = 0; i < froms.length && i < tos.length; i++) {
                let v = froms[i].photoRot;
                if (!sameLayout && i === 0 && v != null) {
                    const own = normDeg(v - prevBodyDeg);
                    v = own ? own : null;
                }
                if (v != null) tos[i].photoRot = v; else delete tos[i].photoRot;
            }
        } else {
            next.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
            next.canvasColor = '';
            next.deviceBgOn = nextLayout !== 'classic';
        }
        // 同卡片换版式/换机型时，EXIF 面板里手填的覆盖值跟着带走
        if (prev && isDevice(prev)) {
            if (prev.manualExif) next.manualExif = clone(prev.manualExif);
            if (Array.isArray(prev.__qfManualExifKeys)) next.__qfManualExifKeys = prev.__qfManualExifKeys.slice();
            if (Array.isArray(prev.__qfAutoExif)) next.__qfAutoExif = prev.__qfAutoExif.slice();
            if (prev.__qfExifDocKey) next.__qfExifDocKey = prev.__qfExifDocKey;
            if (prev.focalEq === 1) next.focalEq = 1;
        }
        if (nextLayout === 'classic') centerCard(next);
        const base = layersOf(next).find((l) => l && l.type === 'rect' && fullBleed(l));
        next.aiBackground = (base && typeof base.fill === 'string' && base.fill) || '#F7F4EC';
        tpl = next;
        activeId = id;
        layout = nextLayout;
        stackStyle = useStack ? nextStyle : stackStyle;
        rowsChosen = nextLayout === 'classic' ? null : nextRows.slice();
        const label = nameOf(dev);
        const suffix = useStack ? (' · 上下拼' + (nextStyle === 'aside' ? ' · 左机右文' : ''))
            : (nextLayout === 'side' ? ' · 左右拼' : '');
        saveState();
        // 只更新「当前机型」控制区和卡片选中态；网格 DOM 与滚动位置原样保留，
        // 不重建 73 张卡片和缩略图（以前每次点击都会跳回顶部、图片闪白）。
        syncCurrent();
        renderRecommend();
        syncActive();
        fire(next, '已套用机型：' + label + suffix);
        return true;
    }

    function reset() {
        if (!activeId) return false;
        const dev = deviceById(activeId);
        if (!dev) return false;
        rowsChosen = null;
        return applyDevice(activeId, layout, { style: stackStyle, rows: defaultRows(layout, stackStyle), force: true });
    }

    // 「取消机型」只清机型选择；当前预览回到哪份风格模板由 main 的页签备份决定
    // （这里不再自己存一份风格模板，避免切页签后还拿出过期的旧模板）。
    function clear() {
        if (!tpl && !activeId) return false;
        tpl = null;
        activeId = '';
        rowsChosen = null;
        saveState();
        syncCurrent();
        syncActive();
        fire(null, '已取消机型卡片');
        return true;
    }

    function matchExif() {
        const hit = recommendHit();
        if (!hit) { notice('照片 EXIF 没匹配到机型库，可在列表里手动选'); return null; }
        if (hit.ambiguous) { notice('EXIF 匹配到多款机型，点一张卡片确认'); return hit; }
        applyDevice(hit.id, undefined, { auto: true });
        revealCard(hit.id);
        notice('已按照片 EXIF 匹配机型：' + hit.name);
        return hit;
    }

    function resetPaper(t) {
        if (!t || typeof t !== 'object') return;
        t.canvasColor = '';
        t.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
    }
    function setBgOn(on) {
        if (!isDevice(tpl)) return;
        if (on) {
            // 照片虚化接管背景：清掉自定义底纸，否则底纸会盖住虚化
            resetPaper(tpl);
            tpl.deviceBgMode = 'blur';
        } else {
            tpl.deviceBgMode = 'paper';
        }
        tpl.deviceBgOn = !!on;
        syncCurrent();
        fire(tpl);
    }
    function setBlur(v) {
        if (!isDevice(tpl)) return;
        const Sb = S();
        if (Sb && typeof Sb.setDeviceBgBlur === 'function') Sb.setDeviceBgBlur(tpl, v);
        else tpl.deviceBgBlur = Math.max(0, Math.min(100, Number(v) || 0));
        fire(tpl);
    }
    function setBright(v) {
        if (!isDevice(tpl)) return;
        const Sb = S();
        if (Sb && typeof Sb.setDeviceBgBright === 'function') Sb.setDeviceBgBright(tpl, v);
        else tpl.deviceBgBright = Math.max(0, Math.min(200, Number(v) || 0));
        fire(tpl);
    }
    // 与桌面端「画布底纸」同一口径：改 canvasColor / canvasBg，交给引擎在图层之下铺底。
    // 底纸和照片虚化二选一，设纸色会关掉背景模糊。
    function setPaper(v) {
        if (!isDevice(tpl)) return;
        tpl.canvasColor = String(v || '').trim();
        tpl.canvasBg = Object.assign({ mode: 'solid', opacity: 100, scale: 100 }, tpl.canvasBg || {},
            { mode: 'solid' });
        tpl.deviceBgMode = 'paper';
        tpl.deviceBgOn = false;
        syncCurrent();
        fire(tpl);
    }
    function setFocus(key, v) {
        if (!isDevice(tpl)) return;
        const pl = photoLayersOf(tpl)[0];
        if (!pl) return;
        pl[key] = v;
        fire(tpl);
    }
    function rotatePhoto(i, dir) {
        if (!isDevice(tpl)) return;
        const pl = photoLayersOf(tpl)[i | 0];
        if (!pl) return;
        const step = dir < 0 ? -90 : 90;
        const cur = Math.round((Number(pl.photoRot) || 0) / 90) * 90;
        const next = (((cur + step) % 360) + 360) % 360;
        if (next) pl.photoRot = next; else delete pl.photoRot;
        updateSpinUi();
        fire(tpl);
    }
    function rotateBody(dir) {
        if (!isDevice(tpl)) return;
        const cur = bodyDegOf(tpl);
        if (!rotateBodyStep(tpl, dir)) return;
        const nextDeg = normDeg(cur + (dir < 0 ? -90 : 90));
        if (tpl.device) {
            if (nextDeg) tpl.device.bodyRot = nextDeg; else delete tpl.device.bodyRot;
        }
        updateSpinUi();
        fire(tpl);
    }
    // 旋转后只刷新角度数字和高亮，不重建整个控制区（保留按钮焦点，键盘可连按）。
    function updateSpinUi() {
        if (!host || !isDevice(tpl)) return;
        const box = host.querySelector('#deviceCurrent');
        if (!box) return;
        const bval = box.querySelector('#deviceBodyVal');
        if (bval && bodyLayerOf(tpl)) {
            const deg = bodyDegOf(tpl);
            bval.textContent = deg + '°';
            const row = bval.closest ? bval.closest('.ds-row') : null;
            if (row) row.classList.toggle('on', deg !== 0);
        }
        const list = photoLayersOf(tpl);
        for (let i = 0; i < 2; i++) {
            const val = box.querySelector('#deviceSpinVal' + i);
            if (!val) continue;
            const deg = normDeg(list[i] && list[i].photoRot);
            val.textContent = deg + '°';
            const row = val.closest ? val.closest('.ds-row') : null;
            if (row) row.classList.toggle('on', deg !== 0);
        }
    }
    function toggleRow(key) {
        if (!isDevice(tpl)) return;
        const now = rowsOf(tpl, layout, stackStyle);
        const next = now.indexOf(key) >= 0 ? now.filter((k) => k !== key) : now.concat([key]);
        const Lb = L();
        rowsChosen = Lb && Lb.ROW_KEYS
            ? Lb.ROW_KEYS.filter((k) => next.indexOf(k) >= 0) : next;
        applyDevice(activeId, layout, { style: stackStyle, rows: rowsChosen, force: true });
    }

    function filterCards() {
        if (!host) return;
        const term = String(query || '').trim().toLowerCase();
        let n = 0;
        host.querySelectorAll('#deviceList [data-device]').forEach((b) => {
            const ok = (brand === '全部' || b.dataset.brand === brand)
                && (!term || String(b.dataset.search || '').indexOf(term) >= 0);
            b.hidden = !ok;
            if (ok) n++;
        });
        const cnt = host.querySelector('#deviceCount');
        if (cnt) cnt.textContent = n + ' 台';
        const empty = host.querySelector('#deviceEmpty');
        if (empty) empty.hidden = n > 0;
        host.querySelectorAll('[data-device-brand]').forEach((b) => {
            b.classList.toggle('active', b.dataset.deviceBrand === brand);
        });
        // 品牌条改成单行横向滚动：把当前品牌滚到中间，换品牌后不会「藏」在两边
        const strip = host.querySelector('.device-brands');
        const act = strip && strip.querySelector('.chip.active');
        if (strip && act) {
            const sr = strip.getBoundingClientRect();
            const ar = act.getBoundingClientRect();
            const target = strip.scrollLeft + (ar.left - sr.left) - (strip.clientWidth - ar.width) / 2;
            strip.scrollLeft = Math.max(0, target);
        }
        syncRoving();
    }

    // 把指定机型卡片滚进网格可见区（按 EXIF 识别 / 恢复上次选择时用）。
    function revealCard(id) {
        if (!host) return;
        const b = Array.from(host.querySelectorAll('#deviceList [data-device]'))
            .find((el) => el.dataset.device === id);
        if (b && !b.hidden && typeof b.scrollIntoView === 'function') {
            b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    }

    // 网格采用 roving tabindex：整个网格只占一个 Tab 停靠点，方向键在卡片间移动，
    // 否则 177 张卡片要按 177 次 Tab 才能跳过。
    function setRovingCard(card) {
        if (!host) return;
        host.querySelectorAll('#deviceList [data-device]').forEach((b) => {
            b.tabIndex = b === card ? 0 : -1;
        });
    }
    function syncRoving() {
        if (!host) return;
        const visible = Array.from(host.querySelectorAll('#deviceList [data-device]:not([hidden])'));
        if (!visible.length) return;
        const focused = visible.find((b) => b === document.activeElement);
        const active = visible.find((b) => b.dataset.device === activeId);
        const cur = visible.find((b) => b.tabIndex === 0);
        setRovingCard(focused || active || cur || visible[0]);
    }

    // 「当前机型」控制区的内容：只包含随选中机型/版式变化的控件。
    function currentHtml(dev) {
        const Sb = S(), Lb = L();
        const blur = tpl && Sb && typeof Sb.deviceBgBlurOf === 'function'
            ? Sb.deviceBgBlurOf(tpl) : 100;
        const bright = tpl && Sb && typeof Sb.deviceBgBrightOf === 'function'
            ? Sb.deviceBgBrightOf(tpl) : 100;
        const which = layoutOf(tpl);
        const classic = which === 'classic';
        const style = stackStyleOf(tpl);
        const curRows = rowsOf(tpl, which, style);
        const photoList = isDevice(tpl) ? photoLayersOf(tpl) : [];
        const body = bodyLayerOf(tpl);
        const bodyDeg = body ? bodyDegOf(tpl) : 0;
        const base = layersOf(tpl).find((l) => l && l.type === 'rect' && fullBleed(l));
        const paper = (tpl && typeof tpl.canvasColor === 'string' && tpl.canvasColor.trim())
            || (base && typeof base.fill === 'string' && base.fill) || '#F7F4EC';
        const has = { classic: true, stack: !!dev.stackTemplate, side: !!dev.sideTemplate };
        const chip = (on, dis, attr) => `class="chip${on ? ' active' : ''}"${dis ? ' disabled' : ''} ${attr}`;
        const on = classic ? tpl.deviceBgOn === true : tpl.deviceBgOn !== false;
        return `<div class="device-current-head"><b>${esc(nameOf(dev))}</b>
                <button id="btnDeviceClear" type="button">取消机型</button></div>
            <p class="device-label">版式</p>
            <div class="device-chip-row">
                <button type="button" ${chip(which === 'classic', false, 'data-device-layout="classic"')}>经典</button>
                <button type="button" ${chip(which === 'stack', !has.stack, 'data-device-layout="stack"')}>上下拼</button>
                <button type="button" ${chip(which === 'side', !has.side, 'data-device-layout="side"')}>左右拼</button>
            </div>
            ${which === 'stack' ? `<p class="device-label">排版</p>
            <div class="device-chip-row">
                <button type="button" ${chip(style === 'split', false, 'data-device-stack="split"')}>上下居中</button>
                <button type="button" ${chip(style === 'aside', !dev.stackTemplateAside, 'data-device-stack="aside"')}>左机右文</button>
            </div>` : ''}
            <p class="device-label">相机背景模糊</p>
            <div class="device-chip-row"><button id="btnDeviceBgOn" type="button" class="chip${on ? ' active' : ''}" aria-pressed="${on ? 'true' : 'false'}">${on ? '已开启' : '已关闭'}</button></div>
            <div class="ctl-row"><label>强度</label>
                <input id="deviceBgBlur" type="range" min="0" max="100" step="5" value="${blur}">
                <output id="outDeviceBgBlur">${blur}%</output></div>
            <div class="ctl-row"><label>亮度</label>
                <input id="deviceBgBright" type="range" min="0" max="200" step="5" value="${bright}">
                <output id="outDeviceBgBright">${bright}%</output></div>
            <div class="ctl-row"><label>纸色</label><input id="devicePaper" type="color" value="${esc(paper)}">
                <button type="button" id="btnDevicePaperReset" class="chip">默认</button></div>
            ${photoList.length ? `<p class="device-label">取景</p>
            <div class="ctl-row"><label>缩放</label>
                <input id="deviceZoom" type="range" min="100" max="300" step="5" value="${Math.round((Number(photoList[0].zoom) || 1) * 100)}">
                <output id="outDeviceZoom">${Math.round((Number(photoList[0].zoom) || 1) * 100)}%</output></div>
            <div class="ctl-row"><label>水平</label>
                <input id="deviceOffsetX" type="range" min="-100" max="100" step="5" value="${Math.round((Number(photoList[0].offsetX) || 0) * 100)}">
                <output id="outDeviceOffsetX">${Math.round((Number(photoList[0].offsetX) || 0) * 100)}</output></div>
            <div class="ctl-row"><label>垂直</label>
                <input id="deviceOffsetY" type="range" min="-100" max="100" step="5" value="${Math.round((Number(photoList[0].offsetY) || 0) * 100)}">
                <output id="outDeviceOffsetY">${Math.round((Number(photoList[0].offsetY) || 0) * 100)}</output></div>` : ''}
            ${body ? `<p class="device-label">机身旋转</p>
            <div class="device-spin"><div class="ds-row${bodyDeg ? ' on' : ''}">
                <label>机身</label>
                <button type="button" class="ds-btn" data-device-body-spin="-1"
                    title="机身逆时针转 90°，屏幕里的照片一起转" aria-label="机身逆时针旋转 90°">↺</button>
                <span class="ds-val" id="deviceBodyVal">${bodyDeg}°</span>
                <button type="button" class="ds-btn" data-device-body-spin="1"
                    title="机身顺时针转 90°，屏幕里的照片一起转" aria-label="机身顺时针旋转 90°">↻</button>
            </div></div>` : ''}
            ${photoList.length >= 2 ? `<p class="device-label">两侧照片旋转</p>
            <div class="device-spin">${photoList.slice(0, 2).map((pl, i) => {
                const deg = normDeg(pl.photoRot);
                const side = which === 'side';
                const name = side ? (i ? '右栏' : '左栏') : (i ? '下栏' : '上栏');
                return `<div class="ds-row${deg ? ' on' : ''}">
                    <label>${name}</label>
                    <button type="button" class="ds-btn" data-device-spin-ccw="${i}"
                        title="${name}照片逆时针转 90°" aria-label="${name}照片逆时针旋转 90°">↺</button>
                    <span class="ds-val" id="deviceSpinVal${i}">${deg}°</span>
                    <button type="button" class="ds-btn" data-device-spin="${i}"
                        title="${name}照片顺时针转 90°" aria-label="${name}照片顺时针旋转 90°">↻</button>
                </div>`;
            }).join('')}</div>` : ''}
            ${which !== 'classic' ? `<p class="device-label">文案行</p>
            <div class="device-chip-row">${(Lb && Lb.ROW_KEYS ? Lb.ROW_KEYS : []).map((k) =>
                `<button type="button" class="chip${curRows.indexOf(k) >= 0 ? ' active' : ''}" data-device-row="${k}">${ROW_LABEL[k] || k}</button>`).join('')}</div>` : ''}
            <p class="note">背景模糊与画布底纸二选一；选纸色会关闭背景模糊，开启背景模糊会清掉自定义纸色。</p>`;
    }

    // 只重建「当前机型」控制区（位于机型网格下方），网格与滚动位置不动。
    function syncCurrent() {
        if (!host) return;
        const box = host.querySelector('#deviceCurrent');
        if (!box) return;
        const dev = (tpl && activeId && isDevice(tpl)) ? deviceById(activeId) : null;
        box.hidden = !dev;
        box.innerHTML = dev ? currentHtml(dev) : '';
        if (dev) bindCurrent(box);
    }

    // 卡片选中态 + 推荐角标 + 推荐条选中态：纯 class/属性更新，不碰 DOM 结构和图片。
    function syncActive() {
        if (!host) return;
        const hit = recommendHit();
        const recDev = hit ? deviceById(hit.id) : null;
        const recGroup = recDev ? String(recDev.group || recDev.id) : '';
        // 一次遍历同时更新选中态与「推荐」角标；机型索引是 Map，查找 O(1)。
        host.querySelectorAll('#deviceList [data-device]').forEach((b) => {
            const id = b.dataset.device;
            const on = id === activeId;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            const badge = b.querySelector('.device-rec');
            if (!badge) return;
            const d = recDev ? deviceById(id) : null;
            badge.hidden = !(recDev && d
                && (d.id === recDev.id || (recGroup && String(d.group || d.id) === recGroup)));
        });
        host.querySelectorAll('#deviceExifRec [data-rec-device]').forEach((b) => {
            b.classList.toggle('on', b.dataset.recDevice === activeId);
        });
        syncRoving();
    }

    // 照片 EXIF 能对上的机型单独列在列表最上面（与桌面端同一口径）：
    // 抬头写「根据 EXIF 推荐」+ EXIF 原文，下面是可点的机型行；同 group 多配色一起列。
    function renderRecommend() {
        if (!host) return;
        const box = host.querySelector('#deviceExifRec');
        if (!box) return;
        const hit = recommendHit();
        const dev = hit ? deviceById(hit.id) : null;
        if (!hit || !dev) {
            if (recSig !== 'none' || !box.hidden) {
                recSig = 'none';
                box.hidden = true;
                box.textContent = '';
                box.title = '';
            }
            return;
        }
        const ex = exifNow();
        const exifText = [String(ex.make || '').trim(), String(ex.model || '').trim()]
            .filter(Boolean).join(' ');
        const key = dev.group || dev.id;
        let sibs = list().filter((d) => (d.group || d.id) === key);
        if (!sibs.length) sibs = [dev];
        const sig = [hit.id, hit.ambiguous ? '1' : '0', exifText, sibs.map((d) => d.id).join(',')].join('|');
        if (sig === recSig && !box.hidden) return;
        recSig = sig;
        box.innerHTML = `<div class="der-head">
                <span class="der-title">${hit.ambiguous ? 'EXIF 匹配到多款' : '根据 EXIF 推荐'}</span>
                ${exifText ? `<span class="der-exif" title="照片 EXIF 里的相机厂商与型号：${esc(exifText)}">${esc(exifText)}</span>` : ''}
            </div>
            <div class="der-list">${sibs.map((d) => `<button type="button"
                class="der-item${d.id === activeId ? ' on' : ''}" data-rec-device="${esc(d.id)}"
                title="${esc(nameOf(d))}">${d.thumb ? `<img src="${esc(d.thumb)}" alt="" loading="lazy" decoding="async">` : '<span class="der-ph"></span>'}
                <span class="der-name">${esc(d.model || nameOf(d))}</span></button>`).join('')}</div>`;
        box.title = hit.ambiguous ? 'EXIF 型号能对上不止一台，点一台确认' : '';
        box.hidden = false;
    }

    function render() {
        if (!host) return;
        const all = list();
        const brands = ['全部'].concat(Array.from(new Set(all.map((d) => d.brand).filter(Boolean))));
        const cards = all.map((d) => {
            const name = nameOf(d);
            const search = `${name} ${d.brand || ''} ${d.model || ''} ${d.category || ''}`.toLowerCase();
            return `<button type="button" class="device-card${activeId === d.id ? ' active' : ''}"
                data-device="${esc(d.id)}" data-brand="${esc(d.brand || '')}" data-search="${esc(search)}"
                tabindex="-1" aria-pressed="${activeId === d.id ? 'true' : 'false'}"
                title="${esc(name)}">
                <i class="device-rec" hidden>推荐</i>
                <span class="device-thumb"><img src="${esc(d.thumb)}" alt="" loading="lazy" decoding="async" draggable="false"></span>
                <span class="device-name">${esc(name)}</span>
                <span class="device-meta">${esc([d.brand, d.category].filter(Boolean).join(' · '))}</span>
            </button>`;
        }).join('');
        const oldGrid = host.querySelector('#deviceList');
        const keepScroll = oldGrid ? oldGrid.scrollTop : 0;
        host.innerHTML = `
            <div class="device-tools">
                <input id="deviceQuery" type="search" placeholder="搜品牌或型号" autocomplete="off" value="${esc(query)}">
                <button id="btnDeviceAuto" type="button">按 EXIF 识别</button>
            </div>
            <div class="device-brands">${brands.map((b) =>
                `<button type="button" class="chip${brand === b ? ' active' : ''}" data-device-brand="${esc(b)}">${esc(b)}</button>`).join('')}</div>
            <div class="style-head"><label>机型库</label><span id="deviceCount" class="count">${all.length} 台</span></div>
            <div id="deviceExifRec" class="device-exif-rec" hidden></div>
            <div class="device-grid" id="deviceList">${cards}</div>
            <p id="deviceEmpty" class="note" hidden>没有匹配的机型，换个关键词或品牌试试</p>
            <div id="deviceCurrent" class="device-current" hidden></div>`;
        built = true;
        recSig = '';
        filterCards();
        bind();
        const grid = host.querySelector('#deviceList');
        if (grid && keepScroll) grid.scrollTop = keepScroll;
        // 已缓存的缩略图不会再触发 load，直接亮出来；其余等 load 事件淡入
        host.querySelectorAll('#deviceList .device-thumb img').forEach((img) => {
            if (img.complete && img.naturalWidth) img.classList.add('ready');
        });
        syncCurrent();
        renderRecommend();
        syncActive();
    }

    function bind() {
        const q = host.querySelector('#deviceQuery');
        if (q) {
            q.addEventListener('input', () => { query = q.value; filterCards(); });
            // 搜索框：Esc 清空；Enter 直接套用第一台可见机型。
            q.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    q.value = '';
                    query = '';
                    filterCards();
                    return;
                }
                if (e.key === 'Enter') {
                    const first = host.querySelector('#deviceList [data-device]:not([hidden])');
                    if (first) {
                        e.preventDefault();
                        applyDevice(first.dataset.device, undefined, {});
                    }
                }
            });
        }
        const auto = host.querySelector('#btnDeviceAuto');
        if (auto) auto.addEventListener('click', () => matchExif());
        host.querySelectorAll('[data-device-brand]').forEach((b) => b.addEventListener('click', () => {
            brand = b.dataset.deviceBrand;
            saveState();
            filterCards();
        }));
        // 卡片与推荐行用事件委托：网格只建一次 DOM，点击只切 active/重画控制区。
        const grid = host.querySelector('#deviceList');
        if (grid) {
            grid.addEventListener('click', (e) => {
                const b = e.target && e.target.closest ? e.target.closest('[data-device]') : null;
                if (b && grid.contains(b)) applyDevice(b.dataset.device, undefined, {});
            });
            // 缩略图懒加载完成后淡入（load 不冒泡，用捕获阶段统一接）
            grid.addEventListener('load', (e) => {
                const t = e.target;
                if (t && t.tagName === 'IMG') t.classList.add('ready');
            }, true);
            // 键盘：方向键在卡片间移动（3 列布局），Home/End 到首尾，空格/回车套用
            grid.addEventListener('keydown', (e) => {
                if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].indexOf(e.key) < 0) return;
                const cards = Array.from(grid.querySelectorAll('[data-device]:not([hidden])'));
                if (!cards.length) return;
                const cur = cards.indexOf(document.activeElement);
                if (cur < 0) return;
                e.preventDefault();
                let next = cur;
                if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
                else if (e.key === 'ArrowRight') next = Math.min(cards.length - 1, cur + 1);
                else if (e.key === 'ArrowUp') next = Math.max(0, cur - 3);
                else if (e.key === 'ArrowDown') next = Math.min(cards.length - 1, cur + 3);
                else if (e.key === 'Home') next = 0;
                else if (e.key === 'End') next = cards.length - 1;
                const target = cards[next];
                if (target) {
                    setRovingCard(target);
                    target.focus();
                }
            });
            grid.addEventListener('focusin', (e) => {
                const b = e.target && e.target.closest ? e.target.closest('[data-device]') : null;
                if (b && grid.contains(b)) setRovingCard(b);
            });
        }
        // 品牌条是单行横向滚动：鼠标滚轮在条上直接横滚，滚到两端后交还页面纵向滚动
        const brandsEl = host.querySelector('.device-brands');
        if (brandsEl) brandsEl.addEventListener('wheel', (e) => {
            if (Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
            if (brandsEl.scrollWidth <= brandsEl.clientWidth) return;
            const atStart = brandsEl.scrollLeft <= 0 && e.deltaY < 0;
            const atEnd = brandsEl.scrollLeft + brandsEl.clientWidth >= brandsEl.scrollWidth - 1 && e.deltaY > 0;
            if (atStart || atEnd) return;
            brandsEl.scrollLeft += e.deltaY;
            e.preventDefault();
        }, { passive: false });
        const rec = host.querySelector('#deviceExifRec');
        if (rec) rec.addEventListener('click', (e) => {
            const b = e.target && e.target.closest ? e.target.closest('[data-rec-device]') : null;
            if (b) applyDevice(b.dataset.recDevice, undefined, {});
        });
    }

    function bindCurrent(box) {
        if (!box) return;
        const clearBtn = box.querySelector('#btnDeviceClear');
        if (clearBtn) clearBtn.addEventListener('click', clear);
        box.querySelectorAll('[data-device-layout]').forEach((b) => b.addEventListener('click', () => {
            applyDevice(activeId, b.dataset.deviceLayout, { style: stackStyle });
        }));
        box.querySelectorAll('[data-device-stack]').forEach((b) => b.addEventListener('click', () => {
            applyDevice(activeId, 'stack', { style: b.dataset.deviceStack });
        }));
        box.querySelectorAll('[data-device-row]').forEach((b) => b.addEventListener('click', () => toggleRow(b.dataset.deviceRow)));
        box.querySelectorAll('[data-device-body-spin]').forEach((b) => b.addEventListener('click', () => rotateBody(Number(b.dataset.deviceBodySpin))));
        box.querySelectorAll('[data-device-spin]').forEach((b) => b.addEventListener('click', () => rotatePhoto(Number(b.dataset.deviceSpin), 1)));
        box.querySelectorAll('[data-device-spin-ccw]').forEach((b) => b.addEventListener('click', () => rotatePhoto(Number(b.dataset.deviceSpinCcw), -1)));
        const bgOn = box.querySelector('#btnDeviceBgOn');
        if (bgOn) bgOn.addEventListener('click', () => setBgOn(bgOn.getAttribute('aria-pressed') !== 'true'));
        const blur = box.querySelector('#deviceBgBlur');
        if (blur) blur.addEventListener('input', () => {
            const out = box.querySelector('#outDeviceBgBlur');
            if (out) out.textContent = blur.value + '%';
            setBlur(Number(blur.value));
        });
        const brightInput = box.querySelector('#deviceBgBright');
        if (brightInput) brightInput.addEventListener('input', () => {
            const out = box.querySelector('#outDeviceBgBright');
            if (out) out.textContent = brightInput.value + '%';
            setBright(Number(brightInput.value));
        });
        const paper = box.querySelector('#devicePaper');
        if (paper) paper.addEventListener('change', () => setPaper(paper.value));
        const paperReset = box.querySelector('#btnDevicePaperReset');
        if (paperReset) paperReset.addEventListener('click', () => {
            if (!isDevice(tpl)) return;
            resetPaper(tpl);
            tpl.deviceBgMode = 'paper';
            tpl.deviceBgOn = false;
            syncCurrent();
            fire(tpl);
        });
        [['deviceZoom', 'outDeviceZoom', 'zoom', 100],
            ['deviceOffsetX', 'outDeviceOffsetX', 'offsetX', 100],
            ['deviceOffsetY', 'outDeviceOffsetY', 'offsetY', 100]].forEach(([id, outId, key, mul]) => {
            const el = box.querySelector('#' + id);
            if (!el) return;
            el.addEventListener('input', () => {
                const out = box.querySelector('#' + outId);
                if (out) out.textContent = el.value + (key === 'zoom' ? '%' : '');
                setFocus(key, Number(el.value) / mul);
            });
        });
    }

    // main 在 syncImageExif 末尾把照片 EXIF 同步过来：更新推荐区与推荐角标。
    function refresh(exif) {
        if (exif && typeof exif === 'object') exifInfo = exif;
        if (!host) return;
        renderRecommend();
        syncActive();
    }

    function activate() {
        if (!host) return;
        host.hidden = false;
        // 机型页默认隐藏：网格（177 张卡片 + 缩略图）第一次切到机型页时才建，
        // 面板启动不为看不见的页面付 DOM 与图片解码成本。
        if (!built) render();
        if (!tpl) {
            // 首次进入机型页（或重新打开面板）：按上次存档恢复所选机型和版式。
            if (activeId && deviceById(activeId)) {
                if (applyDevice(activeId, layout, { style: stackStyle, rows: rowsChosen || true })) {
                    revealCard(activeId);
                    return;
                }
            }
        } else if (isDevice(tpl)) {
            // 从风格页切回来：把面板里保留的机型卡重新接回实时模板，并通知 main 刷新预览。
            syncCurrent();
            renderRecommend();
            syncActive();
            fire(tpl, '已切回机型：' + nameOf(deviceById(activeId) || {}));
            return;
        }
        syncCurrent();
        renderRecommend();
        syncActive();
    }
    function deactivate() { if (host) host.hidden = true; }

    window.QF_DevicePanel = {
        init(el) {
            host = el;
            loadState();
            // 只记录状态，不建网格：等第一次 activate() 再渲染。
            built = false;
        },
        list,
        isDevice,
        fillExif,
        current: () => tpl,
        setTemplate(t) {
            tpl = t || null;
            if (t && isDevice(t)) activeId = String(t.device.id || activeId);
            if (!host || !built) return;
            syncCurrent();
            renderRecommend();
            syncActive();
        },
        applyDevice,
        matchExif,
        recommend: () => recommendHit(),
        refresh,
        reset,
        clear,
        activate,
        deactivate,
        render,
        onChange(fn) { onChange = fn; },
        onMessage(fn) { onMessage = fn; }
    };
})();
