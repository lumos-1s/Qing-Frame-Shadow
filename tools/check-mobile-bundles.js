'use strict';
// 校验原生工程里的 Web 资产必须与 mobile/www 一致，防止改了 www 却漏跑 cap:sync，
// 也防止有人在 public 里手改后直接打包。
//
// 用法：
//   node tools/check-mobile-bundles.js         校验（默认），有差异退出 1（CI/check 链用）
//   node tools/check-mobile-bundles.js --sync  把 mobile/www 单向同步到两个原生 public
//
// 设计要点：这是「src → www → 原生 public」同步链的第二跳警报器。第一跳由
// sync-mobile-engine.js --check 守着；两跳都进 check 链，才不会发布带着旧代码的原生包。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'mobile', 'www');
const TARGETS = [
    'mobile/android/app/src/main/assets/public',
    'mobile/ios/App/App/public'
];
const SYNC = process.argv.includes('--sync');
const md5 = (file) => crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');

function collect(dir, base) {
    const out = new Map();
    if (!fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir)) {
        if (name.startsWith('.tmp-')) continue;
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) {
            for (const [k, v] of collect(full, base)) out.set(k, v);
        } else {
            // 原生工程会额外塞 cordova.js 等空文件，忽略这些
            if (/^cordova(?:_plugins)?\.js$/.test(name)) continue;
            out.set(path.relative(base, full).replace(/\\/g, '/'), md5(full));
        }
    }
    return out;
}

const expected = collect(WWW, WWW);
if (!expected.size) {
    console.error('[bundle-check] mobile/www 不存在或为空，无法校验同步状态');
    process.exit(1);
}

let bad = 0;
let synced = 0;
for (const rel of TARGETS) {
    const dir = path.join(ROOT, rel);
    // 原生平台未接入（新克隆、只做桌面开发）时跳过，不能把「没有目录」误判成不同步。
    if (!fs.existsSync(dir)) {
        console.log(`[bundle-check] ${rel} 不存在（原生平台未接入），跳过`);
        continue;
    }
    const actual = collect(dir, dir);
    const missing = [], different = [], extra = [];
    for (const [file, hash] of expected) {
        if (!actual.has(file)) { missing.push(file); continue; }
        if (actual.get(file) !== hash) different.push(file);
    }
    for (const file of actual.keys()) if (!expected.has(file)) extra.push(file);

    if (!missing.length && !different.length && !extra.length) {
        console.log(`[bundle-check] ${rel} 一致 (${expected.size} 个文件)`);
        continue;
    }

    if (SYNC) {
        // www 是唯一真源：覆盖旧文件、补缺失文件、清掉真源里已删除的多余文件。
        for (const file of [...missing, ...different]) {
            const from = path.join(WWW, file);
            const to = path.join(dir, file);
            fs.mkdirSync(path.dirname(to), { recursive: true });
            fs.copyFileSync(from, to);
            synced++;
        }
        for (const file of extra) {
            fs.unlinkSync(path.join(dir, file));
            synced++;
        }
        console.log(`[bundle-check] ${rel} 已同步：更新 ${missing.length + different.length}，清理 ${extra.length}`);
    } else {
        bad++;
        console.error(`[bundle-check] ${rel} 不一致: 缺失 ${missing.length}, 不同 ${different.length}, 多余 ${extra.length}`);
        if (different.length) console.error('  不同:', different.slice(0, 20).join(', '));
        if (missing.length) console.error('  缺失:', missing.slice(0, 20).join(', '));
        if (extra.length) console.error('  多余:', extra.slice(0, 20).join(', '));
    }
}

if (SYNC) {
    console.log(synced
        ? `[bundle-check] 同步完成：共处理 ${synced} 个文件，请复跑校验确认`
        : '[bundle-check] 无需同步，两端已一致');
} else if (bad) {
    console.error('[bundle-check] 请先运行 node tools/check-mobile-bundles.js --sync（或 npm --prefix mobile run cap:sync）');
    process.exit(1);
} else {
    console.log('[bundle-check] 原生 Web 资产校验通过');
}
