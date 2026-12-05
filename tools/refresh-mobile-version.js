'use strict';
// APK 打包后运行：把磁盘上的 APK 的 SHA-512 写进发布用的 version.json，
// 并把 published 置为 false（安全态：清单可以先推，手机不会提示更新）。
// 等 APK 真正上传到 Releases 后，再带 --publish 跑一次把门禁打开。
//
//   node tools/refresh-mobile-version.js [apk路径] [--publish]
//
// 注意顺序：npm run mobile:apk → 跑本脚本（published:false）→ 提交/推送清单
// → 在 Releases 新建 tag mobile-v<版本>（例如 mobile-v0.1.7）并上传 APK，
//   文件名必须是 qingframe-mobile.apk
// → 跑 node tools/refresh-mobile-version.js --publish → 再提交/推送一次。
// 填完哈希后不要再重新打包，否则 APK 字节变了哈希就失效；
// 内置副本会由本脚本自动清空 sha512。
//
// apkUrl 由本脚本按版本号写成固定 tag 直链，禁止 /releases/latest/——
// latest 会被桌面发版顶走，手机更新就会 404。
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
// --publish 可以在路径前也可以在路径后；不传就是安全态（门禁关闭）。
const publish = process.argv.includes('--publish');
const pathArg = process.argv.slice(2).find((a) => a !== '--publish');
const apk = pathArg || path.join(os.homedir(), 'Desktop', 'qingframe-mobile.apk');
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

const REPO_SLUG = 'lumos-1s/Qing-Frame-Shadow';
const tag = `mobile-v${appVersion}`;
doc.apkUrl = `https://github.com/${REPO_SLUG}/releases/download/${tag}/qingframe-mobile.apk`;
doc.sha512 = sha512;
doc.size = stat.size;
doc.published = publish;
fs.writeFileSync(versionPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');

const bundled = Object.assign({}, doc, { sha512: '' });
fs.writeFileSync(bundledPath, JSON.stringify(bundled, null, 2) + '\n', 'utf8');

console.log(`[mobile-version-hash] ${path.basename(apk)}`);
console.log(`  size:      ${stat.size}`);
console.log(`  sha512:    ${sha512}`);
console.log(`  tag:       ${tag}`);
console.log(`  apkUrl:    ${doc.apkUrl}`);
console.log(`  published: ${publish}（${publish ? '手机端会提示更新' : '安全态：手机端不提示，APK 上传后再跑 --publish'}）`);
if (publish) {
    console.log(`  确认 Releases 里已有 ${tag} 且挂着 qingframe-mobile.apk 后，提交/推送 mobile/version.json（不要重新打包）`);
} else {
    console.log(`  下一步：在 Releases 新建 tag ${tag} 并上传 APK（文件名 qingframe-mobile.apk），`);
    console.log('         再跑 node tools/refresh-mobile-version.js --publish');
}
