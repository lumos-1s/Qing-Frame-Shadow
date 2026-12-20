// 机型驱动预设（机身剪影角标 / 机身档案卡 / 器材进化轴 / 参数刻度尺）专属参数面板回归。
//
// 覆盖：
//  ① 四款预设都在预设库里，且带 presetParams + aiLayers
//  ② 套用后「边框」子页出现 #presetParamPanel，控件数与 schema 一致；经典 5 个图层组让位
//  ③ 滑块改动真的落到 aiLayers（透明度 / 缩放 / 字号 / 刻度高度）
//  ④ 文字框改动真的落到 aiLayers 的 text
//  ⑤ 恢复默认回到预设原始图层
//  ⑥ 拖动滑块/输入文字后 undo 能还原（走真实手势：focus → input → change）
//  ⑦ 手动拖动过的图层不会被下一个滑块改动吃掉（增量写回）
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
protocol.registerSchemesAsPrivileged([
    { scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);
ipcMain.handle('list-presets', () => fs.readdirSync(path.join(ROOT, 'shared', 'presets')).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, '')));
ipcMain.handle('load-preset', (_e, n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'presets', n + '.json'), 'utf8')));
// 机型库：给机型下拉 / EXIF 自动匹配提供几台可识别的假机型（含横竖两种素材比例）。
// template.layers 带该机型自己的屏幕洞（photo）与机身框（image）——换机型重算屏幕槽靠它。
const MOCK_DEVICES = {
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
            // 天生竖屏机型（遥控器/手机类）：横素材 + preferNativeOrientation，
            // 竖图时也不该被 _ppSyncBodyOrient 转成竖放。
            id: 'dji-native-rc', name: 'DJI NATIVE RC', model: 'NATIVE RC', brand: 'DJI', category: 'Vlog',
            asset: 'assets/devices/dji-native-rc.webp', size: { w: 2200, h: 1650 }, aliases: [],
            preferNativeOrientation: true,
            template: { layers: [
                { type: 'photo', x: 0.2, y: 0.48, w: 0.38, h: 0.16 },
                { type: 'image', x: 0.1, y: 0.31, w: 0.8, h: 0.37 }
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
    ],
    user: [], hiddenCount: 0, issues: [], orphans: []
};
ipcMain.handle('list-devices', () => MOCK_DEVICES);
for (const c of ['list-logos', 'list-textures', 'list-templates']) ipcMain.handle(c, () => []);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'save-template', 'load-template', 'delete-template', 'rename-template', 'export-template', 'export-qfs', 'save-user', 'logout-user', 'read-exif']) {
    ipcMain.handle(c, () => (c.startsWith('open') ? { canceled: true } : { ok: true }));
}

const SCENARIOS = `
(async () => {
    const A = window.App;
    if (typeof A.loadPresets === 'function') { try { await A.loadPresets(); } catch (e) {} }
    // 机型库：让机型下拉 / EXIF 自动匹配拿到数据（真实环境是 refreshDevices 异步加载的）
    if (typeof A.refreshDevices === 'function') { try { await A.refreshDevices(true); } catch (e) {} }
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const clone = (v) => JSON.parse(JSON.stringify(v));
    const near = (a, b, tol) => Math.abs(Number(a) - Number(b)) <= (tol == null ? 1e-4 : tol);
    const mkImg = async (w, h, col) => {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d'); g.fillStyle = col; g.fillRect(0, 0, w, h);
        const im = new Image();
        await new Promise(r => { im.onload = r; im.src = c.toDataURL('image/jpeg', 0.9); });
        return { el: im, name: 'pp-test.jpg', w, h, exif: {} };
    };
    const TARGETS = ['机身剪影角标', '机身档案卡', '器材进化轴', '参数刻度尺'];
    const presets = A.presets || [];
    const out = [];

    for (const name of TARGETS) {
        const preset = presets.find(p => p.templateName === name);
        if (!preset) { out.push({ name, missing: true, checks: [] }); continue; }
        const rec = { name, missing: false, checks: [] };
        const ck = (label, ok, got) => rec.checks.push([label, !!ok, got == null ? '' : String(got)]);

        const im = await mkImg(1400, 1050, '#6c8fb4');
        A.image = im; A.images = [im]; A.imageTemplates = new Map();
        A.selectedIdx = [0]; A.currentIdx = 0; A.selectedEls = [];
        A.template = A.defaultTemplate();
        A.normalizeTemplate(); if (A.invalidateStyleCaches) A.invalidateStyleCaches();
        if (A.updateEmptyState) A.updateEmptyState();
        A.scheduleRender(true); await wait(250);

        A.applyPreset(preset);
        await wait(350);
        if (A.switchTab) A.switchTab('canvas');
        if (A.setCanvasSubTab) A.setCanvasSubTab('border');
        await wait(80);

        const host = document.getElementById('presetParamPanel');
        const items = [];
        (preset.presetParams.groups || []).forEach(g => (g.items || []).forEach(it => items.push(it)));
        // 控件不再只有 input：机型/适配是 select，旋转是一组 button。
        // 每个 item 只算 1 个（旋转的 4 个按钮算一组），用 key 去重。
        const ctlCount = (k) => host ? host.querySelectorAll('[data-pp-key="' + k + '"]').length : 0;
        const inputs = items.reduce((n, it) => n + (ctlCount(it.k) > 0 ? 1 : 0), 0);
        const groups = Array.from(document.querySelectorAll('#panel-border .ctl-grp-layers'));
        const groupsHidden = groups.length > 0 && groups.every(el => el.style.display === 'none');
        const bpsHidden = document.getElementById('borderPresetState').hidden;
        ck('预设带 schema', Array.isArray(preset.aiLayers) && items.length > 0, 'items=' + items.length);
        ck('面板出现且控件齐全', !!(host && !host.hidden && inputs === items.length), 'controls=' + inputs + '/' + items.length);
        ck('经典图层组让位', groupsHidden && bpsHidden, 'groupsHidden=' + groupsHidden + ' bpsHidden=' + bpsHidden);

        const baseLayers = clone(preset.aiLayers);
        const layer = (role) => (A.template.aiLayers || []).find(l => l && l.role === role);
        const textOf = (role) => { const l = layer(role); return l ? l.text : ''; };
        // 主照片走 fit:auto —— 横图自动 cover 铺满、竖图 contain 完整，解决「横图太小」。
        // 参数刻度尺不是机型驱动预设，仍保持 contain。
        const wantFit = name === '参数刻度尺' ? 'contain' : 'auto';
        ck('主照片横竖自适应(fit:' + wantFit + ')', layer('photo') && layer('photo').fit === wantFit, layer('photo') ? layer('photo').fit : 'none');
        const photoCnt = (A.template.aiLayers || []).filter(l => l && l.type === 'photo').length;
        const wantPhotos = name === '器材进化轴' ? 4 : (name === '参数刻度尺' ? 1 : 2);
        ck('照片槽数(主图+机身屏幕)', photoCnt === wantPhotos, photoCnt + ' / ' + wantPhotos);

        const fire = (el, ev) => el.dispatchEvent(new Event(ev, { bubbles: true }));
        const setRange = (key, val, withGesture) => {
            const el = host.querySelector('[data-pp-key="' + key + '"]');
            if (!el) return false;
            if (withGesture) el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            el.value = String(val);
            fire(el, 'input');
            if (withGesture) { fire(el, 'change'); el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); }
            return true;
        };
        const setText = (key, val) => {
            const el = host.querySelector('[data-pp-key="' + key + '"]');
            if (!el) return false;
            // 隐藏窗口里 el.focus() 不会真的触发 focus 事件；直接派发，模拟真实点进输入框
            el.dispatchEvent(new Event('focus'));
            el.value = val;
            fire(el, 'input');
            fire(el, 'change');
            el.dispatchEvent(new Event('blur'));
            return true;
        };
        const outOf = (key) => { const el = host.querySelector('[data-pp-out="' + key + '"]'); return el ? el.textContent : ''; };

        // 新控件：背景色 / 照片适配 / 机身旋转 / 机型下拉（仅三款机型驱动预设，参数刻度尺没有）
        if (name !== '参数刻度尺') {
        const setColor = (key, val) => {
            const el = host.querySelector('[data-pp-key="' + key + '"][data-pp-type="color"]');
            if (!el) return false;
            el.value = val; fire(el, 'input'); fire(el, 'change'); return true;
        };
        const setSelect = (key, val) => {
            const el = host.querySelector('[data-pp-key="' + key + '"][data-pp-type="select"]');
            if (!el) return false;
            el.value = val; fire(el, 'change'); return true;
        };
        const clickRotate = (key, val) => {
            const btn = host.querySelector('[data-pp-key="' + key + '"][data-pp-type="rotate"][data-pp-val="' + val + '"]');
            if (!btn) return false;
            btn.click(); return true;
        };
        ck('背景色控件存在', !!host.querySelector('[data-pp-type="color"]'));
        ck('照片适配控件存在', !!host.querySelector('[data-pp-type="select"]'));
        ck('机身旋转控件存在', !!host.querySelector('[data-pp-type="rotate"]'));
        ck('机型下拉存在', !!host.querySelector('[data-pp-type="device"]'));
        // 照片取景：缩放 / 左右 / 上下（drawPhoto 的 zoom / offsetX / offsetY）
        setColor('bgColor', '#223344');
        ck('背景色改落到 paper.fill', layer('paper').fill.toLowerCase() === '#223344', layer('paper').fill);
        setSelect('photoFit', 'cover');
        ck('照片适配改落到 fit', layer('photo').fit === 'cover', layer('photo').fit);
        setSelect('photoFit', 'auto');
        setRange('photoZoom', 150);
        ck('照片缩放落到 zoom', near(layer('photo').zoom, 1.5), layer('photo').zoom);
        setRange('photoX', -40);
        ck('照片左右落到 offsetX', near(layer('photo').offsetX, -0.4), layer('photo').offsetX);
        setRange('photoY', 60);
        ck('照片上下落到 offsetY', near(layer('photo').offsetY, 0.6), layer('photo').offsetY);
        setRange('photoZoom', 100);
        const sizeItem = items.find(it => it.k === 'gearSize' || it.k === 'camSize');
        ck('机身图大小可缩可放(60~140%)', !!sizeItem && Number(sizeItem.min) <= 60 && Number(sizeItem.max) >= 140,
            sizeItem ? sizeItem.min + '~' + sizeItem.max : 'none');
        const rotKey = name === '器材进化轴' ? 'camRotate' : 'gearRotate';
        const rotRoles = name === '器材进化轴' ? ['cam1', 'cam2', 'cam3'] : ['gear'];
        const clicked = clickRotate(rotKey, 90);
        ck('机身旋转落到 rotate', clicked && rotRoles.every(r => layer(r) && Number(layer(r).rotate) === 90),
            'clicked=' + clicked + ' ' + rotRoles.map(r => layer(r) ? layer(r).rotate : 'MISSING:' + r).join(','));
        clickRotate(rotKey, 0);

        // 机型下拉：选一台竖素材机型，机身图 src 换掉且自动转 90°（横槽装竖机身）
        const devKey = name === '器材进化轴' ? 'device1' : 'device';
        const devRole = name === '器材进化轴' ? 'cam1' : 'gear';
        const setDevice = (key, val) => {
            const el = host.querySelector('[data-pp-key="' + key + '"][data-pp-type="device"]');
            if (!el) return false;
            el.value = val; fire(el, 'change'); return true;
        };
        const src0 = layer(devRole) ? layer(devRole).src : '(MISSING ' + devRole + ')';
        const devOpts = A._ppDeviceOptions ? A._ppDeviceOptions() : [];
        ck('机型库已加载(下拉有选项)', devOpts.length > 0, 'devices=' + devOpts.length);
        setDevice(devKey, 'dji-osmo-pocket-3');
        const devL = layer(devRole);
        ck('机型下拉换机身图', !!devL && devL.src.indexOf('dji-osmo-pocket-3') >= 0 && devL.src !== src0, devL ? devL.src : 'MISSING');
        ck('竖素材自动转90°', !!devL && Number(devL.rotate) === 90, devL ? devL.rotate : 'MISSING');
        const dl2 = layer(devRole);
        ck('旋转后视觉框=w/h互换(中心不变)', !!dl2 && near(dl2.w, (baseLayers.find(l => l.role === devRole) || {}).h, 1e-3)
            && near(dl2.h, (baseLayers.find(l => l.role === devRole) || {}).w, 1e-3),
            dl2 ? dl2.w + 'x' + dl2.h : 'MISSING');
        // 品牌字标：nameField=name 的两款，换机型后文字带品牌前缀、brandStyle 标记保留；
        // 引擎据此按厂商字体/色渲染开头品牌词（进化轴机身名是纯型号，不参与）。
        // 此时机型下拉还是 DJI（上一行刚换过去），先验证品牌词跟随。
        if (name !== '器材进化轴') {
            const brandRole = name === '机身剪影角标' ? 'model' : 'title';
            const bl = layer(brandRole);
            ck('品牌文字层保留 brandStyle 标记', !!bl && bl.brandStyle === true,
                bl ? String(bl.brandStyle) : 'MISSING');
            ck('换机型后品牌词跟随(DJI)', textOf(brandRole) === 'DJI OSMO POCKET 3', textOf(brandRole));
        }

        // 换回横素材：自动转正 + w/h 恢复
        setDevice(devKey, 'nikon-z6iii');
        const dl3 = layer(devRole);
        ck('横素材自动转正', !!dl3 && Number(dl3.rotate) === 0, dl3 ? dl3.rotate : 'MISSING');
        ck('换回横素材 w/h 恢复', !!dl3 && near(dl3.w, (baseLayers.find(l => l.role === devRole) || {}).w, 1e-3), dl3 ? dl3.w : 'MISSING');
        if (name !== '器材进化轴') ck('机型名随机型填', textOf(name === '机身剪影角标' ? 'model' : 'title') === 'NIKON Z6 III', textOf(name === '机身剪影角标' ? 'model' : 'title'));

        if (name !== '器材进化轴') {
            const brandRole = name === '机身剪影角标' ? 'model' : 'title';
            ck('换机型后品牌词跟随(NIKON)', String(textOf(brandRole)).indexOf('NIKON ') === 0, textOf(brandRole));
        }

        // 机型下拉旁的内联旋转按钮：逐台 +90°，屏幕槽跟随机身一起转（进化轴只转这一台）
        const devBtn = host.querySelector('[data-pp-type="devrot"][data-pp-key="' + devKey + '"]');
        ck('机型下拉旁有旋转按钮', !!devBtn, devBtn ? devBtn.textContent.trim() : 'none');
        if (devBtn) {
            const scRole = name === '器材进化轴' ? 'cam1Screen' : 'gearScreen';
            const g0 = layer(devRole), sc0 = layer(scRole);
            const cx0 = g0.x + g0.w / 2, cy0 = g0.y + g0.h / 2;
            const sdx = (sc0.x + sc0.w / 2) - cx0, sdy = (sc0.y + sc0.h / 2) - cy0;
            devBtn.click();
            const g1 = layer(devRole), sc1 = layer(scRole);
            ck('下拉旋转按钮 +90°', Number(g1.rotate) === 90, g1.rotate);
            ck('旋转后屏幕槽同角度跟着转', Number(sc1.rotate) === 90, sc1.rotate);
            // 屏幕槽中心应绕机身中心转 90°：像素空间 (dx*r, dy) → (-dy, dx*r)
            // （2:3 画布 r=2/3；归一化坐标的 x 单位是画布宽，换算回比例坐标要除掉 r）
            const ratio = 2 / 3;
            const ncx = g1.x + g1.w / 2, ncy = g1.y + g1.h / 2;
            const scx1 = sc1.x + sc1.w / 2, scy1 = sc1.y + sc1.h / 2;
            ck('旋转后屏幕槽绕机身中心对齐', near((scx1 - ncx) * ratio, -sdy, 1e-3) && near(scy1 - ncy, sdx * ratio, 1e-3),
                ((scx1 - ncx) * ratio).toFixed(4) + ',' + (scy1 - ncy).toFixed(4) + ' expect ' + (-sdy).toFixed(4) + ',' + (sdx * ratio).toFixed(4));
            if (name === '器材进化轴') {
                ck('进化轴只转被点的那台', Number(layer('cam2').rotate) === 0 && Number(layer('cam3').rotate) === 0,
                    [layer('cam1').rotate, layer('cam2').rotate, layer('cam3').rotate].join(','));
            }
            devBtn.click(); devBtn.click(); devBtn.click();
            ck('下拉旋转按钮循环回 0°', Number(layer(devRole).rotate) === 0 && Number(layer(scRole).rotate) === 0,
                layer(devRole).rotate + '/' + layer(scRole).rotate);
        }

        // 机身随照片横竖自动转向：竖图 → 机身竖放（屏幕变竖，原图整张铺满），横图 → 机身横放还原
        const oScr = name === '器材进化轴' ? 'cam1Screen' : 'gearScreen';
        const oRoles = name === '器材进化轴' ? ['cam1', 'cam2', 'cam3'] : ['gear'];
        const gLand = { x: layer(devRole).x, y: layer(devRole).y, w: layer(devRole).w, h: layer(devRole).h,
            rot: Number(layer(devRole).rotate) || 0 };
        const imLand = A.image;
        A.image = await mkImg(900, 1500, '#a88b6c');
        const didP = A._ppSyncBodyOrient ? A._ppSyncBodyOrient() : false;
        const gP = layer(devRole), scP = layer(oScr);
        ck('竖图→机身自动竖放(rotate=90)', didP && oRoles.every((r) => Number(layer(r).rotate) === 90),
            oRoles.map((r) => layer(r).rotate).join(','));
        ck('竖图→屏幕槽跟着变竖(rotate=90)', Number(scP.rotate) === 90, scP.rotate);
        ck('竖图→屏幕照片保持正立(photoRot=0)', Number(scP.photoRot || 0) === 0, scP.photoRot);
        const pb = (baseLayers.find((l) => l.role === devRole) || {}).portraitBox;
        const rv = 2 / 3;
        ck('竖图→机身落在竖放版式框(中心不漂、视觉框为竖)', !!pb && pb.h > pb.w * rv
            && near(gP.x + gP.w / 2, pb.x + pb.w / 2, 1e-3)
            && near(gP.y + gP.h / 2, pb.y + pb.h / 2, 1e-3)
            && near(gP.h / rv, pb.w, 1e-3) && near(gP.w * rv, pb.h, 1e-3),
            pb ? [gP.x + gP.w / 2, gP.y + gP.h / 2, gP.h / rv, gP.w * rv].map((v) => v.toFixed(4)).join(',') + ' box=' + JSON.stringify(pb) : 'none');
        A.image = await mkImg(1200, 1800, '#708090'); A.images = [A.image]; A.imageTemplates = new Map();
        if (A.afterImageSelect) A.afterImageSelect();
        ck('真实切图入口也按竖图保持机身竖放', Number(layer(devRole).rotate) === 90, layer(devRole).rotate);
        // 竖放状态下换机型：不能把机身转回横的，屏幕槽还要对齐新机型的洞位
        setDevice(devKey, 'sony-a7m2');
        const scSwap = layer(oScr), gSwap = layer(devRole);
        const holeS = (devOpts.find((x) => x.id === 'sony-a7m2') || {}).hole;
        const gCx = gSwap.x + gSwap.w / 2, gCy = gSwap.y + gSwap.h / 2;
        const sdx = holeS ? (holeS.u + holeS.uw / 2 - 0.5) * gSwap.w : 0;
        const sdy = holeS ? (holeS.v + holeS.vh / 2 - 0.5) * gSwap.h : 0;
        ck('竖图状态下换机型仍竖放且屏幕对齐新洞位', !!holeS && Number(gSwap.rotate) === 90 && Number(scSwap.rotate) === 90
            && near(scSwap.link.u, holeS.u, 1e-3) && near(scSwap.link.uw, holeS.uw, 1e-3)
            && near((scSwap.x + scSwap.w / 2 - gCx) * rv, -sdy, 1e-3)
            && near(scSwap.y + scSwap.h / 2 - gCy, sdx * rv, 1e-3),
            gSwap.rotate + '/' + scSwap.rotate + ' ' + scSwap.x.toFixed(4) + ',' + scSwap.y.toFixed(4));
        setDevice(devKey, 'nikon-z6iii');
        ck('竖图状态下换回原机型仍竖放', Number(layer(devRole).rotate) === 90, layer(devRole).rotate);

        // ③ 天生竖屏机型例外：preferNativeOrientation 的机身在竖图下不进入竖放（横素材保持 0°）。
        const nativeOpt = devOpts.find((x) => x.id === 'dji-native-rc');
        ck('机型库透传 preferNativeOrientation 字段', !!nativeOpt && nativeOpt.preferNativeOrientation === true,
            nativeOpt ? String(nativeOpt.preferNativeOrientation) : 'MISSING');
        setDevice(devKey, 'dji-native-rc');
        const gnat = layer(devRole);
        ck('竖图下原生竖屏机型不转竖放(保持0°)', !!gnat && Number(gnat.rotate) === 0, gnat ? gnat.rotate : 'MISSING');
        // 换回普通机型：竖图下应恢复竖放（证明开关只影响被标记的机型）。
        setDevice(devKey, 'nikon-z6iii');
        ck('换回普通机型竖图仍竖放', Number(layer(devRole).rotate) === 90, layer(devRole).rotate);

        A.image = imLand; A.images = [imLand];
        const didL = A._ppSyncBodyOrient ? A._ppSyncBodyOrient() : false;
        const gB = layer(devRole);
        ck('横图→机身回正且几何还原(不漂移)', didL && Number(gB.rotate) === gLand.rot
            && near(gB.x, gLand.x, 1e-3) && near(gB.y, gLand.y, 1e-3)
            && near(gB.w, gLand.w, 1e-3) && near(gB.h, gLand.h, 1e-3)
            && Number(layer(oScr).rotate) === 0,
            [gB.rotate, gB.x, gB.y, gB.w, gB.h].map((v) => Number(v).toFixed(4)).join(','));

        // 换机型：屏幕槽按新机型模板的洞位（photo 相对 image）重算，不再停在预设默认坐标
        const screenRole = name === '器材进化轴' ? 'cam1Screen' : 'gearScreen';
        const d5200 = devOpts.find((x) => x.id === 'nikon-d5200');
        ck('机型库带屏幕洞位数据', !!d5200 && !!d5200.hole && near(d5200.hole.uw, 0.4805, 1e-3),
            d5200 && d5200.hole ? JSON.stringify(d5200.hole) : 'none');
        setDevice(devKey, 'nikon-d5200');
        const g5200 = layer(devRole), sc5200 = layer(screenRole);
        ck('换机型后屏幕槽按新机型洞位重算',
            !!g5200 && !!sc5200 && !!sc5200.link && !!d5200 && !!d5200.hole
            && near(sc5200.link.u, d5200.hole.u, 1e-3) && near(sc5200.link.v, d5200.hole.v, 1e-3)
            && near(sc5200.link.uw, d5200.hole.uw, 1e-3) && near(sc5200.link.vh, d5200.hole.vh, 1e-3)
            && near(sc5200.x, g5200.x + sc5200.link.u * g5200.w, 1e-3)
            && near(sc5200.y, g5200.y + sc5200.link.v * g5200.h, 1e-3)
            && near(sc5200.w, sc5200.link.uw * g5200.w, 1e-3)
            && near(sc5200.h, sc5200.link.vh * g5200.h, 1e-3),
            sc5200 && sc5200.link ? JSON.stringify({ u: sc5200.link.u, uw: sc5200.link.uw, w: sc5200.w }) : 'none');
        // 面板「机型文字」输入框与画布文字都跟着下拉机型走；副标题画幅跟着 category 变
        const nameKey = name === '器材进化轴' ? 'name1' : (name === '机身档案卡' ? 'titleText' : 'modelText');
        const nameRole2 = name === '器材进化轴' ? 'name1' : (name === '机身档案卡' ? 'title' : 'model');
        const nameVal = textOf(nameRole2);
        const nameEl = host.querySelector('[data-pp-key="' + nameKey + '"]');
        ck('面板机型文字与选中相机一致', nameVal.indexOf('D5200') >= 0 && !!nameEl && nameEl.value === nameVal,
            (nameEl ? nameEl.value : 'no-el') + ' / ' + nameVal);
        if (name === '机身剪影角标') {
            ck('副标题画幅随相机参数更新', textOf('sub').indexOf('APS-C') === 0 && textOf('sub').indexOf('24.3MP') >= 0, textOf('sub'));
            const subEl = host.querySelector('[data-pp-key="subText"]');
            ck('面板副标题同步显示', !!subEl && subEl.value === textOf('sub'), subEl ? subEl.value : 'none');
        }
        // 屏幕图独立调节：6 个控件只落在屏幕槽/屏幕图，不动主机身与主照片
        const scrRoles = name === '器材进化轴' ? ['cam1Screen', 'cam2Screen', 'cam3Screen'] : ['gearScreen'];
        const scrLayers = () => scrRoles.map((r) => layer(r)).filter(Boolean);
        ck('屏幕图独立控件齐全', ['screenZoom', 'screenX', 'screenY', 'screenSlotSize', 'screenSlotX', 'screenSlotY']
            .every((k) => !!host.querySelector('[data-pp-key="' + k + '"]')));
        // 屏幕适配：默认「原图完整」(contain，不裁不虚化)，可手动切铺满/智能，不动主照片
        const mainFit0 = layer('photo').fit;
        ck('屏幕槽默认原图完整(contain，不裁不虚化)', scrLayers().length === scrRoles.length && scrLayers().every((l) => l.fit === 'contain'),
            scrLayers().map((l) => l.fit).join(','));
        ck('屏幕适配控件存在', !!host.querySelector('[data-pp-key="screenFit"][data-pp-type="select"]'));
        setSelect('screenFit', 'cover');
        ck('屏幕适配可切铺满裁切', scrLayers().every((l) => l.fit === 'cover') && layer('photo').fit === mainFit0,
            scrLayers().map((l) => l.fit).join(',') + ' photo=' + layer('photo').fit);
        setSelect('screenFit', 'smart');
        ck('屏幕适配可切智能', scrLayers().every((l) => l.fit === 'smart') && layer('photo').fit === mainFit0,
            scrLayers().map((l) => l.fit).join(','));
        setSelect('screenFit', 'contain');
        ck('屏幕适配切回原图完整', scrLayers().every((l) => l.fit === 'contain'),
            scrLayers().map((l) => l.fit).join(','));
        const mp0 = layer('photo');
        const main0 = { zoom: Number(mp0.zoom) || 1, offsetX: Number(mp0.offsetX) || 0, offsetY: Number(mp0.offsetY) || 0 };
        setRange('screenZoom', 150);
        ck('屏幕图缩放落到 zoom', scrLayers().length === scrRoles.length && scrLayers().every((l) => near(l.zoom, 1.5)),
            scrLayers().map((l) => l.zoom).join(','));
        setRange('screenX', -40);
        setRange('screenY', 60);
        ck('屏幕图左右/上下落到 offsetX/offsetY', scrLayers().length === scrRoles.length
            && scrLayers().every((l) => near(l.offsetX, -0.4) && near(l.offsetY, 0.6)),
            scrLayers().map((l) => l.offsetX + ',' + l.offsetY).join(' | '));
        const mpNow = layer('photo');
        ck('主照片取景不受屏幕图滑块影响',
            (Number(mpNow.zoom) || 1) === main0.zoom && (Number(mpNow.offsetX) || 0) === main0.offsetX
            && (Number(mpNow.offsetY) || 0) === main0.offsetY,
            [mpNow.zoom, mpNow.offsetX, mpNow.offsetY].join(','));
        const scPre = scrLayers()[0];
        const scCenter0 = { x: scPre.x + scPre.w / 2, y: scPre.y + scPre.h / 2 };
        setRange('screenSlotSize', 120);
        const scScaled = layer(screenRole);
        ck('屏幕槽大小绕槽心缩放', !!scScaled.link && near(scScaled.link.sc, 1.2)
            && near(scScaled.w, scScaled.link.uw * 1.2 * layer(devRole).w, 1e-3)
            && near(scScaled.x + scScaled.w / 2, scCenter0.x, 1e-3) && near(scScaled.y + scScaled.h / 2, scCenter0.y, 1e-3),
            scScaled.w + ' center=' + (scScaled.x + scScaled.w / 2).toFixed(4));
        const scScaledX = scScaled.x, scScaledY = scScaled.y;
        setRange('screenSlotX', 40);
        const scMovedX = layer(screenRole);
        ck('屏幕槽左右微调落位', !!scMovedX.link && near(scMovedX.link.du, 0.02)
            && near(scMovedX.x - scScaledX, 0.02 * layer(devRole).w, 1e-3),
            (scMovedX.x - scScaledX).toFixed(4) + ' du=' + (scMovedX.link && scMovedX.link.du));
        const scMovedXx = scMovedX.x, scMovedXy = scMovedX.y;
        setRange('screenSlotY', -40);
        const scMovedY = layer(screenRole);
        ck('屏幕槽上下微调落位', !!scMovedY.link && near(scMovedY.link.dv, -0.02)
            && near(scMovedY.y - scMovedXy, -0.02 * layer(devRole).h, 1e-3),
            (scMovedY.y - scMovedXy).toFixed(4) + ' dv=' + (scMovedY.link && scMovedY.link.dv));
        // 还原屏幕调节，避免影响后面的机身/文字断言
        setRange('screenZoom', 100); setRange('screenX', 0); setRange('screenY', 0);
        setRange('screenSlotSize', 100); setRange('screenSlotX', 0); setRange('screenSlotY', 0);
        const scBack = layer(screenRole);
        ck('屏幕微调可归位', near(scBack.x, layer(devRole).x + scBack.link.u * layer(devRole).w, 1e-3)
            && near(scBack.y, layer(devRole).y + scBack.link.v * layer(devRole).h, 1e-3)
            && near(scBack.w, scBack.link.uw * layer(devRole).w, 1e-3),
            scBack.x + ',' + scBack.y + ' ' + scBack.w);
        // 机内图片角度单独调：屏幕图角度只改屏幕槽的 photoRot，机身 rotate 与主照片不动
        ck('屏幕图角度按钮齐全', [0, 90, 180, 270].every((d) => !!host.querySelector('[data-pp-key="screenRot"][data-pp-type="rotate"][data-pp-val="' + d + '"]')),
            host.querySelectorAll('[data-pp-key="screenRot"]').length);
        const gearRot0 = Number(layer(devRole).rotate) || 0;
        const mainPhoto0 = { rot: Number(layer('photo').photoRot) || 0, rot2: Number(layer('photo').rotate) || 0 };
        clickRotate('screenRot', 90);
        ck('屏幕图角度落到 photoRot=90', scrLayers().length === scrRoles.length && scrLayers().every((l) => Number(l.photoRot) === 90),
            scrLayers().map((l) => l.photoRot).join(','));
        ck('转屏幕图不动机身角度与主照片', (Number(layer(devRole).rotate) || 0) === gearRot0
            && (Number(layer('photo').photoRot) || 0) === mainPhoto0.rot
            && (Number(layer('photo').rotate) || 0) === mainPhoto0.rot2,
            'gear=' + layer(devRole).rotate + ' photo=' + layer('photo').rotate + '/' + layer('photo').photoRot);
        ck('屏幕图角度按钮高亮同步', (() => {
            const on = host.querySelector('[data-pp-key="screenRot"][data-pp-type="rotate"].on');
            return !!on && Number(on.dataset.ppVal) === 90;
        })());
        clickRotate('screenRot', 0);
        ck('屏幕图角度可转回 0°', scrLayers().every((l) => Number(l.photoRot || 0) === 0), scrLayers().map((l) => l.photoRot).join(','));
        } // end 新控件（仅三款机型驱动预设）

        if (name === '机身剪影角标') {
            const gear0 = layer('gear'), gw0 = gear0.w;
            const ph0 = layer('photo'), bd0 = layer('badge');
            const overlap = !(bd0.x >= ph0.x + ph0.w || bd0.x + bd0.w <= ph0.x || bd0.y >= ph0.y + ph0.h || bd0.y + bd0.h <= ph0.y);
            ck('角标不遮照片', !overlap, 'badge y=' + bd0.y + '..' + (bd0.y + bd0.h).toFixed(4) + ' photo bottom=' + (ph0.y + ph0.h).toFixed(4));
            const sc0 = layer('gearScreen');
            ck('角标机身屏幕槽对齐机身洞', !!sc0 && near(sc0.w, sc0.link.uw * gear0.w, 1e-3)
                && near(sc0.x, gear0.x + sc0.link.u * gear0.w, 1e-3)
                && near(sc0.y, gear0.y + sc0.link.v * gear0.h, 1e-3),
                sc0 ? (sc0.x + ',' + sc0.y + ' ' + sc0.w + 'x' + sc0.h) : 'none');
            setRange('photoRadius', 60);
            ck('照片圆角落到 radius', near(layer('photo').radius, 60 * 0.0005), layer('photo').radius);
            ck('滑块读数同步', outOf('photoRadius') === '60', outOf('photoRadius'));
            setRange('gearSize', 105);
            ck('机身图大小按比例缩放', near(layer('gear').w, gw0 * 1.05, 1e-3), layer('gear').w);
            ck('角标屏幕槽跟随机身缩放', near(layer('gearScreen').w, layer('gear').w * layer('gearScreen').link.uw, 1e-3), layer('gearScreen').w);
            const gy0 = layer('gear').y;
            setRange('gearY', 20);
            ck('机身图可上下移动', near(layer('gear').y, gy0 + 20 * 0.001, 1e-3), layer('gear').y);
            ck('上下移动后屏幕槽跟着走', near(layer('gearScreen').y, layer('gear').y + layer('gearScreen').link.v * layer('gear').h, 1e-3), layer('gearScreen').y);
            const pre = { badge: layer('badge').x, gear: layer('gear').x, model: layer('model').x, scr: layer('gearScreen').x };
            setRange('badgeX', 12);
            ck('角标整体平移(纸签/机身/文字/屏幕)',
                near(layer('badge').x, pre.badge + 0.012, 1e-3) && near(layer('gear').x, pre.gear + 0.012, 1e-3)
                && near(layer('model').x, pre.model + 0.012, 1e-3) && near(layer('gearScreen').x, pre.scr + 0.012, 1e-3),
                [layer('badge').x, layer('gear').x, layer('model').x, layer('gearScreen').x].map(v => v.toFixed(4)).join(','));
            setText('modelText', 'CANON EOS R5');
            ck('机型文字落到 text', textOf('model') === 'CANON EOS R5', textOf('model'));
            setText('subText', '35MM FULL FRAME');
            ck('副标题落到 text', textOf('sub') === '35MM FULL FRAME', textOf('sub'));
            const size0 = layer('model').size;
            setRange('textSize', 110);
            ck('文字字号按比例缩放', near(layer('model').size, size0 * 1.1, 1e-4), layer('model').size + ' vs ' + (size0 * 1.1).toFixed(5));

            // 画布四角手柄缩放机身：往框心拖时 ratio 会掉到 0.05，机身被压到画布 2%
            // （约 16px），肉眼等同于整台机身消失。渲染器现在按「视觉框」最短边兜 44px；
            // 竖放 rotate=90 时 w/h 是交换过的，也要按旋转后的可见宽高算，不能误放大。
            const dragGearToFloor = (rot) => {
                A.template.aiLayers = JSON.parse(JSON.stringify(baseLayers));
                const g = layer('gear');
                g.rotate = rot;
                A.syncPresetLinkedLayers(A.template);
                A.selectedEls = [{ kind: 'aiLayer', obj: g }];
                const cv = A.dom.canvas;
                const b = window.AiLayers.layerBounds(A.aiMeasureCtx(), g, cv.width, cv.height);
                const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
                const corner = { x: b.x + b.w, y: b.y + b.h };
                A.beginResize(corner);
                for (const f of [0.5, 0.2, 0.05]) {
                    A.applyResize({ x: cx + (corner.x - cx) * f, y: cy + (corner.y - cy) * f });
                }
                A.selectedEls = []; A._resizeEl = null;
                const g2 = layer('gear');
                const r2 = ((Number(g2.rotate) || 0) % 180 + 180) % 180;
                return Math.min(
                    r2 === 90 ? Math.abs(g2.h) * cv.height : Math.abs(g2.w) * cv.width,
                    r2 === 90 ? Math.abs(g2.w) * cv.width : Math.abs(g2.h) * cv.height
                );
            };
            const floorH = dragGearToFloor(0);
            ck('画布拖角机身不消失(横放>=44px)', floorH >= 43.9, floorH.toFixed(1) + 'px');
            const floorV = dragGearToFloor(90);
            ck('画布拖角机身不消失(竖放>=44px)', floorV >= 43.9, floorV.toFixed(1) + 'px');
            // 这段自带的 rotate=90 探针不能漏给后面的旧断言（屏幕槽对齐按横放公式算）
            A.template.aiLayers = JSON.parse(JSON.stringify(baseLayers));
            A.syncPresetLinkedLayers(A.template);
        }
        if (name === '机身档案卡') {
            const gW = layer('gear').w;
            setText('titleText', 'FUJIFILM X-T5');
            ck('标题文字落到 text', textOf('title') === 'FUJIFILM X-T5', textOf('title'));
            setText('specText', 'f/2.8 · 1/250 s · ISO 800');
            ck('参数文字落到 text', textOf('spec') === 'f/2.8 · 1/250 s · ISO 800', textOf('spec'));
            setText('dateText', '2026.01 · 上海');
            ck('日期文字落到 text', textOf('date') === '2026.01 · 上海', textOf('date'));
            const gY0 = layer('gear').y;
            setRange('gearY', 30);
            ck('档案卡机身图可上下移动', near(layer('gear').y, gY0 + 0.03, 1e-3), layer('gear').y);
            const scAfterY = layer('gearScreen');
            ck('档案卡上下移动屏幕槽跟着走', near(scAfterY.y, layer('gear').y + scAfterY.link.v * layer('gear').h, 1e-3), scAfterY.y);
            setRange('gearSize', 130);
            ck('机身图按比例缩放', near(layer('gear').w, gW * 1.3, 1e-3), layer('gear').w);
            const scG = layer('gearScreen');
            ck('机身屏幕槽对齐机身洞', !!scG && near(scG.x, layer('gear').x + scG.link.u * layer('gear').w, 1e-3)
                && near(scG.y, layer('gear').y + scG.link.v * layer('gear').h, 1e-3)
                && near(scG.w, scG.link.uw * layer('gear').w, 1e-3) && near(scG.h, scG.link.vh * layer('gear').h, 1e-3),
                scG ? (scG.x + ',' + scG.y + ' ' + scG.w + 'x' + scG.h) : 'none');
            ck('机身缩放屏幕槽跟着缩', !!scG && near(scG.w, scG.link.uw * layer('gear').w, 1e-3), scG ? scG.w : 'none');
            setRange('brandHeight', 20);
            ck('品牌线粗细落到 h', near(layer('brandLine').h, 20 * 0.0004), layer('brandLine').h);
            setRange('photoRadius', 60);
            ck('照片圆角落到 radius', near(layer('photo').radius, 60 * 0.0005), layer('photo').radius);
            const tSize0 = layer('title').size;
            setRange('titleSize', 90);
            ck('标题字号按比例缩放', near(layer('title').size, tSize0 * 0.9, 1e-4), layer('title').size);

            // 手动拖动机身：屏幕照片槽跟着走
            const scBefore = layer('gearScreen').x;
            layer('gear').x = Number(layer('gear').x) + 0.05;
            A.syncPresetLinkedLayers();
            ck('机身拖动屏幕槽跟着走', near(layer('gearScreen').x, scBefore + 0.05, 1e-3),
                layer('gearScreen').x + ' vs ' + (scBefore + 0.05).toFixed(5));

            // 拖角缩放：同一个目标位置连调两帧，比例只能按总倍率算一次（不能 2 倍→4 倍复合累乘）
            const gLay = layer('gear');
            const gIdx = A.template.aiLayers.indexOf(gLay);
            const cv2 = A.dom.canvas;
            const b0 = window.AiLayers.layerBounds(A.aiMeasureCtx(), gLay, cv2.width, cv2.height);
            const w0s = gLay.w;
            if (b0 && A.beginResize && A.applyResize) {
                const gcx = b0.x + b0.w / 2, gcy = b0.y + b0.h / 2;
                A.selectedEls = [{ kind: 'aiLayer', obj: gLay, index: gIdx, z: 1 }];
                const rz = A.beginResize({ x: gcx + b0.w * 0.6, y: gcy });
                const d0 = rz ? rz.d0 : 0;
                const far = { x: gcx + d0 * 2, y: gcy };
                A.applyResize(far);
                const wA = gLay.w;
                A.applyResize(far);
                const wB = gLay.w;
                ck('拖角缩放不复合累乘', near(wA, w0s * 2, 2e-3) && near(wB, w0s * 2, 2e-3),
                    w0s.toFixed(4) + ' → ' + wA.toFixed(4) + ' → ' + wB.toFixed(4));
                ck('拖角缩放屏幕槽跟随', near(layer('gearScreen').w, gLay.w * layer('gearScreen').link.uw, 2e-3),
                    layer('gearScreen').w.toFixed(4) + ' vs ' + (gLay.w * layer('gearScreen').link.uw).toFixed(4));
            } else ck('拖角缩放不复合累乘', false, 'no b0/beginResize');
            A._resizeEl = null; A.selectedEls = []; A._resizeHandles = null;
        }
        if (name === '器材进化轴') {
            const cams = (A.template.aiLayers || []).filter(l => l && /^cam\\d$/.test(l.role));
            const cw = cams.map(c => c.w);
            setText('titleText', 'NIKON Z · 进化时间轴');
            ck('标题文字落到 text', textOf('title') === 'NIKON Z · 进化时间轴', textOf('title'));
            setText('name2', 'D3500');
            ck('机型名改成 text', textOf('name2') === 'D3500', textOf('name2'));
            setText('year3', '2017');
            ck('年份改成 text', textOf('year3') === '2017', textOf('year3'));
            setRange('camSize', 120);
            const cams2 = (A.template.aiLayers || []).filter(l => l && /^cam\\d$/.test(l.role));
            ck('三台机身一起缩放', cams2.every((c, i) => near(c.w, cw[i] * 1.2, 1e-3)), cams2.map(c => c.w).join(','));
            const scrAll = (A.template.aiLayers || []).filter(l => l && /^cam\\dScreen$/.test(l.role));
            ck('三台机身屏幕槽跟着缩放', scrAll.length === 3 && scrAll.every((sc) => {
                const host = layer(sc.link.role);
                return !!host && near(sc.w, sc.link.uw * host.w, 1e-3) && near(sc.x, host.x + sc.link.u * host.w, 1e-3);
            }), 'screens=' + scrAll.length);
            const camY0 = cams2.map(c => c.y);
            setRange('camY', 20);
            const cams3 = (A.template.aiLayers || []).filter(l => l && /^cam\\d$/.test(l.role));
            ck('三台机身一起上下移动', cams3.every((c, i) => near(c.y, camY0[i] + 0.02, 1e-3)), cams3.map(c => c.y).join(','));
            const camX0 = cams3.map(c => c.x);
            setRange('camX', 10);
            const cams4 = (A.template.aiLayers || []).filter(l => l && /^cam\\d$/.test(l.role));
            ck('三台机身一起左右移动', cams4.every((c, i) => near(c.x, camX0[i] + 0.01, 1e-3)), cams4.map(c => c.x).join(','));
            const nSize0 = layer('name1').size;
            setRange('labelSize', 116);
            ck('名称/年份字号按比例缩放', near(layer('name1').size, nSize0 * 1.16, 1e-4), layer('name1').size);
        }
        if (name === '参数刻度尺') {
            const tick0 = (A.template.aiLayers || []).find(l => l.role === 'tick');
            const h0 = tick0.h;
            setText('aperture', 'f/1.8');
            setText('shutter', '1/1000 s');
            setText('iso', 'ISO 3200');
            setText('dateText', '2026.12.19');
            ck('三项参数与日期落到 text', textOf('v1') === 'f/1.8' && textOf('v2') === '1/1000 s' && textOf('v3') === 'ISO 3200' && textOf('date') === '2026.12.19',
                [textOf('v1'), textOf('v2'), textOf('v3'), textOf('date')].join(' | '));
            setRange('tickHeight', 130);
            ck('刻度高度按比例缩放', near((A.template.aiLayers || []).find(l => l.role === 'tick').h, h0 * 1.3, 1e-4), (A.template.aiLayers || []).find(l => l.role === 'tick').h);
            const v0 = layer('v1').size;
            setRange('valueSize', 80);
            ck('数值字号按比例缩放', near(layer('v1').size, v0 * 0.8, 1e-4), layer('v1').size);
        }

        // ⑥ undo：真实手势（pointerdown 压快照 → input 改动 → change/pointerup 收尾）
        const preOp = name === '参数刻度尺' ? layer('v1').text : layer(name === '机身档案卡' ? 'title' : (name === '器材进化轴' ? 'name1' : 'model')).text;
        if (name === '参数刻度尺') {
            setText('aperture', 'f/8');
            setText('aperture', 'f/11');
            A.undo(); await wait(60);
            ck('文字改动可撤销', layer('v1').text === 'f/8', 'undo→' + layer('v1').text);
        } else {
            const key = name === '机身档案卡' ? 'titleText' : (name === '器材进化轴' ? 'name1' : 'modelText');
            const cur = textOf(name === '机身档案卡' ? 'title' : (name === '器材进化轴' ? 'name1' : 'model'));
            setText(key, cur + ' X');
            const changed = textOf(name === '机身档案卡' ? 'title' : (name === '器材进化轴' ? 'name1' : 'model'));
            A.undo(); await wait(60);
            ck('文字改动可撤销', changed === cur + ' X' && textOf(name === '机身档案卡' ? 'title' : (name === '器材进化轴' ? 'name1' : 'model')) === cur,
                'changed=' + changed + ' / undo=' + textOf(name === '机身档案卡' ? 'title' : (name === '器材进化轴' ? 'name1' : 'model')));
        }
        // 滑块 undo
        const sliderKey = name === '参数刻度尺' ? 'tickHeight' : 'photoRadius';
        const sliderRole = name === '参数刻度尺' ? 'tick' : 'photo';
        const sliderProp = name === '参数刻度尺' ? 'h' : 'radius';
        const s0 = layer(sliderRole)[sliderProp];
        // 重新确保面板已刷新到当前模板
        if (A.refreshPresetParams) A.refreshPresetParams();
        const elR = host.querySelector('[data-pp-key="' + sliderKey + '"]');
        if (elR) {
            const curVal = Number(elR.value) || 0;
            setRange(sliderKey, curVal + 10, true);
            const moved = layer(sliderRole)[sliderProp];
            A.undo(); await wait(60);
            const back = layer(sliderRole)[sliderProp];
            ck('滑块改动可撤销', !near(moved, s0) && near(back, s0, 1e-3), 's0=' + s0 + ' moved=' + moved + ' back=' + back);
        } else ck('滑块改动可撤销', false, 'no input ' + sliderKey);

        // ⑦ 手动拖动不被滑块吃掉（增量写回）：先把某层 x 挪 0.05，再拖大小滑块，看偏移保留
        if (A.refreshPresetParams) A.refreshPresetParams();
        if (name === '机身剪影角标') {
            const g = layer('gear'); g.x = Number(g.x) + 0.02;
            const xDragged = g.x;
            setRange('gearX', 10);
            ck('拖动位置不被滑块覆盖', near(layer('gear').x, xDragged + 0.01, 1e-3), 'x=' + layer('gear').x + ' expect=' + (xDragged + 0.01).toFixed(5));
            ck('机身位移后屏幕槽仍对齐', near(layer('gearScreen').x, layer('gear').x + layer('gearScreen').link.u * layer('gear').w, 1e-3), layer('gearScreen').x);
            setRange('gearX', 0);
            ck('位移滑块可逆且保留拖动', near(layer('gear').x, xDragged, 1e-3), 'x=' + layer('gear').x);
        } else {
            ck('拖动位置不被滑块覆盖', true, 'skip');
        }

        // ⑤ 恢复默认：所有图层回到预设原始值
        if (A.refreshPresetParams) A.refreshPresetParams();
        const resetBtn = host.querySelector('[data-pp-reset]');
        if (resetBtn) resetBtn.click(); await wait(80);
        const round = (layers) => layers.map(l => ({ t: l.type, x: l.x, y: l.y, w: l.w, h: l.h, text: l.text, size: l.size, opacity: l.opacity, radius: l.radius, role: l.role }));
        const same = JSON.stringify(round(A.template.aiLayers)) === JSON.stringify(round(baseLayers));
        ck('恢复默认回到原始图层', same, same ? 'identical' : 'diff');
        const firstRange = host.querySelector('[data-pp-type="range"]');
        const defItem = items.find(it => it.type === 'range');
        ck('恢复默认后控件归位', firstRange && defItem && Number(firstRange.value) === Number(defItem.def), firstRange ? firstRange.value : 'none');
        ck('恢复默认清空 _ppState', A.template._ppState && Object.keys(A.template._ppState).length === 0, JSON.stringify(A.template._ppState || {}));

        out.push(rec);
    }

    // ① 照片旋转联动画幅：非机型预设在横竖对之间翻面，机型预设跳过。
    const rec = { name: '画幅联动(①)', missing: false, checks: [] };
    const ck = (label, ok, got) => rec.checks.push([label, !!ok, got == null ? '' : String(got)]);
    const savedTpl = A.template;
    const flip = (ratio, isDevicePreset) => {
        A.template = { canvasRatio: ratio, presetParams: isDevicePreset
            ? { groups: [{ items: [{ type: 'device' }] }] } : { groups: [] } };
        const changed = A._flipRatioOnPhotoRotate ? A._flipRatioOnPhotoRotate() : false;
        return { changed, ratio: A.template.canvasRatio };
    };
    for (const [a, b] of [['3:2', '2:3'], ['4:3', '3:4'], ['5:4', '4:5'], ['16:9', '9:16']]) {
        const f = flip(a, false);
        ck('画幅 ' + a + '→' + b + ' 翻面', f.changed && f.ratio === b, f.ratio);
        const g = flip(b, false);
        ck('画幅 ' + b + '→' + a + ' 翻回', g.changed && g.ratio === a, g.ratio);
    }
    const noDev = flip('3:2', false);
    ck('机型预设画幅不翻(跳过)', (() => { const d = flip('3:2', true); return !d.changed && d.ratio === '3:2'; })(), noDev.ratio);
    const unchanged = flip('1:1', false);
    ck('无横竖对的画幅不动(1:1)', !unchanged.changed && unchanged.ratio === '1:1', unchanged.ratio);
    const orig = flip('original', false);
    ck('原始画幅不动', !orig.changed && orig.ratio === 'original', orig.ratio);
    A.template = savedTpl;

    // ✗ 多机身预设 EXIF 自动匹配：进化轴三台按年份各不同，不能被一张照片的 EXIF 全刷成同一型号。
    //   单机身预设（剪影角标/档案卡）仍要照常自动匹配。
    const rec2 = { name: 'EXIF自动匹配(多机身)', missing: false, checks: [] };
    const ck2 = (label, ok, got) => rec2.checks.push([label, !!ok, got == null ? '' : String(got)]);
    const mkExifImg = async () => {
        const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
        const g = c.getContext('2d'); g.fillStyle = '#6c8fb4'; g.fillRect(0, 0, 1200, 900);
        const im = new Image();
        await new Promise(r => { im.onload = r; im.src = c.toDataURL('image/jpeg', 0.9); });
        return { el: im, name: 'exif-test.jpg', w: 1200, h: 900, exif: { make: 'NIKON', model: 'D5200' } };
    };
    const realHit = A._deviceExifHit;
    A._deviceExifHit = () => ({ id: 'nikon-d5200', name: 'NIKON D5200', score: 5, ambiguous: false });
    const autoTpl = async (presetName) => {
        const im = await mkExifImg();
        A.image = im; A.images = [im]; A.imageTemplates = new Map();
        A.selectedIdx = [0]; A.currentIdx = 0; A.selectedEls = [];
        A.template = A.defaultTemplate(); A.normalizeTemplate();
        A.applyPreset(presets.find(p => p.templateName === presetName)); await wait(350);
        const L = (role) => (A.template.aiLayers || []).find(l => l && l.role === role);
        return { state: JSON.parse(JSON.stringify(A.template._ppState || {})),
            cams: [1, 2, 3].map(i => { const l = L('cam' + i); return { src: l ? l.src : '', name: (L('name' + i) || {}).text || '' }; }),
            gear: L('gear'), model: L('model') };
    };
    const evo = await autoTpl('器材进化轴');
    ck2('进化轴三台不被EXIF刷成同一型号', new Set(evo.cams.map(c => c.src)).size === 3,
        evo.cams.map(c => c.src.split('/').pop()).join(','));
    ck2('进化轴三台型号名各不相同', new Set(evo.cams.map(c => c.name)).size === 3,
        evo.cams.map(c => c.name).join(','));
    ck2('进化轴自动匹配不改状态表', Object.keys(evo.state).length === 0, JSON.stringify(evo.state));
    const sil = await autoTpl('机身剪影角标');
    ck2('单机身预设仍按EXIF自动匹配', !!sil.gear && sil.gear.src.indexOf('nikon-d5200') >= 0,
        sil.gear ? sil.gear.src : 'MISSING');
    ck2('单机身预设型号名跟随EXIF', !!sil.model && String(sil.model.text).indexOf('D5200') >= 0,
        sil.model ? sil.model.text : 'MISSING');
    A._deviceExifHit = realHit;

    // 竖放时机身底部不能压住型号文字（portraitBox 上移让出通道）。
    const imP = await mkExifImg();
    imP.w = 900; imP.h = 1350; imP.exif = {};
    A.image = imP; A.images = [imP]; A.imageTemplates = new Map();
    A.selectedIdx = [0]; A.currentIdx = 0;
    A.template = A.defaultTemplate(); A.normalizeTemplate();
    A.applyPreset(presets.find(p => p.templateName === '器材进化轴')); await wait(350);
    const rec3 = { name: '竖放机身不压型号(②)', missing: false, checks: [] };
    const ck3 = (label, ok, got) => rec3.checks.push([label, !!ok, got == null ? '' : String(got)]);
    const ctxL = document.createElement('canvas').getContext('2d');
    const W = 800, H = 1200;
    const Lb = (role) => window.AiLayers.layerBounds(ctxL, (A.template.aiLayers || []).find(l => l && l.role === role), W, H);
    for (let i = 1; i <= 3; i++) {
        const cam = Lb('cam' + i), name = Lb('name' + i);
        const gap = cam && name ? +(name.y - (cam.y + cam.h)).toFixed(1) : null;
        ck3('机身' + i + '竖放不压型号', gap !== null && gap >= 4, 'gap=' + gap + 'px');
    }
    A.template = savedTpl;
    out.push(rec2);
    out.push(rec3);
    return { out, presetCount: presets.length };
})()
`;

function finish(code) { app.exit(code || 0); }

app.whenReady().then(async () => {
    protocol.handle('qflocal', (req) => {
        try {
            const u = new URL(req.url); const p = u.searchParams.get('p');
            if (!p || !fs.existsSync(p)) return new Response('NF', { status: 404 });
            return net.fetch(pathToFileURL(p).href);
        } catch (e) { return new Response('NF', { status: 404 }); }
    });
    const win = new BrowserWindow({
        width: 1400, height: 900, show: false,
        webPreferences: { preload: path.join(__dirname, 'preload-measure.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    win.webContents.on('console-message', (_e, l, m) => { const s = String(m); if (l >= 2 && !/willReadFrequently/.test(s)) console.log('  [renderer] ' + s.slice(0, 200)); });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));

    for (let i = 0; i < 120; i++) {
        const ok = await win.webContents.executeJavaScript('!!(window.App && window.App.presets && window.App.dom.canvas)');
        if (ok) break;
        await new Promise(r => setTimeout(r, 250));
    }
    for (let i = 0; i < 80; i++) {
        const n = await win.webContents.executeJavaScript('(window.App.presets || []).length');
        if (n > 0) break;
        await new Promise(r => setTimeout(r, 250));
    }

    const r = await win.webContents.executeJavaScript(SCENARIOS);
    let fail = 0, total = 0;
    console.log('机型驱动预设 · 专属参数面板  (预设库 ' + r.presetCount + ' 个，测 ' + r.out.length + ' 款)');
    console.log('─'.repeat(96));
    for (const c of r.out) {
        if (c.missing) { fail++; console.log('  FAIL ' + c.name + ' 不在预设库'); continue; }
        const bad = c.checks.filter(x => !x[1]);
        total += c.checks.length;
        fail += bad.length;
        console.log('  ' + (bad.length ? 'FAIL' : 'OK  ') + ' ' + c.name);
        for (const [label, ok, got] of c.checks) {
            console.log('       ' + (ok ? '✓' : '✗') + ' ' + label.padEnd(22) + (got ? '  ' + got : ''));
        }
    }
    console.log('─'.repeat(96));
    console.log(fail ? '✖ ' + fail + ' 项未通过' : '✓ 全部通过 (' + total + ' 项断言，' + r.out.length + ' 款预设)');
    finish(fail ? 1 : 0);
}).catch(e => { console.error(e); finish(1); });
