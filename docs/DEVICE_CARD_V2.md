# 机型卡片与上下拼图 · 重设计方案 v2

> 目标版本：v0.1.34 起
> 范围：桌面端「机型」页签、机型卡片、上下拼、机型库、拼图 v2，以及后续移动端 / PS 插件同步
> 结论：现在的问题不是「几个 JSON 坐标没调好」，而是**机型卡片还没有一套自己的数据模型和渲染管线**。继续在现有 JSON 上手调，会一直出现「屏幕对不上、底部一大片空、上下拼裁掉半张照片、预览和导出不一样」。这份方案把机型卡片升级成一套可测量、可声明、可换版式、可跨端的卡片系统。

---

## 0. 一句话方案

**屏幕洞就是照片槽，版式由内容算出来，预览/导出/移动端/PS 共用同一个渲染器。**

- 机型素材只描述「机身长什么样、屏幕四角在哪」，不再手写照片坐标。
- 照片槽、文字槽、背景槽都由 manifest 声明，不再靠「最后两个 text 是参数行」这种约定。
- 经典、上下拼、双图是同一台机器的不同 **variant**，不是三份互不相干的 JSON。
- 内置机型只隐藏、不删除；自建机型存用户目录，可导入/导出，不往安装目录写。
- 上下拼的下半张默认完整显示同一张照片，不再用 1.0×0.533 的横条去裁竖图；可以选「下半张换一张」。

---

## 1. 现状诊断：为什么现在一定会出问题

### 1.1 屏幕槽是手填的，不是从素材算的

机型 JSON 里的 `photo` 图层坐标是肉眼估的，和素材里真正的屏幕区域不是同一个来源。按当前素材和图层换算：

| 机型 | JSON 里的照片槽（画布坐标） | 素材屏幕实际位置换算到画布 | 结果 |
|---|---|---|---|
| Canon EOS R50 | `x=.2105 w=.4329` | `x≈.2111 w≈.4318` | 基本对齐（这张是从 alpha 洞反推的） |
| SONY A6400 | `x=.1380 w=.4258` | `x≈.118 w≈.569` | 照片比屏幕窄约 25%，右侧露黑边 |
| FUJIFILM X-E4 | `x=.2085 w=.4323` | `x≈.208 w≈.491` | 照片比屏幕窄约 12%，右侧露黑边 |
| SONY A7S II | `x=.2197 w=.3197` | `x≈.213 w≈.397` | 照片比屏幕窄约 19%，右侧露黑边 |

这不是调参问题：**照片槽和屏幕洞是两份数据，迟早会漂移**。今天手调对齐了，明天换一张机身图、换一个画布比例、导出到 4000px，又会偏。

### 1.2 版式没有「内容高度」概念

现在所有经典机型都固定 `canvasRatio: "2:3"`，机身图固定放在画布纵向 40% 的位置，参数行和日期行固定在 62%–69%：

- SONY A6400：机身底边约 56%，最后一行字约 65%，**下面 35% 是空的**。
- Canon EOS R50：机身底边约 60%，最后一行字约 69%，**下面 31% 是空的**。
- FUJIFILM X-E4：机身底边约 56%，最后一行字约 65%，**下面 35% 是空的**。

竖图看起来像「上半张卡片 + 下半张白纸」。正确做法是先算内容总高度，再整体做光学居中；或者按机身宽高比自动选 4:5 / 3:4，而不是所有机器都套 2:3。

### 1.3 上下拼只是把同一张照片塞进两个比例不对的框

当前 `sony-a6400-stack.json`：

- 上区 45%：模糊背景 + 机身 + 屏幕照片；
- 下区 53.3%：`x=0, w=1.0` 的整幅照片；
- 在 4:5 画布上，下区实际是一个 **3:2 的横条**。如果原图是 2:3 竖图，下区只能看到照片中间约 44% 的高度，上下都裁掉。
- 下区没有标题、没有参数、没有纸张边距，和上区不像同一张卡片。
- `stack` 里的 `split / gap / deviceW / photoW / radius` **没有任何代码读取**，只是看起来像配置。

所以「上下拼」现在不是版式，是「两个碰巧叠在一起的图层」。

### 1.4 预览和导出不是同一条渲染路径

- 主画布 `engine.js` 会遍历所有 `photo` 图层，逐个画照片（`photoIdxs` 循环）。
- 预览合成 `app-ai-layers.js` 的 `renderToCanvas()` 仍然只画**一个** `drawPhoto()`。

结果：同一份多照片槽模板，主画布和预览/缩略图可能长得不一样。上下拼正好是多照片槽，所以这个问题会直接暴露。

### 1.5 机型库把「内置」当成「可删文件」

- `delete-device` 对内置机型先 `unlink` 安装目录里的 JSON/PNG，删失败才退化成隐藏。
- 开发环境下目录可写，所以点一次删除，内置机型就真的从仓库里消失了；`nikon-z6iii` 现在就是被删掉的状态。
- 「转内置」会往 `src/renderer/assets/devices` 写文件；打包后这在 asar 里是只读的，必然失败。
- 这不是用户想要的「从列表移除」，而是数据丢失。

### 1.6 机型与拼图/预设的状态会打架

`mergePreset()` 会保留用户正在编辑的 `puzzle`。如果用户当前在拼图页签，点「机型」套用卡片：

- 模板换成了机型，但 `puzzle.enabled` 还在；
- 画面继续走拼图渲染，看起来像「点了没反应」；
- 机型面板却显示已套用。

这和之前「年度照片墙不进拼图」是同一类入口问题。

### 1.7 其它会直接踩到的逻辑洞

| 问题 | 现在的行为 | 后果 |
|---|---|---|
| EXIF 是假的 | 模板写死 `f/4.5 · 1/160 s · ISO 100`、`2026.12 · 杭州` | 任何照片都显示同一组参数 |
| EXIF 更新时机 | 只在「套用机型」时改最后两个 text | 切换照片后参数不更新 |
| 参数行约定 | 认为最后两个 text 一定是参数/日期 | 模板多一行落款就改错字 |
| 日期行 | 直接用 EXIF 年月覆盖整行 | `2026.12 · 杭州` 会丢掉城市 |
| 取景只认主槽 | `app._photoSlot` 永远指向第一个非背景槽 | 上下拼的下半张不能单独调 |
| 拖动条件 | `_maxOx/_maxOy > 0.5` 才允许拖 | 照片刚好铺满时拖不动 |
| 空筛选 | `all.length > 0` 就隐藏空状态 | 搜不到任何机型时一片空白，没有提示 |
| 版式按钮 | 只在 apply 时同步 | 刷新列表后「经典/上下拼」按钮状态可能还是旧的 |
| 自建机型 | 固定 `2:3`，没有 brand/model/aliases | 不能归类、不能推荐、不能做上下拼 |
| 素材抠底 | 四边连通 + 容差 14（**已升级**：自适应去白边 + 羽化，见 6.2） | 旧版白色机身边缘可能留白边；新版已消除 |
| 屏幕选区 | 三个点取 bbox | 不能处理旋转/透视，屏幕略斜就会露边 |
| 保存素材 | 直接传整张 PNG 的 base64 | 大图会卡 IPC、占内存 |
| 安装目录 | 读 `src/renderer/assets/devices` | 打包后只读，自建/转内置路径不可用 |
| 跨端 | 机型只在桌面 `src/renderer/assets` | 手机端/PS 插件没有同一套机型 |
| 测试 | 没有 `test:device` | 以上问题没有任何回归网 |
| 代码状态 | `app-device-panel.js` 还未入库 | 清工作区/换机器后功能直接消失 |

---

## 2. 新方案总览

```
┌─────────────────────────────────────────────────────────────┐
│ 1. 素材层：机身 PNG/SVG + screenQuad（屏幕四角）              │
│    - 屏幕洞由 screenQuad 定义，素材有没有 alpha 洞都可以       │
│    - 内置素材只读，自建素材放 userData/devices                │
└──────────────────────────┬──────────────────────────────────┘
                           │
┌──────────────────────────▼──────────────────────────────────┐
│ 2. 描述层：manifest（品牌/型号/别名/配色/变体/槽位/文字绑定）  │
│    - classic / stack / pair 是 variant，不是三份 JSON         │
│    - 文字用 token 绑定 EXIF，不再写死                          │
└──────────────────────────┬──────────────────────────────────┘
                           │
┌──────────────────────────▼──────────────────────────────────┐
│ 3. 编译层：compileDevice(manifest, variant) → layers + geometry│
│    - 先算内容高度，再排标题/机身/参数/日期                     │
│    - 屏幕照片槽 = screenQuad 映射到画布                        │
│    - 上下拼下区按照片比例 contain，不再固定横条                │
└──────────────────────────┬──────────────────────────────────┘
                           │
┌──────────────────────────▼──────────────────────────────────┐
│ 4. 渲染层：renderDevice() 唯一入口                             │
│    - 主画布 / 预览 / 缩略图 / 导出 / 手机 / PS 共用            │
│    - 多照片槽、逐槽取景、文字绑定、屏幕内阴影/反光             │
└──────────────────────────┬──────────────────────────────────┘
                           │
┌──────────────────────────▼──────────────────────────────────┐
│ 5. 交互层：左栏机型 / 添加向导 / 取景 / 变体 / 管理            │
│    - 卡片预览直接用当前照片渲染，不再显示“空心机身”            │
│    - 套用机型自动退出拼图；变体切换保留用户元素和取景           │
└─────────────────────────────────────────────────────────────┘
```

---

## 3. 数据模型

### 3.1 目录

```
shared/devices/
  index.json                     # 可选：内置机型索引/排序
  sony/
    a6400/
      manifest.json
      back-black.png             # 机身图（建议 3000px 长边，或 SVG）
      thumb.webp                 # 列表缩略图（400px）
  canon/
    eos-r50/
      manifest.json
      back-white.png
      thumb.webp
  fuji/
    xe4/
      manifest.json
      back-silver.png
      thumb.webp
```

用户自建：

```
%APPDATA%/qingframe-web/devices/
  u<id>/
    manifest.json
    back.png
    thumb.webp
  _hidden.json                   # 被隐藏的内置机型 id
```

**原则：**

- 内置目录只读，永远不删、不写；删除 = 写 `_hidden.json`。
- 自建目录可写；导入/导出用 `.qfdevice`（zip：manifest + png + thumb）。
- 模板里的 `src` 只允许 `device://<id>/back.png` 或 `qflocal://...`，不写绝对路径。

### 3.2 manifest 示例

```json
{
  "schema": "qf.device/2",
  "id": "sony-a6400",
  "name": "SONY A6400",
  "brand": "SONY",
  "model": "A6400",
  "aliases": ["ILCE-6400", "A6400", "ILCE6400"],
  "colors": [
    {
      "id": "black",
      "label": "黑",
      "asset": "back-black.png",
      "screen": [[0.076, 0.304], [0.708, 0.304], [0.708, 0.945], [0.076, 0.945]]
    }
  ],
  "canvas": {
    "classic": { "ratio": "4:5", "background": "#F7F4EC", "margin": 0.07 },
    "stack":   { "ratio": "4:5", "background": "#F7F4EC", "margin": 0.05 }
  },
  "text": {
    "title":  { "bind": "model",        "fallback": "SONY A6400", "size": 0.036, "weight": 600, "tracking": 0.18 },
    "spec":   { "bind": "exif.spec",    "fallback": "",          "size": 0.022, "weight": 500 },
    "date":   { "bind": "exif.date",    "fallback": "",          "size": 0.018, "weight": 400 },
    "place":  { "bind": "manual.place", "fallback": "",          "size": 0.018, "weight": 400 }
  },
  "variants": {
    "classic": {
      "deviceWidth": 0.82,
      "show": ["title", "rule", "screen", "spec", "date"]
    },
    "stack": {
      "topRatio": 0.46,
      "gap": 0.025,
      "deviceWidth": 0.72,
      "show": ["title", "rule", "screen", "spec"],
      "print": { "fit": "contain", "paper": 0.012, "shadow": true },
      "caption": ["date", "place"]
    }
  }
}
```

关键点：

- `screen` 是**素材坐标**下的四边形，不是画布坐标；渲染时再映射到机身图层。
- `text` 只描述绑定和样式，具体位置由布局算法算；如果某个模板要特殊排版，可以写 `layout` 覆盖。
- `variants` 只写差异，不重复整份图层。
- `print.fit = "contain"` 表示下区完整显示照片；如果用户想要铺满，可以在 UI 里改成 `cover`。

### 3.3 运行时编译

```js
// app-device-lib.js
function compileDevice(manifest, variantName, photo) {
    const variant = manifest.variants[variantName];
    const ratio = manifest.canvas[variantName].ratio;
    const layout = solveLayout(manifest, variant, ratio);
    const layers = [];

    layers.push({ type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: manifest.canvas[variantName].background });
    if (variant.backdrop) layers.push(backdropLayer(...));

    layers.push(textLayer('title', layout.title));
    layers.push(lineLayer(layout.rule));
    layers.push({
        type: 'photo',
        slot: 'screen',
        bind: 'current',
        role: 'screen',
        ...layout.screen,          // 由 screenQuad 映射得到
        fit: 'cover',
        radius: layout.screenRadius
    });
    layers.push({
        type: 'image',
        src: `device://${manifest.id}/${manifest.colors[0].asset}`,
        ...layout.device,
        mask: { type: 'quad', points: layout.screenQuad }   // 机身图按屏幕洞挖空
    });
    layers.push({ type: 'rect', ...layout.screenBezel, fill: '#000', fillOpacity: 0.06 });
    layers.push(textLayer('spec', layout.spec));
    layers.push(textLayer('date', layout.date));

    if (variantName === 'stack') {
        layers.push(printLayer(layout.print, photo));
        layers.push(textLayer('caption', layout.caption));
    }
    return { templateName: manifest.name, templateTag: '机型', canvasRatio: ratio, layers, device: { id: manifest.id, variant: variantName } };
}
```

> 兼容：现有 `layers` 模板仍然可以直接喂给引擎；`compileDevice` 只是新增一条更干净的路径。旧模板迁移时包成 `variants.classic.layers`。

### 3.4 v1 → v2 迁移

一次性脚本 `tools/migrate-devices.js`：

1. 读旧 `*.json` + 同名 PNG。
2. 如果 PNG 有 alpha 洞，取最大内部透明矩形；否则用旧 `photo` 图层反推一个初始 `screenQuad`。
3. 旧 `layers` 原样放进 `variants.classic.layers`，保证打开旧模板长得一样。
4. `*-stack.json` 的 `layers` 放进 `variants.stack.layers`，并把 `variant: "stack"` 从列表条目里去掉。
5. 补 `schema/id/brand/model/aliases`；缺的字段留空，不阻塞加载。
6. 迁移只在用户目录生成 v2；内置 v1 保留一个版本，下一版再移除。

**验收：** 迁移前后同一张照片的 classic 渲染 SSIM ≥ 0.99；stack 允许变化（因为要修下区裁切），但必须在发布说明里写清楚。

---

## 4. 几何与布局

### 4.1 屏幕洞：唯一真源

```js
// 素材坐标（0..1）→ 画布坐标
function mapQuad(quad, deviceRect) {
    return quad.map(([qx, qy]) => [
        deviceRect.x + qx * deviceRect.w,
        deviceRect.y + qy * deviceRect.h
    ]);
}
```

渲染顺序（推荐）：

1. 画背景/纸张；
2. 画机身图，但按 `screenQuad` 用 even-odd 规则挖空屏幕；
3. 画屏幕照片，裁剪到 `screenQuad`，`cover`；
4. 画屏幕内阴影/反光（可选）；
5. 画文字和前景。

这样：

- 素材有没有 alpha 洞都一样；
- 照片槽和屏幕洞永远不会漂移；
- 自建机型和内置机型走同一条路径；
- 以后要做「屏幕微微倾斜」只需要改 `screenQuad`，不用改照片坐标。

**v1 限制：** 只支持轴对齐或轻微旋转的四边形。真正透视（比如机身斜拍）需要 WebGL/三角网格，放到 v2.1；添加向导里如果四角角度超过 2°，提示「建议用正面图」。

### 4.2 经典版式：先算内容，再居中

输入：画布比例、机身宽高比、标题/参数/日期高度、边距。

```js
function solveClassicLayout(manifest, ratio) {
    const margin = 0.07;
    const titleH = 0.055;
    const ruleGap = 0.018;
    const metaH = 0.075;
    const deviceAspect = manifest.assetW / manifest.assetH;
    const canvasAspect = ratio; // W/H
    let deviceW = 0.82;
    let deviceH = deviceW * (1 / deviceAspect) / canvasAspect; // 画布高度分数
    let contentH = titleH + ruleGap + deviceH + ruleGap + metaH;
    // 内容超过可用高度：缩机身，不缩字
    if (contentH > 1 - margin * 2) {
        const k = (1 - margin * 2 - titleH - ruleGap * 2 - metaH) / deviceH;
        deviceW *= k;
        deviceH *= k;
        contentH = titleH + ruleGap + deviceH + ruleGap + metaH;
    }
    const top = (1 - contentH) / 2;
    const deviceY = top + titleH + ruleGap;
    return {
        title: { x: 0.5, y: top, w: 0.86, h: titleH, align: 'center' },
        rule:  { x: 0.5, y: top + titleH, w: 0.52 },
        device:{ x: (1 - deviceW) / 2, y: deviceY, w: deviceW, h: deviceH },
        spec:  { x: 0.5, y: deviceY + deviceH + ruleGap, w: 0.86, h: metaH * 0.5 },
        date:  { x: 0.5, y: deviceY + deviceH + ruleGap + metaH * 0.5, w: 0.7, h: metaH * 0.5 }
    };
}
```

效果：

- 无论机身是宽（SONY）还是方（Canon），内容整体在画布里上下居中；
- 底部不会再有 30% 白纸；
- 字不随机身缩小，保持可读；
- 机身边距、标题到机身、机身到参数三档间距固定，系列感一致。

**推荐画布：** 经典默认 `4:5`。如果用户要发 2:3 平台，再提供 `2:3` 选项；布局算法不变，只换比例。

### 4.3 上下拼：上卡片 + 下作品

推荐默认 `4:5`，结构：

```
┌──────────────────────────────┐  ← 画布 4:5
│  SONY A6400                  │  上区 46%
│  ─────────                   │
│      ┌──────────────┐        │
│      │  机身 + 屏幕  │        │
│      └──────────────┘        │
│  f/2.8 · 1/250 · ISO 400     │
│                              │
│  ┌────────────────────────┐  │  ← 间隙 2.5%
│  │                        │  │  下区 49%
│  │      完整照片           │  │  纸张边距 1.2%
│  │      contain            │  │  阴影
│  └────────────────────────┘  │
│  2026.12.10 · 杭州            │  字幕 3%
└──────────────────────────────┘
```

**几何规则：**

- 上区：标题 + 细线 + 机身 + 参数，整体在上区内垂直居中；机身宽度 `0.72W`。
- 文案分两簇：**品牌 / 型号是抬头，压在机身上方**；镜头 / 曝光 / 日期是落款，贴在机身下方。勾选文案行只增删行、两块各自收紧，抬头不会掉到机身下面去。
- 下区：打印区 `x=0.08W, w=0.84W, y=0.50H, h=0.42H`。
- 照片按比例 `contain` 进打印区：
  - 竖图 `2:3`：打印区高度用满，宽度 = `h * 2/3`，左右留白；
  - 横图 `3:2`：打印区宽度用满，高度 = `w * 2/3`，上下留白；
  - 方图：居中。
- 打印区后面可以铺一层同一张照片的模糊+降亮版本（可选），避免留白太死；默认用纸色。
- 字幕：日期 + 地点，字号 `0.018W`，离底边 `0.02H`。
- 如果用户选「下半张换一张」：`print.bind = "imageIndex"`，上半张仍然用当前照片；两张照片共用同一套调色。

**三个变体，不要更多：**

| 变体 | 上区 | 下区 | 用途 |
|---|---|---|---|
| `classic` | 机身 + 屏幕 + 参数 | 无 | 单张机型卡 |
| `stack` | 小卡片 | 同一张照片的完整打印 | 作品展示/社交平台 |
| `pair` | 照片 A | 照片 B | 真正的上下双图拼贴 |

> 现在 `sony-a6400-stack.json` 的 `stack` 配置会被删除，改由 `variants.stack` 驱动；`split/gap/photoW` 这类「看起来能配、实际不读」的字段不再保留。

### 4.4 拼图 v2：独立的上下双图

如果用户说的是拼图页签里的「2 张上下」，也一起修：

- 默认画布 `4:5`，不再默认 `1:2` 长条；需要长图时在画布比例里选 `1:2`。
- 两个槽位独立：`imageIndex / fillMode / zoom / offsetX / offsetY` 各自存，不再共用第一张。
- 中缝可拖 25%–75%，双击回 50%。
- 支持「交换上下」「用同一张」「从照片库点选填入」。
- 空槽显示「+ 添加照片」，不再画一个灰块。
- 每个槽位独立字幕；底部通栏字幕仍然保留。
- 导出与预览共用 `puzzleGeometry()`，不另算一套。

---

## 5. 渲染

### 5.1 单一入口

新增 `renderDevice(ctx, W, H, compiled, photo, opts)`：

```js
function renderDevice(ctx, W, H, compiled, photo, opts) {
    const exif = resolveExif(photo, compiled.manualExif);
    for (const layer of compiled.layers) {
        if (layer.type === 'photo') {
            const src = resolvePhoto(layer, photo, compiled);
            drawPhotoSlot(ctx, W, H, layer, src, opts);
        } else if (layer.type === 'text') {
            const text = bindText(layer, exif);
            if (text) drawText(ctx, { ...layer, text }, W, H);
        } else if (layer.type === 'image') {
            drawImageWithMask(ctx, layer, W, H, opts);
        } else {
            drawLayer(ctx, layer, W, H);
        }
    }
}
```

主画布、`renderToCanvas()`、缩略图、导出、手机端都调它。**删除「预览只画一个 photo」的分支。**

### 5.2 多照片槽

- `photo` 图层新增 `slot`（`screen` / `print` / `backdrop`）和 `role`。
- `findPhotoIndex()` 只用于「主槽」的命中/蒙版/取景；渲染用 `findPhotoIndexes()` 遍历全部。
- 每个槽独立保存 `zoom / offsetX / offsetY`；切换变体时按 `slot` 复制状态。
- 拖动时根据鼠标命中的槽位设置 `app._photoSlot`，不再永远指向第一个。
- 背景槽 `role: "backdrop"` 不参与主槽命中，但参与渲染。

### 5.3 文字绑定

| token | 来源 | 示例 |
|---|---|---|
| `{brand}` | EXIF make / manifest.brand | SONY |
| `{model}` | EXIF model / manifest.model | A6400 |
| `{focal}` | EXIF focal | 35mm |
| `{aperture}` | EXIF aperture | f/2.8 |
| `{shutter}` | EXIF shutter | 1/250 s |
| `{iso}` | EXIF iso | ISO 400 |
| `{date}` | EXIF dateTime | 2026.12.10 |
| `{place}` | 手动地点 / 空 | 杭州 |
| `{custom}` | 用户输入 | 我的第一台相机 |

规则：

- 缺字段就跳过，不留 `undefined` / `—`。
- 整行都为空时**隐藏该层**，不占位。
- `manualExif` 优先于自动值；用户点「恢复自动」清空覆盖。
- 切换照片时只重算绑定文字，不重建整个模板、不压撤销栈。
- 日期和地点分开绑定，不再互相覆盖。

### 5.4 预览 / 导出 / 缩略图

- 预览：长边 1200–1600px，用同一份 compiled layers。
- 导出：长边 4000–6000px，槽位坐标仍用 0..1，不重新手算。
- 缩略图：列表卡片用 400px 渲染结果（当前照片或内置示例图），不是原始机身 PNG。
- 导出后校验：把导出图缩到预览尺寸，与预览做 SSIM，阈值 ≥ 0.995；槽位边界偏差 ≤ 1px。

**素材分辨率：**

- 机身 PNG 建议长边 ≥ 3000px，或直接 SVG；
- 当前 SONY A6400 素材只有 1156×608，导出 4000px 会放大 3.5 倍，机身文字会糊。短期在导出时用 `imageSmoothingQuality = 'high'`，长期换高分辨率素材/SVG。
- 屏幕照片按槽位像素采样，不额外放大原图。

---

## 6. 交互

### 6.1 左栏「机型」

```
[搜索品牌或型号        ]
[全部 12] [SONY 4] [CANON 3] [FUJIFILM 2] [我的 3]
┌────────────┐ ┌────────────┐
│  卡片预览   │ │  卡片预览   │   2 列，3:4 缩略图
│ SONY A6400 │ │ CANON R50  │
│  ● 黑      │ │  ○ 白      │
└────────────┘ └────────────┘
选中后展开：
[经典] [上下拼] [双图]      ← 三个变体缩略图
画布 [4:5]  背景 [纸色]
[应用] [编辑] [隐藏]
```

- 卡片预览：用当前照片渲染；没有照片时用内置示例图，不再显示「空心机身」。
- 推荐：EXIF 型号匹配时打「推荐」角标，但不自动套用。
- 筛选：全部 / 最近 / 我的 / 推荐；品牌 chip 显示数量；搜索支持别名（ILCE-6400）。
- 空状态：当前筛选没有结果时显示「没有匹配的机型，试试清空搜索」，不是一片空白。
- 应用：`pushUndo()` → 退出拼图页签 → 套用 → 设置 `template.device = { id, variant }` → 保存 → 高亮。
- 刷新后恢复高亮：从 `template.device.id` 读，不依赖内存变量。

### 6.2 添加机型

四步向导：

1. **选图**：PNG/JPG/WebP；超过 4000px 先缩到 3000px 再传 IPC。
2. **点屏幕四角**：四个点，不是三个；支持拖动、放大镜、撤销、重置。四角不水平时提示「建议用正面图」。
3. **抠底预览**：显示透明棋盘格；提供「容差」滑块和「保留/擦除」画笔；白色机身不会被整块吃掉。
   - 抠底核心在 `tools/matting-core.js`（浏览器与 Node 验证脚本共用同一份实现）。算法：四边连通 flood fill 定背景 → 自适应 erode 切掉边缘白边过渡带（2px 起，顽固黑机身自动加到 3–4px）→ 羽化恢复软边缘；背景区 alpha 强制归 0 以免屏幕槽坐标漂移。状态栏会显示实际去白边像素数。
   - 已有 6 张内置机型素材用同一套算法做过事后修复（`tools/fix-device-edge.js`，原图备份在 `.tmp/edge-backup/`）；新抠的素材从源头即无白边，不必再事后修。
4. **命名/归类**：名称、品牌、型号、别名、配色、画布比例；右侧实时预览当前照片 + 示例照片。

保存：

- 写入 `%APPDATA%/qingframe-web/devices/u<id>/`；
- 生成 `thumb.webp`；
- manifest 里不写绝对路径；
- 可选「导出 .qfdevice」分享。

### 6.3 照片取景

- 在屏幕内拖动 = 移动照片取景；
- 滚轮 = 缩放；
- 双击 = 复位；
- 拖动时显示 1px 屏幕高亮和九宫格，松手淡出；
- 侧栏滑块保留，用于精调；
- 上下拼 / 左右拼两侧的照片可分别旋转（每次 90°，顺/逆时针各一个按钮）：角度存在该 photo 层的
  `photoRot`，只转槽位里的照片，槽位与机身不动；`rotate` 仍是槽位整体旋转（左右拼倒置机身用）。
  换版式 / 增减文案行重编译时两侧角度按槽位顺序带走；经典版只有一张图，不显示这组按钮。
- 上下拼时，先点选上/下槽，再拖动；
- `Esc` 取消本次拖动，`Ctrl+Z` 撤销。

**关键修复：** 不再用 `_maxOx > 0.5` 判断能否拖；按 `(dw - w)/2` 是否大于 0 判断，并且拖动换算用当前槽的实际像素，不用上一次渲染残留。

### 6.4 管理

- 内置：`隐藏`（写 `_hidden.json`），`恢复`（清空/移除单个 id）；**永不 unlink**。
- 自建：`删除`（删用户目录）、`重命名`、`复制`、`导出`。
- 「转内置」改为「导出为内置包」：生成 `.qfdevice` 或复制到 `shared/devices` 的 PR 目录，不再运行时写安装目录。
- 删除当前已套用的机型：提示「先从当前模板移除再删」，或自动回退到默认模板，避免留下坏路径。

---

## 7. 质量与测试

### 7.1 新增测试

| 脚本 | 覆盖 |
|---|---|
| `test:device` | manifest schema、screenQuad 越界、槽位映射、布局求解、文字绑定、变体切换、隐藏/恢复、用户目录读写、路径解析 |
| `test:devicevis` | 4 个内置 × 3 种照片比例（3:2 / 2:3 / 1:1）× 2 变体；预览 vs 导出 SSIM；屏幕四边无露底；上下拼下区完整显示 |
| `test:puzzlev2` | 两个槽独立、换图、交换、拖中缝、画布 4:5、字幕、导出 |
| `test:devicepack` | 打包后 asar 只读：内置可读、自建可写、隐藏可恢复 |

### 7.2 必须锁住的断言

1. `screenQuad` 映射后的槽位与机身图层屏幕洞误差 ≤ 1px（4000px 导出）。
2. 任何照片比例下，屏幕槽四边不出现背景色（照片 cover 填满）。
3. 经典版式上下留白差 ≤ 2% 画布高度。
4. 上下拼下区完整显示照片：`contain` 后照片面积 ≥ 打印区 90%，不裁切主体。
5. 预览 vs 导出 SSIM ≥ 0.995。
6. 切换照片后，型号/参数/日期在 100ms 内更新。
7. 缺 EXIF 时参数行隐藏，不显示 `undefined` / 空 `·`。
8. 套用机型后 `puzzle.enabled` 为 false，画布显示机型。
9. 内置删除后文件仍在，重启后可恢复。
10. 打包后自建机型可保存、重启可见。

### 7.3 视觉基线

- 每个内置机型生成 `tests/visual/device/<id>-<variant>-<ratio>.png`。
- 基线只存缩小版（长边 800px），避免仓库膨胀。
- 允许 0.5% 像素容差，文字/屏幕边缘单独跑结构断言。

---

## 8. 实施计划

| 阶段 | 内容 | 产出 | 预估 |
|---|---|---|---|
| P0 | 现状快照、测试骨架、迁移脚本 | `test:device` 空跑、v1→v2 迁移 | 0.5 天 |
| P1 | manifest + compiler + 屏幕洞 | `app-device-lib.js`、4 个内置 v2、classic 正确版式 | 2 天 |
| P2 | 统一渲染 + 多槽 + 文字绑定 | `renderDevice()`、预览/导出同源、EXIF 实时 | 2 天 |
| P3 | 上下拼 + 拼图 v2 | `stack` / `pair`、下区 contain、v2 独立槽 | 1.5 天 |
| P4 | 左栏 v2 + 取景 + 变体 | 卡片预览、筛选、应用退拼图、逐槽拖动 | 1.5 天 |
| P5 | 添加向导 + 导入导出 + 隐藏恢复 | 四角选区、抠底预览、`.qfdevice` | 2 天 |
| P6 | 移动端/PS 同步 + 回归 | 同步脚本、goldens、打包验证 | 1.5 天 |

**总计约 11 天。** 如果只先修桌面端和 4 个内置机型，P0–P4 约 7.5 天可以先发一版。

**建议的提交切分：**

1. `feat(device): v2 manifest + compiler + screen quad`
2. `fix(device): classic layout optical centering + real screen slot`
3. `feat(device): multi-slot render + exif binding`
4. `feat(device): stack variant + puzzle v2`
5. `feat(device): panel v2 + focus + variant persistence`
6. `feat(device): wizard + import/export + hide/restore`
7. `test(device): unit + visual + packaged`
8. `chore(device): mobile/ps sync`

### 8.1 如果只想先止血（1–2 天）

完整 v2 需要改数据模型和渲染管线；如果近期就要发版，可以先做一版低风险止血，不引入新 schema：

1. 从 git 恢复被误删的 `nikon-z6iii`；内置机型删除改成只写 `_hidden.json`，不再 `unlink`。
2. 用测量脚本重算 4 个内置机型的 `screenQuad`，把 `photo` 槽改成从屏幕洞映射；先解决黑边。
3. 经典版式改成「标题 + 机身 + 参数」整体垂直居中，先把底部 30% 空白收掉。
4. 上下拼下区从 `w=1.0` 横条改成按照片比例 `contain` 的打印区；先解决竖图被裁掉一半。
5. `_applyExifToCard` 改成按 `bind` 或稳定 key 找文字层，并在 `selectImage` 后刷新；先解决假参数。
6. `applyDevice` 里补 `switchTab('canvas')` / 关拼图；先解决「点了没反应」。
7. 把 `app-device-panel.js` 入库，补 `test:device` 的最小回归（屏幕槽、套用退拼图、删除不删文件）。

这 7 条不需要改 manifest，也不会动 92 个预设的渲染路径；做完再上 v2 的 compiler 和向导。

---

## 9. 验收清单

发布前必须全部通过：

- [ ] 4 个内置机型在 3:2 / 2:3 / 1:1 照片下，屏幕四边无黑边/白边。
- [ ] 经典版式上下留白差 ≤ 2%，不再出现 30% 空白底部。
- [ ] 上下拼竖图/横图/方图都能完整显示下区照片，不裁掉主体。
- [ ] 切换照片后型号/参数/日期自动更新；缺字段隐藏。
- [ ] 预览与 4000px 导出 SSIM ≥ 0.995。
- [ ] 套用机型自动退出拼图，撤销可回。
- [ ] 内置机型删除只隐藏，重启后可恢复；自建机型保存/重启可见。
- [ ] 打包后（asar 只读）内置可读、自建可写。
- [ ] 拼图 v2 两个槽独立换图/交换/拖中缝。
- [ ] `npm run check` 全过；新增 `test:device` / `test:devicevis` / `test:puzzlev2` 全过。
- [ ] `mobile:sync` / `mobile:check` / `plugin:sync` 全过（如果本期同步移动端/PS）。

---

## 10. 需要你拍板的 4 件事

1. **经典卡片默认比例**：推荐 `4:5`（更像作品卡，底部不空）；还是保持 `2:3`？
2. **上下拼下半张**：推荐「默认同一张照片，可切换另一张」；还是只做同一张？
3. **内置机型删除**：推荐只隐藏 + 恢复，永不删文件；确认可以接受？
4. **跨端节奏**：推荐桌面端先发，移动端/PS 下一期同步；还是这期必须三端一起？

---

## 附：这次不改的东西

- 不改调色、裁切、蒙版、Logo/贴纸/文字的用户数据模型。
- 不改 92 个预设的既有渲染路径；机型是独立模板类型。
- 不复制第三方 GPL 代码、profile 或 LUT；机型版式和数据结构为原创实现。
- 不引入自动屏幕识别作为唯一入口：识别只做「预填」，最终以用户四角/内置测量为准。
