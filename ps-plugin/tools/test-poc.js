'use strict';
/* 用 Electron 模拟 Photoshop 宿主，验证 CEP 面板的整条渲染/写回链路。
   用法：node tools/run-electron.js ps-plugin/tools/test-poc.js */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const PAGE = 'file:///' + path.resolve(__dirname, '..', 'index.html').replace(/\\/g, '/');
const TMP = 'C:/Users/lumos/AppData/Local/Temp/opencode/';

const fails = [];
function check(ok, label, extra) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
}

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 360, height: 600, show: false,
        webPreferences: { contextIsolation: false, nodeIntegration: false,
            partition: 'qf-test-' + Date.now() } });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
        if (level >= 2 && !/Electron Security Warning|Content Security Policy|willReadFrequently/.test(message)) {
            errors.push(message);
            console.log('PAGE ERROR:', message);
        }
    });
    await win.loadURL(PAGE);
    await new Promise((r) => setTimeout(r, 500));

    const r = await win.webContents.executeJavaScript(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const initialColor = document.getElementById('selColorSpace').value;
        const prefix = ${JSON.stringify(TMP)};
        const source = prefix + 'ps-poc-source.png';
        const mockKey = '800x1000|' + prefix + 'exif-source.jpg|1|Layer 1|sRGB IEC61966-2.1|1|8|1';
        window.qfMockPlaced = [];
        window.qfMockPrepared = [];
        window.qfMockExports = [];
        window.qfMockFiles = {};
        window.qfMockDocId = '1';
        window.qfMockExifByDoc = { '2': { model: 'EOS R6' } };  // 批量里第二张是另一台相机
        window.qfMockBorderVisible = [];
        window.qfMockSwitchTo = '';
        window.qfMockHost = {
            tempPath: (name) => prefix + name,
            openExternal: (url) => { window.qfOpened = (window.qfOpened || []).concat([url]); },
            read: (p, cb) => cb(window.qfMockFiles[p] || null),
            write: (p, b64, cb) => { window.qfMockFiles[p] = b64; cb(true); },
            eval: (src, cb) => {
                // 每张照片的文档 key 不同：换照片 = 换 key，源图缓存/EXIF 都该跟着换
                const mkState = () => {
                    const docKey = mockKey + (window.qfMockKeySuffix || '')
                        + (window.qfMockDocId === '1' ? '' : '#d' + window.qfMockDocId);
                    return 'OK:' + window.qfMockDocId + '\\u0001' + docKey + '\\u0001' + '1\\u0001sRGB IEC61966-2.1\\u00011\\u00018\\u0001800\\u00011000\\u00011';
                };
                const state = mkState();
                if (/qfGetDocState/.test(src)) { cb(state); return; }
                if (/qfSelfTest/.test(src)) { cb('OK:doc,canvas,place,undo-group,jpeg,unit,dialog,replace,xmp,convert,docs,smart|800x1000'); return; }
                if (/qfRestoreSource/.test(src)) { cb('OK:已恢复原图层'); return; }
                if (/qfDuplicateDoc/.test(src)) { cb(state); return; }
                if (/qfCreateTestDoc/.test(src)) {
                    window.qfMockDocId = '3';
                    window.qfMockUndoed = false;
                    cb('OK:3\\u0001' + mockKey + '\\u0001' + '3\\u0001sRGB IEC61966-2.1\\u00011\\u00018\\u0001800\\u00011000\\u00011');
                    return;
                }
                if (/qfCloseTestDoc/.test(src)) { window.qfMockDocId = '1'; cb('OK:已关闭测试文档'); return; }
                if (/qfUndoLast/.test(src)) { window.qfMockUndoed = true; cb('OK:已撤销一步'); return; }
                if (/qfVerifyIntegration/.test(src)) {
                    cb((window.qfMockUndoed ? 'OK:0,' : 'OK:1,') + '4,1200x800,2');
                    return;
                }
                if (/qfGetDocKey/.test(src)) { cb('OK:' + mockKey); return; }
                if (/qfListDocs/.test(src)) { cb('OK:1\\tDSC09381.jpg\\n2\\tDSC09382.jpg'); return; }
                const act = /qfActivateDoc\\("([^"]+)"\\)/.exec(src);
                if (act) {
                    window.qfMockActiveDocId = act[1];
                    window.qfMockDocId = act[1];   // 激活文档 = 之后读到的是这张的 EXIF
                    cb(mkState()); return;
                }
                if (/qfGetDocOutPath/.test(src)) {
                    cb('OK:' + prefix + 'DSC0938' + (window.qfMockActiveDocId === '2' ? '2' : '1') + '.jpg');
                    return;
                }
                const e = /qfExportSource\\("([^"]+)",(\\d+)\\)/.exec(src);
                if (e) {
                    // 模拟宿主函数不存在时 CSInterface 的 E: 前缀
                    if (window.qfMockExportE) { cb('E:ReferenceError: qfExportSource is not defined'); return; }
                    window.qfMockExports.push({ path: e[1], maxEdge: Number(e[2]) });
                    window.qfMockFiles[e[1]] = window.qfMockSourceB64;
                    cb('OK:' + mockKey + '\\u0001800\\u00011000'); return;
                }
                if (/qfGetSelectionInfo/.test(src)) {
                    if (window.qfMockNoSelection) { cb('ERR:\\u6ca1\\u6709\\u9009\\u4e2d\\u7684\\u56fe\\u5c42'); return; }
                    cb('OK:1\\u00010\\u00010\\u0001800\\u00011000\\u00011\\u0001Layer 1'); return;
                }
                const es = /qfExportSelection\\("([^"]+)",(\\d+)\\)/.exec(src);
                if (es) {
                    window.qfMockExports.push({ path: es[1], maxEdge: Number(es[2]), selection: true });
                    window.qfMockFiles[es[1]] = window.qfMockSourceB64;
                    cb('OK:' + mockKey + '|sel:1:0:0:800:1000\\u0001800\\u00011000'); return;
                }
                const c = /qfPrepareJpeg\\("([^"]+)","([^"]+)","([^"]+)"\\)/.exec(src);
                if (c) {
                    window.qfMockPrepared.push({ src: c[1], dst: c[2], profile: c[3] });
                    window.qfMockFiles[c[2]] = window.qfMockFiles[c[1]] || window.qfMockSourceB64;
                    cb('OK:' + c[3]); return;
                }
                const p = /qfPlacePng(?:Direct)?\\("([^"]+)","([^"]+)","([^"]+)","([^"]+)","([^"]+)",([^,]+),([^,]+),"([^"]*)","([^"]*)","([^"]*)"\\)/.exec(src);
                if (p) {
                    if (window.qfMockSwitchTo) {
                        window.qfMockDocId = window.qfMockSwitchTo;
                        window.qfMockSwitchTo = '';
                    }
                    if (p[8] !== window.qfMockDocId) {
                        cb('ERR:文档已切换，已取消写回'); return;
                    }
                    window.qfMockPlaced.push({
                        path: p[1], name: p[2], hide: p[3], smart: p[4], canvasFit: p[5],
                        out: p[6] + 'x' + p[7], docId: p[8], key: p[9], layerId: p[10]
                    });
                    cb('OK:' + p[2]); return;
                }
                if (/qfGetDocExifXmp/.test(src)) {
                    cb(window.qfMockXmpExif || 'ERR:XMP 里没有相机信息'); return;
                }
                const bv = /qfSetBorderVisible\\(([^)]*)\\)/.exec(src);
                if (bv) {
                    window.qfMockBorderVisible.push(bv[1]);
                    cb('OK:' + (bv[1] === '0' ? 0 : 1)); return;
                }
                if (/qfGetDocPath/.test(src)) {
                    window.qfMockDocPathCalls = (window.qfMockDocPathCalls || 0) + 1;
                    if (window.qfMockDocPathErr) { cb(window.qfMockDocPathErr); return; }
                    cb('OK:' + prefix + 'exif-source.jpg|Adobe RGB (1998)'); return;
                }
                cb('ERR:unknown script');
            }
        };
        // 生成模拟「当前图层」
        const c = document.createElement('canvas'); c.width = 800; c.height = 1000;
        const g = c.getContext('2d');
        const gr = g.createLinearGradient(0, 0, 800, 1000);
        gr.addColorStop(0, '#c9624e'); gr.addColorStop(1, '#3d7a83');
        g.fillStyle = gr; g.fillRect(0, 0, 800, 1000);
        window.qfMockSourceB64 = c.toDataURL('image/jpeg').split(',')[1];
        window.qfMockFiles[prefix + 'qingframe-source.jpg'] = window.qfMockSourceB64;
        window.qfMockFiles[prefix + 'exif-source.jpg'] = window.qfMockSourceB64;
        // TIFF 容器解析（ARW/DNG/NEF 这类相机原图，文件头是 TIFF 而不是 JPEG）
        const tiff = new ArrayBuffer(38);
        const dv = new DataView(tiff);
        dv.setUint8(0, 0x49); dv.setUint8(1, 0x49); dv.setUint16(2, 42, true); dv.setUint32(4, 8, true);
        dv.setUint16(8, 2, true);
        dv.setUint16(10, 0x010F, true); dv.setUint16(12, 2, true); dv.setUint32(14, 4, true);
        'SONY'.split('').forEach((ch, i) => dv.setUint8(18 + i, ch.charCodeAt(0)));
        dv.setUint16(22, 0x0110, true); dv.setUint16(24, 2, true); dv.setUint32(26, 4, true);
        dv.setUint8(30, 77); dv.setUint8(31, 49); dv.setUint8(32, 49); dv.setUint8(33, 0);
        const tiffInfo = window.__exifSummary(window.__parseExif(tiff));

        window.__parseExif = () => {
            if (window.qfMockExifEmpty) return {};
            const byDoc = (window.qfMockExifByDoc || {})[window.qfMockDocId] || {};
            return {
                0x010F: byDoc.make || window.qfMockExifMake || 'SONY',
                0x0110: byDoc.model || window.qfMockExifModel || 'ILCE-6000',
                0x829A: { num: 1, den: 125 }, 0x829D: { num: 56, den: 10 },
                0x8827: 100, 0x920A: { num: 35, den: 1 }, 0xA405: 52,
                0xA434: 'FE 35mm F1.8', 0x9003: '2025:03:15 12:34:56'
            };
        };
        await window.QF_PS_POC.detectExif();
        const stripDefaultOff = document.getElementById('chkExifAuto').checked === false;
        const profileAuto = document.getElementById('selColorSpace').value; // 默认应坚持 sRGB
        const initialMode = document.getElementById('selCanvasMode').value;
        document.getElementById('chkDocProfile').checked = true; // 打开自动跟随后才覆盖
        window.QF_PS_POC.applyDocProfile('sRGB IEC61966-2.1');
        const srgbAuto = document.getElementById('selColorSpace').value;
        window.QF_PS_POC.applyDocProfile('Adobe RGB (1998)');
        const exifText = Array.from(document.querySelectorAll('[data-exif]'))
            .map((el) => el.value).join(' · ');
        const brandInput = document.querySelector('[data-exif="make"]');
        if (brandInput) { brandInput.value = 'CANON'; brandInput.dispatchEvent(new Event('input', { bubbles: true })); }

        await wait(200);
        const wallCount = document.querySelectorAll('[data-wall]').length;
        const thumbImgs = document.querySelectorAll('#presetWall img').length;
        const presets = window.QF_PRESETS || [];
        window.QF_PS_POC.searchPresets('背景模糊');
        const filteredWall = Array.from(document.querySelectorAll('[data-wall]'))
            .filter((b) => !b.hidden).length;
        window.QF_PS_POC.searchPresets('');
        const sel = document.getElementById('preset');
        const groupByTitle = (title) => Array.from(document.querySelectorAll('#textParams details'))
            .find((d) => d.querySelector('summary') && d.querySelector('summary').textContent === title);

        // 预设列表会增删（91 → 95），下标会漂：按风格能力/样式 id 找，别再写死数字
        const caps = window.StyleCaps;
        const styleOf = (p) => String((p && p.photoFrameStyle) || '').toUpperCase();
        const idxWhere = (pred) => (window.QF_PRESETS || []).findIndex((p) => p && pred(p));
        // 签名 + 头像 + 默认签名全都要有：优先签名的核心风格（票券家族默认关签名，不选）
        const sigIdx = ['SIGNATURE', 'AVATAR_MEMO', 'SIGN_PARAM']
            .map((st) => idxWhere((p) => styleOf(p) === st))
            .find((i) => i >= 0);
        const blurIdx = idxWhere((p) => { const st = styleOf(p); return st && caps.has(st, 'bi'); });
        const glassIdx = idxWhere((p) => styleOf(p) === 'LIQUID_GLASS');
        const brandIdx = idxWhere((p) => { const st = styleOf(p); return st && caps.visibleRows(st).rowBrandSize; });
        const appleIdx = idxWhere((p) => styleOf(p) === 'CARD_APPLE');
        const xmIdx = idxWhere((p) => styleOf(p) === 'XIAOMI_LEICA');

        // 签名控件只在支持签名/头像的风格里出现
        sel.value = String(sigIdx); sel.dispatchEvent(new Event('change', { bubbles: true }));
        const signGroup = groupByTitle('个性签名');
        const signCtls = signGroup ? signGroup.querySelectorAll('[data-tp]').length : 0;
        const signInput = signGroup ? signGroup.querySelector('[data-tp]') : null;
        const defaultSignature = (window.QF_BorderParams.current() || {}).userSignature || '';
        if (signInput) { signInput.value = '个性签名测试'; signInput.dispatchEvent(new Event('input', { bubbles: true })); }
        const hasAvatarBtn = !!(signGroup && signGroup.querySelector('#btnPickAvatar'));
        const signText = ((window.QF_TextParams.current() || {}).userSignature) || '';

        // 背景模糊控件只在实测支持的风格里出现
        sel.value = String(blurIdx); sel.dispatchEvent(new Event('change', { bubbles: true }));
        const blurCount = document.querySelectorAll('[data-bp^="blur-"]').length;
        const blurChk = document.querySelector('[data-bp="blur-开启背景模糊"]');
        if (blurChk) { blurChk.checked = true; blurChk.dispatchEvent(new Event('change', { bubbles: true })); }
        const blurOn = ((window.QF_BorderParams.current() || {}).baseMargin || {}).bgBlurEnable;

        // 液态玻璃：玻璃条大小可调，且不该出现签名/头像控件（模糊是真实用到的）
        sel.value = String(glassIdx); sel.dispatchEvent(new Event('change', { bubbles: true }));
        const glassSlider = document.querySelector('[data-bp="style-liquidGlassSize"]');
        const glassDate = document.querySelector('[data-bp="style-liquidGlassDate"]');
        if (glassSlider) { glassSlider.value = '150'; glassSlider.dispatchEvent(new Event('input', { bubbles: true })); }
        const glassSize = (window.QF_BorderParams.current() || {}).liquidGlassSize;
        const signHiddenOnGlass = !groupByTitle('个性签名');

        // 其它风格的专属字段也要有控件，并写回引擎认的口径
        const findCtl = (group, label) => {
            const rows = group ? Array.from(group.querySelectorAll('.exif-row')) : [];
            const row = rows.find((r) => r.querySelector('label')
                && r.querySelector('label').textContent === label);
            return row ? row.querySelector('[data-tp]') : null;
        };
        sel.value = String(brandIdx); sel.dispatchEvent(new Event('change', { bubbles: true }));
        const brandGroup = groupByTitle('风格专属');
        const brandSizeEl = findCtl(brandGroup, '品牌大小');
        if (brandSizeEl) { brandSizeEl.value = '150'; brandSizeEl.dispatchEvent(new Event('input', { bubbles: true })); }
        const brandSize = (window.QF_TextParams.current() || {}).brandSize;

        sel.value = String(appleIdx); sel.dispatchEvent(new Event('change', { bubbles: true }));
        const appleModelEl = findCtl(groupByTitle('风格专属'), '型号字号');
        if (appleModelEl) { appleModelEl.value = '120'; appleModelEl.dispatchEvent(new Event('input', { bubbles: true })); }
        const appleModelScale = (((window.QF_TextParams.current() || {}).appleCard || {}).modelScale);

        sel.value = String(xmIdx); sel.dispatchEvent(new Event('change', { bubbles: true }));
        const xmTrackEl = findCtl(groupByTitle('风格专属'), '字标字距');
        if (xmTrackEl) { xmTrackEl.value = '20'; xmTrackEl.dispatchEvent(new Event('input', { bubbles: true })); }
        const xmTracking = (((window.QF_TextParams.current() || {}).xmLeica || {}).brandTracking);

        // 无相框风格：填充/描边/阴影、文字、边框参数都可用
        sel.value = '1'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        const bpCount = document.querySelectorAll('[data-bp]').length;
        const tpCount = document.querySelectorAll('#textParams [data-tp]').length;
        const textInput = document.querySelector('#textParams [data-tp="0"]');
        if (textInput) { textInput.value = '编辑后的文字'; textInput.dispatchEvent(new Event('input', { bubbles: true })); }
        const editedLine = ((window.QF_TextParams.current() || {}).decorConfig || {}).textLines || [];
        const lineText = editedLine.length ? editedLine[0].text : '';
        const paramGroup = groupByTitle('参数文字');
        const paramInputs = paramGroup ? paramGroup.querySelectorAll('[data-tp]') : [];
        if (paramInputs[0]) { paramInputs[0].value = '88'; paramInputs[0].dispatchEvent(new Event('input', { bubbles: true })); }
        if (paramInputs[1]) { paramInputs[1].value = 'CUSTOMMODEL'; paramInputs[1].dispatchEvent(new Event('input', { bubbles: true })); }
        const tpTpl = window.QF_TextParams.current() || {};
        const paramFontSize = tpTpl.paramFontSize;
        const paramModel = (tpTpl.manualExif || {}).model;
        // 不支持的风格必须把控件收起来，不能摆死滑块
        const signHiddenOnPlain = !groupByTitle('个性签名');
        const blurHiddenOnPlain = document.querySelectorAll('[data-bp^="blur-"]').length === 0;
        const bpTotal = document.querySelectorAll('[data-bp]').length;
        const swInput = document.querySelector('[data-bp="stroke-宽度"]');
        if (swInput) { swInput.value = '40'; swInput.dispatchEvent(new Event('input', { bubbles: true })); }
        const tpl0 = window.QF_BorderParams.current() || {};
        const strokeWidth = ((tpl0.layerList || [])[0] || {}).strokeConfig
            ? tpl0.layerList[0].strokeConfig.strokeWidth : null;

        // 每个预设各自记住参数：切走再切回，编辑值应还原
        await wait(400);
        sel.value = '0'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        sel.value = '1'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(100);
        const strokeEl = document.querySelector('[data-bp="stroke-宽度"]');
        const rememberedStroke = strokeEl ? strokeEl.value : null;

        await wait(200); // 让切换预设可能排队的预览先渲完，避免计入套用
        const origApplyRender = window.__render;
        let applyRenderCount = 0;
        window.__render = function () { applyRenderCount++; return origApplyRender.apply(this, arguments); };
        document.getElementById('btnBorder').click();
        for (let i = 0; i < 100 && window.QF_PS_POC.isBusy(); i++) await wait(100);
        await wait(150);
        window.__render = origApplyRender;
        const logText = document.getElementById('log').textContent;
        const statusText = document.getElementById('status').textContent;
        // 套用时必须拿面板里正在编辑的模板，不能重新克隆预设把改动冲掉
        const applied0 = window.QF_PS_POC.lastTemplate() || {};
        const appliedStroke = ((applied0.layerList || [])[0] || {}).strokeConfig
            ? applied0.layerList[0].strokeConfig.strokeWidth : null;
        const appliedSign = applied0.userSignature;
        const appliedModel = (applied0.manualExif || {}).model;
        const appliedRatio = applied0.canvasRatio;
        const canvasAtApply = document.getElementById('renderCanvas').width + 'x'
            + document.getElementById('renderCanvas').height;

        // 液态玻璃是重风格：连续拖滑块只应渲染一次（停手后的那一次）
        sel.value = String(glassIdx); sel.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(250);
        const origRender = window.__render;
        let heavyCount = 0;
        window.__render = function () { heavyCount++; return origRender.apply(this, arguments); };
        const heavyEl = document.querySelector('[data-bp="style-liquidGlassSize"]');
        for (let i = 0; i < 8; i++) {
            if (!heavyEl) break;
            heavyEl.value = String(100 + i * 10);
            heavyEl.dispatchEvent(new Event('input', { bubbles: true }));
            await wait(25);
        }
        await wait(300);
        const heavyRenderCount = heavyCount;
        window.__render = origRender;

        // 第二次套用应命中缓存，不再从 PS 重新导出源图
        document.getElementById('btnBorder').click();
        for (let i = 0; i < 100 && window.QF_PS_POC.isBusy(); i++) await wait(100);
        await wait(150);
        const cachedLog = document.getElementById('log').textContent;

        // 回到无相框预设再验证重置（液态玻璃那边没有描边滑块）
        sel.value = '1'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(120);
        window.QF_PS_POC.resetCurrent();
        const strokeAfterReset = document.querySelector('[data-bp="stroke-宽度"]').value;
        const editsAfterReset = JSON.parse(localStorage.getItem('qfs_preset_edits_v2') || '{}');
        const hasSavedEdit = Object.keys(editsAfterReset).some((k) => k.indexOf('Canva错位拼贴') === 0);

        // 重新读取文档：强制清缓存并重导出
        document.getElementById('btnReloadDoc').click();
        for (let i = 0; i < 100 && window.QF_PS_POC.isBusy(); i++) await wait(50);
        await wait(100);
        const reloadStatus = document.getElementById('status').textContent;

        // 取消：处理中点主按钮应当中止写回
        const selfTestResult = window.QF_PS_POC.selfTest ? await window.QF_PS_POC.selfTest() : '';
        const selfTestLight = document.getElementById('selfTestLight').className;
        document.getElementById('btnRestoreSrc').click();
        await wait(60);
        const restoreStatus = document.getElementById('status').textContent;
        document.getElementById('btnBorder').click();
        const cancelLabel = document.getElementById('btnBorder').textContent;
        document.getElementById('btnBorder').click();
        for (let i = 0; i < 100 && window.QF_PS_POC.isBusy(); i++) await wait(50);
        const cancelStatus = document.getElementById('status').textContent;

        // 副本套用：勾一次就复制文档，之后自动取消勾选避免每次都新建标签
        const dupChk = document.getElementById('chkDuplicateDoc');
        dupChk.checked = true;
        document.getElementById('btnBorder').click();
        for (let i = 0; i < 100 && window.QF_PS_POC.isBusy(); i++) await wait(50);
        const dupLog = document.getElementById('log').textContent;
        const dupUnchecked = !dupChk.checked;

        // 文档切换：渲染期间活动文档变了，必须拒绝写回
        window.qfMockSwitchTo = '2';
        document.getElementById('btnBorder').click();
        for (let i = 0; i < 100 && window.QF_PS_POC.isBusy(); i++) await wait(50);
        const switchedStatus = document.getElementById('status').textContent;
        window.qfMockDocId = '1';

        // 设置导出/导入/恢复默认
        const profileBefore = window.QF_PS_POC.buildSettingsProfile();
        const probe = JSON.parse(JSON.stringify(profileBefore));
        probe.settings.colorSpace = 'p3';
        probe.presetEdits = Object.assign({}, probe.presetEdits, { '导入测试': { stroke: 99 } });
        window.QF_PS_POC.importSettings(probe);
        const importedColor = document.getElementById('selColorSpace').value;
        const importedEdit = JSON.parse(localStorage.getItem('qfs_preset_edits_v2') || '{}')['导入测试'];
        const exportedJson = window.QF_PS_POC.exportSettings();
        window.QF_PS_POC.resetAllSettings();
        const afterResetColor = document.getElementById('selColorSpace').value;
        const afterResetEdits = Object.keys(JSON.parse(localStorage.getItem('qfs_preset_edits_v2') || '{}')).length;
        const afterResetSignature = localStorage.getItem('qfs_user_signature');

        window.qfMockDocPathCalls = 0;
        await window.QF_PS_POC.batchExport();
        const batchStatus = document.getElementById('status').textContent;
        const batchExifCalls = window.qfMockDocPathCalls;
        const batchModelAfter = document.querySelector('[data-exif="model"]').value;
        const batchFiles = Object.keys(window.qfMockFiles)
            .filter((p) => /DSC0938[12]_清框影\\.jpg$/.test(p));

        const badgeText = document.getElementById('docBadge').textContent;
        const recentCount = document.querySelectorAll('#recentWall button').length;
        document.getElementById('btnPreviewSize').click();
        const smallOn = document.getElementById('previewBox').classList.contains('small');
        const uiSmall = JSON.parse(localStorage.getItem('qfs_ui_v1') || '{}').previewSmall;
        document.getElementById('btnPreviewSize').click();
        const smallOff = !document.getElementById('previewBox').classList.contains('small');
        document.getElementById('grpBorder').open = false;
        window.QF_PS_POC.saveUiState();
        const uiClosed = JSON.parse(localStorage.getItem('qfs_ui_v1') || '{}').open.grpBorder === false;
        document.getElementById('grpBorder').open = true;
        window.QF_PS_POC.saveUiState();

        const integration = await window.QF_PS_POC.runIntegrationTest();
        const integrationStatus = document.getElementById('status').textContent;

        // EXIF 自动回填 / 手改优先 / 按 EXIF 推荐风格
        window.QF_PS_POC.resetAllSettings();
        await window.QF_PS_POC.detectExif();
        const autoModel = ((window.QF_TextParams.current() || {}).manualExif || {}).model;
        const autoMarked = (window.QF_BorderParams.current() || {}).__qfAutoExif || [];
        const p0 = document.getElementById('preset');
        p0.value = '1';
        p0.dispatchEvent(new Event('change', { bubbles: true }));
        const switchModel = ((window.QF_TextParams.current() || {}).manualExif || {}).model;
        const brandInput2 = document.querySelector('[data-exif="make"]');
        if (brandInput2) { brandInput2.value = 'CANON'; brandInput2.dispatchEvent(new Event('input', { bubbles: true })); }
        const brandAfterManual = ((window.QF_TextParams.current() || {}).manualExif || {}).brand;
        const brandAutoMarked = ((window.QF_BorderParams.current() || {}).__qfAutoExif || []).indexOf('brand') >= 0;
        const leicaIdx = (window.QF_PRESETS || []).findIndex((p) => /联名水印/.test(p.templateName || ''));
        const guessLeica = window.QF_PS_POC.suggestPresetIndex({
            make: 'LEICA', model: 'LEICA M11', focal: '35mm', aperture: 'f/2', iso: '400'
        });
        document.getElementById('chkExifAutoPreset').checked = true;
        window.QF_PS_POC.saveOutputSettings();
        const autoPresetSaved = JSON.parse(localStorage.getItem('qfs_output_v1') || '{}').autoPreset;

        // 换照片会把上一张的手改 EXIF 一起清掉，手改优先级在换照片前取
        const exifBrand = ((window.QF_TextParams.current() || {}).manualExif || {}).brand;

        // 复现：手改型号后换一张不同 EXIF 的照片，成品必须用新照片的型号
        const modelInput2 = document.querySelector('[data-exif="model"]');
        if (modelInput2) { modelInput2.value = 'CUSTOMMODEL'; modelInput2.dispatchEvent(new Event('input', { bubbles: true })); }
        window.qfMockExifModel = 'EOS R5';
        window.qfMockDocId = '9';
        window.qfMockKeySuffix = '|photo9';   // 换照片 → 文档 key 也变
        await window.QF_PS_POC.detectExif();
        document.getElementById('btnBorder').click();
        for (let i = 0; i < 100 && window.QF_PS_POC.isBusy(); i++) await wait(50);
        await wait(80);
        const secondModel = ((window.QF_PS_POC.lastTemplate() || {}).manualExif || {}).model;
        const secondExifText = Array.from(document.querySelectorAll('[data-exif]'))
            .map((el) => el.value).join(' · ');
        window.qfMockExifModel = '';
        window.qfMockDocId = '1';
        window.qfMockKeySuffix = '';

        // XMP 兜底：PSD/PSB 文件里读不到 JPEG 段，靠文档 XMP 拿品牌/型号
        window.qfMockExifEmpty = true;
        window.qfMockXmpExif = 'OK:LEICA\\tM11\\t35mm\\tf/2\\tISO400\\t1/250s\\t52';
        window.qfMockDocId = '11';
        await window.QF_PS_POC.detectExif();
        const xmpModel = document.querySelector('[data-exif="model"]').value;
        const xmpAperture = document.querySelector('[data-exif="aperture"]').value;

        // 换到读不出 EXIF 的照片：上一张的参数必须作废，不能残留
        window.qfMockXmpExif = '';
        window.qfMockDocPathErr = 'ERR:文档尚未保存，没有源文件可读取 EXIF';
        window.qfMockDocId = '12';
        await window.QF_PS_POC.detectExif();
        const failModel = document.querySelector('[data-exif="model"]').value;
        const failTplModel = ((window.QF_TextParams.current() || {}).manualExif || {}).model || '';
        const failMsg = document.getElementById('exifFields').textContent;

        // 宿主函数缺失时 CSInterface 给的是 E:，必须当失败处理并保留原因
        window.qfMockDocPathErr = '';
        window.qfMockExifEmpty = false;
        window.qfMockDocId = '1';
        await window.QF_PS_POC.detectExif();
        window.qfMockExportE = true;
        const placedBeforeE = window.qfMockPlaced.length;
        document.getElementById('btnBorder').click();
        for (let i = 0; i < 100 && window.QF_PS_POC.isBusy(); i++) await wait(50);
        const eStatus = document.getElementById('status').textContent;
        const ePlaced = window.qfMockPlaced.length - placedBeforeE;
        window.qfMockExportE = false;
        const versionText = (document.getElementById('appVersion') || {}).textContent || '';

        // 分层画框类预设（浮影/画框分层）默认不写参数条，手动勾选可强制加
        const psSel = document.getElementById('preset');
        const stripChk = document.getElementById('chkExifAuto');
        const capsNoStrip = !!(window.StyleCaps && window.StyleCaps.noParamStrip
            && window.StyleCaps.noParamStrip('浮影白框')
            && window.StyleCaps.noParamStrip('画框分层')
            && !window.StyleCaps.noParamStrip('3D卡片'));
        const floatIdx = idxWhere((p) => p.templateName === '浮影白框');
        const layeredIdx = idxWhere((p) => p.templateName === '画框分层');
        const plainIdx = idxWhere((p) => p.templateName === '3D卡片');
        psSel.value = String(floatIdx);
        psSel.dispatchEvent(new Event('change', { bubbles: true }));
        const stripOff54 = stripChk.checked === false;
        const stripDecor54 = ((window.QF_BorderParams.current() || {}).decorConfig || {}).exifAutoText;
        psSel.value = String(layeredIdx);
        psSel.dispatchEvent(new Event('change', { bubbles: true }));
        const stripOff66 = stripChk.checked === false;
        stripChk.checked = true;
        stripChk.dispatchEvent(new Event('change', { bubbles: true }));
        const stripForced = ((window.QF_BorderParams.current() || {}).decorConfig || {}).exifAutoText;
        psSel.value = String(plainIdx);
        psSel.dispatchEvent(new Event('change', { bubbles: true }));
        const stripBackOff = stripChk.checked === false;

        // 「对比」按住看原图：只切插件组可见性，不复制图层、不动像素
        const cmpBtn = document.getElementById('btnCompare');
        cmpBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        await wait(40);
        const cmpHidden = window.qfMockBorderVisible.slice();
        cmpBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        await wait(40);
        const cmpShown = window.qfMockBorderVisible.slice();

        // 预设能力字段：顶层 paramStripDefaultOff 是唯一真源，名字前缀只兜底老包
        const psList = window.QF_PRESETS || [];
        const stripField54 = !!(psList[floatIdx] && psList[floatIdx].paramStripDefaultOff);
        const stripField66 = !!(psList[layeredIdx] && psList[layeredIdx].paramStripDefaultOff);
        const stripFieldPlain = !!(psList[plainIdx] && psList[plainIdx].paramStripDefaultOff);
        const stripByField = [psList[floatIdx], psList[layeredIdx], psList[plainIdx]]
            .map((p) => p && window.QF_PS_POC.isNoParamStrip(p));

        // 来源切换：选中图层走 qfExportSelection，逻辑尺寸按选中层；无选中回退整文档
        const srcSel = document.getElementById('selSourceMode');
        const exportsBefore = window.qfMockExports.length;
        srcSel.value = 'layer';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        const selGot = await window.QF_PS_POC.getSource(false);
        const selLoaded = selGot.loaded ? { srcW: selGot.loaded.srcW, srcH: selGot.loaded.srcH } : null;
        const selExports = window.qfMockExports.slice(exportsBefore);
        window.qfMockNoSelection = true;
        window.QF_PS_POC.invalidateSource();
        const fbGot = await window.QF_PS_POC.getSource(false);
        window.qfMockNoSelection = false;
        const fbExports = window.qfMockExports.slice(exportsBefore + selExports.length);
        srcSel.value = 'doc';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));

        // 设置迁移：v1 整份快照 → v2 差异；只补空缺、不覆盖新数据，写成功才删 v1
        localStorage.removeItem('qfs_settings_schema');
        localStorage.setItem('qfs_preset_edits_v1', JSON.stringify({
            '浮影白框|': {
                __qfDocW: 123, templateName: '脏数据', canvasRatio: 9,
                userSignature: '不该进差异', stroke: 99
            }
        }));
        window.QF_PS_POC.migrateSettings();
        const migV2 = JSON.parse(localStorage.getItem('qfs_preset_edits_v2') || '{}');
        const migEntry = migV2['浮影白框|'] || {};
        const migV1 = localStorage.getItem('qfs_preset_edits_v1');
        const migSchema = localStorage.getItem('qfs_settings_schema');

        // ── 机型卡片：与桌面同一份机型库（三种版式）+ 预览 + 文案行 + 背景模糊 + EXIF + 写回 ──
        const dp = window.QF_DevicePanel;
        const devList = window.QF_DEVICES || [];
        const styleTabBtn = document.querySelector('#mainTabs [data-tab="style"]');
        const deviceTabBtn = document.querySelector('#mainTabs [data-tab="device"]');
        const tplBeforeDevice = window.QF_BorderParams.current();
        const placedBeforeDevice = window.qfMockPlaced.length;
        deviceTabBtn.click();
        await wait(200);
        const deviceTabVisible = document.getElementById('styleView').hidden === true
            && document.getElementById('deviceView').hidden === false;
        const deviceCount = document.querySelectorAll('#deviceList [data-device]').length;
        const deviceThumbCount = document.querySelectorAll('#deviceList .device-thumb img').length;
        const deviceThumbsOk = Array.from(document.querySelectorAll('#deviceList .device-thumb img'))
            .every((img) => /devices\\/thumbs\\/[^/]+\\.webp$/.test(img.getAttribute('src') || ''));
        const deviceBrandCount = document.querySelectorAll('#devicePanel [data-device-brand]').length;

        // EXIF 推荐机型：当前照片 EXIF 为 SONY ILCE-6000 → 推荐 SONY A6000 同机身两款
        const recBox = document.getElementById('deviceExifRec');
        const recVisible = !!(recBox && !recBox.hidden);
        const recIds = recBox
            ? Array.from(recBox.querySelectorAll('[data-rec-device]')).map((b) => b.dataset.recDevice)
            : [];
        const recTitle = recBox ? ((recBox.querySelector('.der-title') || {}).textContent || '') : '';
        const recExif = recBox ? ((recBox.querySelector('.der-exif') || {}).textContent || '') : '';
        const recBadge = document.querySelector('#deviceList [data-device="sony-a6000-silver"] .device-rec');
        const recBadgeOn = !!(recBadge && !recBadge.hidden);
        const recFirst = recBox ? recBox.querySelector('[data-rec-device]') : null;
        if (recFirst) recFirst.click();
        const recClickId = (dp.current() && dp.current().device && dp.current().device.id) || '';

        // 品牌筛选 / 搜索
        document.querySelector('#devicePanel [data-device-brand="NIKON"]').click();
        const deviceNikonCount = Array.from(document.querySelectorAll('#deviceList [data-device]'))
            .filter((b) => !b.hidden).length;
        const expectNikon = devList.filter((d) => d.brand === 'NIKON').length;
        document.querySelector('#devicePanel [data-device-brand="全部"]').click();
        const devSearch = document.getElementById('deviceQuery');
        devSearch.value = 'a7s';
        devSearch.dispatchEvent(new Event('input', { bubbles: true }));
        const deviceSearchCount = Array.from(document.querySelectorAll('#deviceList [data-device]'))
            .filter((b) => !b.hidden).length;
        devSearch.value = '';
        devSearch.dispatchEvent(new Event('input', { bubbles: true }));

        // 按 EXIF 识别（当前照片 EXIF 为 SONY ILCE-6000 → SONY A6000）
        document.getElementById('btnDeviceAuto').click();
        await wait(140);
        const autoMatchedId = (dp.current() && dp.current().device && dp.current().device.id) || '';

        // 点选 SONY A7S II：默认上下拼（4:5）
        // 同时验证：点击卡片不重建网格（DOM/缩略图/滚动位置保留），预览会预加载机身素材
        const gridEl = document.getElementById('deviceList');
        gridEl.scrollTop = 120;
        const cardBefore = document.querySelector('#deviceList [data-device="sony-a7s2"]');
        const AL = window.AiLayers;
        const origPreload = AL.preloadImages;
        const preloadedSrcs = [];
        AL.preloadImages = function (layers, cb) {
            (layers || []).forEach((l) => { if (l && l.src) preloadedSrcs.push(l.src); });
            return origPreload.call(this, layers, cb);
        };
        cardBefore.click();
        await wait(260);
        AL.preloadImages = origPreload;
        const gridAfter = document.getElementById('deviceList');
        const cardAfter = document.querySelector('#deviceList [data-device="sony-a7s2"]');
        const clickKeepsDom = gridAfter === gridEl && cardAfter === cardBefore;
        const clickKeepsScroll = gridEl.scrollTop === 120;
        const preloadedBody = preloadedSrcs.indexOf('devices/sony-a7s2.webp') >= 0;
        const currentBox = document.getElementById('deviceCurrent');
        const currentVisible = !!(currentBox && !currentBox.hidden && currentBox.querySelector('#btnDeviceClear'));
        const ratioOfPreview = () => {
            const cv = document.getElementById('previewCanvas');
            return cv && cv.height ? cv.width / cv.height : 0;
        };
        const devTexts = (t) => ((t && t.layers) || []).filter((l) => l && l.type === 'text');
        const devBindText = (t, bind) => (devTexts(t).find((l) => l.bind === bind) || {}).text || '';
        const devRowText = (t, row) => (devTexts(t).find((l) => l.row === row) || {}).text || '';
        const devStack = dp.current() || {};
        const stackRatio = ratioOfPreview();
        const stackDefaultOk = !!(devStack.device && devStack.device.variant === 'stack'
            && devStack.device.stackStyle === 'split');
        const deviceParamCtls = document.querySelectorAll('#borderParams [data-bp], #textParams [data-tp]').length;
        const deviceBorderNote = document.getElementById('borderParams').textContent;
        const deviceExifAutoHidden = document.getElementById('chkExifAuto').parentElement.hidden === true;

        // 三种版式比例：经典 2:3（不印焦距）、左右拼 4:3（镜头/焦距/日期）、上下拼·左机右文 4:5
        document.querySelector('[data-device-layout="classic"]').click();
        await wait(260);
        const devClassic = dp.current() || {};
        const classicRatio = ratioOfPreview();
        const classicTexts = devTexts(devClassic);
        const classicTitle = classicTexts[0] ? classicTexts[0].text : '';
        const classicSpec = classicTexts[1] ? classicTexts[1].text : '';
        const classicDate = classicTexts[2] ? classicTexts[2].text : '';

        document.querySelector('[data-device-layout="side"]').click();
        await wait(260);
        const devSide = dp.current() || {};
        const sideRatio = ratioOfPreview();
        const sideLens = devBindText(devSide, 'exif.lens');
        const sideSpec = devBindText(devSide, 'exif.spec');
        const sideDate = devBindText(devSide, 'exif.date');
        const sideModel = devRowText(devSide, 'model');

        document.querySelector('[data-device-layout="stack"]').click();
        await wait(160);
        document.querySelector('[data-device-stack="aside"]').click();
        await wait(260);
        const devAside = dp.current() || {};
        const asideRatio = ratioOfPreview();
        const asideBrand = devRowText(devAside, 'brand');
        const asideModel = devRowText(devAside, 'model');
        const asideLens = devBindText(devAside, 'exif.lens');
        const asideSpec = devBindText(devAside, 'exif.spec');
        const asideDate = devBindText(devAside, 'exif.date');

        // 文案行：关掉日期行后图层消失，再打开恢复；纸色不因重编译丢失
        const rowsBefore = ((devAside.device || {}).rows || []).slice();
        document.querySelector('[data-device-row="date"]').click();
        await wait(220);
        const devRowsOff = dp.current() || {};
        const rowsOff = ((devRowsOff.device || {}).rows || []).slice();
        const dateRowGone = !devTexts(devRowsOff).some((l) => l.row === 'date');
        document.querySelector('[data-device-row="date"]').click();
        await wait(240);
        const devRowsOn = dp.current() || {};
        const dateRowBack = devBindText(devRowsOn, 'exif.date');
        const rowsBack = ((devRowsOn.device || {}).rows || []).slice();

        // 背景模糊开关 / 强度 / 纸色 / 取景
        const devSchema = window.QfsDeviceSchema;
        const blurDefault = devSchema.deviceBgBlurOf(devRowsOn);
        document.getElementById('btnDeviceBgOn').click();
        const devBgOff = (dp.current() || {}).deviceBgOn === false;
        document.getElementById('btnDeviceBgOn').click();
        const devBgOn = (dp.current() || {}).deviceBgOn === true;
        const blurSlider = document.getElementById('deviceBgBlur');
        blurSlider.value = '40';
        blurSlider.dispatchEvent(new Event('input', { bubbles: true }));
        const blurAfter = devSchema.deviceBgBlurOf(dp.current() || {});
        const paperEl = document.getElementById('devicePaper');
        paperEl.value = '#223344';
        paperEl.dispatchEvent(new Event('change', { bubbles: true }));
        const paperTpl = dp.current() || {};
        const paperFill = paperTpl.canvasColor || '';
        const paperMode = (paperTpl.canvasBg && paperTpl.canvasBg.mode) || '';
        const paperBgOff = paperTpl.deviceBgOn === false;
        const zoomEl = document.getElementById('deviceZoom');
        zoomEl.value = '150';
        zoomEl.dispatchEvent(new Event('input', { bubbles: true }));
        const photoZoom = (((dp.current() || {}).layers || []).find((l) => l && l.type === 'photo'
            && String(l.role || '').toLowerCase() !== 'bg') || {}).zoom;
        // 两侧照片旋转：转一圈回到 0°
        const spinBtn0 = document.querySelector('[data-device-spin="0"]');
        const spinAvailable = !!spinBtn0;
        const spinSeq = [];
        for (let i = 0; i < 4; i++) {
            const sb = document.querySelector('[data-device-spin="0"]');
            if (!sb) break;
            sb.click();
            spinSeq.push(((((dp.current() || {}).layers || []).find((l) => l && l.type === 'photo'
                && String(l.role || '').toLowerCase() !== 'bg') || {}).photoRot) || 0);
        }
        // 机身旋转：顺时针转一圈回到 0°，屏幕槽跟着转并复原；增删文案行后旋转保留
        const devLayers = (t) => (t && (t.layers || t.aiLayers)) || [];
        const devBody = (t) => devLayers(t).find((l) => l && l.type === 'image' && l.src) || {};
        const devScreen = (t) => devLayers(t).find((l) => l && l.type === 'photo'
            && String(l.role || '').toLowerCase() !== 'bg') || {};
        const bodyStart = devScreen(dp.current() || {});
        const bodyStartSlot = ['x', 'y', 'w', 'h'].map((k) => Number(bodyStart[k]));
        const bodyAvailable = !!document.querySelector('[data-device-body-spin="1"]');
        const bodySeq = [];
        let bodyFirst = null;
        for (let i = 0; i < 4; i++) {
            const bb = document.querySelector('[data-device-body-spin="1"]');
            if (!bb) break;
            bb.click();
            const t = dp.current() || {};
            const b = devBody(t), s = devScreen(t);
            bodySeq.push(Math.round((((Number(b.rotate) || 0) % 360) + 360) % 360));
            if (i === 0) {
                bodyFirst = {
                    slotChanged: Number(s.w) !== bodyStartSlot[2] || Number(s.h) !== bodyStartSlot[3],
                    photoRot: Number(s.photoRot) || 0,
                    label: (document.getElementById('deviceBodyVal') || {}).textContent
                };
            }
        }
        const bodyEnd = devScreen(dp.current() || {});
        const bodyRestored = ['x', 'y', 'w', 'h'].every((k, i) =>
            Math.abs(Number(bodyEnd[k]) - bodyStartSlot[i]) < 0.001);
        // 转 90° 后增删文案行（重编译）：机身角度与屏幕照片角度都应保留
        document.querySelector('[data-device-body-spin="1"]').click();
        document.querySelector('[data-device-row="date"]').click();
        const bodyCarryTpl = dp.current() || {};
        const bodyCarryOk = Math.round((((Number(devBody(bodyCarryTpl).rotate) || 0) % 360) + 360) % 360) === 90
            && Math.round(Number(devScreen(bodyCarryTpl).photoRot) || 0) === 90
            && (document.getElementById('deviceBodyVal') || {}).textContent === '90°';
        document.querySelector('[data-device-row="date"]').click();
        for (let i = 0; i < 3; i++) document.querySelector('[data-device-body-spin="1"]').click();
        const bodyClearTpl = dp.current() || {};
        const bodyClearOk = !Number(devBody(bodyClearTpl).rotate)
            && !Number(devScreen(bodyClearTpl).photoRot)
            && (document.getElementById('deviceBodyVal') || {}).textContent === '0°';
        const paperAfterRecompile = (() => {
            document.querySelector('[data-device-layout="stack"]').click();
            return dp.current();
        })();
        await wait(60);
        const paperKept = paperAfterRecompile.canvasColor || '';
        document.querySelector('[data-device-stack="aside"]').click();
        await wait(160);

        // 手改 EXIF 参数/型号会写进机型卡图层，清空型号恢复机型库默认抬头
        const apInput = document.querySelector('[data-exif="aperture"]');
        apInput.value = 'f/2.8';
        apInput.dispatchEvent(new Event('input', { bubbles: true }));
        const specManualAperture = devBindText(dp.current() || {}, 'exif.spec');
        const modelInput = document.querySelector('[data-exif="model"]');
        modelInput.value = 'A7S III TEST';
        modelInput.dispatchEvent(new Event('input', { bubbles: true }));
        const modelManual = devRowText(dp.current() || {}, 'model');
        modelInput.value = '';
        modelInput.dispatchEvent(new Event('input', { bubbles: true }));
        const modelRestored = devRowText(dp.current() || {}, 'model');
        apInput.value = 'f/5.6';
        apInput.dispatchEvent(new Event('input', { bubbles: true }));
        const specRestored = devBindText(dp.current() || {}, 'exif.spec');

        // 套用写回：用的是机型卡片模板
        document.getElementById('btnBorder').click();
        for (let i = 0; i < 120 && window.QF_PS_POC.isBusy(); i++) await wait(50);
        await wait(200);
        const devPlaced = window.qfMockPlaced.slice(placedBeforeDevice);
        const devAppliedTpl = window.QF_PS_POC.lastTemplate() || {};
        const devStatus = document.getElementById('status').textContent;

        // 取消机型：实时模板回到进入机型页之前的风格
        document.getElementById('btnDeviceClear').click();
        await wait(220);
        const clearedCurrentNull = dp.current() === null;
        const clearedLiveStyle = !!(window.QF_BorderParams.current()
            && !window.QF_BorderParams.current().device
            && window.QF_BorderParams.current() === tplBeforeDevice);
        const borderControlsBack = document.querySelectorAll('#borderParams [data-bp]').length;

        // 再选一张机型 → 切回风格页还原风格模板 → 切回机型页保留的机型卡重新接回
        document.querySelector('#deviceList [data-device="sony-a7s2"]').click();
        await wait(140);
        const reapplyId = (dp.current() && dp.current().device && dp.current().device.id) || '';
        styleTabBtn.click();
        await wait(200);
        const tabBackStyleVisible = document.getElementById('styleView').hidden === false
            && document.getElementById('deviceView').hidden === true;
        const liveBackToStyle = !!(window.QF_PS_POC.lastTemplate()
            && !window.QF_PS_POC.lastTemplate().device
            && window.QF_BorderParams.current() === tplBeforeDevice);
        deviceTabBtn.click();
        await wait(260);
        const liveDeviceAgain = (window.QF_PS_POC.lastTemplate() || {});
        const deviceAgainOk = !!(liveDeviceAgain.device && liveDeviceAgain.device.id === 'sony-a7s2');
        styleTabBtn.click();
        await wait(160);
        const liveStyleFinal = !!(window.QF_PS_POC.lastTemplate()
            && !window.QF_PS_POC.lastTemplate().device);

        // 打赏：入口开弹层、两张收款码真实加载、点开放大、Esc 分层关闭、外链走系统浏览器
        const donateSheet = document.getElementById('donatePanel');
        const donateZoom = document.getElementById('donateZoom');
        const donateBtn = document.getElementById('btnDonate');
        const donateInitHidden = donateSheet.hidden === true && donateZoom.hidden === true;
        donateBtn.click();
        await wait(200);
        const donateOpened = donateSheet.hidden === false && donateZoom.hidden === true;
        const qrImgs = Array.from(donateSheet.querySelectorAll('.donate-qr img'));
        const qrLoaded = qrImgs.length === 2 && qrImgs.every((im) => im.complete && im.naturalWidth > 0);
        const donateText = donateSheet.textContent;
        donateSheet.querySelector('[data-donate-zoom="wechat"]').click();
        const zoomOpened = donateZoom.hidden === false
            && /wechat\.png/.test(document.getElementById('donateZoomImg').src || '');
        const zoomCap = document.getElementById('donateZoomCap').textContent;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const zoomClosedFirst = donateZoom.hidden === true && donateSheet.hidden === false;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const donateClosedByEsc = donateSheet.hidden === true;
        donateBtn.click();
        await wait(30);
        donateSheet.querySelector('[data-donate-ext]').click();
        const openedExternal = (window.qfOpened || []).slice();
        document.getElementById('donateClose').click();
        const donateClosedByBtn = donateSheet.hidden === true;

        return {
            cachedLog, statusText, filteredWall, strokeAfterReset, rememberedStroke, hasSavedEdit,
            initialColor, initialMode, selfTestResult, selfTestLight, restoreStatus,
            cancelLabel, cancelStatus, reloadStatus, dupLog, dupUnchecked, switchedStatus,
            profileBefore, importedColor, importedEdit, exportedJson,
            afterResetColor, afterResetEdits, afterResetSignature, batchStatus, batchFiles,
            badgeText, recentCount, smallOn, smallOff, uiSmall, uiClosed, integration, integrationStatus,
            batchExifCalls, autoModel, autoMarked, switchModel, brandAfterManual, brandAutoMarked,
            leicaIdx, guessLeica, autoPresetSaved, secondModel, secondExifText, tiffInfo,
            batchModelAfter, xmpModel, xmpAperture, failModel, failTplModel, failMsg,
            eStatus, ePlaced, versionText,
            donateInitHidden, donateOpened, qrLoaded, donateText, zoomOpened, zoomCap,
            zoomClosedFirst, donateClosedByEsc, openedExternal, donateClosedByBtn,
            stripDefaultOff, capsNoStrip, stripOff54, stripDecor54, stripOff66, stripForced, stripBackOff, cmpHidden, cmpShown,
            stripField54, stripField66, stripFieldPlain, stripByField,
            selEffective: selGot.effective, selLoaded, selExports,
            fbEffective: fbGot.effective, fbExports,
            migEntry, migV1, migSchema,
            appliedStroke, appliedSign, appliedModel, appliedRatio, canvasAtApply, heavyRenderCount, applyRenderCount,
            presets: presets.length, wallCount, thumbImgs,
            hasRender: typeof window.__render === 'function',
            bpCount, bpTotal, strokeWidth, blurCount, blurOn, tpCount, lineText, signCtls, hasAvatarBtn, defaultSignature,
            signHiddenOnPlain, blurHiddenOnPlain, signText, paramFontSize, paramModel, exifText, profileAuto, srgbAuto,
            glassSlider: !!glassSlider, glassDate: !!glassDate, glassSize, signHiddenOnGlass,
            brandSize, appleModelScale, xmTracking,
            exifBrand,
            previewW: document.getElementById('previewCanvas').width,
            hasLive: typeof window.QF_PS_POC.renderPreviewLive === 'function',
            hasEmbedApi: typeof window.QF_IccEmbed === 'object' && typeof window.QF_IccEmbed.embed === 'function',
            iccLen: (window.QF_ICC_ADOBERGB || '').length,
            prepared: window.qfMockPrepared,
            exportCalls: window.qfMockExports,
            mockKey,
            logText, placed: window.qfMockPlaced,
            outputs: window.qfMockPlaced.map((p) => {
                const b64 = window.qfMockFiles[p.path] || '';
                const head = (() => { try { return atob(b64).slice(0, 60); } catch (e) { return ''; } })();
                let hasIcc = false;
                try {
                    const bin = atob(b64);
                    for (let i = 0; i < bin.length - 12; i++) {
                        if (bin.charCodeAt(i) === 0xE2 && bin.substr(i + 3, 11) === 'ICC_PROFILE') {
                            hasIcc = true; break;
                        }
                    }
                } catch (e) { /* 忽略 */ }
                return { len: b64.length, jpeg: /^\\/9j\\//.test(b64), hasIcc, head: head.replace(/[^\x20-\x7e]/g, '.') };
            }),
            canvas: document.getElementById('renderCanvas').width + 'x' + document.getElementById('renderCanvas').height,
            // 机型卡片
            deviceCount, deviceThumbCount, deviceThumbsOk, deviceBrandCount, deviceTabVisible,
            deviceNikonCount, expectNikon, deviceSearchCount, autoMatchedId,
            recVisible, recIds, recTitle, recExif, recBadgeOn, recClickId,
            clickKeepsDom, clickKeepsScroll, preloadedBody, currentVisible,
            stackRatio, stackDefaultOk, deviceParamCtls, deviceBorderNote, deviceExifAutoHidden,
            classicRatio, classicTitle, classicSpec, classicDate,
            sideRatio, sideLens, sideSpec, sideDate, sideModel,
            asideRatio, asideBrand, asideModel, asideLens, asideSpec, asideDate,
            rowsBefore, rowsOff, dateRowGone, dateRowBack, rowsBack,
            blurDefault, devBgOff, devBgOn, blurAfter, paperFill, paperMode, paperBgOff, photoZoom,
            spinAvailable, spinSeq, bodyAvailable, bodySeq, bodyFirst, bodyRestored,
            bodyCarryOk, bodyClearOk, paperKept,
            specManualAperture, modelManual, modelRestored, specRestored,
            devPlaced, devStatus,
            devAppliedId: (devAppliedTpl.device && devAppliedTpl.device.id) || '',
            devAppliedTag: devAppliedTpl.templateTag || '',
            clearedCurrentNull, clearedLiveStyle, borderControlsBack,
            reapplyId, tabBackStyleVisible, liveBackToStyle, deviceAgainOk, liveStyleFinal
        };
    })()`);

    console.log(JSON.stringify(r, null, 2));
    check(r.initialColor === 'srgb', '默认输出色域为 sRGB', r.initialColor);
    check(/^OK:/.test(r.selfTestResult) && /ok/.test(r.selfTestLight), 'PS 自检可用且指示灯变绿',
        JSON.stringify({ result: r.selfTestResult, light: r.selfTestLight }));
    check(r.restoreStatus === 'OK:已恢复原图层', '可恢复被隐藏的原图层', r.restoreStatus);
    check(r.presets >= 91 && r.hasRender, '引擎与预设已加载', JSON.stringify({ presets: r.presets, hasRender: r.hasRender }));
    check(r.wallCount === r.presets && r.thumbImgs === 0, '风格列表为纯文字按钮', JSON.stringify({ buttons: r.wallCount, presets: r.presets, images: r.thumbImgs }));
    check(r.filteredWall >= 2, '风格搜索可过滤', String(r.filteredWall));
    check(r.bpCount >= 15 && r.strokeWidth === 40, '边框参数面板可改模板', JSON.stringify({ bpCount: r.bpCount, strokeWidth: r.strokeWidth }));
    check(r.blurCount > 0 && r.blurOn === 1, '背景模糊参数可开启', JSON.stringify({ blurCount: r.blurCount, blurOn: r.blurOn }));
    check(r.signHiddenOnPlain && r.blurHiddenOnPlain, '不支持的风格隐藏签名/模糊控件',
        JSON.stringify({ signHidden: r.signHiddenOnPlain, blurHidden: r.blurHiddenOnPlain }));
    check(r.glassSlider && r.glassDate && r.glassSize === 1.5 && r.signHiddenOnGlass,
        '液态玻璃有玻璃条大小/日期开关且无签名控件',
        JSON.stringify({ slider: r.glassSlider, date: r.glassDate, size: r.glassSize, signHidden: r.signHiddenOnGlass }));
    check(r.brandSize === 1.5 && r.appleModelScale === 1.2 && r.xmTracking === 0.2,
        '其它风格的专属字段可改且按引擎口径写回',
        JSON.stringify({ brand: r.brandSize, apple: r.appleModelScale, xm: r.xmTracking }));
    check(r.tpCount > 0 && r.lineText === '编辑后的文字', '预设文字可编辑', JSON.stringify({ tpCount: r.tpCount, lineText: r.lineText }));
    check(!!r.defaultSignature, '空签名预设自动补默认签名', String(r.defaultSignature));
    check(r.signCtls >= 7 && r.hasAvatarBtn && r.signText === '个性签名测试', '个性签名（含头像）可编辑',
        JSON.stringify({ signCtls: r.signCtls, hasAvatarBtn: r.hasAvatarBtn, signText: r.signText }));
    check(r.paramFontSize === 88 && r.paramModel === 'CUSTOMMODEL', '参数字号与相机型号可调', JSON.stringify({ paramFontSize: r.paramFontSize, paramModel: r.paramModel }));
    check(['ILCE-6000', '35mm', 'f/5.6', '1/125s', 'ISO100']
        .every((s) => r.exifText.indexOf(s) >= 0), '自动识别 EXIF 拍摄参数', r.exifText);
    check(r.profileAuto === 'srgb', '默认不被文档 ICC 覆盖为广色域', r.profileAuto);
    check(r.srgbAuto === 'srgb', '开启跟随后手动选 sRGB 生效', r.srgbAuto);
    check(r.initialMode === 'preset', '画布策略默认按预设调整', r.initialMode);
    check(r.reloadStatus === '已重新读取文档', '可手动强制刷新源图缓存', r.reloadStatus);
    check(r.exifBrand === 'CANON', '相机参数可手动修改并写回模板', String(r.exifBrand));
    check(r.hasLive && r.previewW > 0, '实时预览画布已渲染', JSON.stringify({ hasLive: r.hasLive, previewW: r.previewW }));
    check(/放回文档：OK/.test(r.logText), '边框渲染并写回图层', r.logText.split('\n').slice(-2).join(' / '));
    check(r.placed.length >= 1 && r.placed[0].name.indexOf('清框影边框') === 0,
        '写回带预设名的边框图层', JSON.stringify(r.placed.map((p) => p.name)));
    check(/缓存/.test(r.cachedLog), '重复套用命中源图缓存', r.cachedLog.split('\n')[0]);
    check(/已放回文档/.test(r.statusText), '状态栏显示写回结果', r.statusText);
    check(r.appliedStroke === 40 && r.appliedSign === '个性签名测试' && r.appliedModel === 'CUSTOMMODEL',
        '套用时使用面板当前编辑值', JSON.stringify({ stroke: r.appliedStroke, sign: r.appliedSign, model: r.appliedModel }));
    check(r.heavyRenderCount === 1, '液态玻璃连续调参只渲染一次', String(r.heavyRenderCount));
    check(r.applyRenderCount === 1, '套用只跑一次引擎（预览复用成品）', String(r.applyRenderCount));
    check(r.appliedRatio === 'original', '边框画布比例按预设，不扩成文档比例', String(r.appliedRatio));
    check(r.rememberedStroke === '40', '切走再切回还原该预设的参数', r.rememberedStroke);
    check(r.strokeAfterReset === '0' && !r.hasSavedEdit, '重置会清除该预设的记忆',
        JSON.stringify({ stroke: r.strokeAfterReset, saved: r.hasSavedEdit }));
    check(r.placed.every((p) => p.hide === 'true'), '隐藏原图层参数已传给 PS', JSON.stringify(r.placed.map((p) => p.hide)));
    check(r.placed.every((p) => p.smart === 'true'), '智能对象参数已传给 PS', JSON.stringify(r.placed.map((p) => p.smart)));
    check(r.placed.slice(0, 3).every((p) => p.docId === '1' && p.layerId === '1' && p.key === r.mockKey),
        '写回携带文档/图层身份校验参数',
        JSON.stringify(r.placed.slice(0, 3).map((p) => ({ docId: p.docId, layerId: p.layerId, key: p.key }))));
    check(r.exportCalls.some((x) => x.maxEdge === 1600) && r.exportCalls.some((x) => x.maxEdge === 0),
        '预览用原生代理、套用才导全尺寸',
        JSON.stringify(r.exportCalls.map((x) => x.maxEdge)));
    check(r.prepared.length > 0 && r.prepared.some((x) => x.profile === 'Adobe RGB (1998)')
        && r.prepared.every((x) => /Adobe RGB|Display P3|sRGB/.test(x.profile)),
        '色彩标记/转换交给 PS 原生',
        JSON.stringify(r.prepared.map((x) => x.profile)));
    check(r.cancelLabel === '取消当前操作' && r.cancelStatus === '已取消，未写回文档',
        '处理中可取消写回', JSON.stringify({ label: r.cancelLabel, status: r.cancelStatus }));
    check(r.placed[0].canvasFit === 'true' && r.placed[0].out === r.canvasAtApply,
        '画布按预设尺寸调整，成品不缩放不裁切',
        JSON.stringify({ out: r.placed[0].out, canvas: r.canvasAtApply, fit: r.placed[0].canvasFit }));
    check(r.outputs.every((f) => f.len > 10000 && f.jpeg), '写回为 JPEG（色彩标记由 PS 原生处理）', JSON.stringify(r.outputs));
    check(/已复制文档，在副本上套用/.test(r.dupLog) && r.dupUnchecked,
        '勾选后只在副本上套用一次，随后自动取消勾选', JSON.stringify({ log: r.dupLog.slice(0, 80), unchecked: r.dupUnchecked }));
    check(/文档已切换/.test(r.switchedStatus), '渲染期间切换文档会拒绝写回', r.switchedStatus);
    check(r.profileBefore.app === 'qingframe-ps' && JSON.parse(r.exportedJson).schema === 1,
        '设置可导出为带版本号的 JSON',
        JSON.stringify({ app: r.profileBefore.app, schema: JSON.parse(r.exportedJson).schema, len: r.exportedJson.length }));
    check(r.importedColor === 'p3' && r.importedEdit && r.importedEdit.stroke === 99,
        '设置可导入并覆盖色域/预设编辑', JSON.stringify({ color: r.importedColor, edit: r.importedEdit }));
    check(r.afterResetColor === 'srgb' && r.afterResetEdits === 0 && !r.afterResetSignature,
        '恢复所有默认设置会清空插件数据',
        JSON.stringify({ color: r.afterResetColor, edits: r.afterResetEdits, signature: r.afterResetSignature }));
    check(/\[计时\]/.test(r.logText.slice(-400)) || /\[计时\]/.test(r.cachedLog),
        '套用日志包含阶段计时', r.logText.split('\n').filter((l) => /\[计时\]/.test(l)).slice(-2).join(' / '));
    check(/批量完成 2\/2/.test(r.batchStatus) && r.batchFiles.length === 2,
        '批量导出逐张保存成品文件',
        JSON.stringify({ status: r.batchStatus, files: r.batchFiles }));
    check(/800×1000/.test(r.badgeText), '顶部显示文档尺寸/色域/缓存状态', r.badgeText);
    check(r.recentCount > 0, '最近使用风格按钮已生成', String(r.recentCount));
    check(r.smallOn && r.smallOff && r.uiSmall === true && r.uiClosed,
        '预览高度与分组折叠状态可记忆',
        JSON.stringify({ smallOn: r.smallOn, smallOff: r.smallOff, uiSmall: r.uiSmall, uiClosed: r.uiClosed }));
    check(r.integration.ok && /完整自检通过/.test(r.integrationStatus),
        '完整自检走通导出→写回→撤销→关闭',
        JSON.stringify(r.integration));
    check(r.batchExifCalls >= 2, '批量导出逐张重新识别 EXIF', String(r.batchExifCalls));
    check(r.autoModel === 'ILCE-6000' && r.autoMarked.indexOf('model') >= 0 && r.switchModel === 'ILCE-6000',
        '切预设时立刻回填自动 EXIF，且自动字段不写进预设记忆',
        JSON.stringify({ auto: r.autoModel, marked: r.autoMarked, afterSwitch: r.switchModel }));
    check(r.brandAfterManual === 'CANON' && !r.brandAutoMarked,
        '手改 EXIF 字段优先且会被记为编辑',
        JSON.stringify({ brand: r.brandAfterManual, autoMarked: r.brandAutoMarked }));
    check(r.leicaIdx >= 0 && r.guessLeica === r.leicaIdx,
        '按 EXIF 品牌/机型推荐对应风格',
        JSON.stringify({ guess: r.guessLeica, leica: r.leicaIdx }));
    check(r.autoPresetSaved === true, '自动按 EXIF 选风格开关可持久化', String(r.autoPresetSaved));
    check(r.secondModel === 'EOS R5' && /EOS R5/.test(r.secondExifText || ''),
        '换照片后成品用新照片的 EXIF（旧型号不残留）',
        JSON.stringify({ model: r.secondModel, exif: r.secondExifText }));
    check(r.tiffInfo && r.tiffInfo.make === 'SONY' && r.tiffInfo.model === 'M11',
        'TIFF 容器（相机原图）也能读到品牌/型号', JSON.stringify(r.tiffInfo));
    check(r.batchModelAfter === 'ILCE-6000',
        '批量导出结束后面板回到最初文档的 EXIF',
        JSON.stringify({ model: r.batchModelAfter }));
    check(r.xmpModel === 'M11' && r.xmpAperture === 'f/2',
        'PSD/PSB 走 XMP 兜底读到相机参数',
        JSON.stringify({ model: r.xmpModel, aperture: r.xmpAperture }));
    check(r.failModel === '' && r.failTplModel === '' && /识别失败/.test(r.failMsg),
        '换到读不出 EXIF 的照片时清空旧参数，不残留上一张机型',
        JSON.stringify({ model: r.failModel, tpl: r.failTplModel, msg: (r.failMsg || '').slice(0, 40) }));
    check(/失败/.test(r.eStatus || '') && /ReferenceError/.test(r.eStatus || '') && r.ePlaced === 0,
        '宿主返回 E: 前缀时按失败处理并保留真实原因',
        JSON.stringify({ status: (r.eStatus || '').slice(0, 60), placed: r.ePlaced }));
    check(/^v\d+\.\d+\.\d+$/.test(r.versionText), '面板显示版本号', r.versionText);
    check(r.donateInitHidden && r.donateOpened && r.donateClosedByEsc && r.donateClosedByBtn,
        '打赏弹层可打开、Esc 关闭、按钮关闭',
        JSON.stringify({ initHidden: r.donateInitHidden, opened: r.donateOpened, esc: r.donateClosedByEsc, btn: r.donateClosedByBtn }));
    check(r.qrLoaded, '两张收款码（微信/支付宝）资源加载成功', JSON.stringify({ loaded: r.qrLoaded }));
    check(/Thintime/.test(r.donateText) && /微信扫一扫/.test(r.donateText) && /支付宝扫一扫/.test(r.donateText)
        && /不解锁功能/.test(r.donateText),
        '打赏文案与桌面端一致（作者/双码/不分版本）', (r.donateText || '').replace(/\s+/g, ' ').slice(0, 60));
    check(r.zoomOpened && /微信支付/.test(r.zoomCap || '') && r.zoomClosedFirst,
        '点收款码放大，Esc 先关放大层再关弹层',
        JSON.stringify({ zoom: r.zoomOpened, cap: r.zoomCap, layerFirst: r.zoomClosedFirst }));
    check(JSON.stringify(r.openedExternal) === JSON.stringify(['https://github.com/lumos-1s/Qing-Frame-Shadow']),
        '项目主页交给系统浏览器打开', JSON.stringify(r.openedExternal));
    check(r.capsNoStrip && r.stripOff54 && r.stripDecor54 === 0 && r.stripOff66,
        '浮影/画框分层类预设默认不写参数条',
        JSON.stringify({ caps: r.capsNoStrip, float: r.stripOff54, floatDecor: r.stripDecor54, layered: r.stripOff66 }));
    check(r.stripForced === 1 && r.stripBackOff,
        '手动勾选可强制加参数条，切回普通预设恢复默认关',
        JSON.stringify({ forced: r.stripForced, backOff: r.stripBackOff }));
    check(JSON.stringify(r.cmpHidden) === '["0"]' && JSON.stringify(r.cmpShown) === '["0","1"]',
        '按住「对比」隐藏边框组、松开恢复（不复制图层）',
        JSON.stringify({ hidden: r.cmpHidden, shown: r.cmpShown }));
    check(r.stripDefaultOff === true, '「写入参数条」默认关闭', String(r.stripDefaultOff));
    check(r.stripField54 === true && r.stripField66 === true && r.stripFieldPlain === false
        && JSON.stringify(r.stripByField) === '[true,true,false]',
        '参数条默认值读预设 JSON 字段（名字前缀仅作兜底）',
        JSON.stringify({ field: [r.stripField54, r.stripField66, r.stripFieldPlain], viaField: r.stripByField }));
    check(r.selEffective === 'layer' && r.selLoaded && r.selLoaded.srcW === 800
        && r.selLoaded.srcH === 1000 && r.selExports.some((e) => e.selection === true),
        '来源选「选中图层」时按选中层尺寸导出',
        JSON.stringify({ effective: r.selEffective, loaded: r.selLoaded, exports: r.selExports }));
    check(r.fbEffective === 'doc' && r.fbExports.some((e) => !e.selection),
        '没有选中图层时回退整份文档', JSON.stringify({ effective: r.fbEffective, exports: r.fbExports }));
    check(r.migEntry.stroke === 99 && r.migEntry.__qfDocW === undefined
        && r.migEntry.templateName === undefined && r.migEntry.canvasRatio === undefined
        && r.migEntry.userSignature === undefined && r.migV1 === null && r.migSchema === '1',
        '设置迁移把 v1 快照压成差异，写成功才删旧键',
        JSON.stringify({ entry: r.migEntry, v1: r.migV1, schema: r.migSchema }));
    // 机型卡片（与桌面同一份机型库 + 版式编译器）
    check(r.deviceCount >= 44 && r.deviceCount === r.deviceThumbCount && r.deviceThumbsOk
        && r.deviceTabVisible && r.deviceBrandCount >= 8,
        '机型页签展示完整机型库与 WebP 缩略图',
        JSON.stringify({ cards: r.deviceCount, thumbs: r.deviceThumbCount, ok: r.deviceThumbsOk,
            brands: r.deviceBrandCount, visible: r.deviceTabVisible }));
    check(r.deviceNikonCount === r.expectNikon && r.deviceNikonCount > 0 && r.deviceSearchCount >= 1,
        '机型品牌筛选与搜索可用',
        JSON.stringify({ nikon: r.deviceNikonCount, expect: r.expectNikon, search: r.deviceSearchCount }));
    check(r.autoMatchedId === 'sony-a6000-silver', '按 EXIF 识别机型卡片', String(r.autoMatchedId));
    check(r.recVisible && r.recTitle === '根据 EXIF 推荐' && /ILCE-6000/.test(r.recExif)
        && r.recIds.length >= 2 && r.recIds.indexOf('sony-a6000-silver') >= 0
        && r.recBadgeOn && r.recClickId === r.recIds[0],
        'EXIF 推荐机型条与卡片「推荐」角标（同机身多配色一起列出，可点击套用）',
        JSON.stringify({ visible: r.recVisible, title: r.recTitle, exif: r.recExif, ids: r.recIds,
            badge: r.recBadgeOn, clicked: r.recClickId }));
    check(r.clickKeepsDom && r.clickKeepsScroll && r.preloadedBody && r.currentVisible,
        '点选机型不重建网格/缩略图且保留滚动位置，预览先等机身素材就绪',
        JSON.stringify({ dom: r.clickKeepsDom, scroll: r.clickKeepsScroll,
            preload: r.preloadedBody, current: r.currentVisible }));
    check(r.stackDefaultOk && Math.abs(r.stackRatio - 0.8) < 0.02,
        '机型默认上下拼 4:5 并渲染预览', JSON.stringify({ ok: r.stackDefaultOk, ratio: r.stackRatio }));
    check(r.deviceParamCtls === 0 && /机型卡/.test(r.deviceBorderNote) && r.deviceExifAutoHidden,
        '机型卡收起无效的边框/文字/参数条控件',
        JSON.stringify({ ctls: r.deviceParamCtls, hidden: r.deviceExifAutoHidden, note: (r.deviceBorderNote || '').slice(0, 20) }));
    check(Math.abs(r.classicRatio - 2 / 3) < 0.02 && r.classicTitle === 'SONY A7S II'
        && r.classicSpec === 'f/5.6 · 1/125s · ISO100' && r.classicDate === '2025.03 · 杭州',
        '经典版 2:3，参数/日期按 EXIF 回填且不印焦距',
        JSON.stringify({ ratio: r.classicRatio, title: r.classicTitle, spec: r.classicSpec, date: r.classicDate }));
    check(Math.abs(r.sideRatio - 4 / 3) < 0.02 && r.sideModel === 'A7S II'
        && r.sideLens === 'FE 35mm F1.8' && r.sideSpec === '35mm · f/5.6 · 1/125s · ISO100'
        && r.sideDate === '2025.03 · 杭州',
        '左右拼 4:3，镜头/焦距/日期全部回填',
        JSON.stringify({ ratio: r.sideRatio, model: r.sideModel, lens: r.sideLens, spec: r.sideSpec, date: r.sideDate }));
    check(Math.abs(r.asideRatio - 0.8) < 0.02 && r.asideBrand === 'SONY' && r.asideModel === 'A7S II'
        && r.asideLens === 'FE 35mm F1.8' && r.asideSpec === '35mm · f/5.6 · 1/125s · ISO100'
        && r.asideDate === '2025.03 · 杭州',
        '上下拼·左机右文 4:5，品牌/型号/镜头/参数/日期齐全',
        JSON.stringify({ ratio: r.asideRatio, brand: r.asideBrand, model: r.asideModel, lens: r.asideLens,
            spec: r.asideSpec, date: r.asideDate }));
    check(r.rowsBefore.length === 5 && r.rowsOff.indexOf('date') < 0 && r.dateRowGone
        && r.rowsBack.length === 5 && r.dateRowBack === '2025.03 · 杭州',
        '文案行可开关并保留其余行',
        JSON.stringify({ before: r.rowsBefore.length, off: r.rowsOff, gone: r.dateRowGone,
            back: r.rowsBack.length, date: r.dateRowBack }));
    check(r.blurDefault === 100 && r.devBgOff && r.devBgOn && r.blurAfter === 40
        && r.paperFill === '#223344' && r.paperMode === 'solid' && r.paperBgOff
        && r.photoZoom === 1.5 && r.paperKept === '#223344',
        '背景模糊/强度、纸色与取景可调，换版式纸色不丢',
        JSON.stringify({ blur: [r.blurDefault, r.blurAfter], bg: [r.devBgOff, r.devBgOn],
            paper: r.paperFill, mode: r.paperMode, bgOff: r.paperBgOff,
            kept: r.paperKept, zoom: r.photoZoom }));
    check(r.spinAvailable && JSON.stringify(r.spinSeq) === '[90,180,270,0]',
        '两侧照片可旋转并循环回正', JSON.stringify(r.spinSeq));
    check(r.bodyAvailable && JSON.stringify(r.bodySeq) === '[90,180,270,0]'
        && r.bodyFirst && r.bodyFirst.slotChanged && r.bodyFirst.photoRot === 90
        && r.bodyFirst.label === '90°' && r.bodyRestored,
        '机身可旋转并循环回正，屏幕槽与照片随机身转',
        JSON.stringify({ seq: r.bodySeq, first: r.bodyFirst, back: r.bodyRestored }));
    check(r.bodyCarryOk && r.bodyClearOk,
        '机身旋转在文案行重编译后保留，转满一圈清回 0°',
        JSON.stringify({ carry: r.bodyCarryOk, clear: r.bodyClearOk }));
    check(r.specManualAperture === '35mm · f/2.8 · 1/125s · ISO100'
        && r.modelManual === 'A7S III TEST' && r.modelRestored === 'A7S II'
        && r.specRestored === '35mm · f/5.6 · 1/125s · ISO100',
        '手改 EXIF 参数/型号写进机型卡图层，清空型号恢复机型库默认',
        JSON.stringify({ ap: r.specManualAperture, model: [r.modelManual, r.modelRestored], back: r.specRestored }));
    check(r.devPlaced.length >= 1 && /^清框影边框 · /.test(r.devPlaced[0].name || '')
        && r.devAppliedId === 'sony-a7s2' && r.devAppliedTag === '机型',
        '机型卡片可套用写回 Photoshop',
        JSON.stringify({ placed: r.devPlaced.map((p) => p.name), id: r.devAppliedId, tag: r.devAppliedTag }));
    check(r.clearedCurrentNull && r.clearedLiveStyle && r.borderControlsBack > 0,
        '取消机型回到进入机型页前的风格模板',
        JSON.stringify({ cleared: r.clearedCurrentNull, style: r.clearedLiveStyle, ctls: r.borderControlsBack }));
    check(r.reapplyId === 'sony-a7s2' && r.tabBackStyleVisible && r.liveBackToStyle
        && r.deviceAgainOk && r.liveStyleFinal,
        '风格/机型页签切换互不污染并保留机型选择',
        JSON.stringify({ reapply: r.reapplyId, styleTab: r.tabBackStyleVisible, back: r.liveBackToStyle,
            again: r.deviceAgainOk, final: r.liveStyleFinal }));
    // 静态守卫：构建期机型素材齐全（指数与桌面机型 JSON 真源一致）
    const devicesDir = path.join(__dirname, '..', 'devices');
    const thumbsDir = path.join(devicesDir, 'thumbs');
    const thumbFiles = fs.existsSync(thumbsDir) ? fs.readdirSync(thumbsDir).filter((n) => /\.webp$/.test(n)) : [];
    const bundleSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'device-bundle.js'), 'utf8');
    const bundleCount = (bundleSrc.match(/"id":/g) || []).length;
    check(bundleCount >= 44 && thumbFiles.length === bundleCount
        && fs.statSync(path.join(__dirname, '..', 'js', 'device-bundle.js')).size < 2 * 1024 * 1024,
        '机型预编译数据与 WebP 缩略图齐全且体积受控',
        JSON.stringify({ devices: bundleCount, thumbs: thumbFiles.length,
            bundleKB: Math.round(bundleSrc.length / 1024) }));
    // 静态守卫：面板 evalScript 调用的 qf* 必须在 host.jsx 里真有定义。
    // 之前的 qfGetDocPath 被重构误删，mock 顶上了所以测试全绿、真机 EXIF 一直失败。
    const panelSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'main.js'), 'utf8');
    const hostSrc = fs.readFileSync(path.join(__dirname, '..', 'jsx', 'host.jsx'), 'utf8');
    const calledFns = Array.from(new Set(
        Array.from(panelSrc.matchAll(/evalScript\(\s*'(qf\w+)\(/g)).map((m) => m[1])
    ));
    const missingFns = calledFns.filter((fn) => !new RegExp('function\\s+' + fn + '\\s*\\(').test(hostSrc));
    check(calledFns.length >= 5 && missingFns.length === 0,
        '面板调用的宿主函数都在 host.jsx 里有定义',
        JSON.stringify({ called: calledFns.length, missing: missingFns }));

    check(errors.length === 0, '无控制台错误', errors.slice(0, 3).join(' / '));

    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
