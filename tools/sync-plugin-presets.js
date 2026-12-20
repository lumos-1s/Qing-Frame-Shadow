'use strict';
// 把「预设 + 图层渲染器」同步到 Photoshop 插件端。
// 插件是 CEP 面板，不能像手机端那样逐文件 fetch，所以预设打包成一个 JS 字面量；
// 这里与 tools/sync-mobile-engine.js 用同一份 shared/presets 真源，保证三端预设一致。
//
// 用法：
//   node tools/sync-plugin-presets.js          同步（覆盖）
//   node tools/sync-plugin-presets.js --check  只校验，有差异退出 1（CI 用）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PRESET_DIR = path.join(ROOT, 'shared', 'presets');
const BUNDLE = path.join(ROOT, 'ps-plugin', 'js', 'presets-bundle.js');
const INDEX = path.join(ROOT, 'ps-plugin', 'index.html');
const CHECK = process.argv.includes('--check');

// 逐字相同的公共模块：插件端没有理由和桌面/共享端不一样。
const IDENTICAL = [
    ['src/renderer/js/app-ai-layers.js', 'ps-plugin/js/app-ai-layers.js', 'app-ai-layers.js'],
    ['src/renderer/js/focal-eq.js', 'ps-plugin/js/focal-eq.js', 'focal-eq.js'],
    ['src/renderer/js/qfs-img.js', 'ps-plugin/js/qfs-img.js', 'qfs-img.js'],
    ['src/shared/color-space.js', 'ps-plugin/js/color-space.js', 'color-space.js'],
    // 机型库的元数据/版式编译器：与桌面、手机端共用同一份纯函数。
    ['src/shared/device-schema.js', 'ps-plugin/js/device-schema.js', 'device-schema.js'],
    ['src/shared/device-layouts.js', 'ps-plugin/js/device-layouts.js', 'device-layouts.js']
];

// 有意裁剪的分支：插件不做 collage/flow，也不做桌面专属的元素/性能优化。
// 这里不比哈希，只查「桌面有的函数在插件里是否还在」：新增函数必须人工评估一次，
// 确实是桌面专属的才加进豁免名单，防止又一次 qfGetDocPath 式的静默漂移。
const FORKS = [
    ['src/renderer/js/engine.js', 'ps-plugin/js/engine.js', 'engine.js'],
    ['src/renderer/js/engine-styles.js', 'ps-plugin/js/engine-styles.js', 'engine-styles.js'],
    ['src/renderer/js/style-params.js', 'ps-plugin/js/style-params.js', 'style-params.js'],
    ['src/renderer/js/exif.js', 'ps-plugin/js/exif.js', 'exif.js'],
    ['src/renderer/js/style-caps.js', 'ps-plugin/js/style-caps.js', 'style-caps.js']
];
const EXEMPT = {
    // 桌面专属：用户元素图层、拼贴墙、年度照片墙、拼图代理与预热
    'engine.js': [
        'photoFillColor', 'fillLayerPhotoBlur', 'overlayGroupRank', 'buildOverlayDrawList',
        'exifStateFor', 'drawStickerItem', 'drawLogoItem', 'drawOrderedUserElements',
        'collageTemplateOf', 'collageRectsOf', 'collageTemplateList', 'flowTextDigits',
        'flowCanvasRatio', 'flowColsOf', 'buildFlowRects', 'drawFlowYearGlyph', 'flowStemLength',
        'flowYearGeometry', 'flowYearGlyphRects', 'flowYearRelaxedRects', 'flowFreeRectsOf',
        'flowRowsBest', 'tileFlowRect', 'flowBlockCropCost', 'flowGlyphCutXs',
        'flowSplitWideRects',
        'buildFlowRectsAroundGlyph',
        // 年度照片墙镂空样式（photo/clear）的纯排版/描边辅助：插件端不做 flow 拼图
        'flowYearStyleOf', 'flowYearStyle', 'flowYearStrokeOf', 'flowYearHoleCountOf',
        'flowYearHoleEdgeOf', 'flowYearHoleTarget', 'flowYearHoleSlots', 'flowYearOutlineEdges',
        'flowYearThumbCountOf', 'flowYearThumbTarget', 'flowYearThumbSlots',
        'waterfallFlowRects',
        'drawCollageBorder', 'puzzleProxyEdgeOf', 'srcPxW', 'srcPxH', 'puzzleProxyOf',
        'sw2', 'sh2', 'prewarmPuzzleProxies', '_pzBlurTmpOf',
        // 桌面专属：自由画板（多照片框自由排版）管线，插件端不做画板
        'boardRatioWH', 'boardResolveImage', 'drawPhotoFrame', 'renderBoard'
    ],
    // 桌面专属：风格内建文字编辑
    'engine-styles.js': ['styleTextOf', 'styleTextMeasure', 'run'],
    'style-params.js': [],
    'exif.js': [],
    // 插件专属 noParamStrip 是反方向，桌面 supportsOffset 尚未移植
    'style-caps.js': ['supportsOffset']
};

const abs = (p) => path.join(ROOT, p);
function fnNames(text) {
    return new Set(Array.from(text.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g), (m) => m[1]));
}

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
let bad = 0;

function report(msg) {
    if (CHECK) { console.error('[sync-plugin-presets] ' + msg); bad++; }
    else console.log('[sync-plugin-presets] ' + msg);
}

// 预设里的机身素材在桌面写成 assets/devices/<id>.webp；插件端素材由
// build-plugin-devices.js 生成为 devices/<id>.webp。只改 image 层的 src，其它字段逐字保留。
function rewriteDeviceAssetRefs(p) {
    for (const key of ['aiLayers', 'layers']) {
        const arr = p && p[key];
        if (!Array.isArray(arr)) continue;
        for (const l of arr) {
            if (!l || l.type !== 'image' || typeof l.src !== 'string') continue;
            const m = /^assets\/devices\/(.+)\.(png|jpe?g|webp)$/i.exec(l.src);
            if (!m) continue;
            if (fs.existsSync(path.join(ROOT, 'ps-plugin', 'devices', m[1] + '.webp'))) {
                l.src = 'devices/' + m[1] + '.webp';
            }
        }
    }
    return p;
}

// 预设清单 → 单个 JS 字面量。_fileName 是插件侧回查与记住参数用的稳定键。
function buildBundle() {
    const names = fs.readdirSync(PRESET_DIR).filter((n) => n.endsWith('.json')).sort();
    const list = names.map((n) => {
        const p = JSON.parse(fs.readFileSync(path.join(PRESET_DIR, n), 'utf8'));
        // 照片墙是桌面/手机专属：插件端没有多图选片，也不渲染 flow 布局。
        if (p && p.puzzle && p.puzzle.layout === 'flow') return null;
        rewriteDeviceAssetRefs(p);
        p._fileName = n.replace(/\.json$/, '');
        return p;
    }).filter(Boolean);
    return `window.QF_PRESETS = ${JSON.stringify(list)};\n`;
}

if (!fs.existsSync(PRESET_DIR)) {
    console.error('[sync-plugin-presets] 预设目录不存在: ' + PRESET_DIR);
    process.exit(1);
}

{
    const literal = buildBundle();
    const cur = fs.existsSync(BUNDLE) ? fs.readFileSync(BUNDLE, 'utf8') : '';
    if (cur !== literal) {
        if (CHECK) report('presets-bundle.js 不同步（请运行 npm run plugin:sync）');
        else { fs.writeFileSync(BUNDLE, literal, 'utf8'); console.log('[sync-plugin-presets] 写入 js/presets-bundle.js'); }
    }
}

// 公共模块必须逐字相同，否则同一份预设会在三端画出不同结果。
IDENTICAL.forEach(([src, dst, label]) => {
    const from = abs(src), to = abs(dst);
    if (!fs.existsSync(from)) {
        console.error('[sync-plugin-presets] 找不到源文件: ' + src);
        process.exit(1);
    }
    if (!fs.existsSync(to) || md5(from) !== md5(to)) {
        if (CHECK) report(label + ' 不同步（请运行 npm run plugin:sync）');
        else {
            fs.copyFileSync(from, to);
            console.log('[sync-plugin-presets] 复制 js/' + label);
        }
    }
});

// 有意裁剪的分支：不比哈希，但桌面新增的函数必须在插件端有对应实现或显式豁免，
// 防止「桌面改了、插件悄悄落后」这类只有真机才暴露的回归。
FORKS.forEach(([src, dst, label]) => {
    const from = abs(src), to = abs(dst);
    if (!fs.existsSync(from) || !fs.existsSync(to)) {
        report(label + ' 源文件缺失，无法做契约检查');
        return;
    }
    const desk = fnNames(fs.readFileSync(from, 'utf8'));
    const plugin = fnNames(fs.readFileSync(to, 'utf8'));
    const exempt = new Set(EXEMPT[label] || []);
    const drift = Array.from(desk).filter((n) => !plugin.has(n) && !exempt.has(n));
    if (drift.length) {
        report(label + ' 桌面有而插件没有的函数：' + drift.join(', ') + '（同步或加入 EXEMPT 并写明理由）');
    }
});

// 清单里漏了 script 标签，文件同步了也不会生效 —— 这条只能靠读 HTML 验。
{
    const html = fs.existsSync(INDEX) ? fs.readFileSync(INDEX, 'utf8') : '';
    const modules = [
        'app-stub.js', 'presets-bundle.js', 'style-params.js', 'style-caps.js',
        'border-params.js', 'text-params.js', 'color-space.js', 'qfs-img.js',
        'exif.js', 'focal-eq.js', 'app-ai-layers.js', 'device-schema.js', 'device-layouts.js',
        'device-bundle.js', 'device-panel.js', 'engine.js', 'engine-styles.js', 'main.js'
    ];
    const missing = modules.filter((name) => {
        const re = new RegExp('<script[^>]+src=["\']js\\/' + name.replace(/\./g, '\\.') + '["\']');
        return !re.test(html);
    });
    if (missing.length) {
        const msg = 'index.html 没有加载：' + missing.join(', ');
        if (CHECK) report(msg);
        else console.error('[sync-plugin-presets] ✗ ' + msg);
    }
}

if (CHECK) {
    if (bad) {
        console.error(`[sync-plugin-presets] ${bad} 项不同步，请先运行 npm run plugin:sync`);
        process.exit(1);
    }
    console.log('[sync-plugin-presets] 校验通过：插件端预设与图层渲染器均为最新');
} else {
    console.log('[sync-plugin-presets] 同步完成');
}
