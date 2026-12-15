'use strict';
// 手机版自建机型专项：选图 → 点三个角 → 抠底挖空 → 存本机 → 刷新后仍在 → 长按删除。
// 用独立的内存分区，避免自建机型写进其它用例共用的 localStorage。
// 用法：node tools/run-electron.js tools/test-mobile-device-add.js
const path = require('path');
const { app, BrowserWindow } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const INDEX = path.join(__dirname, '..', 'mobile', 'www', 'index.html');
const fails = [];
const check = (ok, label, extra) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
};

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 390, height: 844, show: false,
        webPreferences: {
            contextIsolation: true, nodeIntegration: false, sandbox: true,
            partition: 'qfm-test-device-add'
        } });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
        if (level === 2 || /Uncaught|is not defined|Cannot read/i.test(message)) errors.push(message);
    });
    await win.loadFile(INDEX);
    const exec = (x) => win.webContents.executeJavaScript(x, true);
    const waitReady = async () => {
        for (let i = 0; i < 100; i++) {
            if (await exec('!!window.QF_MOBILE_READY')) return true;
            await new Promise((r) => setTimeout(r, 100));
        }
        return false;
    };
    await waitReady();

    const r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        try {
            out.builder = !!(window.QF_DeviceBuilder && window.QF_DeviceAdd);
            const ph = document.createElement('canvas'); ph.width = 800; ph.height = 600;
            const pg = ph.getContext('2d');
            pg.fillStyle = '#8a7d6a'; pg.fillRect(0, 0, 800, 600);
            ph.naturalWidth = 800; ph.naturalHeight = 600; ph.complete = true;
            window.qfsNative.pickImages = async () => [{ el: ph, name: 'shot.jpg', w: 800, h: 600, grade: null }];
            document.getElementById('btnPick').click();
            await wait(420);

            document.querySelector('#tabs [data-tab="edit"]').click();
            await wait(160);
            document.querySelector('[data-edit-sub="device"]').click();
            await wait(180);
            out.addBtn = !!document.getElementById('btnDeviceAdd');
            document.getElementById('btnDeviceAdd').click();
            await wait(160);
            out.sheetOpen = window.QF_DeviceAdd.isOpen();
            out.points0 = window.QF_DeviceAdd.state().points;
            out.saveDisabled0 = document.getElementById('daSave').disabled;

            // 机身图：白底 + 深灰机身 + 更暗的屏幕；屏幕会被挖成透明
            const body = document.createElement('canvas'); body.width = 600; body.height = 450;
            const bg = body.getContext('2d');
            bg.fillStyle = '#F2EFE7'; bg.fillRect(0, 0, 600, 450);
            bg.fillStyle = '#2B2B2B'; bg.fillRect(100, 80, 400, 300);
            bg.fillStyle = '#141414'; bg.fillRect(200, 130, 200, 160);
            body.naturalWidth = 600; body.naturalHeight = 450; body.complete = true;
            window.qfsNative.pickImages = async () => [{ el: body, name: 'NIKON Z6 III.png', w: 600, h: 450, grade: null }];
            document.getElementById('daPickImg').click();
            await wait(420);
            out.canvas = { w: document.getElementById('daCanvas').width, h: document.getElementById('daCanvas').height };
            out.sheetStillOpen = window.QF_DeviceAdd.isOpen();

            const cv = document.getElementById('daCanvas');
            const box = cv.getBoundingClientRect();
            const s = cv.width / 600;
            const kx = box.width / Math.max(1, cv.width);
            const ky = box.height / Math.max(1, cv.height);
            const tap = (x, y) => cv.dispatchEvent(new PointerEvent('pointerdown', {
                bubbles: true, cancelable: true, pointerId: 1, isPrimary: true,
                clientX: box.left + x * s * kx, clientY: box.top + y * s * ky
            }));
            tap(200, 130); await wait(60);
            tap(400, 130); await wait(60);
            out.points2 = window.QF_DeviceAdd.state().points;
            out.saveDisabled2 = document.getElementById('daSave').disabled;
            tap(200, 290); await wait(80);
            out.points3 = window.QF_DeviceAdd.state().points;
            out.saveEnabled3 = !document.getElementById('daSave').disabled;

            document.getElementById('daName').value = 'NIKON Z6 III';
            document.getElementById('daSave').click();
            await wait(1600);
            out.closedAfterSave = !window.QF_DeviceAdd.isOpen();
            out.customCards = document.querySelectorAll('#deviceList [data-custom="1"]').length;
            out.builtInCards = document.querySelectorAll('#deviceList [data-device]:not([data-custom="1"])').length;
            out.appliedId = (window.App.template.device && window.App.template.device.id) || '';
            out.appliedVariant = (window.App.template.device && window.App.template.device.variant) || '';
            const cd = (window.QF_DEVICES || []).find(d => d && d.custom);
            out.classicBinds = ((cd && cd.template && cd.template.layers) || [])
                .filter(l => l && l.type === 'text' && l.bind).map(l => l.bind);
            out.hasStackTpl = !!(cd && cd.stackTemplate && Array.isArray(cd.stackTemplate.layers));
            out.hasAsideTpl = !!(cd && cd.stackTemplateAside);
            out.hasSideTpl = !!(cd && cd.sideTemplate);
            const imgLayer = (window.App.template.layers || []).find(l => l && l.type === 'image');
            out.token = (imgLayer && imgLayer.src) || '';
            out.assetInTemplate = out.token.indexOf('data:image/') === 0;

            const raw = localStorage.getItem('qfm_custom_devices') || '';
            let saved = null;
            try { saved = JSON.parse(raw); } catch (_) {}
            // 大图：点存原图坐标，生成时缩到 1800px 内工作，屏幕框比例必须跟着缩
            const big = document.createElement('canvas'); big.width = 2600; big.height = 1950;
            const bg2 = big.getContext('2d');
            bg2.fillStyle = '#F2EFE7'; bg2.fillRect(0, 0, 2600, 1950);
            bg2.fillStyle = '#2B2B2B'; bg2.fillRect(300, 300, 2000, 1400);
            bg2.fillStyle = '#141414'; bg2.fillRect(800, 600, 1000, 800);
            big.naturalWidth = 2600; big.naturalHeight = 1950; big.complete = true;
            const bigBuilt = window.QF_DeviceBuilder.build({
                image: big, name: 'BIG CAM',
                pts: [{ x: 800, y: 600 }, { x: 1800, y: 600 }, { x: 1800, y: 1400 }]
            });
            out.big = bigBuilt ? {
                work: bigBuilt.work, source: bigBuilt.source,
                screen: bigBuilt.screen, assetLen: bigBuilt.asset.length,
                maxAsset: window.QF_DeviceBuilder.MAX_ASSET
            } : null;

            out.saved = !!saved;
            out.savedList = saved && Array.isArray(saved.list) ? saved.list.length : -1;
            const ids = saved && saved.assets ? Object.keys(saved.assets) : [];
            out.assetId = ids[0] || '';
            out.assetUrl = ids.length ? String(saved.assets[ids[0]] || '') : '';
            out.assetPng = out.assetUrl.indexOf('data:image/') === 0;

            // 抠图对不对：屏幕中心应完全透明，机身边缘应不透明
            if (out.assetUrl) {
                const im = new Image();
                await new Promise((res) => { im.onload = res; im.onerror = res; im.src = out.assetUrl; });
                const probe = document.createElement('canvas');
                probe.width = im.naturalWidth || im.width; probe.height = im.naturalHeight || im.height;
                out.assetSize = { w: probe.width, h: probe.height };
                const pctx = probe.getContext('2d', { willReadFrequently: true });
                pctx.drawImage(im, 0, 0);
                if (probe.width > 20 && probe.height > 20) {
                    out.screenAlpha = pctx.getImageData(Math.round(probe.width * .5), Math.round(probe.height * .5), 1, 1).data[3];
                    out.bodyAlpha = pctx.getImageData(4, 4, 1, 1).data[3];
                }
            }
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);

    check(r.builder, '机型生成器与添加入口已加载', String(r.builder));
    check(!r.err, '添加机型流程无脚本异常', r.err);
    check(r.addBtn && r.sheetOpen, '编辑 › 机型 有「添加机型」并打开弹层',
        JSON.stringify({ btn: r.addBtn, open: r.sheetOpen }));
    check(r.points0 === 0 && r.saveDisabled0, '未选图时保存按钮禁用',
        JSON.stringify({ points: r.points0, disabled: r.saveDisabled0 }));
    check(r.canvas && r.canvas.w >= 300 && r.canvas.h >= 220 && r.sheetStillOpen,
        '选择机身图后画布按容器铺开', JSON.stringify(r.canvas));
    check(r.points2 === 2 && r.saveDisabled2 && r.points3 === 3 && r.saveEnabled3,
        '点满三个角才允许保存',
        JSON.stringify({ p2: r.points2, d2: r.saveDisabled2, p3: r.points3, ok3: r.saveEnabled3 }));
    check(r.closedAfterSave && r.customCards === 1 && /^custom-/.test(r.appliedId || ''),
        '保存后关闭弹层、自建机型入列并自动套用',
        JSON.stringify({ closed: r.closedAfterSave, cards: r.customCards, id: r.appliedId }));
    check(r.saved && r.savedList === 1 && r.assetPng && r.token === 'qfmdev:' + r.assetId,
        '自建机型与机身图写入本机，模板只存占位符',
        JSON.stringify({ saved: r.saved, list: r.savedList, png: r.assetPng, token: r.token }));
    check(r.appliedVariant === 'stack' && r.hasStackTpl && r.hasAsideTpl && r.hasSideTpl
        && (r.classicBinds || []).indexOf('device.name') >= 0
        && (r.classicBinds || []).indexOf('exif.spec') >= 0,
        '自建机型能编译三种拼图版式并保留文案绑定',
        JSON.stringify({ variant: r.appliedVariant, stack: r.hasStackTpl, aside: r.hasAsideTpl,
            side: r.hasSideTpl, binds: r.classicBinds }));
    check(r.screenAlpha === 0 && r.bodyAlpha === 255,
        '屏幕区域被挖成透明、机身保持不透明',
        JSON.stringify({ screen: r.screenAlpha, body: r.bodyAlpha, size: r.assetSize }));
    check(r.big && r.big.source.w === 2600 && r.big.work.w === 1800
        && Math.abs(r.big.screen.w - 1000 * 1800 / 2600) <= 2
        && Math.abs(r.big.screen.h - 800 * 1800 / 2600) <= 2
        && r.big.assetLen <= r.big.maxAsset,
        '大图先缩到工作尺寸再框屏，屏幕比例不变',
        JSON.stringify(r.big));

    await win.webContents.reload();
    const ready2 = await waitReady();
    const r2 = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        try {
            const list = (window.QF_DEVICES || []).filter(d => d && d.custom);
            out.persisted = list.length;
            out.persistedThumb = !!(list[0] && list[0].thumb && list[0].thumb.indexOf('data:image/') === 0);
            const ph = document.createElement('canvas'); ph.width = 800; ph.height = 600;
            const pg = ph.getContext('2d');
            pg.fillStyle = '#8a7d6a'; pg.fillRect(0, 0, 800, 600);
            ph.naturalWidth = 800; ph.naturalHeight = 600; ph.complete = true;
            window.qfsNative.pickImages = async () => [{ el: ph, name: 'shot.jpg', w: 800, h: 600, grade: null }];
            document.getElementById('btnPick').click();
            await wait(420);
            document.querySelector('#tabs [data-tab="edit"]').click();
            await wait(160);
            document.querySelector('[data-edit-sub="device"]').click();
            await wait(200);
            const card = document.querySelector('#deviceList [data-custom="1"]');
            out.card = !!card;
            if (card) {
                // 长按 → 松手（这一下产生的 click 会被吞掉，只负责上膛）→ 再点一下确认删除
                card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, isPrimary: true }));
                await wait(780);
                out.armed = card.classList.contains('armed');
                card.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2, isPrimary: true }));
                card.click();
                await wait(80);
                card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, isPrimary: true }));
                card.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3, isPrimary: true }));
                card.click();
                await wait(320);
            }
            out.customAfter = document.querySelectorAll('#deviceList [data-custom="1"]').length;
            const raw = localStorage.getItem('qfm_custom_devices') || '';
            let saved = null;
            try { saved = JSON.parse(raw); } catch (_) {}
            out.stored = saved && Array.isArray(saved.list) ? saved.list.length : -1;
            out.toast = (document.getElementById('toast').textContent || '');
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);

    check(ready2 && r2.persisted === 1 && r2.persistedThumb,
        '重启后自建机型仍在机型库',
        JSON.stringify({ ready: ready2, count: r2.persisted, thumb: r2.persistedThumb, err: r2.err }));
    check(!r2.err && r2.card && r2.armed && r2.customAfter === 0 && r2.stored === 0
        && /删除/.test(r2.toast || ''),
        '长按卡片上膛、再点删除并清空本机记录',
        JSON.stringify({ card: r2.card, armed: r2.armed, after: r2.customAfter,
            stored: r2.stored, toast: r2.toast, err: r2.err }));
    check(errors.length === 0, '添加机型流程无控制台错误', errors.slice(0, 3).join(' / '));

    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
