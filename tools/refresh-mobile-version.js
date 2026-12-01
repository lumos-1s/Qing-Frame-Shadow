'use strict';
// APK 打包/发布完成后运行：把磁盘上的 APK 的 SHA-512 写进发布用的 version.json。
//
//   node tools/refresh-mobile-version.js [apk路径]
//
// 注意顺序：先 npm run mobile:apk → 把 APK 上传到 Releases（文件名 qingframe-mobile.apk）
// → 再跑本脚本 → 提交/推送 mobile/version.json。填完哈希后不要再重新打包，
// 否则 APK 字节变了哈希就失效；内置副本会由本脚本自动清空 sha512。
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const apk = process.argv[2] || path.join(os.homedir(), 'Desktop', 'qingframe-mobile.apk');
const versionPath = path.join(ROOT, 'mobile', 'version.json');
const bundledPath = path.join(ROOT, 'mobile', 'www', 'version.json');

function fail(msg) {
    console.error(`[mobile-version-hash] ${msg}`);
    process.exit(1);
}
if (!fs.existsSync(apk)) fail(`找不到 APK: ${apk}`);
const stat = fs.statSync(apk);
if (stat.size < 1024 * 1024) fail('APK 体积异常，疑似构建失败');
const sha512 = crypto.createHash('sha512').update(fs.readFileSync(apk)).digest('hex');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'mobile', 'package.json'), 'utf8'));
const doc = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
const appVersion = String(pkg.version || '').replace(/-mobile$/, '');
if (String(doc.version || '') !== appVersion) {
    fail(`version.json ${doc.version} 与 package.json ${appVersion} 不一致，请先统一版本`);
}

doc.sha512 = sha512;
doc.size = stat.size;
fs.writeFileSync(versionPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');

const bundled = Object.assign({}, doc, { sha512: '' });
fs.writeFileSync(bundledPath, JSON.stringify(bundled, null, 2) + '\n', 'utf8');

console.log(`[mobile-version-hash] ${path.basename(apk)}`);
console.log(`  size:   ${stat.size}`);
console.log(`  sha512: ${sha512}`);
console.log('  下一步：把 APK 上传到 Releases，然后提交/推送 mobile/version.json（不要重新打包）');
