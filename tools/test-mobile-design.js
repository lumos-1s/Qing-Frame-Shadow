'use strict';
// 手机版「首页分类筛选 + 设计室」专项。用法：node tools/run-electron.js tools/test-mobile-design.js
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
    const savedStyles = await exec("localStorage.getItem('qfm_styles')");
    await exec("localStorage.removeItem('qfm_styles')");
    // 页面加载时已经把本机旧风格读进内存；只清 localStorage 不够，
    // 重载一次才能从「1 个风格」的干净状态开始，避免被其他用例的存档污染。
    await new Promise((resolve) => {
        win.webContents.once('did-finish-load', resolve);
        win.webContents.reload();
    });
    for (let i = 0; i < 100; i++) { if (await exec('!!window.QF_MOBILE_READY')) break; await new Promise((r) => setTimeout(r, 100)); }

    const r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        try {
            // 1) 导航四项 + 首页分类条
            out.nav = Array.from(document.querySelectorAll('#tabbar .nav-item')).map(b => b.dataset.page);
            out.tags = document.querySelectorAll('#homeTags [data-home-tag]').length;
            out.allSections = document.querySelectorAll('#homeSections .home-section').length;
            out.allCards = document.querySelectorAll('#homeSections .home-card').length;
            // 两列网格：第一张卡宽度应接近容器一半
            const firstCard = document.querySelector('#homeSections .home-card');
            const scrollW = document.getElementById('homeScroll').clientWidth;
            out.cardW = firstCard ? Math.round(firstCard.getBoundingClientRect().width) : 0;
            out.halfW = Math.round((scrollW - 32 - 12) / 2);
            out.grid = !!document.querySelector('#homeSections .home-grid');

            // 2) 选一个分类：只剩一个 section，卡片数等于该分类
            const tagBtn = Array.from(document.querySelectorAll('[data-home-tag]'))
                .find(b => !['all', 'recent', 'mine'].includes(b.dataset.homeTag));
            out.tag = tagBtn && tagBtn.dataset.homeTag;
            if (tagBtn) tagBtn.click();
            await wait(240);
            out.tagSections = document.querySelectorAll('#homeSections .home-section').length;
            out.tagCards = document.querySelectorAll('#homeSections .home-card').length;
            out.tagActive = (document.querySelector('[data-home-tag].active') || {}).dataset?.homeTag || '';
            document.querySelector('[data-home-tag="all"]').click();
            await wait(240);
            out.backSections = document.querySelectorAll('#homeSections .home-section').length;

            // 3) 设计室：空态四段 + 保存入口
            document.querySelector('#tabbar [data-page="design"]').click();
            await wait(300);
            out.page = document.getElementById('app').dataset.page;
            out.hdr = document.getElementById('hdrName').textContent;
            out.designSections = document.querySelectorAll('#designBody .home-section').length;
            out.designEmpty = document.querySelectorAll('#designBody .design-empty').length;
            out.hasSave = !!document.getElementById('btnDesignSave');

            // 4) 存一个风格 → 设计室出现卡片
            const c = document.createElement('canvas'); c.width = 400; c.height = 300;
            const g = c.getContext('2d'); g.fillStyle = '#678'; g.fillRect(0, 0, 400, 300);
            c.naturalWidth = 400; c.naturalHeight = 300; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 'd.jpg', w: 400, h: 300, grade: null }];
            document.getElementById('btnPick').click();
            await wait(420);
            document.getElementById('btnSaveStyle').click();
            await wait(120);
            const ni = document.getElementById('styleNameInput');
            if (ni) {
                ni.value = '设计室测试';
                document.querySelector('#styleModal .act-btn.primary').click();
                await wait(240);
            }
            document.querySelector('#tabbar [data-page="design"]').click();
            await wait(280);
            out.myCards = document.querySelectorAll('[data-design-my]').length;
            out.myName = (document.querySelector('[data-design-my] .home-card-name') || {}).textContent || '';
            out.sum = (document.getElementById('designSum') || {}).textContent || '';
            out.photoThumbs = document.querySelectorAll('[data-design-photo]').length;

            // 5) 点卡片套用 → 回到编辑页，风格墙显示我的风格
            const my = document.querySelector('[data-design-my]');
            if (my) my.click();
            await wait(320);
            out.afterApplyPage = document.getElementById('app').dataset.page;
            out.tplName = String((window.App.template || {}).templateName || '');
            out.myVisible = document.querySelectorAll('[data-my-style]:not([hidden])').length;

            // 6) 我的页入口指向设计室
            document.querySelector('#tabbar [data-page="mine"]').click();
            await wait(220);
            document.getElementById('mineDesignRow').click();
            await wait(260);
            out.viaMine = document.getElementById('app').dataset.page;
        } catch (e) { out.err = String((e && e.stack) || e); }
        return out;
    })()`);

    check(!r.err, '脚本无异常', r.err);
    check(JSON.stringify(r.nav) === JSON.stringify(['home', 'design', 'edit', 'mine']),
        '底部导航四项：首页/设计室/编辑/我的', JSON.stringify(r.nav));
    check(r.tags >= 10, '首页分类条渲染', String(r.tags));
    check(r.grid, '首页分区改用两列网格');
    check(Math.abs(r.cardW - r.halfW) <= 6, '网格卡宽约等于半列', `${r.cardW} vs ${r.halfW}`);
    check(r.allSections >= 3 && r.allCards > 80, '默认显示完整目录', `${r.allSections} 段 / ${r.allCards} 张`);
    check(r.tagSections === 1 && r.tagCards > 0, '选分类后只显示该分类', `${r.tagSections} 段 / ${r.tagCards} 张`);
    check(r.tagActive === r.tag, '分类 chip 高亮', r.tagActive);
    check(r.backSections === r.allSections, '回到全部恢复完整目录', String(r.backSections));
    check(r.page === 'design' && r.hdr === '设计室', '设计室可进入', `${r.page}/${r.hdr}`);
    check(r.designSections === 4, '设计室四个分区', String(r.designSections));
    check(r.designEmpty >= 3 && r.hasSave, '空态有引导 + 保存入口');
    check(r.myCards === 1 && r.myName === '设计室测试', '保存的风格出现在设计室', `${r.myCards}/${r.myName}`);
    check(/1 个风格/.test(r.sum), '设计室摘要统计', r.sum);
    check(r.photoThumbs === 1, '照片库显示缩略图', String(r.photoThumbs));
    check(r.afterApplyPage === 'edit' && r.tplName === '设计室测试',
        '设计室套用后回到编辑页', `${r.afterApplyPage}/${r.tplName}`);
    check(r.myVisible >= 1, '套用后风格墙能看到我的风格', String(r.myVisible));
    check(r.viaMine === 'design', '我的页入口进设计室', r.viaMine);

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    await exec(`(() => {
        const s = ${JSON.stringify(savedStyles)};
        if (s == null) localStorage.removeItem('qfm_styles'); else localStorage.setItem('qfm_styles', s);
    })()`);
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
});
