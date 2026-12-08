'use strict';
// 图层清单 2.0 回归：_lid / layerOrder / 锁定 / 复制 / 改名 / 多选对齐 / 拖拽排序 / 引擎叠放。
const { app, BrowserWindow } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const fails = [];
const check = (ok, label, extra) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
};

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: 420, height: 860, show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    await win.loadURL('http://127.0.0.1:4173/');
    for (let i = 0; i < 100; i++) {
        if (await win.webContents.executeJavaScript('!!window.QF_MOBILE_READY')) break;
        await new Promise((r) => setTimeout(r, 100));
    }
    const result = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const cv = document.createElement('canvas'); cv.width = 400; cv.height = 300;
        const g = cv.getContext('2d');
        g.fillStyle = '#c04030'; g.fillRect(0, 0, 400, 300);
        g.fillStyle = '#30c0a0'; g.fillRect(100, 80, 200, 140);
        cv.naturalWidth = 400; cv.naturalHeight = 300; cv.complete = true;
        window.qfsNative.pickImages = async () => [{ el: cv, name: 'layers.png', w: 400, h: 300, grade: null }];
        document.getElementById('btnPick').click();
        await wait(600);
        const idx = (window.QF_PRESETS || []).findIndex((p) => p.templateName === '极简细线');
        const card = idx >= 0 && document.querySelector('[data-preset="' + idx + '"]');
        if (card) card.click();
        await wait(450);
        document.querySelector('[data-tab="edit"]').click();
        await wait(500);

        // 图层抽屉：画布左下角入口，点开后才有图层行和拖拽布局
        const fab = document.getElementById('btnLayerDrawer');
        const fabShown = !!fab && !fab.hidden;
        if (fab) fab.click();
        await wait(300);
        const drawer = document.getElementById('layerDrawer');
        const drawerShown = !!drawer && !drawer.hidden;

        const t = window.App.template;
        const d = t.decorConfig || {};
        const texts = d.textLines || [];
        const rows = Array.from(document.querySelectorAll('[data-layer]'));
        const textRows = rows.filter(r => r.dataset.layer.indexOf('text:') === 0);
        const hasBorder = rows.some(r => r.dataset.layer.indexOf('border:') === 0);
        const allIds = texts.every(l => !!l._lid);
        const order = Array.isArray(t.layerOrder) ? t.layerOrder.slice() : [];
        const orderCovers = texts.every(l => order.indexOf(l._lid) >= 0);

        // 选中第一段文字：单选后抽屉应收起，面板里出现检查器
        textRows[0].click();
        await wait(250);
        const drawerClosedOnSelect = document.getElementById('layerDrawer').hidden;
        const active = !!document.querySelector('.layer-row.active');

        // 触屏检查器：位置微调 / 字号 / 旋转 / 透明度都直接写回对象。
        let insp = document.querySelector('.layer-insp');
        const inspRows = insp ? insp.querySelectorAll('.layer-insp-row').length : 0;
        const inspActs = insp ? insp.querySelectorAll('[data-li-act]').length : 0;
        // 检查器必须带图层名和正确的显隐状态；点显隐要真的隐藏/恢复。
        const inspName = insp ? insp.querySelector('.layer-insp-title').textContent : '';
        const visBtn0 = insp && insp.querySelector('[data-li-act="visible"]');
        const visLabel0 = visBtn0 ? visBtn0.textContent : '';
        if (visBtn0) { visBtn0.click(); await wait(300); }
        const hiddenByInsp = texts[0].visible === false;
        const insp1 = document.querySelector('.layer-insp');
        const visBtn1 = insp1 && insp1.querySelector('[data-li-act="visible"]');
        const visLabel1 = visBtn1 ? visBtn1.textContent : '';
        if (visBtn1) { visBtn1.click(); await wait(300); }
        const shownAgain = texts[0].visible !== false;
        insp = document.querySelector('.layer-insp');
        const g0 = window.__qfElGeom('text', texts[0]);
        const plusX = insp && insp.querySelector('[data-li-step="x"][data-dir="1"]');
        if (plusX) {
            plusX.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 77, pointerType: 'touch', button: 0 }));
            document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 77, pointerType: 'touch' }));
        }
        await wait(250);
        const g1 = window.__qfElGeom('text', texts[0]);
        const nudged = !!(g0 && g1 && g1.cx > g0.cx + 4);
        const sizeRange = insp && insp.querySelector('[data-li-range="size"]');
        if (sizeRange) {
            sizeRange.value = '80';
            sizeRange.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await wait(200);
        const rotRange = insp && insp.querySelector('[data-li-range="rotation"]');
        if (rotRange) {
            rotRange.value = '25';
            rotRange.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await wait(150);
        const opRange = insp && insp.querySelector('[data-li-range="opacity"]');
        if (opRange) {
            opRange.value = '60';
            opRange.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await wait(250);
        const fsChanged = texts[0].fontSize === 80;
        const rotChanged = texts[0].rotation === 25;
        const opChanged = texts[0].opacity === 60;

        // 锁定 / 解锁
        const lockBtn = document.querySelector('[data-layer-lock="text:0"]');
        lockBtn.click();
        await wait(200);
        const locked = !!texts[0].locked;
        document.querySelector('[data-layer-lock="text:0"]').click();
        await wait(200);
        const unlocked = !texts[0].locked;

        // 复制
        const beforeCount = texts.length;
        document.querySelector('[data-layer-more="text:0"]').click();
        await wait(150);
        const dupBtn = document.querySelector('#styleModal [data-lm="duplicate"]');
        if (dupBtn) dupBtn.click();
        await wait(350);
        const afterCount = texts.length;
        const dupLid = texts[1] && texts[1]._lid;
        const dupInOrder = !!(dupLid && t.layerOrder.indexOf(dupLid) >= 0);

        // 改名副本
        document.querySelector('[data-layer-more="text:1"]').click();
        await wait(150);
        const renameBtn = document.querySelector('#styleModal [data-lm="rename"]');
        if (renameBtn) renameBtn.click();
        await wait(150);
        const input = document.querySelector('#layerNameInput');
        if (input) input.value = '第二段';
        const save = document.querySelector('#styleModal [data-modal-act="1"]');
        if (save) save.click();
        await wait(250);
        const renamed = texts[1] && texts[1]._name === '第二段';

        // 多选两段文字 + 左对齐
        const multiBtn = document.querySelector('[data-layer-multi]');
        if (multiBtn) multiBtn.click();
        await wait(200);
        document.querySelector('[data-layer="text:0"]').click();
        await wait(250);
        const selCount = document.querySelectorAll('.layer-row.active').length;
        const inspHiddenMulti = !document.querySelector('.layer-insp');
        const alignBtn = document.querySelector('[data-layer-align="left"]');
        if (alignBtn) alignBtn.click();
        await wait(350);
        const ga = window.__qfElGeom('text', texts[0]);
        const gb = window.__qfElGeom('text', texts[1]);
        const aligned = texts[0].align === 'free' && texts[1].align === 'free'
            && !!ga && !!gb && Math.abs(ga.x - gb.x) <= 1;

        // 拖拽：把 text:0 拖到 text:1 上面（text:1 当前在上，必须真的换位）
        if (fab) fab.click();
        await wait(300);
        const orderBefore = t.layerOrder.slice();
        const handle = document.querySelector('[data-layer-drag="text:0"]');
        const row1 = document.querySelector('[data-layer="text:1"]');
        const hr = handle.getBoundingClientRect();
        const r1 = row1.getBoundingClientRect();
        const pid = 201;
        handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: pid, pointerType: 'touch', button: 0, clientX: hr.left + 5, clientY: hr.top + 5 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: pid, pointerType: 'touch', clientX: hr.left + 5, clientY: r1.top + 2 }));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: pid, pointerType: 'touch', clientX: hr.left + 5, clientY: r1.top + 2 }));
        await wait(400);
        const orderAfter = t.layerOrder.slice();
        const moved = orderAfter.indexOf(texts[0]._lid) < orderAfter.indexOf(texts[1]._lid);

        // 显隐
        const eye = document.querySelector('[data-layer-eye="text:0"]');
        if (eye) eye.click();
        await wait(250);
        const hidden = texts[0].visible === false;

        // 非文字分支：Logo 的「宽度」必须写 size，不能误写到字号。
        const multiOff = document.querySelector('[data-layer-multi]');
        if (multiOff) multiOff.click();
        await wait(200);
        t.logoElements = t.logoElements || [];
        t.logoElements.push({ dataUrl: cv.toDataURL('image/png'), x: 100, y: 100, size: 60, _lid: 'lt-logo-ui' });
        document.querySelector('[data-tab="edit"]').click();
        await wait(300);
        const logoRow = document.querySelector('[data-layer="logo:0"]');
        if (logoRow) logoRow.click();
        await wait(250);
        const logoInsp = document.querySelector('.layer-insp');
        const logoRange = logoInsp && logoInsp.querySelector('[data-li-range="size"]');
        const logoLabel = logoInsp ? (logoInsp.querySelectorAll('.layer-insp-label')[1] || {}).textContent : '';
        if (logoRange) {
            logoRange.value = '120';
            logoRange.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await wait(200);
        const logoSizeOk = t.logoElements[0].size === 120;

        // 贴纸分支：滑杆写 scale（0~4 的倍率），不能被写进 Logo 的 size 或字号。
        t.decorConfig.stickers = t.decorConfig.stickers || [];
        t.decorConfig.stickers.push({ src: cv.toDataURL('image/png'), x: 200, y: 150, scale: 1, _lid: 'lt-sticker-ui' });
        document.querySelector('[data-tab="edit"]').click();
        await wait(400);
        const stickerRow = document.querySelector('[data-layer="sticker:0"]');
        if (stickerRow) stickerRow.click();
        await wait(250);
        const stickerInsp = document.querySelector('.layer-insp');
        const stickerLabel = stickerInsp ? (stickerInsp.querySelectorAll('.layer-insp-label')[1] || {}).textContent : '';
        const stickerRange = stickerInsp && stickerInsp.querySelector('[data-li-range="size"]');
        if (stickerRange) {
            stickerRange.value = '150';
            stickerRange.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await wait(200);
        const stickerScaleOk = Math.abs((t.decorConfig.stickers[0].scale || 0) - 1.5) < 0.001;

        // 旧模板没有 layerOrder：补序必须和引擎一致——EXIF 替换行在贴纸之上、Logo 之下。
        // 否则用户只是打开一次图层面板，旧模板的叠放就会悄悄变掉。
        t.decorConfig.exifAutoText = 1;
        t.decorConfig.textLines = [
            { text: '正文', align: 'free', x: 80, y: 80, _lid: 'lt-text' },
            { text: '参数', align: 'bottom', _lid: 'lt-exif' }
        ];
        t.decorConfig.stickers = [{ src: 'legacy-sticker', x: 10, y: 10, _lid: 'lt-sticker' }];
        t.logoElements = [{ dataUrl: 'legacy-logo', x: 20, y: 20, _lid: 'lt-logo' }];
        delete t.layerOrder;
        document.querySelector('[data-tab="edit"]').click();
        await wait(350);
        const legacyOrder = Array.isArray(t.layerOrder) ? t.layerOrder.slice() : [];

        // 引擎 z 序：同一位置一红一蓝，layerOrder 决定谁盖谁
        const zt = window.qfsNative.defaultTemplate();
        zt.decorConfig = zt.decorConfig || {};
        zt.decorConfig.textLines = [
            { text: '██', align: 'free', x: 200, y: 150, fontSize: 96, colorHex: '#ff0000', _lid: 'red' },
            { text: '██', align: 'free', x: 200, y: 150, fontSize: 96, colorHex: '#0000ff', _lid: 'blue' }
        ];
        zt.layerOrder = ['blue', 'red'];
        window.App.template = zt;
        window.App.image = { el: cv, name: 'z.png' };
        window.__render(window.App, false);
        const zc = window.App.dom.canvas;
        const zg = zc.getContext('2d');
        const pick = () => Array.from(zg.getImageData(Math.round(zc.width / 2), Math.round(zc.height / 2), 1, 1).data);
        const blueTop = pick();
        zt.layerOrder = ['red', 'blue'];
        window.__render(window.App, false);
        const redTop = pick();

        return { rows: rows.length, hasBorder, allIds, orderCovers, active,
            fabShown, drawerShown, drawerClosedOnSelect,
            text0: String(texts[0].text || ''),
            inspName, visLabel0, hiddenByInsp, visLabel1, shownAgain,
            locked, unlocked, beforeCount, afterCount, dupInOrder, renamed,
            selCount, aligned, orderBefore, orderAfter, moved, hidden, legacyOrder,
            inspRows, inspActs, nudged, fsChanged, rotChanged, opChanged, inspHiddenMulti,
            logoSizeOk, logoLabel, stickerScaleOk, stickerLabel,
            blueTop, redTop };
    })()`);
    check(result.hasBorder && result.allIds && result.orderCovers && result.rows >= 2,
        '图层模型生成 _lid / layerOrder', JSON.stringify(result));
    check(result.fabShown && result.drawerShown && result.drawerClosedOnSelect,
        '图层抽屉：入口可开、单选后收起',
        JSON.stringify({ fab: result.fabShown, open: result.drawerShown, closed: result.drawerClosedOnSelect }));
    check(result.inspName && result.text0 && result.inspName.indexOf(result.text0.slice(0, 6)) >= 0
        && result.visLabel0 === '隐藏' && result.hiddenByInsp
        && result.visLabel1 === '显示' && result.shownAgain,
        '图层检查器：名称与显隐按钮状态正确',
        JSON.stringify({ name: result.inspName, text: result.text0, label0: result.visLabel0,
            hidden: result.hiddenByInsp, label1: result.visLabel1, shown: result.shownAgain }));
    check(result.active && result.locked && result.unlocked,
        '图层选中与锁定/解锁', JSON.stringify(result));
    check(result.inspRows === 4 && result.inspActs === 5 && result.nudged
        && result.fsChanged && result.rotChanged && result.opChanged,
        '触屏检查器：位置微调 / 字号 / 旋转 / 透明度',
        JSON.stringify({ rows: result.inspRows, acts: result.inspActs, nudged: result.nudged,
            fs: result.fsChanged, rot: result.rotChanged, op: result.opChanged }));
    check(result.afterCount === result.beforeCount + 1 && result.dupInOrder,
        '复制图层并插入 z 序', JSON.stringify(result));
    check(result.renamed, '图层改名', JSON.stringify(result));
    check(result.selCount === 2 && result.aligned && result.inspHiddenMulti,
        '多选与对齐（多选时收起单选检查器）', JSON.stringify(result));
    check(result.moved, '拖拽排序写入 layerOrder', JSON.stringify({ before: result.orderBefore, after: result.orderAfter }));
    check(result.logoSizeOk && result.logoLabel === '宽度',
        'Logo 检查器写宽度字段', JSON.stringify({ size: result.logoSizeOk, label: result.logoLabel }));
    check(result.stickerScaleOk && result.stickerLabel === '缩放',
        '贴纸检查器写缩放倍率', JSON.stringify({ scale: result.stickerScaleOk, label: result.stickerLabel }));
    check(result.hidden, '图层显隐', JSON.stringify(result));
    check(Array.isArray(result.legacyOrder)
        && result.legacyOrder.join(',') === 'lt-logo,lt-exif,lt-sticker,lt-text',
        '旧模板补序与引擎 EXIF 叠放一致', JSON.stringify(result.legacyOrder));
    check(result.blueTop && result.blueTop[2] > 150 && result.blueTop[0] < 100
        && result.redTop && result.redTop[0] > 150 && result.redTop[2] < 100,
    '引擎按 layerOrder 决定叠放', JSON.stringify({ blueTop: result.blueTop, redTop: result.redTop }));
    win.destroy();
    app.quit();
    if (fails.length) process.exitCode = 1;
});
