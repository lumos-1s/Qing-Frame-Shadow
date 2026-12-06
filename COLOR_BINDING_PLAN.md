# 图层级配色绑定 · 实施方案

> 目标：把现在的「主题色板 = 一次性写进 `grade.samples` 的死数据」升级成「主色/配色位 → 绑定图层 → 改一次全链路同步」的活系统。
> 基线：2026-12-06，手机版 v0.1.7（源码已到 v0.1.32 时代）。
> 参照：`D:\RE\baseapk\REPORT.md` §3/§5 与 `ui_feature_lines.txt` 中配色相关文案（静态逆向，非运行时验证）。
> 适用范围：手机端优先，桌面端复用同一数据模型。

---

## 0. 为什么做

竞品的原始文案写得很直白：

- 「切换选中色后，所有绑定该配置的图层将同步更新」
- 「跟随上级配色的选中项切换，并维护同长度的自定义色板映射，适合主色与文字色配对」
- 「生成低饱和、轻柔的颜色组，适合背景、装饰和弱强调」
- 「生成同色系的浅色、深色和常用对比色，适合大多数模板」

我们已有的 `palette.js` 只会生成样本写进 `grade.samples`。改一次色板，图层不会跟着变；用户想让边框、底色、文字一起换色，只能逐个手改。这是「调色工具」和「模板系统」的分水岭。

**不做的事**：不接账号、不接云模板、不做 Pro 门禁、不做社区。这些是竞品的商业模式，不是我们的。

---

## 1. 现状盘点（改动前必须知道的事实）

| 项 | 位置 | 现状 |
|---|---|---|
| 色板生成 | `mobile/www/js/palette.js` | `QfsPalette.makePalette(base, scheme, range)` 输出 `{hue,sat,light,range,dh,ds,dl,dv}[]`，纯计算 |
| 色板 UI | `mobile/www/js/grade-mix.js` | 第三个 tab，主色 HSL 三滑杆 + 四方案 chip + 预览圆点 + 应用按钮 |
| 应用动作 | `grade-mix.js` 的 `pa.addEventListener` | `onPatch({ samples: list })` → `A.setGrade(..., {global:true})` |
| 样本消费 | `app-mix.js` / `QfsMix` | `samples` 用于点颜色取色与混色，不驱动图层 |
| 图层颜色 | `engine.js` 的 `applyFill/applyStroke` | 读 `layer.fillConfig.fillHex` / `layer.strokeConfig.strokeColorHex`，经 `parseColor(hex, opacity)` 缓存 |
| 图层结构 | `template.layerList[]` | 每层有 `fillConfig`（含 `fillHex`、`fillType`、渐变 stops）、`strokeConfig`、`shadowGlowConfig` |
| 文字颜色 | `template.decorConfig.textLines[]` / 图层内文字 | 文本色散落多处，未统一 |
| 预设存储 | `presets-bundle.js` / `qfm_styles` | JSON 模板快照，改色后整份保存 |

**关键约束**：`parseColor` 有 `PARSE_COLOR_CACHE`（按 `hex\0opacity` 缓存）。任何动态改色必须让缓存失效，否则界面不刷新——这和我们刚修的 `lowKey` 缓存问题是同一类陷阱。

---

## 2. 数据模型

### 2.1 配色方案对象（新增，存 `state.colorSchemes`）

```js
{
  id: 'cs_<timestamp>',
  name: '暖调胶片',
  createdAt: 1733520000000,
  // 配色位：主色 / 辅色 / 文字色 / 强调色
  slots: [
    { role: 'primary',   hue: 28,  sat: 0.62, light: 0.48 },
    { role: 'secondary', hue: 208, sat: 0.44, light: 0.62 },
    { role: 'text',      hue: 28,  sat: 0.18, light: 0.16 },
    { role: 'accent',    hue: 8,   sat: 0.78, light: 0.55 }
  ],
  // 关联模式：跟随主色切换时，自动重算其余色位
  linked: true,
  scheme: 'analog',        // tones | analog | complement | contrast
  range: 30
}
```

### 2.2 图层绑定字段（加在 `layer` 上，向后兼容）

```js
layer.colorBind = {
  fill: 'primary',        // 绑定到 primary 色位；null = 不绑定，用手填的 fillHex
  stroke: null,
  shadow: null,
  // 该色位在色板里的偏移（同色深浅时用），0 = 本色
  fillStep: 0,
  // 绑定时的原色快照，用于「解除绑定」还原
  original: { fillHex: '#aabbcc', strokeColorHex: '#ffffff' }
};
```

`textLines[]` 里同样加 `colorBind`（或统一叫 `colorRole`），字段语义一致。

### 2.3 模板级引用

```js
template.colorSchemeId = 'cs_xxx';   // 当前套用的配色方案
template.colorSchemeSnapshot = {...} // 可选：导出自包含快照，防止方案被删后模板变瞎
```

### 2.4 持久化

- 方案库：`localStorage['qfm_color_schemes']`（原生端走 `Store.set` 自动镜像到 Preferences），上限 20 条。
- 删除方案时：检查有无模板引用；有引用则提示「N 个模板正在使用，删除后它们会保留当前颜色但失去同步」。

---

## 3. 核心机制

### 3.1 单层解析 `resolveLayerColor(layer, scheme, channel)`

```
输入：layer.colorBind.fill = 'primary', fillStep = 1
  → slot = scheme.slots.find(s => s.role === 'primary')
  → hslCss / HSL→HEX 转换，按 fillStep 做明度偏移
  → 返回 '#RRGGBB'

优先级：
  1. colorBind 存在且 scheme 存在 → 返回绑定色
  2. 否则 → 用原字段 fillHex / strokeColorHex（老模板零改动继续工作）
```

新增纯函数模块 `mobile/www/js/color-binding.js`（无 DOM、无 App 依赖，可单测）：
- `hslToHex(h, s, l)`
- `resolveColor(bind, scheme, channel)`
- `applyScheme(template, scheme)` → 就地改写 `template.layerList[]` 与 `decorConfig.textLines[]` 的**显示色**
- `unbindAll(template)` → 从 `original` 还原，清空 `colorBind`

**重要**：`applyScheme` 不改用户手填的字段，只改一个派生层。这样方案删了、解绑了，颜色都能回到原样。建议把派生色写到 `layer._boundFillHex`（下划线前缀，导出时忽略），渲染时优先读它。

### 3.2 渲染接入

`engine.js` 的三个取色点统一改成读派生色：

```js
const fillHex = layer._boundFillHex || fill.fillHex;
const strokeHex = layer._boundStrokeHex || stroke.strokeColorHex;
```

并在 `color-binding.js` 里提供 `invalidateColorCache()`：批量 `PARSE_COLOR_CACHE.clear()`（或给 key 加 scheme 版本号），否则改色不生效。

### 3.3 色板 UI 升级（grade-mix.js 第四个 tab 或独立面板）

- 主色 HSL 三滑杆（复用现有 `palHue/palSat/palLight`）
- 四个色位卡片：主色 / 辅色 / 文字色 / 强调色，每个可「取色自照片」或「手动改」
- 关联模式开关：开 → 改主色时其余色位按 `scheme` 规则重算；关 → 各色位独立
- 图层绑定面板：列出当前模板所有图层，每层显示「填充：主色 ✓ / 描边：未绑定」的下拉
- 「一键绑定同类」：把所有图层的填充按颜色相似度自动归到最近的色位（方便老模板迁移）
- 「应用到模板」/「解除全部绑定」两个明确动作

### 3.4 同步触发链

```
用户改主色滑杆
  → QfsPalette.makePalette 重算 slots
  → applyScheme(template, newScheme) 更新所有 _bound*Hex
  → invalidateColorCache()
  → renderPreview(true) + 同步侧栏/缩略图
  → scheduleDraft() 落盘
```

与主色板的 `grade.samples` 联动：可选地把 slots 的前 N 个同步进 `samples`，让点颜色取样也跟着变（这一步放阶段 3，避免一次改太多）。

---

## 4. 分阶段施工

### 阶段 1 · 地基（可独立验收）

1. 新建 `color-binding.js`：HSL↔HEX、`resolveColor`、`applyScheme`、`unbindAll`、`invalidateColorCache`
2. `engine.js` 三处取色点改读派生色
3. 单测 `tools/test-color-binding.js`：纯函数级，不依赖 Electron
4. **验收**：给一个带 3 层的模板绑定配色，改主色，3 层颜色全变；解绑后回到原色

### 阶段 2 · 方案库与 UI

1. `state.colorSchemes` + 本地持久化（`qfm_color_schemes`）
2. 我的页/设计室加「配色方案」入口：列表、新建、复制、改名、删除
3. `grade-mix.js` 色板 tab 升级为四色位编辑
4. 图层绑定下拉与「一键绑定同类」
5. **验收**：存两个方案，切换后所有绑定图层跟着变；重启 App 方案仍在

### 阶段 3 · 深度联动

1. slots → `grade.samples` 同步（点颜色取样跟随主色）
2. 农历/天气/节气材质占位（先做数据结构，不做素材）
3. 蒙版通道：亮度 / 透明两种模式（竞品有，我们缺）
4. **验收**：改主色后，`samples` 和图层、点颜色三处一致

### 阶段 4 · 桌面端对齐

1. 同一 `color-binding.js` 同步到 `src/renderer/js/`（走 `sync-mobile-engine.js` 机制）
2. 桌面编辑面板加相同入口
3. **验收**：`npm run mobile:check` 与桌面视觉回归通过

---

## 5. 风险与对策

| 风险 | 说明 | 对策 |
|---|---|---|
| 缓存失效遗漏 | `parseColor` 缓存 + `_grade.lowKey` 双重缓存，改色后画面不刷新 | 统一走 `invalidateColorCache()`；回归用例加像素采样断言（参考 `test-mobile-grade-switch.js`） |
| 老模板兼容性 | 已有 91 预设 / 用户风格无 `colorBind` | 全部字段可选，缺省走原路径；不做批量迁移，只用「一键绑定同类」按需迁移 |
| 导出与预览不一致 | 派生色只在预览层，导出读到原字段 | `applyScheme` 写入**模板真实字段**而非临时派生，或导出前调用 `materializeScheme()`；二选一，阶段 1 定死 |
| 方案删除后模板变瞎 | 模板引用了已删方案 | 保存时写 `colorSchemeSnapshot`，删除时提示引用数 |
| 配色 alg 主观 | HSL 规则生成未必好看 | 四方案 + 四色位手动微调，不强加审美；提供「还原推荐值」 |

---

## 6. 明确不做

- 账号 / 云同步 / 社区模板 —— 竞品的商业模式，不是我们的
- 按图层单独收费 / Pro 门禁 —— 我们的差异化就是没有门禁
- Live Photo —— WebView 能力边界，另立专题
- 全量复刻竞品的材质库（农历/天气/节气）—— 阶段 3 只留数据结构

---

## 7. 验收总表（完工标准）

- [ ] 改主色 → 所有绑定图层的填充/描边/文字同步变化
- [ ] 解绑 → 颜色精确回到绑定前的原值
- [ ] 方案保存/切换/删除 → 重启后行为一致
- [ ] 老模板零改动继续正常渲染
- [ ] 导出图与预览颜色一致（像素级比对）
- [ ] 全套移动测试 + 桌面视觉回归通过
- [ ] `npm run mobile:check` 双端引擎一致

---

## 8. 时间盒建议

| 阶段 | 范围 | 建议节奏 |
|---|---|---|
| 1 | 纯函数 + 引擎接入 + 单测 | 一次专注 session，先拿下地基 |
| 2 | 存储 + UI + 绑定面板 | 最大块，可拆两次 |
| 3 | 联动与材质占位 | 视阶段 2 反馈调整 |
| 4 | 桌面对齐 | 最后做，避免双端来回改 |

**下一步**：从阶段 1 开始，先写 `color-binding.js` 和 `test-color-binding.js`。地基稳了，UI 怎么摆都是次要的。
