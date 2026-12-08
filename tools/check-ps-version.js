'use strict';
// PS 插件版本一致性：根 package.json 是唯一真源。
// 以前面板显示 v0.1.29、manifest 也是 0.1.29，但桌面已经发了 0.1.32，
// 用户报 bug 时排障第一行就是错的。这里把三处 + README 当前版本钉在一起。
// 只查当前版本，不查 README 里的历史 changelog 标题。
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => {
    const f = path.join(ROOT, p);
    if (!fs.existsSync(f)) return '';
    return fs.readFileSync(f, 'utf8');
};
function fail(msg) {
    console.error('[ps-version] ' + msg);
    process.exitCode = 1;
}
function expect(label, got, want) {
    if (!got) fail(label + ' 读不到版本号');
    else if (got !== want) fail(`${label} ${got} != package.json ${want}`);
}

const version = String((JSON.parse(read('package.json')).version || ''));
if (!version) {
    fail('package.json 缺少 version');
} else {
    const manifest = read('ps-plugin/CSXS/manifest.xml');
    expect('manifest ExtensionBundleVersion',
        (manifest.match(/ExtensionBundleVersion="([^"]+)"/) || [])[1], version);
    expect('manifest Extension Version',
        (manifest.match(/<Extension\b[^>]*\bVersion="([^"]+)"/) || [])[1], version);
    expect('main.js QF_VERSION',
        (read('ps-plugin/js/main.js').match(/QF_VERSION\s*=\s*'([^']+)'/) || [])[1], version);

    const readme = read('README.md');
    expect('README 版本徽章', (readme.match(/version-(\d+\.\d+\.\d+)-/) || [])[1], version);
    expect('README 当前版本', (readme.match(/当前版本 v(\d+\.\d+\.\d+)/) || [])[1], version);

    const lock = JSON.parse(read('package-lock.json'));
    expect('package-lock 顶层 version', lock.version, version);
    const pkgEntry = lock.packages && lock.packages[''];
    expect('package-lock packages[""].version', pkgEntry && pkgEntry.version, version);
}

if (!process.exitCode) console.log('[ps-version] ' + version + ' 一致（manifest / 面板 / README / lock）');
