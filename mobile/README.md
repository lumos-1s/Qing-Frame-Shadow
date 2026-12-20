# 清框影 · 手机版工程

> 状态：**P0 骨架已完成**。Capacitor 8 + Android / iOS 原生壳已生成，Web 引擎从桌面端单向同步；四个底部页签可切换，Canvas 可用。

## 目录

```text
mobile/
├─ www/                   # 手机 Web 页面（Capacitor webDir）
│  ├─ js/                 # 由 tools/sync-mobile-engine.js 同步，禁止手改
│  ├─ presets/            # 由同步脚本复制的 96 个预设 JSON
│  ├─ css/mobile.css      # 手机专用样式
│  └─ index.html
├─ android/               # Capacitor Android 工程（生成物已按 Capacitor 规则忽略）
├─ ios/                   # Capacitor iOS 工程
├─ capacitor.config.json
└─ package.json
```

## 常用命令（在项目根目录执行）

```bash
npm run mobile:sync     # 把桌面引擎/预设同步到 mobile/www
npm run mobile:check    # 校验同步无差异（check:chain 会自动跑）
npm run mobile:serve    # 浏览器预览手机页面 http://localhost:4173
npm run test:mobile     # P0~P5 冒烟测试（需先启动 mobile:serve，RAW 桥走 ES module）
npm --prefix mobile run cap:sync    # 同步 Web 资产到原生工程
```

原生打包：

```bash
npm --prefix mobile run cap:android   # 首次添加 Android 工程（已完成）
npm --prefix mobile run cap:ios       # 首次添加 iOS 工程（已完成）
cd mobile && npx cap open android     # 需要 Android Studio
cd mobile && npx cap open ios         # 需要 macOS + Xcode
```

### 本机直接出 Android 安装包

```powershell
# 先同步 Web 资产，再编译（本机需要 JDK 21 + Android SDK 36）
npm --prefix mobile run cap:sync
powershell -ExecutionPolicy Bypass -File tools/build-mobile-apk.ps1
# 产物默认复制到桌面：qingframe-mobile.apk
```

安装到手机：把 APK 拷到手机，在文件管理器里点开安装（需允许「安装未知应用」）；
或数据线连接 + USB 调试后用 `adb install -r qingframe-mobile.apk`。

> iOS 包必须在 macOS + Xcode 上构建，Windows 只能准备代码。

## 统一图层
「版式」页画布左下角的「图层」入口打开统一清单，把边框/背景、文字/署名、Logo 和贴纸放在同一张表里：点选、显隐、上下移动、删除共用一套操作；文字/Logo/贴纸仍可在画布上直接拖动、双指缩放和旋转。图层入口只在版式页出现，风格/调色页把画布留给预览。五个工具页签保留，按功能分组参数。

## 自建机型
「编辑 › 机型 › 添加机型」选一张白底机身图，点屏幕任意三个角，自动抠底并挖空屏幕，存进本机机型库（`qfm_custom_devices`，同时镜像到 Capacitor Preferences）；长按自建卡片再点一下删除。模板里只保存稳定的 `qfmdev:<id>` 占位符，机身图在渲染时从 `assets` 解析，草稿、撤销和「我的风格」不会被大图撑爆。手机上只新建，不覆盖内置机型；重框屏幕仍留到桌面端。

## 画布标尺
「编辑 › ⋯ 更多工具 › 画布标尺」打开四周数值卡尺：坐标口径是成品图像像素，画布左上角为 0，缩放/平移时刻度跟着画布走。开启后画布四周让出标尺空间，标尺只画在屏幕覆盖层上，不参与渲染与导出。手机端默认关闭，开关记在 `qfm_rulers`；拼图和切图页自动让位，切回风格/版式/调色页恢复。

## 规则

开发/验证/打包的权威顺序见 [`EXECUTION_INDEX.md`](./EXECUTION_INDEX.md)，改代码前先看它。

1. `mobile/www/js/` 里的引擎文件**只能由同步脚本生成**，不要直接改；要改算法请改 `src/renderer/js/`，再跑 `npm run mobile:sync`。（例外：`js/boot.js`、`js/native.js`、`js/acr-data.js`、`js/device-add.js`、`js/app-rulers.js` 等手写运行时文件由手机端维护。）
2. 手机 UI 只写在 `mobile/www/css/mobile.css` 和 `mobile/www/js/mobile.js`，与桌面 `style.css` 分叉。
3. 第一版不引入 AI / 纸刊 / 样式云同步；RAW 支持见根目录 `MOBILE_PLAN.md` 第 4.3 节。
4. 选图后立即复制进沙盒 `CACHE/qfspick_*`（iOS 的 file input 是临时文件）；草稿 / 收藏 / 自建风格同时镜像到 Capacitor Preferences，退出前落盘。
5. 导出走 `canvas.toBlob` → Blob → 原生文件；`CACHE` 里的中间文件在分享结束 / 取消后清理。
6. Android 返回键在 `MainActivity.onBackPressed()` 里转交 `window.QF_MOBILE_BACK()`；「存相册」通过本地 `QfsAlbum` 插件直写 MediaStore / Photos，失败退回系统分享。
