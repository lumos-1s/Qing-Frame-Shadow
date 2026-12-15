// 年度照片墙优化回归：年份跟随、低照片数可用、实际列数、渐变色与大字样式。
// 用法: node tools/run-electron.js tools/test-year-wall.js
'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const ROOT = path.join(__dirname, '..');
const failures = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) failures.push(label + (extra ? ': ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

ipcMain.handle('list-presets', () => fs.readdirSync(path.join(ROOT, 'shared', 'presets'))
    .filter((n) => n.endsWith('.json')).map((n) => n.replace(/\.json$/, '')));
ipcMain.handle('load-preset', (_e, n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'presets', n + '.json'), 'utf8')));
for (const c of ['list-logos', 'list-textures', 'list-templates', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs',
    'save-template', 'load-template', 'delete-template', 'rename-template', 'export-template',
    'export-qfs', 'save-user', 'logout-user', 'read-exif', 'save-image-base64', 'save-images-batch',
    'check-for-updates', 'start-update-download', 'quit-and-install', 'write-export-files',
    'pick-export-location', 'open-wall-covers-dir']) {
    ipcMain.handle(c, () => (c.startsWith('open') || c.startsWith('pick') ? { canceled: true } : { ok: true }));
}

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: 1200, height: 800, show: false,
        webPreferences: { preload: path.join(ROOT, 'tools', 'preload-measure.js'), contextIsolation: true, sandbox: false }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = (x) => win.webContents.executeJavaScript(x);
    for (let i = 0; i < 80; i++) {
        if (await exec('!!(window.App && App.presets && App.presets.length && window.__flowColsOf)')) break;
        await sleep(150);
    }

    const presetCheck = await exec(`(() => {
        const A = window.App;
        const p = A.presets.find(x => x.templateName === '年度照片墙');
        return { found: !!p, min: p && p.puzzle.flowMinPhotos, auto: p && p.puzzle.flowYear.auto,
                 colsMode: p && p.puzzle.colsMode, year: p && p.puzzle.flowYear.text };
    })()`);
    check(presetCheck.found && presetCheck.min === 8, '预设最低照片数降到 8', JSON.stringify(presetCheck));
    check(presetCheck.auto === 1 && presetCheck.colsMode === 'auto', '预设默认跟随今年 + 列数自适应', JSON.stringify(presetCheck));

    const setup = await exec(`(async () => {
        const A = window.App;
        const mk = (i) => {
            const c = document.createElement('canvas'); c.width = 600; c.height = 400 + i * 10;
            const g = c.getContext('2d'); g.fillStyle = ['#d84a3a','#3a6bd9','#4ac96b'][i % 3];
            g.fillRect(0,0,c.width,c.height);
            const el = new Image(); el.width=c.width; el.height=c.height;
            return { el, name: 'p'+i+'.png', w:c.width, h:c.height, exif:{}, customSettings:null, grade:null };
        };
        A.images = Array.from({length:12}, (_,i)=>mk(i));
        const im = A.images[0];
        A.image = im; A.currentIdx = 0; A.selectedIdx=[0]; A.batchSel=[]; A.imageTemplates=new Map();
        A.updateEmptyState();
        const p = A.presets.find(x=>x.templateName==='年度照片墙');
        A.template = JSON.parse(JSON.stringify(p)); A.setTpl(im, A.template);
        A.normalizeTemplate && A.normalizeTemplate();
        A.rebuildFlowRects && A.rebuildFlowRects(A.template.puzzle);
        A.refreshPuzzleUI && A.refreshPuzzleUI();
        A.scheduleRender(true);
        await new Promise(r=>setTimeout(r,350));
        return { year: String(new Date().getFullYear()),
                 uiYear: document.getElementById('tfWallYear').value,
                 disabled: document.getElementById('tfWallYear').disabled,
                 rects: (A.template.puzzle.flowRects||[]).length,
                 hint: document.getElementById('wallHint').textContent };
    })()`);
    check(setup.uiYear === setup.year && !setup.disabled, 'UI 年份自动填当前年，输入框仍可直接编辑', JSON.stringify(setup));
    check(setup.rects === 12, '12 张（≥8）也能铺墙', String(setup.rects));
    check(/实际铺\s*\d+\s*张/.test(setup.hint) && /数字先占位/.test(setup.hint), '提示说明数字占位绕字排布与实际张数', setup.hint);

    const cols = await exec(`(() => {
        const p = { flowCols:10, canvasRatio:'16:9', flowCount:72 };
        const auto = window.__flowColsOf(p, 20);
        p.colsMode='custom';
        const custom = window.__flowColsOf(p, 20);
        const many = window.__flowColsOf({flowCols:10,canvasRatio:'16:9'}, 72);
        return { auto, custom, many };
    })()`);
    check(cols.auto === 7 && cols.custom === 10 && cols.many === 10, '实际列数自适应 / 列数优先', JSON.stringify(cols));

    const edited = await exec(`(() => {
        const A = window.App, pk = A.template.puzzle;
        // 不先取消勾选，直接手填：这才是用户真实的动作路径
        A.setWallYear('1999');
        A.setWallPos('bottom');
        A.setWallOpacity(55);
        A.setWallOutline(true);
        A.setWallColor('from','#123456');
        A.setWallColor('to','#abcdef');
        A.setWallColsMode(true);
        const y = pk.flowYear;
        return { text:y.text, auto:y.auto, pos:y.pos, opacity:y.opacity, outline:y.outline,
                 from:y.from, to:y.to, colsMode:pk.colsMode,
                 uiYear:document.getElementById('tfWallYear').value,
                 disabled:document.getElementById('tfWallYear').disabled,
                 autoChecked:document.getElementById('chkWallAuto').checked };
    })()`);
    check(edited.text === '1999' && edited.auto === 0 && !edited.disabled && !edited.autoChecked,
        '直接手填年份即自动取消跟随（不必先点勾选框）', JSON.stringify(edited));
    check(edited.pos === 'bottom' && edited.opacity === 55 && edited.outline === 1,
        '位置 / 不透明度 / 只描边写入模板', JSON.stringify(edited));
    check(edited.from === '#123456' && edited.to === '#abcdef' && edited.colsMode === 'custom',
        '渐变色与列数优先写入模板', JSON.stringify(edited));

    const restored = await exec(`(() => {
        const A = window.App;
        A.setWallAutoYear(true);
        const y = A.template.puzzle.flowYear;
        return { text:y.text, auto:y.auto, year:String(new Date().getFullYear()),
                 ui:document.getElementById('tfWallYear').value,
                 disabled:document.getElementById('tfWallYear').disabled };
    })()`);
    check(restored.text === restored.year && restored.auto === 1 && !restored.disabled,
        '重新跟随今年恢复当前年，输入框依然可直接编辑', JSON.stringify(restored));

    // 逐字输入回归：以前每次 input 都 padStart 写回 4 位并把光标扔到末尾，
    // 输「1999」会停在「0001」，清空还会变「0000」。现在草稿保留原文，满 4 位才重排，change 时补零定稿。
    const typing = await exec(`(() => {
        const A = window.App;
        A.setWallAutoYear(true);
        const el = document.getElementById('tfWallYear');
        const log = [];
        const typeChar = (ch) => {
            const s = el.selectionStart, e = el.selectionEnd;
            let nv = el.value.slice(0, s) + ch + el.value.slice(e);
            if (nv.length > 4) nv = nv.slice(0, 4);
            el.value = nv;
            const pos = Math.min(nv.length, s + 1);
            el.setSelectionRange(pos, pos);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            log.push(el.value + '|' + A.template.puzzle.flowYear.text);
        };
        el.focus(); el.select();
        for (const ch of '1999') typeChar(ch);
        const typed = { val: el.value, text: A.template.puzzle.flowYear.text, auto: A.template.puzzle.flowYear.auto,
                        sel: el.selectionStart, log };
        el.value = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        const cleared = { val: el.value, text: A.template.puzzle.flowYear.text };
        // 失焦/回车触发 change：不足 4 位补零定稿（空串回当前年），不留在 0000
        el.dispatchEvent(new Event('change', { bubbles: true }));
        const committed = { val: el.value, text: A.template.puzzle.flowYear.text, auto: A.template.puzzle.flowYear.auto };
        // 再输入不足 4 位就失焦：按补零定稿成 4 位
        el.focus(); el.select();
        el.value = '202'; el.dispatchEvent(new Event('input', { bubbles: true }));
        const three = { val: el.value, text: A.template.puzzle.flowYear.text };
        el.dispatchEvent(new Event('change', { bubbles: true }));
        const threeDone = { val: el.value, text: A.template.puzzle.flowYear.text };
        return { typed, cleared, committed, three, threeDone };
    })()`);
    check(typing.typed.val === '1999' && typing.typed.text === '1999' && typing.typed.auto === 0 && typing.typed.sel === 4,
        '年份逐字输入 1999 不被补零写回打断（光标留在末尾）', JSON.stringify(typing.typed));
    check(typing.cleared.val === '' && typing.cleared.text === '',
        '清空年份时保持空草稿，不回填 0000/今年', JSON.stringify(typing.cleared));
    check(typing.committed.val === typing.committed.text && /^\d{4}$/.test(typing.committed.text) && typing.committed.auto === 0,
        '年份失焦提交补全为四位并退出跟随', JSON.stringify(typing.committed));
    check(typing.three.val === '202' && typing.threeDone.text === '0202' && typing.threeDone.val === '0202',
        '不足四位失焦补零定稿', JSON.stringify({ three: typing.three, done: typing.threeDone }));

    // 年度数字先占位：照片块只落在数字笔画之外的空隙（含字腔/字间缝），
    // 互不重叠也不压到笔画；张数不够走粗排（字框占位），不出现黑洞也不丢张数。
    const glyphLayout = await exec(`(() => {
        const p = JSON.parse(JSON.stringify(window.App.presets.find(x => x.templateName === '年度照片墙').puzzle));
        const aspects = Array.from({ length: 72 }, (_, i) => [1.5, 0.666, 1.33, 0.75, 1.77, 0.8, 1, 1.5][i % 8]);
        const mk = (n) => aspects.slice(0, n).map(a => ({ w: a, h: 1 }));
        const area = (r) => r[2] * r[3];
        const hit = (a, b) => a[0] < b[0] + b[2] - 1e-6 && b[0] < a[0] + a[2] - 1e-6 && a[1] < b[1] + b[3] - 1e-6 && b[1] < a[1] + a[3] - 1e-6;
        const analyze = (pz, n) => {
            const ink = window.__flowYearGlyphRects(pz);
            const g = window.__flowYearGeometry(pz);
            // 缺口口径从当前字形几何现算，改字宽/字距/笔画厚度/占宽后用例不用再手抄坐标
            const topBar = ink.find(r => Math.abs(r[0] - g.x0) < 1e-6 && Math.abs(r[1] - g.y0) < 1e-6 && Math.abs(r[2] - g.dw) < 1e-6);
            const ty = topBar ? topBar[3] : g.dh * 0.2;
            const u = (g.dh - 3 * ty) / 2;
            const rightBar = ink.find(r => Math.abs(r[1] - (g.y0 + ty)) < 1e-6 && r[0] > g.x0 + 1e-6 && r[0] < g.x0 + g.dw - 1e-6);
            const tx = rightBar ? g.x0 + g.dw - rightBar[0] : 0;
            const notchX0 = g.x0, notchX1 = g.x0 + g.dw - tx;
            const notchY0 = g.y0 + ty, notchY1 = g.y0 + ty + u;
            const notchExp = (g.dw - tx) * u;
            const rects = window.__buildFlowRects(pz, mk(n));
            let overlaps = 0, inkHits = 0, bad = 0, maxAr = 0, maxCropDev = 0, sumCropDev = 0;
            for (let i = 0; i < rects.length; i++) {
                const r = rects[i];
                if (!(r[2] > 0 && r[3] > 0) || r[0] < -1e-6 || r[1] < -1e-6 || r[0] + r[2] > 1 + 1e-6 || r[1] + r[3] > 1 + 1e-6) bad++;
                maxAr = Math.max(maxAr, r[2] * (16 / 9) / r[3]);
                // 槽位与照片原始比例的对数偏差：越接近 0，照片被 cover 裁掉的部分越少
                const dev = Math.abs(Math.log(Math.max(1e-9, (r[2] * (16 / 9) / r[3]) / aspects[i])));
                maxCropDev = Math.max(maxCropDev, dev);
                sumCropDev += dev;
                for (const k of ink) if (hit(r, k)) inkHits++;
                for (let j = i + 1; j < rects.length; j++) if (hit(r, rects[j])) overlaps++;
            }
            // 数字 2 上横正下方的缺口（字框内、笔画之间）：只能被字框内的照片块铺满，
            // 不能和左侧画布边距拼成一条跨过笔画首端的长条；单张照片槽也不该被拉成细长条。
            let notchN = 0, notchCross = 0, notchA = 0, notchMaxAr = 0;
            for (const r of rects) {
                if (r[1] >= notchY0 - 1e-3 && r[1] + r[3] <= notchY1 + 1e-3) {
                    if (r[0] < notchX0 - 1e-3 && r[0] + r[2] > notchX0 + 1e-3) notchCross++;
                    if (r[0] >= notchX0 - 1e-3 && r[0] + r[2] <= notchX1 + 1e-3) {
                        notchN++; notchA += area(r);
                        notchMaxAr = Math.max(notchMaxAr, r[2] * (16 / 9) / r[3]);
                    }
                }
            }
            const sum = rects.reduce((s, r) => s + area(r), 0);
            const inkA = ink.reduce((s, r) => s + area(r), 0);
            return { n: rects.length, inkN: ink.length, overlaps, inkHits, bad, sum, free: 1 - inkA, maxAr, notchN, notchCross, notchA, notchExp, notchMaxAr, notchBox: [notchX0, notchY0, notchX1, notchY1], maxCropDev, meanCropDev: sumCropDev / Math.max(1, rects.length) };
        };
        const full = analyze(p, 72);
        const low = analyze(p, 12);
        const rotated = analyze(Object.assign({}, p, { canvasRatio: '4:5' }), 72);
        const outline = analyze(Object.assign({}, p, { flowYear: Object.assign({}, p.flowYear, { outline: 1 }) }), 12);
        return { full, low, rotated, outline };
    })()`);
    check(glyphLayout.full.n === 72 && glyphLayout.full.inkN > 0, '数字占位：72 张全部落位且字形有占位块', JSON.stringify(glyphLayout.full));
    check(glyphLayout.full.inkHits === 0 && glyphLayout.full.overlaps === 0 && glyphLayout.full.bad === 0,
        '数字占位：照片块不压笔画、互不重叠、不出画布', JSON.stringify(glyphLayout.full));
    check(glyphLayout.full.notchCross === 0 && glyphLayout.full.notchN >= 1 && Math.abs(glyphLayout.full.notchA - glyphLayout.full.notchExp) < 1e-4 && glyphLayout.full.notchMaxAr <= 2.0,
        '数字 2 上横下的缺口：照片只在字框内排满、不越出笔画首端，且槽位不被拉成细长条', JSON.stringify(glyphLayout.full));
    check(glyphLayout.full.maxAr <= 3.0,
        '数字占位：72 张时没有 6:1 这类被拉长的照片槽', JSON.stringify(glyphLayout.full));
    check(glyphLayout.full.maxCropDev < 0.15 && glyphLayout.full.meanCropDev < 0.05,
        '照片尽量完整显示：72 张混排时每张槽位比例贴近原图（最大裁切偏差<15%，平均<5%）', JSON.stringify({ maxCropDev: glyphLayout.full.maxCropDev, meanCropDev: glyphLayout.full.meanCropDev }));
    check(Math.abs(glyphLayout.full.sum - glyphLayout.full.free) < 1e-3,
        '数字占位：空隙被照片铺满，份额=1-字形面积', JSON.stringify(glyphLayout.full));
    check(glyphLayout.rotated.inkHits === 0 && glyphLayout.rotated.overlaps === 0 && Math.abs(glyphLayout.rotated.sum - glyphLayout.rotated.free) < 1e-3,
        '数字占位：换画布比例（4:5）仍贴合', JSON.stringify(glyphLayout.rotated));
    check(glyphLayout.low.n === 12 && Math.abs(glyphLayout.low.sum - 1) < 1e-3,
        '低张数（12 张）走字框粗排：不丢张数、整幅不留空', JSON.stringify(glyphLayout.low));
    check(glyphLayout.outline.n === 12, '只描边模式退回整幅铺底（不按字块挖空）', JSON.stringify(glyphLayout.outline));

    // 七段数字的 7 没有下横：竖笔必须落到字底，否则比 2/0 矮整整一笔画，
    // 手机小屏上就成了"最后一个数字显示不全"。直接测引擎里那条长度公式。
    const glyph = await exec(`(() => {
        const f = window.__flowStemLength;
        return f ? { withBar: f(true, 100, 20), noBar: f(false, 100, 20), full: 100 } : null;
    })()`);
    check(glyph && glyph.noBar === 80 && glyph.withBar === 60,
        '7 这类无下横数字的竖笔落到字底（不再矮一截）', JSON.stringify(glyph));

    // 墙入口：点「年度照片墙」卡片应关墙并自动进拼图页签。
    // 此前只把 puzzle 写进模板、不切页签，用户回到画布页看到的还是单张图，表现就是"点了没反应"。
    const wallEntry = await exec(`(async () => {
        const A = window.App;
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        // 先离开拼图页签并复原预设，模拟"用户在画布页刷墙"的起点
        A.switchTab('canvas');
        await wait(120);
        const p = A.presets.find(x => x.templateName === '年度照片墙');
        A.template = JSON.parse(JSON.stringify(p));
        A.openPresetWall();
        await wait(500);
        const before = document.querySelector('#inspTabs .tab.active');
        await A.enterEditorFromWall(31);
        await wait(500);
        const active = document.querySelector('#inspTabs .tab.active');
        const ov = document.getElementById('presetWall');
        return {
            beforeTab: before && before.dataset.tab,
            tab: active && active.dataset.tab,
            wallHidden: !!(ov && ov.hidden),
            enabled: !!(A.template.puzzle && A.template.puzzle.enabled),
            status: (document.getElementById('stMsg') || {}).textContent || ''
        };
    })()`);
    check(wallEntry.tab === 'puzzle' && wallEntry.wallHidden && wallEntry.enabled,
        '墙里点年度照片墙自动关墙并进拼图页签', JSON.stringify(wallEntry));
    check(/已套用年度照片墙/.test(wallEntry.status), '状态栏说明已进入拼图', wallEntry.status);

    // 左侧栏（边框预设列表）点年度照片墙：同样要切到拼图页签。
    // 这条是用户反馈的入口：墙里已经会跳，但侧栏只写模板不切页签，右侧还停在边框参数。
    const sideEntry = await exec(`(async () => {
        const A = window.App;
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const p = A.presets.find(x => x.templateName === '年度照片墙');
        A.template = A.defaultTemplate();
        A.switchTab('canvas');
        await wait(120);
        // 模拟点击列表项：selectPreset 的第二个参数就是被点的卡片
        const item = document.createElement('div');
        item.className = 'preset-item';
        A.selectPreset(p, item);
        await wait(300);
        const active = document.querySelector('#inspTabs .tab.active');
        return {
            tab: active && active.dataset.tab,
            enabled: !!(A.template.puzzle && A.template.puzzle.enabled),
            status: (document.getElementById('stMsg') || {}).textContent || ''
        };
    })()`);
    check(sideEntry.tab === 'puzzle' && sideEntry.enabled,
        '左侧栏点年度照片墙也切到拼图页签', JSON.stringify(sideEntry));
    check(/已套用年度照片墙/.test(sideEntry.status), '侧栏套用后状态栏说明已进拼图', sideEntry.status);

    // 照片不够时：墙不能关，也不能假装套用成功。
    // 状态栏被墙压在底下看不见，必须用浮层 toast 说清楚。
    const shortPhotos = await exec(`(async () => {
        const A = window.App;
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const keep = A.images;
        A.images = keep.slice(0, 3);
        A.switchTab('canvas');
        await wait(120);
        A.openPresetWall();
        await wait(400);
        await A.enterEditorFromWall(31);
        await wait(250);
        const ov = document.getElementById('presetWall');
        const active = document.querySelector('#inspTabs .tab.active');
        const toast = document.getElementById('errToast');
        const res = {
            wallHidden: !!(ov && ov.hidden),
            tab: active && active.dataset.tab,
            toastShown: !!(toast && /show/.test(toast.className)),
            toast: (toast && toast.textContent) || ''
        };
        A.images = keep;
        A.closePresetWall(true);
        return res;
    })()`);
    check(shortPhotos.wallHidden === false && shortPhotos.tab === 'canvas',
        '照片不足时墙不关、不切页签', JSON.stringify(shortPhotos));
    check(shortPhotos.toastShown && /至少需要 8 张/.test(shortPhotos.toast),
        '照片不足用浮层 toast 说明门槛', shortPhotos.toast);

    console.log('─'.repeat(72));
    if (failures.length) {
        console.log(`失败 ${failures.length} 项：${failures.join(' / ')}`);
        app.exit(1);
    } else {
        console.log('✓ 年度照片墙全部通过');
        app.exit(0);
    }
});
