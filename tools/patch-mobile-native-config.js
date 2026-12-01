'use strict';
// cap sync 会用 mobile/capacitor.config.json 覆盖 iOS 工程里的配置，
// 手写本地插件 QfsAlbumPlugin 不在 npm 依赖里，会被抹掉。这里在每次 sync 后补回去。
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'mobile', 'ios', 'App', 'App', 'capacitor.config.json');
if (!fs.existsSync(file)) {
    console.log('[patch-mobile-native] iOS 工程不存在，跳过');
    process.exit(0);
}
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
const list = Array.isArray(cfg.packageClassList) ? cfg.packageClassList : [];
if (!list.includes('QfsAlbumPlugin')) {
    list.push('QfsAlbumPlugin');
    cfg.packageClassList = list;
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
    console.log('[patch-mobile-native] iOS 已补登记 QfsAlbumPlugin');
} else {
    console.log('[patch-mobile-native] QfsAlbumPlugin 已登记');
}
