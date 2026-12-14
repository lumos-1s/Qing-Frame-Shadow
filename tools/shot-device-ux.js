// 机型库三项优化的离屏截图：列表（中文品牌 chip + 缩略图 + 坏卡）/ 体检对话框。
// 用法: node tools/run-electron.js tools/shot-device-ux.js
// 输出: .tmp/device-ux/*.png（.tmp 已 gitignore）
'use strict';
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'device-ux');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// App 启动时其余 IPC 给空返回；设备 IPC 由 preload-device-shot.js 直接返回，不走主进程。
for (const c of ['save-prefs', 'save-user', 'logout-user', 'save-template', 'delete-template', 'rename-template',
    'export-template', 'export-qfs', 'copy-text', 'save-diagnostics', 'check-for-updates', 'quit-and-install',
    'open-external', 'open-data-dir', 'save-image-base64', 'save-images-batch', 'load-acr-tables',
    'load-acr-shadows', 'relink-device', 'delete-device-orphan']) ipcMain.handle(c, () => ({ ok: true }));
for (const c of ['open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'load-template',
    'pick-export-location', 'read-exif', 'open-image', 'pick-default-export-dir']) ipcMain.handle(c, () => ({ canceled: true }));

async function main() {
    const win = new BrowserWindow({
        width: 1320, height: 900, useContentSize: true, show: false, paintWhenInitiallyHidden: true,
        backgroundColor: '#181B1A',
        webPreferences: {
            preload: path.join(__dirname, 'preload-device-shot.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false
        }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = (x) => win.webContents.executeJavaScript(x);
    await sleep(600);
    await exec(`(() => {
        localStorage.setItem('qfs_intro_done','1');
        try{App.closeIntro&&App.closeIntro();}catch(_){}
        // 启动屏要在截图前强制收起（真实 app 由 3 个 splashTick 或 8s 兜底关闭）
        for (let i=0;i<3;i++){ try{App.splashTick&&App.splashTick();}catch(_){} }
        try{App.teardownSplash&&App.teardownSplash();}catch(_){}
        return true;
    })()`);
    win.showInactive();
    await sleep(300);

    // 切到机型页签并等列表渲染（含缩略图 onload）
    const setup = await exec(`(async () => {
        const A = window.App;
        // 冷启动默认落在预设墙，先关掉进入工作台，侧栏才可见
        if (A._wallActive && A.closePresetWall) { A.closePresetWall(true); await new Promise(r => setTimeout(r, 300)); }
        A.setSideMode && A.setSideMode('device');
        if (A.refreshDevices) await A.refreshDevices(true);
        A.renderDeviceList && A.renderDeviceList();
        await new Promise(r => setTimeout(r, 700));
        return { mode: A._sideMode, cards: document.querySelectorAll('#deviceList .device-card').length,
            hidden: document.getElementById('sideDeviceBody').hidden };
    })()`);
    console.log('SETUP', JSON.stringify(setup));

    const shot = async (name, sel) => {
        const box = await exec(`(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
        })()`);
        await win.webContents.capturePage(box && box.width > 10 ? box : undefined);
        await sleep(150);
        const img = await win.webContents.capturePage(box && box.width > 10 ? box : undefined);
        const file = path.join(OUT, name + '.png');
        fs.writeFileSync(file, img.toPNG());
        console.log('SHOT', file, box ? `${box.width}x${box.height}` : 'full');
    };

    // 整窗兜底图（capturePage(rect) 在某些 Electron 版本会截错区域，先留一张全窗核对）
    const full = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'device-full.png'), full.toPNG());
    console.log('SHOT', path.join(OUT, 'device-full.png'));

    // 侧栏机型列表：中文品牌 chip + 缩略图 + 缺素材坏卡 + 底部体检入口
    await shot('device-list', '#sideDeviceBody');
    // 中文搜索实测：输入「尼康」，列表应只剩尼康
    await exec(`(() => { const s = document.getElementById('deviceSearch'); s.value='尼康'; s.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
    await sleep(300);
    await shot('device-search-cn', '#sideDeviceBody');
    // 体检对话框
    await exec(`(() => { const s = document.getElementById('deviceSearch'); s.value=''; s.dispatchEvent(new Event('input',{bubbles:true})); window.App.openDeviceFix(); return true; })()`);
    await sleep(400);
    await shot('device-fix', '#deviceFix');

    win.destroy();
    app.exit(0);
}
app.whenReady().then(main).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
