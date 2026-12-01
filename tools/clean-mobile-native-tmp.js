'use strict';
// cap sync 会把 www 里的 RAW 回归样本（.tmp-*.ARW，31MB）一起复制到原生资源目录。
// 这里在每次 cap:sync 后清掉，避免测试样本被打进安装包。
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIRS = [
    'mobile/android/app/src/main/assets/public',
    'mobile/ios/App/App/public'
];
let removed = 0;
for (const rel of DIRS) {
    const dir = path.join(ROOT, rel);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
        if (!/^\.tmp-/.test(name)) continue;
        const file = path.join(dir, name);
        try {
            if (fs.statSync(file).isFile()) {
                fs.unlinkSync(file);
                removed++;
                console.log(`[clean-mobile-native] 删除 ${rel}/${name}`);
            }
        } catch (e) {
            console.warn(`[clean-mobile-native] 删除失败 ${rel}/${name}: ${e.message}`);
        }
    }
}
console.log(`[clean-mobile-native] 清理完成，删除 ${removed} 个临时文件`);
