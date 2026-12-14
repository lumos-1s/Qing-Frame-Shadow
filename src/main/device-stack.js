// 版式编译器搬到了 shared/：渲染层在「文案行」勾选变化时要按同一套几何重编译一版，
// 主进程读库时按默认行编译一份。这里只留 require 转出，测试与 index.js 的引入路径不变。
module.exports = require('../shared/device-layouts.js');
