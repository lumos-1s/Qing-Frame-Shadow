// 白底抠图回归：机型导入时「白底白机身」不能被当成背景啃掉。
//
// 病根（实测）：旧逻辑 ref = 左上角亮度、容差写死 ±14。白底商品图底子 254、
// 机身上半截 244~253，于是洪水填充从顶盖连通着"啃"进去一大片——
// 合成到深色纸面上，用户看到的是「扣的图缺一块、边缘像被咬过」。
//
// 这里用合成的"白底白机身"跑真实实现（App._deviceCutBackground），断言：
//   ① 机身内部（顶盖/机身面）alpha 仍是 255 —— 没被啃；
//   ② 背景（四边/角）alpha = 0 —— 底子确实去掉了；
//   ③ 边缘过渡带存在半透明像素 —— 不是 1px 硬台阶；
//   ④ 深色机身那张同样不被误伤。
'use strict';
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
process.stdout.on('error', () => {});
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const c of ['list-devices', 'list-presets', 'list-logos', 'list-textures', 'list-templates', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
for (const c of ['save-prefs', 'save-user', 'logout-user', 'save-template', 'delete-template', 'rename-template',
    'export-template', 'export-qfs', 'copy-text', 'save-diagnostics', 'check-for-updates', 'quit-and-install',
    'open-external', 'open-data-dir', 'save-image-base64', 'save-images-batch', 'load-acr-tables', 'load-acr-shadows',
    'list-custom-icons', 'list-marks', 'load-all-presets', 'save-device', 'restore-devices', 'delete-device', 'promote-device']) ipcMain.handle(c, () => ({ ok: true }));
for (const c of ['open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'load-template',
    'pick-export-location', 'write-export-files', 'read-exif', 'open-image']) ipcMain.handle(c, () => ({ canceled: true }));
ipcMain.handle('get-prefs', () => ({ fontScale: 1, theme: 'dark', autoCheck: 'off' }));
ipcMain.handle('get-user', () => null);
ipcMain.handle('get-app-info', () => ({ version: '0.1.33', electron: '45', chrome: '1', node: '1', platform: 'win32', arch: 'x64', packaged: false, portable: false, userData: process.env.TEMP, appPath: ROOT }));

const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'PASS  ' : 'FAIL  ') + label + (extra == null ? '' : '   ' + extra));
    if (!ok) fails.push(label);
};

async function main() {
    const win = new BrowserWindow({ width: 1280, height: 900, show: false,
        webPreferences: { preload: path.join(ROOT, 'src', 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = async (x) => {
        try { return await win.webContents.executeJavaScript('(() => { ' + x + ' })()'); } catch (e) { return 'ERR ' + (e && e.message); }
    };
    await sleep(700);
    await exec(`localStorage.setItem('qfs_intro_done','1');
        try { App.closeIntro && App.closeIntro(); } catch(_){}
        try { App.closePresetWall && App.closePresetWall(true); } catch(_){} return true;`);
    for (let i = 0; i < 30; i++) { if (await exec(`return !!(window.App && App._deviceCutBackground)`)) break; await sleep(200); }

    // 合成两张「白底商品图」：底子 254、机身面 248、屏幕极暗、边缘 2px 过渡带。
    // 248 落在旧容差（254-14=240）里面、落在新容差（254-3=251）外面 —— 正好卡在分界上。
    const make = async (body) => exec(`
        const W = 600, H = 400;
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d', { willReadFrequently: true });
        g.fillStyle = '#FEFEFE'; g.fillRect(0, 0, W, H);                       // 白底 254
        // 机身：圆角矩形，面 ${body}
        g.fillStyle = '${body}';
        g.beginPath();
        if (g.roundRect) g.roundRect(80, 90, 440, 220, 16); else g.rect(80, 90, 440, 220);
        g.fill();
        // 顶盖：比机身再亮一点（真实机型顶盖就是最白的一块）
        g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(110, 92, 380, 26);
        // 屏幕
        g.fillStyle = '#1E2022'; g.fillRect(120, 150, 230, 130);
        // 边缘一圈很淡的轮廓（商品图的高光/阴影边）
        g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 2;
        g.beginPath();
        if (g.roundRect) g.roundRect(80, 90, 440, 220, 16); else g.rect(80, 90, 440, 220);
        g.stroke();
        const before = g.getImageData(0, 0, W, H).data.slice();
        App._deviceCutBackground(g, W, H);
        const after = g.getImageData(0, 0, W, H).data;
        const A = (x, y) => after[(y * W + x) * 4 + 3];
        const L = (x, y) => { const i = (y * W + x) * 4; return Math.round(after[i] * .299 + after[i + 1] * .587 + after[i + 2] * .114); };
        let semi = 0, opaque = 0;
        for (let i = 3; i < after.length; i += 4) {
            const a = after[i];
            if (a > 8 && a < 247) semi++; else if (a >= 247) opaque++;
        }
        // 顶盖中心、机身正面、屏幕：都必须是整块不透明
        return JSON.stringify({
            W, H,
            bgCorner: A(3, 3), bgRight: A(W - 6, H >> 1), bgBottom: A(W >> 1, H - 4),
            topPlate: A(300, 104), topPlateLum: L(300, 104),
            bodyFace: A(300, 300), bodyLum: L(300, 300),
            screen: A(200, 210),
            semi, opaque
        });`);

    const white = JSON.parse(String(await make('#F8F8F8')));
    check(white.bgCorner === 0 && white.bgRight === 0 && white.bgBottom === 0,
        '白底：四边背景被去掉（alpha=0）', `corner=${white.bgCorner} right=${white.bgRight} bottom=${white.bgBottom}`);
    check(white.topPlate === 255,
        '白底白机身：顶盖（离底子最近的机身面）没被啃', `alpha=${white.topPlate} lum=${white.topPlateLum}`);
    check(white.bodyFace === 255, '白底白机身：机身正面完整', `alpha=${white.bodyFace} lum=${white.bodyLum}`);
    check(white.screen === 255, '白底白机身：屏幕/按键等深色部件完整', `alpha=${white.screen}`);
    check(white.semi > 300, '边缘是羽化过渡带，不是 1px 硬台阶', `semi=${white.semi}`);
    check(white.opaque > 60000, '机身面积没有被整体削掉（没有 2px 腐蚀）', `opaque=${white.opaque}`);

    const dark = JSON.parse(String(await make('#3A3F44')));
    check(dark.bgCorner === 0 && dark.bgRight === 0,
        '深色机身：背景同样去掉', `corner=${dark.bgCorner} right=${dark.bgRight}`);
    check(dark.bodyFace === 255 && dark.topPlate === 255,
        '深色机身：机身与顶盖完整', `face=${dark.bodyFace} plate=${dark.topPlate}`);

    // 原图回归：把用户那张白底相机图跑一遍，机身顶盖/挂绳孔不能出现内部透明缺口
    const alphaRun = await exec(`
        const W = 300, H = 200;
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d', { willReadFrequently: true });
        g.fillStyle = '#FEFEFE'; g.fillRect(0, 0, W, H);
        g.fillStyle = '#F4F4F4'; g.fillRect(40, 60, 220, 90);      // 机身 244：旧容差也会啃
        g.fillStyle = '#1E2022'; g.fillRect(70, 80, 70, 50);       // 屏幕
        App._deviceCutBackground(g, W, H);
        const d = g.getImageData(0, 0, W, H).data;
        // 沿机身顶边扫：顶盖那条 244 的面上不允许出现"透明缺口夹在不透明之间"
        let holes = 0, x0 = -1, x1 = -1;
        for (let x = 0; x < W; x++) if (d[((60 + 6) * W + x) * 4 + 3] > 8) { if (x0 < 0) x0 = x; x1 = x; }
        for (let x = x0; x >= 0 && x <= x1; x++) if (d[((60 + 6) * W + x) * 4 + 3] <= 8) holes++;
        return JSON.stringify({ holes, run: x1 - x0 + 1 });`);
    const ar = JSON.parse(String(alphaRun));
    check(ar.holes === 0, '顶盖扫描线里没有透明缺口（不再"被咬"）', `holes=${ar.holes} 机身宽=${ar.run}`);

    console.log(fails.length ? `\n共 ${fails.length} 项失败` : '\n全部通过');
    app.exit(fails.length ? 1 : 0);
}
app.whenReady().then(main);
