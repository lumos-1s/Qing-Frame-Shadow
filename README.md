<a id="readme-top"></a>
<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="清框影 QINGFRAME：本地照片加框与调色工作台，边框、调色、RAW、EXIF 与签名都在本机完成">
</p>

<p align="center">
  <strong>本地照片加框与调色工作台。</strong><br>
  给照片一副好框，给参数一个位置。
</p>

<p align="center"><sub>A local-first Windows desktop app — 96 presets and 96 frame styles, live grading, RAW developing, watermarks and batch export. No account, no uploads.</sub></p>

<p align="center">
  <a href="https://github.com/lumos-1s/Qing-Frame-Shadow/stargazers"><img src="https://img.shields.io/github/stars/lumos-1s/Qing-Frame-Shadow?style=flat-square&color=blue" alt="GitHub stars"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/lumos-1s/Qing-Frame-Shadow?style=flat-square&color=green" alt="MIT License"></a>
  <a href="https://github.com/lumos-1s/Qing-Frame-Shadow/releases"><img src="https://img.shields.io/badge/version-0.1.40-orange?style=flat-square" alt="Version 0.1.40"></a>
  <a href="https://www.electronjs.org/"><img src="https://img.shields.io/badge/Electron-45-47848F?style=flat-square" alt="Electron 45"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4?style=flat-square" alt="Windows 10/11">
</p>

<details>
<summary><strong>目录 · Contents</strong></summary>

[先看效果](#screenshots) · [能做什么](#features) · [工作流程](#how-it-works) · [下载](#download) · [快速开始](#quick-start) · [最近更新](#whats-new) · [技术栈](#tech-stack) · [项目结构](#project-structure) · [开发与校验](#development) · [签名与隐私](#code-signing) · [参与贡献](#contributing) · [素材与许可](#assets-license)

</details>

---

<a id="screenshots"></a>
## 先看真实效果 · Proof

<p align="center">
  <img src="./assets/readme/app-ui.png" width="100%" alt="清框影界面：左侧边框预设、中间真实预览、右侧画布与 EXIF 参数面板">
</p>

<p align="center"><sub>真实应用界面 · 示例照片与参数为演示数据 / Real UI, demo photo and data</sub></p>

<p align="center">
  <img src="./assets/readme/preset-wall.webp" width="100%" alt="六款由引擎真实渲染的边框预设：VHS 录像带、复古报纸、复古双线、仿古邮票、复古胶片撕裂、老相册角贴">
</p>

<p align="center"><sub>六张预设均由引擎实际渲染，示例照片为项目自绘 / Six real engine renders, self-drawn sample photo</sub></p>

<a id="features"></a>
## 能做什么 · What it does

清框影把「加框 → 调色 → 写参数 → 出图」收进一个离线工作台。96 款边框、96 种风格，每一款都还能继续改：

- **边框与排版** — 杂志、拍立得、邮票、报纸、撕纸、胶片、渐变卡、3D 卡、水印与头像叠加；悬停先预览，点选即套用。
- **自由画板** — 「版式」选「画板」后，画布不再放单张照片，而是摆上多个照片框自由排版：从照片库点图加框，拖动、拖角缩放、顶部把手旋转，框内取景可调缩放 / 偏移 / 圆角 / 白边 / 投影 / 透明度；文字、贴纸、Logo 照常叠加。右侧「元素」页签是图层列表（缩略图、显隐、置顶置底、复制粘贴），选中照片框时可直接改框内取景与外观。
- **一句话选框（AI 导演 · 兜底入口 · 未随本版发布）** — 和「AI 破框」一起待在同一个 AI 窗口里，本版整窗关闭（`src/renderer/js/app-features.js` 的 `aiPanel`），代码与测试都保留。打开后的行为：说一句「做成旅行手账」或「给妈妈的生日卡」，模型先看一眼缩略图，再从 96 款边框里挑 4 款、写好标题与副标题，并附一句为什么选它。模型只负责「挑哪款 + 写什么字」，坐标、版式、渲染仍由引擎计算，所以最坏情况是挑错框，不会画出跑版的东西。它不在主路径上——进面板默认还是「生成 4 款」，只有不知道要什么时才点这一行小字，也不记住上次的选择。需要先在「AI 设置」里填一个兼容 OpenAI 的接口，本机跑的或云端的都行。
- **AI 破框（图像模型直出 · 未随本版发布）** — 代码已就绪，随整个 AI 窗口一起关闭（外层 `aiPanel`，内层 `aiBreak`），等真实 Key 下验过保脸、耗时与网关兼容再打开。打开后的行为：把当前照片连同一段装裱描述交给图像模型，直接生成一张「3D 破框」成片：相框立在米白纸面上，主体元素越框而出、在纸面投下同向阴影。尺寸跟着原图方向走（横图 1536×1024 / 竖图 1024×1536 / 方图 1024×1024），输入框里写的字会作为「补充要求」一起发过去，不用改代码就能调纸色、框宽、留白。回来的是位图，作为一张新照片入库（状态栏写明成片尺寸），能继续调色、加字、导出——但没有图层，改不了那几笔「溢出」。入口在「AI 造型」面板里的一枚小胶囊，一次约 30–90 秒。<br>要单独填**图像模型**（如 `gpt-image-1`、`doubao-seedream-4-0-20260415`、`qwen-image-3.0`）：对话模型出不了图，拿它去请求画图接口只会换回 404，所以留空时不会拿上面的模型名顶上，而是直接告诉你还差这一项。地址本身没有画图接口的（DeepSeek、Kimi、Anthropic）会在发请求之前就拦下来，并说清该换成什么；只有对话接口的网关，界面上也会在「AI 设置」里提前标出来。带参考图的请求先走 `/images/edits`，网关没这个接口（火山方舟、阿里百炼、硅基流动这类）就自动退到 `/images/generations` 的 `image` 字段重试，成片时会注明是改道来的。模型不保证原样保留人物细节，重要片子先用小图试。
- **调色** — 直方图、曲线、混色器、校准、蒙版、黑白与锐化，按「亮 / 颜色 / 效果」分段；色温/色调带吸管，点一下画面里的灰墙或白纸就定白平衡；按 J 开「溢出警示」，过曝的地方涂红、死黑的地方涂蓝，一眼看出该拉哪一块；一键自动调色，全程本地计算、可撤销。
- **RAW 直读** — arw / cr2 / cr3 / nef / raf / dng 等三十余种格式，先出代理图，切到该张时自动补齐全尺寸。
- **文字 · Logo · EXIF** — 自动读取相机参数，自定义签名与头像排版；文字可在画布上拖动、改字号与颜色。
- **昵称与头像** — 只存本机，没有账号、不上传。头像裁成 200×200 供签名 / 头像风格使用；名称是本机标识、昵称用于界面显示，两者随时可在资料页「编辑昵称」修改，清除时头像保留。照片上的签名另在「签名 / 头像」参数里单独填写。
- **我的样式** — 把边框、文字、Logo 存成本机样式；套用时和内置预设同口径，自动保住正在编辑的拼图、Logo、贴纸、自由文字与签名。同名保存先确认，另有不删原件的「另存为」；列表可显示修改时间、按名称/最近修改/最近使用排序，并支持收藏与只看收藏。
- **我的调色** — 存成 Lightroom 可读的 `.xmp`，批量导入、悬停预览、编组搜索，套用到选中或全部照片。
- **批量出图** — 多图导入、逐张记忆样式、同步到选中、拼图与切图、沉浸照片墙；PNG / JPEG / WebP，最高 8192px。导出可选 sRGB / Display P3 / Adobe RGB：后两者会真的转换像素并嵌入 ICC（WebP 仍按 sRGB）。
- **拼图字幕** — 每个格子、每条缝（含底部通栏）都能挂一行标题 + 一行副标题，两行字号与字体各自独立；可左中右对齐、贴顶/居中/贴底、逐字竖排。「字幕带高度」与「格子间距」分开：想给标题留一条高带子就调它，不必把整张拼图的缝隙一起加宽，字号也不再被间距压住。
- **切图** — 2×2 / 3×3 / 4×4 与自定义列 × 行（各 1–12）；渲染长边 3000 / 4000 / 6000 / 原图真实生效，留白按长边显示百分比，水平/垂直偏移可把主体从切分线上挪开。预览里逐块勾选导出，放大看到的按真实导出格式与画质。进入切图页签会自动退出拼图（避免把拼图成品切碎），切回拼图页签时版式原样恢复。

> **English** — 96 built-in preset templates with live frame, light and logo controls; per-photo grading with curves, masks and XMP presets; collage, grid slicing, immersive presentation and batch export up to 8192px. Everything stays local. (The AI studio — director and break-frame — is held back from this release.)

<a id="how-it-works"></a>
## 工作流程 · How it works

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="四步流程：导入照片、选框与排版、调色与参数、成批出图，全程在本机完成">
</p>

最短路径是：导入照片 → 选一个边框 → 调色或改参数 → 导出。每张照片独立记忆自己的样式，所以给这一张调好的边框，不会覆盖下一张；要统一时再用「同步到选中」主动批量套用。

<a id="download"></a>
## 下载 · Download

**当前版本 v0.1.40** — 从 [GitHub Releases](https://github.com/lumos-1s/Qing-Frame-Shadow/releases) 下载 Windows 安装版（NSIS）或便携版。

> **从 0.1.36 及更早版本升级**：0.1.37 起已改用签名更新清单，从 0.1.37 升级可直接在应用内检查更新；更早版本首次升级仍需能连上 GitHub 检查更新，或手动下载 0.1.40 覆盖安装（数据全部保留）。0.1.37 起检查更新改用带 Ed25519 签名的更新清单，可从 Gitee、镜像与 GitHub 并发获取并先验签，不再要求本机直连 GitHub。

> **从 0.1.33 升级**：0.1.33 的内置更新有三处已知缺陷（点「重试」弹红色「异步错误」并显示英文 `Please check update first`；镜像下完停在 100% 不出「立即重启」；GitHub 直连很慢），已在 0.1.35 修复；但旧版无法自己修自己，请**手动下载安装一次**并覆盖安装（数据全部保留）：
> [Qingframe-Setup-0.1.35-x64.exe](https://github.com/lumos-1s/Qing-Frame-Shadow/releases/download/v0.1.35/Qingframe-Setup-0.1.35-x64.exe)（约 126 MB）·
> 国内加速镜像：[gh-proxy.org](https://gh-proxy.org/https://github.com/lumos-1s/Qing-Frame-Shadow/releases/download/v0.1.35/Qingframe-Setup-0.1.35-x64.exe) / [gh-proxy.com](https://gh-proxy.com/https://github.com/lumos-1s/Qing-Frame-Shadow/releases/download/v0.1.35/Qingframe-Setup-0.1.35-x64.exe) / [ghfast.top](https://ghfast.top/https://github.com/lumos-1s/Qing-Frame-Shadow/releases/download/v0.1.35/Qingframe-Setup-0.1.35-x64.exe)（打不开就换一个）·
> SHA-256：`2559e386fbfd7e2354e0c6a9e6f7c3e020fcc41c5cb926476b9dffc98d5cd4f5`。装好 0.1.35 之后，后续版本会在应用内自动测速选源下载更新。

> **English** — Grab the Windows installer or portable build from Releases. Everything is rendered on your machine; no account, no upload.

安装包由 GitHub Actions 从本仓库构建，**目前未签名**，首次运行会出现 SmartScreen「未知发布者」提示。这是未签名软件的正常行为。

> **Photoshop 面板插件**：`ps-plugin/` 是另一个独立产物，装法完全不同——下载对应 Release 里的 `qingframe-ps-v*.zip`，解压后双击 `install.bat`（装进当前用户目录，不需要管理员权限），重启 PS 后从「窗口 → 扩展功能」打开。细节见 [ps-plugin/README.md](ps-plugin/README.md)。

<details>
<summary><a id="smart-screen"></a><strong>SmartScreen 提示「未知发布者」怎么办</strong></summary>

1. 在蓝色提示框点「更多信息 / More info」。
2. 点「仍要运行 / Run anyway」，再在 UAC 里点「是 / Yes」。
3. 想先核对文件，运行 `certutil -hashfile <安装包> SHA256`，或改用免安装的便携版。

</details>

<a id="quick-start"></a>
## 快速开始 · Quick Start

从源码运行：

```bash
npm install
npm run start:soft     # 开发启动（自动挑可用的 Electron）
npm run dist           # 打包 Windows 安装版 + 便携版
```

产物在 `dist/`。Windows 上也可以直接双击根目录 `start.bat`。开发启动优先用 `start:soft`；只有 GPU 进程崩溃时才换 `start:sw`（软件渲染，慢但兼容）。

> **English** — `npm install` → `npm run start:soft` → `npm run dist`. Artifacts land in `dist/`.

想换预设墙封面：把图片按分类名放进 `design/preset-wall-samples/`，运行 `npm run gen:wall`；只想换单张，用应用内「换封面」按钮打开 `wall-covers/` 目录放入 `<预设名>.webp` 后重启。

<a id="whats-new"></a>
## 最近更新 · What's New

### v0.1.40 · 2026-12-20

- 机型库扩充至 177 台：新增佳能 EOS 1D Mark IV / 1Ds / 1Ds Mark II / 1Ds Mark III / 1D X Mark II / 1D X Mark III / 5D Mark II / 5D Mark III / 6D Mark II / 80D / 850D / M50 / M6，索尼 A58 / A65 / A68 / A77 II / A99 II / A900 / A700 / A7C II 银，富士 X-T30 II / X-S10 / X-E1，松下 LUMIX S5，徕卡 V-Lux 29 / SL2-S / X2 / SL，理光 GR，GoPro HERO13 Black，Insta360 X4 等 104 台机型；机身素材改用 WebP 压缩，安装包体积大幅减小。
- 新增 4 款器材主题边框：「机身剪影角标」「机身档案卡」「器材进化轴」「参数刻度尺」，可选机型 / 按 EXIF 自动匹配，机身屏幕里显示当前照片，并带专属参数面板（照片缩放 / 位移 / 机身缩放 / 旋转 / 屏幕图角度 / 背景色等）。
- 年度照片墙新增「镂空 · 照片大图 / 照片小图 / 透明」样式，可调笔画粗细、孔内照片张数与孔缘宽度；拼图新增「拉伸」填充方式与「全部裁图 / 全部拉伸 / 全部完整显示」一键统一切换。
- 机型卡片「模糊背景」新增「亮度」调节（0–200%）：压暗或提亮虚化底片，不影响屏幕里的主照片。
- 机型卡片屏幕显示更智能：照片按比例完整显示，竖图时整台机身自动竖向摆放并完整显示原图；新增「机身旋转」按钮，屏幕照片始终贴合屏幕洞跟随机身一起转；未填满处显示真实 LCD 黑屏。
- 拼图默认间距与圆角改为 0，新模板默认无缝拼接；拼图面板重排：「画布与底色」提前、当前格子工具条吸顶、年度照片墙参数分组与常用底色色板。
- PS 插件机型页：点击不跳动、补齐 EXIF 推荐机型、纸色跟随画布底纸、预览按桌面端后备分辨率渲染，虚化底不再糊成纯色。
- 修复机型卡屏幕竖图 / 旋转后被裁成一条或缩成横条、WebP 转换后部分机型缩略图屏幕空白、佳能品牌大小写不一致出现两个筛选标签、GoPro HERO13 分类写法不统一、画布拖角缩放机身比例反复累乘、器材进化轴三台被同一 EXIF 刷成同一型号及竖放压住型号文字等问题。

### v0.1.39 · 2026-12-18

- 新增「自由画板」版式：画布上可摆放多个照片框自由排版，框可拖动、拖角缩放、顶部把手旋转，并可调框内取景缩放 / 偏移、圆角、白边、投影与透明度；文字、贴纸、Logo 照常叠加，支持吸附辅助线。
- 文字设置重排：左侧「文字」抽屉只放独立文字，画布落款、风格水印、签名 / 头像与拍摄信息迁到右侧「文字信息」子页。
- 机型库扩充至 73 台：新增 Canon EOS 600D / 5D Mark IV / R50（黑 / 白）/ R50 V、Fujifilm X-T5、Hasselblad X2D II、Nikon D3000 / D3100 / D3200 / D3300 / D3400 / D5300 / D800、Sony A7R III / ZV-E1（黑 / 白）/ ZV-E10 II / ZV-E10（白）、DJI Osmo Action 3 / 6 / Nano / Pocket 3 / 4 Pro / RC Pro 2、Insta360 Ace Pro / Ace Pro 2 / GO 3S（白）等；多台机身素材更新为高清版。
- 机型卡片改画布比例时整卡等比完整显示，多出来区域用同图虚化补满；手动修改右侧相机参数与等效焦距换算即时生效；机型场景自动隐藏无效的 EXIF 参数条 / 参数文字 / 签名头像。
- 右侧「元素」图层列表可管理画板照片框；上传底图默认完整显示不裁切，可用「底图缩放」放大。
- 修复右键菜单「1:1 实际大小 / 对比原图」无响应、调色重置 / 蒙版 / 曲线等操作无法撤销、面板窄时 EXIF 推荐卡被裁切等问题。

### v0.1.38 · 2026-12-16

- 机型库新增 Canon EOS 1D X、Canon EOS R6 Mark II，更新 Canon EOS 6D / 70D 机身素材并清理底部残影。
- 机型卡片「经典」版可开启背景模糊，三个版式开关常驻；背景模糊滑块改为 0–100% 全程可调，100% 为原来最糊效果，往下逐渐变清晰；有背景模糊时底纸失效，有底纸时背景模糊失效。
- 上下拼 / 左右拼也能使用画布底纸（底色、纸纹、整张底图），与背景模糊二选一；上下拼背景与下方照片显示同一完整画面，不再裁切不一致或露纸边。
- 修改画布比例时相机、文字与屏幕照片保持原尺寸居中，画布只向外延展，不再拉伸相机。
- 界面精修：字号下限与对比度、顶栏 / 侧栏层级、页签与焦点样式、窄窗与大字号适配；机型库左栏筛选收起、工具行合并、EXIF 推荐缩成一行。
- 修复机型重框屏幕后保存提示「Cannot access 'edit' before initialization」的问题；修复经典版机身过大压住参数行、换底色无效或改变画布比例等问题。

### v0.1.37 · 2026-12-16

- 年度照片墙的年份数字更大更饱满，数字占宽可调范围放宽到 50%–100%（默认 90%），格子间距默认贴紧不留缝。
- 机型卡片「左右拼」里大疆、影石（Insta360）、GoPro 等运动相机保持正立摆放，不再逆时针旋转 90°；已保存的这类卡片重新打开会自动更新。
- 检查更新改用带 Ed25519 签名的更新清单：检查更新可从 Gitee、镜像与 GitHub 并发获取清单并验签，安装包下载继续走镜像与 GitHub 多源，不再要求本机能直连 GitHub；清单先验签，篡改内容会被拒绝。
- 系统代理失效或网络不可用时的报错改为可读中文提示，不再直接显示 `net::ERR_` 英文错误码。
- 修复检查更新阶段不使用镜像、必须直连 GitHub 导致无法发现新版本的问题。

### v0.1.36 · 2026-12-16

- 机型库扩充至 38 台相机与口袋云台；机型卡片两侧照片可各自旋转 90°，已保存机型可直接改名，手机端支持添加 / 删除自建机型。
- 年度照片墙改为数字先占位，照片紧贴数字四周与字腔内排布，并按原始比例尽量完整显示每张照片。
- 修复年度照片墙数字「2」下方空隙被拉成长条、照片越出笔画首端，以及年份输入框逐字修改被打断、清空变 0000 的问题。
- 更新下载支持多镜像并发测速、自动选源与断点续传，已校验安装包重启后可直接安装。
- 改善白色机型抠图的白边、啃边与阴影残留。

### v0.1.35 · 2026-12-14

- 修复检查更新失败后点「重试」弹出红色「异步错误」与英文报错的问题。
- 「重试」会先自动补查一次更新：发现新版直接开始下载，已是最新则提示并收起横幅。
- 修复用镜像下载更新完成后横幅一直停在「下载中」、不出现「立即重启」的问题。
- 修复点「立即重启」时若安装包已失效毫无反应的问题；下载失败会明确区分检查失败与下载失败。

### v0.1.34 · 2026-12-14

- 机型库内置 18 台相机与口袋云台：中文品牌搜索、缩略图、库自检，还能按照片 EXIF 自动推荐机型。
- 机型卡片新增上下拼（居中 / 左机右文）与左右拼，照片落进机身屏幕；品牌古典衬线字体 + 厂商配色，型号小一号。
- 日期 / 地点可手改并随版式迁移；设置新增「打赏」页。
- 导出「原图尺寸」照片按 1:1 输出不再被边框缩小；修复左右拼显示不全、导入机型抠图啃边等问题。

### v0.1.30 · 2026-12-05

- 新增边框「年度照片墙」：整屏照片铺满 + 渐变大年份，可只描边、调占宽与位置；另加「拼贴墙」无缝铺满。
- 预设墙支持搜索 / 标签 / 收藏 / 最近筛选与缩略图网格视图；窗口位置大小会被记住，Win11 贴靠布局可用。
- 导出进度同步到任务栏并在完成时通知；设置页可查看与清理本地缓存。
- 风格内建文字（VINTAGE、VHS 等）可双击改词；导出拼图改为先弹保存框再渲染。
- 恢复照片墙会话 5.7s → 0.3s，拼图首帧 4.4s → 0.3s；修复竖拍照片方向被重复旋转的问题。

### v0.1.29 · 2026-11-24

- 拼图页加入照片库左栏与格子浮层：换图 / 旋转 / 复位 / 清空，一键套用风格；切图预览可按块勾选、长边档位真正生效。
- 溢出警示（J）与直方图角标标出真正过曝 / 压黑的区域和百分比；调色面板改为可折叠分组。
- 顶栏「重置」升级为「重置全部」，边框 / 调色 / 裁切旋转 / 显影一次清空且可撤销。
- 修复导出卡死、切图串图、重启丢微调、插入照片后选错图等一批问题。

### v0.1.28 · 2026-11-18

- 预设墙支持 Ctrl / ⌘ + 滚轮缩放，顶部滑块同步；以视口中心卡片为锚点，画面不飘。
- 启动页墙头去掉标题与副标题，只留品牌报头，首屏更干净。
- 清理遗留死代码，补齐视觉回归等测试覆盖。

### v0.1.27 · 2026-11-17

- 调色栏新增一键「自动」：按直方图定曝光与黑白场、校正白平衡；RAW 照片同时调好显影白平衡，可撤销。
- 界面收成暗房质感：纯色主按钮、发丝线分层、线性图标；新手引导改为三步流程卡。
- 修复背景模糊卡片圆角照片的白边。

完整变更与安装包见 [GitHub Releases](https://github.com/lumos-1s/Qing-Frame-Shadow/releases)；应用内「设置 → 关于 → 更新内容」也有离线版。

<a id="tech-stack"></a>
## 技术栈 · Tech Stack

| 层 | 技术 |
|---|---|
| 桌面壳 | Electron 45（主 / 渲染分离，`contextIsolation` + `sandbox`） |
| 渲染 | 原生 HTML / CSS / JavaScript + Canvas 2D 离屏合成 |
| RAW 解码 | LibRaw（`libraw-wasm`，主进程独立线程；LGPL-2.1 / CDDL） |
| 打包分发 | electron-builder（NSIS + 便携版） |
| 自动更新 | 签名更新清单（Ed25519，Gitee + 镜像 + GitHub 多源）+ 镜像多源下载 |

没有前端框架，也没有后端服务；边框、光影、文字与导出都在渲染进程的 Canvas 2D 里完成。

<a id="project-structure"></a>
## 项目结构 · Project Structure

```
├─ src/main/          # Electron 主进程：窗口、菜单、文件 IPC、模板读写
├─ src/renderer/      # 渲染进程：UI 与 Canvas 2D 渲染引擎
├─ shared/presets/    # 96 款内置边框模板（JSON）
├─ shared/textures/   # 纹理素材（10）
├─ assets/readme/     # README 首图、流程图、界面截图与预设效果墙
├─ tools/             # 构建、校验与 Electron 测试辅助脚本
├─ tests/             # 单元 / 视觉回归测试
└─ start.bat          # Windows 快速启动脚本
```

<a id="development"></a>
## 开发与校验 · Development

<details>
<summary><strong>发布前自检 · Pre-release checks</strong></summary>

```bash
npm run check         # ESLint + 预设/能力表计数 + 主进程 I/O、图标、引擎不变量
npm run test:ci       # check + 全部 Electron GUI 用例
npm run release       # 未压缩目录 → verify:dist → 打安装包 → verify:pkg
```

`verify:dist` 会拦截品牌 Logo 泄漏、预设 / 纹理数量与源码不符、产物早于源码改动；`verify:pkg` 另核对安装包与 `latest.yml` 的 size / sha512。期望数量从 `shared/` 实测，不写死在脚本里。详细流程见 [RELEASE.md](./RELEASE.md)。

</details>

<a id="code-signing"></a>
## 签名与隐私 · Signing & Privacy

**Windows 产物目前未签名。** 曾向 [SignPath Foundation](https://signpath.org/) 申请开源项目免费代码签名，因项目公开可见度未达门槛而未获通过；达到条件后会重新申请。**任何称当前版本已由 SignPath 签名的说法都不成立。** 请只从本仓库 Releases 下载，并按 [`CODE_SIGNING.md`](./CODE_SIGNING.md) 核对校验值。

- 签名范围、审批与验签：[`CODE_SIGNING.md`](./CODE_SIGNING.md)
- 联网与隐私说明：[`PRIVACY.md`](./PRIVACY.md)
- 第三方素材归属：[`THIRD-PARTY-ASSETS.md`](./THIRD-PARTY-ASSETS.md)

> **English** — Builds are unsigned for now. Do not describe any current release as signed; verify checksums via `CODE_SIGNING.md`.

<a id="contributing"></a>
## 参与贡献 · Contributing

Fork → 新建分支 → 改动后跑 `npm run check`（涉及 UI 再跑对应 Electron 用例）→ 提 PR。Issue 与 PR 都欢迎。

<a id="assets-license"></a>
## 素材与许可 · Assets & License

代码采用 [MIT](./LICENSE) 许可，覆盖 `src/` 源码与 `shared/presets/` 中的原创模板；`shared/textures/` 素材权利归各自权利人所有。

- **品牌 Logo 不在仓库、也不在安装包内**：运行时只读用户数据目录，需自行用「Logo → 导入 Logo 素材包」导入。品牌名称与图形仅用于标识拍摄设备，本软件与任何品牌无授权或合作关系。
- **README 示例图**：示例照片为项目自绘合成图，界面截图与预设效果由真实应用渲染，未使用图库或用户照片。

---

<sub>关键词 / Keywords：照片加边框 · 艺术边框 · 水印 · EXIF 相机参数 · 拼图 · 九宫格切图 · 批量导出 · Electron · Canvas 2D · photo frame · watermark · collage · grid slice · batch export</sub>

<p align="center"><sub>如果清框影对你有帮助，欢迎点一个 ⭐ Star · <a href="#readme-top">回到顶部 ↑</a></sub></p>
