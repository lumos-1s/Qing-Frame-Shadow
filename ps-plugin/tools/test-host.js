'use strict';
/*
 * host.jsx 契约测试：用假的 Photoshop 环境把宿主脚本真跑一遍。
 *
 * 为什么需要它：test-poc.js 里的 qfMockHost 把整个 ExtendScript 层都伪造了，
 * 宿主脚本一行都没执行过。qfGetDocPath 被重构误删后测试全绿、真机却一直失败，
 * 就是这层「假 PS」撒的谎。
 *
 * 这里不追求业务结果正确，只验证三件事：
 *   1. 每个 qf* 函数都能被调用（不存在「面板在调、宿主没有」的函数）；
 *   2. 每个函数都返回 OK:/ERR: 字符串，不会把异常抛给面板；
 *   3. ERR 里不能出现 is not defined / is not a function / Cannot read 这类
 *      代码级错误——那说明宿主脚本本身写坏了，不是环境不给权限。
 *
 * 用法：node ps-plugin/tools/test-host.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const HOST = path.join(ROOT, 'jsx', 'host.jsx');
const PANEL = path.join(ROOT, 'js', 'main.js');

const fails = [];
function check(ok, label, extra) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
}

// 假 PS 环境：ExtendScript 的全局对象在这里按最小可用面重造一遍。
// 注意必须写在 context 里（而不是 Node 侧对象），因为 host 会
// doc.suspendHistory('名字', 'qfPlacePngImpl(...)') —— 第二个参数是「代码字符串」，
// 只有同一作用域里的 eval 才能执行。
const BOOTSTRAP = `
var QF_TEST_MAKE = 'SONY';
var QF_TEST_MODEL = 'ILCE-6000';
var QF_TEST_XMP = {
    Make: QF_TEST_MAKE,
    Model: QF_TEST_MODEL,
    FocalLength: '35/1',
    FNumber: '28/10',
    ISOSpeedRatings: '100',
    ExposureTime: '1/125',
    FocalLengthIn35mmFilm: '52'
};
function U(v) { return new UnitValue(v, 'px'); }
function UnitValue(v, unit) { this.value = v; this.type = unit || 'px'; }
UnitValue.prototype.as = function () { return Number(this.value); };
UnitValue.prototype.toString = function () { return this.value + this.type; };

var DialogModes = { NO: 3, YES: 1, ALL: 2 };
var SaveOptions = { DONOTSAVECHANGES: 2, SAVECHANGES: 1, PROMPTTOSAVECHANGES: 3 };
var NewDocumentMode = { RGB: 'RGB' };
var LayerKind = { ANY: 0, NORMAL: 1, TEXT: 2, SMARTOBJECT: 17, SMARTOSMART: 17 };
var AnchorPosition = { MIDDLECENTER: 9, TOPLEFT: 1 };
var ElementPlacement = { INSIDE: 1, PLACEATBEGINNING: 2 };
var ResampleMethod = { BICUBIC: 1, BICUBICSHARPER: 2, BICUBICSMOOTHER: 3 };
var Intent = { RELATIVECOLORIMETRIC: 1, PERCEPTUAL: 0 };
var BitsPerChannelType = { EIGHT: 8, SIXTEEN: 16 };

function JPEGSaveOptions() { this.quality = 10; this.embedColorProfile = true; }
function SolidColor() { this.rgb = { red: 0, green: 0, blue: 0 }; }
function File(p) { this.fsName = String(p); this.exists = true; this.name = String(p); }
File.prototype.remove = function () { this.exists = false; };
File.prototype.open = function () { return true; };
File.prototype.close = function () {};
File.prototype.read = function () { return ''; };
function Folder(p) { this.fsName = String(p); this.exists = true; }
Folder.prototype.create = function () {};
Folder.prototype.getFiles = function () { return []; };

function makeLayer(id, name) {
    var l = {
        id: String(id),
        name: name || ('Layer ' + id),
        typename: 'ArtLayer',
        kind: LayerKind.SMARTOBJECT,
        visible: true,
        opacity: 100,
        parent: null,
        bounds: [U(0), U(0), U(800), U(1000)],
        translate: function () {},
        resize: function () {},
        move: function (parent) { l.parent = parent; },
        remove: function () {},
        copy: function () {},
        replaceContents: function () {}
    };
    return l;
}

function makeGroup(id, name) {
    var g = {
        id: String(id),
        name: name || 'Group',
        typename: 'LayerSet',
        visible: true,
        layers: [],
        layerSets: [],
        remove: function () {},
        move: function () {}
    };
    return g;
}

var QF_TEST_DOC_SEQ = 100;
function makeDoc(id, name) {
    var doc = {
        id: String(id),
        name: name || ('DSC0' + id + '.jpg'),
        fullName: { fsName: 'C:/photos/DSC0' + id + '.jpg' },
        width: U(4000),
        height: U(3000),
        resolution: 300,
        colorProfileName: 'sRGB IEC61966-2.1',
        mode: 'RGB',
        bitsPerChannel: 8,
        saved: true,
        historyStates: [{ name: '打开' }, { name: '套用' }, { name: '置入' }],
        layers: [],
        layerSets: [],
        activeLayer: makeLayer('L' + id, 'Layer 1'),
        selection: {
            selectAll: function () {}, fill: function () {}, deselect: function () {}
        },
        xmpMetadata: {
            rawData: '<x:xmpmeta/>',
            getProperty: function (ns, prop) {
                return Object.prototype.hasOwnProperty.call(QF_TEST_XMP, prop) ? QF_TEST_XMP[prop] : null;
            },
            setProperty: function (ns, prop, val) { QF_TEST_XMP[prop] = String(val); return true; }
        },
        suspendHistory: function (label, code) { return eval(code); },
        duplicate: function (n, merged) {
            QF_TEST_DOC_SEQ += 1;
            return makeDoc(QF_TEST_DOC_SEQ, n || 'copy');
        },
        resizeImage: function () {},
        resizeCanvas: function (w, h) { doc.width = w; doc.height = h; },
        crop: function (r) {
            doc.width = U(Math.max(1, r[2] - r[0]));
            doc.height = U(Math.max(1, r[3] - r[1]));
        },
        convertProfile: function () {},
        assignProfile: function () {},
        saveAs: function () {},
        close: function () {},
        paste: function () { var l = makeLayer('P' + (++QF_TEST_DOC_SEQ)); doc.layers.push(l); return l; },
        place: function () { var l = makeLayer('S' + (++QF_TEST_DOC_SEQ), '置入'); doc.layers.push(l); return l; }
    };
    doc.layerSets = {
        add: function () { var g = makeGroup('G' + (++QF_TEST_DOC_SEQ)); doc.layerSets.push(g); return g; },
        length: 0
    };
    doc.layers.push(doc.activeLayer);
    return doc;
}

var QF_TEST_DOCS = [makeDoc(1), makeDoc(2)];
var app = {
    displayDialogs: DialogModes.NO,
    documents: QF_TEST_DOCS,
    activeDocument: QF_TEST_DOCS[0],
    preferences: { rulerUnits: 'PIXELS' },
    open: function () { return QF_TEST_DOCS[0]; },
    refresh: function () {}
};
// 真 PS 的 app.documents 带 add()，数组本身没有；补上并让 push 自动撑长度
QF_TEST_DOCS.add = function (w, h, res, name) {
    QF_TEST_DOC_SEQ += 1;
    var d = makeDoc(QF_TEST_DOC_SEQ, name || '新建');
    QF_TEST_DOCS.push(d);
    return d;
};
`;

const hostSrc = fs.readFileSync(HOST, 'utf8').replace(/^\s*#target\s+\w+\s*$/m, '');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(BOOTSTRAP + '\n' + hostSrc, sandbox, { filename: 'host.jsx' });

// 面板实际调用的宿主函数：直接从 main.js 的 evalScript('qfXxx(') 里提取，
// 这是「面板要什么」的唯一事实来源，比手工维护清单可靠。
const panelSrc = fs.readFileSync(PANEL, 'utf8');
const calledFns = Array.from(new Set(
    Array.from(panelSrc.matchAll(/evalScript\(\s*['"](qf\w+)\(/g)).map((m) => m[1])
));

const missing = calledFns.filter((fn) => typeof sandbox[fn] !== 'function');
// 源码级检查：mock 或 BOOTSTRAP 顶上一个函数不算数，host.jsx 里必须真有定义。
const notDefined = calledFns.filter((fn) => !new RegExp('function\\s+' + fn + '\\s*\\(').test(hostSrc));
check(calledFns.length >= 18 && missing.length === 0 && notDefined.length === 0,
    '面板调用的宿主函数都在 host.jsx 源码里有定义',
    JSON.stringify({ called: calledFns.length, missing, notDefined }));

// 每个函数一组「像真的」参数；没列到的走空参数
const ARGS = {
    qfActivateDoc: ['1'],
    qfExportSource: ['C:/tmp/qf-test.jpg', 1600],
    qfGetSelectionInfo: [],
    qfExportSelection: ['C:/tmp/qf-sel.jpg', 1600],
    qfPrepareJpeg: ['C:/tmp/qf-src.jpg', 'C:/tmp/qf-dst.jpg', 'sRGB IEC61966-2.1'],
    qfPlacePng: ['C:/tmp/qf-out.png', '清框影边框', 'true', 'true', 'true', 800, 1000, '1', '', 'L1'],
    qfPlacePngDirect: ['C:/tmp/qf-out.png', '清框影边框', 'true', 'true', 'true', 800, 1000, '1', '', 'L1'],
    qfXmpGet: [null, 'borderGroupId'],
    qfXmpSet: [null, 'borderGroupId', 'G1'],
    qfFindLayerById: [null, 'L1'],
    qfFindGroupByName: [null, '清框影边框（插件）'],
    qfFindSoleHiddenLayer: [null, null],
    qfFindPluginGroup: [null],
    qfGroupSafeToRemove: [null]
};

// 这些 ERR 说明「代码自己写坏了」，不是环境缺权限/文件不存在
const CODE_BUG = /is not defined|is not a function|Cannot read|undefined is not|Unexpected token|invalid property/i;

// 只测面板真正调用的入口；qfXmpGet / qfFindLayerById 这类内部辅助函数
// 的返回约定不是 OK:/ERR:，拉进来只会误报。
const hostFns = calledFns.filter((fn) => typeof sandbox[fn] === 'function');
const broken = [];
hostFns.forEach((fn) => {
    const args = ARGS[fn] || [];
    let out;
    try {
        // 每次调用前把活动文档复位，避免上一个函数改了全局状态
        sandbox.app.activeDocument = sandbox.QF_TEST_DOCS ? sandbox.QF_TEST_DOCS[0] : null;
        out = vm.runInContext(
            `${fn}.apply(null, ${JSON.stringify(args)})`, sandbox
        );
    } catch (e) {
        broken.push(`${fn} 抛出异常：${e && e.message || e}`);
        return;
    }
    if (typeof out !== 'string' || !/^(OK:|ERR:)/.test(out)) {
        broken.push(`${fn} 返回不是 OK:/ERR: 字符串：${String(out).slice(0, 60)}`);
        return;
    }
    if (out.indexOf('ERR:') === 0 && CODE_BUG.test(out)) {
        broken.push(`${fn} 报代码级错误：${out.slice(0, 80)}`);
    }
});
check(hostFns.length >= 10 && broken.length === 0,
    '每个宿主函数都能执行并返回 OK:/ERR:（无代码级错误）',
    broken.length ? JSON.stringify(broken, null, 1) : `${hostFns.length} 个函数`);

// 关键函数的业务形状：这些是面板真正依赖的返回值
function run(expr) { return vm.runInContext(expr, sandbox); }

const st = run('qfGetDocState()');
check(st.indexOf('OK:') === 0 && st.split('\u0001').length === 9,
    'qfGetDocState 返回 9 段文档状态', st.slice(0, 80));

const dp = run('qfGetDocPath()');
check(dp.indexOf('OK:') === 0 && dp.indexOf('|') > 0,
    'qfGetDocPath 返回「路径|色彩配置」', dp);

const si = run('qfGetSelectionInfo()');
check(si.indexOf('OK:') === 0 && si.split('\u0001').length === 7,
    'qfGetSelectionInfo 返回 7 段选中层信息', si.slice(0, 80));

const xmp = run('qfGetDocExifXmp()');
check(xmp.indexOf('OK:') === 0 && new RegExp(sandbox.QF_TEST_MODEL).test(xmp),
    'qfGetDocExifXmp 读到型号', xmp.replace(/\t/g, ' / '));
check(/f\/2\.8/.test(xmp) && /35mm/.test(xmp) && /1\/125/.test(xmp),
    'qfGetDocExifXmp 把 XMP 分数换算成可读参数', xmp.replace(/\t/g, ' / '));

const self = run('qfSelfTest()');
check(self.indexOf('OK:') === 0, 'qfSelfTest 在完整宿主环境下通过', self.slice(0, 80));

const place = run("qfPlacePng('C:/tmp/qf-out.png','清框影边框','true','true','true',800,1000,'1','','L1')");
check(place.indexOf('OK:') === 0 && place.indexOf('清框影边框') > 0,
    'qfPlacePng 能走完 suspendHistory 的字符串执行路径', place);

const exp = run("qfExportSource('C:/tmp/qf-test.jpg', 1600)");
check(exp.indexOf('OK:') === 0 && exp.split('\u0001').length === 3,
    'qfExportSource 返回 key+宽+高', exp.slice(0, 60));

const prep = run("qfPrepareJpeg('C:/tmp/a.jpg','C:/tmp/b.jpg','sRGB IEC61966-2.1')");
check(prep === 'OK:sRGB IEC61966-2.1', 'qfPrepareJpeg 返回目标色域', prep);

console.log('');
if (fails.length) {
    console.log(`宿主契约测试失败 ${fails.length} 项：`);
    fails.forEach((f) => console.log('  - ' + f));
    process.exit(1);
}
console.log(`宿主契约测试通过：${hostFns.length} 个 qf* 函数、${calledFns.length} 个面板调用点全部对齐。`);
