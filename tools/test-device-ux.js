// 机型库三项体验优化的回归测试：中文品牌搜索 / 列表缩略图 / 库自检与失效修复。
// 纯 Node 断言，不依赖 Electron、也不依赖可能被手删的内置素材，接入 check:chain。
// 用法: node tools/test-device-ux.js
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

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
    check(mainSrc.indexOf("stem + '-src.png'") >= 0 && mainSrc.indexOf('from = origin') >= 0,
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
            check(img.src === 'assets/devices/insta360-go3s.png', 'D GO 3S 机身素材相对路径');
            check(fs.existsSync(path.join(ROOT, 'src/renderer', img.src)), 'D GO 3S 机身素材文件存在');
            check(fs.existsSync(path.join(dir, 'insta360-go3s-src.png')), 'D GO 3S 原件存在（可重框）');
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
            const png = require('pngjs').PNG.sync.read(fs.readFileSync(path.join(dir, 'insta360-go3s.png')));
            const a = (x, y) => png.data[(y * png.width + x) * 4 + 3];
            const cx = png.width >> 1, cy = png.height >> 1;
            check(a(2, 2) < 16 && a(png.width - 3, 2) < 16 && a(2, png.height - 3) < 16,
                'D GO 3S 抠图四角透明（背景已去）');
            check(a(cx, Math.round(png.height * 0.21)) < 16, 'D GO 3S 屏幕洞透明');
            check(a(Math.round(png.width * 0.1), cy) > 200, 'D GO 3S 机身保留不透明');
            // 下半镜头机身也保留（上下两台同图）
            check(a(cx, Math.round(png.height * 0.55)) > 200 && a(cx, Math.round(png.height * 0.8)) > 200,
                'D GO 3S 下半镜头机身保留不透明');
        } catch (e) {
            check(false, 'D GO 3S 素材 PNG 可解码', String(e && e.message));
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
            check(img.src === 'assets/devices/' + c.id + '.png', 'E Luna ' + c.color + ' 机身素材路径');
            check(fs.existsSync(path.join(ROOT, 'src/renderer', img.src)), 'E Luna ' + c.color + ' 机身素材存在');
            check(fs.existsSync(path.join(dir, c.id + '-src.png')), 'E Luna ' + c.color + ' 原件存在');
        }
        if (img && photo) {
            const inX = photo.x >= img.x - 1e-6 && photo.x + photo.w <= img.x + img.w + 1e-6;
            const inY = photo.y >= img.y - 1e-6 && photo.y + photo.h <= img.y + img.h + 1e-6;
            check(inX && inY, 'E Luna ' + c.color + ' 照片槽落在机身范围内');
            // 细长机身：层高不得溢出画布
            check(img.y + img.h <= 1, 'E Luna ' + c.color + ' 机身层不溢出画布');
        }
        try {
            const png = require('pngjs').PNG.sync.read(fs.readFileSync(path.join(dir, c.id + '.png')));
            const a = (x, y) => png.data[(y * png.width + x) * 4 + 3];
            const cx = png.width >> 1;
            check(a(2, 2) < 16 && a(png.width - 3, 2) < 16 && a(2, png.height - 3) < 16,
                'E Luna ' + c.color + ' 四角透明');
            check(a(cx, Math.round(png.height * 0.48)) < 16, 'E Luna ' + c.color + ' 屏幕洞透明');
            check(a(cx, Math.round(png.height * 0.12)) > 200 && a(cx, Math.round(png.height * 0.80)) > 200,
                'E Luna ' + c.color + ' 云台与手柄保留不透明');
        } catch (e) {
            check(false, 'E Luna ' + c.color + ' 素材 PNG 可解码', String(e && e.message));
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

console.log('\n' + (fails.length ? '失败 ' + fails.length + ' 项' : '全部通过'));
process.exitCode = fails.length ? 1 : 0;
