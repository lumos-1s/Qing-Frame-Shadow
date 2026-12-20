'use strict';
/* 把桌面「机型卡片」库预编译成手机端可用的静态数据。
 *
 * 为什么要在构建期编译：
 * - 桌面端 list-devices 由主进程读 JSON、补版式、生成缩略图；手机没有主进程。
 * - 版式（经典 / 上下拼 / 上下拼·左机右文 / 左右拼）是纯几何，直接复用
 *   src/shared/device-layouts.js，在这里编译好塞进 device-bundle.js。
 * - 机身素材（.webp，旧素材兼容 .png）一并复制到 mobile/www/devices/，模板里的 src 改成手机相对路径。
 *
 * 用法：
 *   node tools/build-mobile-devices.js           生成
 *   node tools/build-mobile-devices.js --check   只校验（CI / mobile:check）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'renderer', 'assets', 'devices');
const OUT_JS = path.join(ROOT, 'mobile', 'www', 'js', 'device-bundle.js');
const OUT_DIR = path.join(ROOT, 'mobile', 'www', 'devices');
const CHECK = process.argv.includes('--check');

const Layouts = require(path.join(ROOT, 'src', 'shared', 'device-layouts.js'));
const Schema = require(path.join(ROOT, 'src', 'shared', 'device-schema.js'));
const { imageSizeOfBuffer } = require(path.join(ROOT, 'src', 'main', 'image-size.js'));

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

// 只读文件头取宽高（PNG / WebP 等），不必把整张图解进内存。
function imageDimOf(buf) {
    const d = imageSizeOfBuffer(buf);
    return d && d.width > 0 && d.height > 0 ? { w: d.width, h: d.height } : null;
}

function rewriteLayers(layers, rel) {
    return (layers || []).map((l) => {
        if (!l || typeof l !== 'object') return l;
        if (String(l.type || '').toLowerCase() !== 'image') return l;
        return Object.assign({}, l, { src: rel });
    });
}

const devices = [];
const assets = new Map();   // 文件名 → 源绝对路径
const used = new Set();

const files = fs.readdirSync(SRC).filter((f) => /\.json$/i.test(f)).sort();
for (const file of files) {
    const id = file.replace(/\.json$/i, '');
    if (id.startsWith('_')) continue;
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(SRC, file), 'utf8')); } catch (_) { continue; }
    const variant = String(raw.variant || '').toLowerCase();
    if (variant === 'stack' || variant === 'side') continue;   // 变体由编译器现场生成
    const layers = Array.isArray(raw.layers) ? raw.layers
        : (Array.isArray(raw.aiLayers) ? raw.aiLayers : null);
    if (!layers || !layers.some((l) => l && l.type === 'photo')) continue;

    // 素材：优先信模板 image 层写的那张（同机身组会共用一张底图）。
    const hinted = layers.filter((l) => l && l.type === 'image' && l.src)
        .map((l) => path.basename(String(l.src)))[0] || '';
    let assetFile = hinted && fs.existsSync(path.join(SRC, hinted)) ? hinted : '';
    if (!assetFile) {
        for (const ext of ['.png', '.webp', '.jpg', '.jpeg', '.svg']) {
            if (fs.existsSync(path.join(SRC, id + ext))) { assetFile = id + ext; break; }
        }
    }
    if (!assetFile) continue;
    const assetPath = path.join(SRC, assetFile);
    if (!fs.existsSync(assetPath)) continue;
    const buf = fs.readFileSync(assetPath);
    const size = imageDimOf(buf);
    if (!size || !(size.w > 0) || !(size.h > 0)) continue;
    assets.set(assetFile, assetPath);
    used.add(assetFile);

    const rel = 'devices/' + assetFile;
    const tpl = {
        templateName: raw.templateName || id,
        templateTag: raw.templateTag || '机型',
        canvasRatio: raw.canvasRatio || '2:3',
        layers: rewriteLayers(layers, rel)
    };
    const info = Schema.normalizeDevice(raw, id, { custom: false });
    const d = Object.assign({}, info, {
        size,
        thumb: rel,
        asset: rel,
        template: tpl
    });
    // 与主进程同一套几何：经典之外再补三种版式。
    Layouts.attachLayouts([d], []);
    devices.push({
        id: d.id, name: d.name, brand: d.brand, model: d.model, color: d.color,
        category: d.category, group: d.group, body: d.body, aliases: d.aliases,
        size: d.size, thumb: d.thumb, asset: d.asset,
        template: d.template,
        stackTemplate: d.stackTemplate || null,
        stackTemplateAside: d.stackTemplateAside || null,
        sideTemplate: d.sideTemplate || null
    });
}

const header = '/* 生成物，勿手改：node tools/build-mobile-devices.js */\n';
const body = `window.QF_DEVICES = ${JSON.stringify(devices, null, 0)};\n`;
const out = header + body;

let bad = 0;
if (CHECK) {
    const old = fs.existsSync(OUT_JS) ? fs.readFileSync(OUT_JS, 'utf8') : '';
    if (old !== out) {
        console.error(`[mobile-devices] 不同步: ${path.relative(ROOT, OUT_JS)}（运行 node tools/build-mobile-devices.js）`);
        bad++;
    }
    for (const [name, from] of assets) {
        const to = path.join(OUT_DIR, name);
        if (!fs.existsSync(to) || md5(fs.readFileSync(to)) !== md5(fs.readFileSync(from))) {
            console.error(`[mobile-devices] 缺素材或内容不同步: devices/${name}`);
            bad++;
        }
    }
    if (fs.existsSync(OUT_DIR)) {
        for (const f of fs.readdirSync(OUT_DIR)) {
            if (!assets.has(f)) {
                console.error(`[mobile-devices] 手机端有多余的过期素材: devices/${f}`);
                bad++;
            }
        }
    }
    if (bad) process.exit(1);
    console.log(`[mobile-devices] 校验通过：${devices.length} 台机型 / ${assets.size} 张素材`);
    process.exit(0);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
// 目录里不再被引用的旧素材（例如 PNG 改成 WebP 后的旧 devices/*.png）直接删掉
for (const f of fs.readdirSync(OUT_DIR)) {
    if (!assets.has(f)) {
        fs.unlinkSync(path.join(OUT_DIR, f));
        console.log(`[mobile-devices] 删除过期素材 devices/${f}`);
    }
}
for (const [name, from] of assets) {
    const to = path.join(OUT_DIR, name);
    const src = fs.readFileSync(from);
    if (fs.existsSync(to) && md5(fs.readFileSync(to)) === md5(src)) continue;
    fs.copyFileSync(from, to);
    console.log(`[mobile-devices] 复制 devices/${name}`);
}
fs.writeFileSync(OUT_JS, out);
console.log(`[mobile-devices] 生成 ${devices.length} 台机型 / ${assets.size} 张素材 → ${path.relative(ROOT, OUT_JS)}`);
