// 机型文件的删除：哪些 json、哪些素材该跟着走。
//
// 抽出来是因为两件很容易搞错的事：
// ① 素材文件名不是 id.png——同机身组（尼康 D7000/D7100/D7200）共用 nikon-d7000.png，
//    原件叫 nikon-d7000-src.png。按 id 硬拼会删错人、留孤儿。
// ② 共用图不能跟着一台走：删 D7000 时 body 还挂在 D7100/D7200 上，必须留；
//    删最后一台同机身机型时才回收 body 与它的原件。
//
// 纯 fs，不碰 Electron：tools 里可以直接对一个临时目录跑，验证「删谁、留谁」。
'use strict';

const fs = require('fs');
const path = require('path');
// 版式变体必须和主进程共用同一张表：新加一种版式（side）而这里只认 stack，
// 删机型时那份 JSON 会被留在安装目录里，变成一张永远挂不上机型的孤儿卡。
const { VARIANTS } = require('./device-stack');
const IMG_EXTS = ['.png', '.svg', '.webp', '.jpg', '.jpeg'];

const readJson = (p) => {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
};

// 模板实际用的素材文件名。老模板（自建机型的 device.png 占位）按 <id>.<ext> 回退。
function assetOf(dir, id, tpl) {
    const layers = tpl && Array.isArray(tpl.layers) ? tpl.layers : [];
    const img = layers.find((l) => l && l.type === 'image' && l.src);
    const m = img ? String(img.src).match(/^(?:assets\/devices\/)?([^/\\]+)$/) : null;
    if (m && m[1] && m[1] !== 'device.png') return m[1];
    for (const ext of IMG_EXTS) {
        if (fs.existsSync(path.join(dir, id + ext))) return id + ext;
    }
    return '';
}

// 删除一台机型时要一起清掉的 json：它自己 + 同 group 的版式变体（上下拼 / 左右拼）。
function variantsOf(dir, safe, tpl) {
    const group = tpl && tpl.group ? String(tpl.group) : safe;
    const out = [safe];
    let files = [];
    try { files = fs.readdirSync(dir); } catch (_) { return out; }
    for (const f of files) {
        if (!/\.json$/i.test(f)) continue;
        const fid = f.replace(/\.json$/i, '');
        if (fid === safe) continue;
        const t = readJson(path.join(dir, f));
        if (!t) continue;
        if (VARIANTS.indexOf(String(t.variant || '').toLowerCase()) < 0) continue;
        if (String(t.group || '') !== group) continue;
        out.push(fid);
    }
    return out;
}

// 只算出「删完之后哪些素材没人用了」，不改文件。返回 { victims, doomed, kept }。
// doomed/kept 里都是 { base, holders }，方便测试断言。
function planDeviceDelete(dir, safe) {
    const self = readJson(path.join(dir, safe + '.json'));
    const victims = variantsOf(dir, safe, self);
    const usedBy = new Map();   // 素材文件名 → 引用它的 json id 集合
    let files = [];
    try { files = fs.readdirSync(dir); } catch (_) { files = []; }
    for (const f of files) {
        if (!/\.json$/i.test(f)) continue;
        const fid = f.replace(/\.json$/i, '');
        const tpl = readJson(path.join(dir, f));
        if (!tpl) continue;
        const base = assetOf(dir, fid, tpl);
        if (!base) continue;
        if (!usedBy.has(base)) usedBy.set(base, new Set());
        usedBy.get(base).add(fid);
    }
    const doomed = [];
    const kept = [];
    const seen = new Set();
    for (const fid of victims) {
        const tpl = fid === safe ? self : readJson(path.join(dir, fid + '.json'));
        const base = assetOf(dir, fid, tpl || {});
        if (!base || seen.has(base)) continue;
        seen.add(base);
        const holders = Array.from(usedBy.get(base) || []);
        const left = holders.filter((x) => victims.indexOf(x) < 0);
        const entry = { base, holders, left };
        if (left.length) kept.push(entry);
        else doomed.push(entry);
    }
    return { victims, doomed, kept };
}

// 执行删除。返回 { ok, removed, victims, keptAssets }。
function deleteDeviceFiles(dir, safe) {
    const plan = planDeviceDelete(dir, safe);
    const removed = [];
    for (const fid of plan.victims) {
        try { fs.unlinkSync(path.join(dir, fid + '.json')); removed.push(fid + '.json'); } catch (_) { /* 已经不在 */ }
    }
    for (const entry of plan.doomed) {
        try { fs.unlinkSync(path.join(dir, entry.base)); removed.push(entry.base); } catch (_) { /* 已不在 */ }
        const stem = entry.base.replace(/\.[^.]+$/, '');
        for (const srcName of [stem + '-src.png', stem + '-src.webp']) {
            try { fs.unlinkSync(path.join(dir, srcName)); removed.push(srcName); } catch (_) { /* 没有原件 */ }
        }
        try { fs.unlinkSync(path.join(dir, stem + '-thumb.png')); removed.push(stem + '-thumb.png'); } catch (_) { /* 没生成过缩略图 */ }
    }
    return { ok: true, removed, victims: plan.victims, keptAssets: plan.kept.map((x) => x.base) };
}

module.exports = { planDeviceDelete, deleteDeviceFiles, assetOf, IMG_EXTS };
