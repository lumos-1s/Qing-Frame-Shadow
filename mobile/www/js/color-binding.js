'use strict';
/* 图层级配色绑定 · 阶段 1 地基
 *
 * 设计决定（写在这里，免得后来人猜）：
 *   - 绑定色写进模板的**真实字段**（fillHex / strokeColorHex / colorHex），
 *     同时把绑定前的原色存进 colorBind.original。这样导出天然与预览一致，
 *     解绑时从 original 精确还原。
 *   - 所有新字段可选。没有 colorBind 的图层走原路径，老模板零改动。
 *   - 本模块无 DOM、无 window.App 依赖，可单独 require 测试。
 */
(function (root) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    // ── HSL ↔ HEX ──────────────────────────────────────────────────
    // h:0..360  s:0..1  l:0..1 → '#RRGGBB'
    function hslToHex(h, s, l) {
        const H = ((Number(h) || 0) % 360 + 360) % 360;
        const S = clamp(Number(s) || 0, 0, 1);
        const L = clamp(Number(l) || 0, 0, 1);
        const c = (1 - Math.abs(2 * L - 1)) * S;
        const x = c * (1 - Math.abs((H / 60) % 2 - 1));
        const m = L - c / 2;
        let r = 0, g = 0, b = 0;
        if (H < 60) { r = c; g = x; }
        else if (H < 120) { r = x; g = c; }
        else if (H < 180) { g = c; b = x; }
        else if (H < 240) { g = x; b = c; }
        else if (H < 300) { r = x; b = c; }
        else { r = c; b = x; }
        const hex = (v) => Math.round(clamp(v + m, 0, 1) * 255).toString(16).padStart(2, '0');
        return ('#' + hex(r) + hex(g) + hex(b)).toUpperCase();
    }

    function hexToHsl(hex) {
        let v = String(hex || '').replace('#', '').trim();
        if (v.length === 3) v = v[0] + v[0] + v[1] + v[1] + v[2] + v[2];
        if (!/^[0-9a-fA-F]{6}$/.test(v)) return null;
        const r = parseInt(v.slice(0, 2), 16) / 255;
        const g = parseInt(v.slice(2, 4), 16) / 255;
        const b = parseInt(v.slice(4, 6), 16) / 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const d = max - min;
        const l = (max + min) / 2;
        let s = 0, h = 0;
        if (d > 1e-6) {
            s = d / (1 - Math.abs(2 * l - 1));
            if (max === r) h = ((g - b) / d) % 6;
            else if (max === g) h = (b - r) / d + 2;
            else h = (r - g) / d + 4;
            h *= 60;
            if (h < 0) h += 360;
        }
        return { hue: Math.round(h * 10) / 10, sat: Math.round(s * 1000) / 1000, light: Math.round(l * 1000) / 1000 };
    }

    // ── 色位解析 ────────────────────────────────────────────────────
    const ROLE_FALLBACK = ['primary', 'secondary', 'text', 'accent'];
    function findSlot(scheme, role) {
        const slots = scheme && Array.isArray(scheme.slots) ? scheme.slots : [];
        let slot = slots.find((s) => s && s.role === role);
        if (!slot) slot = slots[Math.max(0, ROLE_FALLBACK.indexOf(role))];
        return slot || null;
    }

    // 解析一个绑定色位到 HEX。step 用于同色深浅的上下偏移。
    function resolveColor(bind, scheme, channel) {
        if (!bind) return null;
        const role = bind[channel || 'fill'];
        if (!role) return null;
        const slot = findSlot(scheme, role);
        if (!slot) return null;
        const step = Number(bind[channel + 'Step']) || 0;
        let l = clamp(Number(slot.light) || 0.5, 0, 1);
        let s = clamp(Number(slot.sat) || 0, 0, 1);
        if (step) {
            l = clamp(l + step * 0.11, 0.06, 0.96);
            s = clamp(s * (1 - Math.abs(step) * 0.08), 0.04, 1);
        }
        return hslToHex(slot.hue, s, l);
    }

    // ── 绑定 / 解绑 ─────────────────────────────────────────────────
    function snapshot(layer, channel, key) {
        const cfg = layer && layer[key];
        return cfg && cfg[key === 'fillConfig' ? 'fillHex'
            : key === 'strokeConfig' ? 'strokeColorHex' : 'colorHex'];
    }

    function ensureBind(layer) {
        if (!layer || !layer.colorBind) layer.colorBind = {};
        if (!layer.colorBind.original) layer.colorBind.original = {};
        return layer.colorBind;
    }

    // 绑定前记录原色（只记一次，重复绑定不覆盖）
    function remember(layer, channel) {
        const bind = ensureBind(layer);
        const key = channel === 'stroke' ? 'strokeConfig'
            : channel === 'shadow' ? 'shadowGlowConfig' : 'fillConfig';
        const field = channel === 'stroke' ? 'strokeColorHex'
            : channel === 'shadow' ? 'shadowColorHex' : 'fillHex';
        const orig = bind.original;
        const k = channel + 'Hex';
        if (orig[k] == null && layer[key] && layer[key][field] != null) orig[k] = layer[key][field];
    }

    function writeColor(layer, channel, hex) {
        if (!hex) return;
        const key = channel === 'stroke' ? 'strokeConfig'
            : channel === 'shadow' ? 'shadowGlowConfig' : 'fillConfig';
        const field = channel === 'stroke' ? 'strokeColorHex'
            : channel === 'shadow' ? 'shadowColorHex' : 'fillHex';
        if (!layer[key]) layer[key] = {};
        layer[key][field] = hex;
        // 渐变模式会走 stops 而不是 fillHex：同步首末 stop，避免绑定无效
        if (channel === 'fill' && Array.isArray(layer[key].gradientStops) && layer[key].gradientStops.length) {
            layer[key].gradientStops.forEach((s, i, arr) => {
                if (s && i === 0) s.color = hex;
                else if (s && i === arr.length - 1 && arr.length > 1) s.color = hslToHex(0, 0, 0.14);
            });
        }
    }

    /**
     * 把配色方案应用到模板：所有声明了 colorBind 的图层/文字都改写真实字段。
     * 返回受影响的颜色数量，便于 UI 提示与测试断言。
     */
    function applyScheme(template, scheme) {
        if (!template || !scheme) return 0;
        let n = 0;
        const layers = Array.isArray(template.layerList) ? template.layerList : [];
        layers.forEach((layer) => {
            if (!layer || !layer.colorBind) return;
            ['fill', 'stroke', 'shadow'].forEach((ch) => {
                if (!layer.colorBind[ch]) return;
                remember(layer, ch);
                const hex = resolveColor(layer.colorBind, scheme, ch);
                if (hex) { writeColor(layer, ch, hex); n++; }
            });
        });
        const lines = template.decorConfig && Array.isArray(template.decorConfig.textLines)
            ? template.decorConfig.textLines : [];
        lines.forEach((line) => {
            if (!line || !line.colorBind || !line.colorBind.fill) return;
            const orig = line.colorBind.original || (line.colorBind.original = {});
            if (orig.fillHex == null && line.colorHex != null) orig.fillHex = line.colorHex;
            const hex = resolveColor(line.colorBind, scheme, 'fill');
            if (hex) { line.colorHex = hex; n++; }
        });
        template.colorSchemeId = scheme.id || null;
        return n;
    }

    /**
     * 解绑：从 original 精确还原，清空绑定。
     * 返回还原的颜色数量。
     */
    function unbindAll(template) {
        if (!template) return 0;
        let n = 0;
        const restore = (obj, ch, key, field) => {
            const bind = obj && obj.colorBind;
            if (!bind || !bind.original) return;
            const orig = bind.original[ch + 'Hex'];
            if (orig != null) {
                if (!obj[key]) obj[key] = {};
                obj[key][field] = orig;
                n++;
            }
            delete bind[ch];
        };
        (template.layerList || []).forEach((layer) => {
            restore(layer, 'fill', 'fillConfig', 'fillHex');
            restore(layer, 'stroke', 'strokeConfig', 'strokeColorHex');
            restore(layer, 'shadow', 'shadowGlowConfig', 'shadowColorHex');
            if (layer.colorBind && !Object.keys(layer.colorBind).some((k) => k === 'fill' || k === 'stroke' || k === 'shadow')) {
                delete layer.colorBind;
            }
        });
        // 文字的 colorHex 直接在 line 上，不在 fillConfig 里，单独还原
        const lines = (template.decorConfig && template.decorConfig.textLines) || [];
        lines.forEach((line) => {
            const bind = line && line.colorBind;
            if (!bind || !bind.original || bind.original.fillHex == null) return;
            line.colorHex = bind.original.fillHex;
            n++;
            delete bind.fill;
            if (!bind.fill && !bind.stroke) delete line.colorBind;
        });
        delete template.colorSchemeId;
        return n;
    }

    // 给一个图层绑定色位，自动记录原色（文字行的 colorHex 直接在对象上）
    function bind(layer, channel, role, step) {
        const b = ensureBind(layer);
        const isText = layer && layer.colorHex != null && !layer.fillConfig;
        if (isText) {
            if (!b.original) b.original = {};
            if (b.original.fillHex == null && layer.colorHex != null) b.original.fillHex = layer.colorHex;
        } else {
            remember(layer, channel);
        }
        b[channel] = role;
        if (step) b[channel + 'Step'] = step;
        else delete b[channel + 'Step'];
        return b;
    }

    const api = { hslToHex, hexToHsl, resolveColor, applyScheme, unbindAll, bind, findSlot };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.QfsColorBinding = api;
})(typeof window !== 'undefined' ? window : globalThis);
