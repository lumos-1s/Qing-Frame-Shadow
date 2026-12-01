# 手机版执行索引（权威顺序）

> 任何改动都按这个顺序走；不按序会出「桌面改了手机没同步 / 测试过了包里却是旧资产」这类问题。

## 1. 单一真源

| 内容 | 真源 | 禁止 |
|---|---|---|
| 渲染引擎 / 调色算法 | `src/renderer/js/` | 直接改 `mobile/www/js/` 里的同步文件 |
| 预设 JSON / 封面 | `shared/presets/`、`src/renderer/assets/preset-wall/` | 手改 `mobile/www/presets/`、`covers/` |
| 默认模板 | `src/renderer/js/app.js` | 手改 `mobile/www/js/default-template.js` |
| 手机版 UI | `mobile/www/js/mobile.js`、`css/mobile.css`、`index.html` | 在桌面 `style.css` 里加手机样式 |
| 原生插件 | `mobile/android/.../Qfs*.java`、`ios/App/App/AppDelegate.swift` | 只改 www 期望插件生效 |
| 版本清单 | `mobile/version.json` | 直接改 `mobile/www/version.json` |

## 2. 改动 → 验证 → 打包

```bash
# ① 改了桌面引擎/预设后，先同步并校验零差异
npm run mobile:sync
npm run mobile:check

# ② 浏览器回归（需要预览服务器在跑）
npm run mobile:serve          # 另一个终端保持运行
npm run test:mobile           # 9 组，含 mobile/www 与打包污染检查

# ③ 同步到原生工程并校验资产
npm --prefix mobile run cap:sync
node tools/check-mobile-bundles.js

# ④ 出包（①②③ 会自动再跑一遍）
npm run mobile:apk
# 产物：桌面 qingframe-mobile.apk
```

## 3. 快速命令对照

| 目标 | 命令 |
|---|---|
| 只跑核心回归 | `node tools/run-electron.js tools/test-mobile-shell.js` |
| 只跑加固专项 | `node tools/run-electron.js tools/test-mobile-hardening.js` |
| 只跑桌面对齐 | `node tools/run-electron.js tools/test-mobile-parity.js` |
| 校验引擎同源 | `npm run mobile:check` |
| 校验原生资产 | `node tools/check-mobile-bundles.js` |
| 检查更新开关 | 手机版「我的 → 自动检查更新」；数据存 `qfm_auto_update` |

## 4. 发布前检查清单

- [ ] `npm run mobile:check` 零差异
- [ ] `npm run test:mobile` 全绿
- [ ] `tools/check-mobile-bundles.js` 两端一致
- [ ] `mobile/package.json` / `build.gradle`（versionName+versionCode）/ `native.js` / `version.json` 版本一致（`npm run mobile:check` 会拦）
- [ ] `mobile/version.json` 的 `version` / `note` 已更新
- [ ] `npm run mobile:apk` 产物大小正常（约 10.8 MB，不应夹带 `.tmp-*.ARW`）

发布顺序（哈希不能自引用，顺序错了就永远校验不过）：

1. `npm run mobile:apk`，拿到桌面上的 `qingframe-mobile.apk`
2. 把 APK 上传到 Releases，文件名保持 `qingframe-mobile.apk`
3. `npm run mobile:hash`（或 `node tools/refresh-mobile-version.js <apk路径>`）填入 SHA-512
4. 提交并推送 `mobile/version.json`；**填完哈希后不要再打包**，否则哈希失效
5. 内置 `mobile/www/version.json` 会由脚本自动清空 `sha512`，App 只从远端读校验值
