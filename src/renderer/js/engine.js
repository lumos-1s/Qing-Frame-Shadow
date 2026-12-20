// 清框??Canvas 2D 渲染引擎 —????JavaFX BorderEngine 逐行移植
// 严格对齐原版:computeCanvasSize(含侧投影阴影预留空间)、图??阴影/辉光/渐变/纹理/描边)??// 照片投影(四面均匀/悬浮双层/默认小阴??、白色齿孔、全局光影(暗角/漏光)??// 装饰(四角括号/EXIF 底条)、卡片样??renderCardStyle 独立管线)??
// ── 工具 ──
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// 照片取源：调色过就取烘焙好的离屏画布，否则取原图。
// 真正的实现在 app-grade.js（window.photoSrcOf），这里留兜底是因为 engine 先于它加载。
// 烘焙画布被刻意补了 naturalWidth/naturalHeight，所以下游所有按 im.el.naturalWidth
// 算比例的代码不用改也不会错。
function photoSrc(im) {
    if (!im) return null;
    if (window.photoSrcOf) return window.photoSrcOf(im);
    return im.el || null;
}

// 逻辑尺寸：模板里的边距/字号/描边/阴影都是「原图口径」的绝对像素，排版必须按原图算。
// 手机端为了省内存把预览底图压到 1600px（image.srcW/srcH 仍记原图），若直接拿代理的
// naturalWidth 当画布基尺寸，同一套参数在预览里字大一圈、导出又变小 —— 预览和成品对不上。
// 有 srcW/srcH 就按原图尺寸出图（代理只负责提供像素，drawImage 会把它拉伸到逻辑矩形）。
function logicalSizeOf(image, img) {
    const lw = Number(image && (image.srcW || image.logicalW)) || 0;
    const lh = Number(image && (image.srcH || image.logicalH)) || 0;
    const bw = (img && (img.naturalWidth || img.width)) || 0;
    const bh = (img && (img.naturalHeight || img.height)) || 0;
    return { w: lw > 0 ? lw : bw, h: lh > 0 ? lh : bh, bw, bh,
        // 位图比逻辑尺寸小 = 这是一张代理图，画布后备像素仍要按 displayMax 封顶
        proxy: bw > 0 && lw > bw };
}
if (typeof window !== 'undefined') window.qfLogicalSize = logicalSizeOf;

// AI 自由图层模板：新格式存 aiLayers，旧文档/面板读回用 layers；两者都认。
function aiLayersOf(template) {
    if (!template) return null;
    if (Array.isArray(template.aiLayers) && template.aiLayers.length) return template.aiLayers;
    if (Array.isArray(template.layers) && template.layers.length) return template.layers;
    return null;
}

// parseColor：hex + opacity(0-100) → {r,g,b,a}，与原版 parseColor 一致(空透明度按 100 处理)
// 记忆化:一帧里它会被调上百次(每个图层/描边/阴影/文字各一次),而输入组合很有限。
// 返回对象只被读取(调用方一律是 rgba(c) 或读字段,没有任何地方写它),复用安全。
const PARSE_COLOR_CACHE = new Map();
const PARSE_COLOR_MAX = 4096;
function parseColor(hex, opacity) {
    const key = hex + '\u0000' + (opacity == null ? 100 : opacity);
    const hit = PARSE_COLOR_CACHE.get(key);
    if (hit !== undefined) return hit;
    const v = parseColorUncached(hex, opacity);
    if (PARSE_COLOR_CACHE.size >= PARSE_COLOR_MAX) PARSE_COLOR_CACHE.clear();
    PARSE_COLOR_CACHE.set(key, v);
    return v;
}
function parseColorUncached(hex, opacity) {
    try {
        hex = String(hex || '#000000').replace('#', '');
        if (hex.length === 3) hex = hex[0]+hex[0]+hex[1]+hex[1]+hex[2]+hex[2];
        if (hex.length === 6) hex = 'FF' + hex;
        const argb = parseInt(hex, 16);
        const a = (argb >> 24) & 0xFF;
        const r = (argb >> 16) & 0xFF;
        const g = (argb >> 8) & 0xFF;
        const b = argb & 0xFF;
        const alpha = (a / 255) * ((opacity == null ? 100 : opacity) / 100);
        return { r, g, b, a: clamp(alpha, 0, 1) };
    } catch (e) {
        return { r: 0, g: 0, b: 0, a: 1 };
    }
}
function rgba(c) { return `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${c.a})`; }

// baseMargin 总边??对应原版 getTotalLeft/Right/Top/Bottom)
function totals(m) {
    return { left: m.marginLeft || 0, right: m.marginRight || 0, top: m.marginTop || 0, bottom: m.marginBottom || 0 };
}

// 侧投影模式的阴影预留空间:容纳环境阴影层的模糊半径 + 最大偏移量(原版 getShadowSpace)
function getShadowSpace(template) {
    if (!template) return 0;
    for (const layer of (template.layerList || [])) {
        const sg = layer.shadowGlowConfig;
        if (sg && sg.sideShadow === 1) {
            const radius = Math.max(4, (sg.shadowBlur || 0) * 1.5);
            const off = Math.max(0, Math.max(sg.shadowOffsetX || 0, sg.shadowOffsetY || 0)) * 2.4;
            return Math.max(24, radius * 2 + off);
        }
    }
    return 0;
}

function parseRatio(ratio) {
    try {
        const parts = String(ratio).split(':');
        return [parseFloat(parts[0]), parseFloat(parts[1])];
    } catch (e) { return null; }
}

// 默认画布比例:模板/用户显式声明了比例(非 original)则尊重显式值;
// 未声明时一律按原图比例出图(不再按图片方向强套竖 3:4 / 横 4:3)。
function effectiveCanvasRatio(template) {
    const r = template && template.canvasRatio;
    if (r && r !== 'original' && r !== 'auto') return r;
    return 'original';
}

// 计算渲染画布尺寸(含画布比例调??+ 侧投影预留空??，与原版 computeCanvasSize 一??
function computeCanvasSize(imgW, imgH, template) {
    const margin = template.baseMargin || {};
    const t = totals(margin);
    let canvasW = imgW + t.left + t.right;
    let canvasH = imgH + t.top + t.bottom;
    const shadowSpace = getShadowSpace(template);
    if (shadowSpace > 0) { canvasW += shadowSpace * 2; canvasH += shadowSpace * 2; }
    const ratio = effectiveCanvasRatio(template);
    if (ratio && ratio !== 'original') {
        const wh = parseRatio(ratio);
        if (wh) {
            // 只扩大、不裁剪:向目标比??补齐"，照片保持完??
        const targetRatio = wh[0] / wh[1];
            const currentRatio = canvasW / canvasH;
            if (currentRatio > targetRatio) canvasH = canvasW / targetRatio;
            else canvasW = canvasH * targetRatio;
        }
    }
    return [canvasW, canvasH];
}

// ── 渲染主入??对应原版 renderToCanvas 的三路分??──
function renderToCanvas(app, compare) {
    const canvas = app.dom.canvas;
    const prevW = canvas.width, prevH = canvas.height;
    // _canvasBaseW/H 是「未经 displayMax/DPR 缩放」的画布内容基尺寸(setupCanvas 写入)。
    // 后备像素(canvas.width)会随 displayMax/DPR/exportScale 变化,而基尺寸不会。
    const prevBW = app._canvasBaseW || 0, prevBH = app._canvasBaseH || 0;
    _renderToCanvasInner(app, compare);
    // 画布后备尺寸变化后自动重新适配显示(缩略图条上方留白),避免旧缩放下画布溢出盖住缩略图条
    const curW = canvas.width, curH = canvas.height;
    const curBW = app._canvasBaseW || 0, curBH = app._canvasBaseH || 0;
    const styleNow = String((app.template && app.template.photoFrameStyle) || '').toUpperCase();
    const stylePrev = app._fitStyleName;
    app._fitStyleName = styleNow;
    const forceFit = !!app._forceFitNext;
    app._forceFitNext = false;
    // 苹果信息卡的信息条高度是内容驱动的(字号/开关一变,画布就变高或变矮)。这种「只变高、不变宽」
    // 的参数调整不该重新 fitZoom —— 否则每调一次参数,整张照片就被缩放一次,看起来像"图片缩小"。
    // 换图/换模板时会置 _forceFitNext,或风格名变化/基宽变化,仍照常重新适配。
    const appleHeightOnly = !forceFit && styleNow === 'CARD_APPLE' && styleNow === stylePrev
        && curBW === prevBW && curBH !== prevBH;
    // 仅当「后备尺寸」与「内容基尺寸」同时变化才重新适配:基尺寸变化 = 真实内容变化
    // (换图/裁切/旋转/换模板),必然需要重新 fit;而手势期 displayMax 临时降到 900 再复原、
    // 或导出 exportScale/DPR 变化只改后备分辨率,基尺寸不变,不应触发 fitZoom —— 否则拖调色滑块时
    // 画布后备尺寸一变就 fitZoom,把用户当前的平移/缩放回退成「适应窗口」,照片即发生位置/大小突变(跳跃)。
    if (prevW > 0 && prevH > 0 && (curW !== prevW || curH !== prevH)
        && (curBW !== prevBW || curBH !== prevBH) && !appleHeightOnly) {
        // 正在操作元素(logo/sticker)或正在手势(拖调色滑块)时不自动 fitZoom,保持用户当前缩放级别
        const hasSel = app.selectedEls && app.selectedEls.length;
        if (!hasSel && !app._gesture && typeof app.fitZoom === 'function') requestAnimationFrame(() => app.fitZoom());
    }
}
function _renderToCanvasInner(app, compare) {
    const { image, template } = app;
    // 每次渲染先清空:只有默认模板管线能算出照片矩形,卡片/相框管线保持 null(蒙版编辑层会提示切换)
    app._photoRect = null;
    // 对比原图必须取**未调色**的工作底图(含裁切/旋转)。photoSrc 会优先返回调色烘焙画布，
    // 直接用它会让“对比原图”显示成调色后的照片(只是去掉边框)，完全失去对比意义。
    const img = compare ? (image.el || photoSrc(image)) : photoSrc(image);
    const cw0 = img.naturalWidth, ch0 = img.naturalHeight;

    // 对比原图:只画照片本身,无边框
    if (compare) {
        const canvas = app.dom.canvas;
        canvas.width = cw0; canvas.height = ch0;
        // 逻辑尺寸必须和「带边框时的显示比例」一致：
        // app._canvasScale 是上一次 setupCanvas 记下的 uiScale（基准坐标→逻辑像素），
        // 照片在边框态里就是按这个比例缩到屏幕上的。对比态沿用同一个比例，
        // 照片的屏幕尺寸就和边框里一模一样，只是边框消失。
        const uiBase = (typeof app._canvasScale === 'number' && app._canvasScale > 0)
            ? app._canvasScale
            : Math.min(1, ((app.displayMax || 1800) / Math.max(1, cw0, ch0)));
        canvas._logW = Math.max(1, Math.round(cw0 * uiBase));
        canvas._logH = Math.max(1, Math.round(ch0 * uiBase));
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, cw0, ch0);
        ctx.drawImage(img, 0, 0);
        // 这里**绝不能**调 fitZoom：它会按「原图尺寸」重算 zoom 并写进 this.zoom，
        // 松手回到边框态后，画布按这个 zoom 显示小得多的逻辑宽度（1800×0.13≈240px），
        // 用户看到的就是「对比一下，加过边框的图变小了」。只重新套用当前 zoom 即可。
        if (typeof app.applyZoomStyle === 'function') app.applyZoomStyle();
        return;
    }

    // 0) 自由画板：多张照片框 + 文字/贴纸/Logo 自由排版（独立画布，不画单图底版）
    const bd0 = template && template.board;
    if (bd0 && bd0.enabled) {
        renderBoard(app);
        return;
    }

    // 0) AI 自由图层模板：layers 里的 photo 槽位决定照片位置，背景/前景由顺序决定
    if (aiLayersOf(template) && window.AiLayers) {
        renderAiLayerStyle(app);
        return;
    }

    // 1) photoFrameStyle 相框样式(BorderProcessor 移植,engine-styles.js)
    const pfStyle = template.photoFrameStyle;
    if (pfStyle && pfStyle !== 'NONE') {
        if (window.EngineStyles && window.EngineStyles.renderPhotoFrame) {
            window.EngineStyles.renderPhotoFrame(app);
        } else {
            renderPlaceholder(app, '#ffffff');
        }
        return;
    }

    // 2) 卡片样式(bgBlurEnable==1 ??renderCardStyle 独立管线)
    const margin = template.baseMargin || {};
    if ((margin.bgBlurEnable || 0) === 1) { renderCardStyle(app); return; }

    // 3) 默认:模板图层样式
    renderTemplateStyle(app);
}

function setupCanvas(app, canvasW, canvasH, opts) {
    const canvas = app.dom.canvas;
    const displayMax = (typeof app.displayMax === 'number' && app.displayMax > 0) ? app.displayMax : 1800;
    // 高分屏(Windows 缩放等 DPR>1)下把后备缓冲区按 devicePixelRatio 放大,避免文字/照片被浏览器放大而发虚
    // 导出通道(app.uiDprOverride=1)则按逻辑像素渲染,保证导出尺寸与选项/“原图尺寸”一致
    const dpr = (typeof app.uiDprOverride === 'number' && app.uiDprOverride > 0)
        ? app.uiDprOverride
        : ((typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const ui = Math.min(1, displayMax / Math.max(canvasW, canvasH));
    // 导出大尺寸选项(app.exportScale):把画布长边放大到目标值,小图也能上采样到所选尺寸;
    // 普通预览/“原图尺寸”仍按 displayMax 封顶(ui≤1),不放大
    const uiScale = (typeof app.exportScale === 'number' && app.exportScale > 0)
        ? app.exportScale / Math.max(canvasW, canvasH)
        : ui;
    // 显示比例 ≠ 渲染比例：手势期 beginGesture 会把 displayMax 压到 900 做低清预览，
    // 但降清只该减少画布像素，绝不能改变画面在屏幕上的尺寸。否则拖暗角/漏光/颗粒这类
    // 走 bindRanges→beginGesture 的滑块时，_logW 跟着 displayMax 一起变小，
    // applyZoomStyle 按它算 CSS 宽度 → 照片缩一圈，松手再弹回（照片"变小"）。
    // 相框/卡片风格管线早已按「手势前的 displayMax」算显示比例（见 engine-styles 的
    // displayScale），这里补上同一条规则，让默认模板/卡片/拼图管线也一致。
    const sizeMax = (app._gesture && app._gesturePrevMax != null) ? app._gesturePrevMax : displayMax;
    const displayScale = (typeof app.exportScale === 'number' && app.exportScale > 0)
        ? uiScale
        : Math.min(1, sizeMax / Math.max(canvasW, canvasH));
    // 手势期后备像素长边上限(app._backingCap，拖动大画布时设)：
    // 只压后备缓冲，_logW/_logH 仍按 displayScale 算 —— 画面尺寸不变，只是拖动中糊一点。
    // 绝不能改成压 displayMax：那会连 CSS 尺寸一起变小，用户看到的是「一拖整幅画面缩一圈」。
    let scale = uiScale * dpr;
    const backingCap = (typeof app._backingCap === 'number' && app._backingCap > 0) ? app._backingCap : 0;
    // 调用方给的本帧上限（拼图预览用）：只影响这一次绘制的后备像素，不写回 app 状态，
    // 所以导出(noSelection)永远不会被它降清。见 renderPuzzle 里的 PUZZLE_PREVIEW_EDGE。
    const localCap = (opts && typeof opts.maxEdge === 'number' && opts.maxEdge > 0) ? opts.maxEdge : 0;
    const effCap = (backingCap && localCap) ? Math.min(backingCap, localCap) : (backingCap || localCap);
    if (effCap && scale * Math.max(canvasW, canvasH) > effCap) {
        scale = effCap / Math.max(canvasW, canvasH);
    }
    // 真实显示尺寸封顶：displayMax 是拿「基准坐标」定的，不代表窗口里真放得下。
    // 4000px 照片 → displayMax 1800 → DPR 2 → 3600×2700 后备，而画布在窗口里
    // 可能只占 1000px 宽 —— 等于每帧多算 9 倍像素。实测单图页每帧 23.3ms，
    // 比拼图 72 格（27ms）还慢，却看不出任何画质收益（多出来的像素全被浏览器缩掉了）。
    // 按 CSS 显示尺寸 × dpr 封顶，留 15% 余量给缩放动画，避免拖动 zoom 时边缘发虚。
    // 导出（exportScale）与预设墙缩略图（noSelection）不走这条。
    const exporting = (typeof app.exportScale === 'number' && app.exportScale > 0) || app.uiDprOverride === 1;
    if (!exporting && !(opts && opts.noShrink) && canvas.style && canvas.style.width) {
        const cssW = canvas.clientWidth || 0, cssH = canvas.clientHeight || 0;
        const showMax = Math.max(cssW, cssH);
        if (showMax > 1) {
            // 显示尺寸乘 dpr 再留一点余量：正好等于显示像素时，窗口缩放/DPR 变化会立刻发虚
            const wantMax = showMax * dpr * 1.15;
            if (scale * Math.max(canvasW, canvasH) > wantMax) {
                scale = wantMax / Math.max(canvasW, canvasH);
            }
        }
    }
    // 尺寸没变就别再赋一次 width/height —— 规范上这会重建整块后备缓冲（分配 + 清零），
    // 1600×900 每帧白扔一次分配，拖动滑块时就是持续的内存抖动。
    // 不重建时上一帧内容还在，所以下面照样 clearRect；顺带把可能被上个渲染路径改过的
    // 状态手动复位的，效果等同重建（重建唯一的好处就是"状态归零"）。
    const needW = Math.max(1, Math.round(canvasW * scale));
    const needH = Math.max(1, Math.round(canvasH * scale));
    const sameSize = canvas.width === needW && canvas.height === needH;
    if (!sameSize) {
        canvas.width = needW;
        canvas.height = needH;
    }
    // 逻辑显示尺寸(CSS 像素),供 applyZoomStyle 使用(与后备缓冲解耦,不会因 DPR 放得更大)
    canvas._logW = Math.max(1, Math.round(canvasW * displayScale));
    canvas._logH = Math.max(1, Math.round(canvasH * displayScale));
    // 基准坐标(模板/照片矩形都是这套单位) → 逻辑显示坐标的比例。
    // 大图会被 uiScale 缩到 displayMax,叠加层/指针换算必须乘它,否则蒙版范围会错位成一个小矩形。
    app._canvasScale = uiScale;
    // 基准坐标尺寸（模板/照片矩形都用这套单位）:叠加层靠它把基准坐标换算成像素。
    app._canvasBaseW = canvasW;
    app._canvasBaseH = canvasH;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (sameSize) {
        // 重建会把这些一起归零，不重建就得自己来，否则阴影/滤镜会从上一帧漏过来
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.filter = 'none';
        ctx.shadowBlur = 0;
        ctx.shadowColor = 'rgba(0,0,0,0)';
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
        ctx.imageSmoothingEnabled = true;
        ctx.lineWidth = 1;
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(scale, scale);
    return ctx;
}

// ── 模板图层样式(对应原版 renderToCanvas 非卡片体)──
// 整体卡片圆角:跟随“边框圆角(最外层边框图层 cornerConfig)”,未配置时回退到合成短边的 5%。
// 供 renderTemplateStyle(镂空四角)与 beginCardClip(元素叠层剪辑)共用,保证两者一致。
function computeCardRadii(template, cw, ch) {
    const ccCard = template.cornerConfig || {};
    const outerRound = ccCard.outerRound === 1;
    const maxCardR = Math.floor(Math.min(cw, ch) / 2);
    // 最外层可见边框图层(= 绘制时最后画在最上层、整体形状可见的那层):其 cornerConfig 即“边框圆角”
    let borderLayer = null;
    for (let i = 0; i < (template.layerList || []).length; i++) {
        const l = (template.layerList || [])[i];
        if (l && l.visible !== false) { borderLayer = l; break; }
    }
    const blConf = borderLayer && borderLayer.cornerConfig;
    const hasBorderRadii = !!(blConf && (blConf.cornerRadiusAll != null || blConf.cornerRadiusTL != null || blConf.cornerRadiusTR != null || blConf.cornerRadiusBL != null || blConf.cornerRadiusBR != null));
    const blAll = blConf ? clamp(blConf.cornerRadiusAll || 0, 0, maxCardR) : 0;
    const blOne = (k) => (blConf && (blConf[k] || 0) > 0) ? clamp(blConf[k], 0, maxCardR) : blAll;
    const fallbackR = Math.round(Math.min(cw, ch) * 0.05);
    const card = hasBorderRadii
        ? { tl: blOne('cornerRadiusTL'), tr: blOne('cornerRadiusTR'), bl: blOne('cornerRadiusBL'), br: blOne('cornerRadiusBR') }
        : { tl: fallbackR, tr: fallbackR, bl: fallbackR, br: fallbackR };
    return { outerRound, tl: card.tl, tr: card.tr, bl: card.bl, br: card.br };
}

// 若卡片为圆角(outerRound),将元素叠层(Logo/贴纸/自由文字/装饰)剪辑到卡片轮廓内,
// 保证 Logo 只出现在“加边框后的图片之中”,不会透出圆角镂空区。返回是否已 clip(需要 restore)。
function beginCardClip(ctx, template, cw, ch) {
    const c = computeCardRadii(template, cw, ch);
    if (!c.outerRound) return false;
    ctx.save();
    buildRoundedPath(ctx, 0, 0, cw, ch, c.tl, c.tr, c.bl, c.br);
    ctx.clip();
    return true;
}

function renderTemplateStyle(app) {
    const { image, template } = app;
    const img = photoSrc(image);
    const margin = template.baseMargin || {};
    const cs = computeCanvasSize(img.naturalWidth, img.naturalHeight, template);
    const canvasW = cs[0], canvasH = cs[1];
    const ctx = setupCanvas(app, canvasW, canvasH);

    // 圆角卡片(outerRound):整体图片的圆角跟随“边框圆角”设置,四角真镂空,形成圆角卡片外观。
    // 不整体 clip:裁剪态下 Chromium 对照片 drawImage 走慢路径,周期纹理在特定缩放比会出现摩尔纹横线;
    // 改为整图绘制完毕后用 destination-out 镂空四角(外观与导出一致且无混叠线)。元素叠层另行剪辑。
    const card = computeCardRadii(template, canvasW, canvasH);
    const outerRound = card.outerRound;

    // 白底
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);

    // 图层(倒序:最底层先画)
    const layers = template.layerList || [];
    for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i];
        if (layer.visible === false) continue;
        drawLayerShadowGlow(ctx, layer, canvasW, canvasH, margin);
        drawSingleLayer(ctx, layer, canvasW, canvasH, margin);
    }

    // 照片
    // 记录照片在画布里的矩形(逻辑坐标),蒙版叠加层靠它把指针位置换算成照片坐标
    app._photoRect = drawOriginImage(ctx, img, margin, canvasW, canvasH, template) || null;

    // 形状遮罩:仅胶片齿??白色;原版无锯齿撕裂、无暗色圆点)
    applyShapeMask(ctx, template.filmTearConfig, canvasW, canvasH, margin);

    // 全局光影
    applyGlobalLight(ctx, template.lightEffect, canvasW, canvasH);

    // 圆角卡片(outerRound):整图完成后按边框圆角镂空四角,形成整体圆角卡片;照片圆角另在临时画布处理,不受此影响
    if (outerRound) {
        punchRoundedCorners(ctx, 0, 0, canvasW, canvasH, card.tl, card.tr, card.bl, card.br);
    }

    ctx.restore();

    // 元素叠层(基准画布像素坐标):文字/贴纸/四角括号/EXIF 参数 + Logo
    const cw = app.dom.canvas.width, ch = app.dom.canvas.height;
    const scl = canvasW > 0 ? cw / canvasW : 1;
    // 文字/贴纸层的坐标口径是「显示逻辑尺寸」_logW(=_logH)，不是基准 canvasW：
    // 大图会被 uiScale 缩到 displayMax，此时 cw/canvasW = uiScale*dpr，而元素坐标
    // 只按 dpr 放大。用错这一层，文字会偏到左上、并且比选中框小一圈（用户实测症状）。
    const textScl = (app.dom.canvas._logW > 1) ? cw / app.dom.canvas._logW : 1;
    const pm = image.el ? (template.baseMargin || {}) : {};
    const pih = (image.el ? image.el.naturalHeight : 0) * (pm.imgScale || 1);
    const pusableH = canvasH - (pm.marginTop || 0) - (pm.marginBottom || 0);
    const stripTop = image.el ? ((pm.marginTop || 0) + (pusableH - pih) / 2 + (pm.imgOffsetY || 0) + pih) * scl : ch;
    // Logo/贴纸/文字/装饰仅允许出现在“加边框后的成品图片”范围内:圆角卡片时剪辑到卡片轮廓
    const cardClip = beginCardClip(ctx, template, cw, ch);
    drawOrderedUserElements(ctx, template, cw, ch, { exif: true, scl: textScl, stripTop });
    drawDraftText(ctx, template, cw, ch, textScl);
    if (cardClip) ctx.restore();

    app.applyZoomStyle();
}

// 机型卡延展画布的虚化补边：同一张照片 cover 铺满整张画布再糊开。
// 不能直接在主画布的 ctx 上用 filter blur：画布边缘外的透明像素会把四角虚出一道透底，
// 所以先在「整幅画布 + 四周留出羽化余量」的离屏画布上画好虚化底，再整块无滤镜贴回，
// 主画布每一像素都取自不透明的内部区域（与 assign/extend 预览/导出一致）。
let _devExtCv = null;
function drawDeviceCanvasBlurBg(ctx, img, W, H, blurScale, brightScale) {
    if (!img || !window.AiLayers) return false;
    const nw = img.naturalWidth || img.width || 0;
    const nh = img.naturalHeight || img.height || 0;
    if (!(nw > 0) || !(nh > 0)) return false;
    let kx = 1, ky = 1;
    try {
        const t = ctx.getTransform();
        kx = Math.hypot(t.a, t.b) || 1;
        ky = Math.hypot(t.c, t.d) || 1;
    } catch (_) {}
    const wp = Math.max(1, Math.round(W * kx));
    const hp = Math.max(1, Math.round(H * ky));
    const scale = Math.max(0, Number(blurScale) || 0);
    // 与既有背景模糊同比例：画布高 3% 为基准模糊半径，再乘用户强度滑杆
    const blurPx = 0.03 * hp * scale;
    const pad = blurPx > 0 ? Math.ceil(blurPx * 4) + 2 : 0;
    const offW = wp + pad * 2, offH = hp + pad * 2;
    let off = null;
    try {
        if (!_devExtCv) _devExtCv = document.createElement('canvas');
        if (_devExtCv.width !== offW || _devExtCv.height !== offH) {
            _devExtCv.width = offW;
            _devExtCv.height = offH;
        } else {
            const c0 = _devExtCv.getContext('2d');
            c0.setTransform(1, 0, 0, 1, 0, 0);
            c0.clearRect(0, 0, offW, offH);
        }
        off = _devExtCv;
    } catch (_) { off = null; }
    if (!off) return false;
    const octx = off.getContext('2d');
    octx.setTransform(1, 0, 0, 1, 0, 0);
    const slotBlur = offH > 0 ? blurPx / offH : 0;
    const slot = { type: 'photo', x: 0, y: 0, w: 1, h: 1, fit: 'cover', zoom: 1, blur: slotBlur, role: 'bg' };
    window.AiLayers.drawPhoto(octx, img, offW, offH, window.AiLayers.photoSlot(slot, 1, brightScale));
    ctx.save();
    ctx.drawImage(off, 0, 0, offW, offH, -pad / kx, -pad / ky, offW / kx, offH / ky);
    ctx.restore();
    return true;
}

// 图层圆角:cornerConfig 供边框(图层/描边)独立于照片圆角自由调整
// ── AI 自由图层样式 ──
// 画布底效果（对齐 lumofolio「画布材质」）：在 AI 图层管线的白底之上、图层之下绘制。
// template.canvasColor = '#RRGGBB'   画布颜色（umolofolio「画布颜色」色板）
// template.canvasBg = { mode: 'solid'|'blur'|'texture'|'image', texture: <内置纹理名|dataUrl>,
//                       src: <自定义背景图 dataUrl>, opacity: 0-100, scale: 10-300 }
// 任何字段缺失 / mode 为 solid 时保持纯底色，旧工程与现有预设渲染逐像素不变。
// 画布底是否接管底色（接管后机型首层那张铺满的米色 rect 要让位）
function canvasBgActive(template) {
    if (!template) return false;
    const color = typeof template.canvasColor === 'string' ? template.canvasColor.trim() : '';
    const bg = template.canvasBg;
    const mode = bg && bg.mode;
    return !!color || !!(mode && mode !== 'solid');
}

function drawCanvasBackground(ctx, template, img, cw, ch) {
    const bg = template && template.canvasBg;
    const mode = bg && bg.mode;
    if (!mode || mode === 'solid') return;
    const alpha = clamp((bg.opacity != null ? bg.opacity : 100) / 100, 0, 1);
    const scale = Math.max(0.1, (bg.scale != null ? bg.scale : 100) / 100);
    ctx.save();
    if (mode === 'image') {
        // 自定义背景图：默认完整显示整张图（contain 等比缩放居中，不平铺），不裁切；
        // 留白处露出底色 / 机型纸色；「底图缩放」>100 时才放大裁切。
        const bmp = getElementBitmap(bg.src || bg.texture);
        if (bmp && bmp.complete && bmp.naturalWidth && bmp.naturalHeight) {
            const s = Math.min(cw / bmp.naturalWidth, ch / bmp.naturalHeight) * scale;
            const dw = bmp.naturalWidth * s, dh = bmp.naturalHeight * s;
            ctx.globalAlpha = alpha;
            ctx.drawImage(bmp, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
        }
    } else if (mode === 'blur') {
        // 照片放大铺满 + 高斯模糊当底纸；外扩 3 倍半径避免角部采样到边缘透出底色
        const radius = Math.max(1, Math.round((bg.opacity != null ? bg.opacity : 100) / 100 * 28 + 6));
        const pad = Math.ceil(radius * 3);
        ctx.filter = `blur(${radius}px)`;
        if (img) ctx.drawImage(img, -pad, -pad, cw + pad * 2, ch + pad * 2);
        ctx.filter = 'none';
    } else if (mode === 'texture') {
        const tex = getElementBitmap(bg.texture) || getTexture(bg.texture);
        if (tex && tex.complete && tex.naturalWidth) {
            const pattern = ctx.createPattern(tex, 'repeat');
            if (pattern) {
                pattern.setTransform(new DOMMatrix().scale(scale));
                ctx.globalAlpha = alpha;
                ctx.fillStyle = pattern;
                ctx.fillRect(0, 0, cw, ch);
            }
        }
    }
    ctx.restore();
}

// layers 的顺序就是 z 序：photo 之前是背景，photo 之后是前景。
// 画布尺寸按 photo 槽位比例与照片比例计算，照片 cover/contain 进槽位，不拉伸。
function renderAiLayerStyle(app) {
    const { image, template } = app;
    const img = photoSrc(image);
    const layers = aiLayersOf(template) || [];
    if (!img || !layers.length || !window.AiLayers) {
        renderPlaceholder(app, '#ffffff');
        return;
    }
    const nw = img.naturalWidth || img.width || 0;
    const nh = img.naturalHeight || img.height || 0;
    if (!nw || !nh) { renderPlaceholder(app, '#ffffff'); return; }

    // 横向传播 canvasRatio：机型卡片这类海报要固定 2:3，而不是由照片槽反推
    // maxBase 是纸面的长边上限。照片只占画面一小块（机型卡片的屏幕洞约 15% 宽），
    // 纸面多大照片就多大：预览按 6000 已经够看，导出却会把它变成"卡片里的缩略图"
    // （4000px 原图在 6000px 纸面上只剩 868px）。导出通道放宽到 8192（约 67MP，
    // 与"打印超大 8192px"档同量级、同一笔内存开销），照片像素直接多 36%。
    const exportLike = app.uiDprOverride === 1 || (typeof app.exportScale === 'number' && app.exportScale > 0);
    const maxBase = exportLike ? 8192 : 6000;
    // 机型卡片构图固定：先按版式固有条幅（经典 2:3 / 上下拼 4:5 / 左右拼 4:3）拿基准画布。
    // 用户另选画布比例时只把画布向外延展（纸面变大），卡片内容仍按基准尺寸居中绘制，
    // 相机、文字、屏幕照片都不会被拉伸或挤扁；非机型模板仍按所选比例直接出画布。
    // 左右拼画幅从编译器常量取（SIDE_RATIO = 4:3）：写死旧版 1:1 会把 4:3 的图层放进
    // 正方形基准框，内容只占中间 3/4 宽、屏幕照片与机身全部错位。
    const isDeviceCard = !!(template.device && template.device.id);
    const devVariant = String((template.device && template.device.variant) || '');
    const sideRatio = (window.QfsDeviceLayouts && window.QfsDeviceLayouts.SIDE_RATIO) || '4:3';
    const layoutRatio = isDeviceCard
        ? (devVariant === 'stack' ? '4:5' : devVariant === 'side' ? sideRatio : '2:3')
        : '';
    const size = window.AiLayers.computeFrameSize(nw, nh, layers, {
        maxBase,
        canvasRatio: layoutRatio || template.canvasRatio
    });
    const box = (layoutRatio && typeof window.AiLayers.deviceCanvasBox === 'function')
        ? window.AiLayers.deviceCanvasBox(size.W, size.H, template.canvasRatio, maxBase)
        : { W: size.W, H: size.H, baseW: size.W, baseH: size.H, offX: 0, offY: 0 };
    const baseW = box.baseW, baseH = box.baseH;
    const canvasW = box.W, canvasH = box.H;
    const offX = box.offX, offY = box.offY;
    const slot = size.slot;
    const ctx = setupCanvas(app, canvasW, canvasH);

    // 机型卡片只有一种底纸效果必须拒绝：旧工程里遗留的 canvasBg.mode='blur'（已下线）会把整张卡片
    // 变成虚化的照片，屏幕洞和照片一旦差几像素，缝里露出的就是虚化照片——用户看到的是「屏幕边上一条脏带」。
    // 底色 / 纸纹 / 底图照常生效：机型卡片首层那张铺满的米色 rect 就是它的「纸」，
    // 右栏「画布底纸」正是给这张纸换色换纹的入口（默认无底色 + 纯色 → 米色纸照旧，逐像素不变）。
    const cardBgMode = (template.canvasBg && template.canvasBg.mode) || 'solid';
    const skipPaper = isDeviceCard && cardBgMode === 'blur';
    // 延展出的画布纸面沿用卡片底纸颜色，避免出现一圈白边
    const paperLayer = isDeviceCard
        ? layers.find((l) => l && l.type === 'rect' && l.x === 0 && l.y === 0 && l.w === 1 && l.h === 1)
        : null;
    const paperFill = paperLayer && typeof paperLayer.fill === 'string' && paperLayer.fill.trim()
        ? paperLayer.fill.trim() : '';
    // 画布底纸接管：底色 / 纸纹 / 底图（旧版已下线的 blur 模式不算）
    const canvasPaperOn = !skipPaper && canvasBgActive(template);
    const isClassicCard = isDeviceCard && devVariant !== 'stack' && devVariant !== 'side';
    // 经典版「背景模糊」：开关打开且没有设画布底纸时，用主照片糊开当底（纸纱盖在上面保住深色字）。
    const classicBgOn = isClassicCard && template.deviceBgOn === true && !canvasPaperOn && !skipPaper;
    // 拼图版「背景模糊」：role:'bg' 照片层就是虚化底。老工程没写 deviceBgOn 时按「开着」处理；
    // 关掉开关（或设了画布底纸）时跳过这层，露出底纸。
    const mergeBgOff = !isClassicCard && template.deviceBgOn === false;
    const S = window.QfsDeviceSchema;
    const bgBlurScale = S && typeof S.deviceBgBlurScale === 'function'
        ? S.deviceBgBlurScale(template) : 1;
    const bgBrightScale = S && typeof S.deviceBgBrightScale === 'function'
        ? S.deviceBgBrightScale(template) : 1;
    // 白底/自定义底：AI 的背景层可以完整覆盖它；画布颜色优先
    const cColor = skipPaper ? '' : (typeof template.canvasColor === 'string' ? template.canvasColor.trim() : '');
    const _aiBg = typeof template.aiBackground === 'string' ? template.aiBackground : '';
    // 机型卡另选画布比例时，基准框（baseW × baseH）居中、多出来的区域用同一张照片虚化补满：
    // 整卡等比完整显示（不裁切、不拉伸），延展区不再是纯纸色。原生比例下 boxed=false，逐像素不变。
    const boxed = offX !== 0 || offY !== 0 || baseW !== canvasW || baseH !== canvasH;
    const extBlurBg = boxed && isDeviceCard;
    // 机型卡没设底纸且背景模糊关闭时的兜底纸色与版式自带米色纸一致，不留白
    ctx.fillStyle = paperFill || (isDeviceCard ? '#F7F4EC' : '#ffffff');
    ctx.fillRect(0, 0, canvasW, canvasH);
    if (extBlurBg && img) drawDeviceCanvasBlurBg(ctx, img, canvasW, canvasH, bgBlurScale, bgBrightScale);
    // 卡片内部底色 / 画布底纸：只在基准框内接管，不盖住延展区的虚化补边
    ctx.fillStyle = cColor || _aiBg || paperFill || (isDeviceCard ? '#F7F4EC' : '#ffffff');
    if (boxed) ctx.fillRect(offX, offY, baseW, baseH);
    else ctx.fillRect(0, 0, canvasW, canvasH);
    const clipBaseBox = () => {
        if (!boxed) return false;
        ctx.save();
        ctx.beginPath();
        ctx.rect(offX, offY, baseW, baseH);
        ctx.clip();
        return true;
    };

    // 画布底效果（背景模糊 / 画布材质）：铺在底色之上、图层之下
    const bgClipped = !skipPaper ? clipBaseBox() : false;
    if (!skipPaper) drawCanvasBackground(ctx, template, img, canvasW, canvasH);
    if (bgClipped) ctx.restore();
    // 经典版背景模糊：整张画布铺虚化照片，再盖一层半透明纸色（沿用卡片纸色）——
    // 经典版文字是深色墨，纸纱让字在任何照片上都读得清，又保留纸的质感。
    if (classicBgOn && img) {
        const clipped = clipBaseBox();
        const bgLayer = { type: 'photo', x: 0, y: 0, w: 1, h: 1, fit: 'cover', zoom: 1, blur: 0.03, role: 'bg' };
        window.AiLayers.drawPhoto(ctx, img, canvasW, canvasH, window.AiLayers.photoSlot(bgLayer, bgBlurScale, bgBrightScale));
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.fillStyle = paperFill || _aiBg || '#F7F4EC';
        ctx.fillRect(0, 0, canvasW, canvasH);
        ctx.restore();
        if (clipped) ctx.restore();
    }

    // 一张卡片可能有多个照片槽：上下拼图就是「屏幕缩略图 + 下方原图」各一次。
    // 所以不能只切一段，按图层顺序逐段渲染，遇到 photo 就画照片。
    const photoIdxs = window.AiLayers.findPhotoIndexes
        ? window.AiLayers.findPhotoIndexes(layers)
        : [size.photoIndex >= 0 ? size.photoIndex : window.AiLayers.fallbackPhotoIndex(layers)];
    // 拖动 AI 图层时把该层从这一帧里摘掉，得到「不含被拖元素」的静态背景，
    // 交给 app-render 的拖拽快通道缓存（和用户元素的 _skipUserEl 同一思路）。
    const skip = app._skipAiLayer;
    // 画布底 / 画布颜色接管底色时，跳过首层那张铺满的 rect，否则它会盖住效果。
    // 经典版开背景模糊时，那张铺满的米色 rect 也要让位（否则挡住虚化照片）。
    // 拼图版的 role:'bg' 照片是预设自带的「虚化纸」，设了画布底纸或关掉背景模糊后要让位。
    const skipBase = (canvasBgActive(template) || classicBgOn) && !skipPaper;
    const skipBgPhotos = isDeviceCard && (canvasPaperOn || mergeBgOff);
    const keep = (l) => l !== skip && !(
        skipBase && l && l.type === 'rect' && l.x === 0 && l.y === 0 && l.w === 1 && l.h === 1
    ) && !(
        skipBgPhotos && l && l.type === 'photo' && String(l.role || '').toLowerCase() === 'bg'
    );
    // 机身 PNG/SVG 首帧还没加载完：加载完要求重绘一次（AiLayers 内部只通知一次，不会成环）
    const onAssetReady = () => { if (app.scheduleRender) app.scheduleRender(); };
    // 卡片内容一律画在基准框（baseW × baseH）里：延展画布只改变纸面大小，
    // 框内坐标系与固有条幅完全相同，相机不被拉伸。
    const drawW = baseW, drawH = baseH;
    if (boxed) {
        ctx.save();
        ctx.translate(offX, offY);
    }
    let cursor = 0;
    // 主照片槽这一帧实际画出来的展示框（fit:auto 横图会撑宽，见 AiLayers.autoPhotoBox）：
    // _photoRect 必须跟着真实绘制区域走，否则蒙版/取景换算会偏。
    let mainDrawnBox = null;
    for (const pIdx of photoIdxs) {
        const seg = layers.slice(cursor, pIdx).filter(keep);
        window.AiLayers.render(ctx, seg, drawW, drawH, onAssetReady);
        const pl = layers[pIdx];
        const skipBg = skipBgPhotos && pl && String(pl.role || '').toLowerCase() === 'bg';
        if (pl !== skip && !skipBg) {
            const pslot = window.AiLayers.photoSlot(pl, bgBlurScale, bgBrightScale);
            window.AiLayers.drawPhoto(ctx, img, drawW, drawH, pslot);
            // _photoRect 跟随主照片（屏幕洞图/主槽），不跟 role:'bg' 的背景虚化纸走
            if (!mainDrawnBox && pslot._drawRect && String(pl.role || '').toLowerCase() !== 'bg') mainDrawnBox = pslot._drawRect;
        }
        cursor = pIdx + 1;
    }
    const tailLayers = layers.slice(cursor).filter(keep);
    // 第一个照片槽仍是「主槽」：拖照片改取景、蒙版定位都认它（照片已在上面那段画过，别重画）
    // 当前这一帧的 photo 槽（含可移动余量），拖照片改取景时要用
    app._photoSlot = slot;
    // 槽位带旋转时（左右拼的倒置机身），画布上看得见的是宽高互换的那一块
    const slotRot = Math.abs(Math.round(Number(slot.rotate) || 0)) % 180 === 90;
    if (slotRot) {
        const scx = offX + (slot.x + slot.w / 2) * drawW, scy = offY + (slot.y + slot.h / 2) * drawH;
        const rw = slot.h * drawW, rh = slot.w * drawH;
        app._photoRect = { x: scx - rw / 2, y: scy - rh / 2, w: rw, h: rh };
    } else if (mainDrawnBox) {
        app._photoRect = {
            x: offX + mainDrawnBox.x, y: offY + mainDrawnBox.y,
            w: mainDrawnBox.w, h: mainDrawnBox.h
        };
    } else {
        app._photoRect = {
            x: offX + slot.x * drawW, y: offY + slot.y * drawH,
            w: slot.w * drawW, h: slot.h * drawH
        };
    }

    window.AiLayers.render(ctx, tailLayers, drawW, drawH, onAssetReady);
    if (boxed) ctx.restore();

    // 全局光影（模板可选；AI 模板默认没有）
    applyGlobalLight(ctx, template.lightEffect, canvasW, canvasH);

    // 整体圆角卡片（模板可选）
    const card = computeCardRadii(template, canvasW, canvasH);
    if (card.outerRound) {
        punchRoundedCorners(ctx, 0, 0, canvasW, canvasH, card.tl, card.tr, card.bl, card.br);
    }

    // 基准坐标 → 后备像素
    ctx.restore();

    // 元素叠层：用户自己的文字/贴纸/Logo 仍然画在 AI 边框之上，保持可编辑
    const cw = app.dom.canvas.width, ch = app.dom.canvas.height;
    const scl = canvasW > 0 ? cw / canvasW : 1;
    const textScl = (app.dom.canvas._logW > 1) ? cw / app.dom.canvas._logW : 1;
    const stripTop = (offY + (slot.y + slot.h) * drawH) * scl;
    const cardClip = beginCardClip(ctx, template, cw, ch);
    drawOrderedUserElements(ctx, template, cw, ch, { exif: true, scl: textScl, stripTop });
    drawDraftText(ctx, template, cw, ch, textScl);
    if (cardClip) ctx.restore();

    app.applyZoomStyle();
}

function layerCornerRadii(layer, w, h) {
    const lcc = (layer && layer.cornerConfig) || {};
    const maxR = Math.min(w, h) / 2;
    const all = clamp(lcc.cornerRadiusAll || 0, 0, maxR);
    const one = (v) => (v || 0) > 0 ? Math.min(v, maxR) : all;
    return { tl: one(lcc.cornerRadiusTL), tr: one(lcc.cornerRadiusTR), bl: one(lcc.cornerRadiusBL), br: one(lcc.cornerRadiusBR) };
}

// 以圆角路径(如果有)裁剪后填充矩形;无圆角时与 fillRect 完全一致
function fillLayerRect(ctx, x, y, w, h, corners) {
    const r = corners && (corners.tl || corners.tr || corners.bl || corners.br);
    if (r) {
        ctx.save();
        buildRoundedPath(ctx, x, y, w, h, corners.tl, corners.tr, corners.bl, corners.br);
        ctx.clip();
        ctx.fillRect(x, y, w, h);
        ctx.restore();
    } else {
        ctx.fillRect(x, y, w, h);
    }
}

function drawSingleLayer(ctx, layer, cw, ch, margin) {
    const bx = (margin.marginLeft || 0) + (layer.marginLeft || 0);
    const by = (margin.marginTop || 0) + (layer.marginTop || 0);
    const bw = cw - (margin.marginLeft || 0) - (margin.marginRight || 0) - (layer.marginLeft || 0) - (layer.marginRight || 0);
    const bh = ch - (margin.marginTop || 0) - (margin.marginBottom || 0) - (layer.marginTop || 0) - (layer.marginBottom || 0);
    if (bw <= 0 || bh <= 0) return;

    const corners = layerCornerRadii(layer, bw, bh);
    const fill = layer.fillConfig || {};
    if ((fill.fillType || 'solid') === 'blur') {
        // 模糊底要画图，不能只设 fillStyle
        fillLayerPhotoBlur(ctx, fill, bx, by, bw, bh, corners);
    } else {
        applyFill(ctx, fill, bx, by, bw, bh);
        fillLayerRect(ctx, bx, by, bw, bh, corners);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    const stroke = layer.strokeConfig || {};
    if ((stroke.strokeWidth || 0) > 0) {
        applyStroke(ctx, stroke, bx, by, bw, bh, corners);
    }
}

function drawLayerShadowGlow(ctx, layer, cw, ch, margin) {
    const sg = layer.shadowGlowConfig || {};
    if (sg.shadowEnable !== 1 && sg.glowEnable !== 1) return;

    const lx = (margin.marginLeft || 0) + (layer.marginLeft || 0);
    const ly = (margin.marginTop || 0) + (layer.marginTop || 0);
    const lw = cw - (margin.marginLeft || 0) - (margin.marginRight || 0) - (layer.marginLeft || 0) - (layer.marginRight || 0);
    const lh = ch - (margin.marginTop || 0) - (margin.marginBottom || 0) - (layer.marginTop || 0) - (layer.marginBottom || 0);

    const corners = layerCornerRadii(layer, lw, lh);

    // 阴影
    if (sg.shadowEnable === 1) {
        ctx.save();
        ctx.shadowColor = rgba(parseColor(sg.shadowColorHex, sg.shadowOpacity));
        ctx.shadowBlur = sg.shadowBlur || 0;
        ctx.shadowOffsetX = sg.shadowOffsetX || 0;
        ctx.shadowOffsetY = sg.shadowOffsetY || 0;
        // Canvas ??spread,用略大的填充近似(与原版注释一??
        applyFill(ctx, layer.fillConfig || {}, lx, ly, lw, lh);
        fillLayerRect(ctx, lx, ly, lw, lh, corners);
        ctx.restore();
    }

    // 辉光:以辉光色本身为填充源
    if (sg.glowEnable === 1) {
        const glowColor = parseColor(sg.glowColorHex, sg.glowOpacity);
        ctx.save();
        ctx.shadowColor = rgba(glowColor);
        ctx.shadowBlur = sg.glowBlur || 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
        ctx.fillStyle = rgba(glowColor);
        fillLayerRect(ctx, lx, ly, lw, lh, corners);
        ctx.restore();
    }
}

function applyFill(ctx, fill, x, y, w, h) {
    const type = fill.fillType || 'solid';
    if (type === 'gradient') { applyGradient(ctx, fill, x, y, w, h); return; }
    if (type === 'transparent') { ctx.fillStyle = 'rgba(0,0,0,0)'; return; }
    // 照片配色：整张缩到 1×1 取平均色，当作能代表画面的底色
    if (type === 'photo') {
        const app = (typeof window !== 'undefined') ? window.App : null;
        const img = app && app.image && app.image.el;
        ctx.fillStyle = photoFillColor(img, rgba(parseColor(fill.fillHex, fill.fillOpacity)));
        return;
    }
    if (type === 'texture' && fill.textureSrc && setTextureFill(ctx, fill, x, y, w, h)) return;
    ctx.fillStyle = rgba(parseColor(fill.fillHex, fill.fillOpacity));
}

// 每张照片只算一次平均色（WeakMap 以图片元素为键，换照片自动失效）
const PHOTO_FILL_CACHE = new WeakMap();
function photoFillColor(img, fallback) {
    if (!img || !img.naturalWidth) return fallback || '#ffffff';
    if (PHOTO_FILL_CACHE.has(img)) return PHOTO_FILL_CACHE.get(img);
    let col = fallback || '#ffffff';
    try {
        const c = document.createElement('canvas');
        c.width = 1; c.height = 1;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, 1, 1);
        const d = g.getImageData(0, 0, 1, 1).data;
        if (d[3] > 0) col = 'rgb(' + d[0] + ',' + d[1] + ',' + d[2] + ')';
    } catch (_) { /* 取不到色就退回给定底色 */ }
    PHOTO_FILL_CACHE.set(img, col);
    return col;
}

// 图片模糊：把照片放大后整块糊掉当底色。模糊后看不出等比变形，直接拉伸即可。
function fillLayerPhotoBlur(ctx, fill, x, y, w, h, corners) {
    const app = (typeof window !== 'undefined') ? window.App : null;
    const img = app && app.image && app.image.el;
    ctx.save();
    const r = corners && (corners.tl || corners.tr || corners.bl || corners.br);
    if (r) {
        buildRoundedPath(ctx, x, y, w, h, corners.tl, corners.tr, corners.bl, corners.br);
        ctx.clip();
    }
    if (img && img.naturalWidth > 0) {
        const br = Math.max(1, Number(fill.blurRadius) || 40);
        const pad = Math.ceil(br * 3);
        const dim = clamp(Number(fill.blurDim == null ? 100 : fill.blurDim), 20, 100) / 100;
        ctx.filter = 'blur(' + br + 'px)' + (dim < 1 ? ' brightness(' + dim + ')' : '');
        ctx.drawImage(img, x - pad, y - pad, w + pad * 2, h + pad * 2);
        ctx.filter = 'none';
    } else {
        ctx.fillStyle = rgba(parseColor(fill.fillHex, fill.fillOpacity));
        ctx.fillRect(x, y, w, h);
    }
    ctx.restore();
}

function applyGradient(ctx, fill, x, y, w, h) {
    const stops = (fill.gradientStops || []).map(s => ({
        pos: s.position || 0,
        c: parseColor(s.color, fill.gradientOpacity),
    }));
    if (!stops.length) { ctx.fillStyle = '#ffffff'; return; }
    const angle = (fill.gradientAngle || 0) * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const cx = x + w / 2, cy = y + h / 2;
    const dx = Math.abs(w * cos / 2) + Math.abs(h * sin / 2);
    const dy = Math.abs(w * sin / 2) + Math.abs(h * cos / 2);
    let grad;
    if (fill.gradientType === 'radial') {
        grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(dx, dy));
    } else {
        const x0 = cx - dx, y0 = cy - dy, x1 = cx + dx, y1 = cy + dy;
        grad = ctx.createLinearGradient(x0, y0, x1, y1);
    }
    for (const s of stops) grad.addColorStop(clamp(s.pos, 0, 1), rgba(s.c));
    ctx.fillStyle = grad;
}

const TEXTURE_CACHE = {};
function getTexture(name) {
    if (!name) return null;
    if (TEXTURE_CACHE[name] && TEXTURE_CACHE[name].complete && TEXTURE_CACHE[name].naturalWidth > 0) return TEXTURE_CACHE[name];
    if (TEXTURE_CACHE[name]) return null;
    const app = (typeof window !== 'undefined' && window.App) ? window.App : null;
    const t = app && app.textures ? app.textures.find(x => x.name === name) : null;
    if (!t) return null;
    const im = window.qfsImage();
    im.onload = () => { if (window.App) window.App.requestRender(); };
    im.src = t.dataUrl;
    TEXTURE_CACHE[name] = im;
    return null;
}

// 元素位图:纹理名或 dataUrl 均可(贴纸 dataUrl / Logo 图标 / 内置纹理走同一缓存)
/* exported getElementBitmap */ function getElementBitmap(src) {
    if (!src) return null;
    if (TEXTURE_CACHE[src] && TEXTURE_CACHE[src].complete && TEXTURE_CACHE[src].naturalWidth > 0) return TEXTURE_CACHE[src];
    // 复用 App 已经加载好的 Logo 位图:addLogoElement 把图标预加载进 logoImgCache 后再入列,
    // 但引擎原本只会从自己的 TEXTURE_CACHE 读 —— 两者是不同 Image 对象,导致引擎首帧看不到图、
    // 要等 TEXTURE_CACHE 那张自己加载完再 onload→requestRender 补一帧。这一帧若被合并/丢弃,
    // 就会出现「拖上去了但 logo 不显示,得再动一下鼠标才出来」的间歇现象。
    // 这里优先用已就绪的 logoImgCache 图,首帧即绘制,彻底去掉这层时序依赖。
    const app = (typeof window !== 'undefined' && window.App) ? window.App : null;
    if (app && app.logoImgCache && app.logoImgCache[src]
        && app.logoImgCache[src].complete && app.logoImgCache[src].naturalWidth > 0) {
        TEXTURE_CACHE[src] = app.logoImgCache[src];
        return TEXTURE_CACHE[src];
    }
    if (TEXTURE_CACHE[src]) return null; // 加载中
    let url = src;
    const tex = app && app.textures ? app.textures.find(x => x.name === src) : null;
    if (tex && tex.dataUrl) url = tex.dataUrl;
    const im = window.qfsImage();
    im.onload = () => { if (app) app.requestRender(); };
    im.onerror = () => { TEXTURE_CACHE[src] = null; };
    im.src = url;
    TEXTURE_CACHE[src] = im;
    return null;
}
function mapBlend(blend) {
    if (blend === 'multiply') return 'multiply';
    if (blend === 'screen') return 'screen';
    if (blend === 'overlay') return 'overlay';
    return null;
}
// 设置纹理填充画刷到当前 ctx.fillStyle(含缩放/偏移/混合/透明度),返回 true 表示成功。
// 注意:不在这里 drawImage/fillRect,而是交由 fillLayerRect 做圆角裁剪后再 fill,
// 这样纹理既能被圆角裁剪,也不会被随后 callLayerRect 的旧 fillStyle 覆盖。
function setTextureFill(ctx, fill, x, y) {
    const name = fill.textureSrc;
    const tex = TEXTURE_CACHE[name];
    if (!tex || !tex.complete || !tex.naturalWidth) {
        getTexture(name);
        return false;
    }
    try {
        const scale = fill.textureScale || 1;
        const pattern = ctx.createPattern(tex, 'repeat');
        if (!pattern) return false;
        pattern.setTransform(new DOMMatrix()
            .translate(x + (fill.textureOffsetX || 0), y + (fill.textureOffsetY || 0))
            .scale(scale));
        const blend = mapBlend(fill.textureBlend);
        if (blend) ctx.globalCompositeOperation = blend;
        ctx.globalAlpha = clamp((fill.textureOpacity == null ? 100 : fill.textureOpacity) / 100, 0, 1);
        ctx.fillStyle = pattern;
        return true;
    } catch (e) {
        return false;
    }
}

function applyStroke(ctx, stroke, x, y, w, h, corners) {
    const sw = stroke.strokeWidth || 0;
    const pos = stroke.strokePos || 'inside';
    const inset = pos === 'inside' ? 0 : pos === 'center' ? sw / 2 : sw;
    ctx.strokeStyle = rgba(parseColor(stroke.strokeColorHex, stroke.strokeOpacity));
    ctx.lineWidth = sw;
    if (stroke.strokeDashArray && stroke.strokeDashArray.length) {
        ctx.setLineDash(stroke.strokeDashArray);
        ctx.lineDashOffset = stroke.strokeDashOffset || 0;
    }
    const r = corners && (corners.tl || corners.tr || corners.bl || corners.br);
    if (r) {
        const d = 2 * inset;
        buildRoundedPath(ctx, x + inset, y + inset, w - d, h - d,
            Math.max(0, corners.tl - inset), Math.max(0, corners.tr - inset),
            Math.max(0, corners.bl - inset), Math.max(0, corners.br - inset));
        ctx.stroke();
    } else {
        ctx.strokeRect(x + inset, y + inset, w - 2 * inset, h - 2 * inset);
    }
    ctx.setLineDash([]);
}

// 构建圆角矩形路径(与原??buildRoundedPath 一??
function buildRoundedPath(ctx, x, y, w, h, tl, tr, bl, br) {
    ctx.beginPath();
    appendRoundedPath(ctx, x, y, w, h, tl, tr, bl, br);
}

// 不重置当前路径地追加一条圆角矩形子路径(供 evenodd 双路径镂空等复用)
function appendRoundedPath(ctx, x, y, w, h, tl, tr, bl, br) {
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + w - tr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
    ctx.lineTo(x + w, y + h - br);
    ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
    ctx.lineTo(x + bl, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
    ctx.lineTo(x, y + tl);
    ctx.quadraticCurveTo(x, y, x + tl, y);
    ctx.closePath();
}

// 用 destination-out 镂空矩形四角外的圆角外侧区域(等效"圆角裁剪"),且不影响已画内容的其他区域。
// 与 clip 的差别:照片 drawImage 全程不处于裁剪态,规避 Chromium 裁剪态缩放照片的高频纹理混叠横线。
function punchRoundedCorners(ctx, x, y, w, h, tl, tr, bl, br) {
    if (!tl && !tr && !bl && !br) return;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    appendRoundedPath(ctx, x, y, w, h, tl || 0, tr || 0, bl || 0, br || 0);
    ctx.fill('evenodd');
    ctx.restore();
}

// 在无 clip 的离屏画布上画照片并镂空四角，再按设备像素 1:1 贴回主画布。
// 这样圆角边缘由照片自身的不透明像素决定，不会透出背景模糊卡片 Step 1 的白色衬底。
function drawPhotoWithCorners(ctx, img, x, y, w, h, tl, tr, bl, br) {
    const sc = Math.abs(ctx.getTransform().a) || 1;
    const tmpW = Math.max(1, Math.round(w * sc));
    const tmpH = Math.max(1, Math.round(h * sc));
    const tmp = document.createElement('canvas');
    tmp.width = tmpW; tmp.height = tmpH;
    const tg = tmp.getContext('2d');
    tg.setTransform(sc, 0, 0, sc, 0, 0);
    tg.drawImage(img, 0, 0, w, h);
    punchRoundedCorners(tg, 0, 0, w, h, tl, tr, bl, br);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(tmp, Math.round(x * sc), Math.round(y * sc), tmpW, tmpH);
    ctx.restore();
}

// 照片绘制(投影 + 圆角裁剪),与原??drawOriginImage 一??
function drawOriginImage(ctx, img, margin, cw, ch, template) {
    // 照片同步画幅:画布比例非「原始」且开启同步时,照片按画布(内容区)比例 cover 填满,
    // 超出部分在绘制时被内容区裁掉 —— 照片显示比例与边框/画布比例一致,不留空白。
    // 关闭(默认)保持原行为:照片完整,画布向目标比例补齐(可能留白)。
    const ratio = template.canvasRatio;
    const syncOn = template.canvasSync === 1 && ratio && ratio !== 'original';
    let iw = img.naturalWidth * (margin.imgScale || 1);
    let ih = img.naturalHeight * (margin.imgScale || 1);
    const usableW = cw - (margin.marginLeft || 0) - (margin.marginRight || 0);
    const usableH = ch - (margin.marginTop || 0) - (margin.marginBottom || 0);
    if (syncOn) {
        // cover:放大到覆盖整个内容区(比例与画布一致),居中后多出的部分在照片本体绘制时裁掉
        const nw = Math.max(1, img.naturalWidth), nh = Math.max(1, img.naturalHeight);
        const k = Math.max(usableW / nw, usableH / nh) * (margin.imgScale || 1);
        iw = nw * k;
        ih = nh * k;
    }
    const ox = (margin.marginLeft || 0) + (usableW - iw) / 2 + (margin.imgOffsetX || 0);
    const oy = (margin.marginTop || 0) + (usableH - ih) / 2 + (margin.imgOffsetY || 0);
    const rect = { x: ox, y: oy, w: iw, h: ih };
    const corner = template.cornerConfig || {};
    let rTL = corner.cornerRadiusTL || 0, rTR = corner.cornerRadiusTR || 0;
    let rBL = corner.cornerRadiusBL || 0, rBR = corner.cornerRadiusBR || 0;
    // 照片圆角只由右侧栏 cornerRadius 控制;outerRound 仅作用于边框/卡片外角,不强改照片
    const hasCorner = rTL > 0 || rTR > 0 || rBL > 0 || rBR > 0;

    // 照片后的投影:优先使用图层中启用的阴影参数
    let photoShadow = null;
    for (const layer of (template.layerList || [])) {
        const sg = layer.shadowGlowConfig;
        if (sg && sg.shadowEnable === 1) { photoShadow = sg; break; }
    }

    if (photoShadow) {
        if (photoShadow.sideShadow !== 1) {
            // 四边均匀投影:投影从照片四周均匀扩散(偏移恒为 0)
            ctx.save();
            ctx.shadowColor = rgba(parseColor(photoShadow.shadowColorHex, photoShadow.shadowOpacity));
            ctx.shadowBlur = photoShadow.shadowBlur || 0;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 0;
            if (hasCorner) {
                buildRoundedPath(ctx, ox, oy, iw, ih, rTL, rTR, rBL, rBR);
                ctx.clip();
            }
            ctx.drawImage(img, ox, oy, iw, ih);
            ctx.restore();
        } else {
            // 立体悬浮卡片(浮影白框):白色衬边 + 环境阴影(????大模?? + 接触阴影(????小模?? + 卡片本体
            const matL = margin.marginLeft, matT = margin.marginTop;
            const matR = margin.marginRight, matB = margin.marginBottom;
            const cx = ox - matL, cy = oy - matT;
            const cw2 = iw + matL + matR, ch2 = ih + matT + matB;
            const sc = parseColor(photoShadow.shadowColorHex, photoShadow.shadowOpacity);
            const blur = Math.max(4, photoShadow.shadowBlur || 0);
            const offX = photoShadow.shadowOffsetX || 0, offY = photoShadow.shadowOffsetY || 0;

            // 环境阴影:大模糊、浅色、偏移更??            
            ctx.save();
            ctx.shadowColor = `rgba(${Math.round(sc.r)},${Math.round(sc.g)},${Math.round(sc.b)},${sc.a * 0.6})`;
            ctx.shadowBlur = blur * 1.5;
            ctx.shadowOffsetX = offX * 2.4;
            ctx.shadowOffsetY = offY * 2.4;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(cx, cy, cw2, ch2);
            ctx.restore();

            // 接触阴影:小模糊、深色、紧贴卡??            
            ctx.save();
            ctx.shadowColor = rgba(sc);
            ctx.shadowBlur = blur * 0.5;
            ctx.shadowOffsetX = offX * 0.5;
            ctx.shadowOffsetY = offY * 0.5;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(cx, cy, cw2, ch2);
            ctx.restore();

            // 卡片本体(白色衬边)
            ctx.save();
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(cx, cy, cw2, ch2);
            ctx.restore();
        }
} else if (corner.outerRound !== 1) {
        // 默认小阴影:圆角卡片(outerRound)四角镂空后,偏移阴影会从镂空角/右侧/下侧漏出黑边,不再绘制
            ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        if (hasCorner) {
            buildRoundedPath(ctx, ox + 5, oy + 5, iw, ih, rTL, rTR, rBL, rBR);
            ctx.fill();
        } else {
            ctx.fillRect(ox + 5, oy + 5, iw, ih);
        }
        ctx.restore();
    }

    // 照片本体:同尺寸临时画布(设备分辨率)绘制后单独镂空四角,再 1:1 贴回主画布。
    // 这样照片圆角外露出下方边框/卡片本体,而不会把边框凿穿成透明(否则深色主题下四角透出黑底);
    // 主画布 drawImage 全程不处于裁剪态,规避裁剪态缩放照片产生的高频纹理摩尔纹横线。
    // 同步画幅时把照片裁到内容区内(照片 cover 后超出边距/画布的部分不绘制)
    if (syncOn) { ctx.save(); ctx.beginPath(); ctx.rect(margin.marginLeft || 0, margin.marginTop || 0, usableW, usableH); ctx.clip(); }
    if (hasCorner) {
        const sc = Math.abs(ctx.getTransform().a) || 1;
        const tmpW = Math.max(1, Math.round(iw * sc));
        const tmpH = Math.max(1, Math.round(ih * sc));
        const tmp = document.createElement('canvas');
        tmp.width = tmpW; tmp.height = tmpH;
        const tg = tmp.getContext('2d');
        tg.setTransform(sc, 0, 0, sc, 0, 0);
        tg.drawImage(img, 0, 0, iw, ih);
        punchRoundedCorners(tg, 0, 0, iw, ih, rTL, rTR, rBL, rBR);
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(tmp, ox * sc, oy * sc, tmpW, tmpH);
        ctx.restore();
    } else {
        ctx.drawImage(img, ox, oy, iw, ih);
    }
    if (syncOn) ctx.restore();
    return rect;
}

// 形状遮罩:仅胶片齿??原版 applyShapeMask)
function applyShapeMask(ctx, filmTearConfig, cw, ch, margin) {
    if (filmTearConfig && filmTearConfig.filmPerforationEnable === 1) {
        drawFilmPerforations(ctx, filmTearConfig, cw, ch, margin);
    }
}

// 白色齿孔(原版 drawFilmPerforations:hstrip 上下两条轨道,否则左右竖列)
// 锚定到照片区(??baseMargin 内侧):web 预设把胶片条作为照片区图??页边留白属页面背??
// margin ??0 时与原版画布原点一致??
function drawFilmPerforations(ctx, config, cw, ch, margin) {
    const size = config.filmPerforationSize || 0;
    const spacing = config.filmPerforationSpacing || 0;
    const isRound = config.filmPerforationType === 'round';
    const horizontal = config.filmPerforationType === 'hstrip';
    // 步长守卫:size/spacing ??0 或负数时保证循环推进
    const stepX = Math.max(1, size + spacing);
    const stepY = Math.max(1, size + spacing);
    const m = 15;
    const ax = (margin && margin.marginLeft) || 0;
    const ay = (margin && margin.marginTop) || 0;
    const aw = cw - ax - ((margin && margin.marginRight) || 0);
    const ah = ch - ay - ((margin && margin.marginBottom) || 0);
    ctx.fillStyle = '#ffffff';
    if (horizontal) {
        const yTop = ay + m;
        const yBottom = ay + ah - m - size;
        let x = ax + m;
        while (x + size <= ax + aw - m) {
            ctx.fillRect(x, yTop, size, size);
            ctx.fillRect(x, yBottom, size, size);
            x += stepX;
        }
    } else {
        let y = ay + m;
        while (y + size <= ay + ah - m) {
            for (const xv of [ax + m, ax + aw - m - size]) {
                if (isRound) { ctx.beginPath(); ctx.arc(xv + size / 2, y + size / 2, size / 2, 0, Math.PI * 2); ctx.fill(); }
                else ctx.fillRect(xv, y, size, size);
            }
            y += stepY;
        }
    }
}

// 全局光影(暗角 MULTIPLY + 漏光 SCREEN + 胶片颗粒 OVERLAY)
// ── 胶片颗粒 ──
// 噪声砖缓存:key = 砖边长(强度不进 key,同一张砖用不同 alpha 复用)。
// 之所以要缓存:一帧 4000×3455 的画布若每帧重算 1400 万个随机数,拖滑块会直接卡死。
const GRAIN_TILE_CACHE = {};
// 砖尺寸的键空间是 96..1408 的整数(约 1300 档),而单块最大 1408²×4 ≈ 7.9MB。
// 不设上限时:拖动留白/缩放会让画布尺寸每帧微变 → 每帧生成一块新砖 → 一次拖拽就能涨到 GB 级。
// 保留最近 8 块(预览尺寸下每块约 1-2MB)即可覆盖"预览 + 导出"的常用档位。
// 砖由固定盐的 LCG 确定性生成(见 GRAIN_SALT),淘汰后重算的像素完全一致 ——
// 这是纯内存回收,不改变任何输出。
const GRAIN_TILE_ORDER = [];
const GRAIN_TILE_MAX = 8;
// 固定盐值:同一张图 + 同一个尺寸永远得到同一张颗粒图。
// 绝不能用 Math.random() —— 否则每帧颗粒都在跳(预览"沙沙"响),
// 而且视觉回归基线永远对不上。
const GRAIN_SALT = 20240816;

function grainTile(size) {
    if (GRAIN_TILE_CACHE[size]) return GRAIN_TILE_CACHE[size];
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const g = c.getContext('2d');
    const img = g.createImageData(size, size);
    const d = img.data;
    // 固定种子的 LCG:不用 Math.random,理由见 GRAIN_SALT
    let seed = (Math.imul(size, 2654435761) ^ GRAIN_SALT) >>> 0;
    for (let i = 0; i < d.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        // 取高 16 位映射到 0..255,低 16 位在这类 LCG 里周期过短、分布不均
        const v = 58 + ((seed >>> 16) & 255) * (140 / 255);   // 58..198,均值 128
        d[i] = v; d[i + 1] = v; d[i + 2] = v;
        d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    GRAIN_TILE_CACHE[size] = c;
    GRAIN_TILE_ORDER.push(size);
    while (GRAIN_TILE_ORDER.length > GRAIN_TILE_MAX) {
        const old = GRAIN_TILE_ORDER.shift();
        if (old !== size) delete GRAIN_TILE_CACHE[old];
    }
    return c;
}

// 颗粒层:强度 0~100(%)
// 砖边长跟着画布走(约 min/3.2),而不是写死 —— 写死的话预览(约 1000px)和
// 导出(4000px)的颗粒相对大小会差 4 倍,导出后"看不清颗粒",预览与成品对不上。
    // 300px 短边 → 94px 砖;3000px 短边(4000x3000 图)→ 938px 砖,
    // 两者的"每张画布几颗颗粒"一致。
    // 单块上限 1408px 是为了让超大图别生成上千万像素的砖(约 6MB,首次会卡一下);
    // 超出后颗粒相对画布会略微变细,对观感无影响。
function applyFilmGrain(ctx, light, cw, ch) {
    if (!light || light.filmGrainEnable !== 1) return;
    const amt = clamp((light.filmGrainIntensity || 0) / 100, 0, 1);
    if (amt <= 0) return;
    const size = clamp(Math.round(Math.min(cw, ch) / 3.2), 96, 1408);
    const tile = grainTile(size);
    ctx.save();
    // OVERLAY:亮处被提亮、暗处被压暗 —— 这才是胶片颗粒的质感。
    // 用 'lighter'(纯加噪)会把整张图提成灰雾,像蒙了层纱,不是颗粒。
    // 噪声砖必须**居中在 128**:OVERLAY 的枢轴是 0.5,overlay(base,128) === base,
    // 砖均值偏离 128 就等于给照片加了一层曝光。实测均值 172 的砖会把 1200px 图的
    // 平均亮度从 172 抬到 201(强度 100% 时),那就不是颗粒而是"把照片调亮了"。
    ctx.globalCompositeOperation = 'overlay';
    // 强度→alpha 用 1.5 次幂(而不是平方)。这条曲线是被仓库里已有的 10 个
    // filmGrainEnable:1 预设逼出来的:它们的 filmGrainIntensity 全落在 6~18。
    // 平方曲线下 6 档的 alpha 只有 0.0036,实测最大 RGB 差 0 —— 加载后画面一个
    // 像素都不变,等于"字段有、渲染无"换了个形式又造一遍。1.5 次幂把
    // 6/10/18 档变成 1.5%/3.2%/7.6% alpha,颗粒细腻但确实看得见;
    // 100 档仍是 alpha=1,推得满。
    ctx.globalAlpha = Math.pow(amt, 1.5);
    const pat = ctx.createPattern(tile, 'repeat');
    if (pat) { ctx.fillStyle = pat; ctx.fillRect(0, 0, cw, ch); }
    ctx.restore();
}

function applyGlobalLight(ctx, light, cw, ch) {
    if (!light) return;
    if (light.vignetteEnable === 1) {
        // 双向晕影（与 Lightroom / Camera Raw 同向）：负值压暗四角，正值提亮四角。
        // 老数据只有 0..100 的正值，走同一分支，观感不变。
        const raw = (Number(light.vignetteStrength) || 0) / 100;
        const s = Math.abs(raw);
        if (s > 0) {
            // 羽化：以前只存不用（死滑块）。这里把它接上，且特意让「50」还原旧几何
            // （内圈透明止点 = 1 - s），所以老预设/老草稿的画面不会因为这次改动而变。
            // <50 收得更紧（暗角更贴边），>50 过渡起点更早（更柔、覆盖更大）。
            const feather = light.vignetteFeather != null ? Number(light.vignetteFeather) : 50;
            const mid = Math.max(0, Math.min(1, 1 - s * (0.5 + (isFinite(feather) ? feather : 50) / 100)));
            const r = Math.max(cw, ch) / 2;
            const grad = ctx.createRadialGradient(cw / 2, ch / 2, 0, cw / 2, ch / 2, r);
            const tint = raw < 0 ? '0,0,0' : '255,255,255';
            grad.addColorStop(0, `rgba(${tint},0)`);
            grad.addColorStop(mid, `rgba(${tint},0)`);
            grad.addColorStop(1, `rgba(${tint},${Math.min(1, s)})`);
            ctx.save();
            // 压暗走 multiply、提亮走 screen：两者都是「以原图为准」的混合，
            // 不会像 lighter 那样把亮的角落直接烧成纯白。
            ctx.globalCompositeOperation = raw < 0 ? 'multiply' : 'screen';
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, cw, ch);
            ctx.restore();
        }
    }
    if (light.lightLeakEnable === 1) {
        const op = light.lightLeakOpacity / 100;
        const type = light.lightLeakType || 'warm';
        let core, mid;
        if (type === 'cool') { core = [120, 200, 255]; mid = [70, 150, 255]; }
        else if (type === 'magenta') { core = [255, 140, 220]; mid = [220, 90, 255]; }
        else { core = [255, 190, 110]; mid = [255, 130, 60]; }
        const a = (light.lightLeakAngle || 0) * Math.PI / 180;
        const dx = Math.cos(a), dy = Math.sin(a);
        // 光源位于画布边缘外侧,光束与光晕从该方向射入画??
        const sx = cw / 2 + dx * cw * 0.58;
        const sy = ch / 2 + dy * ch * 0.58;

        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        // 1) 大范围柔光晕
        const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, Math.max(cw, ch) * 0.85);
        halo.addColorStop(0, `rgba(${mid[0]},${mid[1]},${mid[2]},${clamp(op * 0.45, 0, 1)})`);
        halo.addColorStop(0.35, `rgba(${mid[0]},${mid[1]},${mid[2]},${clamp(op * 0.15, 0, 1)})`);
        halo.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = halo;
        ctx.fillRect(0, 0, cw, ch);
        // 2) 光束
        const bx = -dx, by = -dy;
        const beam = ctx.createLinearGradient(sx, sy, sx + bx * cw, sy + by * ch);
        beam.addColorStop(0, `rgba(${core[0]},${core[1]},${core[2]},${clamp(op * 0.9, 0, 1)})`);
        beam.addColorStop(0.3, `rgba(${core[0]},${core[1]},${core[2]},${clamp(op * 0.3, 0, 1)})`);
        beam.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = beam;
        ctx.fillRect(0, 0, cw, ch);
        ctx.restore();
    }
    // 颗粒放在最后:暗角/漏光之后再叠,才是"拍完再冲印"的顺序。
    // 放前面的话,漏光的 SCREEN 会把颗粒一起提亮,看起来像加了层灰纱。
    applyFilmGrain(ctx, light, cw, ch);
}

// 文字字号:exif 自适行??2000px 基准缩放(0.5~2.5 ??,其余保持原??原版 autoExifTextSize)
function autoExifTextSize(textLine, canvasW) {
    let fs = Math.max(1, textLine.fontSize || 1);
    if (textLine.align === 'exif' && !textLine.autoSize) {
        const k = clamp(canvasW / 2000, 0.5, 2.5);
        fs = Math.max(4, fs * k);
    }
    return fs;
}

// 四角括号装饰(原版 drawCornerDecor:line/round/double)
function drawCornerDecor(ctx, type, s, cw, ch) {
    if (!s || s <= 0) return;
    const isRound = type === 'round';
    const isDouble = type === 'double';
    ctx.strokeStyle = 'rgb(128,128,128)';
    ctx.lineWidth = 2;
    const corners = [[s, s], [cw - s, s], [s, ch - s], [cw - s, ch - s]];
    for (const c of corners) {
        const x = c[0], y = c[1];
        const dx = x < cw / 2 ? 1 : -1;
        const dy = y < ch / 2 ? 1 : -1;
        if (isRound) {
            const r = Math.max(4, s * 0.6);
            ctx.beginPath();
            ctx.moveTo(x + dx * s, y);
            ctx.arcTo(x, y, x, y + dy * s, r);
            ctx.stroke();
        } else if (isDouble) {
            const in_ = Math.max(4, s * 0.25);
            const len = Math.max(6, s - in_ * 2);
            ctx.beginPath();
            ctx.moveTo(x, y); ctx.lineTo(x + dx * s, y);
            ctx.moveTo(x, y); ctx.lineTo(x, y + dy * s);
            const xi = x + dx * in_, yi = y + dy * in_;
            ctx.moveTo(xi, yi); ctx.lineTo(xi + dx * len, yi);
            ctx.moveTo(xi, yi); ctx.lineTo(xi, yi + dy * len);
            ctx.stroke();
        } else {
            ctx.beginPath();
            ctx.moveTo(x, y); ctx.lineTo(x + dx * s, y);
            ctx.moveTo(x, y); ctx.lineTo(x, y + dy * s);
            ctx.stroke();
        }
    }
}

// 文字行锚??原版 textLineAnchor)
function textLineAnchor(textLine, cw, ch, card, cardY, cardH) {
    const fs = autoExifTextSize(textLine, cw);
    const align = textLine.align || 'bottom';
    if (align === 'free') return [textLine.x || 0, textLine.y || 0];
    const tx = textLine.x > 0 ? textLine.x : cw / 2;
    let ty;
    if (align === 'bottom' || align === 'exif') {
        ty = card ? cardY + cardH + Math.max(8, ch * 0.008) : ch - fs - 10;
    } else if (align === 'top') {
        ty = card ? fs + Math.max(6, ch * 0.004) : fs + 10;
    } else {
        ty = textLine.y > 0 ? textLine.y
            : (card ? cardY + cardH + Math.max(8, ch * 0.008) : ch - fs - 10);
    }
    return [tx, ty];
}

// ── 文字排版度量 ──
// 一处算、三处用：drawTextLine（画）、hitTestTexts（点）、选中框（框）。
// 之前命中框是「字数 × 字号 × 0.7」猜的，只对「横排、居中、无旋转」近似成立；
// 一旦允许竖排/侧排/旋转，就会出现「字画在这里、点在那里」。
/* exported textLineSpacing, textLineDir, textLineMetrics */

// 字距(px)。预设里就是像素口径；非有限值/负数一律按 0。
function textLineSpacing(line) {
    const ls = Number(line && line.letterSpacing);
    return Number.isFinite(ls) && ls > 0 ? ls : 0;
}

// 方向：h 横排（默认）/ v 竖排直立（逐字堆叠，中文用）/ side 侧排（整行 -90°，自下而上读）
function textLineDir(line) {
    const d = line && line.direction;
    return (d === 'v' || d === 'side') ? d : 'h';
}

// 竖排的格距倍率（1.0 = 字紧贴；默认 1.2）。同一字段也当行距用，取值夹在 0.6~3。
function textLineStepRatio(line) {
    const g = Number(line && line.lineGap);
    return Number.isFinite(g) && g >= 0.6 && g <= 3 ? g : 1.2;
}

// 量宽用的离屏 ctx：横排宽度必须真量（含字距），不能靠字数估。
let _textMeasureCtx = null;
function textMeasureCtx() {
    if (!_textMeasureCtx) {
        const c = document.createElement('canvas');
        c.width = 1; c.height = 1;
        _textMeasureCtx = c.getContext('2d');
    }
    return _textMeasureCtx;
}

// 横排文字宽度（含字距）。letterSpacing 必须是 CSS 长度字符串——
// 给数字会被静默忽略（同 engine-styles.js:2093 记过这个坑）。
// textOverride 用于多行：同一行样式，只换这一行的文字。
function textLineAdvance(line, fs, textOverride) {
    const g = textMeasureCtx();
    const ls = textLineSpacing(line);
    g.font = `${line.fontWeight || 400} ${fs}px "${line.fontFamily || 'Microsoft YaHei'}"`;
    if (ls > 0) g.letterSpacing = ls + 'px';
    const raw = textOverride == null ? line.text : textOverride;
    const w = g.measureText(String(raw == null ? '' : raw)).width;
    if (ls > 0) g.letterSpacing = '0px';
    return Math.max(1, w);
}

// 多行文字：拆行、量最宽一行、算总高。竖排不支持多列，换行直接并成一列
// （否则每多一行就得多一套列距算法，收益不大）。
function textLineSegments(line) {
    const raw = String(line && line.text == null ? '' : line.text).replace(/\r\n?/g, '\n');
    if (textLineDir(line) === 'v') return [raw.replace(/\n/g, '')];
    return raw.split('\n');
}

// 一行文字的几何。返回（全部为画布逻辑像素）：
//   cx/cy  未旋转时的框中心（自由文字的 x/y 就是这个中心）
//   lw/lh  未旋转时的框尺寸
//   rot    实际旋转角（direction:'side' 已经折进来）
//   by     横排/侧排的基线相对框中心的纵向偏移（正=在中心下方）
//   step   竖排每字占的格高（含字距）
//   x/y/w/h 旋转后的轴对齐外框（命中、选中框用）
function textLineMetrics(line, cw, ch, card, cardY, cardH, scl) {
    const W = (cw > 1 ? cw : 1), H = (ch > 1 ? ch : 1);
    // 文字/贴纸层是在 ctx.restore() 之后用**物理**画布尺寸画的，而 fontSize 与
    // 自由文字的 x/y 都是逻辑量 —— 因此在 DPR≠1 时，文字会只有一半大、自由坐标还会
    // 偏到左上角（老 bug）。scl = 物理/逻辑，把这两样放大即可；锚点分支本来就用
    // 物理 cw/ch，不能再乘。
    const S = (Number(scl) > 0 ? scl : 1);
    const fs = Math.max(1, autoExifTextSize(line, W / S) * S);
    const dir = textLineDir(line);
    const ls = textLineSpacing(line);
    const segments = textLineSegments(line);
    const text = segments.join(dir === 'v' ? '' : '\n');
    const n = text.length;
    const ratio = textLineStepRatio(line);
    // 竖排：一个字一格；字距是「字与字之间」的附加间隙
    const step = fs * ratio + ls;
    // 横排/侧排多行：行高固定 1.18×字号（与单行时代的框高一致，老预设不变）。
    const lineH = fs * 1.18;
    const nLines = Math.max(1, segments.length);
    const lw = dir === 'v' ? fs * 1.15
        : Math.max(1, ...segments.map(s => textLineAdvance(line, fs, s)));
    const lh = dir === 'v' ? Math.max(fs, n * step) : lineH * nLines;
    const a = textLineAnchor(line, W, H, card || false, cardY || 0, cardH || 0);
    let cx = a[0], cy = a[1];
    if (line.align === 'free') {
        // 自由文字：(x, y) 即框中心（逻辑口径），绘制时按 S 放大
        cx = a[0] * S; cy = a[1] * S;
    } else if (dir === 'v') {
        // 竖排沿用横排锚点的含义（baseline 那条线）：顶对齐从锚点下方起排，
        // 底对齐让末字贴着锚点，这样「贴顶/贴底」的既有语义不用改。
        const top = line.align === 'top' ? (cy - fs * 0.8) : (cy + fs * 0.2 - lh);
        cy = top + lh / 2;
    } else {
        // 横排：锚点是基线。多行时底对齐要保证**最后一行**的基线落在锚点上，
        // 否则多出来的行会整段掉到画布外面；顶对齐则保持第一行基线在锚点。
        const firstBaseline = (line.align === 'top') ? cy : (cy - (nLines - 1) * lineH);
        cy = firstBaseline - (fs * 0.8 - lh / 2);
    }
    const rot = (Number(line.rotation) || 0) + (dir === 'side' ? -90 : 0);
    const th = rot * Math.PI / 180;
    const hw = Math.abs(lw / 2 * Math.cos(th)) + Math.abs(lh / 2 * Math.sin(th));
    const hh = Math.abs(lw / 2 * Math.sin(th)) + Math.abs(lh / 2 * Math.cos(th));
    return {
        dir, fs, ls, step, rot, cx, cy, lw, lh,
        lines: segments, nLines, lineH, text, scl: S,
        by: fs * 0.8 - lh / 2,
        x: cx - hw, y: cy - hh, w: hw * 2, h: hh * 2,
    };
}

// ── 智能反差 ──
// 采样文字背后的实际像素,决定文字用什么颜色、要不要一圈反色边线。
// 取样方式:把目标区域先缩到 32×8 再 getImageData —— 直接读原区域的话,6000px 宽的导出
// 画布上一趟要搬 MB 级像素,而这里只需要几十个采样点。
const LM_W = 32, LM_H = 8;
let _lmCv = null, _lmCtx = null;
// WCAG 相对亮度的线性化查找表(γ≈2.2,够用且比 pow 便宜)
const LM_LUT = (() => { const t = new Float64Array(256); for (let i = 0; i < 256; i++) t[i] = Math.pow(i / 255, 2.2); return t; })();

// 纯决策:meanY=平均相对亮度(0..1)、dev=编码亮度的平均绝对偏差(0..255,越大底越花)。
// 黑/白两边对比度的交叉点在 Y≈0.179(WCAG 公式解出来的),故阈值取 0.18;
// 底花(dev>30)时光靠换色保证不了可读性,再描一圈反色边线。
function contrastChoice(meanY, dev) {
    const light = !(meanY > 0.18);          // 暗底 → 白字
    return { light, outline: dev > 30 };
}

// 采样:返回 { meanY, dev, n } 或 null(读不到像素:无 DOM 桩 / 跨域画布 / 尺寸非法)。
// 绝不抛异常、绝不改动传入 ctx 的任何状态 —— 调用方拿不到结果就按原行为走。
function backdropStats(ctx, x, y, w, h) {
    try {
        const cv = ctx && ctx.canvas;
        if (!cv || !(w > 0) || !(h > 0)) return null;
        const sx = Math.max(0, Math.floor(x)), sy = Math.max(0, Math.floor(y));
        const sw = Math.min(cv.width - sx, Math.ceil(w)), sh = Math.min(cv.height - sy, Math.ceil(h));
        if (sw <= 0 || sh <= 0) return null;
        if (!_lmCv) {
            _lmCv = document.createElement('canvas');
            _lmCv.width = LM_W; _lmCv.height = LM_H;
            _lmCtx = _lmCv.getContext('2d', { willReadFrequently: true });
        }
        _lmCtx.clearRect(0, 0, LM_W, LM_H);
        _lmCtx.drawImage(cv, sx, sy, sw, sh, 0, 0, LM_W, LM_H);
        const d = _lmCtx.getImageData(0, 0, LM_W, LM_H).data;
        const n = d.length / 4;
        if (!n) return null;
        let sumY = 0, sumL = 0, dev = 0;
        const lums = new Float64Array(n);
        for (let i = 0, p = 0; i < d.length; i += 4, p++) {
            const a = d[i + 3] / 255;
            // 半透明像素按「白底」折算:JPEG 导出会垫白,透明区不该被当成纯黑
            const r = d[i] * a + 255 * (1 - a), g = d[i + 1] * a + 255 * (1 - a), b = d[i + 2] * a + 255 * (1 - a);
            const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            sumY += 0.2126 * LM_LUT[Math.round(r)] + 0.7152 * LM_LUT[Math.round(g)] + 0.0722 * LM_LUT[Math.round(b)];
            sumL += l; lums[p] = l;
        }
        const meanL = sumL / n;
        for (let p = 0; p < n; p++) dev += Math.abs(lums[p] - meanL);
        return { meanY: sumY / n, dev: dev / n, n };
    } catch (e) { return null; }
}

// 文字行绘??原版 drawTextLine)
/* exported drawTextLine */ function drawTextLine(ctx, line, cw, ch, card, cardY, cardH, scl) {
    if (!line || line.text == null || line.text === '') return;
    const m = textLineMetrics(line, cw, ch, card, cardY, cardH, scl);
    const fs = m.fs;
    const S = m.scl || 1;
    ctx.save();
    ctx.font = `${line.fontWeight || 400} ${fs}px "${line.fontFamily || 'Microsoft YaHei'}"`;
    ctx.textAlign = 'center';
    let fill = rgba(parseColor(line.colorHex, line.opacity));
    let autoOutline = null;
    // 智能反差(仅显式开启的行,如 EXIF 水印):按文字实际覆盖的区域取色。
    // 取的是度量外框,所以竖排/旋转时采样区也跟着对。
    if (line.autoContrast) {
        const st = backdropStats(ctx, m.x, m.y, m.w, m.h);
        if (st) {
            const pick = contrastChoice(st.meanY, st.dev);
            const a = clamp((line.opacity == null ? 100 : line.opacity) / 100, 0, 1);
            fill = pick.light ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
            if (pick.outline) autoOutline = pick.light ? `rgba(0,0,0,${a * 0.5})` : `rgba(255,255,255,${a * 0.5})`;
        }
    }
    ctx.fillStyle = fill;
    // 用户可选的描边：与智能反差边线共用同一个落笔函数，描边永远在填充下面。
    const strokeOn = line.strokeEnable === undefined ? false : Number(line.strokeEnable) === 1;
    const strokeColor = strokeOn
        ? rgba(parseColor(line.strokeColorHex || '#000000', line.strokeOpacity == null ? 100 : line.strokeOpacity))
        : autoOutline;
    const strokeWidth = strokeOn
        ? (line.strokeWidth != null
            ? Math.max(1, Number(line.strokeWidth) * S)
            : Math.max(1, fs * 0.06))
        : Math.max(1, Math.round(fs * 0.06));
    // 阴影：老预设只有 enableShadow 开关、没有 shadowBlur 等字段。这里要求至少有一个
    // 显式参数才启用，避免把 2 个老预设的观感突然改掉（它们当年就没被引擎实现过）。
    const shadowOn = Number(line.enableShadow) === 1
        && (line.shadowBlur != null || line.shadowOffsetX != null || line.shadowOffsetY != null);
    const shadowColor = rgba(parseColor(line.shadowColorHex || '#000000',
        line.shadowOpacity == null ? 45 : line.shadowOpacity));
    const shadowBlur = Math.max(0, (Number(line.shadowBlur) || 0) * S);
    const shadowX = (Number(line.shadowOffsetX) || 0) * S;
    const shadowY = (Number(line.shadowOffsetY) || 0) * S;
    const paint = (tx, ty, str) => {
        if (strokeColor) {
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = strokeWidth;
            ctx.lineJoin = 'round';
            ctx.strokeText(str, tx, ty);
        }
        if (shadowOn) {
            ctx.shadowColor = shadowColor;
            ctx.shadowBlur = shadowBlur;
            ctx.shadowOffsetX = shadowX;
            ctx.shadowOffsetY = shadowY;
        }
        ctx.fillText(str, tx, ty);
        if (shadowOn) {
            ctx.shadowColor = 'transparent';
            ctx.shadowBlur = 0;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 0;
        }
    };
    // 旋转绕「框中心」而不是锚点:命中框、选中框算的都是这个中心,三者才对得上。
    ctx.translate(m.cx, m.cy);
    if (m.rot) ctx.rotate(m.rot * Math.PI / 180);
    if (m.dir === 'v') {
        // 竖排:每字占一格、格内居中;格高已经把字距算进去了(见 textLineMetrics.step)
        ctx.textBaseline = 'middle';
        const t = m.text;
        for (let i = 0; i < t.length; i++) paint(0, -m.lh / 2 + m.step * (i + 0.5), t[i]);
    } else {
        ctx.textBaseline = 'alphabetic';
        // 字距必须是 CSS 长度字符串:给数字会被静默忽略(engine-styles.js:2093 记过同一个坑)。
        // 居中时 Chromium 把末字之后那段也计入 advance,故整体右移 ls/2,让「墨迹」真正居中。
        if (m.ls > 0) ctx.letterSpacing = m.ls + 'px';
        for (let i = 0; i < m.lines.length; i++) {
            paint(m.ls / 2, m.by + i * m.lineH, m.lines[i]);
        }
        if (m.ls > 0) ctx.letterSpacing = '0px';
    }
    ctx.restore();
}

// 实时草稿文字(align:'live',??UI 预览??不写??textLines)
function drawDraftText(ctx, template, cw, ch, scl) {
    const d = template && template._draftText;
    if (d && d.text) drawTextLine(ctx, d, cw, ch, false, 0, 0, scl);
}

// 参数条数据源:逐字段「手动(含相机库填入)> 自动识别」。
// 自动 EXIF 的品牌键名是 make、手动是 brand —— 原先这里整份二选一(hasManual ? manual : exif),
// 结果:导入后没碰过参数输入框的照片,参数条里只剩型号没有品牌;而风格参数行(cameraFor)
// 本来就用 make 兜住了,两处口径不一致。现在改成逐字段回落,手动只填了 ISO 时其余字段照样兜底。
function stripExifSrc(manual, image) {
    const auto = (image && image.exif && typeof image.exif === 'object') ? image.exif : {};
    const pick = (mk, ak) => {
        const v = (manual && manual[mk] != null) ? String(manual[mk]).trim() : '';
        if (v) return v;
        return (auto[ak] != null) ? String(auto[ak]).trim() : '';
    };
    return {
        brand: pick('brand', 'make'),
        model: pick('model', 'model'),
        focal: pick('focal', 'focal'),
        aperture: pick('aperture', 'aperture'),
        iso: pick('iso', 'iso'),
        shutter: pick('shutter', 'shutter'),
        // 位置/拍摄时间：手动(含从别的照片导入)> 自动识别。只在有值时出现，
        // 不改变没有这些字段的预设的默认外观。
        location: pick('location', 'location'),
        captureTime: pick('captureTime', 'dateTime'),
    };
}

// 装饰总入??原版 drawDecoration:文字/贴纸/四角括号/EXIF 底条)
// ── 统一叠层顺序 ──────────────────────────────────────────────
// layerOrder 是「从上到下」的稳定 ID 列表（文字 / 贴纸 / Logo 共用）。
// 引擎绘制时反过来：列表末尾 = 最底层，列表开头 = 最上层。
// 没有 layerOrder 的旧模板仍按原来的分组顺序画，保证 91 套预设观感不变。
function overlayGroupRank(kind) {
    return kind === 'text' ? 0 : kind === 'sticker' ? 1 : 2;
}
function buildOverlayDrawList(template, opts) {
    opts = opts || {};
    const decor = (template && template.decorConfig) || {};
    const items = [];
    const push = (kind, obj, index) => {
        if (!obj || typeof obj !== 'object') return;
        items.push({
            kind, obj, index,
            lid: obj._lid || (kind + ':' + index)
        });
    };
    (decor.textLines || []).forEach((o, i) => {
        if (opts.onlyFreeText && o && o.align !== 'free') return;
        push('text', o, i);
    });
    (decor.stickers || []).forEach((o, i) => push('sticker', o, i));
    ((template && template.logoElements) || []).forEach((o, i) => push('logo', o, i));

    const order = (template && Array.isArray(template.layerOrder)) ? template.layerOrder : null;
    if (order && order.length) {
        const rank = new Map();
        order.forEach((lid, i) => { if (!rank.has(lid)) rank.set(lid, i); });
        items.forEach((it) => { it.rank = rank.has(it.lid) ? rank.get(it.lid) : -1; });
        // 从上到下排；缺 ID 的新图层按「最上层」处理
        items.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));
        items.reverse();
        return items;
    }
    // 旧口径（从下到上）：文字数组顺序 → 贴纸 → EXIF 替换行 → Logo z 升序
    // EXIF 行在原 drawDecoration 里是「贴纸之后、Logo 之前」画的；这里用 1.5 组
    // 保持 91 套预设的默认叠放观感不变。
    const exifLineIdx = (typeof opts.exifLineIdx === 'number') ? opts.exifLineIdx : -1;
    const legacyRank = (it) => {
        if (it.kind === 'text' && it.index === exifLineIdx) return 1.5;
        return overlayGroupRank(it.kind);
    };
    items.sort((a, b) => {
        const ga = legacyRank(a), gb = legacyRank(b);
        if (ga !== gb) return ga - gb;
        if (a.kind === 'logo') return (a.obj.z || 0) - (b.obj.z || 0) || a.index - b.index;
        return a.index - b.index;
    });
    return items;
}

// EXIF 参数条的数据与替换目标。drawDecoration 和新顺序绘制共用这一份，
// 避免「原地换字」和「底部参数条」两条路径算出不同内容。
function exifStateFor(decor, image, template) {
    const on = !!(decor && (decor.exifAutoText || 0) === 1);
    if (!on) return { on: false, lineIdx: -1, parts: [] };
    const tpl = template || {};
    const manual = (tpl.manualExif && typeof tpl.manualExif === 'object') ? tpl.manualExif : {};
    const src = stripExifSrc(manual, image);
    // 等效焦距换算（t.focalEq）也要作用到 EXIF 参数条：与 engine-styles 的水印文字同一口径，
    // 只认照片 EXIF 的 0xA405，手填焦距按原图比例换算。
    const FE = (typeof window !== 'undefined') ? window.FocalEq : null;
    if ((tpl.focalEq || 0) === 1 && src.focal && FE) {
        const auto = (image && image.exif) || {};
        const f35 = Number(auto.focal35) || 0;
        if (f35 > 0) {
            const eq = FE.equivalentFor(src.focal, auto.focal, f35);
            const conv = FE.format(src.focal, eq);
            if (conv && conv !== src.focal) src.focal = conv;
        }
    }
    const parts = [
        src.brand && src.model ? `${src.brand} ${src.model}` : (src.brand || src.model || ''),
        (src.shutter != null ? src.shutter : ''), (src.aperture != null ? src.aperture : ''),
        (src.iso != null ? src.iso : ''), (src.focal != null ? src.focal : ''),
        (src.captureTime || ''), (src.location || ''),
    ].map(String).filter(Boolean);
    const lines = (decor && decor.textLines) || [];
    const lineIdx = lines.findIndex(l => l && l.text && (l.align === 'bottom' || l.align === 'exif'));
    return { on, lineIdx, parts };
}

function drawStickerItem(ctx, sticker) {
    if (!sticker || !sticker.src || sticker.visible === false) return;
    const tex = getElementBitmap(sticker.src);
    if (!tex || !tex.complete || !tex.naturalWidth) return;
    const sw = tex.naturalWidth * (sticker.scale || 1);
    const sh = tex.naturalHeight * (sticker.scale || 1);
    ctx.save();
    ctx.translate(sticker.x || 0, sticker.y || 0);
    if (sticker.rotation) ctx.rotate(sticker.rotation * Math.PI / 180);
    ctx.globalAlpha = clamp((sticker.opacity == null ? 100 : sticker.opacity) / 100, 0, 1);
    ctx.drawImage(tex, -sw / 2, -sh / 2, sw, sh);
    ctx.restore();
}

function drawLogoItem(ctx, el, cw, ch) {
    if (!el || !el.dataUrl || el.visible === false) return;
    const img = getElementBitmap(el.dataUrl);
    if (!img || !img.complete || !img.naturalWidth) return;
    // 按原图宽高比缩放(size为宽度,高度按比例)
    const ratio = img.naturalHeight / img.naturalWidth || 1;
    // 放大上限:宽、高都不超过画布。手势期 canvas 会临时缩到 900px,
    // 此时用 App 按手势前画布算出的上限，避免拖动过程中把 Logo 压小；
    // 导出/正常预览没有手势，直接用当前真实画布做最终兜底。
    const app = (typeof window !== 'undefined') ? window.App : null;
    let maxSize = Math.min(cw, ch / ratio);
    if (app && app._gesture && typeof app.logoMaxSize === 'function') maxSize = app.logoMaxSize(el);
    if (!(maxSize > 0)) maxSize = Infinity;
    const size = Math.max(2, Math.min(el.size || 60, maxSize));
    const dw = size, dh = size * ratio;
    let cx, cy;
    if (el.rel && typeof el.rx === 'number' && typeof el.ry === 'number') {
        // 相对比例以「显示画布 canvas.width/height」为分母(rx∈[0,1]):预览在可能
        // canvas=_logW×dpr 的画布上按同一分数解析,导出(canvas=_logW)亦然,两处位置一致。
        // 旧模板(rx 以基准画布为分母)由 app 侧 normalizeTemplate 的 migrateRelCanvasFrac
        // 在渲染前一次性换算,这里直接按显示画布还原即可。
        const cvEl = (typeof window !== 'undefined' && window.App && window.App.dom && window.App.dom.canvas) || null;
        if (cvEl && cvEl.width > 1 && cvEl.height > 1) {
            cx = el.rx * cvEl.width;
            cy = el.ry * cvEl.height;
        }
    }
    if (cx === undefined) {
        if (typeof el.x === 'number' && typeof el.y === 'number') {
            cx = el.x; cy = el.y;
        } else {
            const hAlign = el.x || 'right', vAlign = el.y || 'bottom';
            const ox = el.offsetX || 20, oy = el.offsetY || 20;
            // 与 app.js 的 logoPos 口径一致:此处 dw/dh 已是实际绘制尺寸,直接用
            cx = hAlign === 'left' ? ox + dw / 2 : hAlign === 'center' ? cw / 2 : cw - ox - dw / 2;
            cy = vAlign === 'top' ? oy + dh / 2 : vAlign === 'center' ? ch / 2 : ch - oy - dh / 2;
        }
    }
    ctx.save();
    ctx.globalAlpha = clamp((el.opacity == null ? 100 : el.opacity) / 100, 0, 1);
    ctx.translate(cx, cy);
    if (el.rotation) ctx.rotate(el.rotation * Math.PI / 180);
    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
}

// 按 layerOrder 绘制文字 / 贴纸 / Logo。card 通道里 anchored 文字也在这里画，
// 相框通道 onlyFreeText=true，避免和 engine-styles 已画的锚点文字重复。
function drawOrderedUserElements(ctx, template, cw, ch, opts) {
    opts = opts || {};
    if (!template) return;
    const app = (typeof window !== 'undefined') ? window.App : null;
    const skip = app ? app._skipUserEl : null;
    const editingText = (app && app._textEditor) ? app._textEditor.el : null;
    const decor = template.decorConfig || {};
    const exif = opts.exif ? exifStateFor(decor, app && app.image, template) : null;
    const items = buildOverlayDrawList(template, Object.assign({}, opts, {
        exifLineIdx: exif ? exif.lineIdx : -1
    }));

    // 四角括号 / EXIF 底条在旧管线里位于「贴纸之后、Logo 之前」。
    // 按 layerOrder 画时，碰到第一个 Logo 就把它们补上，保持默认观感。
    let extrasDrawn = false;
    const drawExtras = () => {
        if (extrasDrawn) return;
        extrasDrawn = true;
        if (opts.cornerDecor !== false && (decor.cornerDecorEnable || 0) === 1) {
            drawCornerDecor(ctx, decor.cornerDecorType || 'line', decor.cornerDecorSize || 30, cw, ch);
        }
        if (exif && exif.on && exif.lineIdx < 0 && exif.parts.length) {
            drawExifStrip(ctx, exif.parts.join(' · '), opts.stripTop, cw, ch);
        }
    };

    for (const it of items) {
        const o = it.obj;
        if (!o || o === skip || o === editingText) continue;
        if (o.visible === false) continue;
        if (it.kind === 'logo') drawExtras();
        if (it.kind === 'text') {
            if (!o.text) continue;
            let line = o;
            if (exif && exif.on && it.index === exif.lineIdx && exif.parts.length) {
                // 旧管线里四角括号在 EXIF 替换行之前画，补一次保持默认观感
                drawExtras();
                line = Object.assign({}, o, { text: exif.parts.join(' · ') });
            }
            drawTextLine(ctx, line, cw, ch, false, 0, 0, opts.scl);
        } else if (it.kind === 'sticker') {
            drawStickerItem(ctx, o);
        } else if (it.kind === 'logo') {
            drawLogoItem(ctx, o, cw, ch);
        }
    }
    drawExtras();
}

// EXIF 参数文字:黑色、字号随底部留白(图片底边~卡片底边)自适应,垂直居中于留白条内
function drawExifStrip(ctx, text, stripTop, cw, ch) {
    const stripH = Math.max(4, ch - (stripTop || 0));
    const minFs = Math.max(11, Math.round(cw / 260));
    let fs = Math.round(stripH * 0.55);
    const maxFs = Math.max(stripH * 0.7, minFs + 2);
    fs = Math.max(minFs, Math.min(fs, maxFs));
    const font = (s) => `400 ${s}px "Microsoft YaHei"`;
    ctx.font = font(fs);
    const padX = Math.max(16, cw * 0.015);
    const avail = Math.max(1, cw - padX * 2);
    const w = ctx.measureText(text).width;
    if (w > avail && w > 0) fs = Math.max(minFs, Math.round(fs * avail / w));
    ctx.font = font(fs);
    // 智能反差:参数条压在纯白留白上是黑字;换成深色/花纹理填充后,原来的固定黑字会消失。
    // 采样留白条的实际颜色:亮底黑字、暗底白字;底花(偏差大)再描一圈反色边线。
    let stripFill = 'rgba(0,0,0,1)';
    let stripOutline = null;
    const st = backdropStats(ctx, 0, stripTop || 0, cw, stripH);
    if (st) {
        const pick = contrastChoice(st.meanY, st.dev);
        stripFill = pick.light ? 'rgba(255,255,255,1)' : 'rgba(0,0,0,1)';
        if (pick.outline) stripOutline = pick.light ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.5)';
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const ty = stripTop + stripH / 2 + fs * 0.06;
    if (stripOutline) {
        ctx.strokeStyle = stripOutline;
        ctx.lineWidth = Math.max(1, Math.round(fs * 0.06));
        ctx.lineJoin = 'round';
        ctx.strokeText(text, cw / 2, ty);
    }
    ctx.fillStyle = stripFill;
    ctx.fillText(text, cw / 2, ty);
}

// ── 自由画板（board）：多张照片框 + 文字/贴纸/Logo 自由排版 ───────────────
// 画布比例由 board.ratio 决定（基准长边 2000，setupCanvas 再按预览/导出缩放）。
// 所有照片框几何都是 0..1 归一化（相对画布宽高），换比例/导出尺寸时自动等比。
function boardRatioWH(ratio) {
    const wh = parseRatio(ratio || '4:5');
    const rw = (wh && wh[0] > 0 && wh[1] > 0) ? wh[0] / wh[1] : 0.8;
    const long = 2000;
    if (rw >= 1) return [long, Math.max(50, Math.round(long / rw))];
    return [Math.max(50, Math.round(long * rw)), long];
}

function boardResolveImage(app, f) {
    const srcs = (app.images && app.images.length) ? app.images : (app.image ? [app.image] : []);
    if (!srcs.length) return null;
    if (f && Number.isInteger(f.imageIndex) && srcs[f.imageIndex]) return srcs[f.imageIndex];
    if (f && f.imagePath) {
        const hit = srcs.find(x => x && x.name === f.imagePath);
        if (hit) return hit;
    }
    return null;
}

// 单张照片框：圆角裁切 + cover/contain 取景 + 外框（相纸白边/描边）+ 投影。
function drawPhotoFrame(ctx, f, W, H, app) {
    if (!f || f.hidden) return;
    const x = (Number(f.x) || 0) * W, y = (Number(f.y) || 0) * H;
    const w = Math.max(1, (Number(f.w) || 0) * W), h = Math.max(1, (Number(f.h) || 0) * H);
    if (w < 1 || h < 1) return;
    const cx = x + w / 2, cy = y + h / 2;
    const rot = (Number(f.rot) || 0) * Math.PI / 180;
    const short = Math.min(w, h);
    const r0 = clamp(Number(f.radius) || 0, 0, 0.5) * short;
    const bw = Math.max(0, Number(f.border && f.border.width) || 0) * Math.min(W, H);
    const op = clamp((f.opacity == null ? 100 : Number(f.opacity)) / 100, 0, 1);
    const sh = f.shadow || {};
    const shOn = sh.enabled !== 0 && sh.enabled !== false;
    const shColor = `rgba(0,0,0,${clamp(sh.opacity == null ? 0.32 : Number(sh.opacity), 0, 1)})`;
    const shBlur = clamp(sh.blur == null ? 0.018 : Number(sh.blur), 0, 1) * Math.min(W, H);
    const shOffY = clamp(sh.offsetY == null ? 0.01 : Number(sh.offsetY), -1, 1) * Math.min(W, H);
    ctx.save();
    ctx.globalAlpha = op;
    ctx.translate(cx, cy);
    if (rot) ctx.rotate(rot);
    // 外框（相纸留白/描边）：在照片矩形外扩出一圈
    if (bw > 0) {
        const rr = Math.min(r0 + bw, w / 2 + bw, h / 2 + bw);
        ctx.save();
        if (shOn) { ctx.shadowColor = shColor; ctx.shadowBlur = shBlur; ctx.shadowOffsetY = shOffY; }
        ctx.fillStyle = (f.border && f.border.color) || '#ffffff';
        buildRoundedPath(ctx, -w / 2 - bw, -h / 2 - bw, w + bw * 2, h + bw * 2, rr, rr, rr, rr);
        ctx.fill();
        ctx.restore();
    } else if (shOn) {
        ctx.save();
        ctx.shadowColor = shColor; ctx.shadowBlur = shBlur; ctx.shadowOffsetY = shOffY;
        ctx.fillStyle = '#ffffff';
        buildRoundedPath(ctx, -w / 2, -h / 2, w, h, r0, r0, r0, r0);
        ctx.fill();
        ctx.restore();
    }
    // 照片本体：圆角裁剪
    ctx.save();
    buildRoundedPath(ctx, -w / 2, -h / 2, w, h, r0, r0, r0, r0);
    ctx.clip();
    const im = boardResolveImage(app, f);
    const src = im ? (photoSrc(im) || im.el) : null;
    const iw = src && (src.naturalWidth || src.width), ih = src && (src.naturalHeight || src.height);
    if (src && iw && ih) {
        const fit = f.fit === 'contain' ? Math.min : Math.max;
        const s = fit(w / iw, h / ih) * Math.max(0.05, Number(f.zoom) || 1);
        const dw = iw * s, dh = ih * s;
        const dx = -dw / 2 + clamp(Number(f.offsetX) || 0, -1, 1) * w / 2;
        const dy = -dh / 2 + clamp(Number(f.offsetY) || 0, -1, 1) * h / 2;
        ctx.drawImage(src, dx, dy, dw, dh);
    }
    ctx.restore();
    ctx.restore();
}

function renderBoard(app) {
    const tpl = app.template || {};
    const board = tpl.board || {};
    const [W, H] = boardRatioWH(board.ratio);
    const ctx = setupCanvas(app, W, H);
    // 底：纯色（默认白），再叠画布底纸（纹理/底图）—— 与单图共用同一套底纸设置
    ctx.fillStyle = (typeof board.bgColor === 'string' && board.bgColor) ? board.bgColor : '#ffffff';
    ctx.fillRect(0, 0, W, H);
    if (canvasBgActive(tpl)) drawCanvasBackground(ctx, tpl, null, W, H);
    // 照片框：按 z 升序（小的在下）
    const frames = Array.isArray(board.frames) ? board.frames.slice() : [];
    frames.sort((a, b) => (Number(a.z) || 0) - (Number(b.z) || 0));
    for (const f of frames) drawPhotoFrame(ctx, f, W, H, app);
    // setupCanvas 返回的是已 scale 的 ctx（save 过一层）。画板内容全部按基准坐标 W/H 画完，
    // 这里必须把它 restore 回单位变换 —— 否则随后叠的用户元素/选中框按后备像素坐标绘制时
    // 会被再缩一次（选中框比照片框小一圈且偏左上，文字/Logo 也错位）。
    ctx.restore();
    // 用户元素（文字 / 贴纸 / Logo）：与单图、拼图同一口径（后备像素 + scl，单位变换）
    const cv = app.dom.canvas;
    const cw = cv.width || 1, ch = cv.height || 1;
    const scl = (cv._logW > 1) ? cw / cv._logW : 1;
    ctx.save();
    try {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        drawOrderedUserElements(ctx, tpl, cw, ch, { scl, cornerDecor: false });
        drawDraftText(ctx, tpl, cw, ch, scl);
    } finally {
        ctx.restore();
    }
    app._photoRect = null;
    if (typeof app.applyZoomStyle === 'function') app.applyZoomStyle();
}

// ── 卡片样式(原版 renderCardStyle:独立管线,不画图层)──
function renderCardStyle(app) {
    const { image, template } = app;
    const img = photoSrc(image);
    const margin = template.baseMargin || {};
    const originW = img.naturalWidth, originH = img.naturalHeight;
    let canvasW = originW + (margin.marginLeft || 0) + (margin.marginRight || 0);
    let canvasH = originH + (margin.marginTop || 0) + (margin.marginBottom || 0);

    const ratio = effectiveCanvasRatio(template);
    if (ratio && ratio !== 'original') {
        const wh = parseRatio(ratio);
        if (wh) {
            const targetRatio = wh[0] / wh[1];
            const currentRatio = canvasW / canvasH;
            if (currentRatio > targetRatio) canvasH = canvasW / targetRatio;
            else canvasW = canvasH * targetRatio;
        }
    }

    const ctx = setupCanvas(app, canvasW, canvasH);

    // 1. 模糊背景(cover 铺满)
    drawBlurredBackground(ctx, img, canvasW, canvasH, margin);
    const whiteOv = margin.bgBlurWhiteOverlay || 0;
    if (whiteOv > 0) {
        const ovA = whiteOv === 1 ? 0.15 : clamp(whiteOv / 100, 0, 1);
        ctx.fillStyle = `rgba(255,255,255,${ovA})`;
        ctx.fillRect(0, 0, canvasW, canvasH);
    }

    // 2. 径向暗角(原版固定 0.25)
    const cx = canvasW / 2, cy = canvasH / 2;
    const radius = Math.sqrt(cx * cx + cy * cy);
    const vig = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    vig.addColorStop(0, 'rgba(255,255,255,0.0)');
    vig.addColorStop(0.5, 'rgba(0,0,0,0.0)');
    vig.addColorStop(1, 'rgba(0,0,0,0.25)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, canvasW, canvasH);

    // 3. 内容??
    const cardX = margin.marginLeft || 0;
    const cardY = margin.marginTop || 0;
    const cardW0 = canvasW - (margin.marginLeft || 0) - (margin.marginRight || 0);
    let cardH = canvasH - (margin.marginTop || 0) - (margin.marginBottom || 0);
    const textAreaH = Math.max(20, canvasH * 0.011);
    cardH -= textAreaH;

    // 4. 圆角照片 + 柔和阴影
    const corner = template.cornerConfig || {};
    const cr = clamp(corner.cornerRadiusAll || 0, 0, cardW0 / 2);
    const prTL = (corner.cornerRadiusTL || 0) > 0 ? Math.min(corner.cornerRadiusTL, cardW0 / 2) : cr;
    const prTR = (corner.cornerRadiusTR || 0) > 0 ? Math.min(corner.cornerRadiusTR, cardW0 / 2) : cr;
    const prBL = (corner.cornerRadiusBL || 0) > 0 ? Math.min(corner.cornerRadiusBL, cardH / 2) : cr;
    const prBR = (corner.cornerRadiusBR || 0) > 0 ? Math.min(corner.cornerRadiusBR, cardH / 2) : cr;

    const imgScale = Math.min(cardW0 / originW, cardH / originH) * (margin.imgScale || 1);
    const drawW = originW * imgScale;
    const drawH = originH * imgScale;
    const drawX = cardX + (cardW0 - drawW) / 2 + (margin.imgOffsetX || 0);
    const drawY = cardY + (cardH - drawH) / 2 + (margin.imgOffsetY || 0);
    // 照片在基准坐标里的矩形：蒙版叠加层靠它把指针换算成照片内坐标。
    // 卡片管线的画布由 setupCanvas 建（_canvasBaseW/H、_canvasScale 已就绪），这里只补矩形。
    app._photoRect = { x: drawX, y: drawY, w: drawW, h: drawH };

    // 阴影参数:优先图层启用的阴??否则默认柔和阴影
    let cardShadow = null;
    for (const layer of (template.layerList || [])) {
        const sg = layer.shadowGlowConfig;
        if (sg && sg.shadowEnable === 1) { cardShadow = sg; break; }
    }
    let blur, offX, offY, sc;
    if (cardShadow) {
        blur = cardShadow.shadowBlur || 0;
        offX = cardShadow.shadowOffsetX || 0;
        offY = cardShadow.shadowOffsetY || 0;
        sc = parseColor(cardShadow.shadowColorHex, cardShadow.shadowOpacity);
    } else {
        blur = Math.max(8, canvasW * 0.006);
        offX = 0;
        offY = Math.max(2, canvasH * 0.002);
        sc = { r: 0, g: 0, b: 0, a: 0.30 };
    }

    // Step 1: 圆角路径填充 + DropShadow 柔和投影
    ctx.save();
    ctx.shadowColor = rgba(sc);
    ctx.shadowBlur = blur;
    ctx.shadowOffsetX = offX;
    ctx.shadowOffsetY = offY;
    ctx.fillStyle = '#ffffff';
    buildRoundedPath(ctx, drawX, drawY, drawW, drawH, prTL, prTR, prBL, prBR);
    ctx.fill();
    ctx.restore();

    // Step 2: 清晰照片。用离屏画布 + destination-out 镂空圆角外侧再贴回，
    // 不走 ctx.clip() —— clip 的抗锯齿边缘会让 Step 1 的白色衬底从弧边透出白边。
    drawPhotoWithCorners(ctx, img, drawX, drawY, drawW, drawH, prTL, prTR, prBL, prBR);

    // 8. 全局光影
    applyGlobalLight(ctx, template.lightEffect, canvasW, canvasH);

    ctx.restore();

    // 元素叠层(基准画布像素坐标)
    const cw = app.dom.canvas.width, ch = app.dom.canvas.height;
    const cardScl = canvasW > 0 ? cw / canvasW : 1;
    // 同上：文字层按 _logW 口径换算（与 app-elements 的 textSpaceScale 一致）
    const textScl2 = (app.dom.canvas._logW > 1) ? cw / app.dom.canvas._logW : 1;
    drawOrderedUserElements(ctx, template, cw, ch, { exif: true, scl: textScl2, stripTop: (drawY + drawH) * cardScl });
    drawDraftText(ctx, template, cw, ch, textScl2);

    app.applyZoomStyle();
}

// 模糊背景:用户背景图优先,否则照片本身模糊拉伸填满全部画布(原版 drawBlurredBackground)
// 绘制区四周外扩 3 倍模糊半径,避免模糊核采样到图像边缘造成角部半透明
function drawBlurredBackground(ctx, img, cw, ch, margin) {
    const blurRadius = Math.max(1, margin.bgBlurRadius || 0);
    const pad = Math.ceil(blurRadius * 3);
    const sw = cw + pad * 2, sh = ch + pad * 2;
    ctx.save();
    ctx.filter = `blur(${blurRadius}px)`;
    ctx.drawImage(img, -pad, -pad, sw, sh);
    ctx.restore();
}

// 用户叠层元素:自由文字 + 贴纸 + Logo(用于相框风格??避免与样式内绘制重复)
/* exported drawUserElements */ function drawUserElements(ctx, template, cw, ch) {
    if (!template) return;
    // 相框风格通道：只补自由文字/贴纸/Logo，锚点文字已由 engine-styles 绘制。
    drawOrderedUserElements(ctx, template, cw, ch, {
        onlyFreeText: true,
        exif: false,
        cornerDecor: false
    });
    drawDraftText(ctx, template, cw, ch);
}

function renderPlaceholder(app) {
    const canvas = app.dom.canvas;
    canvas.width = 400; canvas.height = 300;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 400, 300);
    ctx.fillStyle = '#cccccc';
    ctx.font = '16px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('该预设样式(MVP 尚未支持)', 200, 150);
    app.applyZoomStyle();
}

// ── 拼图渲染(拼图页签,独立管线;长边 4000 导出??app.displayMax)──
function puzzleSlotCountOf(layout, pk) {
    if (layout === 'collage') return collageRectsOf(pk).length;
    if (layout === 'flow') {
        const actual = Array.isArray(pk && pk.flowRects) ? pk.flowRects.length : 0;
        const n = Math.round(Number(actual || (pk && pk.flowCount)) || 0);
        return Math.max(1, Math.min(120, n));
    }
    const n = { single: 1, as2: 2, h2: 2, v2: 2, h3: 3, v3: 3, as4: 4, grid4: 4, h4: 4, v4: 4, grid6: 6, grid9: 9 };
    return n[layout] || 1;
}

// 不规则拼贴墙：固定模板坐标，换图不换版式。坐标是 0..1 归一化矩形，
// 全部由递归二分切分生成后固化，保证无缝铺满、块大小参差且不出现细碎条。
const COLLAGE_TEMPLATES = [
  { id: 'c12_627', count: 12, label: '12块 · A', rects: [
    [0.000000, 0.000000, 0.267025, 0.248724],
    [0.000000, 0.248724, 0.138415, 0.457792],
    [0.138415, 0.248724, 0.128610, 0.457792],
    [0.000000, 0.706516, 0.267025, 0.293484],
    [0.267025, 0.000000, 0.222860, 0.329131],
    [0.267025, 0.329131, 0.222860, 0.277700],
    [0.267025, 0.606831, 0.222860, 0.393169],
    [0.489885, 0.000000, 0.334144, 0.327714],
    [0.489885, 0.327714, 0.334144, 0.300401],
    [0.824029, 0.000000, 0.175971, 0.628115],
    [0.489885, 0.628115, 0.279077, 0.371885],
    [0.768962, 0.628115, 0.231038, 0.371885]
  ] },
  { id: 'c12_1006', count: 12, label: '12块 · B', rects: [
    [0.000000, 0.000000, 0.238145, 0.332739],
    [0.238145, 0.000000, 0.286345, 0.332739],
    [0.000000, 0.332739, 0.246784, 0.391337],
    [0.246784, 0.332739, 0.277706, 0.391337],
    [0.000000, 0.724076, 0.281447, 0.275924],
    [0.281447, 0.724076, 0.243043, 0.275924],
    [0.524490, 0.000000, 0.325839, 0.287275],
    [0.524490, 0.287275, 0.325839, 0.257021],
    [0.524490, 0.544296, 0.176256, 0.455704],
    [0.700746, 0.544296, 0.149583, 0.455704],
    [0.850329, 0.000000, 0.149671, 0.462176],
    [0.850329, 0.462176, 0.149671, 0.537824]
  ] },
  { id: 'c15_302', count: 15, label: '15块 · A', rects: [
    [0.000000, 0.000000, 0.143807, 0.487488],
    [0.143807, 0.000000, 0.113941, 0.487488],
    [0.257748, 0.000000, 0.293843, 0.229181],
    [0.257748, 0.229181, 0.293843, 0.258307],
    [0.000000, 0.487488, 0.289270, 0.231636],
    [0.000000, 0.719124, 0.289270, 0.280876],
    [0.289270, 0.487488, 0.102134, 0.512512],
    [0.391404, 0.487488, 0.160187, 0.512512],
    [0.551591, 0.000000, 0.262972, 0.267386],
    [0.551591, 0.267386, 0.262972, 0.376657],
    [0.814563, 0.000000, 0.185437, 0.356734],
    [0.814563, 0.356734, 0.185437, 0.287309],
    [0.551591, 0.644043, 0.166337, 0.355957],
    [0.717928, 0.644043, 0.115749, 0.355957],
    [0.833677, 0.644043, 0.166323, 0.355957]
  ] },
  { id: 'c15_929', count: 15, label: '15块 · B', rects: [
    [0.000000, 0.000000, 0.128458, 0.544305],
    [0.128458, 0.000000, 0.147551, 0.544305],
    [0.000000, 0.544305, 0.276009, 0.196981],
    [0.000000, 0.741285, 0.276009, 0.258715],
    [0.276009, 0.000000, 0.331758, 0.253099],
    [0.276009, 0.253099, 0.331758, 0.285099],
    [0.276009, 0.538197, 0.160486, 0.461803],
    [0.436495, 0.538197, 0.171271, 0.461803],
    [0.607767, 0.000000, 0.210797, 0.351454],
    [0.818564, 0.000000, 0.181436, 0.351454],
    [0.607767, 0.351454, 0.176842, 0.295206],
    [0.784609, 0.351454, 0.215391, 0.295206],
    [0.607767, 0.646660, 0.115782, 0.353340],
    [0.723549, 0.646660, 0.120891, 0.353340],
    [0.844440, 0.646660, 0.155560, 0.353340]
  ] },
  { id: 'c18_976', count: 18, label: '18块 · A', rects: [
    [0.000000, 0.000000, 0.183342, 0.324872],
    [0.000000, 0.324872, 0.183342, 0.291262],
    [0.183342, 0.000000, 0.200001, 0.194373],
    [0.383343, 0.000000, 0.154833, 0.194373],
    [0.183342, 0.194373, 0.098238, 0.421761],
    [0.281581, 0.194373, 0.111794, 0.421761],
    [0.393374, 0.194373, 0.144802, 0.421761],
    [0.000000, 0.616134, 0.169675, 0.383866],
    [0.169675, 0.616134, 0.228128, 0.221417],
    [0.169675, 0.837551, 0.228128, 0.162449],
    [0.397802, 0.616134, 0.140374, 0.383866],
    [0.538176, 0.000000, 0.274731, 0.271642],
    [0.538176, 0.271642, 0.274731, 0.214233],
    [0.538176, 0.485875, 0.134681, 0.514125],
    [0.672857, 0.485875, 0.140050, 0.514125],
    [0.812907, 0.000000, 0.187093, 0.322473],
    [0.812907, 0.322473, 0.187093, 0.356036],
    [0.812907, 0.678509, 0.187093, 0.321491]
  ] },
  { id: 'c18_2924', count: 18, label: '18块 · B', rects: [
    [0.000000, 0.000000, 0.193754, 0.410442],
    [0.193754, 0.000000, 0.185401, 0.410442],
    [0.379155, 0.000000, 0.194019, 0.410442],
    [0.000000, 0.410442, 0.135623, 0.407254],
    [0.135623, 0.410442, 0.112621, 0.407254],
    [0.000000, 0.817697, 0.248243, 0.182303],
    [0.248243, 0.410442, 0.202770, 0.258773],
    [0.248243, 0.669215, 0.202770, 0.330785],
    [0.451014, 0.410442, 0.122160, 0.589558],
    [0.573174, 0.000000, 0.108109, 0.376234],
    [0.681283, 0.000000, 0.108382, 0.376234],
    [0.789664, 0.000000, 0.210336, 0.185976],
    [0.789664, 0.185976, 0.210336, 0.190258],
    [0.573174, 0.376234, 0.248827, 0.163315],
    [0.573174, 0.539549, 0.248827, 0.180842],
    [0.822001, 0.376234, 0.177999, 0.344158],
    [0.573174, 0.720392, 0.192112, 0.279608],
    [0.765286, 0.720392, 0.234714, 0.279608]
  ] },
  { id: 'c20_2349', count: 20, label: '20块 · A', rects: [
    [0.000000, 0.000000, 0.133973, 0.398761],
    [0.133973, 0.000000, 0.261895, 0.182217],
    [0.133973, 0.182217, 0.261895, 0.216544],
    [0.000000, 0.398761, 0.186969, 0.231192],
    [0.186969, 0.398761, 0.208899, 0.231192],
    [0.000000, 0.629953, 0.104571, 0.370047],
    [0.104571, 0.629953, 0.091010, 0.370047],
    [0.195581, 0.629953, 0.200287, 0.203468],
    [0.195581, 0.833421, 0.200287, 0.166579],
    [0.395868, 0.000000, 0.152091, 0.292902],
    [0.547959, 0.000000, 0.190064, 0.292902],
    [0.395868, 0.292902, 0.166316, 0.267804],
    [0.562184, 0.292902, 0.175839, 0.267804],
    [0.738023, 0.000000, 0.153604, 0.303976],
    [0.738023, 0.303976, 0.153604, 0.256730],
    [0.891626, 0.000000, 0.108374, 0.560706],
    [0.395868, 0.560706, 0.127899, 0.439294],
    [0.523766, 0.560706, 0.331242, 0.229393],
    [0.523766, 0.790099, 0.331242, 0.209901],
    [0.855008, 0.560706, 0.144992, 0.439294]
  ] },
  { id: 'c20_611', count: 20, label: '20块 · B', rects: [
    [0.000000, 0.000000, 0.154407, 0.239769],
    [0.000000, 0.239769, 0.154407, 0.243940],
    [0.154407, 0.000000, 0.111434, 0.483709],
    [0.000000, 0.483709, 0.167606, 0.267352],
    [0.000000, 0.751061, 0.167606, 0.248939],
    [0.167606, 0.483709, 0.098235, 0.516291],
    [0.265841, 0.000000, 0.225891, 0.211285],
    [0.265841, 0.211285, 0.225891, 0.177366],
    [0.265841, 0.388651, 0.225891, 0.205536],
    [0.265841, 0.594187, 0.104617, 0.405813],
    [0.370458, 0.594187, 0.121274, 0.405813],
    [0.491732, 0.000000, 0.213912, 0.320954],
    [0.491732, 0.320954, 0.213912, 0.260897],
    [0.491732, 0.581851, 0.103691, 0.418149],
    [0.595423, 0.581851, 0.110221, 0.418149],
    [0.705644, 0.000000, 0.125175, 0.350584],
    [0.830818, 0.000000, 0.169182, 0.350584],
    [0.705644, 0.350584, 0.294356, 0.175070],
    [0.705644, 0.525655, 0.294356, 0.259505],
    [0.705644, 0.785159, 0.294356, 0.214841]
  ] },
];
const COLLAGE_DEFAULT = 'c18_976';
function collageTemplateOf(pk) {
    const id = pk && pk.collageTemplate;
    return COLLAGE_TEMPLATES.find((t) => t.id === id)
        || COLLAGE_TEMPLATES.find((t) => t.id === COLLAGE_DEFAULT)
        || COLLAGE_TEMPLATES[0];
}
function collageRectsOf(pk) {
    return collageTemplateOf(pk).rects.map((r) => r.slice());
}
function collageTemplateList() {
    return COLLAGE_TEMPLATES.map((t) => ({ id: t.id, count: t.count, label: t.label }));
}

// ── 拼图布局引擎(对应 Java PuzzlrRenderer.buildSlots)──
// 11 布局:0=单张 1=h2 2=v2 3=as2 4=h3 5=v3 6=grid4 7=as4 8=h4 9=v4 10=grid6 11=grid9
const PUZZLE_LAYOUT_TYPES = {
    single: 0, h2: 1, v2: 2, as2: 3, h3: 4, v3: 5,
    grid4: 6, as4: 7, h4: 8, v4: 9, grid6: 10, grid9: 11, flow: 12, collage: 13,
};
// 每布局的可拖分割轴定义(相对 0-1):axes: {v:[..], h:[..]}
const PUZZLE_LAYOUT_AXES = {
    single: { v: [], h: [] },                                  // 无轴
    h2:     { v: [0.5], h: [] },                               // 1 竖轴
    v2:     { v: [], h: [0.5] },                               // 1 横轴
    as2:    { v: [0.6], h: [] },                               // 1 竖轴(一大一小)
    h3:     { v: [0.333, 0.667], h: [] },                      // 2 竖轴
    v3:     { v: [], h: [0.333, 0.667] },                      // 2 横轴
    grid4:  { v: [0.5], h: [0.5] },                            // 1 竖 + 1 横
    as4:    { v: [0.55], h: [0.333, 0.667] },                  // 左大 + 右三行
    h4:     { v: [0.25, 0.5, 0.75], h: [] },                   // 3 竖轴
    v4:     { v: [], h: [0.25, 0.5, 0.75] },                   // 3 横轴
    grid6:  { v: [0.333, 0.667], h: [0.5] },                   // 2 竖 + 1 横
    grid9:  { v: [0.333, 0.667], h: [0.333, 0.667] },          // 2 竖 + 2 横
    flow:   { v: [], h: [] },                                    // 流式照片墙：坐标来自 flowRects，不用分割轴
    collage:{ v: [], h: [] },                                    // 拼贴墙：坐标来自固定模板，不用分割轴
};
// 画布建议宽高比(基准 S=1):[w,h]
function puzzleLayoutSize(layout, S, gap) {
    switch (layout) {
        case 'h2': return [2 * S + gap, S];
        case 'v2': return [S, 2 * S + gap];
        case 'as2': return [Math.round(S * 1.5) + gap, S];
        case 'h3': return [3 * S + 2 * gap, S];
        case 'v3': return [S, 3 * S + 2 * gap];
        case 'grid4': return [2 * S + gap, 2 * S + gap];
        case 'as4': return [Math.round(S * 1.6) + gap, S];
        case 'h4': return [4 * S + 3 * gap, S];
        case 'v4': return [S, 4 * S + 3 * gap];
        case 'grid6': return [3 * S + 2 * gap, 2 * S + gap];
        case 'grid9': return [3 * S + 2 * gap, 3 * S + 2 * gap];
        case 'flow': return [16 * S / 9, S];
        case 'collage': return [16 * S / 9, S];
default: return [S, S];
    }
}

// 由(布局, 轴位置)实时计算每格相对坐标 [x,y,w,h](0-1)。
// axes: {v:[0-1], h:[0-1]} 已钳制;补齐端点;列/行从轴位置切分。
function buildPuzzleSlots(layoutType, axes, pk) {
    if (layoutType === 'collage') return collageRectsOf(pk);
    if (layoutType === 'flow') {
        const src = (pk && Array.isArray(pk.flowRects)) ? pk.flowRects : [];
        const out = [];
        for (const r of src.slice(0, 120)) {
            const q = [
                clamp(Number(r && r[0]) || 0, 0, 1),
                clamp(Number(r && r[1]) || 0, 0, 1),
                clamp(Number(r && r[2]) || 0, 0, 1),
                clamp(Number(r && r[3]) || 0, 0, 1)
            ];
            // 格子标记要一路带到渲染与命中，供拼图/照片墙共用。
            if (r && typeof r[4] === 'string' && r[4]) q.push(r[4]);
            if (q[2] > 0 && q[3] > 0) out.push(q);
        }
        return out;
    }
    const def = PUZZLE_LAYOUT_AXES[layoutType] || PUZZLE_LAYOUT_AXES.single;
    const v = (axes && axes.v) || def.v || [];
    const h = (axes && axes.h) || def.h || [];
    const vs = [0].concat(v.slice().sort((a, b) => a - b)).concat(1);
    const hs = [0].concat(h.slice().sort((a, b) => a - b)).concat(1);
    const cols = [], rows = [];
    for (let i = 0; i < vs.length - 1; i++) cols.push([vs[i], vs[i + 1]]);
    for (let j = 0; j < hs.length - 1; j++) rows.push([hs[j], hs[j + 1]]);
    const rects = [];
    if (layoutType === 'as4') {
        // 左大列 + 右侧 3 行(右侧各行宽 = 1 - v[0])
        const vp = vs[1];
        const restW = 1 - vp;
        rects.push([0, 0, vp, 1]);
        for (let j = 0; j < rows.length; j++) rects.push([vp, rows[j][0], restW, rows[j][1] - rows[j][0]]);
    } else if (cols.length > 1 && rows.length > 1) {
        // 行优先：照片按"从左到右、从上到下"填格，和用户阅读顺序一致。
        // 旧实现先列后行，4→9 宫格时照片会竖着堆在左列，右侧全空。
        for (const r of rows) for (const c of cols) rects.push([c[0], r[0], c[1] - c[0], r[1] - r[0]]);
    } else if (cols.length > 1) {
        for (const c of cols) rects.push([c[0], 0, c[1] - c[0], 1]);
    } else {
        for (const r of rows) rects.push([0, r[0], 1, r[1] - r[0]]);
    }
    return rects;
}

// 参考图口径：巨大 2026 是厚笔画的渐变数字块，不是覆盖文字，也不是七段小照片格。
// 笔画本身填粉黄渐变；数字内部的镂空（0 的洞、2/6 的开口）留空，透出下面的照片墙。
// 七个笔画用七段坐标拼成，四角是方的，接近截图里的电子表/粗体方块字。
const FLOW_DIGIT_SEGMENTS = {
    '0': 'abcdef',
    '1': 'bc',
    '2': 'abged',
    '3': 'abgcd',
    '4': 'fgbc',
    '5': 'afgcd',
    '6': 'afgecd',
    '7': 'abc',
    '8': 'abcdefg',
    '9': 'abcdfg',
};
// 字宽、字间距都相对数字总高：收窄单字（瘦高电子表字）并收紧字间缝后，同样占宽下数字上下高出一大截，
// 笔画厚度保持接近原比例，仍是顶满画幅的「厚笔画数字块」。
const FLOW_DIGIT_ASPECT = 0.60; // 单字宽 / 数字总高
const FLOW_DIGIT_GAP = 0.58;    // 字间距 / 数字总高
const FLOW_DIGIT_STROKE = 0.16; // 笔画厚 / 数字总高（旧默认；镂空样式可调）

// 年份样式：fill 实心渐变 / outline 只描边 / photo 镂空·照片大图 / thumb 镂空·照片小图 / clear 镂空·透明。
// 旧模板只带 outline(0/1)、没有 style 时按旧口径回落；enabled=0 表示年份关闭（退成普通照片墙）。
function flowYearStyleOf(cfg) {
    const c = cfg || {};
    if (c.enabled === 0) return 'fill';
    const s = String(c.style || '').toLowerCase();
    if (s === 'fill' || s === 'outline' || s === 'photo' || s === 'thumb' || s === 'clear') return s;
    const legacy = (c.outline === 1);
    return legacy ? 'outline' : 'fill';
}
function flowYearStyle(pk) { return flowYearStyleOf(pk && pk.flowYear); }
// 笔画厚度：显式 stroke 优先（0.10–0.34），否则镂空样式默认加粗到 0.24，实心/描边沿用旧 0.16。
function flowYearStrokeOf(cfg) {
    const c = cfg || {};
    const n = Number(c.stroke);
    if (isFinite(n) && n >= 0.10 && n <= 0.34) return n;
    const s = flowYearStyleOf(c);
    return (s === 'photo' || s === 'thumb' || s === 'clear') ? 0.24 : FLOW_DIGIT_STROKE;
}
function flowYearHoleCountOf(cfg) {
    const n = Math.round(Number(cfg && cfg.holeCount) || 8);
    return [4, 6, 8, 12].indexOf(n) >= 0 ? n : 8;
}
function flowYearHoleEdgeOf(cfg) {
    const n = Number(cfg && cfg.holeEdge);
    return isFinite(n) ? clamp(n, 0, 4) : 2;
}
// 孔内大图不能把墙吃空：墙外至少留 4 张照片（图少时先保四周有墙再填孔）
function flowYearHoleTarget(pk, count) {
    const c = Math.max(0, Math.round(Number(count) || 0));
    return Math.min(flowYearHoleCountOf(pk && pk.flowYear), Math.max(0, c - 4));
}
// 孔内小图张数（镂空·照片小图）：24 / 36 / 48 / 64，默认 36。
// 张数越多每张越小；实际落位由 flowYearThumbSlots 按笔画块面积分配（每块至少 1 张）。
function flowYearThumbCountOf(cfg) {
    const n = Math.round(Number(cfg && cfg.thumbCount) || 36);
    return [24, 36, 48, 64].indexOf(n) >= 0 ? n : 36;
}
function flowYearThumbTarget(pk, count) {
    const c = Math.max(0, Math.round(Number(count) || 0));
    return Math.min(flowYearThumbCountOf(pk && pk.flowYear), Math.max(0, c - 4));
}

// 通高竖笔的长度：有下横的数字停在它顶部，没有下横的 1/4/7 要落到字底。
// 抽成函数是为了让"7 不再矮一截"这条能被单测锁住，而不是靠肉眼盯截图。
function flowStemLength(hasBottomBar, dh, t) {
    return hasBottomBar ? dh - t * 2 : dh - t;
}

function flowTextDigits(pk) {
    const cfg = (pk && pk.flowYear) || {};
    // 跟随今年：草稿 / .qfs 里存下来的旧年份也能在跨年时自动更新。
    const src = cfg.auto === 1 ? String(new Date().getFullYear()) : (cfg.text || '');
    const raw = String(src).replace(/\D/g, '').slice(0, 4);
    return (raw || String(new Date().getFullYear())).padStart(4, '0');
}

function flowCanvasRatio(pk) {
    const v = String((pk && pk.canvasRatio) || '16:9');
    const m = /^(\d+)\s*:\s*(\d+)$/.exec(v);
    return (m && Number(m[2]) > 0) ? Number(m[1]) / Number(m[2]) : 16 / 9;
}

// 实际列数：默认按照片数自适应（想摆 10 列但只有 20 张时其实只铺 7 列），
// colsMode='custom' 时按滑块值来，但也不超过照片数，避免留出空列。
function flowColsOf(p, count) {
    const wantCols = clamp(Math.round(Number(p && p.flowCols) || 10), 4, 12);
    const fitCols = Math.max(1, Math.round(Math.sqrt(Math.max(1, count) * flowCanvasRatio(p) / 0.8)));
    const cols = (p && p.colsMode === 'custom') ? wantCols : Math.min(wantCols, fitCols);
    return clamp(cols, 1, Math.min(12, Math.max(1, count)));
}

// 年度数字先占位：把四个数字的笔画拆成 5 行 × 3 列（横 t / 中段 u / 横 t / 中段 u / 横 t）
// 的互不重叠矩形，坐标是相对画布的 0..1 比例。drawFlowYearGlyph 的七段路径与这里严格等价，
// 只是那里按像素画、这里按比例算，让排版阶段的「照片避让数字」和最终字形是同一条边界。
function flowYearGeometry(pk) {
    const cfg = (pk && pk.flowYear) || {};
    if (cfg.enabled === 0) return { rects: [], boxes: [] };
    const digits = flowTextDigits(pk);
    const span = clamp(Number(cfg.width) || 1, 0.5, 1);
    const R = flowCanvasRatio(pk);
    const unit = 4 * FLOW_DIGIT_ASPECT + 3 * FLOW_DIGIT_GAP;
    const dw = span * FLOW_DIGIT_ASPECT / unit;   // 单字宽 / 画布宽
    const gap = span * FLOW_DIGIT_GAP / unit;     // 字间距 / 画布宽
    const dh = span * R / unit;                   // 数字总高 / 画布高
    // 笔画厚按像素算，但横竖落在不同比例尺上：竖笔占宽 tx 要再除画布比 R
    const strokeK = flowYearStrokeOf(cfg);
    const tx = span * strokeK / unit;
    const ty = dh * strokeK;
    const x0 = (1 - span) / 2;
    const pos = cfg.pos || 'middle';
    const rawY = pos === 'top' ? 0.10 : pos === 'bottom' ? 0.78 - dh : (1 - dh) / 2;
    const y0 = clamp(rawY, 0, Math.max(0, 1 - dh));
    if (dh <= 0 || dw <= 0 || tx <= 0 || ty <= 0) return { rects: [], boxes: [] };
    const u = Math.max(0, (dh - ty * 3) / 2);
    const rowY = [0, ty, ty + u, 2 * ty + u, 2 * ty + 2 * u].map((v) => y0 + v);
    const rowH = [ty, u, ty, u, ty];
    const rects = [];
    const boxes = [];
    for (let d = 0; d < 4; d++) {
        const lit = FLOW_DIGIT_SEGMENTS[digits[d]] || FLOW_DIGIT_SEGMENTS['8'];
        const has = (s) => lit.indexOf(s) >= 0;
        const a = has('a'), b = has('b'), c = has('c'), dd = has('d');
        const e = has('e'), f = has('f'), g = has('g');
        const x = x0 + d * (dw + gap);
        boxes.push([x, y0, dw, dh]);
        for (let r = 0; r < 5; r++) {
            const yy = rowY[r], hh = rowH[r];
            if (hh <= 0) continue;
            let cols;
            if (r === 0) cols = a ? [1, 1, 1] : null;
            else if (r === 4) cols = dd ? [1, 1, 1] : null;
            else if (r === 2) cols = [g || (f && e) ? 1 : 0, g ? 1 : 0, g || (b && c) ? 1 : 0];
            else if (r === 1) cols = [f ? 1 : 0, 0, b ? 1 : 0];
            else cols = [e ? 1 : 0, 0, c ? 1 : 0];
            if (!cols || (cols[0] + cols[1] + cols[2]) === 0) continue;
            if (cols[0] && cols[1] && cols[2]) {
                rects.push([x, yy, dw, hh]);
            } else {
                if (cols[0]) rects.push([x, yy, tx, hh]);
                if (cols[1]) rects.push([x + tx, yy, Math.max(0, dw - 2 * tx), hh]);
                if (cols[2]) rects.push([x + dw - tx, yy, tx, hh]);
            }
        }
    }
    return { rects, boxes, x0, y0, dw, gap, dh, span };
}

function flowYearGlyphRects(pk) {
    return flowYearGeometry(pk).rects;
}

// 照片太少、空隙块装不下一张一块时退到「按字框占位」的粗排：
// 上下条带、左右边条、字间缝，再加 4 个字框背后的照片块——字框块会被字形盖住大半，
// 只从字腔/缺口露出来，保证低张数时不留下黑洞。
function flowYearRelaxedRects(g) {
    const out = [];
    const top = g.y0, bottom = 1 - (g.y0 + g.dh);
    if (top > 1e-6) out.push([0, 0, 1, top]);
    if (bottom > 1e-6) out.push([0, g.y0 + g.dh, 1, bottom]);
    const left = g.x0, right = 1 - (g.x0 + g.span);
    if (left > 1e-6) out.push([0, g.y0, left, g.dh]);
    if (right > 1e-6) out.push([g.x0 + g.span, g.y0, right, g.dh]);
    for (let d = 0; d < 3; d++) {
        const rx = g.x0 + d * (g.dw + g.gap) + g.dw;
        if (g.gap > 1e-6) out.push([rx, g.y0, g.gap, g.dh]);
    }
    for (const b of g.boxes) out.push([b[0], b[1], b[2], b[3]]);
    return out;
}

// 数字占位后的可用空隙：对笔画矩形做坐标压缩，把没被笔画盖住的格子按
// 「同一行连续段、上下相同段合并」拼成互不重叠的矩形（上下条带、字间缝、字腔、缺口）。
// cuts 是额外竖切线（字框左右边）：缺口和画布边/字间缝之间即使没有笔画隔开也不合并，
// 避免「数字 2 上横下方的缺口」和左侧边距被拼成一条 6:1 的长条照片，缺口刚好止于笔画首端。
function flowFreeRectsOf(ink, cuts) {
    const xs = [0, 1], ys = [0, 1];
    for (const r of ink) { xs.push(r[0], r[0] + r[2]); ys.push(r[1], r[1] + r[3]); }
    const cutXs = [];
    for (const v of (cuts || [])) {
        if (Number.isFinite(v) && v > 1e-6 && v < 1 - 1e-6) { xs.push(v); cutXs.push(v); }
    }
    const uniq = (arr) => {
        arr.sort((a, b) => a - b);
        const out = [];
        for (const v of arr) {
            const cv = clamp(v, 0, 1);
            if (!out.length || cv - out[out.length - 1] > 1e-6) out.push(cv);
        }
        return out;
    };
    const X = uniq(xs), Y = uniq(ys);
    const nx = X.length - 1, ny = Y.length - 1;
    if (nx <= 0 || ny <= 0) return [[0, 0, 1, 1]];
    // 记录哪些列边界是「只切不分」的切线：跨过它的连续空白段必须断开
    const cutAt = new Set();
    for (let i = 0; i < X.length; i++) {
        if (cutXs.some((c) => Math.abs(c - X[i]) < 1e-6)) cutAt.add(i);
    }
    const blocked = (cx, cy) => {
        for (const r of ink) {
            if (cx > r[0] + 1e-9 && cx < r[0] + r[2] - 1e-9 && cy > r[1] + 1e-9 && cy < r[1] + r[3] - 1e-9) return true;
        }
        return false;
    };
    let active = new Map();
    const out = [];
    for (let j = 0; j < ny; j++) {
        const cy = (Y[j] + Y[j + 1]) / 2;
        const next = new Map();
        let i = 0;
        while (i < nx) {
            const cx = (X[i] + X[i + 1]) / 2;
            if (blocked(cx, cy)) { i++; continue; }
            let k = i;
            while (k < nx && !blocked((X[k] + X[k + 1]) / 2, cy)) {
                if (k > i && cutAt.has(k)) break;
                k++;
            }
            const key = i + ',' + k;
            let rec = active.get(key);
            if (rec) rec[3] = Y[j + 1] - rec[1];
            else { rec = [X[i], Y[j], X[k] - X[i], Y[j + 1] - Y[j]]; out.push(rec); }
            next.set(key, rec);
            i = k;
        }
        active = next;
    }
    return out.filter((r) => r[2] > 1e-4 && r[3] > 1e-4);
}

// 块内排照片的行划分：在「哪些照片同一行」的所有切法里挑让整块拟合系数 fit 最接近 1 的。
// 同一行内每张按宽高比占宽（槽位像素比例 = 照片比例 / fit），整块行高再统一缩放 fit 去凑满块高；
// fit 越接近 1，照片被 cover 裁掉的部分越少。k≤13 穷举全部 2^(k-1) 种切法，
// 更大的块从整块一行起贪心加刀。返回 { fit, rowEnds, cost: |ln fit| }。
function flowRowsBest(rect, photoIdxs, aspects, R) {
    const h = rect[3];
    const wide = rect[2] * (Number(R) > 0 ? Number(R) : 1); // 与 h 同尺度的像素宽
    const k = photoIdxs.length;
    const evaluate = (cuts) => {
        let sumH = 0, rowA = 0;
        const rowEnds = [];
        for (let i = 0; i < k; i++) {
            rowA += aspects[photoIdxs[i]];
            if (i === k - 1 || cuts[i]) {
                sumH += wide / Math.max(1e-6, rowA);
                rowEnds.push(i + 1);
                rowA = 0;
            }
        }
        const fit = h / Math.max(1e-9, sumH);
        return { cuts, fit, cost: Math.abs(Math.log(fit)), rowEnds };
    };
    if (k <= 13) {
        let best = null;
        const nCuts = k - 1;
        const total = nCuts > 0 ? (1 << nCuts) : 1;
        for (let mask = 0; mask < total; mask++) {
            const cuts = new Array(nCuts);
            for (let i = 0; i < nCuts; i++) cuts[i] = (mask >> i) & 1;
            const ev = evaluate(cuts);
            if (!best || ev.cost < best.cost - 1e-12) best = ev;
        }
        return best;
    }
    // 大块：从整块一行开始逐次挑「当前最优的那一刀」往上加，只留更优的一步
    let cuts = new Array(k - 1).fill(0);
    let best = evaluate(cuts);
    let guard = 0;
    while (guard++ < k) {
        let next = null;
        for (let p = 0; p < k - 1; p++) {
            if (cuts[p]) continue;
            const c2 = cuts.slice(); c2[p] = 1;
            const ev = evaluate(c2);
            if (!next || ev.cost < next.cost) next = ev;
        }
        if (!next || next.cost >= best.cost - 1e-12) break;
        cuts = next.cuts; best = next;
    }
    return best;
}

// 块内排照片：先求最优行划分，再按行铺满整块。槽位顺序与 photoIdxs 顺序一致；
// 槽位只是裁切窗，比例不匹配只影响 cover 的裁切，不会拉伸图片。
function tileFlowRect(rect, photoIdxs, aspects, R) {
    const [x, y, w, h] = rect;
    const k = photoIdxs.length;
    if (k <= 0) return [];
    if (k === 1) return [[photoIdxs[0], x, y, w, h]];
    const ratio = Number(R) > 0 ? Number(R) : 1;
    const wide = w * ratio; // 与 h 同尺度的像素宽
    const best = flowRowsBest(rect, photoIdxs, aspects, R);
    const out = [];
    let yy = y, start = 0;
    for (const end of best.rowEnds) {
        let rowA = 0;
        for (let i = start; i < end; i++) rowA += aspects[photoIdxs[i]];
        rowA = Math.max(1e-6, rowA);
        const rh = (wide / rowA) * best.fit;
        let xx = x;
        for (let m = start; m < end; m++) {
            const i = photoIdxs[m];
            const rw = m === end - 1 ? Math.max(0, x + w - xx) : (w * aspects[i] / rowA);
            if (rw > 0 && rh > 0) out.push([i, xx, yy, rw, rh]);
            xx += rw;
        }
        yy += rh;
        start = end;
    }
    return out;
}

// 某块分到这些照片时的裁切代价：块内所有槽位的裁切比例相同（= 1/fit），
// 总代价 = 照片数 × |ln fit|，用来在「哪张照片进哪块」的交换优化里比较方案。
function flowBlockCropCost(rect, idxs, aspects, R) {
    const k = idxs.length;
    if (k <= 0) return 0;
    if (k === 1) {
        const a = aspects[idxs[0]];
        const blockAr = rect[2] * (Number(R) > 0 ? Number(R) : 1) / Math.max(1e-9, rect[3]);
        return Math.abs(Math.log(Math.max(1e-9, a / blockAr)));
    }
    return k * flowRowsBest(rect, idxs, aspects, R).cost;
}

// 字框竖切线：每个数字左右边界处把空隙切开，缺口只落在字框里，不再和画布边距/字间缝拼成长条。
function flowGlyphCutXs(g) {
    const xs = [];
    for (const b of (g && g.boxes) || []) { xs.push(b[0], b[0] + b[2]); }
    return xs;
}

// 细长空隙（如数字 2 上横下方、字框内的缺口，或数字占宽 <100% 时两侧的竖边条）：
// 若这块本来就只摊到 1–2 张照片，单张会被裁成细条。横向长条竖着切、纵向长条横着切，
// 拆成接近方形的几段，每段仍贴齐笔画边界；只在照片数够给每段至少 1 张时才拆，
// 不影响面积分配与张数。
function flowSplitWideRects(free, R, count, totalArea) {
    const MAX_ASPECT = 2.0;
    // 竖条（数字占宽 <100% 的两侧边条）按更窄的 0.70 下限切：单元格接近 2:3，
    // 正好接住竖图，避免正方形格子和竖图之间 25% 的裁切差。
    const MIN_ASPECT = 0.70;
    const rects = free.slice();
    let blocks = rects.length;
    let guard = 0;
    while (blocks < count && guard++ < 64) {
        let best = -1, bestRatio = 1, bestAr = 1;
        for (let i = 0; i < rects.length; i++) {
            const r = rects[i];
            const est = count * r[2] * r[3] / Math.max(1e-9, totalArea);
            if (est > 5) continue;
            const ar = r[2] * R / Math.max(1e-9, r[3]);
            const ratio = ar > MAX_ASPECT ? ar / MAX_ASPECT : (ar < MIN_ASPECT ? MIN_ASPECT / ar : 1);
            if (ratio > bestRatio + 1e-9) { bestRatio = ratio; bestAr = ar; best = i; }
        }
        if (best < 0) break;
        const r = rects[best];
        // 横向长条竖切（宽 / k），纵向长条横切（高 / k），把长边缩回 [1/2, 2] 区间
        const vertical = bestAr > MAX_ASPECT;
        const k = Math.min(Math.ceil(bestRatio), count - blocks + 1);
        if (k < 2) break;
        rects.splice(best, 1);
        for (let j = 0; j < k; j++) {
            rects.push(vertical
                ? [r[0] + r[2] * j / k, r[1], r[2] / k, r[3]]
                : [r[0], r[1] + r[3] * j / k, r[2], r[3] / k]);
        }
        blocks += k - 1;
    }
    return rects;
}

// 数字占位版年度墙：先放数字，照片在四周空隙/字腔里按面积分配张数、逐块铺满。
// 每张照片仍然只出现一次；返回顺序与照片顺序一致（第 i 个矩形就是第 i 张照片的槽）。
function buildFlowRectsAroundGlyph(p, list, count) {
    // 只描边时字形内部本就透照片，不需要让位（退回整幅瀑布流铺底，数字描边压在上面）
    if (flowYearStyle(p) === 'outline') return null;
    const g = flowYearGeometry(p);
    if (!g.rects.length) return null;
    let free = flowFreeRectsOf(g.rects, flowGlyphCutXs(g));
    let relaxedUsed = false;
    if (free.length > count) {
        const relaxed = flowYearRelaxedRects(g);
        if (relaxed.length > count) return null;
        free = relaxed;
        relaxedUsed = true;
    }
    const totalArea = free.reduce((s, r) => s + r[2] * r[3], 0);
    if (!free.length || totalArea <= 0) return null;
    const R = flowCanvasRatio(p);
    if (!relaxedUsed) free = flowSplitWideRects(free, R, count, totalArea);
    // 阅读顺序（上→下、左→右）分块，再把照片按面积比例分过去
    free.sort((a, b) => (Math.abs(a[1] - b[1]) > 1e-4 ? a[1] - b[1] : a[0] - b[0]));
    const alloc = free.map((r) => Math.floor(count * (r[2] * r[3]) / totalArea));
    let left = count - alloc.reduce((s, v) => s + v, 0);
    const order = free.map((r, i) => ({ i, frac: count * (r[2] * r[3]) / totalArea - alloc[i] }))
        .sort((a, b) => b.frac - a.frac);
    for (let k = 0; left > 0; k++, left--) alloc[order[k % order.length].i]++;
    // 张数够时每块至少 1 张，避免字腔/缺口漏成白洞；不够时按面积保大的
    if (count >= free.length) {
        for (let i = 0; i < free.length; i++) {
            while (alloc[i] === 0) {
                const donor = alloc.indexOf(Math.max.apply(null, alloc));
                if (donor === i || alloc[donor] <= 1) break;
                alloc[donor]--; alloc[i]++;
            }
        }
    } else {
        const spare = free.map((r, i) => ({ i, area: r[2] * r[3] })).sort((a, b) => b.area - a.area);
        for (const it of spare) {
            if (count <= 0) break;
            if (alloc[it.i] === 0) {
                const donor = alloc.indexOf(Math.max.apply(null, alloc));
                if (alloc[donor] > 1) { alloc[donor]--; alloc[it.i] = 1; }
            }
        }
    }
    // 先把照片按顺序切成每块应得的张数，再做「交换照片」优化：
    // 同一组照片里，竖图和横图换到更合适的块后 fit 更接近 1，照片被裁得最少。
    const blocks = [];
    let next = 0;
    for (let i = 0; i < free.length; i++) {
        const k = Math.min(alloc[i], count - next);
        if (k <= 0) continue;
        const idxs = [];
        for (let m = 0; m < k; m++) idxs.push(next++);
        blocks.push({ rect: free[i], idxs, cost: 0 });
    }
    const costs = blocks.map((b) => flowBlockCropCost(b.rect, b.idxs, list, R));
    // 贪心交换：每轮在所有「跨块的两张照片互换」里挑总代价下降最多的一步，直到没有改进或 12 轮
    for (let pass = 0; pass < 40; pass++) {
        let bestGain = 1e-4, bi = -1, bj = -1, bii = -1, bjj = -1;
        for (let a = 0; a < blocks.length; a++) {
            const ba = blocks[a];
            for (let b = a + 1; b < blocks.length; b++) {
                const bb = blocks[b];
                for (let x = 0; x < ba.idxs.length; x++) {
                    for (let y = 0; y < bb.idxs.length; y++) {
                        const ia = ba.idxs[x], ib = bb.idxs[y];
                        if (Math.abs(list[ia] - list[ib]) < 1e-6) continue;
                        ba.idxs[x] = ib; bb.idxs[y] = ia;
                        const ca = flowBlockCropCost(ba.rect, ba.idxs, list, R);
                        const cb = flowBlockCropCost(bb.rect, bb.idxs, list, R);
                        ba.idxs[x] = ia; bb.idxs[y] = ib;
                        const gain = costs[a] + costs[b] - ca - cb;
                        if (gain > bestGain) { bestGain = gain; bi = a; bj = b; bii = x; bjj = y; }
                    }
                }
            }
        }
        if (bi < 0) break;
        const ba = blocks[bi], bb = blocks[bj];
        const tmp = ba.idxs[bii]; ba.idxs[bii] = bb.idxs[bjj]; bb.idxs[bjj] = tmp;
        costs[bi] = flowBlockCropCost(ba.rect, ba.idxs, list, R);
        costs[bj] = flowBlockCropCost(bb.rect, bb.idxs, list, R);
    }
    const out = new Array(count);
    for (const b of blocks) {
        for (const t of tileFlowRect(b.rect, b.idxs, list, R)) out[t[0]] = [t[1], t[2], t[3], t[4]];
    }
    // 极端情况下（分配误差）剩余照片用整幅兜底，保证不丢张数
    for (let i = 0; i < count; i++) if (!out[i]) out[i] = [0, 0, 1, 1];
    return out;
}

// 背景照片墙：默认错落的竖向瀑布流；年度数字开启时改为「数字先占位、照片绕字排」。
// 每列宽度略有差异，列内按照片宽高比分配高度，列与列的横向接缝错开，形成参考图里那种
// 大小不一、参差但有秩序的拼贴。只吃 items 里的照片，一张只出现一次。
// 孔内「大图位」：把 4 个数字的字框按张数切成 1–3 条横带（不超出字框），
// 带 'yh' 标记（第 5 位标记一路带到渲染）；照片再按 2026 字形遮罩裁切。
function flowYearHoleSlots(pk, n) {
    const want = Math.max(0, Math.round(Number(n) || 0));
    if (!want) return [];
    const g = flowYearGeometry(pk);
    const boxes = g.boxes || [];
    if (!boxes.length) return [];
    const out = [];
    const base = Math.floor(want / boxes.length), rem = want % boxes.length;
    for (let d = 0; d < boxes.length; d++) {
        const b = boxes[d];
        const bands = base + (d < rem ? 1 : 0);
        for (let j = 0; j < bands; j++) {
            out.push([
                b[0], b[1] + (b[3] * j) / bands, b[2], b[3] / bands,
                'yh' + d + '_' + j
            ]);
        }
    }
    return out;
}

// 孔内「小图位」（镂空·照片小图）：把 2026 的每个笔画矩形当成小抽屉，按分到的张数切成
// 等高的横排，行内照片按各自宽高比分配宽度、正好铺满整行 —— 图片之间零缝隙、行行紧贴；
// 每张尽量完整（比例接近就整张露出），行/块末端的少量余量由 cover 轻微裁切兜住。
// list 是分给孔内的照片宽高比（与墙外不重复）；第 5 位标记 'yhT…' 与 photo 大图共用渲染/裁切通道。
function flowYearThumbSlots(pk, list, n) {
    const want = Math.max(0, Math.round(Number(n) || 0));
    const g = flowYearGeometry(pk);
    const rects = g.rects || [];
    if (!want || !rects.length) return [];
    const R = flowCanvasRatio(pk);
    const aspects = (Array.isArray(list) ? list : [])
        .map((a) => clamp(Number(a) || 1, 0.25, 4));
    if (!aspects.length) return [];
    const useN = Math.min(want, aspects.length);
    // 1) 张数按面积分给各笔画块；块比照片多时优先给面积大的块，保证每张只出现一次
    const areas = rects.map((r) => r[2] * r[3]);
    const total = areas.reduce((s, v) => s + v, 0) || 1;
    const alloc = new Array(rects.length).fill(0);
    if (useN >= rects.length) {
        for (let i = 0; i < rects.length; i++) alloc[i] = 1;
        const left = useN - rects.length;
        const exact = areas.map((a) => left * a / total);
        const add = exact.map((v) => Math.floor(v));
        let rem = left - add.reduce((s, v) => s + v, 0);
        const order = exact.map((v, i) => ({ i, f: v - Math.floor(v) })).sort((a, b) => b.f - a.f);
        for (let k = 0; rem > 0; k++, rem--) add[order[k % order.length].i]++;
        for (let i = 0; i < rects.length; i++) alloc[i] += add[i];
    } else {
        const order = rects.map((r, i) => ({ i, a: areas[i] })).sort((a, b) => b.a - a.a);
        for (let k = 0; k < useN; k++) alloc[order[k % order.length].i]++;
    }
    // 2) 每块的目标单张宽高比 = 笔画块宽高比 / 张数（一张照片尽量撑满整块/整行）；
    //    按目标从窄到宽依次挑图：每次从剩余照片里挑宽高比最接近目标的 —— 竖图配窄块、
    //    横图配宽块，让每张照片尽量接近完整，实在配不上才由 cover 轻裁。
    const order = rects.map((r, i) => {
        const ra = (r[2] * R) / Math.max(1e-9, r[3]);
        return { i, target: ra / Math.max(1, alloc[i]) };
    }).sort((a, b) => a.target - b.target);
    const pool = aspects.map((a, i) => ({ i, a, used: false }));
    const groupOf = new Array(rects.length).fill(null);
    for (const o of order) {
        const k = alloc[o.i];
        if (k <= 0) continue;
        const g2 = [];
        for (let t = 0; t < k; t++) {
            let best = -1, bd = Infinity;
            for (let q = 0; q < pool.length; q++) {
                if (pool[q].used) continue;
                const d = Math.abs(Math.log(pool[q].a / o.target));
                if (d < bd) { bd = d; best = q; }
            }
            if (best < 0) break;
            pool[best].used = true;
            g2.push(pool[best]);
        }
        groupOf[o.i] = g2;
    }
    // 2b) 跨块交换优化：行内拉伸因子 = 块宽高比 × 行数 / 行内比例和（1 = 不裁）。
    //     贪心挑图后逐对互换照片，只要总偏差下降就换（和墙外绕字排版同一套代价思路），
    //     把竖图/横图/方图换到更合适的块里，整体裁切最少。
    const costOf = (ri, grp) => {
        if (!grp || !grp.length) return 0;
        const r = rects[ri];
        const rectAsp = (r[2] * R) / Math.max(1e-9, r[3]);
        const k = grp.length;
        const avgA = grp.reduce((s2, it) => s2 + it.a, 0) / k;
        let rows = clamp(Math.round(Math.sqrt(k * avgA / Math.max(0.05, rectAsp))), 1, k);
        const base = Math.floor(k / rows), extra = k % rows;
        let cost = 0, gi = 0;
        for (let j = 0; j < rows; j++) {
            const m = base + (j < extra ? 1 : 0);
            const row = grp.slice(gi, gi + m);
            gi += m;
            const sumA = row.reduce((s2, it) => s2 + it.a, 0) || 1;
            cost += m * Math.abs(Math.log((rectAsp * rows) / sumA));
        }
        return cost;
    };
    const groups = groupOf.map((g2) => g2 || []);
    const costs = groups.map((g2, ri) => costOf(ri, g2));
    for (let pass = 0; pass < 8; pass++) {
        let bestGain = 1e-4, bi = -1, bj = -1, bx = -1, by = -1;
        for (let a = 0; a < groups.length; a++) {
            for (let b = a + 1; b < groups.length; b++) {
                for (let x = 0; x < groups[a].length; x++) {
                    for (let y = 0; y < groups[b].length; y++) {
                        const pa = groups[a][x], pb = groups[b][y];
                        if (Math.abs(pa.a - pb.a) < 1e-6) continue;
                        groups[a][x] = pb; groups[b][y] = pa;
                        const ca = costOf(a, groups[a]), cb = costOf(b, groups[b]);
                        groups[a][x] = pa; groups[b][y] = pb;
                        const gain = costs[a] + costs[b] - ca - cb;
                        if (gain > bestGain) { bestGain = gain; bi = a; bj = b; bx = x; by = y; }
                    }
                }
            }
        }
        if (bi < 0) break;
        const tmp = groups[bi][bx];
        groups[bi][bx] = groups[bj][by];
        groups[bj][by] = tmp;
        costs[bi] = costOf(bi, groups[bi]);
        costs[bj] = costOf(bj, groups[bj]);
    }
    for (let ri = 0; ri < rects.length; ri++) groupOf[ri] = groups[ri];
    // 3) 每块切等高的横排：行内按比例分宽、行末补余，行行紧贴 => 图片之间零缝隙
    const out = new Array(useN);
    for (let ri = 0; ri < rects.length; ri++) {
        const group = groupOf[ri];
        if (!group || !group.length) continue;
        const r = rects[ri];
        const k = group.length;
        const rectAsp = (r[2] * R) / Math.max(1e-9, r[3]);
        const avgA = group.reduce((s, it) => s + it.a, 0) / k;
        let rows = Math.round(Math.sqrt(k * avgA / Math.max(0.05, rectAsp)));
        rows = clamp(rows, 1, k);
        const base = Math.floor(k / rows), extra = k % rows;
        let gi = 0;
        for (let j = 0; j < rows; j++) {
            const m = base + (j < extra ? 1 : 0);
            const row = group.slice(gi, gi + m);
            gi += m;
            const sumA = row.reduce((s, it) => s + it.a, 0) || 1;
            const y = r[1] + r[3] * j / rows;
            const hh = r[3] / rows;
            let x = r[0];
            for (let i = 0; i < m; i++) {
                // 行末那张吃掉整行余量（保证零缝隙；多出来的宽度由 cover 轻裁）
                const ww = i === m - 1 ? (r[0] + r[2] - x) : r[2] * row[i].a / sumA;
                out[row[i].i] = [x, y, ww, hh, 'yhT' + ri + '_' + j + '_' + i];
                x += ww;
            }
        }
    }
    // 兜底：极端情况下没落位的照片贴到第一个笔画块，保证槽位数与照片数一致
    const fb = rects[0];
    for (let i = 0; i < useN; i++) if (!out[i]) out[i] = [fb[0], fb[1], fb[2], fb[3], 'yhT0_0_' + i];
    return out;
}

// 2026 字形并集的轮廓线段（坐标网格提取 + 合并同一直线上的连续边）：给「镂空·照片」画孔缘纸色细边。
function flowYearOutlineEdges(g) {
    const rects = (g && g.rects) || [];
    if (!rects.length) return [];
    const uniq = (arr) => {
        arr.sort((a, b) => a - b);
        const o = [];
        for (const v of arr) if (!o.length || Math.abs(v - o[o.length - 1]) > 1e-6) o.push(v);
        return o;
    };
    const xs = [], ys = [];
    for (const r of rects) { xs.push(r[0], r[0] + r[2]); ys.push(r[1], r[1] + r[3]); }
    const ux = uniq(xs), uy = uniq(ys);
    const nx = ux.length - 1, ny = uy.length - 1;
    if (nx < 1 || ny < 1) return [];
    const inside = new Uint8Array(nx * ny);
    const ixOf = (v) => { for (let i = 0; i < ux.length; i++) if (Math.abs(ux[i] - v) < 1e-6) return i; return -1; };
    const iyOf = (v) => { for (let i = 0; i < uy.length; i++) if (Math.abs(uy[i] - v) < 1e-6) return i; return -1; };
    for (const r of rects) {
        const a = ixOf(r[0]), b = ixOf(r[0] + r[2]), c = iyOf(r[1]), d = iyOf(r[1] + r[3]);
        if (a < 0 || b < 0 || c < 0 || d < 0) continue;
        for (let j = c; j < d; j++) for (let i = a; i < b; i++) inside[j * nx + i] = 1;
    }
    const at = (i, j) => (i >= 0 && j >= 0 && i < nx && j < ny) ? inside[j * nx + i] : 0;
    const segs = [];
    for (let i = 0; i <= nx; i++) {
        let runStart = -1;
        for (let j = 0; j <= ny; j++) {
            const edge = j < ny && (at(i - 1, j) !== at(i, j));
            if (edge && runStart < 0) runStart = j;
            if (!edge && runStart >= 0) { segs.push([ux[i], uy[runStart], ux[i], uy[j]]); runStart = -1; }
        }
    }
    for (let j = 0; j <= ny; j++) {
        let runStart = -1;
        for (let i = 0; i <= nx; i++) {
            const edge = i < nx && (at(i, j - 1) !== at(i, j));
            if (edge && runStart < 0) runStart = i;
            if (!edge && runStart >= 0) { segs.push([ux[runStart], uy[j], ux[i], uy[j]]); runStart = -1; }
        }
    }
    return segs;
}

// 普通瀑布流（不避让字形）：没有年份块 / 只描边兜底 / 墙外回落都走这里。
function waterfallFlowRects(p, list, count) {
    const cols = flowColsOf(p, count);

    const rawW = [];
    let rawSum = 0;
    for (let i = 0; i < cols; i++) {
        const w = 0.82 + ((i * 37) % 35) / 100;
        rawW.push(w); rawSum += w;
    }
    const colW = rawW.map((w) => w / rawSum);

    const exact = colW.map((w) => count * w);
    const alloc = exact.map((v) => Math.max(1, Math.floor(v)));
    let left = count - alloc.reduce((a, b) => a + b, 0);
    const order = exact.map((v, i) => ({ i, frac: v - Math.floor(v) }))
        .sort((a, b) => b.frac - a.frac);
    let k = 0;
    while (left > 0 && order.length) { alloc[order[k % order.length].i]++; left--; k++; }
    while (left < 0) {
        const i = alloc.indexOf(Math.max.apply(null, alloc));
        if (alloc[i] <= 1) break;
        alloc[i]--; left++;
    }

    const rects = [];
    let idx = 0, x = 0;
    for (let c = 0; c < cols; c++) {
        const take = Math.min(alloc[c], count - idx);
        if (take <= 0) { x += colW[c]; continue; }
        const cw = c === cols - 1 ? Math.max(0.001, 1 - x) : colW[c];
        const arr = list.slice(idx, idx + take);
        idx += take;
        const ideal = arr.map((ar) => cw / clamp(ar, 0.25, 4));
        const sum = ideal.reduce((a, b) => a + b, 0) || 1;
        let y = 0;
        for (let j = 0; j < arr.length; j++) {
            const h = j === arr.length - 1 ? Math.max(0.001, 1 - y) : ideal[j] / sum;
            rects.push([x, y, cw, h]);
            y += h;
        }
        x += cw;
    }
    return rects;
}

// 背景照片墙：默认错落的竖向瀑布流；年度数字开启时改为「数字先占位、照片绕字排」。
// 每列宽度略有差异，列内按照片宽高比分配高度，列与列的横向接缝错开，形成参考图里那种
// 大小不一、参差但有秩序的拼贴。只吃 items 里的照片，一张只出现一次。
function buildFlowRects(pk, items) {
    const p = pk || {};
    const list = (Array.isArray(items) ? items : []).map((it) => {
        const el = it && it.el;
        const w = Number(it && (it.w || (el && el.naturalWidth))) || 1;
        const h = Number(it && (it.h || (el && el.naturalHeight))) || 1;
        return h > 0 ? w / h : 1;
    }).filter((ar) => Number.isFinite(ar) && ar > 0);
    if (!list.length) return [];
    const target = clamp(Math.round(Number(p.flowCount) || 72), 1, 120);
    const count = Math.min(target, list.length);
    const fyStyle = flowYearStyle(p);
    if (fyStyle === 'photo' || fyStyle === 'thumb') {
        // 孔内位排在最后：渲染按槽位顺序画，墙外（含绕到字框背后的回退块）先画、
        // 孔内照片后画并压在字形上，最后再由 2026 字形裁切 —— 数字不会被墙外照片盖住。
        // 前 wallCount 张绕字排墙外，最后 holeN 张进孔（每张仍只出现一次）。
        const holeN = fyStyle === 'thumb' ? flowYearThumbTarget(p, count) : flowYearHoleTarget(p, count);
        const holes = fyStyle === 'thumb'
            ? flowYearThumbSlots(p, list.slice(Math.max(0, count - holeN)), holeN)
            : flowYearHoleSlots(p, holeN);
        const wallCount = count - holes.length;
        if (wallCount <= 0) return holes.slice(0, count);
        const wallList = list.slice(0, wallCount);
        const around = buildFlowRectsAroundGlyph(p, wallList, wallCount);
        const wall = around || waterfallFlowRects(p, wallList, wallCount);
        return wall.concat(holes);
    }
    const around = buildFlowRectsAroundGlyph(p, list, count);
    if (around) return around;
    return waterfallFlowRects(p, list, count);
}

// 巨大渐变 2026：按七段坐标拼出四个厚笔画数字，一次性 fill，避免块与块之间出现接缝。
// 只填笔画，不填字腔，所以 0 的洞、2/6 的开口都是照片。
function drawFlowYearGlyph(ctx, pk, W, H) {
    const cfg = (pk && pk.flowYear) || {};
    if (cfg.enabled === 0) return;
    const style = flowYearStyleOf(cfg);
    // 镂空样式不画实心/描边字：孔内由「大图/小图层」（photo / thumb）或透明/外部视频（clear）填充
    if (style === 'photo' || style === 'thumb' || style === 'clear') return;
    const legacyOutline = cfg.outline === 1;
    const outlineOnly = style === 'outline' || (cfg.style == null && legacyOutline);
    const digits = flowTextDigits(pk);
    const span = clamp(Number(cfg.width) || 1, 0.5, 1);
    const totalW = W * span;
    const unit = 4 * FLOW_DIGIT_ASPECT + 3 * FLOW_DIGIT_GAP;
    const dh = totalW / unit;
    const dw = dh * FLOW_DIGIT_ASPECT;
    const gap = dh * FLOW_DIGIT_GAP;
    const t = dh * flowYearStrokeOf(cfg);
    const x0 = (W - totalW) / 2;
    const pos = cfg.pos || 'middle';
    const rawY = pos === 'top' ? H * 0.10 : pos === 'bottom' ? H * 0.78 - dh : (H - dh) / 2;
    const y0 = clamp(rawY, 0, Math.max(0, H - dh));
    const midTop = y0 + (dh - t) / 2;
    const midBot = y0 + (dh + t) / 2;
    const upperH = Math.max(1, midTop - (y0 + t));
    const lowerH = Math.max(1, (y0 + dh - t) - midBot);

    ctx.save();
    ctx.beginPath();
    for (let d = 0; d < 4; d++) {
        const lit = FLOW_DIGIT_SEGMENTS[digits[d]] || FLOW_DIGIT_SEGMENTS['8'];
        const x = x0 + d * (dw + gap);
        // 横：上、中、下
        if (lit.indexOf('a') >= 0) ctx.rect(x, y0, dw, t);
        if (lit.indexOf('g') >= 0) ctx.rect(x, midTop, dw, t);
        if (lit.indexOf('d') >= 0) ctx.rect(x, y0 + dh - t, dw, t);
        // 竖：上下两段都亮时连成一条通高竖笔，0/8/1 才不会在腰上断开。
        // 通高长度要看有没有下横：有下横时停在它顶部（笔画不重叠），
        // 没有下横的 1/4/7 必须一路落到字底——否则 7 会比 2/0 矮整整一笔，
        // 手机上字号一缩，看着就像最后一个数字被裁掉半截。
        const hasF = lit.indexOf('f') >= 0, hasE = lit.indexOf('e') >= 0;
        const hasB = lit.indexOf('b') >= 0, hasC = lit.indexOf('c') >= 0;
        const vLen = flowStemLength(lit.indexOf('d') >= 0, dh, t);
        if (hasF && hasE) ctx.rect(x, y0 + t, t, vLen);
        else {
            if (hasF) ctx.rect(x, y0 + t, t, upperH);
            if (hasE) ctx.rect(x, midBot, t, lowerH);
        }
        if (hasB && hasC) ctx.rect(x + dw - t, y0 + t, t, vLen);
        else {
            if (hasB) ctx.rect(x + dw - t, y0 + t, t, upperH);
            if (hasC) ctx.rect(x + dw - t, midBot, t, lowerH);
        }
    }
    const grad = ctx.createLinearGradient(0, y0, 0, y0 + dh);
    grad.addColorStop(0, cfg.from || '#ff7898');
    grad.addColorStop(1, cfg.to || '#ffc94f');
    ctx.globalAlpha = clamp(Number(cfg.opacity == null ? 100 : cfg.opacity), 0, 100) / 100;
    if (outlineOnly) {
        // 只描边：字腔和笔画内部都透出照片，只留一圈渐变轮廓。
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(1, t * 0.28);
        ctx.lineJoin = 'round';
        ctx.stroke();
    } else {
        ctx.fillStyle = grad;
        ctx.fill();
    }
    ctx.restore();
}

// 拼贴墙外边框：只给 collage 用，0 表示完全贴边；宽度按短边比例，不另起导出设置。
function drawCollageBorder(ctx, pk, W, H) {
    const pct = clamp(Number(pk && pk.collageBorder) || 0, 0, 40);
    if (pct <= 0) return;
    const b = Math.max(0.5, Math.min(W, H) * pct / 1000);
    ctx.save();
    ctx.fillStyle = rgba(parseColor((pk && pk.borderColor) || '000000', 100));
    ctx.fillRect(0, 0, W, b);
    ctx.fillRect(0, H - b, W, b);
    ctx.fillRect(0, b, b, H - b * 2);
    ctx.fillRect(W - b, b, b, H - b * 2);
    ctx.restore();
}

// 钳制轴位:只保留当前布局定义的那几条轴(切换布局后不残留旧轴),
// 缺省位置按布局默认比例补全,范围 0.12–0.88、相邻轴间距≥0.12。
// 旧实现直接 map 用户数组:拖一条轴只写入一个下标,其余轴会丢(3 列变 2 列),
// 从其他布局带过来的 v/h 轴也会凭空多切一刀。
function clampPuzzleAxes(layoutType, axes) {
    const def = PUZZLE_LAYOUT_AXES[layoutType] || PUZZLE_LAYOUT_AXES.single;
    const out = { v: [], h: [] };
    const MIN = 0.12;
    for (const dim of ['v', 'h']) {
        const defs = def[dim] || [];
        const n = defs.length;
        if (!n) continue;
        const src = (axes && Array.isArray(axes[dim])) ? axes[dim] : [];
        const vals = [];
        for (let i = 0; i < n; i++) {
            let v = (src[i] == null) ? defs[i] : Number(src[i]);
            if (!isFinite(v)) v = defs[i];
            vals.push(clamp(v, MIN, 1 - MIN));
        }
        vals.sort((a, b) => a - b);
        // 按"左侧还要放 i+1 个最小格、右侧还要放 n-i 个"先限位,
        // 再从左往右补最小间距;这样两条轴不会撞在一起或越界。
        for (let i = 0; i < n; i++) {
            const lo = MIN + i * MIN;
            const hi = 1 - MIN - (n - 1 - i) * MIN;
            vals[i] = clamp(vals[i], lo, hi);
        }
        for (let i = 1; i < n; i++) vals[i] = Math.max(vals[i], vals[i - 1] + MIN);
        out[dim] = vals;
    }
    return out;
}

// 槽内图片适配:cover(裁图)/contain(完整)/stretch(拉伸) + 槽位缩放/偏移
// stretch 无视图片原始宽高比，直接把图拉到格子尺寸（可能变形），不裁不留白。
function puzzleFit(r, iw, ih, mode, zoomPct, offX, offY) {
    const z = (zoomPct == null ? 100 : zoomPct) / 100;
    let dw, dh;
    if (mode === 'stretch') {
        dw = r.w * z; dh = r.h * z;
    } else {
        const s = mode === 'contain' ? Math.min(r.w / iw, r.h / ih) : Math.max(r.w / iw, r.h / ih);
        dw = iw * s * z; dh = ih * s * z;
    }
    const dx = r.x + (r.w - dw) / 2 + (offX || 0) / 100 * (r.w - dw);
    const dy = r.y + (r.h - dh) / 2 + (offY || 0) / 100 * (r.h - dh);
    return { dx, dy, dw, dh };
}

// 一条字幕的文本块高度(与 drawPuzzleCaption 的排版同一套公式)。
// 用来回答「这段字至少需要多高」——字幕带高度依据它来留，而不是反过来拿带高压字号。
function captionBlockHOf(cap, F) {
    if (!cap) return 0;
    const s1 = Math.max(6, (cap.size1 || 28) * (F == null ? 1 : F));
    const s2 = Math.max(6, (cap.size2 || 20) * (F == null ? 1 : F));
    const spPct = (cap.spacing == null ? 0 : cap.spacing) / 100;
    if (cap.direction === 'vertical') {
        // 竖排按字数列算长度:取最长那一行
        const l1 = String(cap.line1 || '').length * (s1 * 1.3 + s1 * spPct);
        const l2 = String(cap.line2 || '').length * (s2 * 1.3 + s2 * spPct);
        return Math.round(Math.max(l1, l2));
    }
    // 第二行多留 25%：字的下伸部（descender）不在 lead 里，只按 1.15 行高算会让
    // 整块看着"贴着底"——带高刚好等于块高时，副标题的下缘会被切掉一两像素。
    if (cap.line2) return Math.round(s1 * 1.15) + Math.round(s1 * spPct) + Math.round(s2 * 1.25);
    return Math.round(s1 * 1.2);
}

// 底部字幕带到底在跟哪一条字幕走:横间隙的最后一条 = 底部通栏带。
function puzzleBottomCaption(pk) {
    const p = pk || {};
    if (!p.gapCaptions) return null;
    const layout = p.layout || 'single';
    const axes = clampPuzzleAxes(layout, p.axisVals);
    const rowsN = (axes.h || []).length + 1;
    return p.gapCaptions['h' + (rowsN - 1)] || null;
}

// 底部字幕带的高度比例(0-1)。三档取最大：
//   ① 两倍间距——原行为，保证「间距」仍然是留白的唯一来源；
//   ② 用户显式设的字幕带高度（pk.capBand，与 gap 同刻度）；
//   ③ 底部那条字幕自己需要的高度（字号 × 行数 + 内边距）。
// 旧实现只有 ①，于是字号被间距绑死：gap=6 时字号 28 与 200 渲染结果完全一样。
function puzzleCapBandFrac(pk, W, H) {
    const p = pk || {};
    const Wn = Math.max(1, W), Hn = Math.max(1, H);
    const scaler = Math.min(Wn, Hn) / 1000;
    const gapPx = Math.max(0, (p.gap == null ? 0 : p.gap) * scaler * 0.5);
    const base = Math.max(Hn / 1000, gapPx * 2);
    const want = Math.max(0, Number(p.capBand) || 0) * scaler;
    const cap = puzzleBottomCaption(p);
    const pad = Math.max(2, 6 * scaler);
    const need = (cap && (cap.line1 || cap.line2)) ? captionBlockHOf(cap, Math.max(Wn, Hn) / 4000) + pad : 0;
    const band = Math.max(base, want, need);
    // 上限 60%：再大就不是留标题带，是把照片挤成一条了
    return Math.min(band, Hn * 0.6) / Hn;
}

// 拼图几何(归一化 0-1)：格子矩形已含「贴边内缩」，并为底部字幕带整体让位。
// 渲染(逻辑坐标)、点选命中与拖拽(设备坐标)必须共用这一份，
// 否则字幕带一变高，画面和点击区就各算一套、点哪儿都不中。
function puzzleGeometry(pk, W, H, unit) {
    const p = pk || {};
    const Wn = Math.max(1, W), Hn = Math.max(1, H);
    const layout = p.layout || 'single';
    const axes = clampPuzzleAxes(layout, p.axisVals);
    const U = (typeof unit === 'number' && unit > 0) ? unit : Math.min(Wn, Hn);
    const gapVal = layout === 'collage' ? (p.collageGap == null ? 0 : p.collageGap) : p.gap;
    const gapPx = Math.max(0, (gapVal == null ? 6 : gapVal) * (U / 1000) * 0.5);
    const shiftX = gapPx / Wn, shiftY = gapPx / Hn;
    const bandFrac = puzzleCapBandFrac(p, Wn, Hn);
    const baseFrac = Math.min(0.6, Math.max(Hn / 1000, gapPx * 2) / Hn);
    const extraFrac = Math.max(0, bandFrac - baseFrac);
    // 最低留 35%：字幕带再高也不能把拼图压没
    const yScale = Math.max(0.35, 1 - extraFrac);
    const EPS = 1e-6;
    let raw = buildPuzzleSlots(layout, axes, p);
    const withTag = (base, r) => { if (typeof r[4] === 'string' && r[4]) base.push(r[4]); return base; };
    if (yScale < 1 - EPS) raw = raw.map(r => withTag([r[0], r[1] * yScale, r[2], r[3] * yScale], r));
    const rects = raw.map(r => {
        let x0 = r[0], y0 = r[1], x1 = r[0] + r[2], y1 = r[1] + r[3];
        if (x0 <= EPS) x0 += shiftX;
        if (x1 >= 1 - EPS) x1 -= shiftX;
        if (y0 <= EPS) y0 += shiftY;
        if (y1 >= yScale - EPS) y1 -= shiftY;
        return withTag([x0, y0, x1 - x0, y1 - y0], r);
    });
    return { rects, raw, bandFrac, yScale, gapPx, gapUnit: U, axes };
}

// 拼图字幕(横排):文本块整体按 vAlign 在条带内落位;字号按 4000 长边基准缩放,
// 过高/超宽自动等比缩小。hAlign 取 cap.align(left/center/right)。
// cap.direction === 'vertical' 时交给竖排绘制(格子字幕也能竖排)。
function drawPuzzleCaption(ctx, cap, r, vAlign, fs) {
    if (!cap || (!cap.line1 && !cap.line2) || !r || r.h < 1) return;
    if (cap.direction === 'vertical') {
        const pad = Math.max(1, Math.min(r.w, r.h) * 0.04);
        const hAlign = cap.align || 'center';
        const cx = r.x + r.w * (hAlign === 'left' ? 0.18 : hAlign === 'right' ? 0.82 : 0.5);
        drawVerticalPuzzleCaption(ctx, cap, cx, r.y + pad, r.y + r.h - pad, Math.max(1, r.w * 0.72), fs);
        return;
    }
    const F = (fs == null ? 1 : fs);
    const base1 = Math.max(6, (cap.size1 || 28) * F), base2 = Math.max(6, (cap.size2 || 20) * F);
    const c = parseColor(cap.color || 'ffffff', 100);
    const spPct = (cap.spacing == null ? 0 : cap.spacing) / 100;
    const hAlign = cap.align || 'center';
    let s1 = base1, s2 = base2;
    const blockOf = (a, b) => cap.direction === 'vertical' ? 0 : (cap.line2 ? Math.round(a * 1.15) + Math.round(a * spPct) + Math.round(b * 1.25) : Math.round(a * 1.2));
    // 高度自适应:带高一般已按字号留好,这里只兜底(旧模板/极端字号)
    let blockH = blockOf(s1, s2);
    if (blockH > r.h && blockH > 0) {
        const sc = Math.max(0.2, r.h / blockH);
        s1 = Math.max(6, s1 * sc); s2 = Math.max(6, s2 * sc);
        blockH = blockOf(s1, s2);
    }
    const lead1 = Math.round(s1 * 1.15);
    const spacing = cap.line2 ? Math.round(s1 * spPct) : 0;
    // 宽度自适应(测宽,超宽等比缩)。左/右对齐要留出边距，避免字贴死画布边。
    const padX = hAlign === 'center' ? 0 : Math.max(2, Math.min(r.w, r.h) * 0.05);
    const availW = Math.max(1, r.w - padX * 2);
    ctx.font = `${s1}px "${cap.font1 || 'Microsoft YaHei'}"`;
    const w1 = cap.line1 ? ctx.measureText(cap.line1).width : 0;
    ctx.font = `${s2}px "${cap.font2 || cap.font1 || 'Microsoft YaHei'}"`;
    const w2 = cap.line2 ? ctx.measureText(cap.line2).width : 0;
    const mw = Math.max(w1, w2);
    if (mw > availW) { const sc = Math.max(0.2, availW / mw); s1 = Math.max(6, s1 * sc); s2 = Math.max(6, s2 * sc); }
    blockH = blockOf(s1, s2);
    const top = vAlign === 'top' ? r.y
        : vAlign === 'bottom' ? Math.max(r.y, r.y + r.h - blockH)
            : Math.max(r.y, r.y + (r.h - blockH) / 2);
    if (cap.bgBar === 1) {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(r.x, top, r.w, Math.min(blockH, r.h));
    }
    ctx.fillStyle = rgba(c);
    ctx.textAlign = hAlign === 'left' ? 'left' : hAlign === 'right' ? 'right' : 'center';
    ctx.textBaseline = 'alphabetic';
    const tx = hAlign === 'left' ? r.x + padX : hAlign === 'right' ? r.x + r.w - padX : r.x + r.w / 2;
    if (cap.line1) {
        ctx.font = `${s1}px "${cap.font1 || 'Microsoft YaHei'}"`;
        const baseline = cap.line2 ? top + lead1 : top + Math.round(s1 * 0.9);
        ctx.fillText(cap.line1, tx, baseline);
    }
    if (cap.line2) {
        ctx.font = `${s2}px "${cap.font2 || cap.font1 || 'Microsoft YaHei'}"`;
        ctx.fillText(cap.line2, tx, Math.min(r.y + r.h - 2, top + lead1 + spacing + s2));
    }
}

// 竖直间隙字幕:每条文本一列,列内自上而下、整体在缝高内居中;两行时分列并排(缝内均分)。
// 字形宽度受缝隙厚度与 4000 长边基准限制;间距 = 字符间隙的附加比例;背景条同样只认勾选。
// (旧实现恒定画 55% 黑条 —— 勾选框无效;且只读 line1,第二行/间距被静默丢弃。)
function drawVerticalPuzzleCaption(ctx, cap, x, y0, y1, gw, fs) {
    if (!cap) return;
    const F = (fs == null ? 1 : fs);
    const txts = [cap.line1, cap.line2].filter(s => s != null && String(s).length);
    if (!txts.length) return;
    const c = parseColor(cap.color || 'ffffff', 100);
    const spPct = (cap.spacing == null ? 0 : cap.spacing) / 100;
    const colW = Math.max(1, gw / txts.length);
    txts.forEach((raw, ci) => {
        const t = String(raw);
        const size1 = ci === 0 ? (cap.size1 || 28) : (cap.size2 || 20);
        const font = ci === 0 ? (cap.font1 || 'Microsoft YaHei') : (cap.font2 || cap.font1 || 'Microsoft YaHei');
        const size = Math.max(6, Math.min(size1 * F, Math.max(1, colW * 0.9) / 1.4));
        const w = Math.max(1, Math.min(size * 1.4, colW - 1));
        const step = size * 1.3 + size * spPct;
        const totalH = t.length * step;
        const yTop = y0 + Math.max(0, (y1 - y0 - totalH) / 2);
        const cx = x - gw / 2 + colW * (ci + 0.5);
        if (cap.bgBar === 1) {
            ctx.fillStyle = 'rgba(0,0,0,0.6)';
            ctx.fillRect(cx - w / 2, yTop, w, Math.min(totalH, y1 - yTop));
        }
        ctx.fillStyle = rgba(c);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.font = `${size}px "${font}"`;
        for (let i = 0; i < t.length; i++) {
            const cy = yTop + i * step;
            if (cy > y1 - size) break;
            ctx.fillText(t[i], cx, cy);
        }
    });
}

// 拼图空格：预览里画虚线框 + 加号 + 文案，告诉用户这里可以放照片。
// 导出时不调用，成品里不会出现提示。
function drawEmptyPuzzleSlot(ctx, x, y, w, h, idx) {
    if (!ctx || w < 18 || h < 18) return;
    const r = Math.min(w, h);
    const pad = Math.max(2, r * 0.035);
    const bx = x + pad, by = y + pad;
    const bw = Math.max(1, w - pad * 2), bh = Math.max(1, h - pad * 2);
    const radius = Math.max(2, Math.min(12, r * 0.05));
    ctx.save();
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, bw, bh, radius);
    else ctx.rect(bx, by, bw, bh);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fill();
    ctx.setLineDash([Math.max(4, r * 0.035), Math.max(3, r * 0.024)]);
    ctx.lineWidth = Math.max(1.5, r * 0.008);
    ctx.strokeStyle = 'rgba(52,160,110,0.55)';
    ctx.stroke();
    ctx.setLineDash([]);

    const plus = Math.min(bw, bh) * 0.16;
    const cx = bx + bw / 2;
    const cy = by + bh / 2 - (bh > 120 ? plus * 0.35 : 0);
    ctx.strokeStyle = 'rgba(52,160,110,0.85)';
    ctx.lineWidth = Math.max(2, r * 0.012);
    ctx.beginPath();
    ctx.moveTo(cx - plus / 2, cy);
    ctx.lineTo(cx + plus / 2, cy);
    ctx.moveTo(cx, cy - plus / 2);
    ctx.lineTo(cx, cy + plus / 2);
    ctx.stroke();

    if (bw > 110 && bh > 64) {
        const fs = Math.max(10, Math.min(26, r * 0.072));
        ctx.fillStyle = 'rgba(56,78,66,0.82)';
        ctx.font = `500 ${fs}px "Microsoft YaHei", "PingFang SC", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('添加照片', cx, cy + plus * 0.9 + fs * 0.45);
        if (bh > 110) {
            const fs2 = Math.max(8, fs * 0.62);
            ctx.fillStyle = 'rgba(56,78,66,0.5)';
            ctx.font = `${fs2}px "Microsoft YaHei", "PingFang SC", sans-serif`;
            ctx.fillText('点左侧照片放入', cx, cy + plus * 0.9 + fs * 1.55);
        }
    }
    if (bw > 90) {
        const fs3 = Math.max(8, Math.min(18, r * 0.048));
        ctx.fillStyle = 'rgba(56,78,66,0.42)';
        ctx.font = `${fs3}px "Microsoft YaHei", "PingFang SC", sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(`格子 ${idx}`, bx + fs3 * 0.7, by + fs3 * 0.6);
    }
    ctx.restore();
}

/* 拼图预览降采样。
   一帧要铺几十格，每格都把 4000px 原图重采样到 200px 左右的目标矩形。
   代理尺寸必须贴近「目标显示像素」，不要贪大 —— 这是踩过的坑：
   实测 72 格铺到 1600×900 的首帧（强制光栅化）：

     代理 1024 → 4402ms      ← 上一版就是这么设的，等于把界面冻住 4 秒
     代理 512  → 89.5ms
     代理 384  → 32.8ms
     代理 256  → 20.2ms
     原图 4000 → 9.2ms       ← 反而最快（<img> 自带预生成的降采样层级）

   原因不在像素总量，在缩放比：1024→200 是 5 倍下采样，落到 Skia 的高质量重采样
   路径上，72 张一次性爆发；而 <img> 原图走的是浏览器预烘焙的金字塔层级。
   所以代理边长按槽位数分档，最大 512；纯 canvas 源（调色烘焙）没有金字塔，
   才真正需要代理。
   导出(noSelection)仍走原图，成品分辨率不受影响。
   代理只做等比缩小，宽高比不变 —— puzzleFit 用的是比例，绘制矩形完全一致。 */
const PUZZLE_PROXY_MAX = 512;
// 分档：格子越多，单格在屏幕上越小，代理也该越小。上限 512 是 Skia 高质量
// 下采样的拐点，超过它单张成本会跳一个数量级。
function puzzleProxyEdgeOf(n) {
    if (n <= 4) return 512;
    if (n <= 9) return 448;
    if (n <= 16) return 384;
    if (n <= 32) return 320;
    return 256;
}
// 拼图预览的后备缓冲长边上限。displayMax=1800 在 DPR 2 的屏上会开出 3556×2000 的
// 后备像素，而窗口里能看到的往往只有 1000–1400 宽 —— 等于每帧多算 3 倍以上的像素。
// 压到 1600 长边：填充率降 4 倍，STYLE 尺寸(_logW)不变，看到的是画面尺寸一样、略软一点。
// 导出/预设墙缩略图走 noSelection=true，不经过这个上限。
const PUZZLE_PREVIEW_EDGE = 1600;
// 缓存按 (源对象, 边长) 两级：同一张图在不同版式下需要的代理尺寸不同，
// 只按源对象存会让换版式时反复重建。
const _puzzleProxyCache = (typeof WeakMap === 'function') ? new WeakMap() : null;

// 代理可能是 <img>/canvas（有 naturalWidth）或 ImageBitmap（只有 width）。
// 拼图各处算 cover 比例都读这两个，统一走这里。
function srcPxW(s) { return (s && (s.naturalWidth || s.width)) || 1; }
function srcPxH(s) { return (s && (s.naturalHeight || s.height)) || 1; }

function puzzleProxyOf(src, edge) {
    if (!src || !_puzzleProxyCache) return src;
    const target = Math.min(PUZZLE_PROXY_MAX, Math.max(128, Math.round(edge || PUZZLE_PROXY_MAX)));
    const sw = sw2(src), sh = sh2(src);
    if (!sw || !sh) return src;
    // 原图本来就不大于目标：直接用，省一次绘制也省一份内存。
    if (Math.max(sw, sh) <= target) return src;
    // 一律建小代理，<img> 也不例外。
    // 曾经的「<img> 直通」结论来自一个只换 8 个源对象的探针：同一个对象被 9 个格子
    // 复用时，Chrome 会缓存它的缩放结果，于是「原图直绘 9.2ms」看起来最快。
    // 照片墙是 72 张**各不相同**的图，没有任何复用 —— 直绘实测 1566ms 一帧。
    const key = target + '|' + (src._qfsGradeKey || '') + '|' + sw + 'x' + sh + '|' + (src.src || '');
    let slot = _puzzleProxyCache.get(src);
    if (!slot) { slot = new Map(); _puzzleProxyCache.set(src, slot); }
    const hit = slot.get(target);
    if (hit && hit.key === key) return hit.bmp || hit.el || src;
    try {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(sw * target / Math.max(sw, sh)));
        c.height = Math.max(1, Math.round(sh * target / Math.max(sw, sh)));
        const g = c.getContext('2d');
        g.imageSmoothingEnabled = true;
        // 降到 'low'：反正最终还要再缩到格子大小，两次滤波叠加肉眼看不出，
        // 但 'medium' 在大比例下采样上要贵好几倍（首帧实测差 3 倍）。
        g.imageSmoothingQuality = 'low';
        g.drawImage(src, 0, 0, c.width, c.height);
        const rec = { el: c, bmp: null, key };
        slot.set(target, rec);
        // 异步把它升级成 ImageBitmap —— 这是拼图首帧能不能瞬间出画面的关键。
        // canvas 作为 drawImage 的源，每个**不同对象**首次使用都要拍一次快照：
        // 实测 72 个不同 canvas 铺满一帧 1186ms，而同一个 canvas 画 72 次是 0ms、
        // 72 个 ImageBitmap 也是 0ms。ImageBitmap 本身就是纹理，没有这次快照。
        // 升级在后台完成，下一次重绘自动走快路径。
        if (typeof createImageBitmap === 'function') {
            createImageBitmap(c).then((bmp) => {
                if (rec.key === key) rec.bmp = bmp;
            }).catch(() => { /* 老环境没有/失败就用 canvas */ });
        }
        return c;
    } catch (_) {
        return src;
    }
}

function sw2(s) { return (s && (s.naturalWidth || s.width)) || 0; }
function sh2(s) { return (s && (s.naturalHeight || s.height)) || 0; }

// 预热：在用户还没看到拼图之前，把这次版式要用到的代理直接建出来。
// 关键是**直接用 createImageBitmap(原图, {resizeWidth})**，不要先建 canvas 再转 ——
// 后者会强制光栅化那张 canvas（实测 72 张 1423ms 的同步块），前功尽弃。
// createImageBitmap 的缩放走浏览器内部线程，主线程全程可响应；
// 建好的 ImageBitmap 是现成纹理，绘制 0ms。
async function prewarmPuzzleProxies(app) {
    if (!app || typeof createImageBitmap !== 'function') return 0;
    const pk = (app.template && app.template.puzzle) || {};
    if (!pk.enabled) return 0;
    const n = puzzleSlotCountOf(pk.layout || 'single', pk);
    const edge = puzzleProxyEdgeOf(n);
    const srcs = (app.images && app.images.length) ? app.images : (app.image ? [app.image] : []);
    const seen = new Set();
    const list = [];
    for (const im of srcs) {
        if (!im) continue;
        const src = (typeof photoSrc === 'function') ? photoSrc(im) : im.el;
        if (!src || seen.has(src)) continue;
        seen.add(src);
        const sw = sw2(src), sh = sh2(src);
        if (!sw || !sh || Math.max(sw, sh) <= edge) continue;   // 本来就够小，直接用原图
        list.push({ src, sw, sh });
    }
    // 分批发起：即使 createImageBitmap 自带一点同步开销（实测 72 张连着发起会出现
    // 一个 800ms 的长任务），每批之间让出主线程后，界面每一段都能响应。
    const BATCH = 8;
    for (let i = 0; i < list.length; i += BATCH) {
        const batch = list.slice(i, i + BATCH);
        await Promise.all(batch.map(({ src, sw, sh }) => {
            const tw = Math.max(1, Math.round(sw * edge / Math.max(sw, sh)));
            const th = Math.max(1, Math.round(sh * edge / Math.max(sw, sh)));
            const key = edge + '|' + (src._qfsGradeKey || '') + '|' + sw + 'x' + sh + '|' + (src.src || '');
            return createImageBitmap(src, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'low' })
                .then((bmp) => {
                    let slot = _puzzleProxyCache.get(src);
                    if (!slot) { slot = new Map(); _puzzleProxyCache.set(src, slot); }
                    const rec = slot.get(edge);
                    if (rec) { if (rec.key === key) rec.bmp = bmp; }
                    else slot.set(edge, { el: null, bmp, key });
                    return 1;
                })
                .catch(() => null);
        }));
        if (i + BATCH < list.length) await new Promise((r) => setTimeout(r, 0));
    }
    return list.length;
}


function renderPuzzle(app, compare, noSelection) {
    const pk = (app.template && app.template.puzzle) || {};
    const layout = pk.layout || 'single';
    const n = puzzleSlotCountOf(layout, pk);
    // 代理边长只由槽位数决定（不受手势/画布尺寸影响），保证同一版式下缓存键稳定
    const proxyEdge = puzzleProxyEdgeOf(n);
    const srcs = (app.images && app.images.length) ? app.images : (app.image ? [app.image] : []);
    // 槽位配置:兼容数组/对象计数两种存储;逐格解析实际使用的照片
    const slotsRaw = pk.slots;
    const slots = (slotsRaw && (Array.isArray(slotsRaw) || typeof slotsRaw === 'object')) ? slotsRaw : {};
    const used = Array.from({ length: n }, (_, i) => {
        const sc = slots[i] || {};
        if (sc.imageIndex != null && srcs[sc.imageIndex]) return srcs[sc.imageIndex];
        if (sc.imagePath) return srcs.find(x => x.name === sc.imagePath) || null;
        return null;
    });
    const gap = Math.max(0, Math.round(((pk.gap == null ? 0 : pk.gap) / 100) * 1000));
    const S = 1000;
    let W = 1000, H = 1000;
    const sz = puzzleLayoutSize(layout, S, gap);
    W = sz[0]; H = sz[1];
    // 间距换算基准 = 版式「原生」短边(auto 时它恰好等于画布短边)。
    // 画布比例只负责把画布裁成所选比例,不应顺带改变间距的厚度 —— 否则同一档「间距」
    // 在 auto / 4:3 / 9:16 下渲染出的缝隙各不相同(实测 v3: 3.00→2.25px,h3: 3.00→7.02px)。
    const gapUnit = Math.min(W, H);
    if (pk.canvasRatio && pk.canvasRatio !== 'auto') {
        const wh = parseRatio(pk.canvasRatio);
        if (wh) {
            const R = wh[0] / wh[1];
            if (W / H !== R) H = Math.max(20, Math.round(W / R));
        }
    }
    const ctx = setupCanvas(app, W, H, { maxEdge: noSelection ? 0 : PUZZLE_PREVIEW_EDGE, noShrink: !!noSelection });

    const Wn = W || 1, Hn = H || 1;
    // 几何统一走 puzzleGeometry：格子矩形、底部字幕带让位、贴边内缩都在那里算一份，
    // 点选/拖拽用的是同一个函数，画面和点击区不会各算一套。
    const geo = puzzleGeometry(pk, Wn, Hn, gapUnit);
    const axes = geo.axes;
    const slots0 = geo.rects;
    const rawSlots = geo.raw; // 未内缩(已含字幕带让位),给模糊背景用
    const gapPx = geo.gapPx;
    const yScale = geo.yScale;
    const border = parseColor(pk.borderColor || 'ffffff', 100);
    const b = Math.max(1, Math.round(Wn * 0.003));
    const px = (x) => x * Wn, py = (y) => y * Hn, pw = (w) => w * Wn, ph = (h) => h * Hn;
    // 字号只按画布长边缩放，不再被字幕带高度反压：
    // 旧实现 capFs = min(长边/4000, 2*gap/28*0.9)，默认 gap=6 时上限只有 0.19，
    // 字号从 28 拖到 200 渲染出来一模一样。现在带高跟着字号走（见 puzzleCapBandFrac）。
    const capFs = Math.max(Wn, Hn) / 4000;

    // 年度照片墙 · 镂空样式（photo 孔内照片大图 / thumb 孔内照片小图 / clear 孔内透明）共用 2026 字形几何。
    // 孔内槽位在 flowRects 里带 'yh' 标记；照片按槽位铺满后，整体由字形矩形并集裁切。
    const fyStyle = layout === 'flow' ? flowYearStyle(pk) : '';
    const fyGeo = (fyStyle === 'photo' || fyStyle === 'thumb' || fyStyle === 'clear') ? flowYearGeometry(pk) : null;
    const fyRectsPx = fyGeo && fyGeo.rects.length
        ? fyGeo.rects.map((r) => [r[0] * Wn, r[1] * Hn, r[2] * Wn, r[3] * Hn]) : [];
    const isHoleTag = (tag) => typeof tag === 'string' && tag.indexOf('yh') === 0;
    const addFyPath = (c) => { for (const r of fyRectsPx) c.rect(r[0], r[1], r[2], r[3]); };

    if (pk.bgMode === 1 && used[0]) {
        drawDetailBlurBackground(ctx, used, rawSlots, Wn, Hn, proxyEdge);
    } else {
        ctx.fillStyle = rgba(border);
        ctx.fillRect(0, 0, Wn, Hn);
    }

    if (pk.bgMode === 1 && used[0]) {
        // 模糊照片底:不画细边框,照片直接贴在虚化背景上
    } else {
        // 白色背景:保持原有边框铺满(整格外扩 b)
        ctx.fillStyle = rgba(border);
        slots0.forEach(r => {
            if (isHoleTag(r[4])) return; // 孔内大图位不外扩白边：白边会从字形轮廓缝里露出来
            ctx.fillRect(px(r[0]) - b, py(r[1]) - b, pw(r[2]) + b * 2, ph(r[3]) + b * 2);
        });
    }

    const rectPx = slots0.map(r => {
        const q = [px(r[0]), py(r[1]), pw(r[2]), ph(r[3])];
        if (typeof r[4] === 'string' && r[4]) q.push(r[4]);
        return q;
    });

    // 间隙字幕:行内全宽通栏带;h 间隙按"行"计数(行数 = 横轴数 + 1,最后一条为底部字幕带),v 间隙按竖轴
    const gcs = pk.gapCaptions;
    // 带高由 puzzleGeometry 决定:两倍间距 / 用户设的字幕带高度 / 底部那条字幕自身需要的高度，取最大。
    // 字号不再被它反压，所以「字号 200」现在真的比「字号 28」大。
    const gth = geo.bandFrac * Hn;
    const hAxRow = axes.h || [], vAxRow = axes.v || [];
    const rowsN = hAxRow.length + 1;
    // 字幕左右各让出「格子外边距」那么多：左/右对齐时字不会贴死在画布边上，
    // 也和照片的左右留白对齐（原先左对齐 x≈2px，看起来像出了血）
    const capPadX = Math.max(2, gapPx * 2);
    const capBox = { x: capPadX, y: 0, w: Math.max(1, Wn - capPadX * 2), h: gth };

    // 选中格高亮(预览);导出(noSelection)时抑制,避免选中蓝边进入成品图
    const drawSlotSel = (x, y, w, h) => {
        if (noSelection) return;
        ctx.save();
        ctx.strokeStyle = 'rgba(30,144,255,0.95)';
        ctx.lineWidth = Math.max(2, Math.min(w, h) * 0.025);
        ctx.strokeRect(x - 1.5, y - 1.5, w + 3, h + 3);
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 5]);
        ctx.strokeRect(x - 1.5, y - 1.5, w + 3, h + 3);
        ctx.setLineDash([]);
        ctx.restore();
    };
    // 拖动中的快速路径：手指/鼠标在滑块上时，用户看的是「格子跟着动」，
    // 不是圆角和投影。每格省掉一次圆角路径 + 一次阴影合成，72 格就是 72 次。
    // 松手后 endGesture 会重画一帧全质量画面，所以不会留下"直角/没阴影"的观感。
    const fastDrag = !noSelection && app._gesture === true;
    // 照片墙的每一格都是照片：数字下面也一样，可单独缩放位移。
    rectPx.forEach((r, idx) => {
        const rx = r[0], ry = r[1], rw = r[2], rh = r[3];
        const sc = slots[idx] || {};
        const im = used[idx] || null;
        const holeSlot = isHoleTag(r[4]);
        // 孔内大图位：整张照片 cover 铺满该槽位，再被 2026 字形裁切（只露字形内的部分）。
        // 不加格子圆角/留缝：零缝隙由「槽位矩形状贴合 + 字形遮罩」保证；
        // 支持单格缩放/位移（sc.zoom/offsetX/offsetY），方便把照片主体挪进露出区域。
        if (holeSlot) {
            if ((fyStyle !== 'photo' && fyStyle !== 'thumb') || !fyRectsPx.length) return; // 旧文档残留标记不画裸矩形
            if (!im || !photoSrc(im)) {
                if (noSelection) return;
                ctx.fillStyle = 'rgba(224,224,224,1)';
                ctx.fillRect(rx, ry, rw, rh);
                if (app._activePuzzleSlot === idx) drawSlotSel(rx, ry, rw, rh);
                return;
            }
            const hZoom = sc.zoom != null ? sc.zoom : 100;
            const hOffX = clamp(sc.offsetX != null ? sc.offsetX : (pk.offsetX || 0), -100, 100);
            const hOffY = clamp(sc.offsetY != null ? sc.offsetY : (pk.offsetY || 0), -100, 100);
            const hSrc = noSelection ? photoSrc(im) : puzzleProxyOf(photoSrc(im), proxyEdge);
            const hFit = puzzleFit({ x: rx, y: ry, w: rw, h: rh }, srcPxW(hSrc), srcPxH(hSrc), 'cover', hZoom, hOffX, hOffY);
            ctx.save();
            ctx.beginPath();
            addFyPath(ctx);
            ctx.clip();
            ctx.beginPath();
            ctx.rect(rx, ry, rw, rh);
            ctx.clip();
            ctx.drawImage(hSrc, hFit.dx, hFit.dy, hFit.dw, hFit.dh);
            ctx.restore();
            if (app._activePuzzleSlot === idx) drawSlotSel(rx, ry, rw, rh);
            return;
        }
        if (!im || !photoSrc(im)) {
            // 导出(noSelection)不画灰块：以前灰块会原样进成品，只有打开文件才发现
            // 9 宫格多出几个色块。空格直接留底色（模糊底模式则露出虚化背景），
            // 版式缺角由导出前的确认提示说清，而不是画一块根本不存在的灰。
            if (noSelection) return;
            ctx.fillStyle = 'rgba(224,224,224,1)';
            ctx.fillRect(rx, ry, rw, rh);
            // 预览里给空格一个明确入口
            drawEmptyPuzzleSlot(ctx, rx + gapPx, ry + gapPx, Math.max(1, rw - gapPx * 2), Math.max(1, rh - gapPx * 2), idx + 1);
            // 空格也画选中框:点它往往是为了把照片放进这一格
            if (app._activePuzzleSlot === idx) drawSlotSel(rx + gapPx, ry + gapPx, Math.max(1, rw - gapPx * 2), Math.max(1, rh - gapPx * 2));
            return;
        }
        ctx.save();
        ctx.beginPath();
        const cx = rx + gapPx, cy = ry + gapPx, cw = Math.max(1, rw - gapPx * 2);
        // 字幕带厚度 = 外边距 = 2*gapPx,底部字幕带正好落进下外边距里,图片不必再让位。
        // (旧写法拿像素 r[1] 去比 0-1 归一化轴位,恒真 —— gap>0 时每一行都被削掉 gth。)
        const chh = Math.max(1, rh - gapPx * 2);
        // 格子圆角(用户可调,默认0%)
        const cornerVal = layout === 'collage'
            ? (pk.collageCorner == null ? 0 : pk.collageCorner)
            : (pk.cornerRadius == null ? 0 : pk.cornerRadius);
        const cornerPct = cornerVal / 100;
        // 拖动中圆角按 0 处理：省掉每格一条圆角路径，也省掉 Skia 建圆角 clip mask 的开销
        const cr = fastDrag ? 0 : Math.max(0, Math.min(cw, chh) * cornerPct);
        // 格子阴影(模糊模式下在clip之前画,只画投影不填色)
        if (pk.bgMode === 1 && !fastDrag) {
            ctx.save();
            ctx.shadowColor = 'rgba(0,0,0,0.65)';
            ctx.shadowBlur = Math.max(20, Math.min(cw, chh) * 0.1);
            ctx.shadowOffsetY = Math.max(8, Math.min(cw, chh) * 0.035);
            ctx.fillStyle = 'rgba(255,255,255,1)';
            if (typeof ctx.roundRect === 'function') ctx.roundRect(cx, cy, cw, chh, cr);
            else ctx.rect(cx, cy, cw, chh);
            ctx.fill();
            ctx.restore();
        }
        ctx.save();
        ctx.beginPath();
        // cr≈0（含拖动快速路径）时画矩形裁剪：Skia 的矩形 clip 比圆角 clip 便宜一个量级，
        // 而 cover 模式下图片必然溢出格子，clip 这一步省不掉。
        if (cr > 0.5 && typeof ctx.roundRect === 'function') ctx.roundRect(cx, cy, cw, chh, cr);
        else ctx.rect(cx, cy, cw, chh);
        ctx.clip();
        const fillMode = sc.fillMode || pk.slotFill || 'cover';
        const zoom = sc.zoom != null ? sc.zoom : (pk.zoom != null ? pk.zoom : 100);
        const offX = clamp(sc.offsetX != null ? sc.offsetX : (pk.offsetX || 0), -100, 100);
        const offY = clamp(sc.offsetY != null ? sc.offsetY : (pk.offsetY || 0), -100, 100);
        // 预览吃代理（边长按槽位数分档，见 puzzleProxyEdgeOf），导出吃原图：
        // 这是 66ms/帧 降到可用区间的主要一步。代理定太大反而更慢（1024 会冻 4 秒）。
        const imSrc = noSelection ? photoSrc(im) : puzzleProxyOf(photoSrc(im), proxyEdge);
        const fit = puzzleFit({ x: cx, y: cy, w: cw, h: chh }, srcPxW(imSrc), srcPxH(imSrc), fillMode, zoom, offX, offY);
        // 格子内图片旋转(0/90/180/270)
            const rot = ((sc.rotate || 0) % 4 + 4) % 4;
            if (rot === 0) {
                ctx.drawImage(imSrc, fit.dx, fit.dy, fit.dw, fit.dh);
            } else {
                ctx.save();
                ctx.translate(cx + cw / 2, cy + chh / 2);
                ctx.rotate(rot * Math.PI / 2);
                const rw = (rot % 2 === 1) ? chh : cw;
                const rh = (rot % 2 === 1) ? cw : chh;
                // 旋转后仍走同一套填充模式：cover 与旧 max 逻辑等价，stretch 拉满旋转后的框。
                const rfit = puzzleFit({ x: -rw / 2, y: -rh / 2, w: rw, h: rh }, srcPxW(imSrc), srcPxH(imSrc), fillMode, 100, 0, 0);
                ctx.drawImage(imSrc, rfit.dx, rfit.dy, rfit.dw, rfit.dh);
                ctx.restore();
            }
        ctx.restore();
        // 格子画面字幕:叠印在该格图片上,宽度随格子自适应(门牌号 S<i>);
        // vAlign 可选 bottom/middle/top，direction='vertical' 时竖排
        const scap = (pk.captions && pk.captions[idx]);
        if (scap && (scap.line1 || scap.line2)) drawPuzzleCaption(ctx, scap, { x: cx, y: cy, w: cw, h: chh }, scap.vAlign || 'bottom', capFs);
        // 选中格高亮(空格在分支里已画)
        if (app._activePuzzleSlot === idx) drawSlotSel(cx, cy, cw, chh);
        // 收掉本格开头那次 save。以前每格都漏一次：72 格一帧就多 71 层 save，
        // 调用方拿到的是带缩放的画布，随后画的选中框/参考线全被再缩一次。
        ctx.restore();
    });

    if (layout === 'collage') drawCollageBorder(ctx, pk, Wn, Hn);
    // 年度照片墙：实心/只描边照旧把渐变数字盖在照片上；镂空样式由孔内照片/透明接管。
    if (layout === 'flow') {
        if (fyStyle === 'photo' || fyStyle === 'thumb') {
            // 孔缘纸色细边：沿 2026 实际轮廓描一圈，盖住照片与墙体的交界（edge=0 不画）
            const edge = flowYearHoleEdgeOf(pk.flowYear);
            if (edge > 0 && fyRectsPx.length) {
                const segs = flowYearOutlineEdges(fyGeo);
                if (segs.length) {
                    ctx.save();
                    ctx.strokeStyle = rgba(border);
                    ctx.lineWidth = Math.max(0.5, edge * 2 * Math.min(Wn, Hn) / 1000);
                    ctx.lineCap = 'butt';
                    ctx.beginPath();
                    for (const s of segs) {
                        ctx.moveTo(s[0] * Wn, s[1] * Hn);
                        ctx.lineTo(s[2] * Wn, s[3] * Hn);
                    }
                    ctx.stroke();
                    ctx.restore();
                }
            }
        } else if (fyStyle === 'clear') {
            // 镂空·透明：把 2026 字形从成片里真正挖掉（alpha=0）。
            // PNG/WebP 导出保留透明孔；JPG 导出由导出管线垫白底（孔变白）。
            if (fyRectsPx.length) {
                ctx.save();
                ctx.beginPath();
                addFyPath(ctx);
                ctx.clip();
                ctx.clearRect(0, 0, Wn, Hn);
                ctx.restore();
            }
        } else {
            drawFlowYearGlyph(ctx, pk, Wn, Hn);
        }
    }

    if (gcs) {
        for (const key in gcs) {
            const cap = gcs[key];
            if (!cap || (!cap.line1 && !cap.line2)) continue;
            const m = /^([vh])(\d+)$/.exec(key);
            if (!m) continue;
            const dim = m[1], idx = parseInt(m[2], 10);
            if (dim === 'h') {
                if (idx >= rowsN) continue;
                let by;
                if (idx === rowsN - 1) by = Math.max(0, Hn - gth); // 底部字幕带
                else {
                    const pos = hAxRow[idx];
                    if (pos == null) continue;
                    // 行间字幕的带高按它自己那段字算，不能借用底部标题带的高度 ——
                    // 底部有一条 60px 的大标题时，行间那条小字也会被撑成 60px、压住上下两行图。
                    const g2 = Math.max(gapPx * 2, captionBlockHOf(cap, capFs) + Math.max(2, gapPx));
                    // 轴位跟着格子一起压缩，否则字幕带会飘到缝隙外面
                    by = Math.max(0, Math.min(Hn - g2, py(pos * yScale) - g2 / 2)); // 行间通栏带:以轴线居中
                    drawPuzzleCaption(ctx, cap, { x: capPadX, y: by, w: capBox.w, h: g2 }, 'middle', capFs);
                    continue;
                }
                drawPuzzleCaption(ctx, cap, { x: capPadX, y: by, w: capBox.w, h: gth }, 'middle', capFs);
            } else {
                const pos = vAxRow[idx];
                if (pos == null) continue;
                // 竖排仍只占一条缝的宽度（不跟着底部标题带一起变宽）
                drawVerticalPuzzleCaption(ctx, cap, px(pos), 0, yScale * Hn, Math.max(2, gapPx * 2), capFs);
            }
        }
    }

    // 拖拽互换:目标格高亮 + 被抓取图片预览 / 槽外浮空跟手
    const pick = app._puzzlePick;
    if (pick && photoSrc(pick)) {
        ctx.save();
        const pickSrc = noSelection ? photoSrc(pick) : puzzleProxyOf(photoSrc(pick), proxyEdge);
        const piw = srcPxW(pickSrc) || pick.iw, pih = srcPxH(pickSrc) || pick.ih;
        const targetRect = rectPx[pick.target] || null;
        if (pick.mode === 'target' && targetRect) {
            const r = targetRect;
            const cx = r[0] + gapPx, cy = r[1] + gapPx, cw = Math.max(1, r[2] - gapPx * 2), chh = Math.max(1, r[3] - gapPx * 2);
            const fit = puzzleFit({ x: cx, y: cy, w: cw, h: chh }, piw, pih, pk.slotFill || 'cover', 100, 0, 0);
            ctx.globalAlpha = 0.45;
            ctx.drawImage(pickSrc, fit.dx, fit.dy, fit.dw, fit.dh);
            ctx.globalAlpha = 0.9;
            ctx.strokeStyle = 'rgba(56,201,91,0.95)';
            ctx.lineWidth = Math.max(2, Math.min(cw, chh) * 0.03);
            ctx.strokeRect(cx - 2, cy - 2, cw + 4, chh + 4);
            ctx.strokeStyle = 'rgba(255,255,255,0.9)';
            ctx.lineWidth = 1;
            ctx.setLineDash([6, 6]);
            ctx.strokeRect(cx - 2, cy - 2, cw + 4, chh + 4);
            ctx.setLineDash([]);
        } else {
            const w0 = pick.w0 || 1, h0 = pick.h0 || 1;
            const fit = puzzleFit({ x: 0, y: 0, w: w0, h: h0 }, piw, pih, 'cover', 100, 0, 0);
            ctx.globalAlpha = 0.8;
            ctx.drawImage(pickSrc, pick.x - fit.dw / 2, pick.y - fit.dh / 2, fit.dw, fit.dh);
        }
        ctx.restore();
    }

    // 分隔线悬停/拖动高亮:只用于预览,导出(noSelection)不画进成品
    if (!noSelection && app._puzzleAxisHover) {
        const hax = app._puzzleAxisHover;
        const apos = (axes[hax.dim] || [])[hax.idx];
        if (apos != null) {
            // 线宽按屏幕 2px 折算:画布常被缩放到 20–60% 显示,固定逻辑像素的线会细到看不见
            let lw = 2;
            try {
                const rw = app.dom.canvas.getBoundingClientRect().width;
                if (rw > 0) lw = Math.max(1, 2 * Wn / rw);
            } catch (_) {}
            ctx.save();
            ctx.fillStyle = 'rgba(30,144,255,0.55)';
            if (hax.dim === 'v') ctx.fillRect(px(apos) - lw / 2, 0, lw, Hn);
            else ctx.fillRect(0, py(apos * yScale) - lw / 2, Wn, lw);
            ctx.restore();
        }
    }

    // 覆盖层：照片墙画完再叠，和单图边框的 AI 图层同一套格式。
    if (Array.isArray(pk.overlays) && pk.overlays.length && typeof window !== 'undefined' && window.AiLayers) {
        try {
            window.AiLayers.render(ctx, pk.overlays, Wn, Hn, null,
                (l) => !!(l && l.type && l.type !== 'photo'));
        } catch (e) {
            if (typeof console !== 'undefined' && console.warn) console.warn('[puzzle] overlay render failed', e);
        }
    }

    ctx.restore();

    // 用户元素（Logo / 文字转图片 / 贴纸 / 自由文字）与单图、相框管线同口径叠在成片上。
    // 拼图此前只画格子与内置字幕，用户加的 Logo 数据还在模板里，但预览和导出都看不到。
    // 元素叠层（与单图管线一样）用后备像素坐标，这里明确切回单位变换，
    // 不依赖上面每格 save/restore 的收尾是否完全——位置和尺寸都不能被再缩一次。
    const ocw = app.dom.canvas.width, och = app.dom.canvas.height;
    const textScl = (app.dom.canvas._logW > 1) ? ocw / app.dom.canvas._logW : 1;
    ctx.save();
    try {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        drawOrderedUserElements(ctx, app.template, ocw, och, {
            onlyFreeText: true, exif: false, cornerDecor: false, scl: textScl
        });
        drawDraftText(ctx, app.template, ocw, och, textScl);
    } finally {
        ctx.restore();
    }

    if (typeof window !== 'undefined') window.__lastPuzzleGeom = { Wn, Hn, gapPx, layout, axes, bandFrac: geo.bandFrac, yScale };
    app.applyZoomStyle();
}

// 重虚化照片底:多格照片按格子位置无缝铺满再强模糊
// 模糊照片底：整幅压暗 + 强模糊的底图，用户根本看不清细节，但它是「每帧重算」的
// 重灾区 —— 旧实现每帧拿 72 张原图重画到 1/4 中间画布，再新建一块 canvas 做 blur。
// 实测 72 格 / 1600×900 每帧 49.7ms（其中 30ms 在这层）。
// 两条改动：① 走拼图代理，不再读原图像素；② 结果按「版式 + 间距 + 图签名」缓存，
// 只有真的变了才重算。拖其它滑块时背景直接复用，不再每帧付一次模糊。
let _pzBlurTmp = null;
let _pzBlurCache = null; // { key, el }

function _pzBlurTmpOf(w, h) {
    let c = _pzBlurTmp;
    if (!c) { c = _pzBlurTmp = document.createElement('canvas'); }
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return c;
}

function drawDetailBlurBackground(ctx, used, rawSlots, Wn, Hn, proxyEdge) {
    const avail = used.filter(x => x && photoSrc(x));
    if (!avail.length) { ctx.fillStyle = '#eeeeee'; ctx.fillRect(0, 0, Wn, Hn); return; }
    // 1/4 输出尺寸足够：反正要被 blur 抹掉，没必要按原尺寸重采样
    const tw = Math.max(1, Math.round(Wn / 4));
    const th = Math.max(1, Math.round(Hn / 4));
    const key = tw + 'x' + th + '|' + avail.map(x => (x.name || '') + ':' + (photoSrc(x) && photoSrc(x)._qfsGradeKey || '')).join(',')
        + '|' + rawSlots.map(r => (r[0].toFixed(3) + ',' + r[1].toFixed(3) + ',' + r[2].toFixed(3) + ',' + r[3].toFixed(3))).join(';');
    if (_pzBlurCache && _pzBlurCache.key === key) {
        ctx.drawImage(_pzBlurCache.el, 0, 0, Wn, Hn);
        ctx.fillStyle = 'rgba(0,0,0,0.12)';
        ctx.fillRect(0, 0, Wn, Hn);
        return;
    }
    const tmp = _pzBlurTmpOf(tw, th);
    const tctx = tmp.getContext('2d');
    tctx.setTransform(1, 0, 0, 1, 0, 0);
    tctx.clearRect(0, 0, tw, th);
    // 按原始格子位置(无间隙)把每张照片 cover 填满对应格子
    rawSlots.forEach((r, i) => {
        const im = avail[i % avail.length];
        if (!im) return;
        const dx = r[0] * tw, dy = r[1] * th, dw = r[2] * tw, dh = r[3] * th;
        const imSrc2 = puzzleProxyOf(photoSrc(im), proxyEdge);
        const iw = srcPxW(imSrc2), ih = srcPxH(imSrc2);
        if (!iw || !ih) return;
        const scale = Math.max(dw / iw, dh / ih);
        const cw = iw * scale, ch = ih * scale;
        tctx.drawImage(imSrc2, dx + (dw - cw) / 2, dy + (dh - ch) / 2, cw, ch);
    });
    // 单独烘一块模糊结果，缓存起来；下次直接 drawImage，不再付 blur 的钱
    let out = _pzBlurCache && _pzBlurCache.el;
    if (!out) out = document.createElement('canvas');
    if (out.width !== Wn || out.height !== Hn) { out.width = Wn; out.height = Hn; }
    const octx = out.getContext('2d');
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, Wn, Hn);
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'low';
    // 模糊半径按画布长边比例,1800px 约 48px,600px 约 16px
    const blurPx = Math.max(8, Math.round(Math.min(Wn, Hn) / 36));
    octx.filter = 'blur(' + blurPx + 'px)';
    octx.drawImage(tmp, 0, 0, Wn, Hn);
    octx.filter = 'none';
    _pzBlurCache = { key, el: out };
    ctx.drawImage(out, 0, 0, Wn, Hn);
    // 微微压暗,避免背景照片与格内图片争抢视觉焦点
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(0, 0, Wn, Hn);
}

window.__renderPuzzle = renderPuzzle;
window.__puzzleProxyOf = puzzleProxyOf;
window.__puzzleProxyEdgeOf = puzzleProxyEdgeOf;
window.__render = renderToCanvas;
// 供 app.js 的「拖动叠加层」复用,保证拖拽中的画法与整帧渲染像素一致
window.getElementBitmap = getElementBitmap;
window.drawTextLine = drawTextLine;
// 文字几何:命中框/选中框/面板要用同一份度量(见 textLineMetrics 注释)
window.textLineMetrics = textLineMetrics;
window.textLineDir = textLineDir;
window.PUZZLE_LAYOUT_TYPES = PUZZLE_LAYOUT_TYPES;
window.PUZZLE_LAYOUT_AXES = PUZZLE_LAYOUT_AXES;
window.__buildPuzzleSlots = buildPuzzleSlots;
window.__buildFlowRects = buildFlowRects;
window.__flowYearGlyphRects = flowYearGlyphRects;
window.__flowYearGeometry = flowYearGeometry;
window.__flowYearStyle = flowYearStyle;
window.__flowYearHoleTarget = flowYearHoleTarget;
window.__flowYearThumbTarget = flowYearThumbTarget;
window.__flowYearThumbCountOf = flowYearThumbCountOf;
window.__flowYearThumbSlots = flowYearThumbSlots;
window.__flowYearOutlineEdges = flowYearOutlineEdges;
window.__flowFreeRectsOf = flowFreeRectsOf;
window.__flowColsOf = flowColsOf;
window.__flowStemLength = flowStemLength;
window.__collageRects = collageRectsOf;
window.__collageTemplateList = collageTemplateList;
window.__puzzleGeometry = puzzleGeometry;
window.__puzzleCapBandFrac = puzzleCapBandFrac;
window.__clampPuzzleAxes = clampPuzzleAxes;
window.__puzzleFit = puzzleFit;
// 拼图代理预热（见 prewarmPuzzleProxies 的注释）：进拼图页前先跑一遍，
// 把 72 个代理升级成 ImageBitmap，首帧才不会因为「每个 canvas 源首次都要
// 拍快照」而同步冻住 1 秒多。
window.__prewarmPuzzleProxies = prewarmPuzzleProxies;
// photoSrc 显式导出：engine-styles.js 的相框/卡片管线（44 个预设）靠 window.photoSrc
// 取「调色过就取烘焙画布、否则取原图」。以前能用是因为经典脚本的顶层函数会自动挂到
// window —— 但哪天把 engine.js 包进 IIFE 或改成 ES module，这行就会静默失效：
// 相框样式的调色全部消失，且没有任何报错。显式导出把这个隐式依赖钉死。
window.photoSrc = photoSrc;
