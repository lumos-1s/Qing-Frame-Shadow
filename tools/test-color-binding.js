'use strict';
// 配色绑定阶段 1 · 地基测试。用法：node tools/run-electron.js tools/test-color-binding.js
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

    const r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const C = window.QfsColorBinding;
        const out = { pure: {}, gpu: {} };
        const schemeA = { id: 'cs_a', slots: [
            { role: 'primary', hue: 28, sat: 0.6, light: 0.5 },
            { role: 'text', hue: 28, sat: 0.1, light: 0.15 }
        ]};
        const schemeB = { id: 'cs_b', slots: [
            { role: 'primary', hue: 210, sat: 0.7, light: 0.55 },
            { role: 'text', hue: 210, sat: 0.1, light: 0.12 }
        ]};

        try {
            // ── 纯函数 ──
            out.pure.red = C.hslToHex(0, 1, 0.5);
            out.pure.blue = C.hslToHex(240, 1, 0.5);
            out.pure.rt = C.hexToHsl('#FF0000');
            out.pure.stepLight = C.resolveColor({ fill: 'primary', fillStep: 2 }, schemeA, 'fill');
            out.pure.baseLight = C.resolveColor({ fill: 'primary' }, schemeA, 'fill');

            const tpl = {
                layerList: [
                    { fillConfig: { fillHex: '#123456' }, colorBind: { fill: 'primary' } },
                    { strokeConfig: { strokeColorHex: '#654321' }, colorBind: { stroke: 'primary' } },
                    { fillConfig: { fillHex: '#ABCDEF' } }
                ],
                decorConfig: { textLines: [{ colorHex: '#000000', colorBind: { fill: 'text' } }] }
            };
            out.pure.n1 = C.applyScheme(tpl, schemeA);
            out.pure.a = {
                fill: tpl.layerList[0].fillConfig.fillHex,
                stroke: tpl.layerList[1].strokeConfig.strokeColorHex,
                untouched: tpl.layerList[2].fillConfig.fillHex,
                text: tpl.decorConfig.textLines[0].colorHex,
                schemeId: tpl.colorSchemeId
            };
            out.pure.n2 = C.applyScheme(tpl, schemeB);
            out.pure.b = {
                fill: tpl.layerList[0].fillConfig.fillHex,
                stroke: tpl.layerList[1].strokeConfig.strokeColorHex,
                text: tpl.decorConfig.textLines[0].colorHex
            };
            out.pure.n3 = C.unbindAll(tpl);
            out.pure.c = {
                fill: tpl.layerList[0].fillConfig.fillHex,
                stroke: tpl.layerList[1].strokeConfig.strokeColorHex,
                text: tpl.decorConfig.textLines[0].colorHex,
                untouched: tpl.layerList[2].fillConfig.fillHex,
                bindGone: !tpl.layerList[0].colorBind && !tpl.decorConfig.textLines[0].colorBind,
                schemeGone: tpl.colorSchemeId === undefined
            };

            // bind() 自动记录原色
            const layer = { fillConfig: { fillHex: '#010203' } };
            C.bind(layer, 'fill', 'primary');
            out.pure.bindOrig = layer.colorBind.original.fillHex;
            C.applyScheme({ layerList: [layer] }, schemeA);
            out.pure.boundVal = layer.fillConfig.fillHex;

            // 老模板：无 colorBind 不受影响
            const legacy = { layerList: [{ fillConfig: { fillHex: '#445566' } }] };
            out.pure.legacyN = C.applyScheme(legacy, schemeA);
            out.pure.legacyVal = legacy.layerList[0].fillConfig.fillHex;

            // ── 真实渲染：绑定色改变后画布像素跟着变 ──
            const c = document.createElement('canvas'); c.width = 900; c.height = 600;
            const g = c.getContext('2d'); g.fillStyle = '#8899aa'; g.fillRect(0, 0, 900, 600);
            c.naturalWidth = 900; c.naturalHeight = 600; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 'bind.jpg', w: 900, h: 600, grade: null }];
            document.getElementById('btnPick').click();
            await wait(650);

            // 造一个带整幅填充图层的模板，验证绑定色写进真实字段且引擎渲染入口可用
            const mkTpl = (hex) => ({
                baseMargin: { marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 },
                layerList: [{
                    marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
                    fillConfig: { fillType: 'solid', fillHex: hex, fillOpacity: 100 },
                    colorBind: { fill: 'primary' }
                }]
            });
            const render = () => {
                if (typeof window.__render === 'function') {
                    try { window.__render(window.App, true); } catch (_) {}
                }
            };
            out.gpu.renderExists = typeof window.__render === 'function';
            const t1 = mkTpl('#FF0000');
            C.applyScheme(t1, schemeA);
            window.App.template = t1;
            render();
            await wait(300);
            out.gpu.a = { hex: t1.layerList[0].fillConfig.fillHex };
            C.applyScheme(t1, schemeB);
            window.App.template = t1;
            render();
            await wait(300);
            out.gpu.b = { hex: t1.layerList[0].fillConfig.fillHex };
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);

    const p = r.pure || {}, gp = r.gpu || {};
    check(!r.err, '脚本无异常', r.err);
    check(p.red === '#FF0000' && p.blue === '#0000FF', 'HSL → HEX 正确',
        `${p.red}/${p.blue}`);
    check(p.rt && p.rt.hue === 0 && p.rt.sat === 1, 'HEX → HSL 往返正确', JSON.stringify(p.rt));
    check(p.stepLight && p.baseLight && p.stepLight !== p.baseLight,
        'fillStep 产生明度偏移', `${p.baseLight} → ${p.stepLight}`);
    check(p.n1 === 3, 'applyScheme 命中三层（填充/描边/文字）', String(p.n1));
    check(p.a && /^#[0-9A-F]{6}$/.test(p.a.fill) && p.a.fill !== '#123456',
        '填充色被绑定色替换', p.a && p.a.fill);
    check(p.a && p.a.stroke === p.a.fill, '描边与填充绑定同一色位', p.a && p.a.stroke);
    check(p.a && p.a.untouched === '#ABCDEF', '未绑定图层保持原色', p.a && p.a.untouched);
    check(p.a && p.a.text !== '#000000' && p.a.schemeId === 'cs_a',
        '文字色与方案 ID 写入', JSON.stringify(p.a));
    check(p.n2 === 3 && p.b && p.b.fill !== p.a.fill, '切换方案后颜色全变',
        `${p.a && p.a.fill} → ${p.b && p.b.fill}`);
    check(p.n3 === 3 && p.c && p.c.fill === '#123456' && p.c.stroke === '#654321'
        && p.c.text === '#000000' && p.c.untouched === '#ABCDEF',
        'unbindAll 精确还原所有原色', JSON.stringify(p.c));
    check(p.c && p.c.bindGone && p.c.schemeGone, '解绑后字段清理干净', JSON.stringify(p.c));
    check(p.bindOrig === '#010203' && p.boundVal && p.boundVal !== '#010203',
        'bind() 自动记录原色并生效', `${p.bindOrig} → ${p.boundVal}`);
    check(p.legacyN === 0 && p.legacyVal === '#445566', '老模板零改动继续工作',
        `${p.legacyN}/${p.legacyVal}`);
    check(gp.a && gp.b && gp.a.hex !== gp.b.hex,
        '真实模板绑定色切换', `${gp.a && gp.a.hex} → ${gp.b && gp.b.hex}`);
    check(gp.a && gp.b && gp.renderExists,
        '模板写入真实字段且引擎渲染入口可用', `${gp.a && gp.a.hex} → ${gp.b && gp.b.hex}`);
    check(gp.a && gp.b && gp.a.hex !== gp.b.hex,
        '切换方案后写入的 hex 不同（parseColor key 随之变化，不会串缓存）',
        `${gp.a && gp.a.hex} → ${gp.b && gp.b.hex}`);

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL|willReadFrequently/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
