// 机型驱动预设改造的离屏视觉验证：横图套用预设 → 参数面板（机型下拉/背景色/适配/旋转）+ 画布。
// 用法: node tools/run-electron.js tools/shot-device-presets-verify.js
// 输出: .tmp/device-presets/*.png（.tmp 已 gitignore）
'use strict';
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.tmp', 'device-presets');
// QF_ORIENT=landscape → 换一张横图跑同一套流程，核对「横图时机身也横放」。
// QF_ORIENT=square → 方图进横槽会留白，核对留白处露的是相机 LCD 黑屏而不是画布底色。
// QF_PRESET=机身档案卡 / 器材进化轴 → 换预设核对竖放版式框没压到标题/文字。
const ORIENT = String(process.env.QF_ORIENT || 'portrait');
const PRESET = String(process.env.QF_PRESET || '机身剪影角标');
const SCREENROT = Number(process.env.QF_SCREENROT || 0) || 0;
const SUFFIX = (ORIENT === 'landscape' ? '-landscape' : (ORIENT === 'square' ? '-square' : ''))
    + (PRESET === '机身档案卡' ? '-card' : (PRESET === '器材进化轴' ? '-axis' : ''))
    + (SCREENROT ? '-rot' + SCREENROT : '');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
protocol.registerSchemesAsPrivileged([
    { scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

ipcMain.handle('list-presets', () => fs.readdirSync(path.join(ROOT, 'shared', 'presets')).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, '')));
ipcMain.handle('load-preset', (_e, n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'presets', n + '.json'), 'utf8')));
const MOCK = {
    builtin: [
        {
            id: 'nikon-z6iii', name: 'NIKON Z6 III', model: 'Z6 III', brand: 'NIKON', category: '全画幅',
            asset: 'assets/devices/nikon-z6iii.webp', size: { w: 2306, h: 1760 }, aliases: ['Z6III'],
            template: { layers: [
                { type: 'photo', x: 0.2069, y: 0.4797, w: 0.3775, h: 0.1606 },
                { type: 'image', x: 0.1, y: 0.3111, w: 0.8, h: 0.3659 }
            ] }
        },
        {
            id: 'sony-a7m2', name: 'SONY A7 II', model: 'A7 II', brand: 'SONY', category: '全画幅',
            asset: 'assets/devices/sony-a7m2.webp', size: { w: 2200, h: 1650 }, aliases: ['ILCE-7M2'],
            template: { layers: [
                { type: 'photo', x: 0.1888, y: 0.4708, w: 0.3781, h: 0.1703 },
                { type: 'image', x: 0.1, y: 0.3122, w: 0.8, h: 0.3636 }
            ] }
        },
        {
            id: 'nikon-d5200', name: '机型卡片 · NIKON D5200', model: 'D5200', brand: 'NIKON', category: 'APS-C',
            asset: 'assets/devices/nikon-d5200.webp', size: { w: 1259, h: 976 }, aliases: ['D5200'],
            template: { layers: [
                { type: 'photo', x: 0.2207, y: 0.5231, w: 0.3844, h: 0.191 },
                { type: 'image', x: 0.1, y: 0.335, w: 0.8, h: 0.4134 }
            ] }
        },
        {
            id: 'dji-osmo-pocket-3', name: 'DJI OSMO POCKET 3', model: 'OSMO POCKET 3', brand: 'DJI', category: 'Vlog',
            asset: 'assets/devices/dji-osmo-pocket-3.webp', size: { w: 1134, h: 3002 }, aliases: [],
            template: { layers: [
                { type: 'photo', x: 0.338, y: 0.4402, w: 0.3117, h: 0.1211 },
                { type: 'image', x: 0.32, y: 0.18, w: 0.36, h: 0.6353 }
            ] }
        }
    ], user: [], hiddenCount: 0, issues: [], orphans: []
};
ipcMain.handle('list-devices', () => MOCK);
for (const c of ['list-logos', 'list-textures', 'list-templates']) ipcMain.handle(c, () => []);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'save-template', 'load-template', 'delete-template', 'rename-template', 'export-template', 'export-qfs', 'save-user', 'logout-user', 'read-exif']) {
    ipcMain.handle(c, () => (c.startsWith('open') ? { canceled: true } : { ok: true }));
}

async function main() {
    protocol.handle('qflocal', (req) => {
        try {
            const u = new URL(req.url); const p = u.searchParams.get('p');
            if (!p || !fs.existsSync(p)) return new Response('NF', { status: 404 });
            return net.fetch(pathToFileURL(p).href);
        } catch (_) { return new Response('NF', { status: 404 }); }
    });
    const win = new BrowserWindow({
        width: 1400, height: 940, show: false, paintWhenInitiallyHidden: true,
        webPreferences: { preload: path.join(__dirname, 'preload-measure.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = (x) => win.webContents.executeJavaScript(x);
    for (let i = 0; i < 120; i++) { if (await exec('!!(window.App&&window.App.presets&&window.App.dom.canvas)')) break; await sleep(250); }

    const setup = await exec(`(async () => {
        const A = window.App;
        const ORIENT = ${JSON.stringify(ORIENT)};
        try{ localStorage.setItem('qfs_intro_done','1'); A.closeIntro&&A.closeIntro(); }catch(_){}
        for(let i=0;i<3;i++){ try{A.splashTick&&A.splashTick();}catch(_){} }
        try{A.teardownSplash&&A.teardownSplash();}catch(_){}
        if (A._wallActive && A.closePresetWall) { A.closePresetWall(true); await new Promise(r=>setTimeout(r,260)); }
        try{ await A.loadPresets(); }catch(e){}
        try{ await A.refreshDevices(true); }catch(e){}
        // 一张图（竖图 2:3 / 横图 3:2：顶部暖橙 + 太阳，底部深蓝 + 白标），核对机身朝向与屏幕里的原图
        const W = ORIENT === 'landscape' ? 1500 : (ORIENT === 'square' ? 1200 : 1000);
        const H = ORIENT === 'landscape' ? 1000 : (ORIENT === 'square' ? 1200 : 1500);
        const c=document.createElement('canvas'); c.width=W; c.height=H;
        const g=c.getContext('2d');
        const grd=g.createLinearGradient(0,0,0,H);
        grd.addColorStop(0,'#ffb85c'); grd.addColorStop(0.55,'#f2695c'); grd.addColorStop(1,'#1e2a4a');
        g.fillStyle=grd; g.fillRect(0,0,W,H);
        g.fillStyle='#fff2cc'; g.beginPath(); g.arc(W/2,H*0.29,Math.min(W,H)*0.15,0,Math.PI*2); g.fill();
        g.fillStyle='#ffffff'; g.fillRect(W*0.12,H*0.83,W*0.76,H*0.06);
        g.fillStyle='#1e2a4a'; g.font='bold 52px sans-serif'; g.textAlign='center'; g.fillText('BOTTOM',W/2,H*0.87);
        g.fillStyle='#ffffff'; g.font='bold 44px sans-serif'; g.fillText('TOP', W/2, H*0.09);
        const im=new Image(); await new Promise(r=>{im.onload=r;im.src=c.toDataURL('image/jpeg',0.92);});
        const img={el:im,name:ORIENT+'-photo.jpg',w:W,h:H,exif:{make:'NIKON CORPORATION',model:'NIKON Z 6_3'}};
        A.image=img; A.images=[img]; A.imageTemplates=new Map(); A.selectedIdx=[0]; A.currentIdx=0; A.selectedEls=[];
        A.template=A.defaultTemplate(); A.normalizeTemplate();
        if(A.afterImageSelect) A.afterImageSelect();
        const p=(A.presets||[]).find(p=>p.templateName===${JSON.stringify(PRESET)});
        A.applyPreset(p);
        await new Promise(r=>setTimeout(r,500));
        if(A.switchTab)A.switchTab('canvas');
        if(A.setCanvasSubTab)A.setCanvasSubTab('border');
        await new Promise(r=>setTimeout(r,200));
        // 模拟用户在「机身机型」下拉里选 NIKON D5200
        const sel=document.querySelector('#presetParamPanel select[data-pp-type="device"]');
        if(sel){ sel.value='nikon-d5200'; sel.dispatchEvent(new Event('change',{bubbles:true})); }
        await new Promise(r=>setTimeout(r,500));
        // QF_SCREENROT：给屏幕图设可见角度（触发 ④ 预旋转缓存路径），验证旋转后照片正立无变形。
        const SCREENROT = ${JSON.stringify(SCREENROT)};
        if (SCREENROT) {
            const scrL=(A.template.aiLayers||[]).find(l=>l.role==='gearScreen');
            if (scrL) { scrL.photoRot = SCREENROT; A.scheduleRender && A.scheduleRender(true); }
            await new Promise(r=>setTimeout(r,300));
        }
        const host=document.getElementById('presetParamPanel');
        const layers=A.template.aiLayers||[];
        const gear=layers.find(l=>l.role==='gear');
        const scr=layers.find(l=>l.role==='gearScreen');
        const photo=layers.find(l=>l.role==='photo');
        const sub=layers.find(l=>l.role==='sub');
        const model=layers.find(l=>l.role==='model');
        const cur=sel||document.querySelector('#presetParamPanel select[data-pp-type="device"]');
        const titleEl=document.querySelector('#presetParamPanel [data-pp-key="modelText"]');
        const subEl=document.querySelector('#presetParamPanel [data-pp-key="subText"]');
        return { panel:host?host.querySelectorAll('[data-pp-key]').length:0, fit:photo&&photo.fit, screenFit:scr&&scr.fit,
            orient:ORIENT, gearRot:gear&&gear.rotate, screenRot:scr&&scr.rotate,
            dev:(A._ppDeviceOptions()||[]).length, sel:cur?cur.value:'',
            gearSrc:gear&&gear.src, screen:scr?{x:scr.x,y:scr.y,w:scr.w,h:scr.h,link:scr.link}:null,
            modelText:model&&model.text, subText:sub&&sub.text,
            titleInput:titleEl&&titleEl.value, subInput:subEl&&subEl.value };
    })()`);
    console.log('SETUP', JSON.stringify(setup));
    win.showInactive();
    await sleep(300);

    const shot = async (name, sel) => {
        const box = await exec(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null;
            const r=el.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}; })()`);
        const img = await win.webContents.capturePage(box && box.width > 10 ? box : undefined);
        const file = path.join(OUT, name + SUFFIX + '.png');
        fs.writeFileSync(file, img.toPNG());
        console.log('SHOT', file, box ? `${box.width}x${box.height}` : 'full');
    };
    const full = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, 'verify-full' + SUFFIX + '.png'), full.toPNG());
    console.log('SHOT', path.join(OUT, 'verify-full' + SUFFIX + '.png'));
    await shot('param-panel', '#presetParamPanel');
    await exec("(() => { let p=document.getElementById('presetParamPanel'); while(p && p!==document.body){ if(p.scrollHeight>p.clientHeight+4){ p.scrollTop=p.scrollHeight; break; } p=p.parentElement; } })()");
    await sleep(250);
    await shot('param-panel-bottom', '#presetParamPanel');
    await shot('canvas', '#stage');

    win.destroy();
    app.exit(0);
}
app.whenReady().then(main).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
