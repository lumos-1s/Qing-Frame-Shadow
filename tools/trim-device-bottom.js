// 给已有设备素材统一裁掉底部浅色残影（复用 device-ingest --trim-bottom 的算法）。
//
// 背景：白底商品图机身下方常带一条接触投影/羽化浅色边，抠白底后会留成一条浅灰细线。
// 算法见 tools/matting-core.js 的 trimBottom()：按暗色机身底缘裁剪 alpha，只适用于
// 底缘为暗色的黑色机身；白色/银色机身检测到的暗边覆盖率低，自动跳过不动文件。
//
// 用法：
//   node tools/trim-device-bottom.js [--dry-run] [--ids id1,id2] [--all]
//                                    [--sync] [--shot] [--force]
//   - 默认处理 src/renderer/assets/devices 下全部黑色机身相机（排除已裁过的 6D/70D/Z6III、
//     白/银色机身 R50/A6000-silver、以及 DJI/Insta360 等 Vlog 设备），
//     --all 才包含这些被排除的；--ids 可显式指定任意 id。
//   - --dry-run 只统计会裁掉多少像素，不写文件。
//   - --sync    修改后同步移动端/插件三端资源并跑门禁（同 device-ingest 的同步链）。
//   - --shot    额外渲染真管线预览图（.tmp/<id>-classic.png / -stack.png）。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PNG } = require('pngjs');

const ROOT = path.join(__dirname, '..');
const DEV = path.join(ROOT, 'src', 'renderer', 'assets', 'devices');
const TMP = path.join(ROOT, '.tmp');
const matting = require(path.join(__dirname, 'matting-core.js'));
const DONE = ['canon-eos-6d', 'canon-eos-70d', 'nikon-z6iii'];
// 白/银色机身（底缘不是暗像素，裁了会咬坏机身）
const NON_BLACK_CAMERAS = ['canon-eos-r50', 'sony-a6000-silver'];
// Vlog 设备默认不走暗边裁剪；以下两款机身底部被接触投影包裹（且白款为白机身），
// 按实测轮廓改用圆角矩形底帽裁掉整块投影椭圆（像素坐标对 -src.png 与 .png 通用）。
const BOTTOM_CAP = {
    'insta360-luna-ultra': { straightY: 813, xL: 67, xR: 231, bottomY: 828 },
    'insta360-luna-ultra-white': { straightY: 811, xL: 63, xR: 236, bottomY: 832 }
};
const isNonCamera = (id) => /^(dji|insta360)-/.test(id);

function hasFlag(name) { return process.argv.includes('--' + name); }
function opt(name, def) {
    const i = process.argv.indexOf('--' + name);
    return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
}

function applyCut(d, W, H, colCut) {
    let removed = 0;
    for (let x = 0; x < W; x++) {
        const cut = colCut[x];
        if (cut < 0) continue;
        for (let y = cut + 1; y < H; y++) {
            const p = (y * W + x) * 4 + 3;
            if (d[p] !== 0) { d[p] = 0; removed++; }
        }
    }
    return removed;
}

function electron(mode, id) {
    const r = spawnSync(process.execPath, [
        path.join(__dirname, 'run-electron.js'), path.join(__dirname, 'device-ingest-electron.js')
    ], {
        cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, DEVICE_INGEST_ARGS: JSON.stringify([mode, id]) }
    });
    if (r.stderr && r.status !== 0) process.stderr.write(r.stderr);
    if (r.status !== 0) throw new Error(mode + ' 失败: ' + id);
}

function sync() {
    const cmds = [
        ['npm', ['run', 'mobile:sync']],
        ['node', ['tools/check-mobile-bundles.js', '--sync']],
        ['npm', ['run', 'mobile:check']],
        ['npm', ['run', 'check:bundles']]
    ];
    for (const [exe, args] of cmds) {
        console.log('sync >', exe, args.join(' '));
        const r = spawnSync(exe, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
        if (r.status !== 0) throw new Error('同步失败: ' + exe + ' ' + args.join(' '));
    }
}

function main() {
    const dry = hasFlag('dry-run');
    const all = hasFlag('all');
    const forced = opt('ids', '');
    const ids = forced
        ? forced.split(',').map((s) => s.trim()).filter(Boolean)
        : fs.readdirSync(DEV).filter((f) => f.endsWith('-src.png')).map((f) => f.replace(/-src\.png$/, ''))
            .filter((id) => all || (!DONE.includes(id) && !NON_BLACK_CAMERAS.includes(id) &&
                (!isNonCamera(id) || !!BOTTOM_CAP[id]))).sort();
    const changed = [];
    let skipped = [];
    for (const id of ids) {
        const srcFile = path.join(DEV, id + '-src.png');
        const mainFile = path.join(DEV, id + '.png');
        if (!fs.existsSync(srcFile) || !fs.existsSync(mainFile)) {
            console.log(id.padEnd(28), '跳过：缺少 -src.png / .png');
            skipped.push(id);
            continue;
        }
        const src = PNG.sync.read(fs.readFileSync(srcFile));
        const main = PNG.sync.read(fs.readFileSync(mainFile));
        if (src.width !== main.width || src.height !== main.height) throw new Error(id + ' -src 与主素材尺寸不一致');
        const W = src.width, H = src.height;
        const cap = BOTTOM_CAP[id];
        if (cap) {
            const a = matting.trimBottomCap(src.data, W, H, cap);
            const b = matting.trimBottomCap(main.data, W, H, cap);
            console.log(id.padEnd(28), (W + 'x' + H).padEnd(11), '圆角底帽', JSON.stringify(cap),
                '裁掉 src', String(a.removed).padStart(6), '主图', String(b.removed).padStart(6));
            if (!dry && (a.removed || b.removed)) {
                fs.writeFileSync(srcFile, PNG.sync.write(src, { colorType: 6 }));
                fs.writeFileSync(mainFile, PNG.sync.write(main, { colorType: 6 }));
                electron('thumb', id);
                if (hasFlag('shot')) electron('shot', id);
                changed.push(id);
            }
            continue;
        }
        if (isNonCamera(id)) { skipped.push(id); continue; }
        // 在 -src 上算裁切线（不写回），主素材 .png 用同一组列裁切线，保证两张图底部一致
        const t = matting.trimBottom(src.data, W, H, { noMutate: true });
        if (t.skipped || t.baseY < 0) {
            console.log(id.padEnd(28), '跳过：' + (t.skipped || 'no-dark-edge') + ' | 覆盖 ' + t.coverage.toFixed(2));
            skipped.push(id);
            continue;
        }
        const removedSrc = applyCut(src.data, W, H, t.colCut);
        const removedMain = applyCut(main.data, W, H, t.colCut);
        console.log(id.padEnd(28), (W + 'x' + H).padEnd(11), 'baseY', String(t.baseY).padStart(4),
            'cols', String(t.validCols).padStart(4), 'cov', t.coverage.toFixed(2),
            '裁掉 src', String(removedSrc).padStart(6), '主图', String(removedMain).padStart(6),
            removedSrc || removedMain ? '' : '（无残影）');
        if (dry || (!removedSrc && !removedMain)) continue;
        fs.writeFileSync(srcFile, PNG.sync.write(src, { colorType: 6 }));
        fs.writeFileSync(mainFile, PNG.sync.write(main, { colorType: 6 }));
        electron('thumb', id);
        if (hasFlag('shot')) electron('shot', id);
        changed.push(id);
    }
    console.log('\n汇总：修改 ' + changed.length + ' 台' + (changed.length ? ' → ' + changed.join(', ') : '') +
        ' | 跳过 ' + skipped.length + ' 台' + (skipped.length ? ' → ' + skipped.join(', ') : '') +
        (dry ? ' | dry-run 未写文件' : ''));
    if (!dry && changed.length && hasFlag('sync')) sync();
}

try { main(); } catch (e) { console.error('底部残影清理失败:', e.stack || e); process.exit(1); }
