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
    check(/×\s*\d+\s*列/.test(setup.hint), '提示里带实际列数', setup.hint);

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
