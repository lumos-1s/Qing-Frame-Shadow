# 清框影 · Photoshop 加边框面板

把「清框影」的 91 款边框预设和与桌面端同一份的机型卡片库（70+ 台）搬进 Photoshop：选风格/机型 → 调参数 → 一键套用成新图层。免费、离线、照片不上传。

![面板](assets/panel.png)

> **安装**：下载 Release 里的 `qingframe-ps-v*.zip`，解压后双击 `install.bat`，重启 Photoshop，从「窗口 → 扩展功能 → 清框影桥接」打开。装进当前用户目录，**不需要管理员权限**。详见下文「安装（给用户）」。

## 技术路线

- **CEP 路线可行**：CEP 面板是 Chromium WebView，完整支持 Canvas2D（`drawImage` / `fillText` / `getImageData`），我们现有的 `engine.js` / `engine-styles.js` 和 91 款预设可以原样跑。
- **UXP 路线短期不可行**：Adobe 官方文档写明 UXP 的 `HTMLCanvasElement` 只支持基本形状，没有 `drawImage`/文字/像素读取，也没有 WebGL；要做出同样效果得把每款预设重写成 Photoshop 原生图层，工作量是月级。
- 因此当前以**未签名 CEP 扩展**分发：用安装脚本打开用户级 `PlayerDebugMode`，绕开 Adobe Exchange 的签名门槛。

## 目录

```text
ps-plugin/
├─ CSXS/manifest.xml         CEP 12 扩展清单（必须放在 CSXS 目录，未签名）
├─ index.html                面板 UI
├─ css/panel.css
├─ js/main.js                面板侧：导出图层 → 渲染 → 写回
├─ js/border-params.js       边框参数面板：边距/缩放/圆角/填充/描边/阴影/样式参数
├─ js/device-panel.js       机型页：选机型/版式/文案行/纸色/背景模糊/取景
├─ devices/                  机型 WebP 机身图与 thumbs/ 缩略图（构建生成）
├─ jsx/host.jsx              ExtendScript：Photoshop 侧读写图层
├─ js/                       引擎、预设与机型数据（与桌面端 src/renderer/js 同源同步；
│                            device-bundle.js 由 npm run plugin:devices 生成）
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
- **机型卡片页签**：与「风格」并列，内置与桌面/手机端同一份素材和版式的机型库：经典 2:3、上下拼 4:5（支持上下居中 / 左机右文）、左右拼 4:3。支持品牌筛选与搜索、文案行（品牌/型号/镜头/参数/日期）开关、背景模糊与强度、纸色（画布底纸，与背景模糊二选一）、取景缩放/偏移、两侧照片旋转、按 EXIF 自动识别机型；PS 插件只做单张照片加机型卡片，不做拼图。机型页与风格页共用实时模板但互不污染：切回风格页恢复进入机型页前的模板，再切回机型页保留已选机型；「取消机型」回到原风格模板。机型的参数/日期/镜头行直接按绑定图层回填照片 EXIF（含等效焦距换算），手改品牌/型号/参数优先，清空后恢复机型库默认。
- **机型库体积受控**：桌面端 141.8 MB 的 PNG 在构建期转成 WebP 机身图（同一底图按源文件去重、每台一张缩略图）并预编译进 `js/device-bundle.js`，整包机型素材约 12.7 MB。改动 `src/renderer/assets/devices/` 或 `src/shared/device-*.js` 后运行 `npm run plugin:devices` 与 `npm run plugin:sync` 重新生成/同步。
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
- **完整自检**：自检区「完整自检」按钮会新建测试文档，走一遍导出→渲染→写回→校验→撤销→校验→关闭，确认真实 PS 里的 group/历史/撤销链路；结果写入日志和状态栏。
- **成品文件保留原图元数据**：`qfPrepareJpeg` 会把源文档的 XMP 复制到导出的 JPEG，保留相机/镜头/版权信息。
- **缓存存储更省**：按预设记忆改存「与预设默认值的差异」而不是整份模板，老版本 `v1` 快照会在启动时清掉。
- **来源可选：整个文档 / 选中图层**：输出面板「来源」默认取整份文档的可见合成；切到「选中图层」时，宿主在文档副本上隔离当前选中层、裁到它的外框再按同一口径导出，原文档不动。换选区会重新取图，层不可见或导出失败自动回退整文档；批量导出与自检固定按整文档取图。选中图层模式不扩整份文档画布，成品 1:1 贴回文档中心。
- **重新读取文档**：源图缓存靠历史步数判断，达到历史上限后同名操作可能不失效；点「重新读取文档」可强制清缓存重新导出。
- **套用不再双渲染**：套用时先全尺寸渲染一次，预览直接从成品等比缩小，不再为预览额外跑一遍引擎；液态玻璃预览的折射按 `displayMax` 降采样，全尺寸仍用满预算。预览和成品共用同一张源图与同一套逻辑排版，只差后备分辨率，视觉口径一致。
- **界面做减法**：区域之间只用一条横线分隔、不再盒中盒；默认只展开「边框参数」，文字/相机/输出/设置收成折叠行；相机参数的机型直接显示在折叠标题右侧；风格标题、数量、搜索挤在一行；最近使用与当前风格重复时自动隐藏。
- **按住对比原图**：预览条右侧「对比」按住时临时隐藏插件组，松开恢复。只切图层可见性，不复制像素、不改原图层——想在 PS 里做 A/B 对比不用再手动开关图层。
- **预览吸顶**：往下翻参数时预览始终留在面板顶部，边调边看，不用滚回去对照。
- **实时预览节流**：拖滑块时最多约 11 帧/秒，后备像素压到 700px；松手后最后一次改动也会渲染。预览和成品共用同一张源图与同一套逻辑排版，只差后备分辨率，视觉口径一致。预览下方显示当前风格名和预览尺寸。
- **套用即用当前编辑值**：`套用边框` 不再重新克隆预设，你调过的边距/模糊/签名/手改相机参数会原样进入成品；自动 EXIF 只填空，不覆盖手改值。
- **写入参数条默认关闭**：插件成品只保留预设自己的排版，不再默认压一条相机参数；想要时手动勾选「写入参数条」，同一会话里的普通预设会记住这个选择，重启后回到默认关。浮影、画框分层这类「画框本身就是主体」的预设在 JSON 顶层写了 `paramStripDefaultOff: true`，始终不写参数条（画框下沿会被压住）；没有这个字段的老预设退回 `style-caps.js` 的名字前缀名单。字段随 `frames/*.json → shared/presets → 三端 bundle` 一起走，加同族新预设不用改代码。
- **EXIF 自动回填到每个预设**：识别结果会立刻写进当前模板的相机参数并刷新面板，切换预设时也立即回填，不用等点「套用」；「写入参数条」关着也照常回填，它只决定要不要额外画一条参数装饰。自动填的字段单独标记，存预设编辑差异时会剔除——换一张照片就用新照片的 EXIF 重填，不会把上一张的型号冻在预设里；手动改过的字段优先级最高。换照片（文档 key 变了）时上一张的 EXIF 全部作废，包括手改过的型号，避免成品印着别人的相机参数。
- **支持相机原图和 JPEG**：JPEG 走 APP1，ARW/NEF/CR2/DNG/TIFF 这类 TIFF 容器直接读文件头 IFD0；只读文件前 1MB，读不到再全量补读。PSD/PSB 再走文档 XMP 兜底（`qfGetDocExifXmp`）。都读不到时面板会明确提示「识别失败：…」，并且**换照片时清空上一张的参数**，不会静默套用预设里的示例机型。
- **按 EXIF 推荐风格**：「按 EXIF 推荐风格」按钮根据品牌/机型、焦距段、光圈、ISO 给 91 款预设打分并切换到最合适的一款（例如徕卡优先联名水印/相机铭牌，大光圈优先背景模糊，高 ISO 优先胶片复古）。「打开文档时自动按 EXIF 选风格」默认关，勾上后打开/重新识别文档会自动选；开关随输出设置一起保存。
- **批量逐张识别 EXIF**：批量导出每激活一个文档就重新识别一次，成品各自带上自己的相机参数；结束后回到最初激活的文档。
- **引擎与桌面端同源**：`ps-plugin/js/engine.js`、`engine-styles.js` 与桌面端 `src/renderer/js/` 同源同步。「色卡提取」等风格的渲染逻辑不再停留在旧版：色球间距已与桌面端一致（12%/下限 40 → 15%/下限 48，并加窄图上限保护），避免 PS 插件和桌面端出图不同。
- **按预设记忆参数**：每款预设调过的边距/缩放/圆角/模糊/文字/签名/手改 EXIF 等参数，按「预设名 + 风格」各自只存与默认值的差异（`qfs_preset_edits_v2`），切走再切回仍是那套值；「重置参数」只清当前这一款，不影响其它预设。上次选的风格和个性签名也会记住。
- **源图缓存**：文档没改动时重复套用不再从 PS 重新导出；编辑过的文档（历史记录变化）自动失效。
- **重复套用走智能对象替换**：同预设、同成品尺寸再次套用时，直接 `replaceContents` 更新插件组里的智能对象内容，保留用户移动过的位置、蒙版和效果；尺寸变了或不是智能对象才删组重建。
- **设置导入导出 / 恢复默认**：输出面板下方「设置与备份」可导出带版本号的 JSON（含输出设置、各预设编辑差异、签名、头像、收藏），导入时校验并合并；「恢复所有默认设置」一键清空插件自己的 localStorage。输出设置（色域、画布策略、来源、智能对象、隐藏原图层、跟随文档）会自动持久化。启动时有一次幂等的 schema 迁移：老版 `qfs_preset_edits_v1` 的整份快照会转成 v2 差异，写成功才删旧键，迁移失败保留数据下次再试，不会静默丢用户调过的参数。
- **批量导出成品文件**：可一次性把「所有打开的文档」按当前模板渲染并导出 JPEG，存到原图旁边（文件名加 `_清框影`）；不置入图层、不改原文档，逐张显示进度，文档之间可取消，结束后回到最初激活的文档并重新识别它的 EXIF，面板不会挂着最后一张的参数。
- **阶段计时与超时**：套用日志按「读取源图 / 渲染 / 编码与写盘 / 色彩转换 / 写回」打点，方便定位大图慢在哪；`evalScript` 超过 30 秒未回调会提示 PS 无响应，不会让面板一直转圈。
- **状态与日志**：底部常驻「重置参数 / 套用边框」和状态栏；运行日志收进折叠面板，出错时自动展开。面板标题右侧显示版本号，排障时先确认装的是哪一版。
- **头像**：选完缩到 256px 再存本地，避免大图塞爆 localStorage 配额。

## 本地验证（无 Photoshop）

```bash
npm run test:ps                # 下面两套一起跑
npm run test:ps:host           # 宿主契约：用假 PS 真跑 host.jsx
npm run test:ps:poc            # 面板链路：Electron + 假宿主
npm run plugin:check           # 预设/引擎与桌面端同步校验
npm run plugin:devices:check   # 机型素材与 device-bundle 校验
```

- `test:ps:host` 把 `host.jsx` 放进 `vm` 里，用一套最小可用的假 Photoshop 全局对象（`app` / `Document` / `UnitValue` / `suspendHistory` 字符串执行等）真跑一遍：断言面板调用的每个 `qf*` 都存在、都能返回 `OK:`/`ERR:`、且 `ERR` 里没有 `is not defined` 这类代码级错误。`qfGetDocPath` 被误删那种事故，这套会直接红。
- `test:ps:poc` 用 Electron 加载面板，注入 `window.qfMockHost` 代替 Photoshop，验证：引擎/预设加载、EXIF 识别与兜底、边框渲染、PNG 写回、批量导出、设置导入导出，以及机型库缩略图/筛选/搜索/EXIF 识别/三种版式比例/文案行/背景模糊与纸色/取景/EXIF 回填/套用写回/页签切换。

## 安装（给用户）

**支持**：Windows 10 / 11 · Photoshop 2022 及以上（CEP 12）

1. 到 [Releases](../../releases) 下载 `qingframe-ps-vX.Y.Z.zip`，**解压到任意目录**（不要在压缩包里直接双击）
2. 双击 `install.bat`
3. 看到「已安装 → …」后**重启 Photoshop**
4. 菜单栏：`窗口 → 扩展功能 → 清框影桥接`，建议把面板拖到右侧停靠

不需要管理员权限，也不需要签名证书：

- 面板装进**当前用户**目录 `%APPDATA%\Adobe\CEP\extensions\com.qingframe.ps.bridge.poc`，不碰 Photoshop 安装目录
- 脚本只为本机打开「未签名扩展调试模式」：`HKCU\Software\Adobe\CSXS.9-12 → PlayerDebugMode=1`（用户级注册表）
- 卸载：双击 `uninstall.bat`，重启 Photoshop

装不进 PS 安装目录、或想指定版本时，安装器支持参数：

```bat
install.bat -System                        :: 装到每个 Photoshop 的 Required\CEP\extensions（需管理员）
install.bat -PSPath "D:\PS2026\Adobe Photoshop 2026"
install.bat -NoRegistry                    :: 只复制文件，不写注册表
```

手动兜底（脚本被安全软件拦下时）：把包里的文件拷到
`%APPDATA%\Adobe\CEP\extensions\com.qingframe.ps.bridge.poc\`，再在
`HKEY_CURRENT_USER\Software\Adobe\CSXS.12` 新建字符串 `PlayerDebugMode` = `1`。

## 从源码安装（开发）

```bash
npm run ps:poc:install                                        # 自动找 C 盘默认位置的 Photoshop
npm run ps:poc:install -- --ps "D:\PS2026\Adobe Photoshop 2026"
```

这条走的是**系统级**目录（`<PS>\Required\CEP\extensions`），改完代码重启 PS 即可看到效果；写 Program Files 可能需要管理员权限。

## 发布新版本

```bash
npm version patch --no-git-tag-version    # 或者手动改 package.json 版本
npm run plugin:devices                    # 机型素材/版式有改动时重新生成 WebP 与 device-bundle
npm run plugin:sync                       # 预设/引擎/机型 schema 与桌面端同步
npm run check && npm run test:ps          # 先让测试绿
npm run ps:release                        # → build/qingframe-ps-v<版本>.zip
git tag ps-v0.1.30 && git push --tags     # 推送后会触发 Release 工作流
```

发布包里只有运行必需文件 + 两个安装脚本，测试/打包脚本不会带出去。
`.github/workflows/ps-release.yml` 会在 `ps-v*` 标签上自动打包并把 zip 挂到 Release；手动跑 `workflow_dispatch` 也可以。

## 打包 ZXP（可选）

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
- 默认取**整份文档的可见合成**（尺寸即文档画布）；「来源」切到「选中图层」可取该层外框的合成，但图层效果依赖副本里的真实图层栈，极少数特殊图层样式可能和桌面预览有差异。
- 输出色域按文档配置自动选择（Adobe RGB / Display P3 / sRGB），也允许手动覆盖；结果会嵌入对应 ICC。
- 本版不含拼图；`年度照片墙` 这类 `puzzle.layout=flow` 的预设由发布链从插件包里过滤掉，插件里看不到也不会误套用。
- 机型页只用随包的内置机型库（与桌面端同步构建）；桌面端自建/重命名/重框的机型不会自动同步到插件，新增内置机型需重新执行 `npm run plugin:devices` 构建。
- 没有把我们的「调色 / RAW」链路接进来，只做加边框 + EXIF 回填/推荐；桌面或手机调好的调色参数不会带进插件成品。
