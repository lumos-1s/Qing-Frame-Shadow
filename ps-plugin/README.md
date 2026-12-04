# 清框影 · Photoshop 加边框插件 PoC

目标：验证「把桌面端的边框作为 Photoshop 面板插件」是否可行。当前只是**概念验证**，不是可分发产品；本版只做加边框，不含拼图。

## 结论（技术）

- **CEP 路线可行**：CEP 面板是 Chromium WebView，完整支持 Canvas2D（`drawImage` / `fillText` / `getImageData`），我们现有的 `engine.js` / `engine-styles.js` 和 91 款预设可以原样跑。
- **UXP 路线短期不可行**：Adobe 官方文档写明 UXP 的 `HTMLCanvasElement` 只支持基本形状，没有 `drawImage`/文字/像素读取，也没有 WebGL；要做出同样效果得把每款预设重写成 Photoshop 原生图层，工作量是月级。

## 目录

```text
ps-plugin/
├─ CSXS/manifest.xml         CEP 12 扩展清单（必须放在 CSXS 目录，未签名）
├─ index.html                面板 UI
├─ css/panel.css
├─ js/main.js                面板侧：导出图层 → 渲染 → 写回
├─ js/border-params.js       边框参数面板：边距/缩放/圆角/填充/描边/阴影/样式参数
├─ jsx/host.jsx              ExtendScript：Photoshop 侧读写图层
├─ js/                       从 mobile/www/js 复制的引擎与预设（同源）
├─ lib/CSInterface.js        Adobe CEP 12 官方库
├─ lib/Vulcan.js
├─ icon.png
└─ tools/test-poc.js         用 Electron 模拟宿主跑通整条链路
```

## 流程

1. `qfGetDocKey`：先拿一个轻量 key（文档尺寸/路径/历史步数）。文档没改动就直接复用已解码的源图，连 PS 侧的复制/合成/存盘都省掉；改过图才走 `qfGetLayerPng` 重新导出。
2. `qfGetLayerPng`：优先用 `doc.saveAs(asCopy=true)` 直接存 JPEG 副本（JPEG 自己会合成可见图层），失败才回退 `duplicate + flatten`；导出到唯一临时文件，面板用 `file://` 直接加载，不读 69MB 的 base64。
3. 用桌面同一份 `window.__render` 渲染选中风格，输出高质量 JPEG（体积比 PNG 小一个量级）。
4. Node `fs.writeFile` 写临时 JPEG，`qfPlacePng` 在 Photoshop 里置入/贴回当前文档，随后删除临时结果文件并刷新缓存 key。

输出是**一张扁平化的新图层**，不是可逐层编辑的相框元素。

## 界面与性能

- **按能力显隐控件**：与桌面端共用 `StyleCaps` 实测能力表——风格不读的边距/缩放/圆角/模糊/签名/头像/参数文案等整组收起，不摆无效滑块。逐行审计后，能力表登记的控制项已全部覆盖：品牌显示/大小、参数颜色、署名内容、苹果信息卡（字体/6 个显示开关/字号/Logo/配色）、联名水印（竖线/渐变/对齐/字体/字号/字距/字重/Logo/边距/配色）、液态玻璃条大小与日期，都收在「风格专属」组里按风格显隐；只剩两条纯提示文案（无控件）不生成 UI。倍率类字段按引擎口径存（如 150% 存成 1.5）。
- **风格列表为纯文字按钮**：去掉缩略图墙，91 款预设以两列纯文字按钮列出，启动不用跑 91 次引擎、不再占用 localStorage 缓存；顶部「最近使用」记住最近 5 款，一键切回。
- **风格搜索**：可按名字过滤（如「拍立得」「背景模糊」），按钮列表里直接定位。
- **预览高度可切换 / 参数分组折叠**：预览有小图/大图两档，边框、文字、相机、输出、设置、日志各组折叠状态与预览高度一起记在 `qfs_ui_v1`，下次打开保持上次布局。顶部文档条实时显示尺寸、色域、位深和源图是否命中缓存。
- **快捷键**：Enter 套用、Esc 取消、`/` 聚焦搜索、Ctrl/Cmd+R 重新读取文档。
- **色彩全部交给 PS 原生（预览不再失真）**：Canvas 工作色域固定 sRGB，预览只写「预览为 sRGB」提示，不再把像素转成 Adobe RGB/P3 后让浏览器按 sRGB 显示。输出 JPEG 先由 PS `assignProfile(sRGB)` 标记，必要时 `convertProfile` 到所选成品色域并嵌入 ICC；放回图层时再按文档 profile 转换。下拉框现在只决定**成品文件色域**，放回图层永远跟随文档。默认 sRGB，只有勾选「成品文件跟随文档色彩配置」才覆盖。
- **画布策略全部在面板侧完成**：`按预设调整画布`（默认，PS 端 `doc.resizeCanvas` 改文档尺寸，无白边/无裁切）、`适配原文档`（面板侧等比缩小，文档尺寸不变但可能留白）、`铺满原文档`（面板侧按 cover 缩放并裁切到文档尺寸）。PS 端一律只做 1:1 置入，彻底不再调用 `layer.resize()`，大图不会再触发「暂存盘已满」。新增「在文档副本上套用」：勾一次先复制文档，原文档尺寸和图层完全不动，之后自动取消勾选避免一直新建标签。
- **文档/图层身份校验**：导出时记下 `docId + 文档 key + 活动图层 id`，写回前逐项校验；渲染期间切换了文档、改了图、原图层被删，都会中止写回并提示，绝不会把边框贴到别的文档/图层上。
- **插件专用组 + XMP 标记**：边框图层放进 `清框影边框（插件）` 组，组 ID 和被隐藏原图层 ID 写进文档 XMP。重复套用只替换这个组；组里混入用户图层就停止删除。保存过的文档重启 PS 后仍能「显示原图层」并恢复原图，不再局限本次会话。
- **重复套用替换旧图层**：图层名带预设名和时间，写回前先移除插件旧组，不再一直往上叠；`suspendHistory` 把调画布/置入/隐藏原图层合成一次历史，Ctrl+Z 一步撤销。参数通过全局变量传给历史脚本，避免中文字符串序列化导致 `EvalScript error`；若仍报错，面板自动退回 `qfPlacePngDirect` 直接写回（无撤销分组，但功能不受影响）。
- **源图导出原生代理**：打开面板时 PS 用 `duplicate + resizeImage` 导出 1600px 代理给预览，套用时才导出全尺寸；非 sRGB 文档在 PS 侧转成 sRGB，Canvas 工作色域始终一致。预览不再解码 5905px 全图，首屏明显更快。源图缓存 key 增加 `doc.id / saved / 色域 / 模式 / 位深`，更不容易漏失效。
- **大图写盘用 Blob**：成品用 `canvas.toBlob()` 编码，直接以二进制写临时 JPEG，不再生成几十 MB 的 base64 字符串，也不再在面板侧手拼 ICC APP2 段；写回失败会保留临时文件并记录路径便于重试。
- **进度与取消**：处理中状态栏有转动指示，主按钮变成「取消当前操作」，可在异步边界中止写回（已开始同步渲染时无法中断）。
- **PS 自检可视化**：输出面板底部有状态灯和「运行自检」按钮，调用 `qfSelfTest()` 确认 `resizeCanvas / place / suspendHistory / JPEGSaveOptions / UnitValue / DialogModes / replaceContents / xmpMetadata / convertProfile` 等 API 是否可用；启动时自动跑一次，结果也写进日志。
- **缓存存储更省**：按预设记忆改存「与预设默认值的差异」而不是整份模板，老版本 `v1` 快照会在启动时清掉。
- **重新读取文档**：源图缓存靠历史步数判断，达到历史上限后同名操作可能不失效；点「重新读取文档」可强制清缓存重新导出。
- **套用不再双渲染**：套用时先全尺寸渲染一次，预览直接从成品等比缩小，不再为预览额外跑一遍引擎；液态玻璃预览的折射按 `displayMax` 降采样，全尺寸仍用满预算。预览和成品共用同一张源图与同一套逻辑排版，只差后备分辨率，视觉口径一致。
- **预览吸顶**：往下翻参数时预览始终留在面板顶部，边调边看，不用滚回去对照。
- **实时预览节流**：拖滑块时最多约 11 帧/秒，后备像素压到 700px；松手后最后一次改动也会渲染。预览和成品共用同一张源图与同一套逻辑排版，只差后备分辨率，视觉口径一致。预览下方显示当前风格名和预览尺寸。
- **套用即用当前编辑值**：`套用边框` 不再重新克隆预设，你调过的边距/模糊/签名/手改相机参数会原样进入成品；自动 EXIF 只填空，不覆盖手改值。
- **按预设记忆参数**：每款预设调过的边距/缩放/圆角/模糊/文字/签名/手改 EXIF 等参数，按「预设名 + 风格」各自只存与默认值的差异（`qfs_preset_edits_v2`），切走再切回仍是那套值；「重置参数」只清当前这一款，不影响其它预设。上次选的风格和个性签名也会记住。
- **源图缓存**：文档没改动时重复套用不再从 PS 重新导出；编辑过的文档（历史记录变化）自动失效。
- **重复套用走智能对象替换**：同预设、同成品尺寸再次套用时，直接 `replaceContents` 更新插件组里的智能对象内容，保留用户移动过的位置、蒙版和效果；尺寸变了或不是智能对象才删组重建。
- **设置导入导出 / 恢复默认**：输出面板下方「设置与备份」可导出带版本号的 JSON（含输出设置、各预设编辑差异、签名、头像、收藏），导入时校验并合并；「恢复所有默认设置」一键清空插件自己的 localStorage。输出设置（色域、画布策略、智能对象、隐藏原图层、跟随文档）会自动持久化。
- **批量导出成品文件**：可一次性把「所有打开的文档」按当前模板渲染并导出 JPEG，存到原图旁边（文件名加 `_清框影`）；不置入图层、不改原文档，逐张显示进度，文档之间可取消，结束后回到最初激活的文档。
- **阶段计时与超时**：套用日志按「读取源图 / 渲染 / 编码与写盘 / 色彩转换 / 写回」打点，方便定位大图慢在哪；`evalScript` 超过 30 秒未回调会提示 PS 无响应，不会让面板一直转圈。
- **状态与日志**：底部常驻「重置参数 / 套用边框」和状态栏；运行日志收进折叠面板，出错时自动展开。
- **头像**：选完缩到 256px 再存本地，避免大图塞爆 localStorage 配额。

## 本地验证（无 Photoshop）

```bash
npm run test:ps:poc
```

用 Electron 加载面板，注入 `window.qfMockHost` 代替 Photoshop，验证：引擎/预设加载、边框渲染、PNG 写回成功。

## 在 Photoshop 里试用（开发模式）

一条命令自动安装（复制扩展 + 打开未签名调试模式）：

```bash
# 在项目根目录执行（不是 ps-plugin 目录）
npm run ps:poc:install

# Photoshop 不在 C 盘默认位置时，指定安装目录：
npm run ps:poc:install -- --ps "D:\PS2026\Adobe Photoshop 2026"
```

脚本会找 `C:\Program Files\Adobe\Adobe Photoshop *`，把扩展拷到它的
`Required\CEP\extensions\com.qingframe.ps.bridge.poc\`，并写入
`HKCU\Software\Adobe\CSXS.12\PlayerDebugMode=1`。写 Program Files 可能需要管理员权限；
装完**重启 Photoshop**，菜单 `窗口 → 扩展功能 → 清框影桥接`。
选风格 → 在参数面板调边距/缩放/圆角/填充/描边/阴影 → 点「套用边框 → 新图层」。

参数按风格能力显隐：相框风格由 `engine-styles.js` 独立绘制，只读取边距/照片缩放/照片圆角/样式私有参数，填充/描边/阴影分组会对它隐藏；这几组只对「无相框风格」的预设生效。

如果脚本找不到 PS 或权限不足，手动做同样两件事即可：
1. 把整个 `ps-plugin` 目录拷到 `<PS 安装目录>\Required\CEP\extensions\com.qingframe.ps.bridge.poc\`
2. 注册表 `HKEY_CURRENT_USER\Software\Adobe\CSXS.12` → `PlayerDebugMode` = `1`（字符串）

## 打包 ZXP

```bash
npm run ps:poc:fetch-signer   # 首次：下载 Adobe ZXPSignCmd（不入库）
npm run ps:poc:package        # 生成 build/qingframe-ps-poc.zxp 并验证签名
```

默认用自签名证书（仅开发测试，不能上架）。正式分发时提供：

```bash
$env:QF_ZXP_CERT='C:\path\to\cert.p12'
$env:QF_ZXP_PASS='证书密码'
npm run ps:poc:package
```

安装 ZXP 用 Adobe 的 `ExManCmd.exe /install <zxp>`。CEP 属于遗留平台；长期方案应评估 UXP 原生图层重写。

## 已知限制

- 未签名、不可直接上架 Adobe Exchange。
- 取的是**整份文档的可见合成**（尺寸即文档画布），不是选中图层的外框。
- 输出色域按文档配置自动选择（Adobe RGB / Display P3 / sRGB），也允许手动覆盖；结果会嵌入对应 ICC。
- 本版不含拼图。
- 没有把我们的「调色 / RAW / EXIF」链路接进来，只验证加边框。
