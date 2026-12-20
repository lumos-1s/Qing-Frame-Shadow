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

    // 镂空·照片大图 / 镂空·透明：孔内少量大图（默认 8 张）+ 字形裁切 + 零缝隙 + 透明孔
    let cutout;
    try { cutout = await exec(`(async () => {
        const A = window.App;
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const p = JSON.parse(JSON.stringify(A.presets.find(x => x.templateName === '年度照片墙').puzzle));
        const mk = (n) => Array.from({ length: n }, () => ({ w: 1.5, h: 1 }));
        const cfg = (extra) => Object.assign({}, p, {
            flowCount: 12,
            flowYear: Object.assign({}, p.flowYear, { text: '2026', auto: 0, style: 'photo', stroke: 0.24, holeCount: 8, holeEdge: 2 }, extra || {})
        });
        const analyze = (c, n) => {
            const cc = Object.assign({}, c, { flowCount: n });
            const rects = window.__buildFlowRects(cc, mk(n));
            const holes = rects.filter(r => typeof r[4] === 'string' && r[4].indexOf('yh') === 0);
            const last = holes.length > 0 && rects.slice(rects.length - holes.length).every(r => typeof r[4] === 'string' && r[4].indexOf('yh') === 0);
            const g = window.__flowYearGeometry(cc);
            let inside = 0, badBand = 0;
            holes.forEach(r => {
                const m = /^yh(\\d+)_/.exec(r[4]);
                const b = m ? g.boxes[Number(m[1])] : null;
                if (b && r[0] >= b[0] - 1e-4 && r[0] + r[2] <= b[0] + b[2] + 1e-4 && r[1] >= b[1] - 1e-4 && r[1] + r[3] <= b[1] + b[3] + 1e-4) inside++;
            });
            const byD = {};
            holes.forEach(r => { const d = /^yh(\\d+)_/.exec(r[4])[1]; (byD[d] = byD[d] || []).push(r); });
            Object.keys(byD).forEach(d => {
                const arr = byD[d].sort((a, b) => a[1] - b[1]);
                const b = g.boxes[Number(d)];
                if (!b) { badBand++; return; }
                if (Math.abs(arr[0][1] - b[1]) > 1e-4 || Math.abs(arr[arr.length - 1][1] + arr[arr.length - 1][3] - (b[1] + b[3])) > 1e-4) badBand++;
                for (let i = 1; i < arr.length; i++) if (Math.abs(arr[i][1] - (arr[i - 1][1] + arr[i - 1][3])) > 1e-4) badBand++;
            });
            return { n: rects.length, holeN: holes.length, inside, badBand, last, wall: rects.length - holes.length };
        };
        const A72 = analyze(cfg({}), 72);
        const A8 = analyze(cfg({}), 8);
        const A12 = analyze(cfg({ holeCount: 12 }), 20);
        const A4 = analyze(cfg({ holeCount: 4 }), 20);
        const legacy = window.__buildFlowRects(Object.assign({}, p, { flowYear: Object.assign({}, p.flowYear, { outline: 1 }) }), mk(12));
        const legacyHoles = legacy.filter(r => typeof r[4] === 'string').length;
        const clearRects = window.__buildFlowRects(Object.assign({}, p, { flowCount: 12, flowYear: Object.assign({}, p.flowYear, { style: 'clear', stroke: 0.24 }) }), mk(12));
        const clearHoles = clearRects.filter(r => typeof r[4] === 'string').length;

        const mkImg = async (w, h, col) => {
            const c = document.createElement('canvas'); c.width = w; c.height = h;
            const g = c.getContext('2d'); g.fillStyle = col; g.fillRect(0, 0, w, h);
            const im = new Image();
            await new Promise(r => { im.onload = r; im.src = c.toDataURL('image/png'); });
            return { el: im, name: 'c.png', w: w, h: h, exif: {} };
        };
        const keepImgs = A.images, keepTpl = A.template, keepImage = A.image, keepIdx = A.currentIdx;
        A.images = [];
        for (let i = 0; i < 12; i++) A.images.push(await mkImg(90, 60, i < 4 ? '#3366ff' : '#ee2222'));
        const run = (style) => {
            const tpl = { puzzle: JSON.parse(JSON.stringify(cfg({ style: style }))) };
            tpl.puzzle.slots = {};
            A.template = tpl; A.image = A.images[0]; A.currentIdx = 0;
            A.rebuildFlowRects(tpl.puzzle);
            const n = tpl.puzzle.flowRects.length;
            for (let i = 0; i < n; i++) tpl.puzzle.slots[i] = { imageIndex: i, zoom: 100, offsetX: 0, offsetY: 0 };
            window.__renderPuzzle(A, false, true);
            const cv = A.dom.canvas, g2 = cv.getContext('2d');
            const at = (nx, ny) => { const d = g2.getImageData(Math.round(nx * cv.width), Math.round(ny * cv.height), 1, 1).data; return [d[0], d[1], d[2], d[3]]; };
            const g = window.__flowYearGeometry(tpl.puzzle);
            const box = g.boxes[0];
            const ty = g.dh * 0.24;
            const u = (g.dh - ty * 3) / 2;
            return {
                n: n,
                bar: at(box[0] + box[2] / 2, box[1] + ty / 2),
                notch: at(box[0] + box[2] * 0.3, box[1] + ty + u / 2),
                outside: at(0.5, 0.08),
                cvw: cv.width, cvh: cv.height
            };
        };
        const rPhoto = run('photo');
        const rClear = run('clear');
        A.images = keepImgs; A.template = keepTpl; A.image = keepImage; A.currentIdx = keepIdx;
        return { A72: A72, A8: A8, A12: A12, A4: A4, legacyHoles: legacyHoles, legacyLen: legacy.length, clearHoles: clearHoles, rPhoto: rPhoto, rClear: rClear };
    })()`);
    } catch (e) { console.log('CUTOUT_ERROR', e && (e.stack || e.message) || String(e)); app.exit(1); return; }
    check(cutout.A72.n === 72 && cutout.A72.holeN === 8 && cutout.A72.wall === 64,
        '镂空照片：孔内 8 张大图 + 墙外 64 张，总数不变', JSON.stringify(cutout.A72));
    check(cutout.A72.inside === 8 && cutout.A72.badBand === 0 && cutout.A72.last,
        '镂空照片：孔内槽位都在字框内、每个数字上下两段无缝、排在最后绘制',
        JSON.stringify(cutout.A72));
    check(cutout.A8.holeN === 4 && cutout.A8.wall === 4, '照片少时先保墙外（8 张 → 孔内 4 张）', JSON.stringify(cutout.A8));
    check(cutout.A12.holeN === 12 && cutout.A12.badBand === 0, '孔内 12 张档：每数字三段无缝合满字框', JSON.stringify(cutout.A12));
    check(cutout.A4.holeN === 4 && cutout.A4.badBand === 0, '孔内 4 张档：每数字一段整框', JSON.stringify(cutout.A4));
    check(cutout.legacyHoles === 0 && cutout.legacyLen === 12, '只描边 / 实心旧样式不产生孔槽（保持原逻辑）', JSON.stringify({ holes: cutout.legacyHoles, n: cutout.legacyLen }));
    check(cutout.clearHoles === 0, '镂空透明不占照片槽位（墙外照常铺）', String(cutout.clearHoles));
    const pBar = cutout.rPhoto.bar, pNotch = cutout.rPhoto.notch, pOut = cutout.rPhoto.outside;
    check(pBar[0] > 180 && pBar[1] < 90 && pBar[3] === 255,
        '镂空照片：2026 笔画内显示孔内照片（红）', JSON.stringify(pBar));
    check(pNotch[2] > 180 && pNotch[0] < 120 && pNotch[3] === 255,
        '镂空照片：2 的缺口仍显示墙外照片（蓝），只有字形内才换孔内图', JSON.stringify(pNotch));
    check(pOut[3] === 255, '镂空照片：数字外是不透明墙外画面', JSON.stringify(pOut));
    const cBar = cutout.rClear.bar, cNotch = cutout.rClear.notch, cOut = cutout.rClear.outside;
    check(cBar[3] === 0, '镂空透明：2026 笔画内 alpha=0（可垫视频）', JSON.stringify(cBar));
    check(cNotch[3] === 255 && cOut[3] === 255, '镂空透明：字腔缺口与数字外保持不透明', JSON.stringify({ notch: cNotch, out: cOut }));

    // 镂空·照片小图（thumb）：孔内多张完整小图铺满 2026 笔画、零缝隙、按比例配块
    let thumb;
    try {
        thumb = await exec(`(async () => {
            const A = window.App;
            const p = JSON.parse(JSON.stringify(A.presets.find(x => x.templateName === '年度照片墙').puzzle));
            const R = 16 / 9;
            const mixed = Array.from({ length: 72 }, (_, i) => (i % 3 === 0 ? { w: 2, h: 3 } : (i % 3 === 1 ? { w: 3, h: 2 } : { w: 1, h: 1 })));
            const cfg = (extra) => Object.assign({}, p, {
                flowCount: 72,
                flowYear: Object.assign({}, p.flowYear, { text: '2026', auto: 0, style: 'thumb', stroke: 0.24, thumbCount: 36, holeEdge: 2 }, extra || {})
            });
            const analyze = (c, items) => {
                const cc = Object.assign({}, c, { flowCount: items.length });
                const rects = window.__buildFlowRects(cc, items);
                const holes = rects.filter(r => typeof r[4] === 'string' && r[4].indexOf('yh') === 0);
                const last = holes.length > 0 && rects.slice(rects.length - holes.length).every(r => typeof r[4] === 'string' && r[4].indexOf('yh') === 0);
                const g = window.__flowYearGeometry(cc);
                const holeArea = holes.reduce((s, r) => s + r[2] * r[3], 0);
                const glyphArea = g.rects.reduce((s, r) => s + r[2] * r[3], 0);
                const inside = holes.filter(h => g.rects.some(r => h[0] >= r[0] - 1e-5 && h[0] + h[2] <= r[0] + r[2] + 1e-5 && h[1] >= r[1] - 1e-5 && h[1] + h[3] <= r[1] + r[3] + 1e-5)).length;
                let overlap = 0;
                for (let i = 0; i < holes.length; i++) for (let j = i + 1; j < holes.length; j++) {
                    const a = holes[i], b = holes[j];
                    if (a[0] < b[0] + b[2] - 1e-5 && a[0] + a[2] > b[0] + 1e-5 && a[1] < b[1] + b[3] - 1e-5 && a[1] + a[3] > b[1] + 1e-5) overlap++;
                }
                // 槽位顺序 = 孔内照片顺序（池子最后 holeN 张）
                const devs = holes.map((h, i) => {
                    const it = items[items.length - holes.length + i];
                    return ((h[2] * R) / h[3]) / (it.w / it.h);
                });
                const good = devs.filter(d => d >= 0.8 && d <= 1.25).length;
                const tagOk = holes.every(h => String(h[4]).indexOf('yhT') === 0);
                return { n: rects.length, holeN: holes.length, wall: rects.length - holes.length, last, inside, overlap, tagOk,
                         areaFill: +(holeArea / glyphArea).toFixed(4),
                         devAvg: +(devs.reduce((s, v) => s + v, 0) / devs.length).toFixed(3),
                         goodRatio: +(good / devs.length).toFixed(2) };
            };
            const r36 = analyze(cfg({}), mixed);
            const r24 = analyze(cfg({ thumbCount: 24 }), mixed);
            const r48 = analyze(cfg({ thumbCount: 48 }), mixed);
            const r10 = analyze(cfg({}), mixed.slice(0, 10));
            // 像素：墙外蓝、孔内红（孔内照片 = 池子最后 holeN 张）
            const mkImg = async (w, h, col) => {
                const c = document.createElement('canvas'); c.width = w; c.height = h;
                const g = c.getContext('2d'); g.fillStyle = col; g.fillRect(0, 0, w, h);
                const im = new Image();
                await new Promise(r => { im.onload = r; im.src = c.toDataURL('image/png'); });
                return { el: im, name: 'c.png', w: w, h: h, exif: {} };
            };
            const keepImgs = A.images, keepTpl = A.template, keepImage = A.image, keepIdx = A.currentIdx;
            A.images = [];
            for (let i = 0; i < 72; i++) A.images.push(await mkImg(90, 60, i < 36 ? '#3366ff' : '#ee2222'));
            const tpl = { puzzle: JSON.parse(JSON.stringify(cfg({}))) };
            tpl.puzzle.slots = {};
            A.template = tpl; A.image = A.images[0]; A.currentIdx = 0;
            A.rebuildFlowRects(tpl.puzzle);
            const n = tpl.puzzle.flowRects.length;
            for (let i = 0; i < n; i++) tpl.puzzle.slots[i] = { imageIndex: i, zoom: 100, offsetX: 0, offsetY: 0 };
            window.__renderPuzzle(A, false, true);
            const cv = A.dom.canvas, g2 = cv.getContext('2d');
            const at = (nx, ny) => { const d = g2.getImageData(Math.round(nx * cv.width), Math.round(ny * cv.height), 1, 1).data; return [d[0], d[1], d[2], d[3]]; };
            const g = window.__flowYearGeometry(tpl.puzzle);
            const box = g.boxes[0];
            const ty = g.dh * 0.24;
            const u = (g.dh - ty * 3) / 2;
            const pix = { bar: at(box[0] + box[2] / 2, box[1] + ty / 2), notch: at(box[0] + box[2] * 0.3, box[1] + ty + u / 2), outside: at(0.5, 0.08) };
            A.images = keepImgs; A.template = keepTpl; A.image = keepImage; A.currentIdx = keepIdx;
            return { r36, r24, r48, r10, pix };
        })()`);
    } catch (e) { console.log('THUMB_ERROR', e && (e.stack || e.message) || String(e)); app.exit(1); return; }
    const t36 = thumb.r36;
    check(t36.n === 72 && t36.holeN === 36 && t36.wall === 36, '镂空小图：孔内 36 张小图 + 墙外 36 张，总数不变', JSON.stringify(t36));
    check(t36.last && t36.tagOk, '镂空小图：孔内小图槽位排在最后绘制（压住字形）且带小图标记', JSON.stringify({ last: t36.last, tagOk: t36.tagOk }));
    check(t36.inside === 36 && t36.overlap === 0, '镂空小图：每张小图都落在 2026 笔画内、互不重叠', JSON.stringify(t36));
    check(t36.areaFill >= 0.999 && t36.areaFill <= 1.001, '镂空小图：笔画区域被小图铺满（图片之间零缝隙）', String(t36.areaFill));
    check(t36.goodRatio >= 0.5 && t36.devAvg <= 1.6, '镂空小图：横竖图按比例配块，过半小图宽高比偏差 ≤25%', JSON.stringify({ avg: t36.devAvg, good: t36.goodRatio }));
    check(thumb.r48.holeN === 48 && thumb.r48.wall === 24 && thumb.r48.areaFill >= 0.999 && thumb.r48.overlap === 0, '小图 48 张档：孔内 48 + 墙外 24，零缝隙铺满', JSON.stringify(thumb.r48));
    check(thumb.r24.holeN === 24 && thumb.r24.wall === 48 && thumb.r24.areaFill >= 0.999, '小图 24 张档：孔内 24 + 墙外 48，零缝隙铺满', JSON.stringify(thumb.r24));
    check(thumb.r10.holeN === 6 && thumb.r10.wall === 4 && thumb.r10.inside === 6, '小图照片少时先保墙外（10 张 → 孔内 6 张）', JSON.stringify(thumb.r10));
    check(thumb.pix.bar[0] > 180 && thumb.pix.bar[1] < 90 && thumb.pix.bar[3] === 255, '镂空小图：2026 笔画内显示孔内小图（红）', JSON.stringify(thumb.pix.bar));
    check(thumb.pix.notch[2] > 180 && thumb.pix.notch[0] < 120, '镂空小图：2 的缺口仍显示墙外照片（蓝）', JSON.stringify(thumb.pix.notch));
    check(thumb.pix.outside[2] > 180, '镂空小图：数字外是不透明墙外画面', JSON.stringify(thumb.pix.outside));

    console.log('─'.repeat(72));
    if (failures.length) {
        console.log(`失败 ${failures.length} 项：${failures.join(' / ')}`);
        app.exit(1);
    } else {
        console.log('✓ 年度照片墙全部通过');
        app.exit(0);
    }
});
