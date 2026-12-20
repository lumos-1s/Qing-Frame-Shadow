'use strict';
/* 机型素材 PNG → WebP（q95，保留 Alpha），并改写 JSON 引用。
 *
 * 为什么缩略图 -thumb.png 不转：主进程用 Electron nativeImage 生成/刷新缩略图，
 * nativeImage 不支持 WebP；缩略图总计只有 2MB 左右，保留 PNG 最省事。
 * 但本机入库时若先用挖洞主图生成了缩略图，再转 WebP 只刷 mtime 会把空屏永久固化；
 * 因此本轮转换过的机型会用 ffmpeg 直接从新原件重生成缩略图（再统一刷 mtime）。
 * 主图 <id>.png 与原件 <id>-src.png 转成 .webp（渲染层 / 重框预览由 Chromium 解码），
 * 实测 4.5MB PNG → 约 0.5MB，Alpha 通道无损。
 *
 * 用法：node tools/device-webp.js [--check]
 *   --check 只报告还有哪些 PNG / PNG 引用未转换（不写文件）。
 * 依赖：ffmpeg（在 PATH 上，或设置环境变量 FFMPEG 指向可执行文件）。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { imageSize } = require('../src/main/image-size.js');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'renderer', 'assets', 'devices');
const PRESETS = path.join(ROOT, 'shared', 'presets');
const CHECK = process.argv.includes('--check');
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const QUALITY = 95;
const LEVEL = 4;

const toPosix = (p) => p.replace(/\\/g, '/');
const walkJson = (dir) => {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => path.join(dir, f));
};

// 需要转换的 PNG：<id>.png 与 <id>-src.png；-thumb.png 保留
const pngs = fs.existsSync(SRC)
    ? fs.readdirSync(SRC).filter((f) => f.endsWith('.png') && !/-thumb\.png$/i.test(f)).sort()
    : [];

if (CHECK) {
    let bad = 0;
    for (const f of pngs) {
        console.error('[device-webp] 仍有未转换 PNG: ' + f);
        bad++;
    }
    for (const p of walkJson(SRC).concat(walkJson(PRESETS))) {
        const s = fs.readFileSync(p, 'utf8');
        const m = s.match(/"src"\s*:\s*"assets\/devices\/[^"]+\.png"/g);
        if (m) { console.error('[device-webp] PNG 引用未改写: ' + toPosix(path.relative(ROOT, p)) + ' (' + m.length + ')'); bad++; }
    }
    if (bad) process.exit(1);
    console.log('[device-webp] 校验通过：机型素材均为 WebP（缩略图保留 PNG）');
    process.exit(0);
}

if (!pngs.length) {
    console.log('[device-webp] 没有需要转换的 PNG（已全部为 WebP）');
} else {
    const probe = spawnSync(FFMPEG, ['-version'], { encoding: 'utf8' });
    if (probe.error || probe.status !== 0) {
        console.error('[device-webp] 找不到 ffmpeg：请安装后重试，或设置 FFMPEG 环境变量');
        process.exit(1);
    }
}

let before = 0, after = 0, converted = 0, skipped = 0;
const convertedIds = new Set();
for (const f of pngs) {
    const src = path.join(SRC, f);
    const dst = path.join(SRC, f.replace(/\.png$/i, '.webp'));
    const srcStat = fs.statSync(src);
    // 同事/旧版可能已经转好：只有 webp 存在且比 png 新时才跳过
    if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= srcStat.mtimeMs) {
        try { fs.unlinkSync(src); } catch (_) { /* 下次再清 */ }
        skipped++;
        continue;
    }
    const tmp = dst + '.tmp.webp';
    const r = spawnSync(FFMPEG, [
        '-y', '-loglevel', 'error', '-i', src,
        '-c:v', 'libwebp', '-quality', String(QUALITY),
        '-compression_level', String(LEVEL), '-pix_fmt', 'yuva420p',
        tmp
    ], { encoding: 'utf8' });
    if (r.error || r.status !== 0) {
        console.error('[device-webp] 转换失败 ' + f + ': ' + ((r.error && r.error.message) || r.stderr || '').trim());
        try { fs.unlinkSync(tmp); } catch (_) { /* none */ }
        process.exit(1);
    }
    const dimSrc = imageSize(src);
    const dimDst = imageSize(tmp);
    if (!dimDst || !dimSrc || dimDst.width !== dimSrc.width || dimDst.height !== dimSrc.height) {
        console.error('[device-webp] 尺寸校验失败 ' + f + ' ' + JSON.stringify({ dimSrc, dimDst }));
        try { fs.unlinkSync(tmp); } catch (_) { /* none */ }
        process.exit(1);
    }
    fs.renameSync(tmp, dst);
    fs.unlinkSync(src);
    before += srcStat.size;
    after += fs.statSync(dst).size;
    converted++;
    convertedIds.add(f.replace(/\.png$/i, ''));
}

// 缩略图 mtime 必须 ≥ 素材/原件：deviceThumbOf 靠 mtime 判断是否需要重缩；
// 否则打包后可能拿 nativeImage 去读 .webp（读不出）而退回整图。
// 本轮转换过的机型还要真正重生成缩略图：旧 thumb 可能是从挖洞主图缩的（屏幕空白），
// 只刷 mtime 会把坏图钉死。nativeImage 读不了 WebP，这里用 ffmpeg 解码原件到 200px PNG。
const THUMB_EDGE = 200;
const thumbTouchedAt = new Date();
let thumbs = 0, thumbRegen = 0, thumbFail = 0;
for (const f of fs.readdirSync(SRC).filter((x) => /-thumb\.png$/i.test(x))) {
    const out = path.join(SRC, f);
    const id = f.replace(/-thumb\.png$/i, '');
    if (convertedIds.has(id)) {
        const origin = path.join(SRC, id + '-src.webp');
        const main = path.join(SRC, id + '.webp');
        const from = fs.existsSync(origin) ? origin : (fs.existsSync(main) ? main : null);
        if (from) {
            const dim = imageSize(from);
            const k = dim ? Math.min(1, THUMB_EDGE / Math.max(dim.width, dim.height)) : 1;
            const w = Math.max(1, Math.round((dim ? dim.width : THUMB_EDGE) * k));
            const h = Math.max(1, Math.round((dim ? dim.height : THUMB_EDGE) * k));
            const tmp = out + '.tmp.png';
            const r = spawnSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', from,
                '-vf', 'scale=' + w + ':' + h, '-pix_fmt', 'rgba', tmp], { encoding: 'utf8' });
            if (r.status === 0 && fs.existsSync(tmp)) {
                fs.renameSync(tmp, out); // 覆盖旧缩略图，不删文件
                thumbRegen++;
            } else {
                thumbFail++;
                console.error('[device-webp] 缩略图重生成失败 ' + f + ': ' + ((r.error && r.error.message) || r.stderr || '').trim());
            }
        }
    }
    try { fs.utimesSync(out, thumbTouchedAt, thumbTouchedAt); thumbs++; } catch (_) { /* ignore */ }
}

// 改写 JSON 引用：设备模板 + 引用机身素材的预设
let jsonFiles = 0, refs = 0;
for (const p of walkJson(SRC).concat(walkJson(PRESETS))) {
    const raw = fs.readFileSync(p, 'utf8');
    if (!/assets\/devices\/[^"]+\.png/.test(raw)) continue;
    const next = raw.replace(/("src"\s*:\s*"assets\/devices\/[^"]+)\.png"/g, '$1.webp"');
    if (next !== raw) {
        refs += (raw.match(/"src"\s*:\s*"assets\/devices\/[^"]+\.png"/g) || []).length;
        fs.writeFileSync(p, next);
        jsonFiles++;
    }
}

console.log(`[device-webp] 转换 ${converted} 张（跳过 ${skipped} 张）：${(before / 1048576).toFixed(1)} MB → ${(after / 1048576).toFixed(1)} MB` +
    `（省 ${((before - after) / 1048576).toFixed(1)} MB）· 缩略图重生成 ${thumbRegen} 张 / 失败 ${thumbFail} 张 · 保留 PNG ${thumbs} 张 · 改写 ${jsonFiles} 个 JSON / ${refs} 处引用`);
