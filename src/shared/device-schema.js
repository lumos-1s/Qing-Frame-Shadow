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
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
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
        // X100 要带前界：索尼「DSC-RX100M7」里也藏着 X100，没后视会被误判成富士的 APS-C。
        [/ILCE-6\d{3}|A6\d{3}|X-E\d|X-T\d|(?<![A-Za-z])X100|X-Pro|X-H\d|Z\s?30|Z\s?50|Zfc|R50|R10|R100|D3\d{3}|D5\d{3}|D7\d{3}/i, 'APS-C'],
        // RX1/RX1R 是索尼全画幅固定镜头机，和 1 英寸的 RX100/RX10 只差一个字符；
        // (?!0) 保证 RX100/RX10 不会被这条吞掉，仍归下面的卡片机。
        [/A7|A9|A1(?![0-9])|RX1(?![0-9])|Z[6789]\b|EOS\s?R[56]\b|D8\d{2}|ILCE-7|ILCE-9/i, '全画幅'],
        // 松下 L 卡口全画幅：S1/S1R/S1H/S5/S5M2/S5M2X/S5II/S5IIX/S9，
        // 以及二代 S1：S1M2 / S1M2E / S1RM2（S1R II / S1R2）。
        // 尾部负向断言的关键——否则「S120」「X-S10」这类紧凑机/APS-C 会被误吞。
        // 带后缀的写法要排在短写法前面（M2X 先于 M2、IIX 先于 II），否则会先吞到一半再被断言拒掉。
        [/S\s?[159](?:M2X|M2ES|M2E|M2|IIX|RII|II|RM2|R2|R|H)?(?![0-9A-Za-z])/i, '全画幅'],
        [/E-M\d|E-P\d|PEN|OM-1|GH\d|M43/i, 'M43'],
        // 卡片机：索尼 RX100/RX10 系列（1 英寸）没有 DSC 前缀时也要认出来；
        // RX1 是全画幅固定镜头机，不在此列，靠 (?!0) 挡掉。
        [/DSC|IXUS|COOLPIX|FINEPIX|POWERSHOT|CYBERSHOT|RX100|RX10(?![0-9])/i, '卡片']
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

    // 品牌别名统一成词表里的规范写法：Canon / CANON / 佳能 → CANON，避免机型库里同一品牌
    // 因大小写不同被拆成两颗筛选 chip。不在词表里的品牌（如 GoPro）原样保留。
    function canonicalBrand(value) {
        const s = str(value);
        if (!s) return '';
        const up = s.toUpperCase();
        for (const entry of BRANDS) {
            if (entry.brand.toUpperCase() === up) return entry.brand;
            for (const w of entry.words) {
                if (String(w).toUpperCase() === up) return entry.brand;
            }
        }
        return s;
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

    // 别名：去空、去重、最多 16 条。EXIF 里索尼写 ILCE-6400、机型名却是 SONY A6400，
    // 没有这层映射就永远匹配不上。
    // 上限从 8 提到 16：尼康 Z6II 的 NIKON Z6_2 曾因排在第 10 位被静默丢掉，
    // 导致 EXIF 匹配不上又不报任何错。16 能容纳一机型的常见写法全集。
    function normalizeAliases(value) {
        if (!Array.isArray(value)) return [];
        const seen = new Set();
        const out = [];
        for (const v of value) {
            const s = str(v);
            if (!s || seen.has(s)) continue;
            seen.add(s);
            out.push(s);
            if (out.length >= 16) break;
        }
        return out;
    }

    // 名字为空时的兜底。只在「显式字段」这条路上用得到（列表标题取 name，取不到才用它）。
    const FALLBACK_NAME = '我的机型';

    // 改名前后的元数据交接：brand / model / category 里，只有「手写的」才保留，
    // 「按旧名字推断出来的」必须让新名字重算。
    //
    // 为什么需要：normalizeDevice 的优先级是「显式字段 > 按名字推断」，这对内置机型是对的
    // （它们的 model 是手写的 A6400 / ILCE-7M4 这种）。但机型名是可以改的，而早先保存时名字
    // 允许为空、静默落成「我的机型」——一旦写进 JSON，model 就被钉死在「我的机型」上。
    // 之后用户在「重框屏幕」里改成真名：templateName 变了，model 还是「我的机型」；
    // 列表里的标题取的是 model（`d.model || d.name`），于是卡片标题写着 CANON R6 II、
    // 左边列表却仍是「我的机型」——用户看到的就是「我的命名没生效」。
    //
    // 判据：与「旧名字的推断结果」完全一致 = 派生值，删掉让新名字重算；不一致 = 手写的，原样保留。
    // 名字没变时重算结果相同，所以这条规则对既有内置机型是零影响（tools/test-device-meta.js 有校验）。
    // 另外「我的机型」「其他」这两个值本身就等于「没填」，一律按派生处理，否则一旦写进去就再也改不掉。
    function mergeDeviceMeta(base, name, id) {
        const b = base && typeof base === 'object' ? base : {};
        const key = str(id);
        const oldName = str(b.templateName) || key;
        const nextName = str(name) || oldName;
        const meta = inferDeviceMeta(oldName, key);
        const cat = inferCategory(oldName, key);
        const derived = (v, inferred) => {
            const s = str(v);
            return !s || s === inferred || s === FALLBACK_NAME || s === '其他';
        };
        const out = Object.assign({}, b, { templateName: nextName });
        if (derived(b.brand, meta.brand)) delete out.brand;
        if (derived(b.model, meta.model)) delete out.model;
        if (derived(b.category, cat)) delete out.category;
        return out;
    }

    // 机型元数据的唯一入口。raw 是 JSON 模板原文；id 通常是文件名（去掉 .json）。
    // 优先级：模板显式字段 > 名字推断。group 缺省用 id，同组多配色合并成一张卡。
    function normalizeDevice(raw, id, opts) {
        const t = raw && typeof raw === 'object' ? raw : {};
        const key = str(id);
        const name = str(t.templateName) || key;
        const meta = inferDeviceMeta(name, key);
        // 「我的机型」不是型号，是「保存时名字空着」的兜底。它一旦写进 JSON，就会因为
        // 「显式字段优先」把真型号永久盖住（列表标题取的正是 model），所以这里当成没填：
        // 老条目不用等用户手动重命名，读到就能恢复成按名字推断的型号。
        const declaredModel = str(t.model);
        return {
            id: key,
            name,
            brand: canonicalBrand(str(t.brand) || meta.brand),
            model: declaredModel && declaredModel !== FALLBACK_NAME ? declaredModel : meta.model,
            category: str(t.category) || inferCategory(name, key),
            color: str(t.color),
            group: str(t.group) || key,
            // 机身组：后背长得一模一样的几个型号（尼康 D7000/D7100/D7200）共用一个 body 键，
            // 共享同一份底图与屏幕几何。型号仍各自独立，EXIF 认哪台就是哪台。
            // 缺省等于 id，表示「这台外观独一无二」。
            body: str(t.body) || key,
            aliases: normalizeAliases(t.aliases),
            // 天生该竖着的机型（遥控器 / 手机 / Osmo Pocket 等）：不随照片横竖转向。
            // 默认 false——绝大多数相机保持"竖图机身竖、横图机身横"的现有行为。
            preferNativeOrientation: t.preferNativeOrientation === true || /^true$/i.test(str(t.preferNativeOrientation)),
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

    // ── 机型卡「背景模糊」滑块 ──
    // 上下拼 / 左右拼的背景照片层原本写死 blur:0.02 / 0.08 / 0.07（画布高比例）。
    // UI 0-100 = 预设模糊强度的百分比：100 = 原样（倍率 1，最糊，默认），0 = 完全清晰，
    // 50 = 半倍糊。旧版（≤0.1.36）把 50 当终点（倍率 = min(v,50)/50），那个观感就是现在
    // 的 100，所以模板字段 deviceBgBlur 需要按 min(v,50)*2 换算一次，并写入
    // deviceBgBlurV=2 标记，避免旧的 50（原样）被新刻度误读成半倍糊。
    const DEVICE_BG_BLUR_DEFAULT = 100;
    const DEVICE_BG_BLUR_VERSION = 2;
    function deviceBgBlurClamp(v) {
        const n = Number(v);
        if (v == null || v === '' || !isFinite(n)) return DEVICE_BG_BLUR_DEFAULT;
        return Math.max(0, Math.min(100, n));
    }
    // 旧刻度 → 新刻度。幂等：带标记的模板原样返回 false，不会再翻倍。
    function migrateDeviceBgBlur(t) {
        if (!t || typeof t !== 'object' || t.deviceBgBlurV === DEVICE_BG_BLUR_VERSION) return false;
        const raw = t.deviceBgBlur;
        const n = Number(raw);
        t.deviceBgBlurV = DEVICE_BG_BLUR_VERSION;
        if (raw == null || raw === '' || !isFinite(n)) {
            delete t.deviceBgBlur;
            return true;
        }
        // 旧版 50 以上都被封顶在原样，统一折算成新版 100。
        t.deviceBgBlur = Math.round(Math.max(0, Math.min(50, n)) * 2);
        return true;
    }
    function deviceBgBlurOf(t) {
        if (t && typeof t === 'object') migrateDeviceBgBlur(t);
        return deviceBgBlurClamp(t && t.deviceBgBlur);
    }
    function deviceBgBlurScale(t) { return deviceBgBlurOf(t) / 100; }
    // 写新值：先迁移掉旧字段（打标记），再按新刻度写入模板。
    function setDeviceBgBlur(t, v) {
        if (!t || typeof t !== 'object') return DEVICE_BG_BLUR_DEFAULT;
        migrateDeviceBgBlur(t);
        const n = deviceBgBlurClamp(v);
        if (v == null || v === '' || !isFinite(Number(v))) delete t.deviceBgBlur;
        else t.deviceBgBlur = n;
        return n;
    }

    // ── 机型卡「背景亮度」滑块 ──
    // 只作用于 role:'bg' 的虚化底片（含经典版整张虚化底），不影响屏幕里的主照片。
    // 0-200%：100 = 原样（默认），0 = 全黑，200 = 两倍亮。缺省字段保持 100，旧工程不变。
    const DEVICE_BG_BRIGHT_DEFAULT = 100;
    function deviceBgBrightClamp(v) {
        const n = Number(v);
        if (v == null || v === '' || !isFinite(n)) return DEVICE_BG_BRIGHT_DEFAULT;
        return Math.max(0, Math.min(200, n));
    }
    function deviceBgBrightOf(t) {
        return deviceBgBrightClamp(t && t.deviceBgBright);
    }
    function deviceBgBrightScale(t) { return deviceBgBrightOf(t) / 100; }
    function setDeviceBgBright(t, v) {
        if (!t || typeof t !== 'object') return DEVICE_BG_BRIGHT_DEFAULT;
        const n = deviceBgBrightClamp(v);
        if (v == null || v === '' || !isFinite(Number(v))) delete t.deviceBgBright;
        else t.deviceBgBright = n;
        return n;
    }

    return {
        inferDeviceMeta, cleanName, findBrand, guessBrand, canonicalBrand, tidyModel,
        inferCategory, normalizeAliases, normalizeDevice, mergeDeviceMeta,
        matchDeviceByExif, BRANDS, MODEL_HINTS, CATEGORIES, CATEGORY_HINTS, FALLBACK_NAME,
        DEVICE_BG_BLUR_DEFAULT, DEVICE_BG_BLUR_VERSION, DEVICE_BG_BRIGHT_DEFAULT,
        migrateDeviceBgBlur, deviceBgBlurOf, deviceBgBlurScale, setDeviceBgBlur,
        deviceBgBrightOf, deviceBgBrightScale, setDeviceBgBright
    };
});
