// 机型卡片的版式编译器：经典模板 → 上下拼 / 上下拼·左机右文 / 左右拼。
//
// 为什么住在 shared：左右拼和上下拼现在允许用户挑「文案行」（品牌 / 型号 / 镜头 / 曝光 / 日期），
// 少一行就要机身往下让、整块重新居中——那是几何，不是删两层就行。主进程读库时按默认行编译一份，
// 渲染层在面板上勾选时用同一个纯函数重编译，两边的坐标规则只有这一份，不会各算各的。
//
// 坐标系都是相对画布的 0..1 分数；canvasAspect(ratio) 返回画布的高/宽：4:5 是 1.25、4:3 是 0.75、2:3 是 1.5。
'use strict';
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.QfsDeviceLayouts = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
    'use strict';

    const STACK_RATIO = '4:5';
    const STACK_ASPECT = 1.25;
    // 上下拼的「上半背景」与「下半前景」是同一张照片，两处都走 cover 铺满：
    // 槽位几何相同（x0、w1、h0.5、只差 y），同一张照片在两处必然同一取景、同一缩放，
    // 且四边贴满不留白（auto 在 8:5 横条里对 3:2 横图会判 contain，两侧露米色纸边）。
    // 基准值保留导出，兼容旧工程读取。
    const STACK_BASIS = [8, 5];
    // 左右拼：4:3 画布（宽 4 高 3，左右各占一半 → 左右两栏都是 2:3 竖幅）。
    // SIDE_ASPECT 与 canvasAspect 同口径 = 画布高/宽 = 0.75，用来把素材像素比例换算成画布分数。
    const SIDE_RATIO = '4:3';
    const SIDE_ASPECT = 0.75;

    // 上下拼的文案分两簇：品牌 / 型号是「抬头」，摆在机身上方；镜头 / 曝光 / 日期是落款，
    // 留在机身下方。两块各自按自己的行距收紧，中间夹着机身。
    // （抬头是这台机器的名字，先读名字再看机身，比名字压在机身与照片之间顺眼得多。）
    const HEAD_ROWS = ['brand', 'model'];
    function splitHeadTail(keys) {
        const list = Array.isArray(keys) ? keys : [];
        return {
            head: list.filter((k) => HEAD_ROWS.indexOf(k) >= 0),
            tail: list.filter((k) => HEAD_ROWS.indexOf(k) < 0)
        };
    }

    // 上下两区各占一半：分割线在正中，两块看起来一样大。
    // 机身在上半页里先按「能放下的最大尺寸」算——满宽试，高度放不下再回退，
    // 这样宽机（A6400 这类 1.58:1）和方机（S5M2 这类 1.33:1）走的是同一套算法。
    const SPLIT = 0.5;
    const TOP_PAD = 0.02;     // 上半页上下各留的呼吸
    const TOP_MAX_H = SPLIT - TOP_PAD * 2;   // 没有文案行时，机身可用满这半页
    const TOP_MAX_W = 0.94;   // 左右各留 3%

    // 满尺寸的机身会把上半页压得没有呼吸，跟下半页的照片抢视觉重量。
    // 按面积的 0.7 倍边长缩（≈面积减半）落在「看得清细节、又不压半页」的位置。
    const BODY_SCALE = 0.7;
    // 带文案行时，机身的可用高度已经被文案让出来了，再按 0.7 收就太小；只收一档。
    const BODY_SCALE_ROWS = 0.92;
    // 上区机身与文案之间的间距
    const SPLIT_GAP = 0.03;

    const num = (v, d) => {
        // Number(null) 是 0、Number(undefined) 是 NaN：缺值必须落到默认，
        // 否则「标题层没有 size 字段」会被当成 0 号字（GO 3S 那种标题带 bind 的机型就踩过）。
        if (v == null || v === '') return d;
        const n = Number(v);
        return isFinite(n) ? n : d;
    };
    const r4 = (v) => Math.round(v * 10000) / 10000;

    function canvasAspect(ratio) {
        const m = String(ratio || '').match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/);
        if (!m) return 1.5;
        const w = Number(m[1]);
        const h = Number(m[2]);
        if (!(w > 0) || !(h > 0)) return 1.5;
        return h / w;
    }

    /* ══ 经典卡机身框：素材接近正方形时别把机身撑到压标题/参数 ══
     *
     * 经典卡（2:3 单张）机身层按固定占宽算高：ih = iw / assetAspect。素材越方（aspect→1），
     * 机身越高。常规排版标题线在 .228、参数行在 .783，机身一旦高过 ~.52 就上下顶穿。
     * 上下拼 / 左右拼早有 bodyMaxH 保护，经典卡没有——1DX（2434×2534）就踩了这个坑。
     *
     * 关键：超限时必须**等比缩小宽和高**（不能只压高度），否则机身宽高比变了，素材里
     * 挖好的屏幕洞与 photo 槽就错位。返回的 w 是缩小后的占宽，调用方用它重算槽位。
     *
     * 异形机（Luna / GO 3S / Pocket 4）参数行下移到 .85~.93、机身本来就撑满中段，
     * 属于配套设计：调用方传更宽的 topLimit/bottomLimit，或直接不调用本函数。
     */
    const CLASSIC_TOP_LINE = 0.228;  // 常规经典卡标题分隔线
    const CLASSIC_SPEC_Y = 0.783;    // 常规经典卡参数行
    function classicBodyFrame(assetAspect, opts) {
        const o = opts || {};
        const iw0 = num(o.width, 0.8);
        const topLimit = num(o.topLimit, CLASSIC_TOP_LINE + 0.012);
        const bottomLimit = num(o.bottomLimit, CLASSIC_SPEC_Y - 0.016);
        const centerY = num(o.centerY, 0.494);
        const centerX = num(o.centerX, 0.5);
        const aspect = num(assetAspect, 1.5) > 0 ? num(assetAspect, 1.5) : 1.5;
        // 原公式（2:3 画布，像素高宽比 1.5）：ih = iw * (ah/aw) / 1.5 = iw / (assetAspect * 1.5)
        let ih = iw0 / (aspect * 1.5);
        let iw = iw0;
        // 上限围绕机身中心对称取：取中心到上下安全界较小的一边，两边都不顶穿
        const maxH = Math.max(0.05, 2 * Math.min(centerY - topLimit, bottomLimit - centerY));
        if (ih > maxH) {
            const k = maxH / ih;          // 等比缩：宽高一起收，保住洞与槽的对应关系
            ih = maxH;
            iw = r4(iw0 * k);
        }
        const iy = r4(centerY - ih / 2);
        return { x: r4(centerX - iw / 2), y: iy, w: iw, h: r4(ih) };
    }

    /* ══ 文案行：品牌 / 型号 / 镜头 / 曝光 / 日期 ══
     *
     * 五种行都能单独关。全开时的累计偏移与参考版式逐值一致（下面这张表就是那套节奏），
     * 关掉中间某几行时按「跨过去的那几行里最宽的一段间距」收紧，整块高度跟着变，
     * 机身再按新高度重新居中——不会留下一块挖空的行。
     */
    const ROW_KEYS = ['brand', 'model', 'lens', 'spec', 'date'];
    // 从文案块顶到每行基线的累计偏移（旧版左右拼的节奏，全开时原样沿用）
    const ROW_DY = { brand: 0.006, model: 0.049, lens: 0.088, spec: 0.122, date: 0.156 };
    // 每行到下一行的间距（1:1 画布口径）。全开时累加正好等于上面的表。
    const ROW_DELTA = { brand: 0.043, model: 0.039, lens: 0.034, spec: 0.034 };
    const ROW_TAIL = 0.032;

    // 各版式的默认行：上下拼的「居中」版原本一行文案都没有，默认保持原样；
    // 左机右文与左右拼本来就带五段文案，默认全开。
    const DEFAULT_ROWS = {
        'stack:split': [],
        'stack:aside': ROW_KEYS.slice(),
        side: ROW_KEYS.slice()
    };

    // 把用户的选择归一成有序的 key 数组；不传就按版式默认。
    function rowKeysFor(want, fallback) {
        if (want == null) return (fallback || []).slice();
        let src;
        if (Array.isArray(want)) src = want;
        else if (typeof want === 'object') src = ROW_KEYS.filter((k) => !!want[k]);
        else src = [];
        return ROW_KEYS.filter((k) => src.indexOf(k) >= 0);
    }

    // 面板/存档用的布尔表：任何输入都能落成 { brand:true, model:false, ... }
    function normalizeRows(input, fallback) {
        const keys = rowKeysFor(input, fallback);
        const out = {};
        for (const k of ROW_KEYS) out[k] = keys.indexOf(k) >= 0;
        return out;
    }

    // 判断「这组行 == 那组行」：套用时用来跳过重复套版
    function rowsSignature(rows) {
        return rowKeysFor(rows, []).join(',');
    }

    // 行间距：跨过 n 段就取其中最大的一段，避免把两段字号差异硬压成一行
    function gapBetween(a, b) {
        const ia = ROW_KEYS.indexOf(a);
        const ib = ROW_KEYS.indexOf(b);
        if (ia < 0 || ib <= ia) return 0;
        let g = 0;
        for (let i = ia; i < ib; i++) g = Math.max(g, num(ROW_DELTA[ROW_KEYS[i]], 0));
        return g;
    }

    // 启用行 → 每行相对文案块顶的偏移。全开时与 ROW_DY 完全一致。
    function rowOffsets(keys) {
        const out = {};
        let y = ROW_DY.brand;
        let prev = null;
        for (const k of keys) {
            if (prev) y += gapBetween(prev, k);
            out[k] = r4(y);
            prev = k;
        }
        return out;
    }

    // 最后一行（收尾要多留一点，字号越大留得越多）
    function lastRow(keys) {
        return keys.length ? keys[keys.length - 1] : '';
    }

    // 首行字顶高出自己基线的距离（引擎按字号 0.95 预留 ascender）。
    // 品牌换成大字之后，抬头块要把这一截算进去，否则会顶出画布/压到分隔线。
    function rowOver(defs, key, firstOffset) {
        const d = defs && defs[key];
        return Math.max(0, num(d && d.size, 0) * 0.95 - num(firstOffset, 0));
    }

    // 一块文案的净高：首行到末行基线的跨度 + 末行的下沉量。
    // 抬头收在「型号」上，字号大、下沉就按字号算；落款仍用旧版的 ROW_TAIL，老卡片的节奏不动。
    function rowsSpan(keys, offsets, defs, pad) {
        if (!keys.length) return 0;
        const first = num(offsets[keys[0]], 0);
        const last = num(offsets[lastRow(keys)], 0);
        const d = defs && defs[lastRow(keys)];
        const tail = pad != null ? pad : Math.max(0.012, num(d && d.tailSize, 0.012) * 0.45);
        const over = pad != null ? 0 : rowOver(defs, keys[0], first);
        return r4(over + last - first + tail);
    }

    /* ══ 左右拼（side）：4:3 画布，左右各取一半（左半卡片、右半整张照片） ══
     *
     * 和上下拼同源：机身缩进一栏、屏幕洞按经典模板的几何等比搬过去。
     * 真正的区别是左半没有「纸」——那是同一张照片糊开 + 一层暗罩当底，
     * 所以卡片文字必须换成浅色，字号节奏也重排成「品牌 / 型号 / 镜头 / 曝光 / 日期」五段。
     *
     * 这一版把机身逆时针放倒 90°（像平放在桌面上拍的实物），屏幕跟着倒：
     * 引擎的 image / photo 层因此支持 rotate，绘制时绕矩形中心转，图片仍铺满自己的框。
     */
    const SIDE_PANEL = 0.5;            // 左栏占画布宽的一半
    const SIDE_CX = SIDE_PANEL / 2;    // 卡片这一栏的水平中心
    const SIDE_MAX_W = 0.44;
    const SIDE_MAX_H = 0.40;
    const SIDE_GAP = 0.045;            // 机身与文案之间的间距
    const SIDE_ROT = -90;              // 逆时针 90°（canvas 口径：负角度 = 逆时针）
    // 大疆（DJI / OSMO）、影石（Insta360）这类运动相机 / 口袋云台不参与「放倒」：
    // 它们本来就有竖持的机身，逆时针转 90° 反而把屏幕和造型拧歪了，保持正立。
    const SIDE_UPRIGHT_BRANDS = ['DJI', '大疆', 'OSMO', 'INSTA360', '影石', 'GOPRO'];
    function sideKeepsUpright(base, info) {
        const raw = [
            info && info.brand, info && info.name, info && info.model,
            base && base.templateName
        ].filter(Boolean).join(' ');
        const s = compactBrand(raw);
        if (!s) return false;
        return SIDE_UPRIGHT_BRANDS.some((k) => s.indexOf(compactBrand(k)) >= 0);
    }
    // 底是照片糊开的，深浅不可控：文字统一用浅色，保证在最亮的模糊块上也读得清。
    const SIDE_INK = { brand: '#EFEADF', model: '#FFFFFF', lens: '#DCD6C8', spec: '#FFFFFF', date: '#CFC9BC' };
    const SIDE_PLACEHOLDER = { spec: 'f/4.5 · 1/160s · ISO 100', date: '2026.12' };

    /* ══ 名字的字体 ══
     *
     * 品牌模仿 Sony 官方标志那一路古典衬线：平直细衬线 + 粗细对比明显（Times New Roman，
     * 跨平台回落到 Liberation Serif / Nimbus Roman 这一组同度量衬线），给厂商名一点「铭牌感」；
     * 型号仍是系统等宽（SF Mono / Cascadia 这一类），比品牌小一号、更收敛；
     * 下面那几行参数仍是系统无衬线，字号更细，不抢机身。
     * 缺字体时兜到 serif，不会掉回无衬线。
     */
    const MONO = '"SF Mono", SFMono-Regular, ui-monospace, "Cascadia Mono", Menlo, Consolas, "Liberation Mono", monospace';
    const BRAND_FONT = '"Times New Roman", Times, "Liberation Serif", "Nimbus Roman", serif';
    // 哪几行用哪套字体（品牌 / 型号）；参数行留给无衬线。
    const ROW_FONT = { brand: BRAND_FONT, model: MONO };
    const rowFont = (key) => ROW_FONT[key] || '';

    // 名字两行的字号台阶（相对经典模板标题字号）：品牌是主角，型号小一号排在它下面。
    // 顺序始终是 品牌 > 型号 > 参数行，三个版式共用同一份。
    const NAME_SCALE = { brand: 1.55, model: 1.0 };
    // 上一版（品牌小、型号大）的比例，只给老工程迁移时反推基准字号用。
    const LEGACY_NAME_SCALE = { brand: 0.74, model: 1.72 };

    /* ══ 品牌色：认厂商，自动上色 ══
     *
     * 卡片底是照片糊开的暗底，所以每个厂商色都取它标识色往亮里提的那一档，
     * 保证在最亮的模糊块上也读得清。认不出厂商就回到原来的米白。
     */
    const BRAND_INK_TABLE = [
        ['CANON', '#FF5A4E'], ['佳能', '#FF5A4E'],
        ['NIKON', '#FFD84A'], ['尼康', '#FFD84A'],
        ['SONY', '#FF9B42'], ['索尼', '#FF9B42'],
        ['FUJIFILM', '#5EE08A'], ['FUJI', '#5EE08A'], ['富士', '#5EE08A'],
        ['PANASONIC', '#58A6FF'], ['LUMIX', '#58A6FF'], ['松下', '#58A6FF'],
        ['OM SYSTEM', '#4CC9F0'], ['OLYMPUS', '#4CC9F0'], ['奥林巴斯', '#4CC9F0'],
        ['HASSELBLAD', '#D6DEE8'], ['哈苏', '#D6DEE8'],
        ['LEICA', '#FF4136'], ['徕卡', '#FF4136'],
        ['INSTA360', '#FFB020'], ['影石', '#FFB020'],
        ['GOPRO', '#38BDF8'],
        ['DJI', '#7DD3FC'], ['大疆', '#7DD3FC'],
        ['XIAOMI', '#FF8A2A'], ['小米', '#FF8A2A'],
        ['APPLE', '#E5E7EB'], ['苹果', '#E5E7EB'],
        ['RICOH', '#A7F3D0'], ['理光', '#A7F3D0'],
        ['PENTAX', '#C4B5FD'],
        ['SIGMA', '#93C5FD'], ['适马', '#93C5FD']
    ];
    const compactBrand = (s) => String(s == null ? '' : s).toUpperCase().replace(/[\s\-_.·/]+/g, '');
    function brandInk(brand) {
        const s = compactBrand(brand);
        if (!s) return SIDE_INK.brand;
        for (let i = 0; i < BRAND_INK_TABLE.length; i++) {
            const key = compactBrand(BRAND_INK_TABLE[i][0]);
            if (key && s.indexOf(key) >= 0) return BRAND_INK_TABLE[i][1];
        }
        return SIDE_INK.brand;
    }

    // 拆成「品牌 / 型号」两行（参考版式的做法）。info 是 normalizeDevice 的产物；
    // 没有 info 或和标题对不上时，按标题里的空格硬拆第一段。
    function splitBrandModel(label, info) {
        const name = String(label || '').replace(/^机型卡片\s*·\s*/, '').trim();
        let brand = String((info && info.brand) || '').trim();
        let model = String((info && info.model) || '').trim();
        if (brand && model) return { brand, model };
        if (brand && name.toUpperCase().indexOf(brand.toUpperCase()) === 0) {
            const rest = name.slice(brand.length).trim();
            if (rest) return { brand, model: rest };
        }
        const m = name.match(/^(\S+)\s+(.+)$/);
        if (m) return { brand: m[1], model: m[2].trim() };
        return { brand: '', model: name };
    }

    // 从经典模板推五行文案的字号/字重/颜色/绑定。三个版式共用一份，少一行也不会长歪。
    function rowDefs(layers, base, info) {
        const texts = (Array.isArray(layers) ? layers : []).filter((l) => l && l.type === 'text');
        const title = texts.find((l) => !l.bind) || null;
        const spec0 = texts.find((l) => l.bind === 'exif.spec') || null;
        const date0 = texts.find((l) => l.bind === 'exif.date') || null;
        const baseSize = num(title && title.size, 0.019);
        const specSize = num(spec0 && spec0.size, 0.014);
        const dateSize = num(date0 && date0.size, 0.012);
        const { brand, model } = splitBrandModel((title && title.text) || (base && base.templateName) || '', info);
        return {
            // 品牌：Courier New 打头，比型号大一号；颜色跟着厂商走
            brand: {
                text: brand, size: baseSize * NAME_SCALE.brand, tailSize: baseSize * NAME_SCALE.brand,
                weight: 700, color: brandInk(brand || (info && info.brand)), ls: 0.04, font: BRAND_FONT
            },
            // 型号层带 bind：重框改名时按 bind 找标题，不再靠「y ≤ 0.22」猜（这版式标题在机身下方）。
            model: {
                text: model, size: baseSize * NAME_SCALE.model, tailSize: baseSize * NAME_SCALE.model,
                weight: 600, color: SIDE_INK.model, ls: 0.02, bind: 'device.name', font: MONO
            },
            lens: { text: '', size: specSize * 1.02, tailSize: specSize * 1.02, weight: 400, color: SIDE_INK.lens, ls: 0.02, bind: 'exif.lens' },
            spec: {
                text: '', size: specSize * 1.2, tailSize: specSize * 1.2, weight: 600, color: SIDE_INK.spec, ls: 0.02, focal: 1,
                bind: 'exif.spec', placeholder: String((spec0 && spec0.placeholder) || SIDE_PLACEHOLDER.spec)
            },
            date: {
                text: '', size: dateSize * 1.15, tailSize: dateSize, weight: 400, color: SIDE_INK.date, ls: 0.06,
                bind: 'exif.date', place: String((date0 && date0.place) || ''),
                // ym = 用户手填的日期（覆盖照片 EXIF 的年月）。留空就继续跟随照片。
                ym: String((date0 && date0.ym) || ''),
                placeholder: String((date0 && date0.placeholder) || SIDE_PLACEHOLDER.date)
            }
        };
    }

    // 按顺序把启用的行摆成图层；没拆出品牌时位置留着、不画空字。
    function placeRows(defs, keys, offsets, box) {
        const out = [];
        for (const k of keys) {
            const d = defs[k];
            if (!d) continue;
            if (k === 'brand' && !d.text) continue;
            const l = {
                type: 'text', x: r4(box.x), y: r4(box.top + num(offsets[k], 0)),
                text: d.text, size: r4(d.size), color: d.color, align: 'center',
                weight: d.weight, letterSpacing: d.ls, maxW: box.maxW, maxLines: 1, row: k
            };
            if (d.bind) l.bind = d.bind;
            if (d.focal) l.focal = 1;
            // 字体写在图层上（引擎只认图层里的 font），行级字体表兜一层，少一行也不会忘
            const f = d.font || rowFont(k);
            if (f) l.font = f;
            if (d.placeholder != null) l.placeholder = d.placeholder;
            if (d.place != null) l.place = d.place;
            if (d.ym) l.ym = d.ym;
            out.push(l);
        }
        return out;
    }

    // 经典模板 → 4:5 上下拼模板（stackStyle:'split'）。
    // opts.rows 可以挑文案行：不传就是「什么都不加」，与旧版的纯图卡逐像素一致。
    function buildStackTemplate(base, size, info, opts) {
        const layers = base && Array.isArray(base.layers) ? base.layers : [];
        const img = layers.find((l) => l && l.type === 'image');
        const photos = layers.filter((l) => l && l.type === 'photo');
        const screen = photos.find((l) => String(l.role || '').toLowerCase() !== 'bg') || photos[0];
        if (!img || !screen) return null;

        const imgX = num(img.x, 0);
        const imgY = num(img.y, 0);
        const imgW = num(img.w, 0);
        const imgH = num(img.h, 0);
        if (!(imgW > 0) || !(imgH > 0)) return null;

        const bw = num(size && size.w, 0);
        const bh = num(size && size.h, 0);
        // 素材像素宽高比；没有原始尺寸时，用 image 图层在经典画布里的实际比例反推。
        const assetAspect = (bw > 0 && bh > 0)
            ? bh / bw
            : (imgH * canvasAspect(base.canvasRatio)) / imgW;

        const defs = rowDefs(layers, base, info);
        const keys = rowKeysFor(opts && opts.rows, DEFAULT_ROWS['stack:split']);
        // 抬头（品牌 / 型号）在机身上方，落款（镜头 / 曝光 / 日期）在机身下方。
        // 两块各自算高；一行都不要时两块都是 0，还是旧版那张纯图卡。
        const { head, tail } = splitHeadTail(keys);
        // 拆不出品牌时不画这一行，高度也别为它留空
        const headKeys = head.filter((k) => !(k === 'brand' && !String(defs.brand.text || '').trim()));
        const headOffsets = rowOffsets(headKeys);
        const tailOffsets = rowOffsets(tail);
        const headH = rowsSpan(headKeys, headOffsets, defs);
        const tailH = rowsSpan(tail, tailOffsets, defs, ROW_TAIL);
        const leadH = headKeys.length ? headH + SPLIT_GAP : 0;
        const footH = tail.length ? tailH + SPLIT_GAP : 0;
        const bodyMaxH = TOP_MAX_H - leadH - footH;

        // 上区占一半；机身按满宽试，放不下就压到可用高度再回推宽度，
        // 最后整体收一档，免得机身压满上半页（带文案行时可用高度已经让出来了，只微收）。
        let iw = TOP_MAX_W;
        let ih = (iw * assetAspect) / STACK_ASPECT;
        if (ih > bodyMaxH) {
            ih = bodyMaxH;
            iw = (ih * STACK_ASPECT) / assetAspect;
        }
        const bs = keys.length ? BODY_SCALE_ROWS : BODY_SCALE;
        iw *= bs;
        ih *= bs;
        const blockH = leadH + ih + footH;
        const ix = 0.5 - iw / 2;
        const blockTop = SPLIT / 2 - blockH / 2;
        const headTop = blockTop;
        const iy = blockTop + leadH;
        const tailTop = iy + ih + SPLIT_GAP;

        // 经典屏幕槽是相对整张画布的；先换成相对机身图的分数，再贴到缩小后的上区机身里。
        const mapX = (v) => ix + ((num(v, 0) - imgX) / imgW) * iw;
        const mapY = (v) => iy + ((num(v, 0) - imgY) / imgH) * ih;
        const mapW = (v) => (num(v, 0) / imgW) * iw;
        const mapH = (v) => (num(v, 0) / imgH) * ih;

        const upper = Object.assign({}, screen, {
            x: r4(mapX(screen.x)),
            y: r4(mapY(screen.y)),
            w: r4(mapW(screen.w)),
            h: r4(mapH(screen.h)),
            // 屏幕洞按智能适配：横图铺满、竖图/旋转后的竖图完整显示不再裁成一条；
            // lcd 让 contain 露出的空位是真实 LCD 熄屏黑底，不是画布底色。
            fit: 'smart', lcd: true
        });
        if (screen.radius != null) {
            upper.radius = r4(Math.max(0, num(screen.radius, 0) * (iw / imgW)));
        }

        const name = String((base && base.templateName) || '机型')
            .replace(/^机型卡片\s*·\s*/, '')
            .replace(/\s*·\s*上下拼$/, '') + ' · 上下拼';

        const out = [
            // 背景底片：几何与下半前景完全相同（只差 y 所在半区），两处都 cover 铺满，
            // 同一张照片显示得一模一样（上半只是虚化+压暗），四边不露纸边。
            { type: 'photo', x: 0, y: 0, w: 1, h: SPLIT, fit: 'cover', zoom: 1, blur: 0.02, role: 'bg' },
            { type: 'rect', x: 0, y: 0, w: 1, h: SPLIT, fill: '#000000', fillOpacity: 0.32 },
            // 机身缩到上区，image 的 src 沿用经典模板里已经解析好的地址。
            Object.assign({}, img, {
                x: r4(ix), y: r4(iy), w: r4(iw), h: r4(ih)
            }),
            upper
        ];
        // 文案分两块：抬头压在机身上方，落款贴在机身下方，都不进下区照片。
        if (headKeys.length) {
            // headH 已经含首行字顶的余量，绘制起点跟着往下让这么多，字顶正好贴块顶
            out.push.apply(out, placeRows(defs, headKeys, headOffsets, {
                x: 0.5, top: headTop + rowOver(defs, headKeys[0], headOffsets[headKeys[0]]), maxW: 0.8
            }));
        }
        if (tail.length) {
            out.push.apply(out, placeRows(defs, tail, tailOffsets, {
                x: 0.5, top: tailTop, maxW: 0.8
            }));
        }
        // 下区：同一张照片，与上半背景同槽位几何、同 cover 铺满，不露纸边。
        out.push({ type: 'rect', x: 0, y: SPLIT, w: 1, h: r4(1 - SPLIT), fill: '#F7F4EC' });
        out.push({ type: 'photo', x: 0, y: SPLIT, w: 1, h: r4(1 - SPLIT), fit: 'cover' });

        return {
            templateName: name,
            templateTag: '机型',
            canvasRatio: STACK_RATIO,
            variant: 'stack',
            // 上下拼内部还有两种排版：split = 机身上、照片下（默认）；aside = 机身在左、文案在右。
            // 记在模板上，面板刷新时不用猜「这张卡现在是哪一种」。
            stackStyle: 'split',
            rows: keys,
            layers: out
        };
    }

    /* ══ 上下拼 · 左机右文（stackStyle:'aside'）══
     *
     * 和默认上下拼同一张画布（4:5、下区整张照片），只把上半页重新排：
     * 机身在左、文案在右，中间一条竖线。所以它是「上下拼里的一个排版开关」，
     * 不是第四种版式——variant 仍然是 stack，区别只记在 stackStyle 上。
     */
    const ASIDE_BODY_X = 0.05;      // 机身左边缘
    const ASIDE_BODY_W = 0.44;      // 机身满宽试；太高再按上限回推
    const ASIDE_BODY_MAX_H = 0.40;  // 上半页 0.5，上下各留 5% 呼吸
    const ASIDE_TEXT_X = 0.745;     // 文案列中心（机身右边缘 0.49 之外）
    const ASIDE_TEXT_W = 0.40;
    const ASIDE_RULE_X = 0.545;     // 机身与文案之间的竖分隔线

    function buildStackAsideTemplate(base, size, info, opts) {
        const layers = base && Array.isArray(base.layers) ? base.layers : [];
        const img = layers.find((l) => l && l.type === 'image');
        const photos = layers.filter((l) => l && l.type === 'photo');
        const screen = photos.find((l) => String(l.role || '').toLowerCase() !== 'bg') || photos[0];
        if (!img || !screen) return null;

        const imgX = num(img.x, 0);
        const imgY = num(img.y, 0);
        const imgW = num(img.w, 0);
        const imgH = num(img.h, 0);
        if (!(imgW > 0) || !(imgH > 0)) return null;

        const bw = num(size && size.w, 0);
        const bh = num(size && size.h, 0);
        // 「高/宽」口径跟着画布走：4:5 画布的分数比要除以 1.25 才是像素比。
        const assetAspect = (bw > 0 && bh > 0)
            ? bh / bw
            : (imgH * canvasAspect(base.canvasRatio)) / imgW / STACK_ASPECT;

        let iw = ASIDE_BODY_W;
        let ih = (iw * assetAspect) / STACK_ASPECT;
        if (ih > ASIDE_BODY_MAX_H) {
            ih = ASIDE_BODY_MAX_H;
            iw = (ih * STACK_ASPECT) / assetAspect;
        }
        const ix = ASIDE_BODY_X;
        const iy = SPLIT / 2 - ih / 2;

        const mapX = (v) => ix + ((num(v, 0) - imgX) / imgW) * iw;
        const mapY = (v) => iy + ((num(v, 0) - imgY) / imgH) * ih;
        const mapW = (v) => (num(v, 0) / imgW) * iw;
        const mapH = (v) => (num(v, 0) / imgH) * ih;
        const hole = Object.assign({}, screen, {
            x: r4(mapX(screen.x)), y: r4(mapY(screen.y)),
            w: r4(mapW(screen.w)), h: r4(mapH(screen.h)), fit: 'smart', lcd: true
        });
        if (screen.radius != null) hole.radius = r4(Math.max(0, num(screen.radius, 0) * (iw / imgW)));

        const defs = rowDefs(layers, base, info);
        const keys = rowKeysFor(opts && opts.rows, DEFAULT_ROWS['stack:aside']);
        const offsets = rowOffsets(keys);
        const first = keys.length ? offsets[keys[0]] : 0;
        // 文案块高按「首行到末行的收尾」算：整块在 0.5 的上半页里垂直居中，
        // 机身也是居中的，两列看起来才是一条基线。
        const tail = keys.length
            ? num(defs[lastRow(keys)] && defs[lastRow(keys)].tailSize, 0.012) * 1.4
            : 0;
        const over = keys.length ? rowOver(defs, keys[0], first) : 0;
        const blockH = keys.length ? r4(offsets[lastRow(keys)] - first + tail) : 0;
        // 视觉块的顶在首行字顶（比基线高 over），按它居中才上下等距
        const tY = SPLIT / 2 - (blockH + over) / 2 - first + over;

        const out = [
            // 背景：几何与下半前景完全相同（只差 y 所在半区），两处都 cover 铺满
            { type: 'photo', x: 0, y: 0, w: 1, h: SPLIT, fit: 'cover', zoom: 1, blur: 0.02, role: 'bg' },
            { type: 'rect', x: 0, y: 0, w: 1, h: SPLIT, fill: '#000000', fillOpacity: 0.34 },
            Object.assign({}, img, { x: r4(ix), y: r4(iy), w: r4(iw), h: r4(ih) }),
            hole
        ];

        // 竖分隔线：高度跟着文案块的顶底，不写死坐标
        if (keys.length) {
            out.push({
                type: 'line', x1: ASIDE_RULE_X, x2: ASIDE_RULE_X,
                // 竖线顶头比首行基线高出品牌字高 + 呼吸，大字号抬头不会戳出线外
                y1: r4(tY + offsets[keys[0]] - num(defs.brand.size, 0.029) * 0.95 - 0.010),
                y2: r4(tY + offsets[keys[keys.length - 1]] + 0.014),
                color: '#6E6A60', width: 2
            });
            out.push.apply(out, placeRows(defs, keys, offsets, {
                x: ASIDE_TEXT_X, top: tY, maxW: ASIDE_TEXT_W
            }));
        }
        // 下区：同一张照片，与上半背景同槽位几何、同 cover 铺满
        out.push({ type: 'rect', x: 0, y: SPLIT, w: 1, h: r4(1 - SPLIT), fill: '#F7F4EC' });
        out.push({ type: 'photo', x: 0, y: SPLIT, w: 1, h: r4(1 - SPLIT), fit: 'cover' });

        const plainName = String((base && base.templateName) || '机型')
            .replace(/^机型卡片\s*·\s*/, '')
            .replace(/\s*·\s*(上下拼|左右拼)$/, '');
        return {
            templateName: plainName + ' · 上下拼',
            templateTag: '机型',
            canvasRatio: STACK_RATIO,
            variant: 'stack',
            stackStyle: 'aside',
            rows: keys,
            layers: out
        };
    }

    // 经典模板 → 4:3 左右拼模板（左右各半）：机身逆时针放倒 90°，屏幕与照片一起跟着倒。
    // base: { templateName, canvasRatio, layers }；size: { w, h }；info: normalizeDevice 结果
    function buildSideTemplate(base, size, info, opts) {
        const layers = base && Array.isArray(base.layers) ? base.layers : [];
        const img = layers.find((l) => l && l.type === 'image');
        const photos = layers.filter((l) => l && l.type === 'photo');
        const screen = photos.find((l) => String(l.role || '').toLowerCase() !== 'bg') || photos[0];
        if (!img || !screen) return null;

        const imgX = num(img.x, 0);
        const imgY = num(img.y, 0);
        const imgW = num(img.w, 0);
        const imgH = num(img.h, 0);
        if (!(imgW > 0) || !(imgH > 0)) return null;

        const bw = num(size && size.w, 0);
        const bh = num(size && size.h, 0);
        // 素材「高/宽」（像素比例）；没有素材尺寸时从经典模板的 image 框反推像素比。
        const assetAspect = (bw > 0 && bh > 0)
            ? bh / bw
            : (imgH * canvasAspect(base.canvasRatio)) / imgW;

        // 版式尺度口径：1:1 时代所有竖向常量（机身最大高、间距、文案行距与字号）都是
        // 「相对画布高 = 相对画布宽」。4:3 画布更扁（高只有宽的 0.75），同样观感要把这些
        // 竖向分数乘 VS = 1/SIDE_ASPECT，让元素相对画布宽度保持原来的体量，而不是整体缩水。
        const VS = 1 / SIDE_ASPECT;

        // 默认把机身逆时针放倒 90°：倒下来之后宽高互换，成为「高/宽 = 1/assetAspect」的竖块。
        // 大疆 / 影石这类相机保持正立（不放倒）：直接按素材原比例（高/宽 = assetAspect）摆。
        // 两种都先按半栏放，超高就压到 SIDE_MAX_H 再回推宽度（和上下拼同一套回退）。
        const upright = sideKeepsUpright(base, info);
        const boxAspect = upright ? assetAspect : (assetAspect > 0 ? 1 / assetAspect : 1);
        const maxH = SIDE_MAX_H * VS;
        let iw = SIDE_MAX_W;
        let ih = (iw * boxAspect) / SIDE_ASPECT;
        if (ih > maxH) {
            ih = maxH;
            iw = (ih * SIDE_ASPECT) / boxAspect;
        }

        const rawDefs = rowDefs(layers, base, info);
        const defs = {};
        Object.keys(rawDefs).forEach((k) => {
            const d = rawDefs[k];
            defs[k] = Object.assign({}, d, {
                size: r4(num(d.size, 0) * VS),
                tailSize: r4(num(d.tailSize, 0) * VS)
            });
        });
        const keys = rowKeysFor(opts && opts.rows, DEFAULT_ROWS.side);
        const rawOffsets = rowOffsets(keys);
        const offsets = {};
        keys.forEach((k) => { offsets[k] = r4(num(rawOffsets[k], 0) * VS); });
        const gap = SIDE_GAP * VS;
        const tail = ROW_TAIL * VS;
        const textH = keys.length ? r4(offsets[lastRow(keys)] + tail) : 0;
        // 首行（品牌）字顶高过基线 over；整块按「字顶到末行底」的视觉高度居中，机身到字顶保持 gap
        const over = keys.length ? rowOver(defs, keys[0], offsets[keys[0]]) : 0;
        // 整个内容块（机身 + 文案）垂直居中：和参考图一样，上下留白相等。
        const blockH = ih + (keys.length ? gap + over + textH : 0);
        const iy = Math.max(0.03, (1 - blockH) / 2);
        const ix = SIDE_CX - iw / 2;
        const tY = iy + ih + gap + over;

        // 机身层：放倒的要「先画正的、再整体转」——绘制框的宽高是显示框反过来的一对，
        // 绕中心转 90° 之后正好落回 (ix, iy, iw, ih)；正立的直接按 (ix, iy, iw, ih) 摆。
        // 非正方的画布（4:3 左右拼 = 高/宽 0.75）下，旋转前的分数宽高要按画布高宽比换算：
        // 像素宽 = 显示像素高、像素高 = 显示像素宽，否则倒下来的机身会被横向拉扁（旧 1:1 时系数为 1）。
        const rotW = r4(ih * SIDE_ASPECT);
        const rotH = r4(iw / SIDE_ASPECT);
        const body = upright
            ? Object.assign({}, img, { x: r4(ix), y: r4(iy), w: r4(iw), h: r4(ih) })
            : Object.assign({}, img, {
                x: r4(ix + iw / 2 - rotW / 2), y: r4(iy + ih / 2 - rotH / 2),
                w: rotW, h: rotH, rotate: SIDE_ROT
            });

        // 屏幕洞：先换成机身内的归一化坐标，再按「上→左、左→下」的逆时针映射搬过去：
        // 机身的 v（上到下）变成画面的 x（左到右），机身的 u（左到右）反过来变成画面的 y（下到上）。
        //
        // 机身倒过来是「拍实物」的摆法，屏幕里的照片不该跟着倒——观众要歪头看画面就荒了。
        // 所以洞直接存**旋转后的显示框**，照片层不带 rotate：机身是倒的，屏幕里的内容正着站。
        // （旧工程存的洞带 rotate，加载时由渲染层按新几何重编译，见 app-device-panel。）
        const u0 = (num(screen.x, 0) - imgX) / imgW;
        const v0 = (num(screen.y, 0) - imgY) / imgH;
        const u1 = u0 + num(screen.w, 0) / imgW;
        const v1 = v0 + num(screen.h, 0) / imgH;
        // 正立的机身不做 90° 映射：屏幕在机身里的归一化位置直接落回 (ix, iy, iw, ih)。
        const dx = upright ? ix + u0 * iw : ix + v0 * iw;
        const dy = upright ? iy + v0 * ih : iy + (1 - u1) * ih;
        const dw = (upright ? (u1 - u0) : (v1 - v0)) * iw;
        const dh = (upright ? (v1 - v0) : (u1 - u0)) * ih;
        const hole = Object.assign({}, screen, {
            x: r4(dx), y: r4(dy), w: r4(dw), h: r4(dh), fit: 'smart', lcd: true
        });
        if (screen.radius != null) hole.radius = r4(Math.max(0, num(screen.radius, 0) * (iw / imgW)));

        const out = [
            // 左半：同一张照片以柔焦纸铺满左栏（cover 单层；用 auto 会先垫 cover 底再叠一张
            // 居中整图，左栏没有前景照片遮挡，会看出两层照片），再压一层暗罩让机身与字站得住
            { type: 'photo', x: 0, y: 0, w: SIDE_PANEL, h: 1, fit: 'cover', zoom: 1, blur: 0.08, role: 'bg' },
            { type: 'rect', x: 0, y: 0, w: SIDE_PANEL, h: 1, fill: '#000000', fillOpacity: 0.26 },
            body,
            hole,
            // 右半：底纸用同一张照片柔焦铺满右栏（cover 单层，同样避免垫底+整图两层），
            // 前景照片保持完整显示。右栏是 2:3 的竖条（4:3 画布的一半宽），常见片比铺不进去，
            // 底纸裁切铺满；前景仍一丝不裁。
            { type: 'photo', x: SIDE_PANEL, y: 0, w: r4(1 - SIDE_PANEL), h: 1, fit: 'cover', zoom: 1, blur: 0.07, role: 'bg' },
            { type: 'photo', x: SIDE_PANEL, y: 0, w: r4(1 - SIDE_PANEL), h: 1, fit: 'contain' }
        ];

        if (keys.length) {
            // 品牌与型号之间的细线：一条 1px 的分隔，压住糊底的噪声
            out.push({
                type: 'line', x1: r4(SIDE_CX - 0.12), x2: r4(SIDE_CX + 0.12),
                // 细线在首行名字上方，跟着首行字号让一点（品牌字号越大，字顶越高）；下压量同样按 VS 放大
                y1: r4(tY + offsets[keys[0]] - num((defs[keys[0]] || defs.brand).size, 0.029) * 0.95 - 0.010 * VS),
                y2: r4(tY + offsets[keys[0]] - num((defs[keys[0]] || defs.brand).size, 0.029) * 0.95 - 0.010 * VS),
                color: '#8E8878', width: 1
            });
            out.push.apply(out, placeRows(defs, keys, offsets, {
                x: SIDE_CX, top: tY, maxW: 0.42
            }));
        }

        const plainName = String((base && base.templateName) || '机型')
            .replace(/^机型卡片\s*·\s*/, '')
            .replace(/\s*·\s*(上下拼|左右拼)$/, '');
        return {
            templateName: plainName + ' · 左右拼',
            templateTag: '机型',
            canvasRatio: SIDE_RATIO,
            variant: 'side',
            rows: keys,
            layers: out
        };
    }

    const VARIANTS = ['stack', 'side'];
    const STACK_STYLES = ['split', 'aside'];

    // 把「手写变体」与「现场编译的变体」挂到每台机型上。list-devices 每个目录读完调一次，
    // 测试也能直接跑：读库负责数据、这里只负责两件事——认手写的、补没有的。
    // 这里只编译默认行；用户勾掉某几行时，渲染层用同一套函数重编译。
    function attachLayouts(devices, variants) {
        const list = Array.isArray(devices) ? devices : [];
        const pool = Array.isArray(variants) ? variants : [];
        for (const d of list) {
            if (!d) continue;
            const mine = pool.filter((x) => x && (x.group === d.group || x.group === d.id));
            const st = mine.find((x) => x.variant === 'stack' && !(x.tpl && x.tpl.stackStyle === 'aside'));
            const sa = mine.find((x) => x.variant === 'stack' && x.tpl && x.tpl.stackStyle === 'aside');
            const sd = mine.find((x) => x.variant === 'side');
            if (st) d.stackTemplate = st.tpl;
            if (sa) d.stackTemplateAside = sa.tpl;
            if (sd) d.sideTemplate = sd.tpl;
            if (!d.stackTemplate) {
                const gen = buildStackTemplate(d.template, d.size, d);
                if (gen) d.stackTemplate = gen;
            }
            if (!d.stackTemplateAside) {
                // 同一张画布的第二种排版：机身在左、文案在右。老核心排版（split）不受影响。
                const gen = buildStackAsideTemplate(d.template, d.size, d);
                if (gen) d.stackTemplateAside = gen;
            }
            if (!d.sideTemplate) {
                // 左右拼要拆「品牌 / 型号」两行，所以把机型信息一起传进去。
                const gen = buildSideTemplate(d.template, d.size, d);
                if (gen) d.sideTemplate = gen;
            }
        }
        return list;
    }

    // 渲染层按用户勾的行重编译一版；拿不到编译器就返回 null，由调用方回落到默认模板。
    function compileLayout(dev, layout, style, rows) {
        if (!dev || !dev.template) return null;
        const opts = { rows };
        if (layout === 'side') return buildSideTemplate(dev.template, dev.size, dev, opts);
        if (layout === 'stack') {
            return style === 'aside'
                ? buildStackAsideTemplate(dev.template, dev.size, dev, opts)
                : buildStackTemplate(dev.template, dev.size, dev, opts);
        }
        return null;
    }

    return {
        buildStackTemplate, buildStackAsideTemplate, buildSideTemplate, attachLayouts, compileLayout,
        canvasAspect, classicBodyFrame, CLASSIC_TOP_LINE, CLASSIC_SPEC_Y,
        splitBrandModel, rowKeysFor, normalizeRows, rowsSignature, rowOffsets, lastRow,
        ROW_KEYS, ROW_DY, ROW_DELTA, DEFAULT_ROWS, SIDE_INK, ROW_FONT, rowFont, MONO, BRAND_FONT,
        NAME_SCALE, LEGACY_NAME_SCALE, brandInk, sideKeepsUpright,
        STACK_RATIO, STACK_ASPECT, STACK_BASIS, BODY_SCALE, BODY_SCALE_ROWS, SIDE_RATIO, SIDE_ASPECT, SIDE_ROT,
        VARIANTS, STACK_STYLES, SPLIT, TOP_MAX_H, TOP_MAX_W
    };
});
