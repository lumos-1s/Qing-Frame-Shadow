// 桌面端补强的源码契约：窗口记忆 / 贴靠 / 任务栏 / 缓存 / 筛选 / 键盘导航 / 跟随系统。
// 这些都是主进程 + 渲染层 + preload 三方约定，少任何一处都会静默失效，
// 所以用纯 Node 断言把「通道名 + DOM 锚点 + 实现函数」钉在同一处。
// 用法: node tools/test-desktop-polish.js
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) fails.push(label);
};
const has = (src, needle) => src.indexOf(needle) >= 0;

const main = read('src/main/index.js');
const preload = read('src/main/preload.js');
const html = read('src/renderer/index.html');
const css = read('src/renderer/css/style.css');
const wall = read('src/renderer/js/app-preset-wall.js');
const templates = read('src/renderer/js/app-templates.js');
const view = read('src/renderer/js/app-view.js');
const app = read('src/renderer/js/app.js');
const exp = read('src/renderer/js/app-export.js');

console.log('桌面端补强 · 源码契约');
console.log('─'.repeat(72));

// 1 窗口状态
check(has(main, "WIN_STATE_PATH = path.join(app.getPath('userData'), 'window-state.json')"), '① 窗口状态落在 userData/window-state.json');
check(has(main, 'const readWindowState'), '① 有读取窗口状态');
check(has(main, 'const writeWindowState'), '① 有写入窗口状态');
check(has(main, "win.on('close', () => writeWindowState(win))"), '① 关窗时才落盘');
check(has(main, '...windowStateOptions(savedState)'), '① 启动按存档尺寸恢复');
check(has(main, 'screen.getDisplayMatching'), '① 显示器变了把窗口夹回工作区');
check(has(main, 'if (savedState && savedState.maximized) win.maximize()'), '① 最大化状态也恢复');

// 2 风格墙筛选
for (const id of ['pwSearch', 'pwTag', 'pwFav', 'pwRecent', 'pwFilterCount']) {
    check(has(html, `id="${id}"`), `② 墙头有筛选控件 #${id}`);
}
check(has(wall, 'wallItems() {'), '② 有按筛选取卡片的 wallItems()');
check(has(wall, 'bindWallFilters() {'), '② 有筛选绑定');
check(has(wall, 'applyWallFilter() {'), '② 筛选变化会重铺墙');
check(has(wall, 'const items = this.wallItems()'), '② 铺墙用筛选后的列表');
check(has(css, '.pw-filter {'), '② 筛选条样式与 no-drag 区域');
check(has(html, 'id="pwSkip" class="pw-skip is-primary"'), '② 进入工作台变成主按钮');

// 3 批量同步入口
check(has(html, 'id="btnSyncSelTop"'), '③ 顶栏有常驻条件显示的同步按钮');
check(has(html, 'id="stSel"'), '③ 状态栏显示已选张数');
check(has(view, "syncTop.hidden = selected <= 1"), '③ 只有多选时才露出同步按钮');
check(has(view, "selEl.textContent = selected > 1 ? `已选 ${selected} 张` : ''"), '③ 状态栏文案跟随选数');
check(has(app, "syncTop.addEventListener('click', () => this.syncToSelected())"), '③ 顶栏按钮接到同步逻辑');

// 4 预设列表键盘导航
check(has(templates, 'onPresetTreeKey(e) {'), '④ 有键盘导航处理器');
check(has(templates, "item.tabIndex = 0"), '④ 预设行可聚焦');
check(has(templates, "item.setAttribute('role', 'option')"), '④ 预设行有 option 语义');
check(has(templates, "ArrowDown' || e.key === 'ArrowUp'"), '④ 上下键换项');
check(has(templates, "e.key === 'Enter' || e.key === ' '"), '④ Enter / 空格套用');

// 6 跟随系统
check(has(html, 'data-theme="system"'), '⑥ 设置里有「跟随系统」');
check(has(view, 'systemThemeDark() {'), '⑥ 用 matchMedia 判定系统主题');
check(has(view, "mq.addEventListener('change'"), '⑥ 系统主题变化时实时跟随');
check(has(view, "const pref = (theme === 'light' || theme === 'system') ? theme : 'dark'"), '⑥ applyTheme 认识 system');
check(has(app, "p.theme === 'system'"), '⑥ 启动恢复认识 system');
check(has(app, "picked === 'light' || picked === 'system'"), '⑥ 设置点击认识 system');

// 7 任务栏进度
check(has(main, "screen, Notification"), '⑦ 主进程引入 screen / Notification');
check(has(main, 'win.setProgressBar(-1)'), '⑦ 完成后清掉任务栏进度');
check(has(main, 'Notification.isSupported()'), '⑦ 批量完成弹通知');
check(has(main, "onIpc('taskbar-progress'"), '⑦ 有渲染层进度通道');
check(has(preload, 'setTaskbarProgress:'), '⑦ preload 暴露进度通道');
check(has(exp, 'api.setTaskbarProgress((n + 1) / total)'), '⑦ 渲染阶段也推任务栏');
check(has(exp, 'api.setTaskbarProgress(-1)'), '⑦ 导出结束清进度');

// 8 Windows 贴靠
check(has(main, "onIpc('win-snap'"), '⑧ 主进程有贴靠通道');
check(has(main, "'tl', 'tr', 'bl', 'br'"), '⑧ 支持四角贴靠');
check(has(preload, 'snap: (layout)'), '⑧ preload 暴露 snap');
check(has(html, 'id="snapMenu"'), '⑧ 九宫格悬浮菜单存在');
check(has(css, '.snap-menu {'), '⑧ 菜单样式存在');
check(has(app, 'wc.snap(b.dataset.snap)'), '⑧ 菜单点击落到窗口通道');

// 9 缓存管理
check(has(main, "handleIpc('get-storage-info'"), '⑨ 有缓存统计通道');
check(has(main, "handleIpc('clear-storage-cache'"), '⑨ 有缓存清理通道');
check(has(main, 'const dirStats = (dir) =>'), '⑨ 体积统计限制在目录内');
check(has(preload, 'getStorageInfo:'), '⑨ preload 暴露统计');
check(has(preload, 'clearStorageCache:'), '⑨ preload 暴露清理');
check(has(html, 'id="storageInfoText"'), '⑨ 设置页显示缓存体积');
check(has(html, 'id="btnClearStorage"'), '⑨ 设置页有清理按钮');
check(has(app, 'async refreshStorageInfo()'), '⑨ 打开设置时刷新体积');
check(has(app, 'async clearStorageCache()'), '⑨ 清理有二次确认与反馈');

console.log('─'.repeat(72));
if (fails.length) {
    console.log(`失败 ${fails.length} 项：${fails.join(' / ')}`);
    process.exitCode = 1;
} else {
    console.log('✓ 桌面端补强契约全部通过');
}
