// 应用菜单模板（主进程）。抽成独立模块是为了可测：
// tools/test-viewport.js 会 require 它、真的 setApplicationMenu 到测试窗口上，
// 再用 sendInputEvent 发 Ctrl+0 / Ctrl+± 验证按键是否落到渲染层。
//
// 这份模板里有一条硬规则：**绝不出现 zoomin / zoomout / resetzoom**。
// 这几个 role 会给 Ctrl+±、Ctrl+0 注册系统级加速器，按键在到达页面之前就被菜单吃掉，
// 而且它们做的是 webContents 页面缩放（整个界面变大），画布纹丝不动。
'use strict';

const buildAppMenuTemplate = ({ isMac, isPackaged, onOpenRepo }) => [
    ...(isMac ? [{
        label: '清框影',
        submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' }
        ]
    }] : []),
    {
        label: '文件',
        submenu: [
            isMac ? { role: 'close' } : { role: 'quit', label: '退出' }
        ]
    },
    {
        label: '编辑',
        submenu: [
            // 全部 registerAccelerator:false：Ctrl+Z/Y/C/V/A 都由渲染层自己处理
            // （画布的撤销栈、元素复制粘贴都是自己实现的，不能交给 DOM）
            { role: 'undo', registerAccelerator: false },
            { role: 'redo', registerAccelerator: false },
            { type: 'separator' },
            { role: 'cut', registerAccelerator: false },
            { role: 'copy', registerAccelerator: false },
            { role: 'paste', registerAccelerator: false },
            { role: 'selectAll', registerAccelerator: false }
        ]
    },
    {
        label: '显示',
        submenu: [
            // 刷新与 DevTools 保留加速器：开发/排查问题时还要用（Ctrl+R / Ctrl+Shift+R / Ctrl+Shift+I）
            { role: 'reload' },
            ...(isPackaged ? [] : [
                { role: 'forceReload' },
                { role: 'toggleDevTools' }
            ]),
            { type: 'separator' },
            // 这里刻意不列 zoomin / zoomout / resetzoom，原因见文件头
            { role: 'togglefullscreen' }
        ]
    },
    ...(isMac ? [{
        label: '窗口',
        submenu: [
            { role: 'minimize' },
            { role: 'zoom' },
            { type: 'separator' },
            { role: 'front' }
        ]
    }] : []),
    {
        label: '帮助',
        submenu: [
            { label: '项目主页', click: () => { if (onOpenRepo) onOpenRepo(); } }
        ]
    }
];

module.exports = { buildAppMenuTemplate };
