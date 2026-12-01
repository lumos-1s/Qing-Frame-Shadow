'use strict';
// 发布前校验：原生工程里的 Web 资产必须与 mobile/www 一致，防止在 public 里手改后打包。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const WWW = path.join(ROOT, 'mobile', 'www');
const TARGETS = [
    'mobile/android/app/src/main/assets/public',
    'mobile/ios/App/App/public'
];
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
let bad = 0;
for (const rel of TARGETS) {
    const dir = path.join(ROOT, rel);
    const actual = collect(dir, dir);
    let missing = 0, different = 0;
    for (const [file, hash] of expected) {
        if (!actual.has(file)) { missing++; continue; }
        if (actual.get(file) !== hash) different++;
    }
    const extra = Array.from(actual.keys()).filter((k) => !expected.has(k));
    if (missing || different || extra.length) {
        bad++;
        console.error(`[bundle-check] ${rel} 不一致: 缺失 ${missing}, 不同 ${different}, 多余 ${extra.length}`);
        console.error('  多余示例:', extra.slice(0, 5).join(', '));
    } else {
        console.log(`[bundle-check] ${rel} 一致 (${expected.size} 个文件)`);
    }
}
if (bad) {
    console.error('[bundle-check] 请先运行 npm --prefix mobile run cap:sync');
    process.exit(1);
}
console.log('[bundle-check] 原生 Web 资产校验通过');
