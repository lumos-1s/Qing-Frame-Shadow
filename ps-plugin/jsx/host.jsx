/*
 * 清框影 PS 桥接 PoC — Photoshop ExtendScript 宿主端
 * 入口：
 *   qfSelfTest()                    自检关键 API 是否可用
 *   qfGetDocKey()                   轻量返回文档 key（尺寸/路径/历史/色彩配置）
 *   qfGetDocState()                 返回文档 id/key/活动图层/色域/模式/位深
 *   qfGetDocPath()                  返回当前文档源文件路径与色彩配置（读 EXIF 用）
 *   qfGetDocExifXmp()               PSD/PSB 的相机参数兜底（从文档 XMP 读）
 *   qfSetBorderVisible(0|1)         临时隐藏/显示插件组，供「对比原图」用
 *   qfGetDocOutPath()               返回当前文档保存路径（批量导出落盘用）
 *   qfExportSource(path, maxEdge)   导出源图；maxEdge>0 时导出代理，原文档不动
 *   qfPrepareJpeg(src, dst, prof)   给 canvas JPEG 标记 sRGB，必要时原生转目标色域
 *   qfDuplicateDoc()                复制当前文档并在副本上继续
 *   qfPlacePng(path, ...)           把渲染结果 1:1 放回当前文档的插件组
 *   qfRestoreSource()               移除插件组并恢复上次隐藏的原图层
 * 只用 Photoshop 自带 API，不依赖任何第三方库。
 */
#target photoshop

var QF_GROUP_NAME = '清框影边框（插件）';
var QF_XMP_NS = 'http://ns.qingframe.local/1.0/';
var QF_SRGB = 'sRGB IEC61966-2.1';
var QF_SEP = String.fromCharCode(1);

// 文档 key：面板用它判断「文档没改动就复用缓存的源图」。
// 历史步数变化 = 用户改过图，必须重新导出；色彩配置/模式/位深变化也要失效。
function qfDocKeyOf(doc) {
    var w = Math.max(1, Math.round(doc.width.as('px')));
    var h = Math.max(1, Math.round(doc.height.as('px')));
    var ident = '';
    try { ident = doc.fullName ? String(doc.fullName.fsName) : String(doc.name || ''); } catch (e) { ident = ''; }
    try { if (doc.id) ident += '#' + doc.id; } catch (e) { /* 旧版 PS 没有 id */ }
    var hist = 0;
    try { hist = doc.historyStates.length; } catch (e) { hist = 0; }
    var histName = '';
    try {
        if (hist > 0) histName = String(doc.historyStates[hist - 1].name || '');
    } catch (e) { histName = ''; }
    var prof = '';
    try { prof = String(doc.colorProfileName || ''); } catch (e) { prof = ''; }
    var mode = '';
    try { mode = String(doc.mode); } catch (e) { mode = ''; }
    var bits = '';
    try { bits = String(doc.bitsPerChannel); } catch (e) { bits = ''; }
    var saved = '';
    try { saved = doc.saved ? '1' : '0'; } catch (e) { saved = ''; }
    return w + 'x' + h + '|' + ident + '|' + hist + '|' + histName
        + '|' + prof + '|' + mode + '|' + bits + '|' + saved;
}

function qfSelfTest() {
    try {
        var doc = app.activeDocument;
        var c = [];
        c.push(doc ? 'doc' : 'no-doc');
        c.push(doc && typeof doc.resizeCanvas === 'function' ? 'canvas' : 'no-canvas');
        c.push(doc && typeof doc.place === 'function' ? 'place' : 'no-place');
        c.push(doc && typeof doc.suspendHistory === 'function' ? 'undo-group' : 'no-undo-group');
        c.push(typeof JPEGSaveOptions === 'function' ? 'jpeg' : 'no-jpeg');
        c.push(typeof UnitValue === 'function' ? 'unit' : 'no-unit');
        c.push(typeof DialogModes !== 'undefined' && typeof DialogModes.NO !== 'undefined' ? 'dialog' : 'no-dialog');
        var hasReplace = false;
        try { hasReplace = !!(doc && doc.activeLayer && typeof doc.activeLayer.replaceContents === 'function'); } catch (eR) {}
        c.push(hasReplace ? 'replace' : 'no-replace');
        var hasXmp = false;
        try { hasXmp = !!(doc && doc.xmpMetadata); } catch (eX) {}
        c.push(hasXmp ? 'xmp' : 'no-xmp');
        c.push(doc && typeof doc.convertProfile === 'function' ? 'convert' : 'no-convert');
        c.push(typeof app.documents !== 'undefined' ? 'docs' : 'no-docs');
        c.push(typeof LayerKind !== 'undefined' && typeof LayerKind.SMARTOBJECT !== 'undefined' ? 'smart' : 'no-smart');
        var size = doc ? ('|' + Math.round(doc.width.as('px')) + 'x' + Math.round(doc.height.as('px'))) : '';
        return 'OK:' + c.join(',') + size;
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

function qfGetDocKey() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        return 'OK:' + qfDocKeyOf(doc);
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// 文档身份：面板在渲染前记下来，写回时校验，避免渲染期间切文档/改图写错地方。
function qfGetDocState() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        var id = '', layerId = '', prof = '', mode = '', bits = '', w = 0, h = 0, saved = '';
        try { id = String(doc.id); } catch (e1) {}
        try { layerId = String(doc.activeLayer.id); } catch (e2) {}
        try { prof = String(doc.colorProfileName || ''); } catch (e3) {}
        try { mode = String(doc.mode); } catch (e4) {}
        try { bits = String(doc.bitsPerChannel); } catch (e5) {}
        try {
            w = Math.round(doc.width.as('px'));
            h = Math.round(doc.height.as('px'));
        } catch (e6) {}
        try { saved = doc.saved ? '1' : '0'; } catch (e7) {}
        return 'OK:' + [id, qfDocKeyOf(doc), layerId, prof, mode, bits, w, h, saved].join(QF_SEP);
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// 文档 XMP 里的相机参数，给 PSD/PSB 这类「EXIF 不在 JPEG 段里」的文档兜底。
// 返回 OK:品牌\t型号\t焦距\t光圈\tISO\t快门\t等效焦距
function qfGetDocExifXmp() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        if (!doc.xmpMetadata) return 'ERR:文档没有 XMP';
        var x = doc.xmpMetadata;
        var NS = 'http://ns.adobe.com/exif/1.0/';
        var get = function (prop) {
            try {
                var v = x.getProperty(NS, prop);
                return v == null ? '' : String(v);
            } catch (e) { return ''; }
        };
        var make = get('Make');
        var model = get('Model');
        if (!make && !model) return 'ERR:XMP 里没有相机信息';
        // XMP 常见 "28/10" 这种分数写法，统一转成数字
        var ratio = function (v) {
            var m = /^\s*(-?[\d.]+)\s*\/\s*([\d.]+)\s*$/.exec(v || '');
            if (m) return Number(m[2]) ? Number(m[1]) / Number(m[2]) : 0;
            var n = Number(v);
            return isFinite(n) ? n : 0;
        };
        var focalV = ratio(get('FocalLength'));
        var apertureV = ratio(get('FNumber'));
        var isoV = Math.round(ratio(get('ISOSpeedRatings')));
        var shutRaw = get('ExposureTime');
        var shut = '';
        if (shutRaw) {
            if (/^\s*[\d.]+\s*\/\s*[\d.]+\s*$/.test(shutRaw)) shut = shutRaw.replace(/\s+/g, '') + 's';
            else {
                var sv = ratio(shutRaw);
                if (sv > 0) shut = sv >= 1 ? sv + 's' : '1/' + Math.round(1 / sv) + 's';
            }
        }
        var f35 = Math.round(ratio(get('FocalLengthIn35mmFilm')));
        var out = [
            make,
            model,
            focalV > 0 ? Math.round(focalV) + 'mm' : '',
            apertureV > 0 ? 'f/' + apertureV.toFixed(1).replace('.0', '') : '',
            isoV > 0 ? 'ISO' + isoV : '',
            shut,
            f35 > 0 ? String(f35) : ''
        ];
        return 'OK:' + out.join('\t');
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// 当前文档的源文件路径 + 色彩配置，面板用它读原图 EXIF。
// 注意：这个函数被 P0 重构误删过一次，导致真实 PS 里 EXIF 一直识别失败，
// 面板侧 tools/test-poc.js 有静态校验，改 host.jsx 时别再把 qf* 函数删掉。
function qfGetDocPath() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        if (!doc.fullName) return 'ERR:文档尚未保存，没有源文件可读取 EXIF';
        var profile = '';
        try { profile = String(doc.colorProfileName || ''); } catch (e) { profile = ''; }
        // fsName 在中文路径下经 CEP 的 evalScript 回传会变乱码，面板按乱码路径读不到 EXIF。
        // absoluteURI 是 percent 编码的 ASCII，回传无损；面板侧再 decodeURIComponent。
        var uri = '';
        try { uri = String(doc.fullName.absoluteURI || ''); } catch (e) { uri = ''; }
        return 'OK:' + (uri || String(doc.fullName.fsName || '')) + '|' + profile;
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// ── 完整自检：建测试文档 → 面板正常套用 → 校验 → 撤销 → 校验 → 关闭 ──
function qfCreateTestDoc() {
    try {
        var doc = app.documents.add(new UnitValue(1200, 'px'), new UnitValue(800, 'px'),
            72, '清框影自检', NewDocumentMode.RGB);
        app.activeDocument = doc;
        var c = new SolidColor();
        c.rgb.red = 180; c.rgb.green = 120; c.rgb.blue = 90;
        doc.selection.selectAll();
        doc.selection.fill(c);
        doc.selection.deselect();
        return qfGetDocState();
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

function qfVerifyIntegration() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        var group = qfFindPluginGroup(doc);
        var layers = 0;
        try { layers = doc.layers.length; } catch (e1) {}
        var states = 0;
        try { states = doc.historyStates.length; } catch (e2) {}
        return 'OK:' + (group ? 1 : 0) + ',' + layers + ','
            + Math.round(doc.width.as('px')) + 'x' + Math.round(doc.height.as('px')) + ',' + states;
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

function qfUndoLast() {
    try {
        var doc = app.activeDocument;
        var n = doc.historyStates.length;
        if (n < 2) return 'ERR:没有可撤销的历史';
        doc.activeHistoryState = doc.historyStates[n - 2];
        return 'OK:已撤销一步';
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

function qfCloseTestDoc() {
    try {
        app.activeDocument.close(SaveOptions.DONOTSAVECHANGES);
        return 'OK:已关闭测试文档';
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// 返回所有打开的文档，供面板批量导出逐张激活。
function qfListDocs() {
    try {
        var out = [];
        for (var i = 0; i < app.documents.length; i++) {
            try {
                var d = app.documents[i];
                out.push(String(d.id) + '\t' + String(d.name || ''));
            } catch (e) {}
        }
        return 'OK:' + out.join('\n');
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

function qfActivateDoc(docId) {
    try {
        for (var i = 0; i < app.documents.length; i++) {
            var d = app.documents[i];
            if (String(d.id) === String(docId)) {
                app.activeDocument = d;
                return qfGetDocState();
            }
        }
        return 'ERR:文档不存在';
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// 批量导出默认存到原图旁边；未保存的文档没有路径时面板会退回临时目录。
function qfGetDocOutPath() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        if (doc.fullName) return 'OK:' + doc.fullName.fsName;
        return 'ERR:文档尚未保存';
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// 文档 XMP 标记：插件组 ID / 被隐藏的原图层 ID，保存过的文档重启 PS 后仍可恢复
function qfXmpGet(doc, key) {
    try {
        var x = doc && doc.xmpMetadata;
        if (!x) return '';
        var v = x.getProperty(QF_XMP_NS, key);
        return v == null ? '' : String(v);
    } catch (e) {
        return '';
    }
}

function qfXmpSet(doc, key, val) {
    try {
        var x = doc && doc.xmpMetadata;
        if (!x) return false;
        x.setProperty(QF_XMP_NS, key, String(val == null ? '' : val));
        return true;
    } catch (e) {
        return false;
    }
}

// ── 图层递归查找：支持图层组内的原图层/插件组 ──
function qfFindLayerById(container, id) {
    if (!container || !container.layers || id == null || id === '') return null;
    for (var i = 0; i < container.layers.length; i++) {
        var l = container.layers[i];
        try { if (String(l.id) === String(id)) return l; } catch (e) {}
        if (l.typename === 'LayerSet') {
            var r = qfFindLayerById(l, id);
            if (r) return r;
        }
    }
    return null;
}

function qfFindGroupByName(doc, name) {
    try {
        for (var i = 0; i < doc.layerSets.length; i++) {
            var g = doc.layerSets[i];
            if (g && String(g.name) === name) return g;
        }
    } catch (e) {}
    return null;
}

function qfFindPluginGroup(doc) {
    var id = qfXmpGet(doc, 'borderGroupId');
    if (id) {
        var l = qfFindLayerById(doc, id);
        if (l && l.typename === 'LayerSet') return l;
    }
    return qfFindGroupByName(doc, QF_GROUP_NAME);
}

// 只删插件自己建的组：组里一旦出现用户图层/嵌套组就停下，避免误删。
function qfGroupSafeToRemove(group) {
    if (!group || group.typename !== 'LayerSet') return false;
    try {
        for (var i = 0; i < group.layers.length; i++) {
            var l = group.layers[i];
            if (l.typename === 'LayerSet') return false;
            if (String(l.name).indexOf('清框影边框') !== 0) return false;
        }
    } catch (e) {
        return false;
    }
    return true;
}

// 没有 XMP 记录时的兜底：只有「恰好一个隐藏图层」才敢恢复，避免猜错。
function qfFindSoleHiddenLayer(doc, skipGroup) {
    var found = [];
    function walk(container) {
        for (var i = 0; i < container.layers.length; i++) {
            var l = container.layers[i];
            if (l === skipGroup) continue;
            if (l.typename === 'LayerSet') { walk(l); continue; }
            try { if (l.visible === false) found.push(l); } catch (e) {}
        }
    }
    try { walk(doc); } catch (e) { return null; }
    return found.length === 1 ? found[0] : null;
}

// ── 源图导出：maxEdge>0 导出预览代理；maxEdge<=0 导出全尺寸 ──
// 非 sRGB 文档先转 sRGB，保证面板 Canvas 的工作色域始终一致。
function qfExportSource(path, maxEdge) {
    var oldDialogs = app.displayDialogs;
    var tmp = null;
    var doc = null;
    try {
        doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        var key = qfDocKeyOf(doc);
        var w = Math.round(doc.width.as('px'));
        var h = Math.round(doc.height.as('px'));
        var limit = Number(maxEdge) || 0;
        app.displayDialogs = DialogModes.NO;
        var file = new File(path);
        if (file.exists) file.remove();
        var opts = new JPEGSaveOptions();
        opts.quality = limit > 0 ? 10 : 12;
        try { opts.embedColorProfile = true; } catch (e0) {}

        var prof = '';
        try { prof = String(doc.colorProfileName || ''); } catch (e1) {}
        var needConvert = !/^sRGB/i.test(prof);

        // 全尺寸 + 已是 sRGB：直接存副本，最快，不复制整份文档
        if (limit <= 0 && !needConvert) {
            doc.saveAs(file, opts, true); // asCopy = true，不改变当前文档
            return 'OK:' + key + QF_SEP + w + QF_SEP + h;
        }

        // 代理 / 非 sRGB：复制合并层后缩放、转 sRGB，原文档完全不动
        try { tmp = doc.duplicate('qf-source', true); }
        catch (eDup) { tmp = doc.duplicate(); }
        if (!tmp) return 'ERR:复制文档失败';
        if (limit > 0 && Math.max(w, h) > limit) {
            var k = limit / Math.max(w, h);
            var tw = Math.max(1, Math.round(w * k));
            var th = Math.max(1, Math.round(h * k));
            var method = ResampleMethod.BICUBIC;
            try { method = ResampleMethod.BICUBICSHARPER; } catch (eM) {}
            tmp.resizeImage(new UnitValue(tw, 'px'), new UnitValue(th, 'px'), tmp.resolution, method);
        }
        if (needConvert) {
            try {
                tmp.convertProfile(QF_SRGB, Intent.RELATIVECOLORIMETRIC, true, true);
            } catch (eC) {
                // 转换失败就保留原 profile；面板仍可显示，只是色域口径不保证
            }
        }
        var f2 = new File(path);
        if (f2.exists) f2.remove();
        tmp.saveAs(f2, opts, true);
        return 'OK:' + key + QF_SEP + w + QF_SEP + h;
    } catch (e) {
        return 'ERR:' + (e.message || e);
    } finally {
        if (tmp) {
            try { tmp.close(SaveOptions.DONOTSAVECHANGES); } catch (e2) {}
        }
        try { if (doc) app.activeDocument = doc; } catch (e3) {}
        try { app.displayDialogs = oldDialogs; } catch (e4) {}
    }
}

// ── 选中图层作为源图 ──
// 插件默认取整份文档的可见合成；用户也可以在面板里切成「选中图层」。
// 这里只做两件事：报出选中层的外框；在文档副本上隔离该层并裁到外框后按同一口径导出。
function qfPx(v) {
    try { return Math.round(Number(v && v.as ? v.as('px') : v)); }
    catch (e0) { return Math.round(Number(v) || 0); }
}

function qfSelectionBounds(doc, layer) {
    try {
        var b = layer.bounds;
        if (!b || b.length < 4) return null;
        var dw = qfPx(doc.width), dh = qfPx(doc.height);
        var x = Math.max(0, Math.floor(qfPx(b[0])));
        var y = Math.max(0, Math.floor(qfPx(b[1])));
        var r = Math.min(dw, Math.ceil(qfPx(b[2])));
        var bottom = Math.min(dh, Math.ceil(qfPx(b[3])));
        var w = r - x, h = bottom - y;
        if (w < 1 || h < 1) return null;
        return { x: x, y: y, w: w, h: h };
    } catch (e1) { return null; }
}

// OK:<layerId>␁<x>␁<y>␁<w>␁<h>␁<visible 0|1>␁<name>
// 复制文档后图层 id 不保证保留，按名字再找一次，避免「选中图层」总回退整文档。
function qfFindLayerByName(container, name) {
    if (!container || !name) return null;
    var i, found;
    for (i = 0; i < container.layers.length; i++) {
        var l = container.layers[i];
        if (String(l.name || '') === name) return l;
        if (l.layers) {
            found = qfFindLayerByName(l, name);
            if (found) return found;
        }
    }
    return null;
}

function qfGetSelectionInfo() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        var layer = doc.activeLayer;
        if (!layer) return 'ERR:没有选中的图层';
        var nm = String(layer.name || '');
        if (nm === QF_GROUP_NAME) return 'ERR:选中了插件边框组，请选择要加框的原图层';
        var box = qfSelectionBounds(doc, layer);
        if (!box) return 'ERR:选中图层的范围为空';
        var vis = layer.visible === false ? 0 : 1;
        return 'OK:' + layer.id + QF_SEP + box.x + QF_SEP + box.y + QF_SEP + box.w
            + QF_SEP + box.h + QF_SEP + vis + QF_SEP + nm;
    } catch (e2) {
        return 'ERR:' + (e2.message || e2);
    }
}

// 只留目标层（及其祖先组）可见，其余全部隐藏。在文档副本上操作，原文档不动。
function qfIsolateLayer(doc, target) {
    var chain = {};
    var cur = target;
    while (cur) { chain[cur.id] = 1; cur = cur.parent; }
    function walk(container) {
        var i;
        for (i = 0; i < container.layers.length; i++) {
            var l = container.layers[i];
            try { l.visible = !!chain[l.id]; } catch (e3) {}
            if (l.layers) walk(l);
        }
    }
    walk(doc);
}

// OK:<selectionKey>␁<w>␁<h>；key 基于原文档 id + 选中层外框，不能用副本的 key。
function qfExportSelection(path, maxEdge) {
    var oldDialogs = app.displayDialogs;
    var tmp = null, doc = null;
    try {
        doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        var info = qfGetSelectionInfo();
        if (info.indexOf('OK:') !== 0) return info;
        var p = info.slice(3).split(QF_SEP);
        var box = { x: Number(p[1]), y: Number(p[2]), w: Number(p[3]), h: Number(p[4]) };
        var key = qfDocKeyOf(doc) + '|sel:' + [p[0], box.x, box.y, box.w, box.h].join(':');
        var limit = Number(maxEdge) || 0;
        app.displayDialogs = DialogModes.NO;
        var file = new File(path);
        if (file.exists) file.remove();
        var opts = new JPEGSaveOptions();
        opts.quality = limit > 0 ? 10 : 12;
        try { opts.embedColorProfile = true; } catch (e4) {}
        var prof = '';
        try { prof = String(doc.colorProfileName || ''); } catch (e5) {}
        var needConvert = !/^sRGB/i.test(prof);

        tmp = doc.duplicate('qf-selection');
        if (!tmp) return 'ERR:复制文档失败';
        var target = qfFindLayerById(tmp, p[0]) || qfFindLayerByName(tmp, p[6]);
        if (!target) return 'ERR:副本里找不到选中图层';
        qfIsolateLayer(tmp, target);
        tmp.crop([box.x, box.y, box.x + box.w, box.y + box.h]);

        if (limit > 0 && Math.max(box.w, box.h) > limit) {
            var k = limit / Math.max(box.w, box.h);
            var tw = Math.max(1, Math.round(box.w * k));
            var th = Math.max(1, Math.round(box.h * k));
            var method = ResampleMethod.BICUBIC;
            try { method = ResampleMethod.BICUBICSHARPER; } catch (e6) {}
            tmp.resizeImage(new UnitValue(tw, 'px'), new UnitValue(th, 'px'), tmp.resolution, method);
        }
        if (needConvert) {
            try { tmp.convertProfile(QF_SRGB, Intent.RELATIVECOLORIMETRIC, true, true); }
            catch (e7) { /* 转换失败就保留原 profile，面板照常显示 */ }
        }
        var f2 = new File(path);
        if (f2.exists) f2.remove();
        tmp.saveAs(f2, opts, true);
        return 'OK:' + key + QF_SEP + box.w + QF_SEP + box.h;
    } catch (e8) {
        return 'ERR:' + (e8.message || e8);
    } finally {
        if (tmp) {
            try { tmp.close(SaveOptions.DONOTSAVECHANGES); } catch (e9) {}
        }
        try { if (doc) app.activeDocument = doc; } catch (e10) {}
        try { app.displayDialogs = oldDialogs; } catch (e11) {}
    }
}

// canvas 生成的 JPEG 没有 ICC。先标记成 sRGB，再按需要原生转目标色域，
// 避免 PS 把未标记的 sRGB 像素按工作空间（可能是 Adobe RGB）误解一次。
function qfPrepareJpeg(srcPath, dstPath, profileName) {
    var oldDialogs = app.displayDialogs;
    var tmp = null;
    var srcDoc = null;
    var xmpRaw = '';
    try {
        app.displayDialogs = DialogModes.NO;
        srcDoc = app.activeDocument;
        // 保留原图的相机/版权 XMP；插件自己的组 ID 只是普通字段，留着无害。
        try { if (srcDoc.xmpMetadata) xmpRaw = String(srcDoc.xmpMetadata.rawData || ''); } catch (eX) {}
        var src = new File(srcPath);
        if (!src.exists) return 'ERR:源文件不存在';
        var dst = new File(dstPath);
        if (dst.exists) dst.remove();
        tmp = app.open(src);
        if (xmpRaw) {
            try { tmp.xmpMetadata.rawData = xmpRaw; } catch (eX2) {}
        }
        try { tmp.assignProfile(QF_SRGB); }
        catch (eA) { try { tmp.assignProfile(QF_SRGB, true); } catch (eA2) {} }
        var target = String(profileName || QF_SRGB);
        if (target && !/^sRGB/i.test(target)) {
            try {
                tmp.convertProfile(target, Intent.RELATIVECOLORIMETRIC, true, true);
            } catch (eC) {
                // 目标 profile 不可用（例如系统没装 Display P3）就保留 sRGB，
                // 放回文档时 PS 仍会按文档 profile 转换。
                target = QF_SRGB;
            }
        }
        var opts = new JPEGSaveOptions();
        opts.quality = 12;
        try { opts.embedColorProfile = true; } catch (e0) {}
        tmp.saveAs(dst, opts, true);
        return 'OK:' + target;
    } catch (e) {
        return 'ERR:' + (e.message || e);
    } finally {
        if (tmp) {
            try { tmp.close(SaveOptions.DONOTSAVECHANGES); } catch (e2) {}
        }
        try { app.displayDialogs = oldDialogs; } catch (e3) {}
    }
}

// 「对比原图」：只切插件组的可见性，不动图层结构和像素。
// 比「复制一层原图」轻得多——原图层本来就没被改过，只是被边框盖住了。
function qfSetBorderVisible(visible) {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        var group = qfFindPluginGroup(doc);
        if (!group) return 'ERR:当前文档还没有套过边框';
        var on = !(visible === 0 || visible === '0' || visible === false || visible === 'false');
        group.visible = on;
        return 'OK:' + (on ? 1 : 0);
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// 在文档副本上套用：原文档完全不动，适合「按预设调整画布」会改尺寸的场景。
function qfDuplicateDoc() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        var name = String(doc.name || '未命名') + ' · 清框影';
        var dup = doc.duplicate(name, false);
        app.activeDocument = dup;
        return qfGetDocState();
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

var qfLastPlaceResult = '';
var qfPlaceArgs = null;
var qfPlaceDidRun = false;
var qfHiddenLayerId = 0;

// 恢复上一次被隐藏的原图层，并移除插件组。
// 优先读文档 XMP（保存过的文档重启 PS 后仍有效），再退回本会话变量/唯一隐藏层。
function qfRestoreSource() {
    try {
        var doc = app.activeDocument;
        if (!doc) return 'ERR:没有打开的文档';
        var hiddenId = qfXmpGet(doc, 'hiddenLayerId') || qfHiddenLayerId;
        var src = hiddenId ? qfFindLayerById(doc, hiddenId) : null;
        var group = qfFindPluginGroup(doc);
        if (!src) src = qfFindSoleHiddenLayer(doc, group);
        if (!src) return 'ERR:没有记录原图层，请重新套用后再恢复';
        if (group) {
            if (!qfGroupSafeToRemove(group)) return 'ERR:插件组内有用户图层，请先移出后再恢复';
            group.remove();
        }
        src.visible = true;
        // 原图层可能被放在隐藏的组里，把祖先组也显示出来
        try {
            var p = src.parent;
            while (p && p.typename === 'LayerSet') { p.visible = true; p = p.parent; }
        } catch (eP) {}
        doc.activeLayer = src;
        qfXmpSet(doc, 'hiddenLayerId', '');
        qfHiddenLayerId = 0;
        return 'OK:已恢复原图层';
    } catch (e) {
        return 'ERR:' + (e.message || e);
    }
}

// 真正的写回实现：所有画布策略都在面板侧算好，这里只做 1:1 置入。
function qfPlacePngImpl(path, name, hideSrc, asSmart, canvasFit, outW, outH, docId, expectedKey, srcLayerId) {
    qfPlaceDidRun = true;
    var oldDialogs = app.displayDialogs;
    var result = '';
    app.displayDialogs = DialogModes.NO;
    try {
        var doc = app.activeDocument;
        if (!doc) { result = 'ERR:没有打开的文档'; return result; }
        // 渲染期间用户切了文档 / 改了图：宁可不写，也不能写错。
        if (docId && String(doc.id) !== String(docId)) {
            result = 'ERR:当前文档已切换，已取消写回';
            return result;
        }
        if (expectedKey && qfDocKeyOf(doc) !== expectedKey) {
            result = 'ERR:文档已修改，请重新套用';
            return result;
        }

        var hideWanted = String(hideSrc) === 'true';
        var srcLayer = srcLayerId ? qfFindLayerById(doc, srcLayerId) : null;
        var oldGroup = qfFindPluginGroup(doc);
        // 用户可能正选中上一次的边框层；这时不能隐藏它，改用 XMP 里记的原图层。
        if (srcLayer && oldGroup && srcLayer.parent === oldGroup) {
            var hiddenFromXmp = qfXmpGet(doc, 'hiddenLayerId');
            srcLayer = hiddenFromXmp ? qfFindLayerById(doc, hiddenFromXmp) : null;
            if (!srcLayer) hideWanted = false;
        }
        if (hideWanted && !srcLayer) {
            result = 'ERR:原图层已不存在，已取消写回';
            return result;
        }

        // 反复套用只替换插件自己的组；组里有用户图层就停下。
        // 真正删除放在成功置入之后，避免中途失败把上一次的边框弄丢。
        if (oldGroup && !qfGroupSafeToRemove(oldGroup)) {
            result = 'ERR:插件组内有用户图层，请先移出后再套用';
            return result;
        }

        var png = new File(path);
        if (!png.exists) { result = 'ERR:渲染结果不存在'; return result; }

        // 按预设尺寸调整文档画布：只改画布边界，不重采样，不做自由变换。
        var dw = doc.width.as('px'), dh = doc.height.as('px');
        if (String(canvasFit) === 'true' && Number(outW) > 0 && Number(outH) > 0) {
            try {
                doc.resizeCanvas(new UnitValue(Number(outW), 'px'),
                    new UnitValue(Number(outH), 'px'), AnchorPosition.MIDDLECENTER);
                dw = doc.width.as('px'); dh = doc.height.as('px');
            } catch (e0) {
                result = 'ERR:调整文档画布失败：' + (e0.message || e0);
                return result;
            }
        }

        var layer = null;
        if (String(asSmart) === 'true' && typeof doc.place === 'function') {
            app.activeDocument = doc;
            layer = doc.place(png);
        } else {
            var tmp = app.open(png);
            tmp.activeLayer.copy();
            tmp.close(SaveOptions.DONOTSAVECHANGES);
            app.activeDocument = doc;
            layer = doc.paste();
        }
        if (!layer) { result = 'ERR:粘贴失败，没有生成新图层'; return result; }
        layer.name = name || '清框影边框';
        layer.visible = true;
        layer.opacity = 100;

        // 置入成功后才删旧组、建新组：中途失败不会弄丢上一次的边框
        if (oldGroup) {
            try { oldGroup.remove(); } catch (eOld) {}
        }
        // 同尺寸重复套用：直接替换插件组里的智能对象内容，保留位置/蒙版/效果和图层名
        var reusable = null;
        if (String(asSmart) === 'true' && oldGroup && typeof LayerKind !== 'undefined') {
            for (var k = 0; k < oldGroup.layers.length; k++) {
                var cand = oldGroup.layers[k];
                try {
                    if (cand.typename !== 'ArtLayer' || cand.kind !== LayerKind.SMARTOBJECT) continue;
                    if (String(cand.name).indexOf('清框影边框') !== 0) continue;
                    var cb = cand.bounds;
                    var cw = cb[2].as('px') - cb[0].as('px');
                    var ch = cb[3].as('px') - cb[1].as('px');
                    if (Math.abs(cw - Number(outW)) <= 1 && Math.abs(ch - Number(outH)) <= 1) {
                        reusable = cand;
                        break;
                    }
                } catch (eC) { /* 忽略读不到的图层 */ }
            }
        }
        if (reusable && typeof reusable.replaceContents === 'function') {
            try {
                reusable.replaceContents(png);
                var rb = reusable.bounds;
                var rdx = Math.round((dw - (rb[2].as('px') - rb[0].as('px'))) / 2) - rb[0].as('px');
                var rdy = Math.round((dh - (rb[3].as('px') - rb[1].as('px'))) / 2) - rb[1].as('px');
                if (Math.abs(rdx) > 0.5 || Math.abs(rdy) > 0.5) reusable.translate(rdx, rdy);
                if (hideWanted && srcLayer && srcLayer !== reusable) {
                    srcLayer.visible = false;
                    qfHiddenLayerId = srcLayer.id;
                    qfXmpSet(doc, 'hiddenLayerId', srcLayer.id);
                }
                qfXmpSet(doc, 'borderGroupId', oldGroup.id);
                doc.activeLayer = reusable;
                rb = reusable.bounds;
                result = 'OK:' + reusable.name + ' ' + Math.round(rb[2].as('px') - rb[0].as('px'))
                    + 'x' + Math.round(rb[3].as('px') - rb[1].as('px')) + '（替换内容）';
                return result;
            } catch (eRep) {
                reusable = null; // 替换失败退回删除旧组 + 重新置入
            }
        }

        var group = null;
        try {
            group = doc.layerSets.add();
            group.name = QF_GROUP_NAME;
        } catch (eG) { group = null; }
        if (group) {
            try { layer.move(group, ElementPlacement.INSIDE); } catch (eMove) {}
        }

        // 1:1 居中。成品尺寸已经在面板侧按 preset/doc/cover 算好，这里不再 resize。
        var b = layer.bounds;
        var curW = b[2].as('px') - b[0].as('px');
        var curH = b[3].as('px') - b[1].as('px');
        var dx = Math.round((dw - curW) / 2) - b[0].as('px');
        var dy = Math.round((dh - curH) / 2) - b[1].as('px');
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) layer.translate(dx, dy);

        if (hideWanted && srcLayer && srcLayer !== layer) {
            srcLayer.visible = false;
            qfHiddenLayerId = srcLayer.id;
            qfXmpSet(doc, 'hiddenLayerId', srcLayer.id);
        }
        if (group) qfXmpSet(doc, 'borderGroupId', group.id);

        doc.activeLayer = layer;
        b = layer.bounds;
        result = 'OK:' + layer.name + ' ' + Math.round(b[2].as('px') - b[0].as('px'))
            + 'x' + Math.round(b[3].as('px') - b[1].as('px'));
    } catch (e) {
        result = 'ERR:' + (e.message || e);
    } finally {
        try { app.displayDialogs = oldDialogs; } catch (e4) {}
        qfLastPlaceResult = result;
    }
    return result;
}

// 不使用 suspendHistory 的直接入口，供面板在 EvalScript 报错时兜底
function qfPlacePngDirect(path, name, hideSrc, asSmart, canvasFit, outW, outH, docId, expectedKey, srcLayerId) {
    qfLastPlaceResult = '';
    qfPlaceDidRun = false;
    return qfPlacePngImpl(path, name, hideSrc, asSmart, canvasFit, outW, outH,
        docId, expectedKey, srcLayerId);
}

// 把「替换插件组 + 调画布 + 置入 + 隐藏原图层」合成一次历史，Ctrl+Z 一步撤销
function qfPlacePng(path, name, hideSrc, asSmart, canvasFit, outW, outH, docId, expectedKey, srcLayerId) {
    qfLastPlaceResult = '';
    qfPlaceDidRun = false;
    // 用全局变量传参：ExtendScript 的 suspendHistory 只能吃代码字符串，
    // 把中文图层名/路径 JSON 序列化进去在某些版本会解析失败（EvalScript error）。
    qfPlaceArgs = [path, name, hideSrc, asSmart, canvasFit, outW, outH, docId, expectedKey, srcLayerId];
    var code = 'qfPlacePngImpl(qfPlaceArgs[0],qfPlaceArgs[1],qfPlaceArgs[2],qfPlaceArgs[3],'
        + 'qfPlaceArgs[4],qfPlaceArgs[5],qfPlaceArgs[6],qfPlaceArgs[7],qfPlaceArgs[8],qfPlaceArgs[9])';
    try {
        var doc = app.activeDocument;
        if (doc && typeof doc.suspendHistory === 'function') {
            doc.suspendHistory('清框影边框', code);
            if (qfPlaceDidRun) return qfLastPlaceResult;
        }
    } catch (e) { /* 旧版 PS 没有 suspendHistory，退回直接调用 */ }
    // 已经执行过就绝不重复执行，避免贴两层
    if (qfPlaceDidRun) return qfLastPlaceResult;
    return qfPlacePngImpl(qfPlaceArgs[0], qfPlaceArgs[1], qfPlaceArgs[2], qfPlaceArgs[3],
        qfPlaceArgs[4], qfPlaceArgs[5], qfPlaceArgs[6], qfPlaceArgs[7], qfPlaceArgs[8], qfPlaceArgs[9]);
}
