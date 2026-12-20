'use strict';
// 把桌面端的「引擎 + 预设」同步到手机版 www/，保证两边算法只有一份真源。
// 用法：
//   node tools/sync-mobile-engine.js          同步（覆盖）
//   node tools/sync-mobile-engine.js --check  只校验，有差异退出 1（CI 用）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const MOBILE = path.join(ROOT, 'mobile', 'www');
const CHECK = process.argv.includes('--check');

// 引擎与纯算法模块：手机端后续按需要加载，这里先保证文件到位。
const JS_FILES = [
    'engine.js',
    'engine-styles.js',
    'app-ai-layers.js',
    'presets.js',
    'style-caps.js',
    'style-params.js',
    'exif.js',
    'focal-eq.js',
    'qfs-img.js',
    'app-grade.js',
    'app-acr.js',
    'app-histogram.js',
    'app-clip.js',
    'app-auto-grade.js',
    'app-puzzle.js',
    'app-crop.js',
    'app-export.js',
    'app-state.js',
    'app-render.js',
    'app-view.js',
    'app-elements.js',
    'app-templates.js',
    'app-sync.js',
    'app-grade-presets.js',
    'app-mask.js',
    'app-mix.js',
    'app-curve.js',
    'app-color-grade.js',
    'app-acr-shadows.js',
    'app-xmp.js'
];

const PAIRS = [
    ...JS_FILES.map((f) => [path.join(ROOT, 'src', 'renderer', 'js', f), path.join(MOBILE, 'js', f)]),
    [path.join(ROOT, 'src', 'shared', 'color-space.js'), path.join(MOBILE, 'js', 'color-space.js')],
    // 机型卡片：版式编译器与 EXIF↔机型匹配都是纯函数，手机端直接复用。
    [path.join(ROOT, 'src', 'shared', 'device-layouts.js'), path.join(MOBILE, 'js', 'device-layouts.js')],
    [path.join(ROOT, 'src', 'shared', 'device-schema.js'), path.join(MOBILE, 'js', 'device-schema.js')],
    [path.join(ROOT, 'mobile', 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js'), path.join(MOBILE, 'js', 'capacitor.js')],
    [path.join(ROOT, 'mobile', 'node_modules', 'libraw-wasm', 'dist', 'index.js'), path.join(MOBILE, 'js', 'raw', 'index.js')],
    [path.join(ROOT, 'mobile', 'node_modules', 'libraw-wasm', 'dist', 'worker.js'), path.join(MOBILE, 'js', 'raw', 'worker.js')],
    [path.join(ROOT, 'mobile', 'node_modules', 'libraw-wasm', 'dist', 'libraw.js'), path.join(MOBILE, 'js', 'raw', 'libraw.js')],
    [path.join(ROOT, 'mobile', 'node_modules', 'libraw-wasm', 'dist', 'libraw.wasm'), path.join(MOBILE, 'js', 'raw', 'libraw.wasm')]
];

// 从桌面 app.js 直接求值出默认模板，避免手机端另写一份造成漂移。
function defaultTemplateLiteral() {
    const code = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'js', 'app.js'), 'utf8');
    const sandbox = {
        window: { App: {}, addEventListener() {} },
        document: { addEventListener() {} },
        localStorage: { getItem() { return null; }, setItem() {} },
        console, setTimeout, clearTimeout
    };
    vm.runInNewContext(code, sandbox);
    return `window.QF_DEFAULT_TEMPLATE = ${JSON.stringify(sandbox.window.App.defaultTemplate())};\n`;
}

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
let bad = 0;

for (const [from, to] of PAIRS) {
    if (!fs.existsSync(from)) {
        console.error(`[sync-mobile-engine] 源文件不存在: ${path.relative(ROOT, from)}`);
        bad++;
        continue;
    }
    if (fs.existsSync(to) && md5(from) === md5(to)) continue;
    if (CHECK) {
        console.error(`[sync-mobile-engine] 不同步: ${path.relative(ROOT, to)}`);
        bad++;
        continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    console.log(`[sync-mobile-engine] 复制 ${path.relative(ROOT, to)}`);
}

// 预设 JSON 随包内置（封面图较大，第一版不复制）
// ACR 色表 / 阴影系数：桌面从主进程读 shared/acr，手机端没有主进程，
// 把原始 bin 放进 www/acr，由 js/acr-data.js 用 fetch + DecompressionStream 读。
{
    const acrSrc = path.join(ROOT, 'shared', 'acr');
    const acrDst = path.join(MOBILE, 'acr');
    for (const name of ['cr-tables.bin', 'cr-shadows.bin']) {
        const from = path.join(acrSrc, name);
        const to = path.join(acrDst, name);
        if (!fs.existsSync(from)) {
            console.error(`[sync-mobile-engine] 源文件不存在: shared/acr/${name}`);
            bad++;
            continue;
        }
        if (fs.existsSync(to) && md5(from) === md5(to)) continue;
        if (CHECK) {
            console.error(`[sync-mobile-engine] 色表不同步: acr/${name}`);
            bad++;
            continue;
        }
        fs.mkdirSync(acrDst, { recursive: true });
        fs.copyFileSync(from, to);
        console.log(`[sync-mobile-engine] 复制 acr/${name}`);
    }
}

const presetSrc = path.join(ROOT, 'shared', 'presets');
const presetDst = path.join(MOBILE, 'presets');
const srcPresetNames = new Set();
// 桌面预设的机身素材写成 assets/devices/<id>.webp；手机端素材在 mobile/www/devices/<id>.webp。
// 复制/打包到手机端时把 image 层的 src 前缀改写成手机端相对路径。
function adaptMobilePreset(p) {
    for (const key of ['aiLayers', 'layers']) {
        const arr = p && p[key];
        if (!Array.isArray(arr)) continue;
        for (const l of arr) {
            if (!l || l.type !== 'image' || typeof l.src !== 'string') continue;
            l.src = l.src.replace(/^assets\/devices\//, 'devices/');
        }
    }
    return p;
}
if (fs.existsSync(presetSrc)) {
    for (const name of fs.readdirSync(presetSrc).filter((n) => n.endsWith('.json'))) {
        srcPresetNames.add(name);
        const from = path.join(presetSrc, name);
        const to = path.join(presetDst, name);
        const raw = fs.readFileSync(from, 'utf8');
        const adapted = raw.replace(/("src"\s*:\s*")assets\/devices\//g, '$1devices/');
        if (fs.existsSync(to) && fs.readFileSync(to, 'utf8') === adapted) continue;
        if (CHECK) {
            console.error(`[sync-mobile-engine] 预设不同步: ${name}`);
            bad++;
            continue;
        }
        fs.mkdirSync(presetDst, { recursive: true });
        fs.writeFileSync(to, adapted, 'utf8');
    }
}
// 删掉的边框不能只从桌面消失：手机端目录是生成物，多出来的 JSON 一律清掉。
if (fs.existsSync(presetDst)) {
    for (const name of fs.readdirSync(presetDst).filter((n) => n.endsWith('.json'))) {
        if (srcPresetNames.has(name)) continue;
        if (CHECK) {
            console.error(`[sync-mobile-engine] 手机端有真源里不存在的预设: ${name}`);
            bad++;
            continue;
        }
        fs.unlinkSync(path.join(presetDst, name));
        console.log(`[sync-mobile-engine] 删除过期预设 ${name}`);
    }
}

// 预设打包成单个 JS，手机端一次读取，避免 91 次 fetch
{
    const src = path.join(presetSrc);
    const names = fs.existsSync(src) ? fs.readdirSync(src).filter((n) => n.endsWith('.json')).sort() : [];
    const list = names.map((n) => adaptMobilePreset(JSON.parse(fs.readFileSync(path.join(src, n), 'utf8'))));
    list.forEach((p, i) => { p._fileName = names[i].replace(/\.json$/, ''); });
    const literal = `window.QF_PRESETS = ${JSON.stringify(list)};\n`;
    const to = path.join(MOBILE, 'js', 'presets-bundle.js');
    const cur = fs.existsSync(to) ? fs.readFileSync(to, 'utf8') : '';
    if (cur !== literal) {
        if (CHECK) { console.error('[sync-mobile-engine] presets-bundle.js 不同步'); bad++; }
        else fs.writeFileSync(to, literal, 'utf8');
    }
}

// 预设封面与分类数据：手机端按分类筛选，封面路径改成 c00.webp 形式
{
    const coverSrc = path.join(ROOT, 'src', 'renderer', 'assets', 'preset-wall', 'covers');
    const coverDst = path.join(MOBILE, 'covers');
    if (fs.existsSync(coverSrc)) {
        for (const name of fs.readdirSync(coverSrc)) {
            const from = path.join(coverSrc, name), to = path.join(coverDst, name);
            if (fs.existsSync(to) && md5(from) === md5(to)) continue;
            if (CHECK) { console.error(`[sync-mobile-engine] 封面不同步: ${name}`); bad++; continue; }
            fs.mkdirSync(coverDst, { recursive: true });
            fs.copyFileSync(from, to);
        }
    }
    const wallFile = path.join(ROOT, 'src', 'renderer', 'assets', 'preset-wall', 'preset-wall-data.js');
    if (fs.existsSync(wallFile)) {
        const sandbox = { window: {} };
        vm.runInNewContext(fs.readFileSync(wallFile, 'utf8'), sandbox);
        const wall = sandbox.window.PRESET_WALL || { items: [] };
        (wall.items || []).forEach((it) => { it.cover = 'covers/' + path.basename(String(it.cover || '')); });
        const literal = `window.QF_WALL = ${JSON.stringify(wall)};\n`;
        const to = path.join(MOBILE, 'js', 'wall-data.js');
        const cur = fs.existsSync(to) ? fs.readFileSync(to, 'utf8') : '';
        if (cur !== literal) {
            if (CHECK) { console.error('[sync-mobile-engine] wall-data.js 不同步'); bad++; }
            else fs.writeFileSync(to, literal, 'utf8');
        }
    }
}

// 手机版版本清单：mobile/version.json 是发布到 GitHub 的远端清单（含 APK 的 SHA-512）。
// 内置到 APK 的那份必须把 sha512 清空：APK 的哈希写进 APK 本身是循环依赖，
// 永远对不上；App 只从远端读校验值，本地副本仅作版本基线。
{
    const from = path.join(ROOT, 'mobile', 'version.json');
    const to = path.join(MOBILE, 'version.json');
    if (fs.existsSync(from)) {
        const remote = JSON.parse(fs.readFileSync(from, 'utf8'));
        remote.sha512 = '';
        const text = JSON.stringify(remote, null, 2) + '\n';
        const cur = fs.existsSync(to) ? fs.readFileSync(to, 'utf8') : '';
        if (cur !== text) {
            if (CHECK) { console.error('[sync-mobile-engine] version.json 不同步（内置副本应清空 sha512）'); bad++; }
            else fs.writeFileSync(to, text, 'utf8');
        }
    }
}

// 默认模板也从桌面求值生成
{
    const literal = defaultTemplateLiteral();
    const to = path.join(MOBILE, 'js', 'default-template.js');
    const cur = fs.existsSync(to) ? fs.readFileSync(to, 'utf8') : '';
    if (cur !== literal) {
        if (CHECK) { console.error('[sync-mobile-engine] default-template.js 不同步'); bad++; }
        else fs.writeFileSync(to, literal, 'utf8');
    }
}

// 图层边框的渲染器必须在引擎之前加载：engine.js 的图层分支查 window.AiLayers，
// 只同步文件却漏了 script 标签，会悄悄退回普通模板（照片位置全变）。
{
    const index = path.join(MOBILE, 'index.html');
    const html = fs.existsSync(index) ? fs.readFileSync(index, 'utf8') : '';
    const wired = /<script[^>]+src=["']js\/app-ai-layers\.js["']/.test(html);
    if (!wired) {
        const msg = 'index.html 没有加载 js/app-ai-layers.js（图层边框会渲染成普通模板）';
        if (CHECK) { console.error('[sync-mobile-engine] ' + msg); bad++; }
        else console.error('[sync-mobile-engine] ✗ ' + msg);
    }
}

// RAW 回归用例曾经把一份 31MB 样本拷进 www，打包时被 cap sync 一起带进原生工程。
// 同步时清掉这类临时文件（--check 下直接报错），保证安装包不再夹带测试素材。
for (const name of fs.readdirSync(MOBILE)) {
    if (!/^\.tmp-/.test(name)) continue;
    const p = path.join(MOBILE, name);
    if (!fs.statSync(p).isFile()) continue;
    if (CHECK) {
        console.error(`[sync-mobile-engine] 手机目录残留临时文件: ${name}`);
        bad++;
    } else {
        fs.unlinkSync(p);
        console.log(`[sync-mobile-engine] 清理 ${name}`);
    }
}

if (CHECK) {
    if (bad) {
        console.error(`[sync-mobile-engine] ${bad} 个文件不同步，请先运行 npm run mobile:sync`);
        process.exit(1);
    }
    console.log('[sync-mobile-engine] 校验通过：手机端引擎与桌面端一致');
} else {
    console.log('[sync-mobile-engine] 同步完成');
}
