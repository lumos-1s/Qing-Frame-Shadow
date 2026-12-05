// 稳定性 / 交互细节回归：预设列表视图切换、胶片条排序、调色重置收敛到「⋯」。
// 用法: node tools/run-electron.js tools/test-stability-ui.js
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
    .filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')));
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
        width: 1400, height: 900, show: false,
        webPreferences: {
            preload: path.join(ROOT, 'tools', 'preload-measure.js'),
            contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false
        }
    });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
    const exec = (x) => win.webContents.executeJavaScript(x);
    for (let i = 0; i < 80; i++) {
        if (await exec('!!(window.App && App.presets && App.presets.length)')) break;
        await sleep(150);
    }
    await exec(`localStorage.setItem('qfs_intro_done','1'); localStorage.removeItem('qfs_preset_view');`);

    // ── 预设视图切换 ──
    const v0 = await exec(`(() => {
        const btn = document.getElementById('btnPresetView');
        const tree = document.getElementById('presetTree');
        return { has: !!btn, grid: tree.classList.contains('grid-mode'), pressed: btn && btn.getAttribute('aria-pressed') };
    })()`);
    check(v0.has && !v0.grid, '预设视图按钮存在且默认列表', JSON.stringify(v0));
    const v1 = await exec(`(() => {
        document.getElementById('btnPresetView').click();
        const tree = document.getElementById('presetTree');
        const btn = document.getElementById('btnPresetView');
        return { grid: tree.classList.contains('grid-mode'), pressed: btn.getAttribute('aria-pressed'),
                 saved: localStorage.getItem('qfs_preset_view') };
    })()`);
    check(v1.grid && v1.pressed === 'true' && v1.saved === 'grid', '点一下切到网格并记住', JSON.stringify(v1));
    const v2 = await exec(`(() => { document.getElementById('btnPresetView').click();
        return { grid: document.getElementById('presetTree').classList.contains('grid-mode'),
                 saved: localStorage.getItem('qfs_preset_view') }; })()`);
    check(!v2.grid && v2.saved === 'list', '再点一下回到列表', JSON.stringify(v2));

    // ── 调色重置收进「⋯」──
    const reset = await exec(`(() => {
        const b = document.getElementById('btnGradeReset');
        const more = document.getElementById('gradeMoreMenu');
        return { inMenu: !!(more && b && more.contains(b)), moreTitle: document.getElementById('btnGradeMore').title };
    })()`);
    check(reset.inMenu && /重置/.test(reset.moreTitle), '重置已收进调色「⋯」菜单', JSON.stringify(reset));
    const conHint = await exec(`(() => {
        const el = document.getElementById('slGradeCon');
        return { cls: el.className, hint: (window.QfsGrade && window.QfsGrade.GRADE_FIELDS
            || []).find ? '' : '' };
    })()`);
    check(/rng-con/.test(conHint.cls), '对比度轨道带方向样式', conHint.cls);

    // ── 胶片条拖拽排序 ──
    let sorted;
    try {
        sorted = await exec(`(async () => {
        const A = window.App;
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        const mk = (name) => {
            const c = document.createElement('canvas'); c.width = 120; c.height = 80;
            c.getContext('2d').fillStyle = '#888'; c.getContext('2d').fillRect(0, 0, 120, 80);
            return { el: c, name, w: 120, h: 80, exif: {}, customSettings: null, grade: null };
        };
        const a = mk('A'), b = mk('B'), c = mk('C');
        A.images = [a, b, c]; A.image = a; A.currentIdx = 0; A.selectedIdx = [0]; A.batchSel = [0];
        A.imageTemplates = new Map();
        A.template = A.defaultTemplate();
        A.setTpl(a, A.template);
        A.template.puzzle = { enabled: true, slots: [{ imageIndex: 0, x: 0, y: 0, w: 0.5, h: 0.5 }, { imageIndex: 2 }] };
        A.buildThumbnails();
        const ok = A.reorderImages(0, 2);
        const pk = A.tplPuzzle();
        return {
            ok, order: A.images.map(x => x.name),
            current: A.image.name, curIdx: A.currentIdx,
            slots: pk.slots.map(s => s.imageIndex),
            sel: A.batchSel.slice(), status: A.statusMsg
        };
    })()`);
    } catch (e) {
        check(false, '胶片条拖拽排序执行', String(e));
        app.exit(1);
        return;
    }
    check(sorted.ok && sorted.order.join('') === 'BCA', '排序把 A 移到末尾', JSON.stringify(sorted.order));
    check(sorted.current === 'A' && sorted.curIdx === 2, '当前图跟着对象走，不串图', `${sorted.current}/${sorted.curIdx}`);
    check(JSON.stringify(sorted.slots) === '[2,1]', '拼图槽位下标同步重映射', JSON.stringify(sorted.slots));
    check(JSON.stringify(sorted.sel) === '[2]', '多选下标跟着对象走', JSON.stringify(sorted.sel));

    console.log('─'.repeat(72));
    if (failures.length) {
        console.log(`失败 ${failures.length} 项：${failures.join(' / ')}`);
        app.exit(1);
    } else {
        console.log('✓ 稳定性与交互细节全部通过');
        app.exit(0);
    }
});
