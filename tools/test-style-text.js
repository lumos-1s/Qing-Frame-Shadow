// 风格内建文字双击编辑：VINTAGE / VHS 写死在引擎里的字可被命中并写回 template.styleText。
// 用法: node tools/run-electron.js tools/test-style-text.js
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
        if (await exec('!!(window.App && App.presets && App.presets.length && window.EngineStyles)')) break;
        await sleep(150);
    }

    const setup = await exec(`(async () => {
        const A = window.App;
        const c = document.createElement('canvas'); c.width = 800; c.height = 600;
        const g = c.getContext('2d'); g.fillStyle = '#888'; g.fillRect(0, 0, 800, 600);
        const el = new Image();
        await new Promise(r => { el.onload = r; el.src = c.toDataURL('image/png'); });
        const im = { el, name: 's.png', w: 800, h: 600, exif: {}, customSettings: null, grade: null };
        A.images = [im]; A.image = im; A.currentIdx = 0; A.selectedIdx = [0]; A.batchSel = [];
        A.imageTemplates = new Map(); A.updateEmptyState();
        const pick = (style) => A.presets.find(p => String(p.photoFrameStyle || '').toUpperCase() === style);
        const vintage = pick('VINTAGE'), vhs = pick('VHS_TAPE');
        if (!vintage || !vhs) return { err: 'missing preset' };
        A.template = JSON.parse(JSON.stringify(vintage)); A.setTpl(im, A.template);
        A.scheduleRender(true);
        await new Promise(r => setTimeout(r, 350));
        return { ok: true, vintage: vintage.templateName, vhs: vhs.templateName };
    })()`);
    check(setup.ok, 'VINTAGE / VHS 预设就绪', JSON.stringify(setup));

    const hits = await exec(`(() => {
        const A = window.App, ctx = A.styleTextContext();
        return { ids: ctx.runs.map(r => r.id), text: ctx.runs.map(r => r.text) };
    })()`);
    check(JSON.stringify(hits.ids) === '["VINTAGE_EST","VINTAGE_TITLE"]', 'VINTAGE 两行内建字都有命中框', JSON.stringify(hits));
    check(hits.text.join('|') === 'EST. 1974|V I N T A G E', '缺省文字与引擎字面量一致', hits.text.join('|'));

    const picked = await exec(`(() => {
        const A = window.App, r = A.styleTextContext().runs.find(x => x.id === 'VINTAGE_EST');
        const hit = A.pickElement({ x: r.cx, y: r.cy });
        return { kind: hit && hit.kind, id: hit && hit.obj && hit.obj.id };
    })()`);
    check(picked.kind === 'styleText' && picked.id === 'VINTAGE_EST', '双击位置能命中风格文字', JSON.stringify(picked));

    const edited = await exec(`(() => {
        const A = window.App, r = A.styleTextContext().runs.find(x => x.id === 'VINTAGE_EST');
        A.editStyleText({ kind: 'styleText', obj: r });
        const ta = document.querySelector('.canvas-text-editor');
        if (!ta) return { err: 'no editor' };
        ta.value = 'EST. 2026';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        A.commitTextEditor();
        const r2 = A.styleTextContext().runs.find(x => x.id === 'VINTAGE_EST');
        return { saved: A.template.styleText && A.template.styleText.VINTAGE_EST, shown: r2 && r2.text,
                 noElList: !A.selectedEls.length };
    })()`);
    check(edited.saved === 'EST. 2026' && edited.shown === 'EST. 2026', '改字后写回覆盖并参与渲染', JSON.stringify(edited));
    check(edited.noElList, '风格文字不混进图层列表', String(edited.noElList));

    const cancelled = await exec(`(() => {
        const A = window.App, r = A.styleTextContext().runs.find(x => x.id === 'VINTAGE_EST');
        A.editStyleText({ kind: 'styleText', obj: r });
        const ta = document.querySelector('.canvas-text-editor');
        ta.value = 'XXX'; ta.dispatchEvent(new Event('input', { bubbles: true }));
        A.cancelTextEditor();
        const r2 = A.styleTextContext().runs.find(x => x.id === 'VINTAGE_EST');
        return { saved: A.template.styleText.VINTAGE_EST, shown: r2.text };
    })()`);
    check(cancelled.saved === undefined && cancelled.shown === 'EST. 1974', 'Esc 取消恢复原字', JSON.stringify(cancelled));

    const vhsRuns = await exec(`(async () => {
        const A = window.App;
        const p = A.presets.find(x => String(x.photoFrameStyle || '').toUpperCase() === 'VHS_TAPE');
        A.template = JSON.parse(JSON.stringify(p)); A.setTpl(A.image, A.template);
        A.scheduleRender(true); await new Promise(r => setTimeout(r, 300));
        return A.styleTextContext().runs.map(r => r.id);
    })()`);
    const wantVhs = ['VHS_LOGO', 'VHS_SUB', 'VHS_SP', 'VHS_T120', 'VHS_TIME', 'VHS_PLAY', 'VHS_TITLE', 'VHS_SUBTITLE'];
    check(JSON.stringify(vhsRuns) === JSON.stringify(wantVhs), 'VHS 八处屏显/标签文字都可命中', JSON.stringify(vhsRuns));

    console.log('─'.repeat(72));
    if (failures.length) {
        console.log(`失败 ${failures.length} 项：${failures.join(' / ')}`);
        app.exit(1);
    } else {
        console.log('✓ 风格内建文字编辑全部通过');
        app.exit(0);
    }
});
