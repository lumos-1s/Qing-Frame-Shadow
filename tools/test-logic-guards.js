// 逻辑守卫回归：预设门槛单源、空撤销步、悬停撤销、拼图版式失败、字幕删除落盘、
// 换边框不清拼图、导出期间不落盘、切图 0 块不弹保存框。
// 用法: node tools/run-electron.js tools/test-logic-guards.js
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

let pickCalls = 0;
ipcMain.handle('list-presets', () => fs.readdirSync(path.join(ROOT, 'shared', 'presets'))
    .filter((n) => n.endsWith('.json')).map((n) => n.replace(/\.json$/, '')));
ipcMain.handle('load-preset', (_e, n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'presets', n + '.json'), 'utf8')));
for (const c of ['list-logos', 'list-textures', 'list-templates', 'list-wall-covers', 'list-grade-presets']) ipcMain.handle(c, () => []);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);
ipcMain.handle('save-prefs', () => ({ ok: true }));
ipcMain.handle('pick-export-location', () => { pickCalls++; return { canceled: true }; });
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs',
    'save-template', 'load-template', 'delete-template', 'rename-template', 'export-template',
    'export-qfs', 'save-user', 'logout-user', 'read-exif', 'save-image-base64', 'save-images-batch',
    'check-for-updates', 'start-update-download', 'quit-and-install', 'write-export-files',
    'open-wall-covers-dir']) {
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
        if (await exec('!!(window.App && App.presets && App.presets.length && App.getTpl)')) break;
        await sleep(150);
    }

    // 公共环境：12 张假图（够年度照片墙的 8 张门槛）
    const setup = await exec(`(async () => {
        const A = window.App;
        const mk = (i) => {
            const c = document.createElement('canvas'); c.width = 600; c.height = 400;
            const g = c.getContext('2d'); g.fillStyle = '#336699'; g.fillRect(0, 0, 600, 400);
            const el = new Image(); el.width = 600; el.height = 400;
            return { el, name: 'p' + i + '.png', w: 600, h: 400, exif: {}, customSettings: null, grade: null };
        };
        A.images = Array.from({ length: 12 }, (_, i) => mk(i));
        A.image = A.images[0]; A.currentIdx = 0; A.selectedIdx = [0]; A.batchSel = [];
        A.imageTemplates = new Map();
        A.template = A.defaultTemplate ? A.defaultTemplate() : A.template;
        A.updateEmptyState && A.updateEmptyState();
        return { images: A.images.length, hasDefault: typeof A.defaultTemplate === 'function' };
    })()`);
    check(setup.images === 12, '测试环境就绪（12 张假图）', JSON.stringify(setup));

    // ① 预设门槛单源：12 张可过，3 张给原因
    const gate = await exec(`(() => {
        const A = window.App;
        const p = A.presets.find(x => x.templateName === '年度照片墙');
        const ok12 = A.presetGate(p);
        const keep = A.images; A.images = keep.slice(0, 3);
        const bad3 = A.presetGate(p);
        A.images = keep;
        return { ok12, bad3 };
    })()`);
    check(gate.ok12 === '' && /至少需要 8 张/.test(gate.bad3), '预设门槛单源：够/不够各给正确结果', JSON.stringify(gate));

    // ② 照片不足时 selectPreset 不压空撤销步
    const undoGuard = await exec(`(() => {
        const A = window.App;
        const p = A.presets.find(x => x.templateName === '年度照片墙');
        const keep = A.images; A.images = keep.slice(0, 3);
        A.undoStack.length = 0; A.redoStack.length = 0;
        const ret = A.selectPreset(p);
        const res = { ret, undo: A.undoStack.length, status: (document.getElementById('stMsg') || {}).textContent || '' };
        A.images = keep;
        return res;
    })()`);
    check(undoGuard.ret === false && undoGuard.undo === 0,
        '照片不足：套用失败且不留空撤销步', JSON.stringify(undoGuard));

    // ③ 随机边框不会假装成功：把预设池缩到只剩年度照片墙，3 张时必然抽不动
    const randomGuard = await exec(`(() => {
        const A = window.App;
        const keep = A.images; A.images = keep.slice(0, 3);
        const keepPresets = A.presets;
        A.presets = keepPresets.filter(x => x.templateName === '年度照片墙');
        A.undoStack.length = 0;
        A.randomBorder();
        const st = (document.getElementById('stMsg') || {}).textContent || '';
        const res = { st, undo: A.undoStack.length };
        A.images = keep; A.presets = keepPresets;
        return res;
    })()`);
    check(!/已应用随机边框/.test(randomGuard.st) && randomGuard.undo === 0,
        '随机边框跳过照片不够的预设，不假成功', JSON.stringify(randomGuard));

    // ④ 拼图版式按钮：照片不足时 setPuzzleLayout 返回 false，且不覆盖原因
    const layoutGuard = await exec(`(() => {
        const A = window.App;
        const keep = A.images; A.images = keep.slice(0, 3);
        A.template = A.defaultTemplate ? A.defaultTemplate() : A.template;
        const ret = A.setPuzzleLayout(A.layoutTypeOf('flow'));
        const st = (document.getElementById('stMsg') || {}).textContent || '';
        A.images = keep;
        return { ret, st };
    })()`);
    check(layoutGuard.ret === false && /至少需要 8 张/.test(layoutGuard.st),
        '版式切照片墙失败时返回 false 并保留原因', JSON.stringify(layoutGuard));

    // ⑤ 删除字幕后存档同步（导出取的是存档快照）
    const captionGuard = await exec(`(() => {
        const A = window.App;
        const p = A.presets.find(x => x.templateName === '年度照片墙');
        A.template = JSON.parse(JSON.stringify(p));
        A.normalizeTemplate && A.normalizeTemplate();
        A.rebuildFlowRects && A.rebuildFlowRects(A.template.puzzle);
        A.template.puzzle.captions = { 0: { text: '要删的字' } };
        A.saveCurrentTemplate();
        const sel = document.getElementById('cbPuzzleGapPick');
        if (sel) {
            // 选项由 refreshPuzzleUI 生成；测试里直接补一个，确保 value 真的取到 s0
            if (!Array.from(sel.options || []).some(o => o.value === 's0')) {
                const o = document.createElement('option'); o.value = 's0'; sel.appendChild(o);
            }
            sel.value = 's0';
        }
        A.deleteCaption();
        const saved = A.getTpl(A.image) || {};
        return { savedCap: !!(saved.puzzle && saved.puzzle.captions && saved.puzzle.captions[0]),
                 liveCap: !!(A.template.puzzle.captions && A.template.puzzle.captions[0]) };
    })()`);
    check(captionGuard.savedCap === false && captionGuard.liveCap === false,
        '删除字幕后存档快照同步删除', JSON.stringify(captionGuard));

    // ⑥ 已有照片墙时换普通边框：不重置槽位的缩放/顺序
    const slotGuard = await exec(`(() => {
        const A = window.App;
        const flow = A.presets.find(x => x.templateName === '年度照片墙');
        const plain = A.presets.find(x => !(x.puzzle && x.puzzle.enabled) && x.templateName !== '年度照片墙');
        A.template = JSON.parse(JSON.stringify(flow));
        A.normalizeTemplate && A.normalizeTemplate();
        A.rebuildFlowRects && A.rebuildFlowRects(A.template.puzzle);
        A.template.puzzle.slots = A.template.puzzle.slots || {};
        A.template.puzzle.slots[0] = { imageIndex: 7, zoom: 150, offsetX: 12, offsetY: -8 };
        A.applyPreset(plain);
        const sc = A.template.puzzle && A.template.puzzle.slots && A.template.puzzle.slots[0];
        return { plain: plain.templateName, enabled: !!(A.template.puzzle && A.template.puzzle.enabled),
                 slot: sc || null };
    })()`);
    check(slotGuard.enabled && slotGuard.slot && slotGuard.slot.zoom === 150
        && slotGuard.slot.imageIndex === 7 && slotGuard.slot.offsetX === 12,
        '换普通边框保留拼图槽位（缩放/顺序不被重置）', JSON.stringify(slotGuard));

    // ⑦ 空手势不留撤销步（点一下滑块/文本框点进点出）
    const gestureGuard = await exec(`(() => {
        const A = window.App;
        A.template = A.defaultTemplate ? A.defaultTemplate() : A.template;
        A.undoStack.length = 0; A.redoStack.length = 0;
        A.beginGesture();
        const during = A.undoStack.length;
        A.endGesture();
        return { during, after: A.undoStack.length };
    })()`);
    check(gestureGuard.during === 1 && gestureGuard.after === 0,
        '空手势结束时回收快照（不留空撤销步）', JSON.stringify(gestureGuard));

    // ⑧ 悬停预览期间撤销：先落回提交态，预览标记清掉
    const hoverGuard = await exec(`(() => {
        const A = window.App;
        A.template = A.defaultTemplate ? A.defaultTemplate() : A.template;
        A.undoStack.length = 0; A.redoStack.length = 0;
        A.pushUndo();                       // 提交态进栈（真实场景：悬停前就已记录）
        const submitted = JSON.parse(JSON.stringify(A.template));
        A._presetHover = { snapshot: submitted, name: 'hover', item: null };
        A.template = Object.assign({}, A.template, { templateName: '预览态' });
        A.undo();
        return { hover: !!A._presetHover, name: A.template && A.template.templateName };
    })()`);
    check(hoverGuard.hover === false && hoverGuard.name !== '预览态',
        '悬停预览中撤销：先退出预览再撤销', JSON.stringify(hoverGuard));

    // ⑨ 导出期间 saveCurrentTemplate 不落盘
    const exportGuard = await exec(`(() => {
        const A = window.App;
        const tpl = A.defaultTemplate ? A.defaultTemplate() : {};
        A.template = JSON.parse(JSON.stringify(tpl));
        A.saveCurrentTemplate();
        const before = JSON.stringify(A.getTpl(A.image));
        A._exporting = true;
        A.template.logoElements = [{ size: 9999 }];
        A.saveCurrentTemplate();
        A._exporting = false;
        const after = JSON.stringify(A.getTpl(A.image));
        A.template = JSON.parse(JSON.stringify(tpl));
        A.saveCurrentTemplate();
        return { same: before === after };
    })()`);
    check(exportGuard.same === true, '导出期间自动保存被拒绝（不写坏模板）', JSON.stringify(exportGuard));

    // ⑩ 切图 0 块：不弹保存框、不写 0 个文件
    const pickBefore = pickCalls;
    const gridGuard = await exec(`(async () => {
        const A = window.App;
        A.template = A.defaultTemplate ? A.defaultTemplate() : A.template;
        A.image = A.images[0]; A.currentIdx = 0; A.selectedIdx = [0];
        A._gridBlocks = (() => { const c = document.createElement('canvas'); c.width = 60; c.height = 60; return [c]; })();
        A._gridCacheKey = A.gridCacheKey(A.image);
        const oldPick = A.gridPickedIndexes;
        A.gridPickedIndexes = () => [];
        const before = window.__pickCalls === undefined ? 0 : window.__pickCalls;
        await A.exportGridCrop();
        const st = (document.getElementById('stMsg') || {}).textContent || '';
        A.gridPickedIndexes = oldPick;
        return { st };
    })()`);
    check(/没有勾选任何切图块/.test(gridGuard.st) && pickCalls === pickBefore,
        '切图 0 块直接提示，不再弹保存框', JSON.stringify(gridGuard) + ' pick=' + (pickCalls - pickBefore));

    console.log('─'.repeat(72));
    if (failures.length) {
        console.log(`失败 ${failures.length} 项：${failures.join(' / ')}`);
        app.exit(1);
    } else {
        console.log('✓ 逻辑守卫全部通过');
        app.exit(0);
    }
});
