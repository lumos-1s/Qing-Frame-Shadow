'use strict';
// 版本一致性：package.json / build.gradle / native.js / version.json 必须指向同一个版本。
// 以前 build.gradle 是 1.0 而 JS 写 0.1.0，结果「检查更新」永远说已是最新。
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => {
    const f = path.join(ROOT, p);
    if (!fs.existsSync(f)) return '';
    return fs.readFileSync(f, 'utf8');
};
function fail(msg) {
    console.error(`[mobile-version] ${msg}`);
    process.exitCode = 1;
}

const pkg = JSON.parse(read('mobile/package.json'));
const manifest = JSON.parse(read('mobile/version.json'));
const gradle = read('mobile/android/app/build.gradle');
const nativeJs = read('mobile/www/js/native.js');
const bundledText = read('mobile/www/version.json');

const appVersion = String(pkg.version || '').replace(/-mobile$/, '');
const mVer = String(manifest.version || '');
const gVer = (gradle.match(/versionName\s+"([^"]+)"/) || [])[1] || '';
const gCode = Number((gradle.match(/versionCode\s+(\d+)/) || [])[1]);
const appConst = (nativeJs.match(/const APP_VERSION\s*=\s*'([^']+)'/) || [])[1] || '';
const mCode = Number(manifest.versionCode);

if (!appVersion) fail('mobile/package.json 缺少 version');
if (mVer !== appVersion) fail(`version.json ${mVer} != package.json ${appVersion}`);
if (gVer !== appVersion) fail(`build.gradle versionName ${gVer} != ${appVersion}`);
if (appConst !== appVersion) fail(`native.js APP_VERSION ${appConst} != ${appVersion}`);
if (!(gCode > 0)) fail('build.gradle versionCode 必须是正整数');
if (mCode !== gCode) fail(`version.json versionCode ${mCode} != build.gradle ${gCode}`);

const sha = String(manifest.sha512 || '').trim();
if (sha && !/^[0-9a-f]{128}$/i.test(sha)) fail('version.json sha512 必须是 128 位十六进制');
// 发布门禁：清单声明已发布却没哈希，用户点更新必然 404；
// 反过来未发布但有哈希是合法的（清单先推、APK 后传的中间态）。
if (manifest.published === true && !/^[0-9a-f]{128}$/i.test(sha)) {
    fail('version.json published=true 但 sha512 缺失或非法，不能对外发布');
}
if (manifest.published !== undefined && typeof manifest.published !== 'boolean') {
    fail('version.json published 必须是布尔值');
}
// 固定 tag 直链：/releases/latest/ 会被桌面发版顶走，导致手机更新 404。
const apkUrl = String(manifest.apkUrl || '');
if (!apkUrl) fail('version.json 缺少 apkUrl');
if (/\/releases\/latest\//i.test(apkUrl)) {
    fail('version.json apkUrl 不能用 /releases/latest/（会被桌面发版顶掉），请用固定 tag 直链');
}
const wantApk = `https://github.com/lumos-1s/Qing-Frame-Shadow/releases/download/mobile-v${appVersion}/qingframe-mobile.apk`;
if (apkUrl !== wantApk) {
    fail(`version.json apkUrl 必须指向固定 tag mobile-v${appVersion}：${wantApk}`);
}
if (bundledText) {
    let bundled = {};
    try { bundled = JSON.parse(bundledText); }
    catch (_) { fail('mobile/www/version.json 不是合法 JSON'); }
    if (bundled.sha512) fail('内置 version.json 不能带 sha512（APK 哈希无法自引用）');
    if (bundled.version && bundled.version !== appVersion) {
        fail(`内置 version.json ${bundled.version} != ${appVersion}，请跑 npm run mobile:sync`);
    }
}

if (!process.exitCode) {
    console.log(`[mobile-version] ${appVersion} (code ${gCode}) 一致`);
}
