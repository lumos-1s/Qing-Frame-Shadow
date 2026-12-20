// 机型库三项体验优化的回归测试：中文品牌搜索 / 列表缩略图 / 库自检与失效修复。
// 纯 Node 断言，不依赖 Electron、也不依赖可能被手删的内置素材，接入 check:chain。
// 用法: node tools/test-device-ux.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { decodeImage } = require('./lib/image-decode.js');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? ' | ' + extra : ''));
    if (!ok) fails.push(label + (extra ? ': ' + extra : ''));
};

const panelSrc = read('src/renderer/js/app-device-panel.js');
const html = read('src/renderer/index.html');
const css = read('src/renderer/css/style.css');
const mainSrc = read('src/main/index.js');
const preloadSrc = read('src/main/preload.js');
const filesSrc = read('src/main/device-files.js');

// ── A. 中文品牌搜索 ──────────────────────────────────────────────
// 把面板挂进最小 sandbox，直接调它的三个判定函数，验证两个方向都通。
{
    const sandbox = { window: {}, console };
    vm.createContext(sandbox);
    vm.runInContext(panelSrc, sandbox, { filename: 'app-device-panel.js' });
    const App = sandbox.window.App;
    check(!!App && typeof App._deviceTextHit === 'function', 'A 面板已加载中文搜索判定');
    check(typeof App._deviceCnOf === 'function' && typeof App._deviceBrandLabel === 'function',
        'A 品牌中文映射函数存在');

    const ctx = Object.create(App);
    check(ctx._deviceBrandLabel('CANON') === '佳能', 'A CANON → 佳能');
    check(ctx._deviceBrandLabel('NIKON CORPORATION') === '尼康', 'A 多词品牌前缀匹配');
    check(ctx._deviceBrandLabel('OM SYSTEM') === '奥之心' || ctx._deviceBrandLabel('OM SYSTEM') === '奥林巴斯',
        'A 多词品牌 OM SYSTEM 命中', ctx._deviceBrandLabel('OM SYSTEM'));

    // 中文词要能命中英文 brand 的机型；英文词照旧命中，两个方向都不丢。
    const canon = { id: 'c1', name: 'CANON EOS R50', brand: 'CANON', model: 'EOS R50' };
    check(ctx._deviceTextHit(canon, '佳能', new Map()) === true, 'A 搜「佳能」命中英文 CANON 机型');
    check(ctx._deviceTextHit(canon, 'canon', new Map()) === true, 'A 搜「canon」照旧命中');
    const lumix = { id: 'p1', name: 'LUMIX S5M2', brand: 'PANASONIC', model: 'S5M2' };
    check(ctx._deviceTextHit(lumix, '松下', new Map()) === true, 'A 搜「松下」命中 LUMIX（型号别名）');
    const ilce = { id: 's1', name: 'ILCE-6400', brand: 'SONY', model: 'ILCE-6400' };
    check(ctx._deviceTextHit(ilce, '索尼', new Map()) === true, 'A 搜「索尼」命中 ILCE 别名');
    // 短词不能误伤：「奥之心」不该把含 OM 的 COMPACT 之类拉进来
    check(ctx._deviceCnOf({ brand: '', name: 'COMPACT', model: '' }).indexOf('奥之心') < 0,
        'A 短品牌词不参与包含匹配（无误伤）');

    // UI 接线：搜索框输入触发 renderDeviceList，品牌 chip 显示中文名
    check(html.indexOf('id="deviceSearch"') >= 0, 'A 搜索框在页面');
    check(panelSrc.indexOf("this._deviceFilter = search.value.trim().toLowerCase()") >= 0,
        'A 搜索输入接到列表筛选');
    check(panelSrc.indexOf('this._deviceBrandLabel(b) || b') >= 0, 'A 品牌 chip 用中文名渲染');
    check(panelSrc.indexOf('this._deviceCnOf(d)') >= 0, 'A 中文词进入搜索文本');
}

// ── B. 列表缩略图 ────────────────────────────────────────────────
{
    check(panelSrc.indexOf('img.loading = ') >= 0 || panelSrc.indexOf("img.loading = 'lazy'") >= 0,
        'B 卡片缩略图懒加载');
    check(panelSrc.indexOf('d.thumb') >= 0, 'B 卡片优先用缩略图');
    check(mainSrc.indexOf('DEVICE_THUMB_EDGE = 200') >= 0, 'B 主进程定义缩略图边长为 200px');
    check(mainSrc.indexOf('function deviceThumbOf') >= 0, 'B 缩略图生成函数存在');
    check(mainSrc.indexOf('dst.mtimeMs >= Math.max(src.mtimeMs, originMtime)') >= 0, 'B 素材/原件更新后缩略图自动过期重生成');
    check(mainSrc.indexOf("'-src.png'") >= 0 && mainSrc.indexOf("'-src.webp'") >= 0 && mainSrc.indexOf('from = origin') >= 0,
        'B 缩略图优先用原件生成（屏幕不挖洞）');
    check(mainSrc.indexOf('const thumb = thumbAbs') >= 0, 'B list-devices 回传缩略图路径');
    // 重框会原地重写缩略图，URL 不变时 Chromium 按旧缓存还图 → 列表看着没变。
    // 缩略图 URL 必须带 mtime 版本号（画布侧的 forgetImage 早有 ?v=，列表曾漏掉）。
    check(mainSrc.indexOf('thumbVer') >= 0 && mainSrc.indexOf("'?v='") >= 0 && mainSrc.indexOf("'&v='") >= 0,
        'B 缩略图 URL 带 mtime 版本号（重框后破图片缓存）');
    // 素材本身不能缩：8192 纸面导出时机身要 6500px 宽
    check(mainSrc.indexOf('素材本身不动') >= 0, 'B 原素材保持不变（注释锚点）');
    check(filesSrc.indexOf("stem + '-thumb.png'") >= 0, 'B 删除机型时清理缩略图');
}

// ── C. 库自检与失效修复 ────────────────────────────────────────────
{
    // 主进程收集问题
    check(mainSrc.indexOf('function findOrphanAssets') >= 0, 'C 孤儿素材检测存在');
    check(/readDeviceLib\([^)]*issues\)/.test(mainSrc) && mainSrc.indexOf('const report =') >= 0,
        'C 读库时收集坏条目');
    check(mainSrc.indexOf('return { builtin, user, hiddenCount: hidden.length, issues, orphans }') >= 0,
        'C list-devices 回传 issues 与 orphans');
    check(["'json'", "'layout'", "'asset'", "'src'"].every((k) => panelSrc.indexOf('case ' + k) >= 0),
        'C 体检覆盖 json/layout/asset/src 四类问题');
    // 修复入口
    check(mainSrc.indexOf("handleIpc('relink-device'") >= 0, 'C 重新指定素材 IPC 存在');
    check(mainSrc.indexOf("handleIpc('delete-device-orphan'") >= 0, 'C 清理孤儿素材 IPC 存在');
    check(preloadSrc.indexOf('relinkDevice:') >= 0 && preloadSrc.indexOf('deleteDeviceOrphan:') >= 0,
        'C preload 暴露两个修复接口');
    check(panelSrc.indexOf('api.relinkDevice') >= 0, 'C 体检对话框接重新指定素材');
    check(panelSrc.indexOf('api.deleteDeviceOrphan') >= 0, 'C 体检对话框接清理孤儿');
    check(panelSrc.indexOf("d.broken === 'asset'") >= 0, 'C 套用坏机型有保护');
    // UI 元素齐全（上次被频率限制中断、本次补齐）
    for (const id of ['deviceIssues', 'deviceFix', 'dfBody', 'dfClose']) {
        check(html.indexOf('id="' + id + '"') >= 0, 'C 页面有 #' + id);
    }
    check(panelSrc.indexOf("this.$('deviceFix')") >= 0 && panelSrc.indexOf('openDeviceFix()') >= 0,
        'C 体检弹窗开关接线');
    check(css.indexOf('.device-issues-btn') >= 0 && css.indexOf('.df-btn') >= 0,
        'C 体检弹窗样式存在');

    // EXIF 推荐机型单独成块（不再只靠卡片角标）
    check(html.indexOf('id="deviceExifRec"') >= 0, 'C 页面有 EXIF 推荐区容器');
    check(panelSrc.indexOf('_renderExifRecommend()') >= 0, 'C 有 EXIF 推荐区渲染方法');
    check(/renderDeviceList\(\)\s*\{[\s\S]{0,600}_renderExifRecommend\(\)/.test(panelSrc),
        'C 列表渲染时刷新 EXIF 推荐区');
    check(panelSrc.indexOf("this.$('deviceExifRec')") >= 0, 'C 推荐区有点击接线');
    check(panelSrc.indexOf('.der-item') >= 0 && panelSrc.indexOf('der-exif') >= 0,
        'C 推荐区渲染项与 EXIF 原文');
    check(css.indexOf('.device-exif-rec') >= 0 && css.indexOf('.der-item') >= 0,
        'C 推荐区样式存在');
    // 无 EXIF 命中时必须整块收起，不能留一个空壳
    check(/if \(!hit \|\| !dev\) \{[\s\S]{0,120}box\.hidden = true/.test(panelSrc),
        'C 无命中时推荐区隐藏');
}

// ── D. 影石 GO 3S 内置机型（白底产品图抠图 + 屏幕槽） ──────────────
{
    const dir = path.join(ROOT, 'src/renderer/assets/devices');
    const jf = path.join(dir, 'insta360-go3s.json');
    check(fs.existsSync(jf), 'D GO 3S 模板在库');
    if (fs.existsSync(jf)) {
        const doc = JSON.parse(fs.readFileSync(jf, 'utf8'));
        check(doc.canvasRatio === '2:3', 'D GO 3S 经典版式 2:3');
        check(doc.brand === 'INSTA360' && doc.model === 'GO 3S', 'D GO 3S 品牌/型号归类');
        check((doc.aliases || []).some((a) => /影石/.test(a)), 'D GO 3S 含中文别名「影石」');
        const img = (doc.layers || []).find((l) => l && l.type === 'image');
        const photo = (doc.layers || []).find((l) => l && l.type === 'photo');
        check(!!img && !!photo, 'D GO 3S 有机身层与照片槽');
        if (img) {
            check(img.src === 'assets/devices/insta360-go3s.webp', 'D GO 3S 机身素材相对路径');
            check(fs.existsSync(path.join(ROOT, 'src/renderer', img.src)), 'D GO 3S 机身素材文件存在');
            check(fs.existsSync(path.join(dir, 'insta360-go3s-src.webp')), 'D GO 3S 原件存在（可重框）');
        }
        if (photo && img) {
            // 照片槽必须完整落在机身层内，否则照片会露在机身外
            const inX = photo.x >= img.x - 1e-6 && photo.x + photo.w <= img.x + img.w + 1e-6;
            const inY = photo.y >= img.y - 1e-6 && photo.y + photo.h <= img.y + img.h + 1e-6;
            check(inX && inY, 'D GO 3S 照片槽落在机身范围内',
                `photo=[${photo.x},${photo.y},${photo.w},${photo.h}] img=[${img.x},${img.y},${img.w},${img.h}]`);
        }
        // 抠图质量：机身不透明、屏幕洞透明、四角背景透明
        try {
            const img = decodeImage(path.join(dir, 'insta360-go3s.webp'));
            const a = (x, y) => img.data[(y * img.w + x) * 4 + 3];
            const cx = img.w >> 1, cy = img.h >> 1;
            check(a(2, 2) < 16 && a(img.w - 3, 2) < 16 && a(2, img.h - 3) < 16,
                'D GO 3S 抠图四角透明（背景已去）');
            check(a(cx, Math.round(img.h * 0.21)) < 16, 'D GO 3S 屏幕洞透明');
            check(a(Math.round(img.w * 0.1), cy) > 200, 'D GO 3S 机身保留不透明');
            // 下半镜头机身也保留（上下两台同图）
            check(a(cx, Math.round(img.h * 0.55)) > 200 && a(cx, Math.round(img.h * 0.8)) > 200,
                'D GO 3S 下半镜头机身保留不透明');
        } catch (e) {
            check(false, 'D GO 3S 素材 WebP 可解码', String(e && e.message));
        }
        // 品牌中文搜索能找到它
        const s2 = { window: {}, console };
        vm.createContext(s2);
        vm.runInContext(panelSrc, s2, { filename: 'app-device-panel.js' });
        const hitCtx = Object.create(s2.window.App);
        check(hitCtx._deviceTextHit({ id: 'g3s', name: 'INSTA360 GO 3S', brand: 'INSTA360', model: 'GO 3S' }, '影石', new Map()),
            'D GO 3S 搜「影石」可命中');
    }
}

// ── E. 影石 Luna Ultra 黑白双配色（细长云台机身 + 手柄屏幕槽） ──────
{
    const dir = path.join(ROOT, 'src/renderer/assets/devices');
    const cases = [
        { id: 'insta360-luna-ultra', color: 'black' },
        { id: 'insta360-luna-ultra-white', color: 'white' }
    ];
    const docs = [];
    for (const c of cases) {
        const jf = path.join(dir, c.id + '.json');
        check(fs.existsSync(jf), 'E Luna ' + c.color + ' 模板在库');
        if (!fs.existsSync(jf)) continue;
        const doc = JSON.parse(fs.readFileSync(jf, 'utf8'));
        docs.push(doc);
        check(doc.color === c.color, 'E Luna ' + c.color + ' 配色字段');
        check(doc.group === 'insta360-luna-ultra', 'E Luna ' + c.color + ' 归入同机型组');
        check(doc.brand === 'INSTA360' && doc.model === 'LUNA ULTRA', 'E Luna ' + c.color + ' 品牌/型号');
        check((doc.aliases || []).some((a) => /影石/.test(a)), 'E Luna ' + c.color + ' 中文别名');
        const img = (doc.layers || []).find((l) => l && l.type === 'image');
        const photo = (doc.layers || []).find((l) => l && l.type === 'photo');
        check(!!img && !!photo, 'E Luna ' + c.color + ' 有机身层与照片槽');
        if (img) {
            check(img.src === 'assets/devices/' + c.id + '.webp', 'E Luna ' + c.color + ' 机身素材路径');
            check(fs.existsSync(path.join(ROOT, 'src/renderer', img.src)), 'E Luna ' + c.color + ' 机身素材存在');
            check(fs.existsSync(path.join(dir, c.id + '-src.webp')), 'E Luna ' + c.color + ' 原件存在');
        }
        if (img && photo) {
            const inX = photo.x >= img.x - 1e-6 && photo.x + photo.w <= img.x + img.w + 1e-6;
            const inY = photo.y >= img.y - 1e-6 && photo.y + photo.h <= img.y + img.h + 1e-6;
            check(inX && inY, 'E Luna ' + c.color + ' 照片槽落在机身范围内');
            // 细长机身：层高不得溢出画布
            check(img.y + img.h <= 1, 'E Luna ' + c.color + ' 机身层不溢出画布');
        }
        try {
            const img = decodeImage(path.join(dir, c.id + '.webp'));
            const a = (x, y) => img.data[(y * img.w + x) * 4 + 3];
            const cx = img.w >> 1;
            check(a(2, 2) < 16 && a(img.w - 3, 2) < 16 && a(2, img.h - 3) < 16,
                'E Luna ' + c.color + ' 四角透明');
            check(a(cx, Math.round(img.h * 0.48)) < 16, 'E Luna ' + c.color + ' 屏幕洞透明');
            check(a(cx, Math.round(img.h * 0.12)) > 200 && a(cx, Math.round(img.h * 0.80)) > 200,
                'E Luna ' + c.color + ' 云台与手柄保留不透明');
        } catch (e) {
            check(false, 'E Luna ' + c.color + ' 素材 WebP 可解码', String(e && e.message));
        }
    }
    if (docs.length === 2) {
        // 黑白两版来自不同拍摄图，屏幕槽按各自洞口实测，不强求逐坐标一致；
        // 各自都得落在机身层范围内、比例接近屏幕实际比例。
        const valid = (d) => {
            const ls = d.layers || [];
            const img = ls.find((l) => l && l.type === 'image');
            const p = ls.find((l) => l && l.type === 'photo');
            if (!img || !p) return false;
            const inside = p.x >= img.x - 1e-3 && p.x + p.w <= img.x + img.w + 1e-3
                && p.y >= img.y - 1e-3 && p.y + p.h <= img.y + img.h + 1e-3;
            const ratio = (p.w / p.h) * 0.6667;   // 2:3 画布换算成像素宽高比
            return inside && p.w > 0.05 && p.h > 0.04 && ratio > 1.4 && ratio < 2.0;
        };
        check(docs.every(valid), 'E Luna 双配色各有落在机身上的有效屏幕槽');
    }
    // 中文品牌搜索能找到它
    const s3 = { window: {}, console };
    vm.createContext(s3);
    vm.runInContext(panelSrc, s3, { filename: 'app-device-panel.js' });
    const hc = Object.create(s3.window.App);
    check(hc._deviceTextHit({ id: 'luna', name: 'INSTA360 LUNA ULTRA', brand: 'INSTA360', model: 'LUNA ULTRA' }, '影石', new Map()),
        'E Luna 搜「影石」可命中');
}

// ── F. 机身旋转带图（机身连同屏幕照片一起转）──────────────────────
{
    const s = { window: {}, console, setTimeout: () => 0, clearTimeout: () => {} };
    vm.createContext(s);
    // 机型卡渲染依赖 window.AiLayers：这里只需 ratio 换算与照片槽索引
    s.window.AiLayers = {
        parseCanvasRatio: (v) => { const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(v)); return m ? Number(m[1]) / Number(m[2]) : 1; },
        findPhotoIndexes: (layers) => layers.map((l, i) => l && l.type === 'photo' && String(l.role || '').toLowerCase() !== 'bg' ? i : -1).filter((i) => i >= 0)
    };
    vm.runInContext(panelSrc, s, { filename: 'app-device-panel.js' });
    const ctx = Object.create(s.window.App);
    ctx.scheduleRender = () => {};
    ctx.syncDeviceSpin = () => {};
    let bodySaves = 0;
    ctx.saveCurrentTemplate = () => { bodySaves++; };
    ctx._deviceAll = () => [];
    const near = (a, b, t) => Math.abs(a - b) <= (t || 1e-4);

    // 经典机型卡：2:3 画布，机身居中，屏幕槽在机身内偏左下
    const mk = () => ({
        canvasRatio: '2:3',
        layers: [
            { type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#fff' },
            { type: 'photo', x: 0.2048, y: 0.4756, w: 0.3641, h: 0.1532, fit: 'cover' }, // 屏幕槽
            { type: 'rect', x: 0.2048, y: 0.4756, w: 0.3641, h: 0.1532, fill: '#000' },
            { type: 'image', src: 'assets/devices/x.webp', x: 0.1, y: 0.2951, w: 0.8, h: 0.3978 }
        ]
    });
    const t = mk();
    ctx.template = t;
    const ratio = 2 / 3;
    const body0 = t.layers[3], screen0 = t.layers[1];
    const bcx = body0.x + body0.w / 2, bcy = body0.y + body0.h / 2;
    const scx = screen0.x + screen0.w / 2, scy = screen0.y + screen0.h / 2;
    // 旋转前：槽中心相对机身中心的像素偏移
    const dx0 = (scx - bcx) * ratio, dy0 = scy - bcy;

    check(ctx.rotateDeviceBody(1) === true, 'F 机身旋转方法可用');
    check(bodySaves === 1, 'F 机身旋转同步落盘（不等 400ms 防抖，切图不丢角度）', 'saves=' + bodySaves);
    check(Number(body0.rotate) === 90, 'F 机身顺时针转 90°', 'rotate=' + body0.rotate);
    check(screen0.photoRot === 90, 'F 屏幕照片跟着转 90°', 'photoRot=' + screen0.photoRot);
    // 槽位是归一化坐标（x 按宽、y 按高），2:3 画布上像素交换再换回：
    // w' = h/ratio = 0.1532/(2/3) = 0.2298，h' = w*ratio = 0.3641*(2/3) = 0.2427。
    // 直接交换 w/h 会把屏幕洞压成极窄竖条 → 照片被 contain 缩成横条+上下黑。
    check(near(screen0.w, 0.2298, 1e-3) && near(screen0.h, 0.2427, 1e-3), 'F 屏幕槽 w/h 按画布比例交换（洞不被压扁）',
        screen0.w + 'x' + screen0.h);
    // 旋转后屏幕洞的像素宽高比应≈原洞的倒数（刚体旋转 90° 的几何特征）
    const rotPw = screen0.w * 1200, rotPh = screen0.h * 1800;
    const origRatio = (0.3641 * 1200) / (0.1532 * 1800);
    check(near(rotPw / rotPh, 1 / origRatio, 1e-3),
        'F 旋转后屏幕洞像素宽高比=原洞倒数（几何不失真）', (rotPw / rotPh).toFixed(4) + ' vs ' + (1 / origRatio).toFixed(4));
    // 旋转后槽中心相对机身中心的像素偏移 = 原偏移转 90°（顺时针：dx'=-dy, dy'=dx）
    const scx1 = screen0.x + screen0.w / 2, scy1 = screen0.y + screen0.h / 2;
    const dx1 = (scx1 - bcx) * ratio, dy1 = scy1 - bcy;
    check(near(dx1, -dy0, 1e-3) && near(dy1, dx0, 1e-3), 'F 屏幕槽绕机身中心刚体旋转',
        '(' + dx0.toFixed(4) + ',' + dy0.toFixed(4) + ')→(' + dx1.toFixed(4) + ',' + dy1.toFixed(4) + ')');
    // 再逆时针转 90°：机身与照片都应回到初始角
    ctx.rotateDeviceBody(-1);
    check(!body0.rotate && !screen0.photoRot, 'F 转回后角度清零',
        'body=' + body0.rotate + ' photo=' + screen0.photoRot);
    check(near(screen0.x, 0.2048, 1e-3) && near(screen0.y, 0.4756, 1e-3)
        && near(screen0.w, 0.3641, 1e-3) && near(screen0.h, 0.1532, 1e-3),
        'F 转回后槽位复原（无漂移）', screen0.x + ',' + screen0.y + ' ' + screen0.w + 'x' + screen0.h);

    // UI 接线：机身旋转按钮与方法
    check(html.indexOf('id="deviceBodySpin"') >= 0, 'F 机身旋转控件在页面');
    check(html.indexOf('data-body-spin-dir') >= 0, 'F 机身旋转按钮带方向');
    check(panelSrc.indexOf('this.rotateDeviceBody(') >= 0, 'F 按钮接到机身旋转方法');
}

console.log('\n' + (fails.length ? '失败 ' + fails.length + ' 项' : '全部通过'));
process.exitCode = fails.length ? 1 : 0;
