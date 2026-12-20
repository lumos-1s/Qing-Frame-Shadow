'use strict';
/* 把桌面「机型卡片」库预编译成 PS 插件可用的静态数据。
 *
 * CEP 面板没有 Electron 主进程，不能像桌面端那样 api.listDevices() 读磁盘，
 * 所以这里与 tools/build-mobile-devices.js 用同一份 src/renderer/assets/devices
 * 真源 + src/shared/device-layouts.js 版式编译器，在构建期生成：
 *   - ps-plugin/js/device-bundle.js   window.QF_DEVICES（含三种版式的预编译模板）
 *   - ps-plugin/devices/<asset>.webp  机身图（PNG → WebP，体积约 1/10）
 *   - ps-plugin/devices/thumbs/<id>.webp  机型列表缩略图
 *
 * 机身图保留 alpha；WebP 在 CEP 12+（Chromium 89+）可直接用 <img>/Canvas 解码。
 *
 * 用法：
 *   node tools/build-plugin-devices.js          生成
 *   node tools/build-plugin-devices.js --check  只校验（不依赖 ffmpeg）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'renderer', 'assets', 'devices');
const OUT_JS = path.join(ROOT, 'ps-plugin', 'js', 'device-bundle.js');
const OUT_DIR = path.join(ROOT, 'ps-plugin', 'devices');
const THUMB_DIR = path.join(OUT_DIR, 'thumbs');
const CHECK = process.argv.includes('--check');

const Layouts = require(path.join(ROOT, 'src', 'shared', 'device-layouts.js'));
const Schema = require(path.join(ROOT, 'src', 'shared', 'device-schema.js'));
const { imageSizeOfBuffer } = require(path.join(ROOT, 'src', 'main', 'image-size.js'));

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

// 只读文件头取宽高（PNG / WebP 等）
function imageDimOf(buf) {
    const d = imageSizeOfBuffer(buf);
    return d && d.width > 0 && d.height > 0 ? { w: d.width, h: d.height } : null;
}

// ffmpeg 的 libwebp 编码器；-quality 88 在保留挖洞边缘的同时把 5MB PNG 压到几十 KB。
function toWebp(src, dst, maxEdge, quality) {
    const args = ['-y', '-loglevel', 'error', '-i', src];
    if (maxEdge > 0) {
        // 缩略图：长边不超过 maxEdge，保持宽高比（-2 保证偶数尺寸）。
        args.push('-vf', `scale='min(${maxEdge},iw)':-2`);
    }
    args.push('-c:v', 'libwebp', '-quality', String(quality), '-compression_level', '6', dst);
    const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
    if (r.error || r.status !== 0) {
        throw new Error('WebP 转换失败：' + src + '\n' + ((r.error && r.error.message) || r.stderr || ''));
    }
}

function rewriteLayers(layers, rel) {
    return (layers || []).map((l) => {
        if (!l || typeof l !== 'object') return l;
        if (String(l.type || '').toLowerCase() !== 'image') return l;
        return Object.assign({}, l, { src: rel });
    });
}

if (!fs.existsSync(SRC)) {
    console.error('[plugin-devices] 机型素材目录不存在：' + SRC);
    process.exit(1);
}

const devices = [];
const used = new Set();
const sourceOf = new Map();   // 插件端素材名 → 源文件绝对路径
const thumbSourceOf = new Map(); // 缩略图名 → 源文件绝对路径（优先没挖洞的原件）
const THUMB_ORIGIN_EXTS = ['-src.webp', '-src.png', '-src.jpg', '-src.jpeg'];

for (const file of fs.readdirSync(SRC).filter((f) => /\.json$/i.test(f)).sort()) {
    const id = file.replace(/\.json$/i, '');
    if (id.startsWith('_')) continue;
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(SRC, file), 'utf8')); } catch (_) { continue; }
    const variant = String(raw.variant || '').toLowerCase();
    if (variant === 'stack' || variant === 'side') continue;   // 变体由编译器现场生成
    const layers = Array.isArray(raw.layers) ? raw.layers
        : (Array.isArray(raw.aiLayers) ? raw.aiLayers : null);
    if (!layers || !layers.some((l) => l && l.type === 'photo')) continue;

    // 同一机身组的多个型号共用一张底图：优先信模板里 image 层写的那张。
    const hinted = layers.filter((l) => l && l.type === 'image' && l.src)
        .map((l) => path.basename(String(l.src)))[0] || '';
    let assetFile = hinted && fs.existsSync(path.join(SRC, hinted)) ? hinted : '';
    if (!assetFile) {
        for (const ext of ['.png', '.webp', '.jpg', '.jpeg']) {
            if (fs.existsSync(path.join(SRC, id + ext))) { assetFile = id + ext; break; }
        }
    }
    if (!assetFile) continue;
    const assetPath = path.join(SRC, assetFile);
    const buf = fs.readFileSync(assetPath);
    const size = imageDimOf(buf);
    if (!size || !(size.w > 0) || !(size.h > 0)) continue;

    const assetBase = assetFile.replace(/\.[^.]+$/, '');
    const assetName = assetBase + '.webp';
    sourceOf.set(assetName, assetPath);
    const assetRel = 'devices/' + assetName;
    const thumbRel = 'devices/thumbs/' + id + '.webp';
    used.add(assetName);
    used.add('thumbs/' + id + '.webp');
    // 机身素材的屏幕是「透明洞」，直接压成 WebP 会变成一块白屏（CEP 面板里就是空白）。
    // 桌面端缩略图用的是 -src 原件（屏幕没挖洞，黑玻璃 + 反光），插件也照此出图。
    const originName = THUMB_ORIGIN_EXTS.map((s) => assetBase + s)
        .find((n) => fs.existsSync(path.join(SRC, n)));
    thumbSourceOf.set('thumbs/' + id + '.webp', originName ? path.join(SRC, originName) : assetPath);

    const tpl = {
        templateName: raw.templateName || id,
        templateTag: raw.templateTag || '机型',
        canvasRatio: raw.canvasRatio || '2:3',
        layers: rewriteLayers(layers, assetRel)
    };
    const info = Schema.normalizeDevice(raw, id, { custom: false });
    const d = Object.assign({}, info, { size, thumb: thumbRel, asset: assetRel, template: tpl });
    // 与主进程同一套几何：经典之外再补三种版式（编译产物已带改写后的机身图路径）。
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

const header = '/* 生成物，勿手改：node tools/build-plugin-devices.js */\n';
const body = `window.QF_DEVICES = ${JSON.stringify(devices, null, 0)};\n`;
const out = header + body;

if (CHECK) {
    let bad = 0;
    const cur = fs.existsSync(OUT_JS) ? fs.readFileSync(OUT_JS, 'utf8') : '';
    if (cur !== out) {
        console.error('[plugin-devices] device-bundle.js 不同步（请运行 node tools/build-plugin-devices.js）');
        bad++;
    }
    for (const name of used) {
        const to = path.join(OUT_DIR, name);
        if (!fs.existsSync(to)) {
            console.error('[plugin-devices] 缺素材：devices/' + name);
            bad++;
            continue;
        }
        const from = thumbSourceOf.get(name) || sourceOf.get(path.basename(name));
        if (from && fs.statSync(to).mtimeMs < fs.statSync(from).mtimeMs) {
            console.error('[plugin-devices] 素材已过期：devices/' + name);
            bad++;
        }
    }
    if (bad) process.exit(1);
    console.log(`[plugin-devices] 校验通过：${devices.length} 台机型 / ${used.size} 个素材`);
    process.exit(0);
}

fs.mkdirSync(THUMB_DIR, { recursive: true });
let converted = 0;
const done = new Set();
for (const d of devices) {
    const to = path.join(OUT_DIR, path.basename(d.asset));
    const from = sourceOf.get(path.basename(d.asset)) || to.replace(/\.webp$/i, '.png');
    if (!fs.existsSync(from)) continue;
    if (!done.has(to)) {
        done.add(to);
        if (!fs.existsSync(to) || fs.statSync(to).mtimeMs < fs.statSync(from).mtimeMs) {
            // 源可能是 .webp（桌面素材）也可能是旧 .png；统一按插件端口径 q88 重新编码
            toWebp(from, to, 0, 88);
            converted++;
        }
    }
    // 缩略图按设备 id 生成：同机身组共用底图，但列表里每台都有自己的卡。
    // 源必须是没挖洞的 -src 原件，否则屏幕透明洞会在 WebP 里塌成白屏。
    const thumbTo = path.join(THUMB_DIR, d.id + '.webp');
    const thumbFrom = thumbSourceOf.get('thumbs/' + d.id + '.webp') || from;
    toWebp(thumbFrom, thumbTo, 240, 80);
    converted++;
}
fs.writeFileSync(OUT_JS, out);
let bytes = 0;
for (const name of used) bytes += fs.statSync(path.join(OUT_DIR, name)).size;
console.log(`[plugin-devices] 生成 ${devices.length} 台机型 / ${used.size} 个素材 → ps-plugin/`
    + `（${(bytes / 1048576).toFixed(2)} MB，本次转换 ${converted} 张）`);
