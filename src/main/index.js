const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, nativeImage, clipboard, Menu, screen, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const zlib = require('zlib');
const { createStateStore, writeFileAtomic } = require('./state');
const { buildAppMenuTemplate } = require('./app-menu');
const { safeLeafName, safeExportName, autoExportTarget, EXPORT_EXTS } = require('./export-path');
const { normalizeMirror, mirrorUrlFor, downloadVerified, releaseAssetUrl, rankSources, sha512Base64, MIRROR_PRESETS } = require('./update-mirror');
const { normalizeAutoCheck, shouldAutoCheck } = require('./update-policy');
const { friendlyUpdateError, createUpdateFlow } = require('./update-flow');
const { fetchSignedManifest, isNewerVersion } = require('./update-manifest');
const { UPDATE_PUBLIC_KEY_PEM } = require('./update-key');
const { importLogoPack } = require('./logo-pack');
const gradePresetStore = require('./grade-preset-store');
const { attachLayouts, VARIANTS } = require('./device-stack');
const { deleteDeviceFiles } = require('./device-files');
const { renameDeviceFile } = require('./device-rename');
const { normalizeDevice, mergeDeviceMeta } = require('./device-brand');
const localAgent = require('./local-agent');
const aiProvider = require('./ai-provider');

// 仓库改名后统一从这里取,避免菜单 / 更新源 / 下载兜底 / 外链白名单各写一份。
const REPO_URL = 'https://github.com/lumos-1s/Qing-Frame-Shadow';
const REPO_PATH = '/lumos-1s/Qing-Frame-Shadow';

// 打包版与开发版数据隔离:发布版用独立 userData,首次启动头像/用户名等默认全空,
// 也不会读到开发机(含开发者自己)已保存的旧登录数据。
if (app.isPackaged) {
    app.setPath('userData', path.join(app.getPath('appData'), 'qingframe-web-release'));
}

// EXIF 解析:独立模块(src/main/exif-read.js)。只读文件头部而不整读照片,
// 拆出来是为了能用纯 node 直接验证"头部解析 == 整文件解析"。
const { readExif, readIccName } = require('./exif-read');
// EXIF 写回:导出 JPEG 时把原图 EXIF 移植进成品(默认剥 GPS),任何失败静默回退。
const exifWrite = require('./exif-write');
// HEIC/HEIF 解码:Chromium 不支持 HEIC,主进程转 JPEG 后经 qflocal:// 交给渲染进程。
const { isHeic, heicFileToJpeg, HEIC_EXTS } = require('./heic');
// HEIC 的 EXIF 走 exifr(自定义 exif-read 只认 JPEG);输出与 exifSummary 同字段。
const { readHeicExif } = require('./heic-exif');
// RAW 解码/显影:libraw-wasm 跑在常驻 worker 线程里,主进程只负责调度与落缓存。
const { isRaw, RAW_EXTS, develop: developRaw, setCacheRoot: setRawCacheRoot, dispose: disposeRaw } = require('./raw');
const { readRawExif } = require('./raw-exif');
const { imageSize } = require('./image-size');
const { ensureBuffer: ensurePngSrgb, insertIcc: insertPngIcc } = require('../shared/png-srgb');
const { profileBytes: iccProfileBytes } = require('../shared/icc-profile');
const { applyIccToJpeg } = require('./icc-write');

// 导出色彩空间：sRGB 走原来的 sRGB chunk；P3/Adobe RGB 像素已在渲染层转换，
// 这里只负责把对应的 ICC profile 嵌进文件（PNG=iCCP，JPG=APP2）。
const ICC_NAMES = { p3: 'Display P3', adobergb: 'Adobe RGB (1998)' };
function applyExportColorProfile(buf, f) {
    const cs = f && f.colorSpace;
    if (cs !== 'p3' && cs !== 'adobergb') return ensurePngSrgb(buf);
    const profile = iccProfileBytes(cs);
    if (!profile) return ensurePngSrgb(buf);
    if (buf && buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8) return applyIccToJpeg(buf, profile);
    return insertPngIcc(buf, profile, ICC_NAMES[cs], (b) => zlib.deflateSync(b));
}

// 照片导入支持的扩展名(HEIC 由主进程解码,对渲染进程透明)
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'bmp']
    .concat(HEIC_EXTS.map(e => e.slice(1)))
    .concat(RAW_EXTS);
const IMAGE_FILTERS = [
    { name: '图片与 RAW', extensions: IMAGE_EXTS },
    { name: 'RAW', extensions: RAW_EXTS }
];
// 单张图上限:文件 512MB / 像素 200MP。超过后在导入阶段就拒绝,
// 避免浏览器解码时直接 OOM(8192 导出本身已经要 3 份大缓冲)。
const MAX_IMAGE_BYTES = 512 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 200 * 1000 * 1000;
const imageRejectReason = (filePath, size) => {
    if (size > MAX_IMAGE_BYTES) return '文件超过 512MB';
    const dim = imageSize(filePath);
    if (dim && dim.width * dim.height > MAX_IMAGE_PIXELS) return '像素超过 2 亿';
    return '';
};
const SERVABLE_IMAGE_EXT = new Set(IMAGE_EXTS.map(e => '.' + e.toLowerCase()));

// 渲染进程通过 qflocal:// 协议在磁盘上直接读取照片(不经过 base64 过 IPC,节省内存)。
// 协议只服务"主进程见过的图片文件":路径来自文件选择框/拖放/剪贴板/封面目录,
// 或 read-exif 校验过的图片;任何非图片扩展名一律拒绝。corsEnabled 防止旧版
// Chromium 把自定义协议当成可跨域读取的 file:// 代理。
protocol.registerSchemesAsPrivileged([
    { scheme: 'qflocal', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

// 允许被 qflocal 读取的图片(realpath 小写)。XSS 即使能构造 qflocal URL,
// 也只能读到用户本次确实导入过/校验过的图片,不能顺手读 .ssh、.env 等文件。
const servedImagePaths = new Set();
const imageKey = (p) => process.platform === 'win32' ? String(p).toLowerCase() : String(p);
const allowImagePath = (p) => {
    if (!p) return null;
    const ext = path.extname(String(p)).toLowerCase();
    if (!SERVABLE_IMAGE_EXT.has(ext)) return null;
    try {
        const real = fs.realpathSync.native(p);
        const st = fs.statSync(real);
        if (!st.isFile()) return null;
        servedImagePaths.add(imageKey(real));
        return real;
    } catch (e) { return null; }
};

// 文件名清洗 / 单图落点判定在 ./export-path.js（纯函数，可离线单测）
// 导出位置令牌:只有经过系统保存框确认过的路径才能被 write-export-files 使用。
// 渲染层即使被注入,也不能直接传一个任意路径让主进程写文件。
const approvedExportLocations = new Map();
function approveExportLocation(loc) {
    const token = crypto.randomUUID();
    approvedExportLocations.set(token, loc);
    if (approvedExportLocations.size > 100) {
        const oldest = approvedExportLocations.keys().next().value;
        approvedExportLocations.delete(oldest);
    }
    return Object.assign({ token }, loc);
}
// 只接受应用主框架发来的 IPC。preload 默认只注入主框架,这里再挡一层:
// 即使将来打开 nodeIntegrationInSubFrames 或嵌入 iframe,子框架也调不到写盘接口。
const isTrustedFrame = (event) => {
    try {
        const frame = event && event.senderFrame;
        if (!frame || frame.parent) return false;
        return String(frame.url || '').startsWith('file://');
    } catch (e) { return false; }
};
const BLOCKED = { ok: false, error: '不允许的调用来源' };

// 所有 IPC 注册统一走这两个包装器：来源校验只写一处，新增 handler 不可能再忘。
// 之前逐个 handler 手写 isTrustedFrame，漏了约 40 个；现在注册点即校验点。
// 注意：包装器内部才可以直接用 ipcMain.handle / ipcMain.on，业务代码一律用 handleIpc / onIpc。
const handleIpc = (channel, fn) => {
    ipcMain.handle(channel, (e, ...args) => {
        if (!isTrustedFrame(e)) return BLOCKED;
        return fn(e, ...args);
    });
};
const onIpc = (channel, fn) => {
    ipcMain.on(channel, (e, ...args) => {
        if (!isTrustedFrame(e)) return;
        fn(e, ...args);
    });
};

// 批量写盘期间用户可能关掉窗口；此时 sender 已销毁，直接 send 会抛异常并把
// 剩余文件的写入流程整条中断。进度推送失败只影响 UI，绝不能影响导出本身。
const sendExportProgress = (sender, payload, silent) => {
    try {
        if (sender && !sender.isDestroyed()) sender.send('export-progress', payload);
    } catch (_) { /* 窗口关闭 / 渲染进程已退出 */ }
    // 批量切图是「一张照片调一次 write-export-files」：每次 total 都是本张的块数，
    // 不静默的话导 10 张会连弹 10 条「导出完成：9 张」，任务栏进度也在批次中途反复归零。
    // 渲染层只让最后一批发声，并用 batchTotal 报整批的真实张数。
    if (silent) return;
    // 任务栏进度：用户切到别的窗口时也能看到批量写盘走到哪一步。
    // 只在最后一张完成时弹通知，单张导出不打扰。
    try {
        const win = BrowserWindow.fromWebContents(sender) || BrowserWindow.getAllWindows()[0];
        if (!win || win.isDestroyed()) return;
        const total = Number(payload && payload.total) || 0;
        const done = Number(payload && payload.done) || 0;
        if (!total) return;
        if (done >= total) {
            win.setProgressBar(-1);
            const shown = Number(payload && payload.batchTotal) || done;
            if (shown > 1 && Notification.isSupported()) {
                new Notification({ title: '清框影', body: `导出完成：${shown} 张` }).show();
            }
        } else {
            win.setProgressBar(Math.min(0.99, done / total));
        }
    } catch (_) { /* 任务栏集成失败不影响导出本身 */ }
};

function resolveInside(root, candidate) {
    const base = path.resolve(root);
    const dest = path.resolve(base, String(candidate || ''));
    const rel = path.relative(base, dest);
    if (!rel || rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) return null;
    return dest;
}
// 子目录按段清洗,不允许 ..、绝对路径、盘符;空段直接丢弃。
function safeSubdir(root, subdir) {
    const parts = String(subdir || '').split(/[\\/]+/).filter(Boolean);
    const clean = [];
    for (const part of parts) {
        const seg = safeLeafName(part, '');
        if (!seg || seg === '.' || seg === '..') continue;
        clean.push(seg);
    }
    if (!clean.length) return path.resolve(root);
    return resolveInside(root, clean.join(path.sep)) || path.resolve(root);
}

// 照片 EXIF 统一入口:JPEG 走轻量头部解析,HEIC 走 exifr;HEIC 读不到时返回空结果。
async function readPhotoExif(filePath) {
    // RAW 是 TIFF 结构,自定义 exif-read 只认 JPEG 段,这里换成 exifr。
    if (isRaw(filePath)) return readRawExif(filePath);
    if (isHeic(filePath)) {
        const exif = await readHeicExif(filePath);
        if (exif && Object.keys(exif).length) return exif;
        return {};
    }
    // readExif 是 async：以前少了 await，icc 会挂到 Promise 对象上，async 返回时解包丢失，
    // 于是「非 sRGB 原片」提示永远不出现。这里必须等真正的 exif 对象。
    const exif = (await readExif(filePath)) || {};
    // Chromium 解码 JPEG 时已经按 EXIF Orientation 转过像素：naturalWidth / drawImage /
    // <img> 拿到的都是正方向。这里若再报原始值，渲染层的 applyOrientation() 会转第二次，
    // 竖拍照片（Orientation 6/8）导入后就横躺（已用真实 Electron 复现）。统一报告 1 =
    // 像素已正方向；方向校正的唯一负责方是解码器。RAW / HEIC 在上面已经因为各自原因
    // 归一为 1，与此保持一致。
    exif.orientation = 1;
    // 顺带带上 ICC 描述：非 sRGB 的原片（例如相机的 Adobe RGB）浏览器会先转成 sRGB，
    // 与 PS 按嵌入配置文件工作的结果从第一步就不同 —— 导入时要能提示用户。
    try {
        const icc = await readIccName(filePath);
        if (icc) exif.icc = icc;
    } catch (_) { /* 读不到就算了 */ }
    return exif;
}

if (!app.requestSingleInstanceLock()) {
    // 静默退出会把"我明明重启了却还是旧代码"变成一个查不出来的谜:
    // 单实例锁会让新进程直接自杀、只把旧窗口聚焦到前台 —— 而旧的**主进程**代码换不掉。
    // 踩过:改了 src/main 后 `npm start`,窗口照常出现,于是以为重启成功,实际跑的还是旧进程。
    // 这一行是纯 ASCII 标记,别改:start.bat 靠它判断"到底有没有启动"。
    // 下面所有提示都用 ASCII:控制台代码页是 GBK 时,UTF-8 中文会变成乱码,而这段正是
    // "为什么没启动"的唯一线索。走 stdout 而不是 stderr:PowerShell 会把 stderr 包成
    // NativeCommandError,整段信息被拆成红色报错,反而更难读。
    console.log('[qingframe] single-instance lock refused this launch.');
    console.log('[qingframe] another instance is already running; this launch exits with code 1.');
    console.log('[qingframe] to load src/main changes, quit the running app first:');
    console.log('[qingframe]   Task Manager -> end every Electron / Qingframe process, then run npm start again.');
    // 以前用 app.quit():退出码恒为 0,脚本会把"没启动"当成"正常关闭"。这里必须非 0。
    app.exit(1);
} else {
    const PRESETS_DIR = path.join(__dirname, '..', '..', 'shared', 'presets');
    const LOGOS_DIR = path.join(__dirname, '..', '..', 'shared', 'brandlogos');
    // 用户自己导入的品牌 Logo（Eagle 素材包等）。必须落在 userData：
    // 打包后 shared/ 在 app.asar 里是只读的，写进去既失败也不该改安装目录。
    const USER_LOGOS_DIR = path.join(app.getPath('userData'), 'brandlogos');
    const TEXTURES_DIR = path.join(__dirname, '..', '..', 'shared', 'textures');
    const MARKS_DIR = path.join(__dirname, '..', '..', 'shared', 'marks');
    // ACR 实测查找表（Camera Raw 滤镜 763 张 17³ 色格表，zlib 压缩；来源 Compositor，MIT）
    const ACR_TABLES_PATH = path.join(__dirname, '..', '..', 'shared', 'acr', 'cr-tables.bin');
    // 阴影的空间自适应系数（同上来源；PS 渲染上拟合，CRS2 格式，25KB 不压缩）
    const ACR_SHADOWS_PATH = path.join(__dirname, '..', '..', 'shared', 'acr', 'cr-shadows.bin');
    const TEMPLATES_DIR = path.join(app.getPath('userData'), 'templates');
    // AI 边框工作流：agent 与协作面板共享的作品目录（放 userData，打包后可读写，
    // 不像 shared/ 进 asar 只读）。qfs-frame.js 的 -o 也可以指向这里。
    const FRAMES_DIR = path.join(app.getPath('userData'), 'frames');
    // 机型卡片库：内置素材随包（renderer/assets/devices），用户自建的落 userData。
    // 一个机型 = 一份图层 JSON + 一张挖空屏幕的 PNG，跟 AI 边框同一套格式，
    // 区别只是用 canvasRatio 固定了 2:3 海报比例。
    const DEVICES_DIR = path.join(__dirname, '..', 'renderer', 'assets', 'devices');
    const USER_DEVICES_DIR = path.join(app.getPath('userData'), 'devices');
    // 调色预设与整帧样式模板分库存：预设只含全局调色参数，几 KB，方便频繁读写与分享。
    const GRADE_PRESETS_DIR = path.join(app.getPath('userData'), 'grade-presets');
    const { loadState, saveState, validDir, freeFilePath } = createStateStore(path.join(app.getPath('userData'), 'state.json'));

// ── 窗口状态:记住最后的尺寸/位置/最大化,下次启动原地恢复 ──
// 侧栏宽度早就持久化了，窗口本身却每次都回到 1400×900，多显示器用户尤其麻烦。
const WIN_STATE_PATH = path.join(app.getPath('userData'), 'window-state.json');
const readWindowState = () => {
    try {
        const s = JSON.parse(fs.readFileSync(WIN_STATE_PATH, 'utf8'));
        return s && typeof s === 'object' ? s : null;
    } catch (e) { return null; }
};
const writeWindowState = (win) => {
    try {
        if (!win || win.isDestroyed()) return;
        const maximized = !!win.isMaximized();
        const b = maximized ? win.getNormalBounds() : win.getBounds();
        fs.writeFileSync(WIN_STATE_PATH, JSON.stringify({
            x: b.x, y: b.y, width: b.width, height: b.height, maximized
        }));
    } catch (e) { /* 数据目录不可写时退回默认窗口，不影响使用 */ }
};
const windowStateOptions = (s) => {
    const base = { x: 0, y: 0, width: 1400, height: 900 };
    if (!s) return base;
    const num = (v, d) => Number.isFinite(Number(v)) ? Number(v) : d;
    const width = Math.max(1000, num(s.width, base.width));
    const height = Math.max(640, num(s.height, base.height));
    const x = num(s.x, base.x), y = num(s.y, base.y);
    // 显示器拔掉/分辨率变了时别把窗口开到屏幕外：夹回当前工作区。
    const wa = screen.getDisplayMatching({ x, y, width, height }).workArea;
    return {
        x: Math.max(wa.x, Math.min(x, wa.x + wa.width - width)),
        y: Math.max(wa.y, Math.min(y, wa.y + wa.height - height)),
        width, height
    };
};

// ── Windows 11 贴靠布局：自绘标题栏拿不到原生 Snap 飞出菜单，这里给一组等价按钮 ──
onIpc('win-snap', (e, layout) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    const L = String(layout || '');
    if (L === 'maximize') { if (w.isMaximized()) w.unmaximize(); else w.maximize(); return; }
    if (L === 'restore') { w.unmaximize(); return; }
    if (!['left', 'right', 'top', 'bottom', 'tl', 'tr', 'bl', 'br'].includes(L)) return;
    if (w.isMaximized()) w.unmaximize();
    const wa = screen.getDisplayMatching(w.getBounds()).workArea;
    const hw = wa.width / 2, hh = wa.height / 2;
    const boxes = {
        left: [wa.x, wa.y, hw, wa.height], right: [wa.x + hw, wa.y, hw, wa.height],
        top: [wa.x, wa.y, wa.width, hh], bottom: [wa.x, wa.y + hh, wa.width, hh],
        tl: [wa.x, wa.y, hw, hh], tr: [wa.x + hw, wa.y, hw, hh],
        bl: [wa.x, wa.y + hh, hw, hh], br: [wa.x + hw, wa.y + hh, hw, hh]
    };
    const b = boxes[L];
    w.setBounds({ x: Math.round(b[0]), y: Math.round(b[1]), width: Math.round(b[2]), height: Math.round(b[3]) });
});

// 渲染层在导出渲染阶段也推一次任务栏进度（写盘阶段走 sendExportProgress）。
onIpc('taskbar-progress', (e, value) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w || w.isDestroyed()) return;
    const v = Number(value);
    w.setProgressBar(Number.isFinite(v) ? Math.min(1, Math.max(-1, v)) : -1);
});

// ── 自定义标题栏:窗口控制(最小化/最大化切换/关闭)与最大化状态推送 ──
onIpc('win-minimize', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.minimize(); });
onIpc('win-toggle-max', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (!w) return; if (w.isMaximized()) w.unmaximize(); else w.maximize(); });
onIpc('win-toggle-fullscreen', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    w.setFullScreen(!w.isFullScreen());
});
onIpc('win-close', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.close(); });
const wireTitleBar = (win) => {
    const pushMax = () => { if (!win.isDestroyed()) win.webContents.send('win-maximized', win.isMaximized()); };
    win.on('maximize', pushMax);
    win.on('unmaximize', pushMax);
    // 全屏状态也要回推：首页那颗按钮的图标要跟着在「进入/退出全屏」之间切
    const pushFs = () => { if (!win.isDestroyed()) win.webContents.send('win-fullscreen', win.isFullScreen()); };
    win.on('enter-full-screen', pushFs);
    win.on('leave-full-screen', pushFs);
};

const createWindow = () => {
    const savedState = readWindowState();
    const win = new BrowserWindow({
        ...windowStateOptions(savedState),
        minWidth: 1000,
        minHeight: 640,
        title: '清框影 · 照片加框',
        backgroundColor: '#181B1A',
        icon: path.join(__dirname, 'icon.png'),
        show: false,
        autoHideMenuBar: true,
        // 自定义标题栏:Windows 全自绘(frame:false);mac 隐藏原生标题栏但保留红绿灯
        frame: process.platform === 'win32' ? false : true,
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            // preload 只用 contextBridge/ipcRenderer/webUtils,不需要 Node 全权限。
            // 开沙箱后即使渲染层被注入,也拿不到 fs/child_process 这类底层能力。
            sandbox: true,
            // 关掉后台节流：默认值下窗口最小化/被遮挡时，Chromium 把定时器压到 1s
            // 一次、rAF 直接停，攒下的任务在恢复瞬间一起跑，表现为"放后台久了回来就卡死"。
            // 本应用空闲时没有常驻动画（预设墙的惯性滚动是一次性的、帧率测量只跑 3 帧），
            // 关掉节流的代价只有后台仍保持正常调度。
            backgroundThrottling: false
        }
    });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    // 拖文件到窗口任意位置(包括侧栏、参数栏、标题栏)时，没人处理的落点会让 Chromium
    // 默认导航到那个 file:// URL——整个界面被一张图替换，返回还得重启软件。
    // 渲染层已经把整窗拖放接下来了，这里再兜一层：任何导航一律拒绝，外链交系统浏览器。
    win.webContents.on('will-navigate', (e, url) => {
        e.preventDefault();
        if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
    });
    // 页面自身不再允许缩放：Unity 级的「Ctrl+± 把整个界面放大」已经通过菜单让路关掉，
    // 这里再把触控板双指捏合（visual zoom）和可能残留的 zoomFactor 一起归零，
    // 保证缩放只发生在画布上（由渲染层的 zoom 控制）。
    try { win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {}); } catch (_) { /* 旧版无此 API */ }
    win.webContents.on('did-finish-load', () => {
        try { win.webContents.setZoomFactor(1); } catch (_) { /* 忽略 */ }
    });
    wireTitleBar(win);
    // 关窗/退出前落盘；最大化时存 normalBounds，还原后不会"一开就是全屏大"。
    win.on('close', () => writeWindowState(win));
    if (savedState && savedState.maximized) win.maximize();
    win.once('ready-to-show', () => win.show());
    return win;
};

// 应用菜单：两端都显式建。这里的关键不是菜单位置，而是**加速器归属**。
//
// Windows 以前不建菜单，走的是 Electron 默认菜单；默认菜单里 reload / zoomin /
// zoomout / resetzoom 都注册了加速器，于是 Ctrl+0、Ctrl+± 在到达渲染层之前就被
// 菜单吃掉——而且 zoomin/zoomout 做的是 webContents 页面缩放（整个界面变大），
// 图片纹丝不动。这就是「Ctrl+0 适应窗口」一直按不动、Ctrl+加号把 UI 放大的根因。
//
// 因此：① 绝不出现 zoomin / zoomout / resetzoom；② 编辑类项一律
// registerAccelerator:false，把键盘让给渲染层（画布撤销/复制/粘贴都是自己实现的）；
// ③ 刷新与 DevTools 保留加速器，开发期调试还需要它们（Ctrl+R / Ctrl+Shift+R / Ctrl+Shift+I）。
const setupAppMenu = () => {
    const isMac = process.platform === 'darwin';
    // 模板抽在 ./app-menu.js：tools/test-viewport.js 会 require 同一份代码，
    // 真的 setApplicationMenu 到测试窗口上，再发 Ctrl+0/Ctrl+± 验证按键能落到页面。
    // （拒绝 zoomin/zoomout/resetzoom 的理由见该文件头。）
    const template = buildAppMenuTemplate({
        isMac,
        isPackaged: app.isPackaged,
        onOpenRepo: () => shell.openExternal(REPO_URL)
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    if (isMac) {
        app.setAboutPanelOptions({
            applicationName: '清框影',
            applicationVersion: app.getVersion(),
            copyright: 'Copyright © 2026 清框影'
        });
    }
};

app.whenReady().then(() => {
    setupAppMenu();
    protocol.handle('qflocal', async (request) => {
        // 页面是 file://、图片是 qflocal://，两者不同源。渲染端给 <img> 设了
        // crossOrigin='anonymous'（见 renderer/js/qfs-img.js），请求因此走 CORS 模式，
        // 这里必须回 Access-Control-Allow-Origin，否则图片加载失败；
        // 而如果不设 crossOrigin，画布会被污染，getImageData/toBlob 全部 SecurityError
        // （调色、裁切、导出全崩）。两处必须成对存在。
        const CORS = {
            'access-control-allow-origin': '*',
            'cross-origin-resource-policy': 'cross-origin',
            'x-content-type-options': 'nosniff'
        };
        try {
            const u = new URL(request.url);
            const filePath = u.searchParams.get('p');
            if (!filePath) return new Response('Not Found', { status: 404, headers: CORS });
            let real;
            try { real = fs.realpathSync.native(filePath); } catch (e) { return new Response('Not Found', { status: 404, headers: CORS }); }
            const ext = path.extname(real).toLowerCase();
            if (!SERVABLE_IMAGE_EXT.has(ext)) return new Response('Forbidden', { status: 403, headers: CORS });
            // 只服务主进程登记过的图片:文件选择、拖放、剪贴板、封面目录、read-exif。
            if (!servedImagePaths.has(imageKey(real))) return new Response('Forbidden', { status: 403, headers: CORS });
            // RAW:Chromium 完全无法解码,由主进程显影成 JPEG。
            // 参数随 URL 走(&raw=<json>&q=<长边>):同一个文件不同显影参数是不同的 URL,
            // 渲染层换参数只要换 URL 就能拿到新像素,不需要额外的失效通知。
            if (isRaw(real)) {
                let params = {};
                const rawParam = u.searchParams.get('raw');
                if (rawParam) {
                    try { params = JSON.parse(rawParam); } catch (e) { params = {}; }
                }
                const edge = Math.max(0, Number(u.searchParams.get('q')) || 0);
                let crop = null;
                const cropParam = u.searchParams.get('crop');
                if (cropParam) {
                    try { crop = JSON.parse(cropParam); } catch (e) { crop = null; }
                }
                const rotate = Math.max(0, Math.min(3, Math.round(Number(u.searchParams.get('rot')) || 0)));
                try {
                    const out = await developRaw(real, {
                        params, maxEdge: edge, halfSize: edge > 0, crop, rotate
                    });
                    return new Response(out.jpg, {
                        headers: {
                            ...CORS,
                            'content-type': 'image/jpeg',
                            'cache-control': 'no-store',
                            'x-qf-raw-cached': out.cached ? '1' : '0'
                        }
                    });
                } catch (e) {
                    console.warn('[raw] 显影失败:', e && e.message);
                    return new Response('RAW develop failed: ' + (e && e.message), { status: 415, headers: CORS });
                }
            }
            // HEIC/HEIF:Chromium 无法解码,先转成 JPEG 再返回;其他格式保持零拷贝流式读取。
            if (isHeic(real)) {
                try {
                    const jpg = await heicFileToJpeg(real);
                    return new Response(jpg, {
                        headers: { ...CORS, 'content-type': 'image/jpeg' }
                    });
                } catch (e) {
                    console.warn('[heic] 解码失败:', e && e.message);
                    return new Response('HEIC decode failed', { status: 415, headers: CORS });
                }
            }
            const res = await net.fetch(pathToFileURL(real).href);
            const headers = new Headers(res.headers);
            for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
            return new Response(res.body, { status: res.status, headers });
        } catch (e) {
            return new Response('Not Found', { status: 404 });
        }
    });
    cleanupPasteDir();
    cleanupQfsTmpRoot();
    // RAW 显影缓存放在 userData 下:卸载/升级不影响,也不占安装目录。
    try { setRawCacheRoot(path.join(app.getPath('userData'), 'raw-cache')); } catch (e) { /* 极端情况下不缓存 */ }
    createWindow();

    // ── 自动更新：仅打包后（app.isPackaged 且有 app-update.yml）生效；启动静默检查，事件经
    //    webContents 推给渲染进程做 UI。检查更新不再调用 electron-updater 直连 GitHub：
    //    从「Gitee 清单 + 用户指定镜像 + 内置镜像 + GitHub 直连」并发取 update-manifest.json，
    //    先用内置 Ed25519 公钥验签，通过后才读取版本号与安装包 sha512；安装包下载仍走
    //    GitHub 镜像多源测速，下载后按清单 sha512 校验。
    const CHECK_TIMEOUT_MS = 20000;
    const MANIFEST_LATEST_URL = 'https://github.com/lumos-1s/Qing-Frame-Shadow/releases/latest/download/update-manifest.json';
    // 国内检查更新用的签名清单源（公开 Gitee 仓库 raw 固定地址，无需登录；每次发版需用
    // npm run gitee:manifest 更新）。清单即使被改动也会验签失败，这里只影响可达性。
    const GITEE_MANIFEST_URL = 'https://gitee.com/li-jiajun__6/qingframe-update/raw/master/update-manifest.json';
    const withTimeout = (promise, ms, label) => new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`${label}超时（${Math.round(ms / 1000)}s），更新源连接缓慢或不可达，请稍后重试`)),
            ms
        );
        // 原 Promise.race 写法即使 promise 先完成，定时器仍会挂在事件循环里到点才醒。
        // 更新检查每次点都会触发，长此以往会堆一堆空转定时器。
        Promise.resolve(promise).then(
            (v) => { clearTimeout(timer); resolve(v); },
            (e) => { clearTimeout(timer); reject(e); }
        );
    });
    let updateEnabled = false;
    // 已验签的更新信息（结构对齐旧 electron-updater UpdateInfo：{ version, releaseNotes, files[] }）。
    let lastUpdateInfo = null;
    let mirrorInstallerPath = '';
    const UPDATE_CACHE = path.join(app.getPath('userData'), 'update-cache');
    const DOWNLOAD_META = path.join(UPDATE_CACHE, 'downloaded.json');
    const pushUpdater = (type, payload) => {
        try {
            const w = BrowserWindow.getAllWindows()[0];
            if (w && !w.isDestroyed()) w.webContents.send('updater:event', Object.assign({ type }, payload || {}));
        } catch (_) { /* 窗口已关就算了 */ }
    };
    // 已下好并通过校验的安装包记一笔：用户关了应用/重启/重试时不用再下一遍 130MB，
    // 再次打开直接给「立即重启」。quit-and-install 也靠它找回安装包路径。
    const readDownloadMeta = () => {
        try {
            const m = JSON.parse(fs.readFileSync(DOWNLOAD_META, 'utf8'));
            if (m && m.file && m.version && fs.existsSync(m.file)) return m;
        } catch (_) { /* 没有/坏了都当没有 */ }
        return null;
    };
    const writeDownloadMeta = (m) => {
        try {
            fs.mkdirSync(UPDATE_CACHE, { recursive: true });
            fs.writeFileSync(DOWNLOAD_META, JSON.stringify(m));
        } catch (e) { console.warn('[updater] 记录已下载安装包失败(忽略):', e && e.message); }
    };
    const clearDownloadMeta = () => { try { fs.unlinkSync(DOWNLOAD_META); } catch (_) { /* ignore */ } };
    // 更新清单候选地址：Gitee 国内源 + 用户指定镜像 + 内置镜像 + GitHub 直连。清单带签名，
    // 任何来源都必须验签；安装包下载仍按 GitHub 地址走镜像多源。
    const manifestUrlsFor = (configuredMirror) => {
        const mirrors = [];
        if (configuredMirror) mirrors.push(configuredMirror);
        for (const m of MIRROR_PRESETS) if (mirrors.indexOf(m) < 0) mirrors.push(m);
        const urls = [GITEE_MANIFEST_URL];
        for (const u of mirrors.map((m) => mirrorUrlFor(MANIFEST_LATEST_URL, m))) {
            if (urls.indexOf(u) < 0) urls.push(u);
        }
        if (urls.indexOf(MANIFEST_LATEST_URL) < 0) urls.push(MANIFEST_LATEST_URL);
        return urls;
    };
    const checkForUpdatesCore = async () => {
        const mirror = normalizeMirror((loadState().prefs || {}).updateMirror);
        const configured = mirror.ok ? mirror.value : '';
        const res = await fetchSignedManifest({
            urls: manifestUrlsFor(configured),
            publicKeyPem: UPDATE_PUBLIC_KEY_PEM,
            timeoutMs: CHECK_TIMEOUT_MS
        });
        const manifest = res.manifest;
        console.log('[updater] 已验签更新清单 v' + manifest.version + '（来源：' + res.source + '）');
        if (!isNewerVersion(manifest.version, app.getVersion())) {
            lastUpdateInfo = null;
            updateFlow.markNotAvailable();
            pushUpdater('not-available');
            return { ok: true, latest: true };
        }
        const notes = manifest.notes || '';
        const info = {
            version: manifest.version,
            releaseNotes: notes,
            files: manifest.files.map((f) => ({ url: f.name, sha512: f.sha512, size: f.size }))
        };
        lastUpdateInfo = info;
        mirrorInstallerPath = '';
        updateFlow.markAvailable();
        // 这个版本之前已经下好并校验过（用户重启过）→ 直接进入「已下载，立即重启」
        const meta = readDownloadMeta();
        if (meta && String(meta.version) === String(info.version) && meta.sha512 && meta.sha512 === info.files[0].sha512) {
            mirrorInstallerPath = meta.file;
            pushUpdater('downloaded', { viaMirror: true });
            return { ok: true, available: true, version: info.version };
        }
        pushUpdater('available', { version: info.version, releaseNotes: notes });
        return { ok: true, available: true, version: info.version };
    };
    // 「检查到新版 → 才允许下载」的时序守卫见 update-flow.js；check 强制走验签清单。
    const updateFlow = createUpdateFlow({
        check: () => checkForUpdatesCore(),
        timeout: withTimeout,
        timeoutMs: CHECK_TIMEOUT_MS,
        timeoutLabel: '检查更新'
    });
    if (app.isPackaged) {
        // portable 单文件版/未打包开发版不生成 app-update.yml；与旧版行为一致，跳过自动更新。
        const updateYml = path.join(process.resourcesPath, 'app-update.yml');
        if (!fs.existsSync(updateYml)) {
            console.warn('[updater] 未发现 app-update.yml（便携版/开发版），自动更新已跳过');
        } else {
            updateEnabled = true;
            // 启动后延迟静默检查，避免拖慢首屏；失败静默，不打扰首屏。
            // 「自动检查更新」设置：off=从不自动查（仍可手动点），daily=一天最多一次，startup=每次启动
            const prefs0 = loadState().prefs || {};
            if (!shouldAutoCheck(prefs0, Date.now())) {
                console.log('[updater] 按设置跳过本次启动检查:', normalizeAutoCheck(prefs0.autoCheck));
            } else {
                setTimeout(() => {
                    updateFlow.beginCheck();
                    withTimeout(checkForUpdatesCore(), CHECK_TIMEOUT_MS, '检查更新')
                        .then(() => saveState({ prefs: { updateCheckedAt: Date.now() } }))
                        .catch((e) => { console.warn('[updater] 静默检查失败:', friendlyUpdateError(e && e.message)); });
                }, 3000);
            }
        }
    }
    handleIpc('check-for-updates', async () => {
        if (!updateEnabled) return { ok: false, message: '当前版本不支持在线自动更新,请到 GitHub Releases 下载新版' };
        try {
            updateFlow.beginCheck();
            const r = await withTimeout(checkForUpdatesCore(), CHECK_TIMEOUT_MS, '检查更新');
            // 手动查过也算「今天查过了」：daily 档下重启不会再查一次
            try { saveState({ prefs: { updateCheckedAt: Date.now() } }); } catch (_) { /* ignore */ }
            return { ok: true, latest: !!(r && r.latest), version: r && r.version };
        } catch (e) {
            const msg = friendlyUpdateError(e && e.message);
            // 手动点"检查更新"时,超时/失败也要让更新横幅可见并带"重试"按钮
            pushUpdater('error', { message: msg, stage: 'check' });
            return { ok: false, message: msg };
        }
    });

    // 启动时查询：上次是不是已经下好并校验过新安装包（只认比当前版本新的）
    handleIpc('pending-update', () => {
        if (!updateEnabled) return { ok: false };
        const meta = readDownloadMeta();
        if (!meta || !isNewerVersion(meta.version, app.getVersion())) return { ok: false };
        mirrorInstallerPath = meta.file;
        if (!lastUpdateInfo) {
            lastUpdateInfo = {
                version: meta.version,
                path: meta.fileName,
                files: [{ url: meta.fileName, sha512: meta.sha512, size: meta.size }],
                releaseNotes: meta.releaseNotes || ''
            };
        }
        return { ok: true, version: meta.version, releaseNotes: meta.releaseNotes || '' };
    });

    // 多源下载安装包：清单经 Ed25519 验签后得到版本号与 sha512；安装包地址从「用户指定镜像 +
    // 内置镜像 + GitHub 直连」里并发测速择优，一个源失败自动换下一个（已下的 .part 通过 Range
    // 续传），全部下完后按验签清单里的 sha512 校验，对不上就丢弃换源。
    const downloadUpdatePackage = async (configuredMirror) => {
        const info = lastUpdateInfo;
        const file = info && Array.isArray(info.files) ? info.files[0] : null;
        if (!info || !file || !file.sha512) throw new Error('更新清单缺少安装包校验值');
        const fileName = path.basename(String(file.url || info.path || '')) || ('Qingframe-Setup-' + info.version + '.exe');
        const original = releaseAssetUrl({ owner: 'lumos-1s', repo: 'Qing-Frame-Shadow', version: info.version, file: fileName });
        const dest = path.join(UPDATE_CACHE, fileName);
        const remember = () => {
            mirrorInstallerPath = dest;
            const notes = (typeof info.releaseNotes === 'string' || Array.isArray(info.releaseNotes))
                ? info.releaseNotes : (info.releaseNotesString || '');
            writeDownloadMeta({
                version: String(info.version || ''), file: dest, fileName,
                sha512: file.sha512, size: Number(file.size) || 0,
                releaseNotes: notes, downloadedAt: Date.now()
            });
        };
        // 上次已经下好且校验通过（重启/重试时不用再下一遍 130MB）
        if (fs.existsSync(dest)) {
            try {
                if (await sha512Base64(dest) === String(file.sha512)) {
                    remember();
                    console.log('[updater] 复用已下载安装包:', dest);
                    pushUpdater('downloaded', { viaMirror: true });
                    return true;
                }
            } catch (_) { /* 读不了就重下 */ }
        }
        const mirrors = [];
        if (configuredMirror) mirrors.push(configuredMirror);
        for (const m of MIRROR_PRESETS) if (mirrors.indexOf(m) < 0) mirrors.push(m);
        console.log('[updater] 候选下载源测速中：镜像 ' + mirrors.length + ' 个 + GitHub 直连…');
        const ordered = await rankSources(original, mirrors);
        console.log('[updater] 下载源顺序:', ordered.join('  '));
        await downloadVerified({
            urls: ordered, sha512: file.sha512, dest, total: Number(file.size) || 0,
            onProgress: (p) => pushUpdater('progress', { percent: p.percent, speed: p.bytesPerSecond })
        });
        remember();
        console.log('[updater] 安装包下载完成并通过校验:', dest);
        // 应用自管下载通道不会自动 emit update-downloaded；补这一发让横幅从「下载中」切到「立即重启」。
        pushUpdater('downloaded', { viaMirror: true });
        return true;
    };

    handleIpc('start-update-download', async () => {
        if (!updateEnabled) return { ok: false, message: '当前版本不支持在线自动更新,请到 GitHub Releases 下载新版' };
        if (!updateFlow.tryBeginDownload()) return { ok: true, alreadyRunning: true }; // 连点：第一发已在跑，不弹错
        try {
            // 手上还没有「检查到的新版」（启动检查失败/超时等）时先补一次验签清单检查。
            const ready = await updateFlow.ensureReady();
            if (!ready.ok) return ready;
            // 先让横幅进入"下载中"状态
            pushUpdater('progress', { percent: 0, speed: 0 });
            const mirror = normalizeMirror((loadState().prefs || {}).updateMirror);
            const configured = mirror.ok ? mirror.value : '';
            await downloadUpdatePackage(configured);
            return { ok: true, viaMirror: true };
        } catch (e) {
            // 任何下载异常都折成 {ok:false, message} 返回，不让 IPC 裸抛到渲染层弹「异步错误」
            console.warn('[updater] 下载失败:', e && e.message);
            return updateFlow.fail(e);
        } finally {
            updateFlow.endDownload();
        }
    });
    handleIpc('quit-and-install', () => {
        // 下载好的安装包由主进程静默安装（/S）再退出；没有可用安装包时退回 available 让用户重下。
        if (!mirrorInstallerPath) return { ok: false, message: '更新安装包尚未下载完成' };
        let spawned = false;
        try {
            if (!fs.existsSync(mirrorInstallerPath)) throw new Error('安装包已被清理');
            const { spawn } = require('child_process');
            spawn(mirrorInstallerPath, ['/S'], { detached: true, stdio: 'ignore' }).unref();
            spawned = true;
        } catch (e) { console.warn('[updater] 静默安装失败:', e && e.message); }
        if (spawned) {
            setTimeout(() => app.quit(), 200);
            return { ok: true, viaMirror: true };
        }
        mirrorInstallerPath = '';
        clearDownloadMeta();
        console.warn('[updater] 安装包不可用，退回重新下载');
        pushUpdater('available', {
            version: lastUpdateInfo && lastUpdateInfo.version,
            releaseNotes: lastUpdateInfo && (lastUpdateInfo.releaseNotes || lastUpdateInfo.releaseNotesString)
        });
        return { ok: false, message: '更新安装包不可用，请重新下载更新' };
    });

    // 更新下载源（空 = 自动选源：内置镜像测速 + GitHub 直连兜底）。
    // 只允许 http(s)，http 仅限本机，其余一律拒绝。
    handleIpc('set-update-mirror', (_e, raw) => {
        const r = normalizeMirror(raw);
        if (!r.ok) return { ok: false, error: r.error, mirror: '' };
        saveState({ prefs: { updateMirror: r.value } });
        return { ok: true, mirror: r.value };
    });

});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

handleIpc('load-acr-tables', () => {
    try {
        const raw = fs.readFileSync(ACR_TABLES_PATH);
        if (raw.length < 10 || raw.slice(0, 4).toString('ascii') !== 'CRT4') return null;
        const planes = zlib.inflateSync(raw.slice(10));
        return {
            size: raw.readUInt16LE(4), count: raw.readUInt16LE(6), step: raw.readUInt16LE(8),
            data: planes.buffer.slice(planes.byteOffset, planes.byteOffset + planes.byteLength)
        };
    } catch (_) { return null; }
});
handleIpc('load-acr-shadows', () => {
    try {
        const raw = fs.readFileSync(ACR_SHADOWS_PATH);
        if (raw.length < 34 || raw.slice(0, 4).toString('ascii') !== 'CRS2') return null;
        return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    } catch (_) { return null; }
});
handleIpc('list-presets', () => {
    try {
        if (!fs.existsSync(PRESETS_DIR)) return [];
        return fs.readdirSync(PRESETS_DIR)
            .filter(f => f.endsWith('.json'))
            .map(f => f.replace(/\.json$/, ''));
    } catch (e) { return []; }
});

// ── 诊断日志:应用信息 + 渲染层操作日志导出(报 bug 时一键提供,同 yt-dlp --verbose 思路) ──
handleIpc('get-app-info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    // electron-builder 的 portable 目标会注入这两个变量;安装版/开发版没有
    portable: !!(process.env.PORTABLE_EXECUTABLE_DIR || process.env.PORTABLE_EXECUTABLE_FILE),
    osRelease: os.release(),
    userData: app.getPath('userData'),
    appPath: app.getAppPath()
}));

// 关于页只允许打开本项目 GitHub 链接,避免渲染进程拿到任意 openExternal 能力。
// 路径必须正好是仓库主页或以 / 结尾,防止 "Qing-Frame-Shadow-xxx" 一类前缀误匹配。
handleIpc('open-external', async (_e, url) => {
    try {
        const u = new URL(String(url));
        const pathOk = u.pathname === REPO_PATH || u.pathname.startsWith(REPO_PATH + '/');
        if (u.protocol !== 'https:' || u.hostname !== 'github.com' || !pathOk) {
            return { ok: false, message: '不允许的链接' };
        }
        await shell.openExternal(u.toString());
        return { ok: true };
    } catch (e) { return { ok: false, message: e && e.message }; }
});

handleIpc('open-data-dir', async () => {
    try {
        const p = app.getPath('userData');
        const err = await shell.openPath(p);
        return err ? { ok: false, message: err } : { ok: true, path: p };
    } catch (e) { return { ok: false, message: e && e.message }; }
});

// ── 预设墙封面：允许用户自备图片覆盖内置封面 ──
// 约定：userData/wall-covers/<预设名>.webp|jpg|jpeg|png，文件名与预设名一致（如「圆角卡片.webp」）。
// 只读文件名映射，不复制、不改内置资源；删掉文件即恢复原封面。
const wallCoversDir = () => path.join(app.getPath('userData'), 'wall-covers');
handleIpc('list-wall-covers', async () => {
    try {
        const dir = wallCoversDir();
        const names = await fs.promises.readdir(dir);
        const out = {};
        for (const n of names) {
            const ext = path.extname(n).toLowerCase();
            if (!['.webp', '.jpg', '.jpeg', '.png'].includes(ext)) continue;
            const cover = path.join(dir, n);
            allowImagePath(cover);
            // 带上 mtime 当版本号：渲染端只在文件真的变了时才换 <img src> 的 URL。
            // 之前用的是「每次扫描取当前时间戳」，于是每次开墙 / 窗口聚焦 / 切换无限·有限
            // 都会让所有自定义封面换 URL → 重新读盘 + 重新解码，卡片肉眼可见地闪一下。
            let mtime = 0;
            try { mtime = Math.round((await fs.promises.stat(cover)).mtimeMs) || 0; } catch (_) { mtime = 0; }
            out[path.basename(n, ext)] = { path: cover, mtime };
        }
        return out;
    } catch (e) {
        return {};   // 目录不存在 = 没有自定义封面
    }
});
handleIpc('open-wall-covers-dir', async () => {
    try {
        const dir = wallCoversDir();
        await fs.promises.mkdir(dir, { recursive: true });
        const err = await shell.openPath(dir);
        return err ? { ok: false, message: err, path: dir } : { ok: true, path: dir };
    } catch (e) { return { ok: false, message: e && e.message }; }
});

// 点卡片换封面：弹选图 → 自动按预设名落盘。
// 老流程要用户自己在文件夹里新建「预设名.jpg」，中文名 + 括号 + 空格，几乎没人能一次对上；
// 现在文件名由预设名直接给出，用户只需要选图。
const WALL_COVER_EXT = ['.webp', '.jpg', '.jpeg', '.png'];
const WALL_COVER_MAX_BYTES = 40 * 1024 * 1024;
// 只挡路径分隔符与控制字符，中文/空格/括号原样保留 —— 这个名字要和 list-wall-covers 的键一致。
// 用 \p{Cc}（控制字符类）而不是 \x00-\x1f 字面量：后者会触发 no-control-regex。
const wallCoverBase = (name) => String(name || '').replace(/[\\/:*?"<>|\p{Cc}]/gu, '').trim().slice(0, 80);

// 删掉一张封面文件。封面可能正被渲染进程显示（Chromium 还攥着句柄），
// unlink 会 EPERM；这时退一步改成「改名藏起来」——list-wall-covers 只认图片扩展名，
// 改名后这张图在应用里就等于没了，不耽误用户「恢复默认」。
const removeWallCoverFile = async (full) => {
    try { await fs.promises.unlink(full); return true; }
    catch (_) {
        if (full.endsWith('.off')) return false;   // 已经是藏起来的残骸，别再叠后缀
        try { await fs.promises.rename(full, full + '.off'); return true; } catch (_) { return false; }
    }
};

handleIpc('pick-wall-cover', async (e, name, filePath) => {
    if (!isTrustedFrame(e)) return BLOCKED;
    const base = wallCoverBase(name);
    if (!base) return { ok: false, message: '预设名无效' };
    try {
        let src = filePath ? String(filePath) : '';
        if (!src) {
            const win = BrowserWindow.fromWebContents(e.sender);
            const { canceled, filePaths } = await dialog.showOpenDialog(win, {
                title: '给「' + base + '」选一张封面',
                filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
                properties: ['openFile']
            });
            if (canceled || !filePaths.length) return { ok: false, canceled: true };
            src = filePaths[0];
        }
        const st = await fs.promises.stat(src);
        if (!st.isFile()) return { ok: false, message: '不是文件' };
        if (st.size > WALL_COVER_MAX_BYTES) return { ok: false, message: '图片超过 40MB，换一张小点的' };
        // 扩展名可以骗人：真能解码才算图片，否则墙上一格永远空白
        if (nativeImage.createFromPath(src).isEmpty()) return { ok: false, message: '这张图读不出来，换一张试试' };
        const ext = path.extname(src).toLowerCase();
        const dir = wallCoversDir();
        await fs.promises.mkdir(dir, { recursive: true });
        // 先删同名旧封面（含改名藏起来的 .off 残留）：一个预设只留一张，
        // 否则两张都叫「圆角卡片」，list-wall-covers 的键会互相覆盖，用户看到哪张全凭 readdir 顺序。
        // 用 startsWith(base + '.') 而不是比对 basename：「圆角卡片」不会误伤「圆角卡片（浅）」。
        const olds = await fs.promises.readdir(dir).catch(() => []);
        for (const n of olds) {
            if (!n.startsWith(base + '.')) continue;
            await removeWallCoverFile(path.join(dir, n));
        }
        const dest = path.join(dir, base + ext);
        await fs.promises.copyFile(src, dest);
        allowImagePath(dest);
        return { ok: true, path: dest, name: base };
    } catch (err) { return { ok: false, message: err && err.message }; }
});

handleIpc('clear-wall-cover', async (e, name) => {
    if (!isTrustedFrame(e)) return BLOCKED;
    const base = wallCoverBase(name);
    if (!base) return { ok: false, message: '预设名无效' };
    try {
        const dir = wallCoversDir();
        let removed = 0;
        const names = await fs.promises.readdir(dir).catch(() => []);
        for (const n of names) {
            // 先只认图片；`.off` 是改名藏起来的旧封面，也一并清掉
            const oe = path.extname(n).toLowerCase();
            const isPic = WALL_COVER_EXT.includes(oe);
            const isHidden = n.endsWith('.off');
            if (!isPic && !isHidden) continue;
            if (!n.startsWith(base + '.')) continue;
            if (await removeWallCoverFile(path.join(dir, n))) { if (isPic) removed++; }
        }
        return { ok: true, removed };
    } catch (err) { return { ok: false, message: err && err.message }; }
});
// 导出完成后在资源管理器中显示文件/目录(不再只显示一串路径文本)
handleIpc('show-item-in-folder', (_e, p) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        if (!p) return { ok: false };
        const stat = fs.statSync(p);
        if (stat.isDirectory()) { shell.openPath(p); return { ok: true, opened: 'dir' }; }
        shell.showItemInFolder(p);
        return { ok: true, opened: 'file' };
    } catch (e) { return { ok: false, message: e && e.message }; }
});

// 复制文本到剪贴板:关于页诊断信息优先走这里,避免 file:// 下 navigator.clipboard
// 权限差异导致复制失败。限制 2MB,防止误传超大内容卡住主进程。
handleIpc('copy-text', (_e, text) => {
    try {
        const s = String(text || '');
        if (s.length > 2 * 1024 * 1024) return { ok: false, message: '文本过大' };
        clipboard.writeText(s);
        return { ok: true };
    } catch (e) { return { ok: false, message: e && e.message }; }
});

// 复制当前画布到系统剪贴板。只接受 data URL:渲染进程不能直接 require electron,
// 由预加载脚本的 copyImage 通道接入。返回实际像素尺寸,供界面提示用。
handleIpc('copy-image', (_e, dataUrl) => {
    try {
        if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
            return { ok: false, message: '图片数据无效' };
        }
        const img = nativeImage.createFromDataURL(dataUrl);
        if (img.isEmpty()) return { ok: false, message: '图片解码失败' };
        clipboard.writeImage(img);
        const size = img.getSize();
        return { ok: true, width: size.width, height: size.height };
    } catch (e) { return { ok: false, message: e && e.message }; }
});

handleIpc('save-diagnostics', async (_e, text) => {
    try {
        const r = await dialog.showSaveDialog({
            title: '保存诊断日志',
            defaultPath: path.join(app.getPath('documents'), '清框影诊断日志.txt'),
            filters: [{ name: '文本文件', extensions: ['txt'] }]
        });
        if (r.canceled || !r.filePath) return { ok: false, canceled: true };
        fs.writeFileSync(r.filePath, String(text || ''), 'utf-8');
        return { ok: true, path: r.filePath };
    } catch (e) { return { ok: false, message: e && e.message }; }
});

handleIpc('load-preset', (_e, name) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        // 预设名来自渲染层：只允许作为单个文件名使用，不能让 ../ 读到目录外。
        const safe = safeLeafName(name, '');
        if (!safe) return null;
        const p = resolveInside(PRESETS_DIR, safe + '.json');
        if (!p || !fs.existsSync(p)) return null;
        return JSON.parse(fs.readFileSync(p, 'utf-8'));
    } catch (e) { return null; }
});

// ── AI 边框协作：agent 与面板共享 userData/frames/*.json ──
// 放 userData 而非 shared/：后者进 asar 只读，agent 写不进去。
const fsEnsureDir = (d) => { try { fs.mkdirSync(d, { recursive: true }); } catch (_) { /* 忽略：建不出时后续读写会报错 */ } return d; };
const framePath = (name) => {
    const safe = safeLeafName(name, '');
    return safe ? resolveInside(FRAMES_DIR, safe.endsWith('.json') ? safe : safe + '.json') : null;
};
handleIpc('frames:list', () => {
    try {
        fsEnsureDir(FRAMES_DIR);
        return fs.readdirSync(FRAMES_DIR).filter((f) => f.toLowerCase().endsWith('.json')).sort();
    } catch (_) { return []; }
});
handleIpc('frames:read', (_e, name) => {
    try {
        const p = framePath(name);
        if (!p || !fs.existsSync(p)) return null;
        return { name: path.basename(p), text: fs.readFileSync(p, 'utf8') };
    } catch (_) { return null; }
});
handleIpc('frames:save', (_e, name, text) => {
    try {
        const p = framePath(name);
        if (!p) return { ok: false, message: '文件名不合法' };
        JSON.parse(String(text || '')); // 存前校验，坏 JSON 不落盘
        fsEnsureDir(FRAMES_DIR);
        fs.writeFileSync(p, String(text || ''), 'utf8');
        return { ok: true, name: path.basename(p) };
    } catch (e) { return { ok: false, message: e && e.message }; }
});
handleIpc('frames:dir', () => ({ path: FRAMES_DIR }));
handleIpc('frames:remove', (_e, name) => {
    try {
        const p = framePath(name);
        if (!p) return { ok: false };
        if (fs.existsSync(p)) fs.unlinkSync(p);
        return { ok: true };
    } catch (e) { return { ok: false, message: e.message }; }
});
handleIpc('frames:skill', () => {
    // SKILL.md 在仓库根/frames；打包后在 asar 内的同名相对位置。
    try {
        const p = path.join(__dirname, '..', '..', 'frames', 'SKILL.md');
        return { ok: true, text: fs.readFileSync(p, 'utf8') };
    } catch (e) { return { ok: false, text: '', message: e.message }; }
});
handleIpc('frames:openDir', () => { try { fsEnsureDir(FRAMES_DIR); shell.openPath(FRAMES_DIR); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; } });
// 目录变化推送：外部 agent 改文件 → 面板提示重载。fs.watch 结果去重（写一次会来多个事件）。
let framesWatcher = null;
handleIpc('frames:watch', () => {
    try {
        fsEnsureDir(FRAMES_DIR);
        if (!framesWatcher) {
            framesWatcher = fs.watch(FRAMES_DIR, (event, filename) => {
                for (const win of BrowserWindow.getAllWindows()) {
                    if (!win.isDestroyed()) win.webContents.send('frames-changed', { event, name: String(filename || '') });
                }
            });
        }
        return { ok: true, path: FRAMES_DIR };
    } catch (err) { return { ok: false, message: err && err.message }; }
});

// ── 本机编程助手接入（ACP 长会话；流式事件推给渲染层）──
handleIpc('agent:detect', () => localAgent.detect());
handleIpc('agent:start', async (_e, id, skillText, rules) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    const skill = String(skillText || '');
    const guide = String(rules || '');
    return localAgent.start(String(id || ''), FRAMES_DIR, skill, guide);
});
handleIpc('agent:prompt', async (_e, key, text) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    const sender = _e.sender;
    return localAgent.prompt(String(key || ''), String(text || ''), (update) => {
        try {
            if (!sender.isDestroyed()) sender.send('agent-event', { key: String(key || ''), update });
        } catch (_) { /* 窗口已关 */ }
    });
});
handleIpc('agent:cancel', (_e, key) => { if (isTrustedFrame(_e)) localAgent.cancel(String(key || '')); });
handleIpc('agent:setModel', async (_e, key, modelId, value) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    return localAgent.setModel(String(key || ''), String(modelId || 'model'), String(value || ''));
});
handleIpc('agent:close', (_e, key) => { if (isTrustedFrame(_e)) localAgent.close(String(key || '')); });

// ── API 通道（OpenAI 兼容）：不依赖本机装 CLI ──
// 密钥只在主进程里待着；渲染层只拿到结果文本。
function aiCfg(payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
    return {
        baseUrl: str(p.baseUrl, 500),
        apiKey: str(p.apiKey, 400),
        model: str(p.model, 200),
        // 出图用的是另一个模型名。以前这里把它丢了、再拿对话模型名顶上，
        // 结果所有配置都「看起来对」却必然 404。
        imageModel: str(p.imageModel, 200),
        temperature: Number(p.temperature),
        maxTokens: Number(p.maxTokens),
        timeout: Number(p.timeout)
    };
}
handleIpc('ai:chat', async (_e, cfg, messages) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    return aiProvider.chat(aiCfg(cfg), messages);
});
handleIpc('ai:models', async (_e, cfg) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    return aiProvider.models(aiCfg(cfg));
});
// 纸刊成品导入：写到 userData，不弹保存框；再让渲染层走 collect-images 进正常导入链
handleIpc('zine:import', async (_e, dataUrl, filename) => {
    if (!isTrustedFrame(_e)) return { ok: false, error: '来源不受信' };
    const m = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(String(dataUrl || ''));
    if (!m) return { ok: false, error: '不是可识别的图片数据' };
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 64 * 1024 * 1024) return { ok: false, error: '图片过大或为空' };
    const dir = path.join(app.getPath('userData'), 'zine-imports');
    try {
        fs.mkdirSync(dir, { recursive: true });
        const base = String(filename || 'zine').replace(/[^\w\u4e00-\u9fa5-]/g, '_').slice(0, 80) || 'zine';
        const fp = freeFilePath(dir, base + '.png');
        fs.writeFileSync(fp, ensurePngSrgb(buf));
        allowImagePath(fp);
        return { ok: true, path: fp };
    } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
    }
});
// 纸刊图像生成：Key 只在主进程，参考图由渲染层以 data URL 传入，不写盘
handleIpc('ai:image', async (_e, cfg, params) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    // 图像模型名由 ai-provider 自己挑（imageModel 优先，其次看对话模型名像不像画图模型），
    // 这里不要拿 model 去覆盖它——覆盖掉就再也分不清「用户填的是图像模型」还是「对话模型」。
    const c = aiCfg(cfg);
    const p = params && typeof params === 'object' ? params : {};
    p.source = typeof p.source === 'string' ? p.source.slice(0, 24 * 1024 * 1024) : '';
    return aiProvider.image(c, p);
});
app.on('before-quit', () => localAgent.closeAll());
// 保留一次性命令入口（没有 ACP 适配器时的降级）
handleIpc('agent:run', (_e, id, promptText) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    return localAgent.run(String(id || ''), String(promptText || ''), FRAMES_DIR);
});

// 启动时要读全部预设:原来 list-presets + 逐个 load-preset = 78 次 IPC 往返,每次都在主进程
// 做一次 existsSync + readFileSync 且串行。合并成一次往返,盘上并发读。
handleIpc('load-all-presets', async () => {
    try {
        if (!fs.existsSync(PRESETS_DIR)) return [];
        const names = fs.readdirSync(PRESETS_DIR)
            .filter(f => f.endsWith('.json'))
            .map(f => f.replace(/\.json$/, ''));
        const list = await Promise.all(names.map(async (name) => {
            try {
                const txt = await fs.promises.readFile(path.join(PRESETS_DIR, name + '.json'), 'utf-8');
                return { name, data: JSON.parse(txt) };
            } catch (e) { return null; }
        }));
        return list.filter(Boolean);
    } catch (e) { return []; }
});

// 扩展名 → MIME(src/main/image-mime.js,独立成模块便于纯 node 验证)
const { imageMimeOf } = require('./image-mime');
const readImagesAsDataUrls = (dir, exts) => {
    try {
        if (!fs.existsSync(dir)) return [];
        return fs.readdirSync(dir)
            .filter(f => exts.some(ext => f.toLowerCase().endsWith(ext)))
            .map(f => {
                const full = path.join(dir, f);
                const buf = fs.readFileSync(full);
                return { name: f.replace(/\.\w+$/, ''), dataUrl: `data:${imageMimeOf(f)};base64,${buf.toString('base64')}` };
            });
    } catch (e) { return []; }
};

// 静态资源进程内缓存:品牌logo/纹理/标记都是只读资源,每次启动重复读盘+base64 是启动慢的主因之一。
// 失效策略:按目录内每个文件的 mtime 做摘要,任何文件增删/修改都会触发重建(代价只是几十次 stat)。
const _staticCache = new Map();
const cachedImages = (key, dir, exts) => {
    let sig = '';
    try {
        sig = fs.readdirSync(dir)
            .map(f => f + ':' + fs.statSync(path.join(dir, f)).mtimeMs)
            .sort().join('|');
    } catch (_) { sig = 'missing'; }
    const c = _staticCache.get(key);
    if (c && c.sig === sig) return c.data;
    const data = readImagesAsDataUrls(dir, exts);
    _staticCache.set(key, { sig, data });
    return data;
};
const LOGO_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];
// 机型卡片：内置 + 用户自建两处合并。模板里的 image 层 src 在这里换成渲染层能直接加载的地址
// （内置走同源相对路径，用户素材走 qflocal 并登记白名单），渲染层拿到就能套用。
const qfSrcOf = (abs) => 'qflocal://local/?p=' + encodeURIComponent(abs);

// 内置机型在安装目录里。开发者模式下删除/重框直接改文件；
// 打包后 asar 只读时，删除退回 userData 的隐藏清单，读取时跳过，点「恢复」清空即可。
const DEVICE_HIDDEN_FILE = path.join(USER_DEVICES_DIR, '_hidden.json');

function readHiddenDevices() {
    try {
        const arr = JSON.parse(fs.readFileSync(DEVICE_HIDDEN_FILE, 'utf8'));
        return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
    } catch (_) { return []; }
}

function writeHiddenDevices(list) {
    try {
        fs.mkdirSync(USER_DEVICES_DIR, { recursive: true });
        fs.writeFileSync(DEVICE_HIDDEN_FILE, JSON.stringify(list));
        return true;
    } catch (_) { return false; }
}

// 机型列表的卡片只有 54px 高，却一直在解码原素材：自建素材是按原图尺寸存的
// （手机拍的 4000×3000 一张解码就是 48MB），导入十几台之后侧栏切换会明显卡。
// 这里给每张素材配一份 200px 缩略图，列表只加载它；素材本身不动——
// 8192 纸面导出时机身要 6500px 宽，把素材缩了成品就糊了。
// 缩略图固定用「原件」（-src.png：抠好底、屏幕没挖洞）来缩：列表/侧栏只是认机型，
// 屏幕处应当显示导入原图里的完整屏幕，而不是透出底下的透明洞。没有原件的旧素材才退回挖洞素材。
// 原件的 mtime 也参与过期判断：重框会同时重写素材与原件，任何一张变新都得重缩。
const DEVICE_THUMB_EDGE = 200;
// 缩略图缓存版本：2 起从原件生成。自建机型的旧缓存（挖洞素材缩的）一次性清掉重建。
// 内置机型的缩略图随仓库/安装包一起更新，不在这里清（打包后目录只读）。
const THUMB_CACHE_VER = 2;
function purgeOldThumbs(dir) {
    const marker = path.join(dir, '_thumb.version');
    try {
        if (Number(fs.readFileSync(marker, 'utf8').trim()) >= THUMB_CACHE_VER) return;
    } catch (_) { /* 首次运行或旧版本没有标记 */ }
    try {
        for (const f of fs.readdirSync(dir)) {
            if (/-thumb\.png$/i.test(f)) fs.unlinkSync(path.join(dir, f));
        }
        fs.writeFileSync(marker, String(THUMB_CACHE_VER));
    } catch (_) { /* 目录还不存在/不可写：下次再补 */ }
}
// 机型原件（抠好底、屏幕没挖洞）的路径：优先 -src.png（重框落盘），否则 -src.webp（内置素材）。
function deviceOriginPath(dir, stem) {
    for (const name of [stem + '-src.png', stem + '-src.webp']) {
        const p = path.join(dir, name);
        if (fs.existsSync(p)) return p;
    }
    return '';
}

function deviceThumbOf(file, custom) {
    if (!file) return '';
    const stem = file.replace(/\.[^.]+$/, '');
    const out = stem + '-thumb.png';
    // 内置素材已改存 .webp；重框落盘的原件是 .png。两者都认，优先新写的 png。
    const origin = deviceOriginPath(path.dirname(file), stem);
    let from = file;
    let originMtime = 0;
    if (origin) {
        try {
            const st = fs.statSync(origin);
            if (st.size > 0) { from = origin; originMtime = st.mtimeMs; }
        } catch (_) { /* 没有原件，退回挖洞素材 */ }
    }
    try {
        const src = fs.statSync(file), dst = fs.statSync(out);
        // 素材/原件被重框覆盖过（mtime 更新）就重新生成：缩略图比来源旧一律算过期。
        if (dst.size > 0) {
            if (dst.mtimeMs >= Math.max(src.mtimeMs, originMtime)) return custom ? allowImagePath(out) : out;
            // 原件是 .webp（nativeImage 解码不了）而缩略图已在盘上：沿用现有缩略图，
            // 别因为打包后 mtime 对不齐就退回去加载整张 500KB 素材。
            if (origin && /\.webp$/i.test(origin)) return custom ? allowImagePath(out) : out;
        }
    } catch (_) { /* 还没生成过 */ }
    try {
        let im = nativeImage.createFromPath(from);
        // Electron nativeImage 只认 PNG/JPEG，不认 WebP：from 是 .webp 原件（内置素材）时会读空。
        // 先退回 PNG 主素材（重框后的 png）；两者都是 webp 时返回 ''，由调用方回退整张素材。
        if (im.isEmpty() && from !== file && !/\.webp$/i.test(file)) im = nativeImage.createFromPath(file);
        if (im.isEmpty()) return '';
        const s = im.getSize();
        const edge = Math.max(s.width, s.height);
        if (!edge) return '';
        const k = Math.min(1, DEVICE_THUMB_EDGE / edge);
        const small = k < .999
            ? im.resize({
                width: Math.max(1, Math.round(s.width * k)),
                height: Math.max(1, Math.round(s.height * k)),
                quality: 'good'
            })
            : im;
        fs.writeFileSync(out, small.toPNG());
        return custom ? allowImagePath(out) : out;
    } catch (_) {
        // 打包后内置目录只读、SVG 解不出来：回退原素材，列表照常能用，只是没省下内存。
        return '';
    }
}

// 孤儿素材：JSON 被手删 / 损坏之后，目录里那批 png 再没人引用。
// 用户清理磁盘时确实会直接删文件（这里被删过两次），留下的就是这些。
// 判定必须按「谁真的在用」：同机身组共用一张 png，删掉组里一台时那张图
// 还挂在另外两台上，不能算孤儿。
function findOrphanAssets(dirs, devices) {
    const used = new Set();
    const addBase = (p) => {
        if (!p) return;
        let s = String(p);
        if (/^qflocal:/i.test(s)) {
            try { s = decodeURIComponent(s.split('?p=')[1] || s.split('p=')[1] || ''); } catch (_) { /* 保留原串 */ }
        }
        const m = s.match(/([^/\\]+)$/);
        if (m) used.add(m[1].replace(/\.[^.]+$/, '').toLowerCase());
    };
    for (const d of devices || []) {
        addBase(d.asset);
        if (d.source) addBase(d.source);
    }
    const out = [];
    for (const dir of dirs) {
        let files = [];
        try { files = fs.readdirSync(dir); } catch (_) { continue; }
        for (const f of files) {
            if (!/\.(png|jpe?g|webp|svg)$/i.test(f)) continue;
            const stem = f.replace(/\.[^.]+$/, '');
            if (/-thumb$/i.test(stem)) continue;          // 自己生成的缓存，不算素材
            const base = stem.replace(/-src$/i, '');
            if (used.has(base.toLowerCase()) || used.has(stem.toLowerCase())) continue;
            // 有同名 JSON 说明这台机器还在（只是这次没载入），别误报成孤儿
            if (fs.existsSync(path.join(dir, base + '.json'))) continue;
            let bytes = 0;
            try { bytes = fs.statSync(path.join(dir, f)).size; } catch (_) { /* 刚被删 */ }
            out.push({ dir: dir === DEVICES_DIR ? 'builtin' : 'user', file: f, base, bytes });
        }
    }
    return out;
}

// issues 收集坏条目：以前解析失败只是 continue，用户看到的是「机型凭空消失」，
// 既不知道发生了什么也修不了。现在把跳过的原因一起带回渲染层，列表底部给入口。
function readDeviceLib(dir, custom, hidden, stacks, issues) {
    const out = [];
    const where = custom ? 'user' : 'builtin';
    const report = (o) => { if (issues) issues.push(Object.assign({ dir: where }, o)); };
    // 不能在这里清空 stacks：list-devices 会先读内置、再读自建，
    // 清空会把内置里刚收集到的上下拼变体丢掉，A6400 这类内置机型就永远没有「版式」按钮。
    // 自建机型目录的缩略图缓存一次性换代：旧缓存是从挖了洞的素材缩的，列表上屏幕是空的。
    if (custom) purgeOldThumbs(dir);
    let files = [];
    try { files = fs.readdirSync(dir); } catch (_) { return out; }
    for (const f of files) {
        if (!/\.json$/i.test(f)) continue;
        const id = f.replace(/\.json$/i, '');
        if (id.startsWith('_')) continue;
        if (!custom && hidden && hidden.indexOf(id) >= 0) continue;
        let tpl = null;
        try { tpl = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) {
            report({ id, kind: 'json', name: id, file: f });
            continue;
        }
        const layers = Array.isArray(tpl.layers) ? tpl.layers
            : (Array.isArray(tpl.aiLayers) ? tpl.aiLayers : null);
        if (!layers || !layers.some((l) => l && l.type === 'photo')) {
            report({ id, kind: 'layout', name: String(tpl.templateName || id), file: f });
            continue;
        }
        // 素材可能是 PNG（截图）也可能是我手绘的 SVG，按存在的那种取。
        // 优先信模板里 image 层写的那张：版式变体（sony-a6400-stack）与素材同名不同
        // （sony-a6400.png），按 id 硬找会落空，机身就整个不见了。
        let file = '';
        const hinted = layers.filter((l) => l && l.type === 'image' && l.src).map((l) => l.src)[0] || '';
        if (hinted && /^assets\/devices\//.test(hinted)) {
            const cand = path.join(dir, path.basename(hinted));
            if (fs.existsSync(cand)) file = cand;
        }
        if (!file) {
            for (const ext of ['.png', '.svg', '.webp', '.jpg', '.jpeg']) {
                const p = path.join(dir, id + ext);
                if (fs.existsSync(p)) { file = p; break; }
            }
        }
        const real = file ? (custom ? allowImagePath(file) : file) : null;
        const rel = file ? 'assets/devices/' + path.basename(file) : '';
        // 没有素材文件：模板还在、图没了（清理磁盘 / 杀毒隔离 / 手删）。
        // 仍然返回这张卡（模板留着，套用时能报错而不是崩），但标成 broken，
        // 列表上写「缺素材」——不这样的话它只是一张点不动的空卡，也从体检入口里消失。
        if (!file) report({ id, kind: 'asset', name: String(tpl.templateName || id), base: id });
        // 素材原始尺寸：渲染层要把「上下拼」版式算出来，得知道机身宽高比
        // 只读 PNG/JPEG 文件头取宽高：nativeImage.createFromPath 会把整张图同步解码，
        // 机型库长到 200MB 后光这一步就能卡住主进程一两秒（启动、每次刷新都重来一遍）。
        let size = null;
        if (file) {
            try {
                const dim = imageSize(file);
                if (dim && dim.width && dim.height) size = { w: dim.width, h: dim.height };
            } catch (_) { size = null; }
        }
        // 列表缩略图单独一份；asset 才是原素材，重框时要靠它（缩略图只有 200px，放大就是糊的）。
        // 原件：与素材同尺寸同裁切、抠好底但屏幕没挖洞的那张。
        // 重框屏幕要「让用户看见原图」，还要让卡片上屏幕旁边的像素来自原图，
        // 光靠素材做不到——洞里的像素在生成素材时就没了。
        //
        // 名字必须跟着「实际用的那张素材」推，不能按 id 硬拼：
        // 同机身组（尼康 D7000/D7100/D7200）共用 nikon-d7000.png，
        // 它们的 json 里 image.src 指的是这张共用图，原件叫 nikon-d7000-src.png。
        // 早先这里写 path.join(dir, id + '-src.png')，三台全都找不到原件，
        // 重框时屏幕是空的、只能按四边拉伸补洞——正是「不像原图」的来源。
        let source = '';
        let missingSrc = false;
        const assetBase = file ? path.basename(file).replace(/\.[^.]+$/, '') : id;
        const srcPath = deviceOriginPath(dir, assetBase);
        if (srcPath) {
            const realSrc = custom ? allowImagePath(srcPath) : srcPath;
            source = realSrc ? (custom ? qfSrcOf(realSrc) : 'assets/devices/' + path.basename(srcPath)) : '';
        } else {
            // 没原件不影响出图，只影响「重框屏幕」：画布上是挖空后的素材，屏幕看不见只能盲拖。
            // 报告放到变体判断之后——版式变体跟正牌共用同一份素材，不该各报一条。
            missingSrc = true;
        }
        const asset = real ? (custom ? qfSrcOf(real) : rel) : '';
        const thumbAbs = file ? deviceThumbOf(file, custom) : '';
        // 重框会原地重写素材和缩略图，URL 字符串却一个字不变，Chromium 按 URL 缓存位图，
        // 于是列表还显示重框前的旧洞（画布的机身图有 forgetImage 加 ?v= 破缓存，列表没有，
        // 这正是「重框完画布变了、缩略图不变」的根因）。带一枚缩略图 mtime 做版本号：
        // 重新生成一次，mtime 更新一次，URL 跟着换一次，强制重新解码。
        let thumbVer = '';
        if (thumbAbs) {
            try { thumbVer = String(Math.round(fs.statSync(thumbAbs).mtimeMs)); } catch (_) { /* 还没落盘就不带 */ }
        }
        const thumbQ = thumbVer ? (custom ? '&v=' : '?v=') + thumbVer : '';
        const thumb = thumbAbs
            ? (custom ? qfSrcOf(thumbAbs) + thumbQ : 'assets/devices/' + path.basename(thumbAbs) + thumbQ)
            : (source || asset || '');
        const resolved = layers.map((l) => {
            if (!l || l.type !== 'image') return l;
            const next = Object.assign({}, l);
            next.src = real ? (custom ? qfSrcOf(real) : rel) : '';
            return next;
        });
        const tplOut = {
            templateName: tpl.templateName || id,
            templateTag: tpl.templateTag || '机型',
            canvasRatio: tpl.canvasRatio || '2:3',
            layers: resolved
        };
        // 版式变体（variant:'stack' / 'side'）不单独占列表一格：它们挂在同一台机器上，
        // 由面板里的「经典 / 上下拼 / 左右拼」开关切。否则 15 款机型会变成 45 条。
        const variant = String(tpl.variant || '').toLowerCase();
        if (VARIANTS.indexOf(variant) >= 0) {
            stacks.push({ group: String(tpl.group || id), id, variant, tpl: tplOut });
            continue;
        }
        // 内置与自建机型统一走 shared 契约：显式字段优先，缺的按名字推断。
        // group 相同的多配色是同一台机器，面板上合并成一张卡 / 并排显示；
        // 别名是 EXIF（ILCE-6400）与机型名（SONY A6400）之间的匹配桥。
        const info = normalizeDevice(tpl, id, { custom });
        if (missingSrc) report({ id, kind: 'src', name: info.name || id, base: assetBase });
        out.push(Object.assign({}, info, {
            size,
            thumb,
            asset,
            source,
            broken: file ? '' : 'asset',
            template: tplOut
        }));
    }
    if (stacks) {
        for (const d of out) {
            const hit = stacks.find((x) => x.group === d.group || x.group === d.id);
            if (hit) d.stackTemplate = hit.tpl;
        }
    }
    return out;
}

handleIpc('list-devices', () => {
    const hidden = readHiddenDevices();
    const stacks = [];
    const issues = [];
    const builtin = readDeviceLib(DEVICES_DIR, false, hidden, stacks, issues);
    const user = readDeviceLib(USER_DEVICES_DIR, true, hidden, stacks, issues);
    // 两处目录的变体一起挂（自建机型也可能有上下拼 / 左右拼版式）。
    // 没有手写变体的机型，按经典模板现场编译一份：以后新加的机型也自动有两种拼图版式，
    // 不用每台机器都维护三份 JSON。规则收在 device-stack 里，测试可以直接跑。
    attachLayouts(builtin.concat(user), stacks);
    // 素材名跟着实际用的那张走（同机身组共用），所以得在列表解析完之后才算得准。
    const orphans = findOrphanAssets([DEVICES_DIR, USER_DEVICES_DIR], builtin.concat(user));
    return { builtin, user, hiddenCount: hidden.length, issues, orphans };
});

handleIpc('restore-devices', () => ({ ok: writeHiddenDevices([]) }));

handleIpc('save-device', (e, payload) => {
    const p = payload || {};
    const name = String(p.name || '').trim().slice(0, 40) || '我的机型';
    const b64 = String(p.png || '').replace(/^data:image\/png;base64,/, '');
    const layers = Array.isArray(p.layers) ? p.layers : null;
    if (!b64 || !layers || !layers.some((l) => l && l.type === 'photo')) {
        return { ok: false, error: '素材或图层不完整' };
    }
    try {
        const want = String(p.id || '').replace(/[^0-9a-z_-]/gi, '');
        const isUser = /^u[0-9a-z]+$/i.test(want) && fs.existsSync(path.join(USER_DEVICES_DIR, want + '.json'));
        // 重框屏幕 = 替换原机型：内置机型也直接改安装目录里的 JSON / 素材。
        // 开发期目录可写；打包后如果写不进去（asar 只读）会落到下面的 catch，
        // 由渲染层提示失败，不再偷偷生成「（我的）」副本。
        const isBuiltin = !isUser && want && fs.existsSync(path.join(DEVICES_DIR, want + '.json'));
        const dir = isBuiltin ? DEVICES_DIR : USER_DEVICES_DIR;
        const id = (isUser || isBuiltin) ? want : 'u' + Date.now().toString(36);
        fs.mkdirSync(dir, { recursive: true });
        let base = {};
        if (isUser || isBuiltin) {
            try { base = JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8')); } catch (_) { base = {}; }
        }
        fs.writeFileSync(path.join(dir, id + '.png'), Buffer.from(b64, 'base64'));
        // 原件一并落盘（未挖洞的同尺寸版本）。以后重框就从这张重来：
        // 屏幕可见、旁边是真实像素，不用再「补洞」，也不会留下鬼洞。
        // 没带 src 的旧调用方保留已有原件，不破坏。
        const srcB64 = String(p.src || '').replace(/^data:image\/png;base64,/, '');
        if (srcB64) fs.writeFileSync(path.join(dir, id + '-src.png'), Buffer.from(srcB64, 'base64'));
        // 同一 id 只留一份素材：旧的重框可能留下 .svg/.webp，读回时按扩展名先命中旧图就白框了。
        for (const ext of ['.svg', '.webp', '.jpg', '.jpeg']) {
            try { fs.unlinkSync(path.join(dir, id + ext)); } catch (_) { /* 不存在 */ }
        }
        // 原件这次带了新 PNG 才清旧扩展；没带 src 的旧调用方保留已有原件
        if (srcB64) {
            for (const ext of ['.webp', '.jpg', '.jpeg']) {
                try { fs.unlinkSync(path.join(dir, id + '-src' + ext)); } catch (_) { /* 不存在 */ }
            }
        }
        // image 层落盘时写成占位名，读回列表时再解析成真实地址——避免把绝对路径写进模板
        const clean = layers.map((l) => {
            if (!l) return l;
            const n = Object.assign({}, l);
            if (n.type === 'image') {
                n.src = isBuiltin ? 'assets/devices/' + id + '.png' : 'device.png';
            }
            return n;
        });
        // 替换内置机型时保留品牌、型号、分组、别名；否则列表会丢掉 EXIF 匹配与「经典/上下拼」关联。
        // 但「保留」只对手写字段成立：model / brand / category 如果是按旧名字推断出来的，
        // 必须让新名字重算，否则第一次存成「我的机型」之后，改名也永远显示「我的机型」
        // （列表 label 取 model）。规则收在 shared 里，测试可以直接跑。
        const out = Object.assign(mergeDeviceMeta(base, name, id), {
            templateTag: '机型',
            canvasRatio: base.canvasRatio || '2:3',
            layers: clean
        });
        // 与读取端共用同一个归一化函数：显式字段优先、缺的按名字推断。
        // 重框内置机型时 base 里已有品牌，不会被新名字带偏。
        const info = normalizeDevice(out, id);
        out.brand = info.brand;
        out.model = info.model;
        out.category = info.category;
        fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(out, null, 1));
        // 重框后不再隐藏这款机型
        const hidden = readHiddenDevices();
        if (hidden.indexOf(id) >= 0) writeHiddenDevices(hidden.filter((x) => x !== id));
        return { ok: true, id, replaced: !!isBuiltin };
    } catch (err) {
        return { ok: false, error: String(err && err.message || err) };
    }
});

// 只改名字，不碰素材与版式。
//
// 为什么不复用 save-device：那条路要重新上传 PNG、重挖屏幕、按三个角重算槽位，
// 改个名字却要用户对着屏幕再点三个角，等于惩罚。
// 具体改写（templateName / 派生元数据 / 标题文本）收在 device-rename 里，水果测试可以直接跑。
// 老用户已经存成「我的机型」的条目，用这个入口一次就能改回来。
handleIpc('rename-device', (e, payload) => {
    if (!isTrustedFrame(e)) return BLOCKED;
    const p = payload || {};
    const id = String(p.id || '').replace(/[^0-9a-z_-]/gi, '');
    const name = String(p.name || '').trim().slice(0, 40);
    if (!id) return { ok: false, error: '机型 id 无效' };
    if (!name) return { ok: false, error: '名字不能为空' };
    const inBuiltin = fs.existsSync(path.join(DEVICES_DIR, id + '.json'));
    const file = inBuiltin
        ? path.join(DEVICES_DIR, id + '.json')
        : path.join(USER_DEVICES_DIR, id + '.json');
    if (!fs.existsSync(file)) return { ok: false, error: '机型文件不存在' };
    const res = renameDeviceFile(file, id, name);
    if (!res.ok) return res;
    return { ok: true, id, name: res.name, model: res.model, builtin: inBuiltin };
});

// 把自建机型转成内置：复制素材与模板进 assets/devices，改掉 image.src，
// 原件从 userData 移除。以后随包发布，所有用户都能看到这一款。
handleIpc('promote-device', (e, id) => {
    const safe = String(id || '').replace(/[^0-9a-z]/gi, '');
    if (!/^u[0-9a-z]+$/i.test(safe)) return { ok: false, error: '只有自建机型可以转内置' };
    const srcJson = path.join(USER_DEVICES_DIR, safe + '.json');
    if (!fs.existsSync(srcJson)) return { ok: false, error: '机型文件不存在' };
    try {
        const tpl = JSON.parse(fs.readFileSync(srcJson, 'utf8'));
        let slug = String(tpl.templateName || '').replace(/^机型卡片\s*·\s*/, '')
            .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        if (!slug || slug.length < 2) slug = 'camera-' + Date.now().toString(36);
        let final = slug, n = 1;
        while (fs.existsSync(path.join(DEVICES_DIR, final + '.json')) || fs.existsSync(path.join(DEVICES_DIR, final + '.png'))
            || fs.existsSync(path.join(DEVICES_DIR, final + '.webp'))) {
            final = slug + '-' + (++n);
        }
        fs.mkdirSync(DEVICES_DIR, { recursive: true });
        const srcPng = path.join(USER_DEVICES_DIR, safe + '.png');
        if (!fs.existsSync(srcPng)) return { ok: false, error: '缺少素材图' };
        fs.copyFileSync(srcPng, path.join(DEVICES_DIR, final + '.png'));
        // 原件跟着素材走，否则转正之后这台机器就再也重框不了原图了
        const srcOrigin = path.join(USER_DEVICES_DIR, safe + '-src.png');
        if (fs.existsSync(srcOrigin)) fs.copyFileSync(srcOrigin, path.join(DEVICES_DIR, final + '-src.png'));
        tpl.layers = (tpl.layers || []).map((l) => (l && l.type === 'image')
            ? Object.assign({}, l, { src: 'assets/devices/' + final + '.png' })
            : l);
        fs.writeFileSync(path.join(DEVICES_DIR, final + '.json'), JSON.stringify(tpl, null, 1));
        for (const ext of ['.png', '.json']) {
            try { fs.unlinkSync(path.join(USER_DEVICES_DIR, safe + ext)); } catch (_) { /* 已不在 */ }
        }
        try { fs.unlinkSync(srcOrigin); } catch (_) { /* 没有原件 */ }
        return { ok: true, id: final };
    } catch (err) {
        return { ok: false, error: String(err && err.message || err) };
    }
});

// 机型库体检：素材文件丢了（清理磁盘 / 杀毒隔离 / 手删），JSON 还在，列表里就是一张
// 点不动的空卡。与其让用户去 AppData 里手动放文件，不如给个选图入口：
// 选一张新的机身图，按原素材名写回——同机身组共用一张图的，三台会一起修好。
// 写完顺手删掉旧缩略图，下次列表重新生成。
handleIpc('relink-device', async (e, payload) => {
    if (!isTrustedFrame(e)) return BLOCKED;
    const p = payload || {};
    const safe = String(p.id || '').replace(/[^0-9a-z_-]/gi, '');
    const base = String(p.base || safe).replace(/[^0-9a-z_-]/gi, '');
    if (!safe || !base) return { ok: false, error: '机型 id 非法' };
    const isUser = /^u[0-9a-z]+$/i.test(safe);
    const dir = isUser ? USER_DEVICES_DIR : DEVICES_DIR;
    const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择这张机型的机身图',
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
        properties: ['openFile']
    });
    if (canceled || !filePaths || !filePaths.length) return { ok: false, canceled: true };
    try {
        const im = nativeImage.createFromPath(filePaths[0]);
        if (im.isEmpty()) return { ok: false, error: '这张图读不出来，换一张试试' };
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, base + '.png'), im.toPNG());
        // 同一素材只留一份：读回时按扩展名先命中的是旧图，会把新选的覆盖掉
        for (const ext of ['.jpg', '.jpeg', '.webp', '.svg']) {
            try { fs.unlinkSync(path.join(dir, base + ext)); } catch (_) { /* 不存在 */ }
        }
        // 换的是全新素材：旧原件（png/webp）不再对应这张图，一并清掉；缩略图重生成
        for (const ext of ['.png', '.webp', '.jpg', '.jpeg']) {
            try { fs.unlinkSync(path.join(dir, base + '-src' + ext)); } catch (_) { /* 不存在 */ }
        }
        try { fs.unlinkSync(path.join(dir, base + '-thumb.png')); } catch (_) { /* 没生成过 */ }
        return { ok: true, id: safe, base };
    } catch (err) {
        return { ok: false, error: String(err && err.message || err) };
    }
});

// 清孤儿素材：先确认它现在真的没人引用（体检结果是几秒前的快照，
// 期间用户可能已经重新导入同名图）。同名的原件 / 缩略图一起清掉。
handleIpc('delete-device-orphan', (e, payload) => {
    if (!isTrustedFrame(e)) return BLOCKED;
    const p = payload || {};
    const dir = p.dir === 'builtin' ? DEVICES_DIR : USER_DEVICES_DIR;
    const file = path.basename(String(p.file || ''));
    if (!/\.(png|jpe?g|webp|svg)$/i.test(file)) return { ok: false, error: '文件名非法' };
    const base = file.replace(/\.[^.]+$/, '').replace(/-src$/i, '');
    if (fs.existsSync(path.join(dir, base + '.json'))) {
        return { ok: false, error: '这台机型还在用这张图，不能按孤儿删' };
    }
    const removed = [];
    for (const f of [file, base + '-src.png', base + '-src.webp', base + '-thumb.png']) {
        try { fs.unlinkSync(path.join(dir, f)); removed.push(f); } catch (_) { /* 不存在 */ }
    }
    return { ok: true, removed };
});

handleIpc('delete-device', (e, id) => {
    const safe = String(id || '').replace(/[^0-9a-z_-]/gi, '');
    if (!safe) return { ok: false, error: '机型 id 非法' };
    const isUser = /^u[0-9a-z]+$/i.test(safe);
    const dir = isUser ? USER_DEVICES_DIR : DEVICES_DIR;
    // 永久删除：自建与内置都直接删文件。开发者模式下安装目录可写；
    // 打包后 asar 只读时 unlink 会抛错，内置机型退回隐藏清单，不至于「点了没反应」。
    try {
        // 删哪些 json、哪些素材见 device-files：共用机身（D7000/D7100/D7200）的
        // 底图只会在最后一台走的时候回收，删一台不会把别人的身子一起带走。
        const res = deleteDeviceFiles(dir, safe);
        // 删干净后把隐藏清单里的残留也清掉，避免「恢复」把已删的 id 又写回来。
        const hidden = readHiddenDevices();
        const keep = hidden.filter((x) => res.victims.indexOf(x) < 0);
        if (keep.length !== hidden.length) writeHiddenDevices(keep);
        return { ok: true, mode: 'deleted', removed: res.removed, victims: res.victims };
    } catch (err) {
        if (!isUser) {
            const list = readHiddenDevices();
            if (list.indexOf(safe) < 0) list.push(safe);
            if (writeHiddenDevices(list)) return { ok: true, mode: 'hidden' };
        }
        return { ok: false, error: String(err && err.message || err) };
    }
});

handleIpc('list-logos', () => {
    // 内置目录通常为空(第三方 Logo 不进仓库/安装包):目录缺失也不能让整个 IPC 抛错,
    // 否则渲染进程的 Logo 选择组会整块失效。
    let builtin = [];
    try { builtin = cachedImages('logos', LOGOS_DIR, LOGO_EXTS); } catch (_) { builtin = []; }
    let user = [];
    try { user = cachedImages('logos-user', USER_LOGOS_DIR, LOGO_EXTS); } catch (_) { user = []; }
    if (!user.length) return builtin;
    // 用户目录优先：同名（不含扩展名）时用用户导入的那张。
    // 导入的 Logo 不标 custom —— 品牌池与 EXIF 品牌匹配都按内置素材那套规则走。
    const byName = new Map();
    for (const l of builtin) byName.set(String(l.name || '').toLowerCase(), l);
    for (const l of user) byName.set(String(l.name || '').toLowerCase(), l);
    return Array.from(byName.values());
});

// 导入 Eagle 素材包（.eaglepack / .zip）：解出里面的位图写到 userData/brandlogos，
// 文件名直接用素材名（Canon_White.png / Xiaomi.png），品牌匹配靠文件名，无需额外品牌表。
handleIpc('import-logo-pack', async (e, filePath) => {
    if (!isTrustedFrame(e)) return BLOCKED;
    let target = filePath;
    if (!target) {
        const win = BrowserWindow.fromWebContents(e.sender);
        const { canceled, filePaths } = await dialog.showOpenDialog(win, {
            title: '导入 Logo 素材包',
            filters: [{ name: 'Eagle 素材包', extensions: ['eaglepack', 'zip'] }],
            properties: ['openFile']
        });
        if (canceled || !filePaths.length) return { ok: false, canceled: true };
        target = filePaths[0];
    }
    const r = importLogoPack(target, USER_LOGOS_DIR, LOGOS_DIR);
    try { _staticCache.delete('logos-user'); } catch (_) { /* 忽略 */ }
    return r;
});

handleIpc('open-logo-dir', async () => {
    try { fs.mkdirSync(USER_LOGOS_DIR, { recursive: true }); } catch (_) { /* 忽略 */ }
    const err = await shell.openPath(USER_LOGOS_DIR);
    return err ? { ok: false, error: err } : { ok: true };
});

// 内置自定义图标库。种子 shared/custom-icons.json 只读,实际读写走 userData 下的副本 ——
// 打包后种子在 app.asar 里是只读的,就地改必然失败(见 custom-icons.js 顶部注释)。
const { createCustomIconStore } = require('./custom-icons');
const customIcons = createCustomIconStore(
    path.join(app.getPath('userData'), 'custom-icons.json'),
    path.join(__dirname, '..', '..', 'shared', 'custom-icons.json')
);

handleIpc('list-custom-icons', () => customIcons.list());

// 删除/重命名自定义图标:同步写盘,否则初始库图标重启后复活
handleIpc('delete-custom-icon', (_e, dataUrl) => customIcons.remove(dataUrl));
handleIpc('rename-custom-icon', (_e, dataUrl, name) => customIcons.rename(dataUrl, name));

handleIpc('list-textures', () => cachedImages('textures', TEXTURES_DIR, ['.png', '.jpg', '.jpeg']));

// 内置原创标记(shared/marks,随包分发)。全部是项目自绘的几何/排版图形,
// 不含任何第三方品牌素材 —— 品牌 logo 因商标/著作权原因不随发行版分发,见 OPTIMIZATIONS.md。
handleIpc('list-marks', () => cachedImages('marks', MARKS_DIR, ['.svg', '.png']));

const ensureTemplatesDir = () => {
    if (!fs.existsSync(TEMPLATES_DIR)) fs.mkdirSync(TEMPLATES_DIR, { recursive: true });
    return TEMPLATES_DIR;
};

handleIpc('save-template', (_e, { name, data }) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        if (!name) return { ok: false, error: '模板名称为空' };
        if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: '模板内容无效' };
        ensureTemplatesDir();
        const safe = safeLeafName(name, '');
        if (!safe) return { ok: false, error: '模板名称不合法' };
        const json = JSON.stringify(data, null, 2);
        if (!json) return { ok: false, error: '模板内容无法序列化' };
        if (json.length > 32 * 1024 * 1024) return { ok: false, error: '模板超过 32MB，已拒绝保存' };
        writeFileAtomic(path.join(TEMPLATES_DIR, safe + '.json'), json, 'utf-8');
        return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
});

handleIpc('list-templates', () => {
    try {
        ensureTemplatesDir();
        return fs.readdirSync(TEMPLATES_DIR)
            .filter(f => f.endsWith('.json'))
            .map(f => f.replace(/\.json$/, ''));
    } catch (e) { return []; }
});

// 仅供样式列表显示修改时间用；保留 list-templates 原样，免得影响别的调用方
handleIpc('list-template-meta', () => {
    try {
        ensureTemplatesDir();
        return fs.readdirSync(TEMPLATES_DIR)
            .filter(f => f.endsWith('.json'))
            .map(f => {
                let mtime = 0;
                try { mtime = fs.statSync(path.join(TEMPLATES_DIR, f)).mtimeMs; } catch (_) { /* 文件刚被删/改名 */ }
                return { name: f.replace(/\.json$/, ''), mtime: mtime };
            });
    } catch (e) { return []; }
});

handleIpc('load-template', (_e, name) => {
    try {
        const safe = safeLeafName(name, '');
        if (!safe) return null;
        const p = resolveInside(TEMPLATES_DIR, safe + '.json');
        if (!p || !fs.existsSync(p)) return null;
        if (fs.statSync(p).size > 32 * 1024 * 1024) return null;
        return JSON.parse(fs.readFileSync(p, 'utf-8'));
    } catch (e) { return null; }
});

handleIpc('delete-template', (_e, name) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        const safe = safeLeafName(name, '');
        if (!safe) return { ok: false, error: '模板名称不合法' };
        const p = resolveInside(TEMPLATES_DIR, safe + '.json');
        if (!p) return { ok: false, error: '模板名称不合法' };
        if (fs.existsSync(p)) fs.unlinkSync(p);
        return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
});

handleIpc('rename-template', (_e, { oldName, newName }) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        if (!oldName || !newName) return { ok: false, error: '模板名称为空' };
        const fromName = safeLeafName(oldName, '');
        const toName = safeLeafName(newName, '');
        if (!fromName || !toName) return { ok: false, error: '模板名称不合法' };
        const from = path.join(TEMPLATES_DIR, fromName + '.json');
        const to = path.join(TEMPLATES_DIR, toName + '.json');
        if (!fs.existsSync(from)) return { ok: false, error: '源模板不存在' };
        if (fs.existsSync(to)) return { ok: false, error: '已存在同名模板' };
        fs.renameSync(from, to);
        return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
});

// ── 调色预设：userData/grade-presets/*.xmp，与整帧样式模板分库 ──
// 预设本身就是 Lightroom / Camera Raw 的 XMP 文件，目录里的文件可以直接分享。
handleIpc('save-grade-preset', (_e, { name, xml }) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    return gradePresetStore.save(GRADE_PRESETS_DIR, name, xml);
});

handleIpc('list-grade-presets', () => gradePresetStore.list(GRADE_PRESETS_DIR));

handleIpc('load-grade-preset', (_e, { name, ext }) =>
    gradePresetStore.load(GRADE_PRESETS_DIR, name, ext));

handleIpc('delete-grade-preset', (_e, { name, ext }) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    return gradePresetStore.remove(GRADE_PRESETS_DIR, name, ext);
});

handleIpc('rename-grade-preset', (_e, { oldName, newName }) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    return gradePresetStore.rename(GRADE_PRESETS_DIR, oldName, newName);
});

handleIpc('open-grade-presets-dir', async () => {
    try {
        fs.mkdirSync(GRADE_PRESETS_DIR, { recursive: true });
        const err = await shell.openPath(GRADE_PRESETS_DIR);
        return err ? { ok: false, message: err } : { ok: true, path: GRADE_PRESETS_DIR };
    } catch (e) { return { ok: false, message: e && e.message }; }
});

// 保存当前调色：先让用户选位置；默认永远打开预设库目录，最省一步。
handleIpc('pick-grade-preset-save-path', async (_e, suggestedName) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        fs.mkdirSync(GRADE_PRESETS_DIR, { recursive: true });
        const base = safeLeafName(suggestedName || '我的调色', '我的调色');
        const { canceled, filePath } = await dialog.showSaveDialog({
            title: '保存调色预设',
            defaultPath: path.join(GRADE_PRESETS_DIR, base + '.xmp'),
            filters: [{ name: 'Lightroom 调色预设', extensions: ['xmp'] }]
        });
        if (canceled || !filePath) return { canceled: true };
        // 强制 .xmp 后缀：Lightroom 只认这个扩展名。
        const outPath = path.extname(filePath).toLowerCase() === '.xmp'
            ? filePath
            : path.join(path.dirname(filePath), path.basename(filePath, path.extname(filePath)) + '.xmp');
        const inLibrary = path.resolve(path.dirname(outPath)).toLowerCase()
            === path.resolve(GRADE_PRESETS_DIR).toLowerCase();
        return {
            ok: true,
            path: outPath,
            name: path.basename(outPath, path.extname(outPath)),
            inLibrary
        };
    } catch (e) {
        return { ok: false, error: String(e) };
    }
});

// 写入用户选的位置；如果不在预设库里，再自动在库里放一份。
handleIpc('save-grade-preset-xmp', (_e, { path: filePath, xml }) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    if (typeof filePath !== 'string' || !filePath) return { ok: false, error: '保存路径为空' };
    try {
        fs.mkdirSync(GRADE_PRESETS_DIR, { recursive: true });
        const checked = gradePresetStore.save(path.dirname(filePath),
            path.basename(filePath, path.extname(filePath)), xml);
        if (!checked || checked.ok === false) return checked || { ok: false, error: '写入失败' };
        const libDir = path.resolve(GRADE_PRESETS_DIR).toLowerCase();
        const outDir = path.resolve(path.dirname(filePath)).toLowerCase();
        let libraryName = path.basename(filePath, path.extname(filePath));
        let libraryPath = filePath;
        if (outDir !== libDir) {
            libraryName = gradePresetStore.uniqueName(GRADE_PRESETS_DIR, libraryName);
            libraryPath = path.join(GRADE_PRESETS_DIR, libraryName + '.xmp');
            const copied = gradePresetStore.save(GRADE_PRESETS_DIR, libraryName, xml);
            if (!copied || copied.ok === false) return copied || { ok: false, error: '收录到预设库失败' };
        }
        saveState({ lastExportDir: path.dirname(filePath) });
        return { ok: true, path: filePath, libraryName, libraryPath };
    } catch (e) {
        return { ok: false, error: String(e) };
    }
});

// 导出已有预设到用户选的位置：只写文件，不再往库里收录一份。
handleIpc('export-grade-preset-xmp', (_e, { path: filePath, xml }) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    if (typeof filePath !== 'string' || !filePath) return { ok: false, error: '保存路径为空' };
    try {
        const r = gradePresetStore.save(path.dirname(filePath),
            path.basename(filePath, path.extname(filePath)), xml);
        if (!r || r.ok === false) return r || { ok: false, error: '写入失败' };
        saveState({ lastExportDir: path.dirname(filePath) });
        return { ok: true, path: filePath };
    } catch (e) {
        return { ok: false, error: String(e) };
    }
});

// 批量导入：一个按钮选多个 .xmp，主进程只负责读文本，解析交给渲染进程。
handleIpc('pick-grade-xmp-files', async (_e) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        const st = loadState();
        const { canceled, filePaths } = await dialog.showOpenDialog({
            title: '导入调色预设（可多选）',
            defaultPath: validDir(st.lastOpenDir) ? st.lastOpenDir : undefined,
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: 'Lightroom 调色预设', extensions: ['xmp'] }]
        });
        if (canceled || !filePaths || !filePaths.length) return { canceled: true };
        const files = [];
        const skipped = [];
        for (const p of filePaths) {
            try {
                const stat = fs.statSync(p);
                if (stat.size > gradePresetStore.MAX_BYTES) {
                    skipped.push(path.basename(p) + '（超过 4MB）');
                    continue;
                }
                files.push({
                    name: path.basename(p, path.extname(p)),
                    path: p,
                    xml: fs.readFileSync(p, 'utf-8')
                });
            } catch (e) {
                skipped.push(path.basename(p) + '（读取失败）');
            }
        }
        if (files.length) saveState({ lastOpenDir: path.dirname(files[0].path) });
        return { ok: true, files, skipped };
    } catch (e) {
        return { ok: false, error: String(e) };
    }
});

// ── 草稿附件:把模板里的大 data: 图片搬到 userData/draft-assets,草稿只存引用 ──
// localStorage 只有几 MB,旧实现超过 64KB 的 data: 串直接清空、整份超 8MB 就跳过保存,
// 导致头像/自定义图标/带图模板在崩溃恢复后静默消失。搬到磁盘后草稿保持小体积,
// 图片也不再被截断。
const DRAFT_ASSET_RE = /^qfasset:([a-f0-9]{64})\.([a-z0-9]+)$/i;
const DRAFT_DATA_URL_RE = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i;
const DRAFT_ASSET_MAX_BYTES = 64 * 1024 * 1024;
const DRAFT_ASSET_TOTAL_BYTES = 512 * 1024 * 1024;
const DRAFT_ASSET_MAX_COUNT = 500;
const draftAssetsDir = () => path.join(app.getPath('userData'), 'draft-assets');
// 设置页展示缓存体积用；只读文件，不跟随符号链接，失败按 0 处理。
const dirStats = (dir) => {
    let bytes = 0, count = 0;
    try {
        const walk = (p) => {
            for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
                const f = path.join(p, ent.name);
                if (ent.isDirectory()) walk(f);
                else if (ent.isFile()) { bytes += fs.statSync(f).size; count++; }
            }
        };
        if (fs.existsSync(dir)) walk(dir);
    } catch (e) { /* 忽略 */ }
    return { bytes, count };
};
const assetExt = (mime) => {
    const m = String(mime || '').toLowerCase();
    if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
    if (m.includes('png')) return 'png';
    if (m.includes('webp')) return 'webp';
    if (m.includes('gif')) return 'gif';
    if (m.includes('bmp')) return 'bmp';
    if (m.includes('svg')) return 'svg';
    return 'bin';
};
const assetMime = (ext) => ({
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml'
})[String(ext || '').toLowerCase()] || 'application/octet-stream';
const walkDraftStrings = (node, fn, depth) => {
    if (depth > 32 || node == null) return node;
    if (typeof node === 'string') return fn(node);
    if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) node[i] = walkDraftStrings(node[i], fn, depth + 1);
        return node;
    }
    if (typeof node === 'object') {
        for (const k of Object.keys(node)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            node[k] = walkDraftStrings(node[k], fn, depth + 1);
        }
    }
    return node;
};
const externalizeDraftAssets = (draft) => {
    const dir = draftAssetsDir();
    fs.mkdirSync(dir, { recursive: true });
    const keep = new Set();
    let count = 0, bytes = 0, dropped = 0;
    walkDraftStrings(draft, (s) => {
        if (s.length < 4096) return s;
        const m = s.match(DRAFT_DATA_URL_RE);
        if (!m) return s;
        // 先按 base64 字符串长度挡一次,避免为超大串先分配几十 MB 再判断。
        if (m[2].length > Math.ceil(DRAFT_ASSET_MAX_BYTES * 4 / 3) + 4) {
            dropped++;
            return '';
        }
        const raw = Buffer.from(m[2], 'base64');
        if (raw.length > DRAFT_ASSET_MAX_BYTES || count >= DRAFT_ASSET_MAX_COUNT || bytes + raw.length > DRAFT_ASSET_TOTAL_BYTES) {
            dropped++;
            return '';
        }
        const hash = crypto.createHash('sha256').update(raw).digest('hex');
        const ext = assetExt(m[1]);
        const name = `${hash}.${ext}`;
        const file = path.join(dir, name);
        try {
            if (!fs.existsSync(file)) fs.writeFileSync(file, raw);
            keep.add(name);
            count++;
            bytes += raw.length;
            return `qfasset:${name}`;
        } catch (e) {
            dropped++;
            return '';
        }
    }, 0);
    // 只清理 7 天前的孤儿附件,避免和"正在写的上一版草稿"抢文件。
    try {
        const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
        for (const n of fs.readdirSync(dir)) {
            if (keep.has(n)) continue;
            const fp = path.join(dir, n);
            try { if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp); } catch (e) { /* ignore */ }
        }
    } catch (e) { /* ignore */ }
    return { count, bytes, dropped };
};
const hydrateDraftAssets = (draft) => {
    const dir = draftAssetsDir();
    let missing = 0, restored = 0;
    walkDraftStrings(draft, (s) => {
        const m = s.match(DRAFT_ASSET_RE);
        if (!m) return s;
        const file = resolveInside(dir, m[1] + '.' + m[2]);
        if (!file) { missing++; return ''; }
        try {
            if (fs.statSync(file).size > DRAFT_ASSET_MAX_BYTES) { missing++; return ''; }
            const buf = fs.readFileSync(file);
            restored++;
            return `data:${assetMime(m[2])};base64,${buf.toString('base64')}`;
        } catch (e) { missing++; return ''; }
    }, 0);
    return { missing, restored };
};
handleIpc('draft-externalize', (_e, draft) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        if (!draft || typeof draft !== 'object') return { ok: false, error: '草稿格式无效' };
        const stats = externalizeDraftAssets(draft);
        const json = JSON.stringify(draft);
        if (json.length > 16 * 1024 * 1024) return { ok: false, error: '草稿仍然过大，已跳过本次保存' };
        return { ok: true, draft, json, stats };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});
handleIpc('draft-hydrate', (_e, draft) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        if (!draft || typeof draft !== 'object') return { ok: false, error: '草稿格式无效' };
        const stats = hydrateDraftAssets(draft);
        return { ok: true, draft, stats };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});
handleIpc('draft-clear-assets', (_e) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        const dir = draftAssetsDir();
        if (fs.existsSync(dir)) for (const n of fs.readdirSync(dir)) {
            try { fs.unlinkSync(path.join(dir, n)); } catch (e) { /* ignore */ }
        }
        return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
});

handleIpc('export-template', async (_e, { name, data }) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    const st = loadState();
    const baseName = safeLeafName(name || 'template', 'template') + '.json';
    const def = validDir(st.lastExportDir) ? path.join(st.lastExportDir, baseName) : baseName;
    const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出模板',
        defaultPath: def,
        filters: [{ name: 'JSON 模板', extensions: ['json'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
        const json = JSON.stringify(data, null, 2);
        if (!json) return { ok: false, error: '模板内容无法序列化' };
        if (json.length > 32 * 1024 * 1024) return { ok: false, error: '模板超过 32MB，已拒绝导出' };
        writeFileAtomic(filePath, json, 'utf-8');
        saveState({ lastExportDir: path.dirname(filePath) });
        return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
});

handleIpc('import-template', async () => {
    const st = loadState();
    const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '导入模板',
        defaultPath: validDir(st.lastOpenDir) ? st.lastOpenDir : undefined,
        filters: [{ name: 'JSON 模板', extensions: ['json'] }],
        properties: ['openFile']
    });
    if (canceled || !filePaths.length) return { ok: false, canceled: true };
    try {
        if (fs.statSync(filePaths[0]).size > 32 * 1024 * 1024) return { ok: false, error: '模板超过 32MB' };
        const data = JSON.parse(fs.readFileSync(filePaths[0], 'utf-8'));
        saveState({ lastOpenDir: path.dirname(filePaths[0]) });
        return { ok: true, name: path.basename(filePaths[0], '.json'), data };
    } catch (e) { return { ok: false, error: '模板格式错误：' + e.message }; }
});

// ── .qfs 工程文件:自包含单文件(模板 + 源照片 + 每图模板,照片以 base64 内嵌) ──
// ── .qfs 流式导出:逐张写临时文件,最后拼成一个 JSON,避免所有照片 base64 同时驻留 ──
// 旧实现把所有照片 toDataURL 进一个数组,再 JSON.stringify 整体过 IPC:20 张 24MP
// 就是几百 MB 的字符串峰值,主线程冻结甚至 OOM。现在渲染层一次只编码一张,
// 主进程把 base64 落到临时文件,finish 时按块拼装。
const qfsExports = new Map();
const qfsTmpRoot = () => path.join(app.getPath('userData'), 'qfs-tmp');
const cleanupQfsSession = (id) => {
    const s = qfsExports.get(id);
    qfsExports.delete(id);
    if (!s) return;
    try { fs.rmSync(s.tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
};
const cleanupQfsTmpRoot = () => {
    const root = qfsTmpRoot();
    // 正在导出的会话目录不能删：清缓存/退出可能发生在 qfs-finish-export 写盘之前，
    // 删掉后 qfs-add-image 会写 ENOENT、finish 也读不回来，用户白等一场。
    const active = new Set(Array.from(qfsExports.values()).map((s) => s.tmpDir));
    try {
        for (const n of fs.readdirSync(root)) {
            const p = path.join(root, n);
            if (active.has(p)) continue;
            fs.rmSync(p, { recursive: true, force: true });
        }
    } catch (e) { /* 目录不存在时忽略 */ }
};

// 导入 Lightroom / Camera Raw 的 XMP 调色预设:只读文本回渲染层,解析与映射在渲染端做
handleIpc('import-xmp', async () => {
    const st = loadState();
    const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '导入 Lightroom 调色预设 (.xmp)',
        defaultPath: validDir(st.lastOpenDir) ? st.lastOpenDir : undefined,
        filters: [{ name: 'Lightroom 预设 / XMP', extensions: ['xmp'] }],
        properties: ['openFile']
    });
    if (canceled || !filePaths.length) return { ok: false, canceled: true };
    try {
        if (fs.statSync(filePaths[0]).size > 8 * 1024 * 1024) return { ok: false, error: 'XMP 超过 8MB' };
        const text = fs.readFileSync(filePaths[0], 'utf-8');
        saveState({ lastOpenDir: path.dirname(filePaths[0]) });
        return { ok: true, name: path.basename(filePaths[0], '.xmp'), text };
    } catch (e) { return { ok: false, error: 'XMP 读取失败：' + e.message }; }
});

handleIpc('qfs-begin-export', async (_e, meta) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    try {
        if (!meta || typeof meta !== 'object') return { ok: false, error: '工程数据无效' };
        const st = loadState();
        const rawName = String(meta.name || '未命名工程');
        const baseName = safeLeafName(rawName, '未命名工程') + '.qfs';
        const def = validDir(st.lastExportDir) ? path.join(st.lastExportDir, baseName) : baseName;
        const { canceled, filePath } = await dialog.showSaveDialog({
            title: '导出工程 (.qfs)',
            defaultPath: def,
            filters: [
                { name: '清框影工程 (*.qfs)', extensions: ['qfs'] },
                { name: 'JSON', extensions: ['json'] }
            ]
        });
        if (canceled || !filePath) return { canceled: true };
        const header = {
            v: 2,
            kind: 'qfs',
            app: 'qingframe-web',
            name: rawName,
            createdAt: new Date().toISOString(),
            session: (meta.session && typeof meta.session === 'object') ? meta.session : {},
            template: (meta.template && typeof meta.template === 'object') ? meta.template : null
        };
        if (JSON.stringify(header).length > 16 * 1024 * 1024) return { ok: false, error: '工程模板超过 16MB' };
        const id = crypto.randomUUID();
        const tmpDir = path.join(qfsTmpRoot(), id);
        fs.mkdirSync(tmpDir, { recursive: true });
        qfsExports.set(id, { filePath, tmpDir, header, entries: [] });
        saveState({ lastExportDir: path.dirname(filePath) });
        return { ok: true, id };
    } catch (e) { return { ok: false, error: String(e) }; }
});
handleIpc('qfs-add-image', async (_e, payload) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    const id = payload && payload.id;
    const s = id && qfsExports.get(id);
    if (!s) return { ok: false, error: '导出会话已失效' };
    try {
        const entry = payload.entry && typeof payload.entry === 'object' ? Object.assign({}, payload.entry) : {};
        delete entry.data;
        let data = String(payload.data || '');
        const comma = data.indexOf(',');
        if (data.startsWith('data:') && comma > 0) data = data.slice(comma + 1);
        if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) return { ok: false, error: '照片数据不是有效的 base64' };
        if (data.length > 96 * 1024 * 1024) return { ok: false, error: '单张照片数据超过 96MB' };
        if (JSON.stringify(entry).length > 16 * 1024 * 1024) return { ok: false, error: '单张照片模板超过 16MB' };
        if (s.entries.length >= 200) return { ok: false, error: '工程里的照片超过 200 张' };
        s.totalBytes = (s.totalBytes || 0) + data.length;
        if (s.totalBytes > 240 * 1024 * 1024) {
            s.totalBytes -= data.length;
            return { ok: false, error: '工程总大小超过 256MB，请分批导出' };
        }
        const file = path.join(s.tmpDir, `${s.entries.length}.b64`);
        await fs.promises.writeFile(file, data, 'utf-8');
        s.entries.push({ entry, file });
        return { ok: true, count: s.entries.length };
    } catch (e) { return { ok: false, error: String(e) }; }
});
handleIpc('qfs-finish-export', async (_e, id) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    const s = id && qfsExports.get(id);
    if (!s) return { ok: false, error: '导出会话已失效' };
    // 先写 .part 再改名：createWriteStream 一打开就会把目标截成 0 字节，
    // 万一中途失败，旧逻辑还会 unlink 目标 —— 用户原来那份可用的 .qfs 就没了。
    const partPath = s.filePath + '.part';
    const out = fs.createWriteStream(partPath, { encoding: 'utf-8' });
    const write = (chunk) => new Promise((resolve, reject) => {
        const onError = (e) => { out.off('drain', onDrain); reject(e); };
        const onDrain = () => { out.off('error', onError); resolve(); };
        out.once('error', onError);
        if (!out.write(chunk)) out.once('drain', onDrain);
        else { out.off('error', onError); resolve(); }
    });
    try {
        const head = JSON.stringify(s.header);
        await write(head.slice(0, -1) + ',"images":[');
        for (let i = 0; i < s.entries.length; i++) {
            const e = s.entries[i];
            const meta = JSON.stringify(e.entry);
            await write((i ? ',' : '') + meta.slice(0, -1) + ',"data":"');
            const b64 = await fs.promises.readFile(e.file, 'utf-8');
            await write(b64);
            await write('"}');
        }
        await write(']}');
        await new Promise((resolve, reject) => {
            out.end(() => resolve());
            out.once('error', reject);
        });
        // 全部写完才替换目标文件；rename 在同盘内是原子的。
        fs.renameSync(partPath, s.filePath);
        cleanupQfsSession(id);
        return { ok: true, name: s.header.name };
    } catch (e) {
        try { out.destroy(); } catch (_) { /* ignore */ }
        try { fs.unlinkSync(partPath); } catch (_) { /* ignore */ }
        cleanupQfsSession(id);
        return { ok: false, error: String(e) };
    }
});
handleIpc('qfs-cancel-export', (_e, id) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    if (id) cleanupQfsSession(id);
    return { ok: true };
});
app.on('will-quit', cleanupQfsTmpRoot);
app.on('will-quit', () => { try { disposeRaw(); } catch (e) { /* 退出阶段忽略 */ } });

// 设置页的「本地缓存」：草稿外置图片 + .qfs 临时文件都是可再生的，给用户一个明确入口。
handleIpc('get-storage-info', () => {
    const draft = dirStats(draftAssetsDir());
    const tmp = dirStats(qfsTmpRoot());
    return { ok: true, draftBytes: draft.bytes, draftCount: draft.count, tmpBytes: tmp.bytes };
});
handleIpc('clear-storage-cache', () => {
    try {
        fs.rmSync(draftAssetsDir(), { recursive: true, force: true });
        fs.mkdirSync(draftAssetsDir(), { recursive: true });
        cleanupQfsTmpRoot();
        return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
});

handleIpc('export-qfs', async (_e, data) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    const st = loadState();
    const baseName = safeLeafName(data && data.name ? String(data.name) : '未命名工程', '未命名工程') + '.qfs';
    const def = validDir(st.lastExportDir) ? path.join(st.lastExportDir, baseName) : baseName;
    const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出工程 (.qfs)',
        defaultPath: def,
        filters: [
            { name: '清框影工程 (*.qfs)', extensions: ['qfs'] },
            { name: 'JSON', extensions: ['json'] }
        ]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
        const json = JSON.stringify(data, null, 2);
        if (!json) return { ok: false, error: '工程内容无法序列化' };
        if (json.length > 256 * 1024 * 1024) return { ok: false, error: '工程超过 256MB，请改用流式导出' };
        writeFileAtomic(filePath, json, 'utf-8');
        saveState({ lastExportDir: path.dirname(filePath) });
        return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
});

handleIpc('open-qfs', async () => {
    const st = loadState();
    const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '打开工程 (.qfs)',
        defaultPath: validDir(st.lastOpenDir) ? st.lastOpenDir : undefined,
        filters: [
            { name: '清框影工程 (*.qfs)', extensions: ['qfs'] },
            { name: 'JSON', extensions: ['json'] }
        ],
        properties: ['openFile']
    });
    if (canceled || !filePaths.length) return { ok: false, canceled: true };
    try {
        const st = fs.statSync(filePaths[0]);
        if (st.size > 256 * 1024 * 1024) return { ok: false, error: '工程文件超过 256MB，暂不支持导入' };
        const data = JSON.parse(fs.readFileSync(filePaths[0], 'utf-8'));
        saveState({ lastOpenDir: path.dirname(filePaths[0]) });
        return { ok: true, name: path.basename(filePaths[0], path.extname(filePaths[0])), data };
    } catch (e) { return { ok: false, error: '工程文件格式错误：' + e.message }; }
});

handleIpc('get-user', () => {
    const st = loadState();
    return st.user || null;
});

handleIpc('save-user', (_e, user) => {
    saveState({ user });
    return { ok: true };
});

handleIpc('logout-user', () => {
    saveState({ user: null });
    return { ok: true };
});

// 界面偏好(导出质量等),与用户资料分开存
handleIpc('get-prefs', () => {
    const st = loadState();
    return st.prefs || {};
});

handleIpc('save-prefs', (_e, prefs) => {
    if (prefs && typeof prefs === 'object' && !Array.isArray(prefs)) saveState({ prefs });
    return { ok: true };
});

// ── 照片收集:文件/文件夹拖放与「导入文件夹」共用 ──
// 递归深度与数量都设上限,避免误拖整个磁盘或 node_modules 时卡死。
const IMAGE_EXT_SET = new Set(IMAGE_EXTS);
const collectImageFiles = async (inputPaths, limit) => {
    const out = [];
    const seen = new Set();
    let skipped = 0;
    const max = limit || 1000;
    const walk = async (p, depth) => {
        if (out.length >= max || depth > 8) return;
        let st;
        try { st = await fs.promises.stat(p); } catch (e) { skipped++; return; }
        if (st.isDirectory()) {
            let entries = [];
            try { entries = await fs.promises.readdir(p, { withFileTypes: true }); } catch (e) { skipped++; return; }
            entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
            for (const ent of entries) {
                if (out.length >= max) break;
                if (ent.name.startsWith('.')) continue;
                await walk(path.join(p, ent.name), depth + 1);
            }
            return;
        }
        if (!st.isFile()) { skipped++; return; }
        const ext = path.extname(p).slice(1).toLowerCase();
        if (!IMAGE_EXT_SET.has(ext)) { skipped++; return; }
        if (imageRejectReason(p, st.size)) { skipped++; return; }
        // 拖放 / 导入文件夹都走这里:收集成功即登记 qflocal 白名单。
        // 之前只在 collect-images 外层登记,导入文件夹路径会全部 403。
        allowImagePath(p);
        const real = path.resolve(p);
        if (seen.has(real)) return;
        seen.add(real);
        out.push({ name: path.basename(p), path: real, size: st.size, raw: isRaw(p) });
    };
    for (const p of inputPaths) await walk(String(p || ''), 0);
    return { items: out, skipped };
};

// EXIF 头部解析很便宜,但仍限制 6 并发,批量导入几百张时不让主进程排队太久。
const attachExif = async (items) => {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        for (;;) {
            const i = next++;
            if (i >= items.length) return;
            out[i] = Object.assign({}, items[i], { exif: await readPhotoExif(items[i].path) });
        }
    };
    await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
    return out;
};

// 粘贴图片落在 userData/paste:草稿恢复仍能找到文件;启动时清掉 7 天前的旧文件。
const pasteDir = () => path.join(app.getPath('userData'), 'paste');
const cleanupPasteDir = async () => {
    const dir = pasteDir();
    try {
        const names = await fs.promises.readdir(dir);
        const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
        for (const n of names) {
            const fp = path.join(dir, n);
            const st = await fs.promises.stat(fp).catch(() => null);
            if (st && st.mtimeMs < cutoff) await fs.promises.unlink(fp).catch(() => {});
        }
    } catch (e) { /* 目录不存在时忽略 */ }
};

handleIpc('open-image', async () => {
    const st = loadState();
    const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择照片',
        defaultPath: validDir(st.lastOpenDir) ? st.lastOpenDir : undefined,
        filters: IMAGE_FILTERS,
        properties: ['openFile']
    });
    if (canceled || filePaths.length === 0) return null;
    saveState({ lastOpenDir: path.dirname(filePaths[0]) });
    const fp = filePaths[0];
    const size = fs.statSync(fp).size;
    const reason = imageRejectReason(fp, size);
    if (reason) return { error: `图片过大（${reason}），已跳过` };
    allowImagePath(fp);
    return { name: path.basename(fp), path: fp, size, raw: isRaw(fp), exif: await readPhotoExif(fp) };
});

handleIpc('open-images', async () => {
    const st = loadState();
    const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择照片（可多选，第一张会成为当前主图）',
        defaultPath: validDir(st.lastOpenDir) ? st.lastOpenDir : undefined,
        filters: IMAGE_FILTERS,
        properties: ['openFile', 'multiSelections']
    });
    if (canceled || !filePaths.length) return null;
    saveState({ lastOpenDir: path.dirname(filePaths[0]) });
    // 并发解析 EXIF:头部读取后单张约 1ms,但串行 await 会线性累加(Promise.all 保序)
    const items = (await Promise.all(filePaths.map(async (fp) => {
        const size = fs.statSync(fp).size;
        if (imageRejectReason(fp, size)) return null;
        allowImagePath(fp);
        return { name: path.basename(fp), path: fp, size, raw: isRaw(fp), exif: await readPhotoExif(fp) };
    }))).filter(Boolean);
    // 全部被拒时以前返回 null，渲染层当成「用户取消」静默退出：
    // 用户选了图却什么都没发生，也不知道是尺寸/体积超限。给一条能读的原因。
    if (!items.length) return { error: `所选 ${filePaths.length} 张都超过大小或像素上限，已跳过` };
    return items;
});

// 拖放:渲染进程只拿得到 File 对象,这里把路径交给主进程统一递归收集(含文件夹)
handleIpc('collect-images', async (_e, paths) => {
    if (!Array.isArray(paths) || !paths.length) return { items: [], skipped: 0 };
    const r = await collectImageFiles(paths);
    return { items: await attachExif(r.items), skipped: r.skipped };
});

handleIpc('open-image-folder', async () => {
    const st = loadState();
    const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择照片文件夹（含子文件夹）',
        defaultPath: validDir(st.lastOpenDir) ? st.lastOpenDir : undefined,
        properties: ['openDirectory']
    });
    if (canceled || !filePaths.length) return null;
    saveState({ lastOpenDir: filePaths[0] });
    const r = await collectImageFiles([filePaths[0]]);
    return { items: await attachExif(r.items), skipped: r.skipped };
});

// 从系统剪贴板读图片(截图/网页复制):落盘为 PNG,后续与普通导入完全一致
handleIpc('read-clipboard-image', async () => {
    try {
        const img = clipboard.readImage();
        if (!img || img.isEmpty()) return null;
        const dir = pasteDir();
        await fs.promises.mkdir(dir, { recursive: true });
        const fp = path.join(dir, `paste-${Date.now()}.png`);
        await fs.promises.writeFile(fp, img.toPNG());
        allowImagePath(fp);
        const size = img.getSize();
        return {
            name: path.basename(fp), path: fp, size: fs.statSync(fp).size,
            width: size.width, height: size.height, exif: {}
        };
    } catch (e) {
        console.warn('[clipboard] 读取图片失败:', e && e.message);
        return null;
    }
});

handleIpc('read-exif', (_e, filePath) => {
    // 与其他敏感处理器对齐：只允许主框架调用，避免被（理论上不存在的）子框架借 EXIF 读取
    // 任意图片元数据（含可能携带的 GPS）。主窗口本身即受信帧，不会误伤正常读取。
    if (!isTrustedFrame(_e)) return {};
    const p = String(filePath || '');
    // 草稿恢复时先读 EXIF 再交给 <img>:这里顺带把路径登记进 qflocal 白名单。
    // 非图片扩展名/超大图直接拒绝,避免 read-exif 变成任意文件探测或解码炸弹入口。
    if (!SERVABLE_IMAGE_EXT.has(path.extname(p).toLowerCase())) return {};
    try {
        const size = fs.statSync(p).size;
        if (imageRejectReason(p, size)) return {};
    } catch (e) { return {}; }
    if (!allowImagePath(p)) return {};
    return readPhotoExif(p);
});

// 贴纸 / 自定义图标:体积小且须内嵌进模板(导出/导入不丢),仍走 base64 dataUrl
handleIpc('open-sticker-image', async () => {
    const st = loadState();
    const { canceled, filePaths } = await dialog.showOpenDialog({
        title: '选择贴纸 / 图标图片',
        defaultPath: validDir(st.lastOpenDir) ? st.lastOpenDir : undefined,
        filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }],
        properties: ['openFile']
    });
    if (canceled || filePaths.length === 0) return null;
    saveState({ lastOpenDir: path.dirname(filePaths[0]) });
    const fp = filePaths[0];
    const size = fs.statSync(fp).size;
    if (size > 64 * 1024 * 1024) return { error: '贴纸图片超过 64MB，已跳过' };
    const dim = imageSize(fp);
    if (dim && dim.width * dim.height > MAX_IMAGE_PIXELS) return { error: '贴纸图片像素超过 2 亿，已跳过' };
    return { name: path.basename(fp), data: fs.readFileSync(fp).toString('base64') };
});

handleIpc('save-image-base64', async (_e, { data, filename, colorSpace }) => {
    if (!isTrustedFrame(_e)) return false;
    const st = loadState();
    const dir = validDir(st.lastExportDir) ? st.lastExportDir : null;
    // 目标目录已有同名文件时自动加号,再次导出数字继续递增
    const safeName = safeExportName(filename, 'photo.png');
    const def = dir ? freeFilePath(dir, safeName) : safeName;
    // 默认过滤器跟随目标文件名扩展名:此前 PNG 恒排第一,导 JPG/WebP 时保存框先显示「PNG 图片」,
    // 一路回车就会拿到扩展名与内容不一致的文件。
    const ext = String(path.extname(safeName) || '.png').slice(1).toLowerCase();
    const allFilters = [
        { name: 'PNG 图片', extensions: ['png'] },
        { name: 'JPEG 图片', extensions: ['jpg', 'jpeg'] },
        { name: 'WebP 图片', extensions: ['webp'] }
    ];
    const matchFilter = allFilters.find(f => f.extensions.indexOf(ext) >= 0);
    const filters = matchFilter ? [matchFilter].concat(allFilters.filter(f => f !== matchFilter)) : allFilters;
    const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出图片',
        defaultPath: def,
        filters: filters
    });
    if (canceled || !filePath) return false;
    if (!EXPORT_EXTS.has(path.extname(filePath).toLowerCase())) return false;
    fs.writeFileSync(filePath, applyExportColorProfile(Buffer.from(data, 'base64'), { colorSpace }));
    saveState({ lastExportDir: path.dirname(filePath) });
    return true;
});

handleIpc('save-images-batch', async (_e, files) => {
    if (!isTrustedFrame(_e)) return BLOCKED;
    // files: [{ data, filename }]
    if (!Array.isArray(files) || !files.length || files.length > 1000) return { canceled: true, error: '文件数量不合法' };
    let dir = null;
    const st = loadState();
    try {
        const res = await dialog.showOpenDialog({
            title: '选择导出目录',
            defaultPath: validDir(st.lastExportDir) ? st.lastExportDir : undefined,
            properties: ['openDirectory', 'createDirectory']
        });
        if (res.canceled || !res.filePaths.length) return { canceled: true };
        dir = res.filePaths[0];
    } catch (e) { return { canceled: true, error: String(e) }; }
    saveState({ lastExportDir: dir });
    let ok = 0, fail = 0;
    const written = new Set();
    try {
        for (const f of files) {
            if (!f || !f.data) { fail++; continue; }
            try {
                // 目录里已有同名文件(含本次已写入)时自动加号。
                // filename 来自渲染层,先收成单段安全文件名,避免 ..\ 写出所选目录。
                const safeName = safeExportName(f.filename, 'photo.png');
                const dest = resolveInside(dir, freeFilePath(dir, safeName, written));
                if (!dest) { fail++; continue; }
                fs.writeFileSync(dest, applyExportColorProfile(Buffer.from(f.data, 'base64'), f));
                written.add(path.basename(dest));
                ok++;
            } catch (e) { fail++; }
            // 必须用 handler 的形参(_e);这里原来写的是不存在的 `event`,
            // 一进循环就抛 ReferenceError 并被外层 catch 吞掉 → 只写完第 1 个文件。
            sendExportProgress(_e.sender, { done: ok + fail, total: files.length });
        }
    } catch (e) { return { ok, fail, error: String(e) }; }
    return { ok, fail, dir };
});

// 先选好保存位置再导出:多文件选目录,单文件选文件(带默认文件名)
// 用户在「设置 → 默认导出位置」里指定过文件夹时直接落进去、不再弹框（ask=true 可临时改为询问）。
handleIpc('pick-export-location', async (_e, payload) => {
    const { count, hintName, ask } = payload || {};
    const st = loadState();
    const prefDir = (st.prefs && validDir(st.prefs.defaultExportDir)) ? st.prefs.defaultExportDir : null;
    if (prefDir && !ask) {
        const auto = autoExportTarget(prefDir, count, hintName, { validDir, freeFilePath });
        if (auto) {
            // lastExportDir 也同步一下：用户之后清掉默认位置，保存框仍从这里开始
            saveState({ lastExportDir: prefDir });
            return approveExportLocation(auto);
        }
    }
    const dir0 = validDir(st.lastExportDir) ? st.lastExportDir : undefined;
    if (count > 1) {
        const res = await dialog.showOpenDialog({
            title: '选择导出目录',
            defaultPath: dir0,
            properties: ['openDirectory', 'createDirectory']
        });
        if (res.canceled || !res.filePaths.length) return { canceled: true };
        const dir = res.filePaths[0];
        saveState({ lastExportDir: dir });
        return approveExportLocation({ mode: 'dir', dir });
    }
    const hint = safeExportName(hintName || 'photo.jpg', 'photo.jpg');
    const def = dir0 ? freeFilePath(dir0, hint) : hint;
    // 默认过滤器跟随目标扩展名：此前 PNG 恒排第一，导 JPG/WebP 时保存框先显示「PNG 图片」，
    // 一路回车就会拿到扩展名与内容不一致的文件（save-image-base64 早就修过，这里是对齐）。
    const hintExt = (hint.match(/\.[a-zA-Z0-9]{1,5}$/) || ['.png'])[0].slice(1).toLowerCase();
    const allFilters = [
        { name: 'PNG 图片', extensions: ['png'] },
        { name: 'JPEG 图片', extensions: ['jpg', 'jpeg'] },
        { name: 'WebP 图片', extensions: ['webp'] }
    ];
    const matchFilter = allFilters.find(f => f.extensions.indexOf(hintExt) >= 0);
    const filters = matchFilter ? [matchFilter].concat(allFilters.filter(f => f !== matchFilter)) : allFilters;
    const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出图片',
        defaultPath: def,
        filters: filters
    });
    if (canceled || !filePath) return { canceled: true };
    // 用户手敲文件名没带扩展名时,按默认导出格式补全,避免写出无法打开的无后缀文件
    let fp = filePath;
    if (!/\.[a-zA-Z0-9]{1,5}$/.test(fp)) {
        // 用清洗后的 hint：未传 hintName 时 raw 值可能是 undefined，.match 会抛错
        const ext0 = (hint.match(/\.[^.]+$/) || ['.png'])[0];
        fp += ext0;
    }
    saveState({ lastExportDir: path.dirname(fp) });
    return approveExportLocation({ mode: 'file', filePath: fp });
});

// 「设置 → 默认导出位置」：选一个固定文件夹存进 prefs。
// 存的是用户亲自在系统框里选的目录，所以之后 autoExportTarget 直接复用是安全的。
handleIpc('pick-default-export-dir', async (event) => {
    if (!isTrustedFrame(event)) return BLOCKED;
    const st = loadState();
    const cur = (st.prefs && validDir(st.prefs.defaultExportDir)) ? st.prefs.defaultExportDir : undefined;
    const opts = {
        title: '选择默认导出文件夹',
        defaultPath: cur,
        properties: ['openDirectory', 'createDirectory']
    };
    // 挂到父窗口上做成模态：无父窗口的对话框在 Windows 上可能被主窗口盖住，
    // 用户看到的就是「点了没反应」（其实框已经开了，只是藏在后面）。
    const parent = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const dir = res.filePaths[0];
    saveState({ prefs: { defaultExportDir: dir } });
    return { ok: true, dir };
});

// 把已渲染好的导出数据写入选好的位置。
// 条目带 originalPath 时,经 exif-write 把原图 EXIF 移植进 JPEG 字节(失败静默回退为原字节)。
handleIpc('write-export-files', async (event, payload) => {
    if (!isTrustedFrame(event)) return BLOCKED;
    const files = payload && payload.files;
    if (!Array.isArray(files) || !files.length) return { ok: 0, fail: files ? files.length : 0 };
    if (files.length > 1000) return { ok: 0, fail: files.length, error: '文件数量超过上限' };
    // location 只认 pick-export-location 发出去的令牌,渲染层传来的 dir/filePath 不可信。
    const token = payload && payload.location && payload.location.token;
    const location = token && approvedExportLocations.get(token);
    if (!location) return { ok: 0, fail: files.length, error: '导出位置未授权,请重新选择导出目录' };
    if (location.mode === 'file') {
        if (!EXPORT_EXTS.has(path.extname(location.filePath).toLowerCase())) {
            return { ok: 0, fail: 1, error: '不支持的导出格式' };
        }
        try {
            fs.writeFileSync(location.filePath,
                applyExportColorProfile(await exifWrite.applyExifToExportItem(files[0]), files[0]));
            sendExportProgress(event.sender, { done: 1, total: 1 });
            return { ok: 1, fail: 0 };
        } catch (e) {
            const reason = String((e && e.message) || e);
            return { ok: 0, fail: 1, error: reason,
                failures: [{ name: path.basename(location.filePath), reason }] };
        }
    }
    if (location.mode !== 'dir') return { ok: 0, fail: files.length, error: '导出位置无效' };
    try {
        const st = fs.statSync(location.dir);
        if (!st.isDirectory()) return { ok: 0, fail: files.length, error: '导出目录无效' };
    } catch (e) { return { ok: 0, fail: files.length, error: '导出目录不存在' }; }
    let ok = 0;
    // 逐文件记下失败项：以前只在 catch 里 fail++，界面只知道「失败 3」，
    // 不知道是哪 3 张、为什么失败，更没法只重试这 3 张。
    const failures = [];
    const failItem = (f, reason) => {
        failures.push({
            name: String((f && (f.filename || f.stem)) || '未命名'),
            reason: String(reason || '写入失败')
        });
    };
    const written = new Set();
    try {
        for (const f of files) {
            // 空 data/bytes 也算一格并上报,否则 done 会卡在倒数一格不动
            if (!f || (!f.data && !f.bytes)) { failItem(f, '没有图像数据（渲染失败）'); }
            else {
                try {
                    const destDir = safeSubdir(location.dir, f.subdir);
                    if (destDir !== path.resolve(location.dir)) fs.mkdirSync(destDir, { recursive: true });
                    const fallback = (f.stem ? String(f.stem) : 'photo') + '.' + (f.ext || 'png');
                    const safeName = safeExportName(f.filename || fallback, 'photo.png');
                    const dest = resolveInside(destDir, freeFilePath(destDir, safeName, written));
                    if (!dest) { failItem({ filename: safeName }, '文件名无效'); }
                    else {
                        fs.writeFileSync(dest, applyExportColorProfile(await exifWrite.applyExifToExportItem(f), f));
                        written.add(path.basename(dest));
                        ok++;
                    }
                } catch (e) { failItem(f, (e && e.message) || e); }
            }
            // 目录分支原来不发这个事件,渲染层 onExportProgress 永远收不到 →
            // 九宫格批量导出的进度条永远停在 2% / 「写盘 0/N」。逐张上报。
            sendExportProgress(event.sender, { done: ok + failures.length, total: files.length }, payload && payload.silent);
        }
    } catch (e) { return { ok, fail: failures.length, error: String(e), failures }; }
    return { ok, fail: failures.length, failures };
});

    // 重复启动时把已有窗口拉到前台。只调 focus() 在 Windows 上不够:窗口被别的程序
    // 盖住时,前台锁会让 focus() 只闪一下任务栏,用户看到的就是"启动了但什么都没出现"。
    // 置顶再取消是能稳定抢到前台的顺序;flashFrame 兜底提示任务栏。
    const focusMainWindow = () => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) { createWindow(); return; }
        if (win.isMinimized()) win.restore();
        if (!win.isVisible()) win.show();
        win.moveTop();
        if (process.platform === 'win32') {
            win.setAlwaysOnTop(true);
            win.focus();
            win.setAlwaysOnTop(false);
            win.flashFrame(true);
            setTimeout(() => { if (win && !win.isDestroyed()) win.flashFrame(false); }, 1500);
        } else {
            win.focus();
        }
    };
    app.on('second-instance', focusMainWindow);
    app.on('activate', focusMainWindow);
}
