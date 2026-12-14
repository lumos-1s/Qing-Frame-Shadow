// EXIF 推荐区离屏截图：给当前照片塞一份 EXIF，看机型库顶部的「根据 EXIF 推荐」区块。
// 用法: node tools/run-electron.js tools/shot-device-exif-rec.js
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
        for (let i=0;i<3;i++){ try{App.splashTick&&App.splashTick();}catch(_){} }
        try{App.teardownSplash&&App.teardownSplash();}catch(_){}
        return true;
    })()`);
    win.showInactive();
    await sleep(300);

    const shot = async (name, sel) => {
        const rect = await exec(`(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
        })()`);
        if (!rect || rect.width < 2 || rect.height < 2) { console.log('SHOT skip', name); return; }
        const img = await win.webContents.capturePage(rect);
        fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG());
        console.log('SHOT', name, rect.width + 'x' + rect.height);
    };

    const setup = await exec(`(async () => {
        const A = window.App;
        if (A._wallActive && A.closePresetWall) { A.closePresetWall(true); await new Promise(r => setTimeout(r, 300)); }
        A.setSideMode && A.setSideMode('device');
        if (!A.image) A.image = { el: document.createElement('img'), exif: {}, w: 1000, h: 1500 };
        // 一份真实的相机 EXIF：机型库里有 CANON EOS R50
        A.image.exif = { make: 'Canon', model: 'EOS R50', lens: 'RF 24-70mm F2.8', iso: 200,
            shutter: '1/250', aperture: 2.8, focal: '35mm', dateTime: '2026:12:14 17:20:00' };
        if (A.refreshDevices) await A.refreshDevices(true);
        A.renderDeviceList && A.renderDeviceList();
        await new Promise(r => setTimeout(r, 700));
        const box = document.getElementById('deviceExifRec');
        return {
            hidden: box ? box.hidden : 'no-el',
            items: document.querySelectorAll('#deviceExifRec .der-item').length,
            title: box ? (box.querySelector('.der-title') || {}).textContent : '',
            exif: box ? (box.querySelector('.der-exif') || {}).textContent : ''
        };
    })()`);
    console.log('SETUP', JSON.stringify(setup));

    await shot('exif-rec', '#deviceExifRec');
    await shot('exif-rec-list', '#sideDeviceBody');
    await shot('exif-rec-full', 'body');

    // 多配色场景：Luna Ultra 黑白两版应一起列在推荐区
    const multi = await exec(`(async () => {
        const A = window.App;
        A.image.exif = { make: 'Insta360', model: 'Luna Ultra' };
        A.renderDeviceList();
        await new Promise(r => setTimeout(r, 200));
        const box = document.getElementById('deviceExifRec');
        return { hidden: box.hidden, title: (box.querySelector('.der-title') || {}).textContent,
            exif: (box.querySelector('.der-exif') || {}).textContent,
            items: box.querySelectorAll('.der-item').length };
    })()`);
    console.log('MULTI-COLOR', JSON.stringify(multi));
    await shot('exif-rec-multi', '#deviceExifRec');

    // 浅色主题下的可读性
    await exec(`(() => { document.documentElement.classList.remove('dark'); return true; })()`);
    await sleep(250);
    await shot('exif-rec-light', '#deviceExifRec');
    await exec(`(() => { document.documentElement.classList.add('dark'); return true; })()`);

    // 短型号（'A7' 不足 3 位）不该命中，整块收起
    const amb = await exec(`(async () => {
        const A = window.App;
        A.image.exif = { make: 'SONY', model: 'A7' };
        A.renderDeviceList();
        await new Promise(r => setTimeout(r, 200));
        const box = document.getElementById('deviceExifRec');
        return { hidden: box.hidden, items: box.querySelectorAll('.der-item').length };
    })()`);
    console.log('SHORT-MODEL', JSON.stringify(amb));

    win.destroy();
    app.exit(0);
}
app.whenReady().then(main).catch((e) => { console.error(e && e.stack); app.exit(1); });
