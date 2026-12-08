'use strict';
// 手机版功能细节专项：搜索自建风格 / 头像选图提示 / 铺满与导出取消 /
// 效果与调色重置 / 分享码文案 / 首页返回。用法：node tools/run-electron.js tools/test-mobile-details.js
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
        const out = { err: '' };
        const toast = () => (document.getElementById('toast').textContent || '');
        const row = (label) => Array.from(document.querySelectorAll('#panel .ctl-row'))
            .find(x => x.querySelector('label') && x.querySelector('label').textContent.trim() === label);
        try {
            // 0) 首页是完整目录：所有分类、每组全部预设都要露出，不能被 4 组 / 8 张截断
            const wall = (window.QF_WALL && window.QF_WALL.items) || [];
            const allTags = Array.from(new Set(wall.map(x => x.tag).filter(Boolean)));
            out.wallItems = wall.length;
            out.homeTags = allTags.length;
            out.tagSections = document.querySelectorAll('#homeSections .home-sec-more[data-tag]').length;
            out.homePresets = document.querySelectorAll('#homeSections [data-home-preset]').length;

            const ph = document.createElement('canvas'); ph.width = 400; ph.height = 300;
            const pg = ph.getContext('2d'); pg.fillStyle = '#889'; pg.fillRect(0, 0, 400, 300);
            ph.naturalWidth = 400; ph.naturalHeight = 300; ph.complete = true;
            window.qfsNative.pickImages = async () => [{ el: ph, name: 'detail.jpg', w: 400, h: 300, grade: null }];
            document.getElementById('btnPick').click();
            await wait(320);

            // 1) 效果重置：漏光类型/角度也要回到默认值
            document.querySelector('[data-tab="grade"]').click();
            await wait(180);
            const typeRow = row('漏光类型'), angleRow = row('漏光角度');
            out.fxRows = !!(typeRow && angleRow);
            if (typeRow && angleRow) {
                const sel = typeRow.querySelector('select');
                sel.value = 'green';
                sel.dispatchEvent(new Event('change', { bubbles: true }));
                const inp = angleRow.querySelector('input');
                inp.value = '90';
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                out.fxBefore = [window.App.template.lightEffect.lightLeakType, window.App.template.lightEffect.lightLeakAngle];
                document.getElementById('btnFxReset').click();
                await wait(80);
                const le = window.App.template.lightEffect;
                out.fxAfter = [le.lightLeakType, le.lightLeakAngle, le.vignetteStrength, le.lightLeakOpacity];
            }

            // 2) 重置调色：模块未就绪时不能假报成功
            document.querySelector('[data-tab="grade"]').click();
            await wait(120);
            const origReset = window.App.resetGrade;
            window.App.resetGrade = undefined;
            document.getElementById('btnGradeReset').click();
            out.guardToast = toast();
            window.App.resetGrade = origReset;

            // 3) 一键铺满：铺满之后再点要给反馈，而不是无反应
            document.querySelector('[data-tab="puzzle"]').click();
            await wait(180);
            const layout = document.querySelector('[data-layout="grid4"]');
            if (layout) layout.click();
            await wait(140);
            document.getElementById('btnFillAll').click();
            await wait(120);
            document.getElementById('btnFillAll').click();
            out.fillToast = toast();

            // 4) 切图导出：再点一次导出按钮应能取消，取消后标志复位可重新导出
            document.querySelector('[data-tab="crop"]').click();
            await wait(200);
            let saves = 0;
            const origSave = window.qfsNative.saveImage;
            window.qfsNative.saveImage = async () => { saves++; await wait(480); return { ok: true }; };
            document.getElementById('btnExport').click();
            await wait(180);
            out.exportingToast = toast();
            document.getElementById('btnExport').click();
            // 用 indexOf 而非正则字面量：模板字符串会把 \d、\/ 等转义掉
            for (let i = 0; i < 150; i++) {
                const t = toast();
                if (t.indexOf('已取消') >= 0 && t.indexOf('已导出') >= 0) break;
                await wait(100);
            }
            out.cancelToast = toast();
            out.savesAfterCancel = saves;
            document.getElementById('btnExport').click();
            for (let i = 0; i < 150; i++) {
                const t = toast();
                if (t.indexOf('已导出') >= 0 && t.indexOf('已取消') < 0) break;
                await wait(100);
            }
            out.savesAfterRetry = saves;
            window.qfsNative.saveImage = origSave;

            // 5) 分享码文案指向真实入口
            document.querySelector('[data-page="mine"]').click();
            await wait(120);
            document.getElementById('btnShareStyle').click();
            await wait(120);
            out.shareNote = (document.getElementById('styleCodeNote').textContent || '');
            const mask = document.querySelector('#styleModal [data-modal-close]');
            if (mask) mask.click();

            // 6) 头像选图取消要有提示，不再静默
            window.QF_Avatar.clear();
            window.qfsNative.pickImages = async () => [];
            document.getElementById('mineAvatarRow').click();
            await wait(180);
            out.avatarToast = toast();

            // 7) 搜索要能找到「我的风格」，切走再回来也保持筛选
            window.qfsNative.pickImages = async () => [{ el: ph, name: 'detail.jpg', w: 400, h: 300, grade: null }];
            document.querySelector('[data-page="edit"]').click();
            document.querySelector('[data-tab="style"]').click();
            await wait(200);
            document.getElementById('btnSaveStyle').click();
            await wait(100);
            const nameInput = document.getElementById('styleNameInput');
            if (nameInput) {
                nameInput.value = '细节测试风格';
                const primary = document.querySelector('#styleModal .act-btn.primary');
                if (primary) primary.click();
            }
            await wait(200);
            // 长按自建风格：管理菜单里能改名，删除仍是第一步操作（不破坏原交互）
            const ownCard = document.querySelector('[data-my-style="0"]');
            out.renameCard = !!ownCard;
            if (ownCard) {
                ownCard.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 61, button: 0 }));
                await wait(720);
                // 按文案找按钮，别用 data-modal-act 索引：管理菜单加一项就会把索引挤偏
                const renameAct = Array.from(document.querySelectorAll('#styleModal .act-btn'))
                    .find(b => b.textContent.trim() === '重命名');
                out.renameAct = !!renameAct;
                if (renameAct) renameAct.click();
                await wait(120);
                const renInput = document.getElementById('styleRenameInput');
                if (renInput) {
                    renInput.value = '改名后风格';
                    const saveAct = document.querySelector('#styleModal .act-btn.primary');
                    if (saveAct) saveAct.click();
                }
                await wait(180);
                const stored = JSON.parse(localStorage.getItem('qfm_styles') || '[]');
                // 之前运行留下的自建风格可能排在前面，按改后的名字找
                const hit = stored.find((s) => s && s.name === '改名后风格');
                out.renamed = hit && hit.name;
            }
            const qEl = document.getElementById('styleQuery');
            qEl.value = '改名后';
            qEl.dispatchEvent(new Event('input', { bubbles: true }));
            await wait(180);
            out.mineVisible = document.querySelectorAll('.style-cell[data-mine="1"]:not([hidden])').length;
            out.allVisible = document.querySelectorAll('.style-cell:not([hidden])').length;
            const allCards = document.querySelectorAll('.style-cell[data-q]').length;
            out.searchCount = (document.getElementById('styleCount').textContent || '').trim();
            out.countMatches = out.searchCount === (out.allVisible + ' / ' + allCards + ' 款');
            out.emptyHidden = document.getElementById('styleEmpty').hidden;
            document.querySelector('[data-tab="crop"]').click();
            await wait(100);
            document.querySelector('[data-tab="style"]').click();
            await wait(180);
            out.afterReRender = document.querySelectorAll('.style-cell:not([hidden])').length;
            out.queryKept = document.getElementById('styleQuery').value;

            // 8) 首页返回键：已在首页时滚回顶部
            document.querySelector('[data-page="home"]').click();
            await wait(120);
            const sc = document.getElementById('homeScroll');
            if (sc) sc.scrollTop = 300;
            out.scrollBefore = sc ? sc.scrollTop : -1;
            document.getElementById('btnBack').click();
            await wait(500);
            out.scrollAfter = sc ? sc.scrollTop : -1;
            out.stillHome = document.getElementById('app').dataset.page === 'home';

            // 9) 自定义 Logo 导入：PNG 保留透明、落到画布与本机池、预览可见
            document.querySelector('#tabbar [data-page="edit"]').click();
            await wait(160);
            document.querySelector('[data-tab="edit"]').click();
            await wait(160);
            document.querySelector('[data-edit-sub="element"]').click();
            await wait(200);
            out.importBtn = !!document.getElementById('btnImportLogo');
            const lm = document.createElement('canvas'); lm.width = 240; lm.height = 80;
            const lg = lm.getContext('2d');
            lg.clearRect(0, 0, 240, 80);
            lg.fillStyle = '#e01b22'; lg.fillRect(20, 10, 200, 60);
            window.qfsNative.pickImages = async () => [{ el: lm, name: 'my-mark.png', w: 240, h: 80, grade: null }];
            const beforeLogos = (window.App.template.logoElements || []).length;
            if (out.importBtn) document.getElementById('btnImportLogo').click();
            await wait(650);
            const logos = window.App.template.logoElements || [];
            const last = logos[logos.length - 1];
            out.logoCount = logos.length - beforeLogos;
            out.logoName = last && last.name;
            out.logoPng = !!(last && String(last.dataUrl || '').startsWith('data:image/png'));
            out.logoPool = JSON.parse(localStorage.getItem('qfs_custom_icons') || '[]').some(x => x.name === 'my-mark');
            out.logoChip = !!document.querySelector('[data-el-key^="logo"]');
            const cv = document.getElementById('previewCanvas');
            const px = cv.getContext('2d').getImageData(Math.round(cv.width / 2), Math.round(cv.height / 2), 1, 1).data;
            out.logoPixel = px[0] > 150 && px[1] < 90 && px[2] < 90;

            // 10) 批量导入 Logo：只进本机池，点缩略图再加到画面；长按可删
            out.batchBtn = !!document.getElementById('btnBatchLogo');
            localStorage.removeItem('qfs_custom_icons');
            const beforeCanvas = (window.App.template.logoElements || []).length;
            const mkLogo = (color, name) => {
                const c = document.createElement('canvas'); c.width = 240; c.height = 120;
                const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(30, 20, 180, 80);
                return { el: c, name, w: 240, h: 120, grade: null };
            };
            window.qfsNative.pickImages = async () => [
                mkLogo('#e01b22', 'batch-a.png'), mkLogo('#1b8fe0', 'batch-b.png'), mkLogo('#1bc04a', 'batch-c.png')
            ];
            document.getElementById('btnBatchLogo').click();
            await wait(1800);
            const poolAfter = JSON.parse(localStorage.getItem('qfs_custom_icons') || '[]');
            out.batchAdded = poolAfter.length;
            out.batchPoolItems = document.querySelectorAll('[data-pool-logo]').length;
            out.batchCanvasSame = (window.App.template.logoElements || []).length === beforeCanvas;
            out.batchToast = (document.getElementById('toast') || {}).textContent || '';
            const poolBtns = document.querySelectorAll('[data-pool-logo]');
            const target = poolBtns[poolBtns.length - 1];
            const beforeAdd = (window.App.template.logoElements || []).length;
            if (target) target.click();
            await wait(700);
            const list = window.App.template.logoElements || [];
            const added = list[list.length - 1];
            out.poolAddCount = list.length - beforeAdd;
            out.poolAddName = added && added.name;
            out.poolAddPng = !!(added && String(added.dataUrl || '').startsWith('data:image/png'));
            const again = document.querySelectorAll('[data-pool-logo]');
            const lastPool = again[again.length - 1];
            if (lastPool) {
                lastPool.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 92, pointerType: 'touch', button: 0 }));
                await wait(760);
                out.batchDeleteModal = !!document.querySelector('#styleModal');
                const cancel = Array.from(document.querySelectorAll('#styleModal [data-modal-act]')).find(b => /取消/.test(b.textContent));
                if (cancel) cancel.click();
                await wait(200);
            }

            // 11) 从 ZIP / Eaglepack 直读：解包、按完整名去重、优先 PNG
            out.zipBtn = !!document.getElementById('btnZipLogo');
            const b64Bytes = (url) => {
                const s = atob(String(url).split(',')[1] || '');
                const a = new Uint8Array(s.length);
                for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
                return a;
            };
            const concat = (arrs) => {
                const len = arrs.reduce((n, a) => n + a.length, 0);
                const outb = new Uint8Array(len);
                let at = 0;
                arrs.forEach((a) => { outb.set(a, at); at += a.length; });
                return outb;
            };
            const buildZip = (files) => {
                const enc = new TextEncoder();
                const locals = [], centrals = [];
                let offset = 0;
                files.forEach((f) => {
                    const name = enc.encode(f.name);
                    const data = f.data;
                    const local = new Uint8Array(30 + name.length + data.length);
                    const ld = new DataView(local.buffer);
                    ld.setUint32(0, 0x04034b50, true);
                    ld.setUint16(4, 20, true); ld.setUint16(6, 0x800, true);
                    ld.setUint16(8, 0, true);
                    ld.setUint32(18, data.length, true); ld.setUint32(22, data.length, true);
                    ld.setUint16(26, name.length, true);
                    local.set(name, 30); local.set(data, 30 + name.length);
                    locals.push(local);
                    const c = new Uint8Array(46 + name.length);
                    const cd = new DataView(c.buffer);
                    cd.setUint32(0, 0x02014b50, true);
                    cd.setUint16(4, 20, true); cd.setUint16(6, 20, true);
                    cd.setUint16(8, 0x800, true); cd.setUint16(10, 0, true);
                    cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
                    cd.setUint16(28, name.length, true);
                    cd.setUint32(42, offset, true);
                    c.set(name, 46);
                    centrals.push(c);
                    offset += local.length;
                });
                const cd = concat(centrals);
                const eocd = new Uint8Array(22);
                const ed = new DataView(eocd.buffer);
                ed.setUint32(0, 0x06054b50, true);
                ed.setUint16(8, files.length, true); ed.setUint16(10, files.length, true);
                ed.setUint32(12, cd.length, true); ed.setUint32(16, offset, true);
                return concat([...locals, cd, eocd]).buffer;
            };
            const mkZipLogo = (color) => {
                const c = document.createElement('canvas'); c.width = 80; c.height = 40;
                const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(10, 5, 60, 30);
                return b64Bytes(c.toDataURL('image/png'));
            };
            const zipBuffer = buildZip([
                { name: 'pack.json', data: new TextEncoder().encode('{}') },
                { name: 'icon-a.svg', data: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#e01b22"/></svg>') },
                { name: 'icon-a.png', data: mkZipLogo('#e01b22') },
                { name: 'icon-b.png', data: mkZipLogo('#1b8fe0') }
            ]);
            localStorage.removeItem('qfs_custom_icons');
            const beforeZipCanvas = (window.App.template.logoElements || []).length;
            window.qfsNative.pickZip = async () => ({ name: 'test.eaglepack', buffer: zipBuffer });
            document.getElementById('btnZipLogo').click();
            await wait(1600);
            const zipPool = JSON.parse(localStorage.getItem('qfs_custom_icons') || '[]');
            out.zipPool = zipPool.length;
            out.zipNames = zipPool.map((x) => x.name);
            out.zipItems = document.querySelectorAll('[data-pool-logo]').length;
            out.zipToast = (document.getElementById('toast') || {}).textContent || '';
            out.zipCanvasSame = (window.App.template.logoElements || []).length === beforeZipCanvas;
        } catch (e) { out.err = String(e && e.stack || e); }
        return out;
    })()`);

    check(!r.err && r.fxRows && r.fxBefore && r.fxBefore[0] === 'green' && r.fxBefore[1] === 90
        && r.fxAfter && r.fxAfter[0] === 'warm' && r.fxAfter[1] === 225
        && r.fxAfter[2] === 0 && r.fxAfter[3] === 0,
        '效果重置：漏光类型与角度一并复位', JSON.stringify({ before: r.fxBefore, after: r.fxAfter, err: r.err }));
    check(!r.err && /未就绪/.test(r.guardToast || ''),
        '重置调色：模块未就绪时明确提示', JSON.stringify({ toast: r.guardToast, err: r.err }));
    check(!r.err && /铺满/.test(r.fillToast || ''),
        '一键铺满：已满时给出反馈', JSON.stringify({ toast: r.fillToast, err: r.err }));
    check(!r.err && /正在导出/.test(r.exportingToast || '') && /已取消/.test(r.cancelToast || '')
        && r.savesAfterCancel <= 1 && r.savesAfterRetry > r.savesAfterCancel,
        '切图导出：可取消且取消后可重新导出',
        JSON.stringify({ start: r.exportingToast, cancel: r.cancelToast, saves: r.savesAfterCancel, retry: r.savesAfterRetry, err: r.err }));
    check(!r.err && /我的 → 从分享码导入/.test(r.shareNote || ''),
        '分享码文案指向真实入口', JSON.stringify({ note: r.shareNote, err: r.err }));
    // 「最近使用」会重复露出已用过的预设，所以这里只要求不少于全部目录
    check(!r.err && r.tagSections >= r.homeTags && r.homePresets >= r.wallItems && r.wallItems > 80,
        '首页风格目录：全部分类与全部预设都露出',
        JSON.stringify({ tags: r.tagSections + '/' + r.homeTags, cards: r.homePresets + '/' + r.wallItems, err: r.err }));
    check(!r.err && /没有选到照片/.test(r.avatarToast || ''),
        '头像选图取消后不再静默', JSON.stringify({ toast: r.avatarToast, err: r.err }));
    check(!r.err && r.mineVisible === 1 && r.allVisible === 1 && r.countMatches && r.emptyHidden,
        '风格搜索：能搜到自建风格且计数一致',
        JSON.stringify({ mine: r.mineVisible, all: r.allVisible, count: r.searchCount, err: r.err }));
    check(!r.err && r.renameCard && r.renameAct && r.renamed === '改名后风格',
        '我的风格：长按可重命名', JSON.stringify({ card: r.renameCard, act: r.renameAct, name: r.renamed, err: r.err }));
    check(!r.err && r.afterReRender === r.allVisible && r.queryKept === '改名后',
        '风格搜索：切走再回来仍保持筛选',
        JSON.stringify({ after: r.afterReRender, query: r.queryKept, err: r.err }));
    check(!r.err && r.scrollBefore > 0 && r.scrollAfter === 0 && r.stillHome,
        '首页返回键：滚回顶部且不跳页',
        JSON.stringify({ before: r.scrollBefore, after: r.scrollAfter, home: r.stillHome, err: r.err }));
    check(!r.err && r.importBtn && r.logoCount === 1 && r.logoName === 'my-mark'
        && r.logoPng && r.logoPool && r.logoChip && r.logoPixel,
        'Logo 导入：PNG 保留透明、落到画布与本机池、预览可见',
        JSON.stringify({ btn: r.importBtn, count: r.logoCount, name: r.logoName, png: r.logoPng,
            pool: r.logoPool, chip: r.logoChip, px: r.logoPixel, err: r.err }));
    check(!r.err && r.batchBtn && r.batchAdded === 3 && r.batchPoolItems === 3
        && r.batchCanvasSame && r.poolAddCount === 1 && /^batch-/.test(r.poolAddName || '')
        && r.poolAddPng && r.batchDeleteModal,
        '批量导入 Logo：只入池、点缩略图加画面、长按可删',
        JSON.stringify({ btn: r.batchBtn, added: r.batchAdded, items: r.batchPoolItems,
            canvasSame: r.batchCanvasSame, add: r.poolAddCount, name: r.poolAddName,
            png: r.poolAddPng, delModal: r.batchDeleteModal, toast: r.batchToast, err: r.err }));
    check(!r.err && r.zipBtn && r.zipPool === 2
        && (r.zipNames || []).indexOf('icon-a') >= 0 && (r.zipNames || []).indexOf('icon-b') >= 0
        && r.zipItems === 2 && r.zipCanvasSame && /2 个/.test(r.zipToast || ''),
        'ZIP / Eaglepack：解包按完整名去重、优先 PNG、只入池',
        JSON.stringify({ btn: r.zipBtn, pool: r.zipPool, names: r.zipNames, items: r.zipItems,
            canvasSame: r.zipCanvasSame, toast: r.zipToast, err: r.err }));
    check(errors.length === 0, '细节流程无脚本异常', errors.slice(0, 3).join(' / '));

    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
