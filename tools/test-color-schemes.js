'use strict';
// 配色方案库阶段 2 · 持久化 / 四色位 / 绑定面板。
// 用法：node tools/run-electron.js tools/test-color-schemes.js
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
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
        if (level === 2 || /Uncaught|is not defined|Cannot read/i.test(message)) errors.push(message);
    });
    await win.loadFile(INDEX);
    const exec = (x) => win.webContents.executeJavaScript(x, true);
    for (let i = 0; i < 100; i++) { if (await exec('!!window.QF_MOBILE_READY')) break; await new Promise((r) => setTimeout(r, 100)); }

    let r;
    try {
        r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { data: {}, ui: {} };
        const M = window.QfsColorSchemes, C = window.QfsColorBinding;
        try {
            // ── 纯数据层：内存 backend，不污染真实 localStorage ──
            const mem = (() => {
                const m = {};
                return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, raw: m };
            })();
            const a = M.api(mem);
            out.data.ensure = a.ensure().length;
            const s1 = a.all()[0];
            out.data.defaultName = s1.name;
            out.data.slots = s1.slots.map((x) => x.role).join(',');

            const s2 = a.add('暖调', 30);
            out.data.added = a.all().length;
            out.data.addedName = s2.name;
            const dup = a.duplicate(s2.id);
            out.data.dupName = dup && dup.name;
            out.data.renamed = a.rename(s2.id, '冷调');
            out.data.renameVal = a.get(s2.id).name;
            a.setSlot(s2.id, 'primary', { hue: 200, sat: 0.8, light: 0.4 });
            out.data.primary = a.get(s2.id).slots.find((x) => x.role === 'primary');
            out.data.linkedSec = a.get(s2.id).slots.find((x) => x.role === 'secondary');
            out.data.removed = a.remove(dup.id);
            out.data.afterRemove = a.all().length;

            // 持久化往返：新 api 读同一 backend
            const b = M.api(mem);
            out.data.persisted = b.all().length;
            out.data.persistedName = b.all().some((x) => x.name === '冷调');

            // ── UI 层：真实页面 ──
            document.querySelector('[data-tab="grade"]').click();
            await wait(400);
            out.ui.panelBefore = !!document.getElementById('csNew');
            out.ui.slotsBefore = document.querySelectorAll('[data-cs-role]').length;

            const c = document.createElement('canvas'); c.width = 800; c.height = 600;
            const g = c.getContext('2d'); g.fillStyle = '#667788'; g.fillRect(0, 0, 800, 600);
            c.naturalWidth = 800; c.naturalHeight = 600; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 'cs.jpg', w: 800, h: 600, grade: null }];
            document.getElementById('btnPick').click();
            await wait(650);
            document.querySelector('[data-tab="grade"]').click();
            await wait(450);

            out.ui.slots = document.querySelectorAll('[data-cs-role]').length;
            out.ui.editors = document.querySelectorAll('[data-cs-edit]').length;
            out.ui.hasApply = !!document.getElementById('csApply');
            out.ui.hasBindAll = !!document.getElementById('csBindAll');
            out.ui.hasUnbind = !!document.getElementById('csUnbind');

            // 改主色滑杆 → 关联模式重算其余色位
            const hue = document.querySelector('[data-cs-edit="primary"] [data-cs-h="hue"]');
            out.ui.hasHue = !!hue;
            if (hue) {
                hue.value = '210';
                hue.dispatchEvent(new Event('input', { bubbles: true }));
                await wait(200);
            }
            const live = window.QfsColorSchemes.api();
            const cur = live.all()[0];
            out.ui.primaryAfter = cur && cur.slots.find((x) => x.role === 'primary');
            out.ui.secAfter = cur && cur.slots.find((x) => x.role === 'secondary');

            // 加一个带填充图层的模板，验证一键绑定 + 应用 + 解绑
            const tpl = {
                baseMargin: { marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 },
                layerList: [
                    { marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
                      fillConfig: { fillType: 'solid', fillHex: '#123456', fillOpacity: 100 } },
                    { marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
                      strokeConfig: { strokeColorHex: '#ABCDEF', strokeWidth: 20, strokeOpacity: 100 } }
                ],
                decorConfig: { textLines: [{ colorHex: '#000000', text: '测试' }] }
            };
            // 把测试图层塞进真实模板（不要整体替换 App.template，render 会换回 state 的引用）
            const realTpl = window.App.template;
            const savedLayers = JSON.parse(JSON.stringify(realTpl.layerList || []));
            const savedTexts = JSON.parse(JSON.stringify((realTpl.decorConfig && realTpl.decorConfig.textLines) || []));
            realTpl.layerList = tpl.layerList;
            realTpl.decorConfig = realTpl.decorConfig || {};
            realTpl.decorConfig.textLines = tpl.decorConfig.textLines;
            const liveTpl = () => window.App.template;
            const ba = document.getElementById('csBindAll');
            if (ba) { ba.click(); await wait(500); }
            let T = liveTpl();
            out.ui.boundFill = T.layerList[0].fillConfig.fillHex;
            out.ui.boundStroke = T.layerList[1].strokeConfig.strokeColorHex;
            out.ui.boundText = T.decorConfig.textLines[0].colorHex;
            out.ui.bindCount = T.layerList.filter((l) => l.colorBind).length;

            await wait(300);
            const ap = document.getElementById('csApply');
            if (ap) { ap.click(); await wait(400); }
            T = liveTpl();
            out.ui.applied = T.layerList[0].fillConfig.fillHex;

            await wait(300);
            const ub = document.getElementById('csUnbind');
            if (ub) { ub.click(); await wait(500); }
            T = liveTpl();
            out.ui.sameTpl = !!T && T.layerList.length === 2;
            out.ui.bindLeft = !!T.layerList[0].colorBind;
            out.ui.restoredFill = T.layerList[0].fillConfig.fillHex;
            out.ui.restoredStroke = T.layerList[1].strokeConfig.strokeColorHex;
            out.ui.restoredText = T.decorConfig.textLines[0].colorHex;
            realTpl.layerList = savedLayers;
            realTpl.decorConfig.textLines = savedTexts;
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);
    } catch (e) { r = { err: 'exec: ' + String((e && e.message) || e) }; }

    const d = r.data || {}, u = r.ui || {};
    check(!r.err, '脚本无异常', r.err);
    check(d.ensure === 1 && d.defaultName === '我的配色', '空库自动生成默认方案', `${d.ensure}/${d.defaultName}`);
    check(d.slots === 'primary,secondary,text,accent', '四色位齐全', d.slots);
    check(d.added === 2 && d.addedName === '暖调', '新建方案', `${d.added}/${d.addedName}`);
    check(d.dupName === '暖调 副本', '复制方案', d.dupName);
    check(d.renamed && d.renameVal === '冷调', '改名方案', d.renameVal);
    check(d.primary && d.primary.hue === 200 && d.primary.sat === 0.8,
        '设置主色色位', JSON.stringify(d.primary));
    check(d.linkedSec && d.linkedSec.hue !== 50, '关联模式重算辅色', JSON.stringify(d.linkedSec));
    check(d.removed && d.afterRemove === 2, '删除方案', d.afterRemove);
    check(d.persisted === 2 && d.persistedName, '持久化往返正确',
        `${d.persisted}/${d.persistedName}`);
    check(u.panelBefore && u.slotsBefore === 4, '无照片时方案库与四色位仍可见',
        `${u.panelBefore}/${u.slotsBefore}`);
    check(u.slots === 4 && u.editors === 4, '四色位 UI 与四组编辑器', `${u.slots}/${u.editors}`);
    check(u.hasApply && u.hasBindAll && u.hasUnbind, '三个操作按钮齐全');
    check(u.hasHue && u.primaryAfter && u.primaryAfter.hue === 210,
        '主色滑杆改动写入方案', JSON.stringify(u.primaryAfter));
    check(u.secAfter && (u.secAfter.sat !== u.primaryAfter.sat || u.secAfter.light !== u.primaryAfter.light),
        '关联模式同步辅色参数', JSON.stringify(u.secAfter));
    check(u.bindCount === 2 && u.boundFill && u.boundFill !== '#123456',
        '一键绑定并应用到图层', `${u.bindCount}/${u.boundFill}`);
    check(u.boundStroke && u.boundStroke !== '#ABCDEF' && u.boundText && u.boundText !== '#000000',
        '描边与文字一起绑定', `${u.boundStroke}/${u.boundText}`);
    check(u.applied && u.applied !== '#123456', '应用方案按钮生效', u.applied);
    check(u.sameTpl === true && u.bindLeft === false, '解绑作用于同一模板对象',
        `${u.sameTpl}/${u.bindLeft}`);
    check(u.restoredFill === '#123456' && u.restoredStroke === '#ABCDEF' && u.restoredText === '#000000',
        '解除绑定精确还原三处原色',
        `${u.restoredFill}/${u.restoredStroke}/${u.restoredText}`);

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL|willReadFrequently/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
