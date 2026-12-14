// 机型元数据的唯一契约：品牌词表、名字清理、推断与字段归一化。
//
// 内置机型（assets/devices/*.json）和自建机型（userData/devices/*.json）走同一个
// normalizeDevice：字段优先级只在这里定义一次，彻底消除「读取时猜一遍、保存时猜一遍、
// 渲染层再猜一遍」的漂移。纯函数，不碰 Electron / DOM / fs，Node 与浏览器共用。
'use strict';
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else if (root) root.QfsDeviceSchema = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // 别名多的品牌排前面，避免「FUJI」抢在「FUJIFILM」之前。
    const BRANDS = [
        { brand: 'SONY', words: ['SONY', '索尼'] },
        { brand: 'CANON', words: ['CANON', '佳能'] },
        { brand: 'NIKON', words: ['NIKON', '尼康'] },
        { brand: 'FUJIFILM', words: ['FUJIFILM', 'FUJI', '富士'] },
        { brand: 'PANASONIC', words: ['PANASONIC', 'LUMIX', '松下'] },
        { brand: 'OM SYSTEM', words: ['OM SYSTEM', 'OM-SYSTEM', '奥之心'] },
        { brand: 'OLYMPUS', words: ['OLYMPUS', '奥林巴斯'] },
        { brand: 'LEICA', words: ['LEICA', '徕卡'] },
        { brand: 'RICOH', words: ['RICOH', '理光'] },
        { brand: 'PENTAX', words: ['PENTAX', '宾得'] },
        { brand: 'HASSELBLAD', words: ['HASSELBLAD', '哈苏'] },
        { brand: 'PHASE ONE', words: ['PHASE ONE', 'PHASEONE', '飞思'] },
        { brand: 'DJI', words: ['DJI', '大疆'] },
        { brand: 'APPLE', words: ['APPLE', '苹果'] },
        { brand: 'SIGMA', words: ['SIGMA', '适马'] },
        { brand: 'SAMSUNG', words: ['SAMSUNG', '三星'] },
        { brand: 'KODAK', words: ['KODAK', '柯达'] }
    ];

    // 名字里没写品牌时，按型号前缀猜。只收辨识度高的系列，宁可不猜也别乱归类。
    const MODEL_HINTS = [
        [/^(ILCE|ILCA|SLT|NEX|DSC-|ZV-)/i, 'SONY'],
        [/^A(7|9|1)(?![0-9])/i, 'SONY'],
        [/^A6\d{3}(?![0-9])/i, 'SONY'],
        [/^(EOS|POWERSHOT|IXUS)/i, 'CANON'],
        [/^(Z[0-9]|ZF$|D\d{3,4}$|COOLPIX)/i, 'NIKON'],
        [/^(X-|X100|GFX|FINEPIX)/i, 'FUJIFILM'],
        [/^(LUMIX|GH\d|DC-)/i, 'PANASONIC'],
        [/^(OM-)/i, 'OM SYSTEM'],
        [/^(E-M\d|E-P\d|PEN)/i, 'OLYMPUS'],
        [/^(GR\s*III|GRIII|GR\b|THETA)/i, 'RICOH'],
        [/^(X1D|X2D|907X)/i, 'HASSELBLAD'],
        [/^(MAVIC|OSMO|INSPIRE)/i, 'DJI'],
        [/^(IPHONE|IPAD)/i, 'APPLE'],
        [/^(M\d{1,2}|Q[23]|SL[23])(?![0-9])/i, 'LEICA'],
        [/^FP(?![A-Z0-9])/i, 'SIGMA']
    ];

    // A1：机型分类（画幅/级别）。按型号名推断，顺序即优先级——先匹配的胜出。
    // 规则保守：认不准就落「其他」，绝不为凑数乱分。用户可在 JSON 里写 category 覆盖。
    const CATEGORY_HINTS = [
        [/GFX|X1D|X2D|907X/i, '中画幅'],
        [/ZV-\s?E\d|ZV-E\d/i, 'Vlog'],
        // 口袋云台 / 运动相机：大疆 Osmo Pocket、Action，Insta360，GoPro HERO。
        // 这类机器没有画幅概念，「Vlog」是它们唯一说得通的归类。
        [/OSMO|POCKET\s?[0-9]|ACTION\s?[2-9]|INSTA360|GO\s?PRO|HERO\s?[0-9]/i, 'Vlog'],
        [/ILCE-6\d{3}|A6\d{3}|X-E\d|X-T\d|X100|X-Pro|X-H\d|Z\s?30|Z\s?50|Zfc|R50|R10|D3\d{3}|D5\d{3}|D7\d{3}/i, 'APS-C'],
        [/A7|A9|A1(?![0-9])|Z[6789]\b|EOS\s?R[56]\b|D8\d{2}|ILCE-7|ILCE-9/i, '全画幅'],
        // 松下 L 卡口全画幅：S1/S1R/S1H/S5/S5M2/S5II/S9。
        // 尾部负向断言是关键——否则「S120」「X-S10」这类紧凑机/APS-C 会被误吞。
        [/S\s?[159](?:M2|M2E|II|R|H)?(?![0-9A-Za-z])/i, '全画幅'],
        [/E-M\d|E-P\d|PEN|OM-1|GH\d|M43/i, 'M43'],
        [/DSC|IXUS|COOLPIX|FINEPIX|POWERSHOT|CYBERSHOT/i, '卡片']
    ];
    const CATEGORIES = ['中画幅', '全画幅', 'APS-C', 'Vlog', 'M43', '卡片', '其他'];

    const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isAscii = (s) => /^[A-Za-z0-9 .-]+$/.test(s);
    const str = (v) => String(v == null ? '' : v).trim();

    function wordRe(word) {
        // 拉丁字母要整词匹配，避免 SONY 命中「SONYAlpha」这种连写之外的意外；
        // 中文直接子串匹配即可。
        if (!isAscii(word)) return null;
        return new RegExp('(^|[^A-Za-z0-9])' + escapeRe(word) + '(?=[^A-Za-z0-9]|$)', 'i');
    }

    function hasWord(text, word) {
        const re = wordRe(word);
        return re ? re.test(text) : String(text).includes(word);
    }

    function stripWords(text, words) {
        let out = String(text);
        for (const w of words) {
            const re = wordRe(w);
            if (re) out = out.replace(new RegExp(re.source, 'gi'), '$1');
            else out = out.split(w).join(' ');
        }
        return out;
    }

    function tidyModel(text) {
        return String(text || '')
            .replace(/\s+/g, ' ')
            .replace(/^[\s·•|,/\\_-]+|[\s·•|,/\\_-]+$/g, '')
            .replace(/\s*(数码相机|相机|微单|单反|机身|套机)$/g, '')
            .trim();
    }

    // 「机型卡片 · SONY A6400」「SONY A6400（我的）」「SONY A6400 · 上下拼」统一成
    // 「SONY A6400」再识别。名字为空时退回文件名（sony-a6400 → SONY A6400）。
    function cleanName(name, id) {
        let s = String(name || '').trim();
        s = s.replace(/^机型卡片\s*[·:：-]?\s*/, '');
        s = s.replace(/[（(]\s*我的\s*[)）]\s*$/, '');
        s = s.replace(/\s*[·-]\s*上下拼\s*$/, '');
        s = s.replace(/\s+/g, ' ').trim();
        if (s) return s;
        const fromId = String(id || '').replace(/^u[0-9a-z]+$/i, '').replace(/[-_]+/g, ' ').trim();
        return fromId ? fromId.toUpperCase() : '';
    }

    function findBrand(text) {
        for (const entry of BRANDS) {
            for (const w of entry.words) {
                if (hasWord(text, w)) return entry;
            }
        }
        return null;
    }

    function guessBrand(text) {
        const s = String(text || '').trim();
        for (const [re, brand] of MODEL_HINTS) {
            if (re.test(s)) return brand;
        }
        return '';
    }

    // 返回 { brand, model }。认不出品牌时 brand 为空串，型号保留清理后的名字。
    function inferDeviceMeta(name, id) {
        const raw = cleanName(name, id);
        if (!raw) return { brand: '', model: '' };
        const hit = findBrand(raw);
        const brand = hit ? hit.brand : guessBrand(raw);
        const model = tidyModel(hit ? stripWords(raw, hit.words) : raw);
        return { brand, model };
    }

    // A1：从机型名推断分类。用原始名字（含品牌词）而非 tidyModel 后的型号，
    // 因为「SONY A7S II」的 A7 信号在品牌词之后仍在，用全名匹配更稳。
    function inferCategory(name, id) {
        const raw = str(name) || str(id) || '';
        if (!raw) return '';
        for (const [re, cat] of CATEGORY_HINTS) {
            if (re.test(raw)) return cat;
        }
        return '其他';
    }

    // 别名：去空、去重、最多 8 条。EXIF 里索尼写 ILCE-6400、机型名却是 SONY A6400，
    // 没有这层映射就永远匹配不上。
    function normalizeAliases(value) {
        if (!Array.isArray(value)) return [];
        const seen = new Set();
        const out = [];
        for (const v of value) {
            const s = str(v);
            if (!s || seen.has(s)) continue;
            seen.add(s);
            out.push(s);
            if (out.length >= 8) break;
        }
        return out;
    }

    // 机型元数据的唯一入口。raw 是 JSON 模板原文；id 通常是文件名（去掉 .json）。
    // 优先级：模板显式字段 > 名字推断。group 缺省用 id，同组多配色合并成一张卡。
    function normalizeDevice(raw, id, opts) {
        const t = raw && typeof raw === 'object' ? raw : {};
        const key = str(id);
        const name = str(t.templateName) || key;
        const meta = inferDeviceMeta(name, key);
        return {
            id: key,
            name,
            brand: str(t.brand) || meta.brand,
            model: str(t.model) || meta.model,
            category: str(t.category) || inferCategory(name, key),
            color: str(t.color),
            group: str(t.group) || key,
            // 机身组：后背长得一模一样的几个型号（尼康 D7000/D7100/D7200）共用一个 body 键，
            // 共享同一份底图与屏幕几何。型号仍各自独立，EXIF 认哪台就是哪台。
            // 缺省等于 id，表示「这台外观独一无二」。
            body: str(t.body) || key,
            aliases: normalizeAliases(t.aliases),
            custom: !!(opts && opts.custom)
        };
    }

    // EXIF ↔ 机型库匹配：Make/Model 归一化后比对，只有「算得准」才返回命中。
    // 返回 null 或 { id, name, score, ambiguous }；ambiguous=true 表示最高分并列、
    // 品牌也没法区分——这种交给人点，别自动套错机身。
    //
    // 归一化只留 A-Z0-9：EXIF 写「NIKON CORPORATION」「ILCE-6400」「X-T4」，
    // 机型库写「NIKON Z 30」「SONY A6400」，靠标点差异永远对不上。
    const exifKey = (v) => str(v).toUpperCase().replace(/^机型卡片/, '').replace(/[^A-Z0-9]/g, '');

    function matchDeviceByExif(devices, exif) {
        const list = Array.isArray(devices) ? devices : [];
        const ex = exif && typeof exif === 'object' ? exif : {};
        const model = exifKey(ex.model);
        // 两个字母的型号（如 "X1"）在任何库里都太短，匹配上也是碰运气
        if (model.length < 3) return null;
        const make = exifKey(ex.make);

        const brandOk = (d) => {
            const b = exifKey(d && d.brand);
            return !!(make && b && (b.includes(make) || make.includes(b)));
        };

        let best = null;
        let bestScore = 0;
        let tied = false;
        // 同一台机器的多个条目（同品牌同型号，只是配色/命名不同）不算并列：
        // 库里真出现过「SONY A6400」和「SONY A6400（我的）」两条，若按 id 判并列，
        // 最常用的机型反而永远不会被自动套用。
        const sameBody = (a, b) => {
            if (!a || !b) return false;
            const ma = exifKey(a.model);
            const mb = exifKey(b.model);
            return !!ma && ma === mb && exifKey(a.brand) === exifKey(b.brand);
        };
        for (const d of list) {
            if (!d) continue;
            const keys = [exifKey(d.name), exifKey(d.model)]
                .concat((Array.isArray(d.aliases) ? d.aliases : []).map(exifKey))
                .filter((k) => k.length >= 3);
            let score = 0;
            for (const k of keys) {
                if (k === model) { score = Math.max(score, 5); continue; }
                if (k.includes(model) || model.includes(k)) {
                    // 长度差太大是「同系列不同代」（A6400 撞 A6400M2 之类），不算
                    if (Math.abs(k.length - model.length) <= 6) score = Math.max(score, 4);
                }
            }
            if (!score) continue;
            // 品牌能对上再加一档；明确对不上就压下去——宁可认不出，也别把照片套进别家机身
            if (brandOk(d)) score += 1;
            else if (make) score -= 4;
            if (score > bestScore) { best = d; bestScore = score; tied = false; }
            else if (score === bestScore) {
                if (sameBody(d, best)) {
                    // 同一台机器两条记录时，取名字更「规范」的那条（"（我的）"这类是用户改过的副本）
                    const dirty = (x) => /[（(]/.test(str(x && x.name));
                    if (dirty(best) && !dirty(d)) best = d;
                } else {
                    tied = true;
                }
            }
        }
        if (!best || bestScore < 4) return null;
        return { id: best.id, name: str(best.name) || best.id, score: bestScore, ambiguous: tied };
    }

    return {
        inferDeviceMeta, cleanName, findBrand, guessBrand, tidyModel,
        inferCategory, normalizeAliases, normalizeDevice, matchDeviceByExif,
        BRANDS, MODEL_HINTS, CATEGORIES, CATEGORY_HINTS
    };
});
