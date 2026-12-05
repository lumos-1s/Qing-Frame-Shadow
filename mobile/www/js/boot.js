// 启动器：先等原生偏好镜像补回 localStorage（iOS WebView 可能被系统清掉），
// 再加载手机 UI。放在外部文件是因为 index.html 的 CSP 不允许内联脚本。
try { await (window.QFS_BOOT || Promise.resolve()); } catch (_) {}
try { await import('./mobile.js'); }
catch (e) { console.error('[mobile] 启动失败', e); }
