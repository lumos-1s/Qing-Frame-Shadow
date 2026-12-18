// 自由画板（board）验证：画板渲染 / 照片框命中·拖动·缩放·旋转·删除·复制
// 走真实 App 实例，直接调引擎与元素系统方法，断言几何与像素。
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
protocol.registerSchemesAsPrivileged([
    { scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);
ipcMain.handle('list-presets', () => fs.readdirSync(path.join(ROOT, 'shared', 'presets')).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, '')));
ipcMain.handle('load-preset', (_e, n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'presets', n + '.json'), 'utf8')));
for (const c of ['list-logos', 'list-textures', 'list-templates']) ipcMain.handle(c, () => []);
ipcMain.handle('get-prefs', () => ({}));
ipcMain.handle('get-user', () => null);
ipcMain.handle('save-prefs', () => ({ ok: true }));
for (const c of ['open-image', 'open-images', 'open-sticker-image', 'import-template', 'open-qfs', 'save-template', 'load-template', 'delete-template', 'rename-template', 'export-template', 'export-qfs', 'save-user', 'logout-user', 'read-exif']) {
    ipcMain.handle(c, () => (c.startsWith('open') ? { canceled: true } : { ok: true }));
}

const CHECK = `
async () => {
    const App = window.App;
    await App.loadPresets();
    const out = [];
    const T = (label, ok, got, expect) => out.push({ label, ok: !!ok, got: String(got == null ? '' : got), expect: String(expect == null ? '' : expect) });
    const near = (a, b, tol) => Math.abs(a - b) <= (tol == null ? 0.002 : tol);

    const mkImg = (name, w, h, color) => {
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h);
        Object.defineProperty(c, 'naturalWidth', { value: w });
        Object.defineProperty(c, 'naturalHeight', { value: h });
        return { name, el: c, thumb: null, _grade: null };
    };

    const im1 = mkImg('a.jpg', 1200, 800, '#ff0000');
    const im2 = mkImg('b.jpg', 800, 1200, '#0000ff');
    App.images = [im1, im2];
    App.image = im1;
    App.currentIdx = 0;
    App.template = App.defaultTemplate();
    App.displayMax = 1200;
    App.selectedEls = [];

    // ── ① 进入画板 ──
    App.setBoardMode(true);
    const bd = App.template.board;
    T('进入画板：board.enabled=1', bd && bd.enabled === 1, bd && bd.enabled, 1);
    T('首个照片框自动加入', bd && bd.frames.length === 1, bd && bd.frames.length, 1);
    T('进入设计室：照片抽屉入口与抽屉都露出',
        !document.getElementById('sideTabPhoto').hidden && App._sideMode === 'photo'
        && !document.getElementById('sidePhotoBody').hidden
        && document.getElementById('photoLibGrid').children.length === 2,
        [document.getElementById('sideTabPhoto').hidden, App._sideMode,
            document.getElementById('sidePhotoBody').hidden,
            document.getElementById('photoLibGrid').children.length].join('/'), 'false/photo/false/2');

    // ── ② 画板渲染：4:5 比例 + 底色 ──
    window.__render(App, false);
    const cv = App.dom.canvas;
    const ratio = cv.width / cv.height;
    T('画板 4:5 画布比例', near(ratio, 0.8, 0.02), ratio.toFixed(3), '0.800');
    {
        const g = cv.getContext('2d');
        const px = g.getImageData(4, 4, 1, 1).data;
        T('画板底色为白', px[0] > 245 && px[1] > 245 && px[2] > 245, [px[0], px[1], px[2]].join(','), '255,255,255');
    }
    // 框中心应是照片的红色
    {
        const f = bd.frames[0];
        const g = cv.getContext('2d');
        const px = g.getImageData(Math.round((f.x + f.w / 2) * cv.width), Math.round((f.y + f.h / 2) * cv.height), 1, 1).data;
        T('照片框渲染出照片像素(红)', px[0] > 200 && px[1] < 60 && px[2] < 60, [px[0], px[1], px[2]].join(','), '≈255,0,0');
    }

    // ── ③ 命中 / 添加第二张 ──
    {
        const f = bd.frames[0];
        const pt = { x: (f.x + f.w / 2) * cv.width, y: (f.y + f.h / 2) * cv.height };
        const hit = App.hitTestFrames(pt);
        T('命中照片框', hit && hit.kind === 'frame' && hit.obj === f, hit && hit.kind, 'frame');
        T('空白处不命中', App.hitTestFrames({ x: 1, y: 1 }) === null, App.hitTestFrames({ x: 1, y: 1 }), 'null');
        const f2 = App.boardAddFrame(1);
        T('添加第二张照片框', bd.frames.length === 2 && App.selectedEls[0].obj === f2, bd.frames.length, 2);
        // 设计室里重排照片（抽屉 / 胶片条拖拽）：照片框存的下标必须跟着重映射，不能换错图
        {
            const before = bd.frames.map(f => f.imageIndex).join(',');
            App.reorderImages(0, 1);
            const moved = bd.frames.map(f => f.imageIndex).join(',');
            App.reorderImages(1, 0);
            const back = bd.frames.map(f => f.imageIndex).join(',');
            T('照片换序后设计室照片框下标同步重映射',
                before !== moved && back === before && moved === '1,0',
                before + '→' + moved + '→' + back, '0,1→1,0→0,1');
        }
        window.__render(App, false);
        const g = cv.getContext('2d');
        const px2 = g.getImageData(Math.round((f2.x + f2.w / 2) * cv.width), Math.round((f2.y + f2.h / 2) * cv.height), 1, 1).data;
        T('第二张框渲染出蓝图', px2[2] > 200 && px2[0] < 60, [px2[0], px2[1], px2[2]].join(','), '≈0,0,255');
    }

    // ── ④ 拖动 ──
    {
        const f = bd.frames[1];
        const cw = cv.width, ch = cv.height;
        const x0 = (f.x + f.w / 2) * cw, y0 = (f.y + f.h / 2) * ch;
        const beforeX = f.x, beforeY = f.y;
        App.moveElement({ kind: 'frame', ref: f, x: x0, y: y0 }, x0 + 0.1 * cw, y0 - 0.05 * ch);
        T('拖动：x 右移 10%', near(f.x - beforeX, 0.1), (f.x - beforeX).toFixed(4), '0.100');
        T('拖动：y 上移 5%', near(f.y - beforeY, -0.05), (f.y - beforeY).toFixed(4), '-0.0500');
    }

    // ── ⑤ 缩放（拖角绕中心等比） ──
    {
        const f = bd.frames[1];
        App.selectedEls = [{ kind: 'frame', obj: f }];
        const cw = cv.width, ch = cv.height;
        const cx = (f.x + f.w / 2) * cw, cy = (f.y + f.h / 2) * ch;
        const w0 = f.w, h0 = f.h;
        const p0 = { x: cx + f.w * cw / 2, y: cy + f.h * ch / 2 };
        const p1 = { x: cx + (p0.x - cx) * 1.5, y: cy + (p0.y - cy) * 1.5 };
        const rs = App.beginResize(p0);
        App.applyResize(p1);
        T('缩放：宽高同时 ×1.5', near(f.w / w0, 1.5, 0.05) && near(f.h / h0, 1.5, 0.05), (f.w / w0).toFixed(3) + ',' + (f.h / h0).toFixed(3), '1.5,1.5');
        const dxc = (f.x + f.w / 2) * cw - cx, dyc = (f.y + f.h / 2) * ch - cy;
        T('缩放：中心不动', Math.abs(dxc) < 1.5 && Math.abs(dyc) < 1.5, dxc.toFixed(2) + ',' + dyc.toFixed(2), '≈0,0');
        App._resizeEl = null;
    }

    // ── ⑥ 旋转 ──
    {
        const f = bd.frames[1];
        const cw = cv.width, ch = cv.height;
        const cx = (f.x + f.w / 2) * cw, cy = (f.y + f.h / 2) * ch;
        App.selectedEls = [{ kind: 'frame', obj: f }];
        const r0 = App.beginRotate({ x: cx, y: cy - 100 });
        App.applyRotate({ x: cx + 100, y: cy }, false);
        App._rotEl = null;
        T('旋转：+90°', near(((f.rot % 360) + 360) % 360, 90, 1), f.rot, '90');
        f.rot = 0;
    }

    // ── ⑦ 图层列表 ──
    {
        App.refreshElList();
        const txt = (App.$('elList') || {}).textContent || '';
        T('图层列表含照片框', txt.indexOf('照片框') >= 0 && txt.indexOf('照片 1') >= 0, txt.slice(0, 60), '含 照片框/照片 1');
    }

    // ── ⑧ 删除 / 复制粘贴 ──
    {
        const n0 = bd.frames.length;
        const f = bd.frames[bd.frames.length - 1];
        App.selectedEls = [{ kind: 'frame', obj: f }];
        App.deleteElement();
        T('删除照片框', bd.frames.length === n0 - 1, bd.frames.length, n0 - 1);
        App.selectedEls = [{ kind: 'frame', obj: bd.frames[0] }];
        App.copyElement();
        App.pasteElement();
        T('复制粘贴照片框', bd.frames.length === n0 && bd.frames[bd.frames.length - 1].x !== bd.frames[0].x, bd.frames.length, n0);
        App.selectedEls = [{ kind: 'frame', obj: bd.frames[bd.frames.length - 1] }];
        App.deleteElement();
    }

    // ── ⑨ 层级（置顶 / 置底） ──
    {
        const f0 = bd.frames[0];
        App.selectedEls = [{ kind: 'frame', obj: f0 }];
        App.boardMoveFrameZ('top');
        const top = bd.frames.slice().sort((a, b) => (a.z || 0) - (b.z || 0)).pop();
        T('照片框置顶', top === f0, top === f0 ? 'f0' : 'other', 'f0');
        App.boardMoveFrameZ('bottom');
        const bot = bd.frames.slice().sort((a, b) => (a.z || 0) - (b.z || 0))[0];
        T('照片框置底', bot === f0, bot === f0 ? 'f0' : 'other', 'f0');
    }

    // ── ⑩ 撤销 ──
    {
        const n0 = bd.frames.length;
        App.boardAddFrame(0);
        const n1 = App.template.board.frames.length;
        App.undo();
        const n2 = App.template.board.frames.length;
        T('撤销能回退照片框', n1 === n0 + 1 && n2 === n0, n0 + '→' + n1 + '→' + n2, n0 + '→' + (n0 + 1) + '→' + n0);
    }

    // ── ⑪ 与拼图互斥 ──
    {
        App.setBoardMode(false);
        T('退出画板 enabled=0', App.template.board.enabled === 0, App.template.board.enabled, 0);
        T('退出设计室：照片抽屉入口收起，素材栏还原',
            document.getElementById('sideTabPhoto').hidden && document.getElementById('sidePhotoBody').hidden
            && App._sideMode === 'border',
            [document.getElementById('sideTabPhoto').hidden, document.getElementById('sidePhotoBody').hidden, App._sideMode].join('/'),
            'true/true/border');
        App.template.puzzle.enabled = 1;
        App.setBoardMode(true);
        T('进入画板自动退拼图', App.template.puzzle.enabled === 0 && App.template.board.enabled === 1,
            'puzzle=' + App.template.puzzle.enabled + ' board=' + App.template.board.enabled, 'puzzle=0 board=1');
        T('再进设计室：照片抽屉入口重新露出',
            !document.getElementById('sideTabPhoto').hidden && App._sideMode === 'photo',
            [document.getElementById('sideTabPhoto').hidden, App._sideMode].join('/'), 'false/photo');
    }

    // ── ⑫ 画布底色 / 比例切换 ──
    {
        App.template.board.bgColor = '#00ff00';
        App.template.board.ratio = '1:1';
        window.__render(App, false);
        const g = App.dom.canvas.getContext('2d');
        const px = g.getImageData(4, 4, 1, 1).data;
        T('画板底色跟随设置(绿)', px[1] > 200 && px[0] < 60 && px[2] < 60, [px[0], px[1], px[2]].join(','), '≈0,255,0');
        T('画板比例切 1:1', near(App.dom.canvas.width / App.dom.canvas.height, 1, 0.02), (App.dom.canvas.width / App.dom.canvas.height).toFixed(3), '1.000');
    }

    // ── ⑬ 框内取景（cover / contain / zoom） ──
    {
        App.template.board.ratio = '4:5';
        const f = App.template.board.frames[0];
        f.fit = 'contain'; f.zoom = 1.2; f.offsetX = 0.1; f.offsetY = -0.1;
        let ok = true;
        try { window.__render(App, false); } catch (e) { ok = false; }
        T('框内取景参数渲染不报错', ok, ok ? 'ok' : 'throw', 'ok');
    }

    // ── ⑭ 比例切换：照片框等比适配（不变形、不丢相对位置） ──
    {
        App.template.board.frames = [];
        App.template.board.ratio = '4:5';
        App.selectedEls = [];
        const fa = App._boardFrameCreate(0, { x: 0.2, y: 0.25, w: 0.5 });
        fa.h = 0.4;
        const oldAspect = (fa.w * 1600) / (fa.h * 2000);
        const cx0 = fa.x + fa.w / 2, cy0 = fa.y + fa.h / 2;
        App.boardSetRatio('16:9');
        window.__render(App, false);
        const cvN = App.dom.canvas;
        T('比例切换：照片框像素宽高比不变',
            near((fa.w * cvN.width) / (fa.h * cvN.height), oldAspect, 0.02),
            ((fa.w * cvN.width) / (fa.h * cvN.height)).toFixed(4), oldAspect.toFixed(4));
        T('比例切换：框中心相对位置不变',
            near(fa.x + fa.w / 2, cx0, 0.005) && near(fa.y + fa.h / 2, cy0, 0.005),
            (fa.x + fa.w / 2).toFixed(4) + ',' + (fa.y + fa.h / 2).toFixed(4),
            cx0.toFixed(4) + ',' + cy0.toFixed(4));
        T('比例切换：画布变成 16:9', near(cvN.width / cvN.height, 16 / 9, 0.02),
            (cvN.width / cvN.height).toFixed(3), '1.778');
        const selR = App.$('cbBoardRatio');
        selR.value = '1:1';
        selR.dispatchEvent(new Event('change'));
        window.__render(App, false);
        const cvQ = App.dom.canvas;
        T('比例下拉切换也走等比适配',
            App.template.board.ratio === '1:1'
            && near((fa.w * cvQ.width) / (fa.h * cvQ.height), oldAspect, 0.03),
            App.template.board.ratio + '/' + ((fa.w * cvQ.width) / (fa.h * cvQ.height)).toFixed(4),
            '1:1/' + oldAspect.toFixed(4));
        App.boardSetRatio('4:5');
        window.__render(App, false);
    }

    // ── ⑮ 缩放吸附 / 旋转磁吸 ──
    {
        App.dom.stage.classList.add('has-img');
        App.template.board.frames = [];
        App.template.board.ratio = '4:5';
        const f1 = App._boardFrameCreate(0, { x: 0.3, y: 0.3, w: 0.3 });
        Object.assign(f1, { x: 0.3, y: 0.3, w: 0.3, h: 0.2, rot: 0 });
        App._boardFrameCreate(1, { x: 0.75, y: 0.6, w: 0.18 });
        App.refreshElList();
        window.__render(App, false);
        const cwS = App.dom.canvas.width, chS = App.dom.canvas.height;
        App.selectedEls = [{ kind: 'frame', obj: f1 }];
        const cx1 = (f1.x + f1.w / 2) * cwS, cy1 = (f1.y + f1.h / 2) * chS;
        const p0 = { x: cx1 + f1.w * cwS / 2, y: cy1 + f1.h * chS / 2 };
        // 目标：右边到 2/3 线还差约 2px 时松手前触发吸附
        const kR = 0.429 / 0.3;
        const p1 = { x: cx1 + (p0.x - cx1) * kR, y: cy1 + (p0.y - cy1) * kR };
        App.beginResize(p0);
        App.applyResize(p1);
        T('缩放吸附：右边贴住画布 2/3 线', near(f1.x + f1.w, 2 / 3, 0.002),
            (f1.x + f1.w).toFixed(4), '0.6667');
        T('缩放吸附：宽高比保持', near(f1.w / f1.h, 0.3 / 0.2, 0.03),
            (f1.w / f1.h).toFixed(3), '1.500');
        T('缩放吸附：参考线亮起',
            !!App._aiGuides && App._aiGuides.some(g => g.axis === 'v' && near(g.pos, cwS * 2 / 3, 1)),
            JSON.stringify(App._aiGuides || []), 'v@2/3');
        App._resizeEl = null; App._aiGuides = null; App._aiSnap = null;

        const cxR = (f1.x + f1.w / 2) * cwS, cyR = (f1.y + f1.h / 2) * chS;
        f1.rot = 0;
        App.selectedEls = [{ kind: 'frame', obj: f1 }];
        App.beginRotate({ x: cxR, y: cyR - 100 });
        const a87 = (-90 + 87) * Math.PI / 180;
        App.applyRotate({ x: cxR + Math.cos(a87) * 100, y: cyR + Math.sin(a87) * 100 }, false);
        T('旋转磁吸：87° 贴正到 90°', near(f1.rot, 90, 0.01), f1.rot, '90');
        App._rotEl = null;
        f1.rot = 0;
        App.beginRotate({ x: cxR, y: cyR - 100 });
        const a60 = (-90 + 60) * Math.PI / 180;
        App.applyRotate({ x: cxR + Math.cos(a60) * 100, y: cyR + Math.sin(a60) * 100 }, false);
        T('旋转磁吸：60° 不吸附', near(f1.rot, 60, 1), f1.rot, '≈60');
        App._rotEl = null; f1.rot = 0;
    }

    // ── ⑯ 替换选中照片框的照片 / 拖到画布落点建框 ──
    {
        App.template.board.frames = [];
        App.template.board.ratio = '4:5';
        App.selectedEls = [];
        const fa = App._boardFrameCreate(0, { x: 0.2, y: 0.2, w: 0.4 });
        Object.assign(fa, { x: 0.2, y: 0.25, w: 0.4, h: 0.3, rot: 15, radius: 0.12, z: 3 });
        fa.border = { color: '#ff00ff', width: 0.05 };
        fa.shadow = { enabled: 1, blur: 0.03, offsetY: 0.02, opacity: 0.5 };
        fa.zoom = 1.8; fa.offsetX = 0.2; fa.offsetY = -0.1;
        App.selectedEls = [{ kind: 'frame', obj: fa }];
        const n0 = App.template.board.frames.length;
        const geom0 = [fa.x, fa.y, fa.w, fa.h, fa.rot, fa.radius, fa.z, fa.border.color, fa.border.width, fa.shadow.opacity].join(',');
        const okRep = App.boardReplaceFrameImage(1);
        T('替换照片：不新增照片框',
            okRep && App.template.board.frames.length === n0 && App.template.board.frames[0].imageIndex === 1,
            App.template.board.frames.length + '/' + fa.imageIndex, n0 + '/1');
        const geom1 = [fa.x, fa.y, fa.w, fa.h, fa.rot, fa.radius, fa.z, fa.border.color, fa.border.width, fa.shadow.opacity].join(',');
        T('替换照片：位置与样式全部保留',
            geom1 === geom0 && fa.rot === 15 && fa.border.color === '#ff00ff',
            geom1 === geom0 ? '保留' : '被改动', '保留');
        T('替换照片：框内取景复位',
            fa.zoom === 1 && fa.offsetX === 0 && fa.offsetY === 0,
            [fa.zoom, fa.offsetX, fa.offsetY].join(','), '1,0,0');

        // 点照片库卡片：有选中框时换图而非新增，且选择不被清掉
        App.renderPhotoLibrary();
        const gridC = App.$('photoLibGrid');
        const card0 = gridC && gridC.children[0];
        if (card0) card0.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        T('点照片卡片：选中框时换图而不是新增',
            App.template.board.frames.length === n0 && fa.imageIndex === 0 && App.selectedEls.length === 1
            && App.selectedEls[0].obj === fa,
            App.template.board.frames.length + '/' + fa.imageIndex + '/' + App.selectedEls.length,
            n0 + '/0/1');

        if (!Array.isArray(App.batchSel)) App.batchSel = [];
        App.openPhotoCtxMenu({ preventDefault() {}, stopPropagation() {}, clientX: 100, clientY: 100 }, 1);
        const menu = document.querySelector('.ctx-menu');
        const mtxt = menu ? menu.textContent : '';
        App.closeCtx();
        T('照片右键菜单含设计室入口',
            mtxt.indexOf('替换选中照片框') >= 0 && mtxt.indexOf('加入设计室') >= 0,
            mtxt.slice(0, 40), '含替换/加入');

        // 拖到画布落点
        App.selectedEls = [];
        App.dom.stage.classList.add('has-img');
        window.__render(App, false);
        if (App.applyZoomStyle) App.applyZoomStyle();
        const cr = App.dom.canvas.getBoundingClientRect();
        T('画布可见（落点计算前提）', cr.width > 0 && cr.height > 0, cr.width + 'x' + cr.height, '>0');
        const dx = cr.left + cr.width * 0.5, dy = cr.top + cr.height * 0.28;
        const norm = App.boardDropNorm(0, dx, dy);
        T('落点换算：框中心对准指针',
            !!norm && near(norm.x + norm.w / 2, 0.5, 0.01) && near(norm.y + norm.h / 2, 0.28, 0.01),
            norm ? (norm.x + norm.w / 2).toFixed(3) + ',' + (norm.y + norm.h / 2).toFixed(3) : 'null',
            '0.5,0.28');
        const normEdge = App.boardDropNorm(0, cr.left + cr.width * 0.98, cr.top + cr.height * 0.5);
        T('落点贴边时整框收在画布内',
            !!normEdge && normEdge.x >= 0 && normEdge.x + normEdge.w <= 1.0001
            && near(normEdge.x + normEdge.w, 1, 0.01),
            normEdge ? (normEdge.x + normEdge.w).toFixed(4) : 'null', '1.0000');
        App.boardShowDropPreview(norm);
        const pv = document.getElementById('boardDropPreview');
        T('拖放预览框：显示且带尺寸',
            !!pv && !pv.hidden && pv.style.width !== '' && pv.style.height !== '',
            pv ? (pv.hidden ? 'hidden' : 'shown') + '/' + pv.style.width : 'none', 'shown/非空');
        App.boardHideDropPreview();
        T('拖放预览框：可收起', !pv || pv.hidden, pv ? pv.hidden : 'none', true);
        const nBefore = App.template.board.frames.length;
        const nf = App.boardAddFrameAt(0, dx, dy);
        T('拖到画布落点建框',
            !!nf && App.template.board.frames.length === nBefore + 1
            && near(nf.x + nf.w / 2, 0.5, 0.01) && near(nf.y + nf.h / 2, 0.28, 0.01),
            nf ? App.template.board.frames.length + '/' + (nf.x + nf.w / 2).toFixed(3) : 'null',
            (nBefore + 1) + '/0.5');
        T('落点新框自动选中且用对照片',
            !!nf && App.selectedEls.length === 1 && App.selectedEls[0].obj === nf && nf.imageIndex === 0,
            App.selectedEls.length + '/' + (nf ? nf.imageIndex : '-'), '1/0');
        T('画布外不产生落点', App.boardDropNorm(0, cr.left - 20, cr.top - 20) === null, 'null', 'null');
    }

    // ── ⑰ 对齐 / 分布 / 尺寸 ──
    {
        App.template.board.frames = [];
        App.template.board.ratio = '4:5';
        const a = App._boardFrameCreate(0, { x: 0, y: 0, w: 0.2 });
        const b2 = App._boardFrameCreate(0, { x: 0, y: 0, w: 0.2 });
        const c = App._boardFrameCreate(0, { x: 0, y: 0, w: 0.2 });
        Object.assign(a, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
        Object.assign(b2, { x: 0.35, y: 0.3, w: 0.2, h: 0.2 });
        Object.assign(c, { x: 0.7, y: 0.5, w: 0.2, h: 0.2 });
        const pick = (...fs) => { App.selectedEls = fs.map(obj => ({ kind: 'frame', obj })); };
        pick(a, b2, c);
        App.boardArrangeFrames('left');
        T('对齐：多选左对齐到选区最左',
            a.x === 0.1 && b2.x === 0.1 && c.x === 0.1, [a.x, b2.x, c.x].join(','), '0.1,0.1,0.1');
        pick(a);
        a.x = 0.2;
        App.boardArrangeFrames('hcenter');
        T('对齐：单选水平居中到画布', near(a.x + a.w / 2, 0.5, 1e-6), a.x + a.w / 2, '0.5');
        pick(a, b2, c);
        Object.assign(a, { x: 0.1, w: 0.2 });
        Object.assign(b2, { x: 0.3, w: 0.2 });
        Object.assign(c, { x: 0.8, w: 0.2 });
        App.boardArrangeFrames('dist-h');
        T('分布：水平等距（首尾不动）',
            near(b2.x - (a.x + a.w), c.x - (b2.x + b2.w), 1e-6)
            && near(a.x, 0.1, 1e-6) && near(c.x + c.w, 1.0, 1e-6),
            [a.x, b2.x, c.x].map(v => v.toFixed(4)).join(','), '0.1,0.45,0.8');
        a.w = 0.4; a.h = 0.3; b2.w = 0.2; b2.h = 0.1; c.w = 0.25; c.h = 0.2;
        const bCx1 = b2.x + b2.w / 2, cCy1 = c.y + c.h / 2;
        pick(a, b2, c);
        App.boardArrangeFrames('same-w');
        T('同宽：统一为首个框宽且中心不动',
            b2.w === 0.4 && c.w === 0.4 && near(b2.x + b2.w / 2, bCx1, 1e-6),
            [a.w, b2.w, c.w].join(','), '0.4,0.4,0.4');
        pick(a, b2, c);
        App.boardArrangeFrames('same-h');
        T('同高：统一为首个框高且中心不动',
            b2.h === 0.3 && c.h === 0.3 && near(c.y + c.h / 2, cCy1, 1e-6),
            [a.h, b2.h, c.h].join(','), '0.3,0.3,0.3');
        pick(a);
        App.boardArrangeFrames('fill');
        T('铺满画布：x/y=0 且 w/h=1',
            a.x === 0 && a.y === 0 && a.w === 1 && a.h === 1, [a.x, a.y, a.w, a.h].join(','), '0,0,1,1');
        a.imageIndex = 0; a.w = 0.5; a.h = 0.5; a.y = 0.3;
        pick(a);
        App.boardArrangeFrames('fit-photo');
        const expH = 0.5 * (4 / 5) / 1.5;
        T('适应照片：框高按原图比例重算',
            near(a.h, expH, 0.002) && near(a.y + a.h / 2, 0.55, 0.002), a.h.toFixed(4), expH.toFixed(4));
        pick(a, b2);
        T('等距少于 3 个被拒绝', App.boardArrangeFrames('dist-h') === false, 'false', 'false');
        pick(a, b2, c);
        App.syncFramePropsUI();
        T('对齐按钮可用态：多选时等距/同宽可用',
            App.$('btnFrameDistH').disabled === false && App.$('btnFrameSameW').disabled === false,
            App.$('btnFrameDistH').disabled + '/' + App.$('btnFrameSameW').disabled, 'false/false');
        pick(a);
        App.syncFramePropsUI();
        T('对齐按钮可用态：单选时等距/同宽禁用',
            App.$('btnFrameDistH').disabled === true && App.$('btnFrameSameW').disabled === true,
            App.$('btnFrameDistH').disabled + '/' + App.$('btnFrameSameW').disabled, 'true/true');
    }

    // 清理
    return out;
}
`;

function finish(code) { app.exit(code || 0); }

app.whenReady().then(async () => {
    protocol.handle('qflocal', (req) => {
        try { const u = new URL(req.url); const p = u.searchParams.get('p');
            if (!p || !fs.existsSync(p)) return new Response('NF', { status: 404 });
            return net.fetch(pathToFileURL(p).href);
        } catch (e) { return new Response('NF', { status: 404 }); }
    });
    const win = new BrowserWindow({
        width: 1400, height: 900, show: false,
        webPreferences: { preload: path.join(__dirname, 'preload-measure.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('  [renderer] ' + String(m).slice(0, 250)); });
    await win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));

    for (let i = 0; i < 120; i++) {
        if (await win.webContents.executeJavaScript('!!(window.App && window.App.dom && window.App.dom.canvas && window.App.presets)')) break;
        await new Promise(r => setTimeout(r, 250));
    }
    const r = await win.webContents.executeJavaScript(`(${CHECK})()`);
    let fail = 0;
    console.log('自由画板 · 照片框');
    console.log('─'.repeat(96));
    for (const x of r) {
        if (!x.ok) fail++;
        console.log(`  ${x.ok ? 'OK  ' : 'FAIL'} ${x.label.padEnd(26)} 实际=${x.got.padEnd(26)} 期望=${x.expect}`);
    }
    console.log('─'.repeat(96));
    console.log(fail ? `✖ ${fail}/${r.length} 项未通过` : `✓ 全部 ${r.length} 项通过`);
    finish(fail ? 1 : 0);
}).catch(e => { console.error(e); finish(1); });
