<a id="readme-top"></a>
<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="清框影 QINGFRAME：本地照片加框与调色工作台，边框、调色、RAW、EXIF 与签名都在本机完成">
</p>

<p align="center">
  <strong>本地照片加框与调色工作台。</strong><br>
  给照片一副好框，给参数一个位置。
</p>

<p align="center"><sub>A local-first Windows / macOS desktop app — 98 presets and 97 frame styles, live grading, RAW developing, watermarks and batch export. No account, no uploads.</sub></p>

<p align="center">
  <a href="https://github.com/lumos-1s/Qing-Frame-Shadow/stargazers"><img src="https://img.shields.io/github/stars/lumos-1s/Qing-Frame-Shadow?style=flat-square&color=blue" alt="GitHub stars"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License"></a>
  <a href="https://github.com/lumos-1s/Qing-Frame-Shadow/releases"><img src="https://img.shields.io/badge/version-0.1.44-orange?style=flat-square" alt="Version 0.1.44"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20·%20macOS-0078D4?style=flat-square" alt="Windows 10/11 · macOS">
</p>

> **这个仓库只做发布**：这里存放安装包、更新清单与使用说明。源码自 2026-12-22 起不再随本仓库公开（开发已迁至私有仓库维护）；此前版本仍按 [MIT](./LICENSE) 保留在 git 历史与旧标签中。**问题反馈、功能建议、Bug 报告请走 [Issues](https://github.com/lumos-1s/Qing-Frame-Shadow/issues)。**

<a id="download"></a>
## 下载 · Download

### 桌面版（Windows 10 / 11 · macOS 12+）

到 [最新 Release](https://github.com/lumos-1s/Qing-Frame-Shadow/releases/latest) 下载：

| 文件 | 说明 |
|---|---|
| `Qingframe-Setup-0.1.44-x64.exe` | Windows 安装版（NSIS），推荐 |
| `Qingframe-Portable-0.1.44-x64.exe` | Windows 便携版，免安装 |
| `Qingframe-0.1.44-universal.dmg` / `.zip` | macOS（Apple Silicon + Intel 通用，未签名） |

> **首次打开出现 SmartScreen「未知发布者」**：点「更多信息 → 仍要运行」。安装包目前**未签名**，这是未签名软件的正常行为；想先核对可运行 `certutil -hashfile <安装包> SHA256`（每个 Release 正文都附了 SHA-256），或改用便携版。
>
> **更新**：0.1.37 起应用内「检查更新」使用带 Ed25519 签名的更新清单，可从 GitHub、国内镜像并发获取并先验签。更早版本请手动下载新版覆盖安装（数据全部保留）。

### Photoshop 面板（Photoshop 2022 及以上）

到 [ps-v0.1.43](https://github.com/lumos-1s/Qing-Frame-Shadow/releases/tag/ps-v0.1.43)（以及之后的 `ps-v*` 标签）下载 `qingframe-ps-v*.zip`：

1. 把 zip 解压到任意位置（**不要在压缩包里直接双击**）
2. 双击 `install.bat`
3. 重启 Photoshop → 菜单 `窗口 → 扩展功能 → 清框影桥接`
4. 卸载：双击 `uninstall.bat`

面板装进当前用户目录（`%APPDATA%\Adobe\CEP\extensions`），**不需要管理员权限，也不需要签名证书**；安装脚本是纯文本，可打开核对。面板内置与桌面端同一份的 98 款边框预设与 197 台机型卡片库，支持 EXIF 自动回填、机型推荐、批量导出。（v0.1.44 桌面端发布时 PS 面板未更新，请继续使用 `ps-v0.1.43`。）

<a id="screenshots"></a>
## 先看真实效果

<p align="center">
  <img src="./assets/readme/app-ui.png" width="100%" alt="清框影界面：左侧边框预设、中间真实预览、右侧画布与 EXIF 参数面板">
</p>
<p align="center"><sub>真实应用界面 · 示例照片与参数为演示数据</sub></p>

<p align="center">
  <img src="./assets/readme/preset-wall.webp" width="100%" alt="六款由引擎真实渲染的边框预设：VHS 录像带、复古报纸、复古双线、仿古邮票、复古胶片撕裂、老相册角贴">
</p>
<p align="center"><sub>六张预设均由引擎实际渲染，示例照片为项目自绘</sub></p>

<a id="features"></a>
## 能做什么

- **边框与排版** — 98 款边框预设：杂志、拍立得、邮票、报纸、撕纸、胶片、渐变卡、3D 卡、水印与头像叠加；悬停即预览，点选即套用，每款参数都能继续改。
- **调色** — 直方图、曲线、混色器、校准、蒙版、黑白与锐化；吸管定白平衡、溢出警示、一键自动调色，全程本地计算、可撤销。
- **RAW 直读** — arw / cr2 / cr3 / nef / raf / dng 等三十余种格式，先出代理图，切到该张自动补齐全尺寸。
- **机型卡片** — 197 台相机机身库：机身剪影角标、机身档案卡、器材进化轴等版式，按 EXIF 自动匹配机型，屏幕里显示你的照片。
- **文字 · Logo · EXIF · 签名** — 自动读取相机参数，签名与头像排版，文字可在画布上拖动、改字号颜色。
- **我的样式 / 我的调色** — 把边框、文字、Logo 存成本机样式；调色可导出 Lightroom 可读的 `.xmp`。
- **批量出图 · 拼图 · 切图** — 多图导入、逐张记忆样式、照片墙、拼图字幕、2×2 到自定义行列切图；PNG / JPEG / WebP，最高 8192px，可选 sRGB / Display P3 / Adobe RGB。

<a id="whats-new"></a>
## 最近更新

完整变更见 [Releases](https://github.com/lumos-1s/Qing-Frame-Shadow/releases)；应用内「设置 → 关于 → 更新内容」也有离线版。

### v0.1.44 · 2026-12-30

- 设计室（自由画板）大升级：15 套版式库一键套用，按当前照片自动推荐 3 套版式，另有随机版式与「换一组照片」；照片框双击进入框内取景、右键菜单替换 / 锁定 / 复制 / 置顶 / 删除；相框风格五选一（拍立得 / 胶片 / 细白边 / 无框 / 圆角杂志），拍立得底栏可写字。
- 设计室画布底支持纯色 / 纸纹 / 背景图（浓淡、缩放、模糊）与全局光影；机型卡片可直接作为元素放进画布，Logo 与机型元素支持拖边单向拉伸。
- 元素按模式隔离：照片加框（含切图）/ 设计室 / 拼图 各有一套独立的 Logo、文字、贴纸，切换模式互不串；新增第 98 款边框「黑底柔边」，机型库扩至 197 台（新增 Insta360 Ace、小米 14 / 15 / 15 Pro）。
- 新增快捷键面板（按 ?）、参数行右键菜单（精确值 / 重置 / 复制粘贴）、照片库搜索筛选与悬停抽拉预览；界面质感新增「液态玻璃」皮肤与系统透明（实验）。
- 机型卡片几何重做：机身始终留在画布内、屏幕照片按洞位贴合并盖住内框描边，旧工程坏几何打开即自修复；设计室拖动更跟手，照片库刷新不再弹回顶部。

### v0.1.42 · 2026-12-26

- 机型卡片签名行正式参与排版：作为编译器第六行跟在日期下方，随文案数量自动给机身让步；可在画布点选拖动到任意位置。文案区新增签名字体（默认「志莽行书」）、颜色（默认金色，可选 9 色与自定义）与大小（50%–200%），跨重启记住上次选择。
- 文字与签名均可横向 / 纵向拉伸（30%–300%）；机型卡片新增「换边」、机身双层阴影与「位置 / 亮度 / 大小」三微调。
- 机型文案「其余字色」可独立改色；经典版补齐照片旋转、文案显示选择、日期地点、九宫格与机身亮度；新照片按画幅自动选上下拼 / 左右拼。
- 签名字体池全部平铺展示，窄侧栏控件统一对齐；书法题字水印补上预设墙封面；机型库扩至 193 台（新增尼康 Z70、Zf 等）。
- 修复动态比例机型卡改画布比例被压扁、上下拼 / 左右拼底纸换色失效、勾选文案时屏幕照片意外旋转、签名大小倍率非线性放大等问题。

### v0.1.41 · 2026-12-24

- 新增「拍摄地邮戳」：读 EXIF 的 GPS 坐标，离线反查最近城市（内置 3.4 万条 GeoNames 城市库），生成可拖拽、可旋转的邮戳贴纸。
- 新增「前后对比」：快捷键 C 一键左右分屏看原图与成片，分割线可拖到两端；开着对比导出即得分屏成片。
- 拼图新增「胶片整卷」版式与「12·宫格」版式（含格子比例选项）；年度照片墙新增「语义排序」与「跟随照片」自动配色。
- 机型库扩充至 191 台：索尼 A1 / A1 II / A7 / A7 V / A7C / A7CR 银 / A7 III / A7S / A7S III / A7R II / A7R III / A7R V / A7R VI，大疆 RC / RC 2 / RC Plus / RC Pro 2 等。
- 拼图导出明显提速；前后对比拖动分割线更跟手；PS 面板机型卡片支持机身旋转、键盘导航与标题栏「♥ 打赏」。

### v0.1.40 · 2026-12-20

- 机型库扩充至 177 台；机身素材改用 WebP 压缩，安装包体积大幅减小。
- 新增 4 款器材主题边框：「机身剪影角标」「机身档案卡」「器材进化轴」「参数刻度尺」，可选机型 / 按 EXIF 自动匹配。
- 年度照片墙新增「镂空」样式；拼图新增「拉伸」填充方式；机型卡片「模糊背景」新增亮度调节。
- 机型卡片支持机身旋转与竖放；PS 面板机型页补齐 EXIF 推荐机型与纸色跟随。

### v0.1.39 · 2026-12-18

- 新增「自由画板」版式：画布上摆放多个照片框自由排版，可拖动、缩放、旋转，框内取景独立可调。
- 文字设置重排：左侧「文字」抽屉只放独立文字，落款、水印、签名与拍摄信息迁到右侧「文字信息」子页。
- 机型库扩充至 73 台；修复右键菜单无响应、撤销失效等问题。

<a id="privacy"></a>
## 数据与隐私

- **照片只在本机处理**：没有账号、没有云端、没有上传；联网只用于检查更新。
- **未签名说明**：Windows 产物目前未签名（曾申请 SignPath Foundation 免费签名，因项目公开可见度未达门槛未获通过；任何称当前版本已由 SignPath 签名的说法都不成立）。请只从本仓库 Releases 下载。
- **隐私与签名文档**：[PRIVACY.md](./PRIVACY.md) · [CODE_SIGNING.md](./CODE_SIGNING.md)

<a id="support"></a>
## 支持作者

- 觉得好用，点个 **Star** 就是最好的支持。
- 应用内「设置 → 打赏」（Photoshop 面板在标题右侧「♥ 打赏」）有微信 / 支付宝收款码；打赏纯属心意，**不解锁功能、不区分版本、不影响更新**。

<a id="license"></a>
## 许可

本仓库中的说明文档与历史版本源码采用 [MIT](./LICENSE) 许可（Copyright (c) 2026 lumos-1s）。`shared/textures/` 等第三方素材权利归各自权利人所有。MIT 许可不可撤回：任何人在本仓库改为发布专用之前获得的副本，仍可按 MIT 条款使用。
