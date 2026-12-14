'use strict';
/* P1 原生适配层：Capacitor 插件 + 浏览器降级。
   对上暴露 window.qfsNative（手机专用）与 window.qingframe（兼容桌面同步模块的子集）。 */
(function () {
    const C = window.Capacitor || {};
    const isNative = typeof C.isNativePlatform === 'function' && C.isNativePlatform();
    const platform = typeof C.getPlatform === 'function' ? C.getPlatform() : 'web';

    const plugins = {};
    function plugin(name) {
        if (!isNative) return null;
        if (!plugins[name]) plugins[name] = C.registerPlugin(name);
        return plugins[name];
    }

    const progressListeners = new Set();
    const prefs = (() => {
        try { return JSON.parse(localStorage.getItem('qfm_prefs') || '{}') || {}; }
        catch (_) { return {}; }
    })();

    /* ── 选图：Web 与原生都走 <input type=file>，原生端会调起系统图库/文件应用 ── */
    let fileInput = null;
    // 每张失败的照片都留一条原因：旧代码 catch 里什么都不做，RAW 解码失败时
    // 用户只看到「没反应」，分不清是没选图还是解码器坏了。
    let pickErrors = [];
    function getPickErrors() { return pickErrors.slice(); }

    function notify(text, ms) {
        if (typeof window.qfHint === 'function') window.qfHint(text, ms);
    }

    /* ── 二进制工具：base64 只在写原生文件时出现一次，不再 dataURL ↔ bytes 来回倒 ── */
    function bytesToBase64(bytes) {
        let bin = '';
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
        for (let i = 0; i < u8.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        }
        return btoa(bin);
    }
    function base64ToBytes(str) {
        const bin = atob(String(str || ''));
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    function blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result || '').split(',').pop() || '');
            fr.onerror = () => reject(new Error('读取导出文件失败'));
            fr.readAsDataURL(blob);
        });
    }
    function fileBytes(input) {
        if (input instanceof Blob) return input.arrayBuffer();
        const url = String(input || '');
        const base64 = url.split(',').pop() || '';
        return Promise.resolve(base64ToBytes(base64).buffer);
    }

    function drawDown(img, max) {
        const iw = img.naturalWidth || img.width || 0;
        const ih = img.naturalHeight || img.height || 0;
        const k = Math.min(1, max / Math.max(iw, ih));
        const w = Math.max(1, Math.round(iw * k));
        const h = Math.max(1, Math.round(ih * k));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        cv.naturalWidth = w; cv.naturalHeight = h; cv.complete = true;
        return cv;
    }

    function loadImageFile(file) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                try { URL.revokeObjectURL(url); } catch (_) {}
                resolve(img);
            };
            img.onerror = () => {
                try { URL.revokeObjectURL(url); } catch (_) {}
                reject(new Error('图片格式无法解码'));
            };
            img.src = url;
        });
    }

    // JPEG 的 EXIF 用渲染端已有的 exif.js（纯 DataView，不依赖 Node）解析，
    // 形状与桌面 engine 读的 image.exif 一致，参数条才能自动识别品牌/型号/光圈/快门/ISO/焦距。
    async function readExif(file) {
        if (typeof window.__parseExif !== 'function' || typeof window.__exifSummary !== 'function') return {};
        try {
            const ab = await file.arrayBuffer();
            const raw = window.__parseExif(ab);
            const out = window.__exifSummary(raw) || {};
            // 原始 APP1 段留作导出写回(保留拍摄时间)。单独存字段,不进 exifSummary,
            // 免得 JSON.stringify 草稿时被塞进 localStorage。读取失败不影响参数解析。
            try {
                if (typeof window.__exifApp1 === 'function') {
                    const seg = window.__exifApp1(ab);
                    if (seg && seg.length) out.__app1 = seg;
                }
            } catch (_) {}
            return out;
        } catch (_) { return {}; }
    }

    /* ── iOS 选图落地：WKWebView 的 file input 给的是临时文件，不能留到导出时再读。
          选图成功后立刻复制进沙盒 CACHE，并把真正可重复读取的 File 交回上层。 ── */
    const PICK_PREFIX = 'qfspick_';
    async function stashFile(file) {
        if (!isNative || !file || typeof file.arrayBuffer !== 'function') return file;
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const safe = String(file.name || 'photo').replace(/[\\/:*?"<>|]+/g, '_');
            const stored = PICK_PREFIX + Date.now() + '_' + Math.random().toString(36).slice(2) + '_' + safe;
            const FS = plugin('Filesystem');
            await FS.writeFile({ directory: 'CACHE', path: stored, data: bytesToBase64(bytes), encoding: 'base64' });
            const copy = new File([bytes], safe, { type: file.type || '' });
            copy.__qfsStored = stored;
            return copy;
        } catch (e) {
            // 沙盒写入失败时退回原 File：浏览器/部分 WebView 里原文件本来就可重复读取
            console.warn('[qfs] 选图缓存失败，沿用原文件', e);
            return file;
        }
    }
    async function restoreStashedFiles() {
        if (!isNative) return [];
        try {
            const FS = plugin('Filesystem');
            const r = await FS.readdir({ directory: 'CACHE' });
            const out = [];
            for (const entry of (r && r.files) || []) {
                if (!String(entry.name || '').startsWith(PICK_PREFIX)) continue;
                try {
                    const got = await FS.readFile({ directory: 'CACHE', path: entry.name, encoding: 'base64' });
                    const bytes = base64ToBytes(got.data);
                    const name = String(entry.name).slice(PICK_PREFIX.length).replace(/^\d+_[\w]+_/, '') || 'photo';
                    const file = new File([bytes], name, { type: '' });
                    file.__qfsStored = entry.name;
                    out.push(file);
                } catch (_) { /* 单个坏文件跳过 */ }
            }
            return out;
        } catch (_) { return []; }
    }
    async function removeStashed(name) {
        if (!isNative || !name) return;
        try { await plugin('Filesystem').deleteFile({ directory: 'CACHE', path: String(name) }); }
        catch (_) {}
    }

    // 先让系统/WebView 解；HEIC 在 Android WebView 上经常直接失败，
    // 这时再懒加载 libheif(WASM) 兜底。解码结果统一缩到 1600px 预览。
    async function decodeStill(file) {
        const name = file.name || '';
        try {
            const img = await loadImageFile(file);
            return {
                el: drawDown(img, 1600),
                srcW: img.naturalWidth || img.width,
                srcH: img.naturalHeight || img.height,
                exif: await readExif(file),
                heic: false
            };
        } catch (e) {
            if (!/\.(heic|heif)$/i.test(name) || typeof window.qfHeicDecode !== 'function') throw e;
            notify('系统无法解码 HEIC，正在用内置解码器…', 12000);
            const full = await window.qfHeicDecode(file);
            const srcW = full.naturalWidth || full.width;
            const srcH = full.naturalHeight || full.height;
            const el = drawDown(full, 1600);
            try { full.width = 0; full.height = 0; } catch (_) {}
            return { el, srcW, srcH, exif: {}, heic: true };
        }
    }

    let pickInFlight = false;
    function pickImages(onProgress) {
        // 选图走的是同一个 fileInput；并发调用会互相覆盖 onchange，
        // 两次点击会变成「点了没反应」。同一时刻只允许一次选图。
        if (pickInFlight) {
            notify('上一次选图还没结束，请稍候再试');
            return Promise.resolve([]);
        }
        pickInFlight = true;
        return new Promise((resolve) => {
            if (!fileInput) {
                fileInput = document.createElement('input');
                fileInput.type = 'file';
                fileInput.multiple = true;
                fileInput.accept = 'image/*,.heic,.cr2,.nef,.arw,.dng,.raf,.orf,.rw2,.pef,.srw,.raw';
                fileInput.style.display = 'none';
                document.body.appendChild(fileInput);
            }
            fileInput.value = '';
            pickErrors = [];
            let settled = false;
            let focusTimer = 0;
            let watchdog = 0;
            const onFocus = () => {
                clearTimeout(focusTimer);
                // 用户取消选择时没有 change 事件；回到页面后若仍没有文件就当取消。
                // 有文件时 files.length > 0，不会被这里提前结束。
                focusTimer = setTimeout(() => {
                    if (!fileInput.files || !fileInput.files.length) done([]);
                }, 600);
            };
            const done = (out) => {
                if (settled) return;
                settled = true;
                pickInFlight = false;
                clearTimeout(focusTimer);
                clearTimeout(watchdog);
                window.removeEventListener('focus', onFocus);
                fileInput.onchange = null;
                fileInput.oncancel = null;
                resolve(out);
            };
            fileInput.onchange = async () => {
                // 已经拿到文件，取消看门狗，别在解码途中把 Promise 结束掉
                clearTimeout(watchdog);
                const files = Array.from(fileInput.files || []);
                const out = [];
                if (typeof onProgress === 'function') onProgress(0, files.length);
                for (let i = 0; i < files.length; i++) {
                    const f = files[i];
                    try {
                        if (/\.(arw|cr2|nef|dng|raf|orf|rw2|pef|srw|raw)$/i.test(f.name)) {
                            if (window.QF_RAW_READY) await window.QF_RAW_READY;
                            if (typeof window.qfRawDecode !== 'function') throw new Error('RAW 解码器尚未就绪');
                            const decoded = await window.qfRawDecode(f);
                            decoded.file = await stashFile(f);
                            out.push(decoded);
                        } else {
                            const dec = await decodeStill(f);
                            out.push({
                                el: dec.el, name: f.name, w: dec.el.width, h: dec.el.height,
                                srcW: dec.srcW, srcH: dec.srcH, heic: dec.heic,
                                exif: dec.exif || {}, grade: null, file: await stashFile(f)
                            });
                        }
                    } catch (e) {
                        // 单张失败不影响其他照片，但要留下可展示的原因
                        pickErrors.push({ name: f.name, error: String((e && e.message) || e) });
                    }
                    // 每张（无论成功失败）都推进一次，RAW 解码慢时用户能看到真实进度
                    if (typeof onProgress === 'function') onProgress(i + 1, files.length);
                }
                done(out);
            };
            // 新版 Chromium 支持 cancel 事件（Android WebView 可能没有，focus 兜底）
            fileInput.oncancel = () => done([]);
            // 最后一道保险：个别 WebView 既不发 cancel 也不发 focus，Promise 永不结束
            // 会把「导入」永久卡住。3 分钟后按取消处理，允许重新选图。
            watchdog = setTimeout(() => {
                if (!fileInput.files || !fileInput.files.length) done([]);
            }, 180000);
            window.addEventListener('focus', onFocus);
            fileInput.click();
        });
    }

    /* ── 保存 / 分享 ── */
    async function saveImage(input, filename) {
        const isBlob = typeof Blob !== 'undefined' && input instanceof Blob;
        const url = isBlob ? '' : String(input || '');
        try {
            if (isNative) {
                const base64 = isBlob ? await blobToBase64(input) : (url.split(',').pop() || '');
                const FS = plugin('Filesystem');
                const r = await FS.writeFile({ directory: 'CACHE', path: filename, data: base64, encoding: 'base64' });
                const uri = r && r.uri;
                const Share = plugin('Share');
                await Share.share({ title: '清框影', text: '照片已做好', url: uri, dialogTitle: '保存到相册或分享' });
                return { ok: true, mode: 'native', uri };
            }
        } catch (e) {
            const msg = String((e && e.message) || e);
            // 用户在系统分享面板点了取消：不是失败，界面应提示「已取消」
            return { ok: false, canceled: /cancel|取消|dismiss/i.test(msg), error: msg };
        }
        // 浏览器降级：Blob 直接 blob: 下载，不再在内存里摊开一整串 base64
        try {
            const a = document.createElement('a');
            if (isBlob) {
                const objectUrl = URL.createObjectURL(input);
                a.href = objectUrl;
                a.download = filename;
                document.body.appendChild(a); a.click(); a.remove();
                setTimeout(() => { try { URL.revokeObjectURL(objectUrl); } catch (_) {} }, 1000);
            } else {
                a.href = url.startsWith('data:') ? url : ('data:image/png;base64,' + (url.split(',').pop() || ''));
                a.download = filename;
                document.body.appendChild(a); a.click(); a.remove();
            }
            return { ok: true, mode: 'download' };
        } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    }

    // 批量导出：先把每张写进缓存目录（不弹分享），最后由 shareFiles 一次分享。
    // 逐张走分享面板的话，9 张照片要点 9 次系统弹窗，实际不可用。
    async function writeCacheFile(input, filename) {
        if (!isNative) return '';
        const isBlob = typeof Blob !== 'undefined' && input instanceof Blob;
        const base64 = isBlob
            ? await blobToBase64(input)
            : (String(input || '').split(',').pop() || '');
        const FS = plugin('Filesystem');
        const r = await FS.writeFile({ directory: 'CACHE', path: filename, data: base64, encoding: 'base64' });
        return (r && r.uri) || '';
    }
    // 分享完（或取消后）删掉本批缓存文件，避免 CACHE 无限堆积
    async function removeCacheFiles(uris) {
        if (!isNative) return 0;
        let n = 0;
        for (const uri of (uris || []).filter(Boolean)) {
            const name = decodeURIComponent(String(uri).split('/').pop().split('?')[0] || '');
            if (!name) continue;
            try { await plugin('Filesystem').deleteFile({ directory: 'CACHE', path: name }); n++; }
            catch (_) {}
        }
        return n;
    }
    // 「我的 → 存储与缓存」用：列目录 + 一次清空。只碰 CACHE，不动照片/风格/偏好。
    async function listCacheFiles() {
        if (!isNative) return [];
        try {
            const r = await plugin('Filesystem').readdir({ directory: 'CACHE', path: '' });
            const files = (r && r.files) || [];
            return files.map((f) => (typeof f === 'string'
                ? { name: f, size: 0 }
                : { name: String(f.name || ''), size: Number(f.size) || 0 }))
                .filter((f) => f.name);
        } catch (_) { return []; }
    }
    async function clearCacheDir() {
        const files = await listCacheFiles();
        let n = 0;
        for (const f of files) {
            try { await plugin('Filesystem').deleteFile({ directory: 'CACHE', path: f.name }); n++; }
            catch (_) {}
        }
        return n;
    }
    async function shareFiles(uris, text) {
        const list = (uris || []).filter(Boolean);
        if (!list.length) return { ok: false, error: '没有可分享的文件' };
        if (!isNative) return { ok: false, error: '浏览器不支持多文件分享' };
        try {
            const Share = plugin('Share');
            // Capacitor Share 的 files 只在 iOS / Android 生效，一次把整批交给系统面板
            await Share.share({
                title: '清框影',
                text: String(text || `清框影 · ${list.length} 张照片`),
                files: list,
                dialogTitle: '保存到相册或分享'
            });
            return { ok: true, count: list.length };
        } catch (e) {
            const msg = String((e && e.message) || e);
            return { ok: false, canceled: /cancel|取消|dismiss/i.test(msg), error: msg };
        }
    }

    // 配置文件（JSON / 分享码）的写出：原生走 Filesystem + Share，浏览器走 Blob 下载
    // 一键存相册：把图片字节直接交给原生插件写入系统相册。
    // 不再绕「先写缓存 → 插件读 file:// URI」这条路：部分机型 ContentResolver 读不了
    // 应用的私有 file URI，导致保存静默失败。真实错误信息一律回传给界面。
    async function saveToAlbum(blob, filename) {
        // web 调试环境没有相册插件，退回下载；显式走对外接口便于测试桩捕获
        if (!isNative) {
            return (window.qfsNative && typeof window.qfsNative.saveImage === 'function')
                ? window.qfsNative.saveImage(blob, filename)
                : saveImage(blob, filename);
        }
        try {
            const Album = plugin('QfsAlbum');
            if (!Album || typeof Album.save !== 'function') throw new Error('相册插件未注册');
            const data = await blobToBase64(blob);
            const mime = (blob && blob.type) || 'image/jpeg';
            const r = await Album.save({ data, name: filename, mime });
            // 原生 resolve 只在真正写完后发生；任何失败都走 reject
            if (r && r.ok === false) throw new Error(r.error || '相册写入失败');
            return { ok: true, mode: 'album' };
        } catch (e) {
            const msg = String((e && e.message) || e);
            console.warn('[qfs] 存相册失败', msg);
            return { ok: false, canceled: /cancel|取消|dismiss/i.test(msg), error: msg };
        }
    }

    async function saveText(text, filename, mime) {
        const name = String(filename || 'export.txt');
        try {
            if (isNative) {
                const FS = plugin('Filesystem');
                const r = await FS.writeFile({
                    directory: 'CACHE', path: name, data: String(text), encoding: 'utf8'
                });
                const Share = plugin('Share');
                await Share.share({ title: '清框影', text: '配置文件', url: r && r.uri,
                    dialogTitle: '保存或分享配置' });
                return { ok: true, mode: 'native', uri: r && r.uri };
            }
        } catch (e) {
            const msg = String((e && e.message) || e);
            return { ok: false, canceled: /cancel|取消|dismiss/i.test(msg), error: msg };
        }
        try {
            const url = URL.createObjectURL(new Blob([String(text)], { type: mime || 'text/plain' }));
            const a = document.createElement('a');
            a.href = url; a.download = name;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 1000);
            return { ok: true, mode: 'download' };
        } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    }

    // 选一个 JSON / .qfs 配置文件；取消时 resolve(null)，不会把 UI 卡死
    function pickJson() {
        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json,.qfs,application/json,text/plain';
            input.style.display = 'none';
            document.body.appendChild(input);
            let settled = false;
            const done = (v) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                input.onchange = null; input.oncancel = null;
                input.remove();
                resolve(v);
            };
            input.onchange = async () => {
                const f = input.files && input.files[0];
                if (!f) { done(null); return; }
                try { done({ name: f.name, text: await f.text() }); }
                catch (e) { done({ error: String((e && e.message) || e) }); }
            };
            input.oncancel = () => done(null);
            const timer = setTimeout(() => done(null), 180000);
            input.click();
        });
    }

    // 选一个 Lightroom / Camera Raw 导出的 .xmp 预设；取消时 resolve(null)
    function pickXmp() {
        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.xmp,application/rdf+xml,text/xml,text/plain';
            input.style.display = 'none';
            document.body.appendChild(input);
            let settled = false;
            const done = (v) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                input.onchange = null; input.oncancel = null;
                input.remove();
                resolve(v);
            };
            input.onchange = async () => {
                const f = input.files && input.files[0];
                if (!f) { done(null); return; }
                try { done({ name: f.name, text: await f.text() }); }
                catch (e) { done({ error: String((e && e.message) || e) }); }
            };
            input.oncancel = () => done(null);
            const timer = setTimeout(() => done(null), 180000);
            input.click();
        });
    }

    // 选一个 zip / Eagle 素材包；取消时 resolve(null)，不会把 UI 卡死
    function pickZip() {
        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.zip,.eaglepack,application/zip,application/x-zip-compressed,application/octet-stream';
            input.style.display = 'none';
            document.body.appendChild(input);
            let settled = false;
            const done = (v) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                input.onchange = null; input.oncancel = null;
                input.remove();
                resolve(v);
            };
            input.onchange = async () => {
                const f = input.files && input.files[0];
                if (!f) { done(null); return; }
                try { done({ name: f.name, buffer: await f.arrayBuffer() }); }
                catch (e) { done({ error: String((e && e.message) || e) }); }
            };
            input.oncancel = () => done(null);
            const timer = setTimeout(() => done(null), 180000);
            input.click();
        });
    }

    /* ── 偏好 ── */
    async function getPrefs() {
        if (isNative) {
            try {
                const r = await plugin('Preferences').get({ key: 'qfm_prefs' });
                const v = JSON.parse(r.value || '{}') || {};
                // 把原生端的值并回本地副本，否则之后 savePrefs 会拿旧副本
                // 整体覆盖，原生端后来写入的偏好会被悄悄回滚。
                Object.assign(prefs, v);
                return v;
            } catch (_) { /* 回退 localStorage */ }
        }
        return prefs;
    }
    async function savePrefs(patch) {
        Object.assign(prefs, patch || {});
        try { localStorage.setItem('qfm_prefs', JSON.stringify(prefs)); } catch (_) {}
        if (isNative) {
            try { await plugin('Preferences').set({ key: 'qfm_prefs', value: JSON.stringify(prefs) }); }
            catch (_) { /* 本地副本已写 */ }
        }
        progressListeners.forEach((fn) => fn({ type: 'prefs', patch }));
        return { ok: true };
    }

    /* ── 偏好镜像：收藏 / 我的风格 / 调色预设 / 草稿等也写进原生 Preferences。
          浏览器端 localStorage 可能被 WebView 在低存储时清掉，原生端有这份镜像就能恢复。 ── */
    const LOCAL_MIRROR_KEY = 'qfm_local';
    function readMirror() {
        try { return JSON.parse(prefs[LOCAL_MIRROR_KEY] || '{}') || {}; }
        catch (_) { return {}; }
    }
    function persistLocal(key, value) {
        try { localStorage.setItem(key, value); } catch (_) {}
        if (!isNative) return;
        const mirror = readMirror();
        mirror[key] = String(value);
        prefs[LOCAL_MIRROR_KEY] = JSON.stringify(mirror);
        plugin('Preferences').set({ key: 'qfm_prefs', value: JSON.stringify(prefs) }).catch(() => {});
    }
    function removeLocal(key) {
        try { localStorage.removeItem(key); } catch (_) {}
        if (!isNative) return;
        const mirror = readMirror();
        delete mirror[key];
        prefs[LOCAL_MIRROR_KEY] = JSON.stringify(mirror);
        plugin('Preferences').set({ key: 'qfm_prefs', value: JSON.stringify(prefs) }).catch(() => {});
    }
    // mobile.js 用 type=module 等这个 Promise 再启动，先补回被清掉的 localStorage
    window.QFS_BOOT = (async () => {
        if (!isNative) return;
        try {
            const r = await plugin('Preferences').get({ key: 'qfm_prefs' });
            const v = JSON.parse(r.value || '{}') || {};
            Object.assign(prefs, v);
            const mirror = readMirror();
            Object.keys(mirror).forEach((k) => {
                try { if (localStorage.getItem(k) == null) localStorage.setItem(k, mirror[k]); }
                catch (_) {}
            });
        } catch (_) {}
    })();

    /* ── 检查更新：只有用户主动点才联网，不自动查、不下载、不上传任何本机数据 ── */
    const UPDATE_URL = 'https://raw.githubusercontent.com/lumos-1s/Qing-Frame-Shadow/main/mobile/version.json';
    const RELEASE_URL = 'https://github.com/lumos-1s/Qing-Frame-Shadow/releases';
    const REPO_SLUG = 'lumos-1s/Qing-Frame-Shadow';
    // 手机版走独立 tag（mobile-v0.1.7），不再用 releases/latest——latest 是移动靶，
    // 桌面每发一版都会把它顶走，APK 就会 404。固定 tag 与桌面发版彻底解耦。
    const MOBILE_TAG_PREFIX = 'mobile-v';
    function apkUrlFor(version) {
        const v = String(version || '').replace(/^v/, '').trim();
        if (!/^\d+(\.\d+){0,3}$/.test(v)) return '';
        return `https://github.com/${REPO_SLUG}/releases/download/${MOBILE_TAG_PREFIX}${v}/qingframe-mobile.apk`;
    }
    // 安装包没上架时原生插件抛的是 "HTTP 404/403/410"；SHA 校验失败是另一类错误，
    // 不能混为一谈——前者该引导去发布页，后者说明包坏了、重下也没用。
    function isMissingApkError(msg) {
        return /\bHTTP\s*(403|404|410)\b/i.test(String(msg || ''));
    }
    // 兜底版本号：正常原生环境优先用 QfsAppUpdate.getVersion() 读 APK 的真实版本，
    // 避免 build.gradle 改了版本而 JS 常量没跟上，导致「检查更新」永远说已是最新。
    const APP_VERSION = '0.1.7';
    function compareVer(a, b) {
        const pa = String(a || '').replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
        const pb = String(b || '').replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
        for (let i = 0; i < 3; i++) {
            const d = (pa[i] || 0) - (pb[i] || 0);
            if (d) return d;
        }
        return 0;
    }
    async function httpGetJson(url) {
        // 原生走 CapacitorHttp（不受 WebView CSP 限制）；浏览器走 fetch（CSP 已放行该域名）
        if (isNative && C.CapacitorHttp && typeof C.CapacitorHttp.get === 'function') {
            const r = await C.CapacitorHttp.get({ url, webFetchExtra: { cache: 'no-store' } });
            const d = r && r.data;
            if (typeof d === 'string') return JSON.parse(d);
            return d;
        }
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.json();
    }
    let versionCache = null;
    async function currentVersion() {
        if (versionCache) return versionCache;
        if (isNative && platform === 'android') {
            const Updater = plugin('QfsAppUpdate');
            if (Updater && typeof Updater.getVersion === 'function') {
                try {
                    const v = await Updater.getVersion();
                    if (v && v.versionName) {
                        versionCache = {
                            name: String(v.versionName).replace(/^v/, ''),
                            code: Number(v.versionCode) || 0
                        };
                        return versionCache;
                    }
                } catch (_) { /* 老版本 APK 没有这个接口，退回常量 */ }
            }
        }
        versionCache = { name: APP_VERSION, code: 0 };
        return versionCache;
    }
    // 发布门禁：清单可能先于 APK 推到 Git（版本号、哈希都填好了，但包还没上传
    // Releases）。这时若照常提示更新，用户点下去只会撞上 404。只有清单显式
    // published:false 才拦；老清单没有这个字段时按已发布处理，免得升级过程中
    // 所有老用户都卡在「永远不提示更新」的黑洞里。
    function versionPublished(info) {
        return !(info && info.published === false);
    }
    async function checkUpdate() {
        try {
            const info = await httpGetJson(UPDATE_URL);
            if (!info || typeof info !== 'object') throw new Error('版本信息格式不对');
            const cur = await currentVersion();
            const latest = String(info.version || '').replace(/^v/, '');
            if (!/^\d+(\.\d+){0,3}/.test(latest)) throw new Error('版本信息缺少有效的 version');
            const latestCode = Number(info.versionCode) || 0;
            const cmp = compareVer(latest, cur.name);
            // 清单没写 apkUrl 时按版本号拼固定 tag 直链，绝不退回 /releases/latest/。
            const apkUrl = String(info.apkUrl || apkUrlFor(latest));
            const sha512 = String(info.sha512 || '').trim();
            // 版本号更高，或版本号相同但版本码更大（避免改了包却忘改版本号）
            const newer = cmp > 0 || (cmp === 0 && latestCode > cur.code);
            const published = versionPublished(info);
            const hasUpdate = published && newer;
            return {
                ok: true, current: cur.name, currentCode: cur.code,
                latest, latestCode, hasUpdate,
                published,
                // 版本更新但还没发布：UI 用它显示「新版准备中」，而不是裸 404。
                pending: !published && newer,
                note: String(info.note || ''),
                url: String(info.url || RELEASE_URL),
                apkUrl, sha512,
                // 只有 Android 原生能装 APK；浏览器/iOS 一律只给「打开 Releases」。
                // 没有 128 位 SHA-512 也绝不下载安装。
                canDownload: hasUpdate && platform === 'android'
                    && /^https:\/\//i.test(apkUrl) && /^[0-9a-f]{128}$/i.test(sha512)
            };
        } catch (e) {
            return { ok: false, current: APP_VERSION,
                error: String((e && e.message) || e), url: RELEASE_URL };
        }
    }
    // 测试钩子：门禁判定是纯函数，单独喂清单比 stub 整条网络链可靠；
    // fetch 替换器让用例能注入任意清单走完 checkUpdate 全链路，返回旧函数便于还原。
    window.__qfVersionPublished = versionPublished;
    window.__qfSetVersionFetch = (fn) => { const old = httpGetJson; httpGetJson = fn; return old; };
    window.__qfApkUrlFor = apkUrlFor;
    window.__qfIsMissingApkError = isMissingApkError;
    // 下载并校验安装：原生 Android 插件做 SHA-512 校验再交给系统安装器；
    // 浏览器调试和 iOS 都没有 APK 安装器，直接打开发布页。
    async function downloadUpdate(info) {
        const url = String((info && info.apkUrl) || '');
        if (!/^https:\/\//i.test(url)) return { ok: false, error: '没有可用的安装包地址' };
        if (!isNative || platform !== 'android') {
            const opened = openExternal(String((info && info.url) || RELEASE_URL));
            return opened ? { ok: true, mode: 'browser' } : { ok: false, error: '无法打开发布页' };
        }
        if (!info || !info.canDownload) return { ok: false, error: '版本清单没有有效的 SHA-512，不能安装' };
        const Updater = plugin('QfsAppUpdate');
        if (!Updater || typeof Updater.download !== 'function') {
            return { ok: false, error: '更新插件不可用' };
        }
        try {
            const r = await Updater.download({
                url,
                sha512: String(info.sha512 || ''),
                name: 'qingframe-update.apk'
            });
            if (!r || !r.uri) throw new Error('下载结果无效');
            await Updater.install({ uri: r.uri });
            return { ok: true, mode: 'native' };
        } catch (e) {
            const msg = String((e && e.message) || e);
            // 包还没传：别把裸 "HTTP 404" 甩给用户，直接把人送到发布页。
            if (isMissingApkError(msg)) {
                const opened = openExternal(String((info && info.url) || RELEASE_URL));
                return {
                    ok: false, fallback: !!opened,
                    error: opened ? '安装包暂未上架，已打开发布页' : '安装包暂未上架，请稍后再试'
                };
            }
            return { ok: false, error: msg };
        }
    }
    function openExternal(url) {
        const u = String(url || '');
        if (!/^https?:\/\//i.test(u)) return false;
        const fallback = () => {
            try {
                const a = document.createElement('a');
                a.href = u;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                document.body.appendChild(a);
                a.click();
                a.remove();
                return true;
            } catch (_) { return false; }
        };
        // WebView 里 <a target=_blank> 不保证会调起系统浏览器，原生侧给一条确定路径
        if (isNative) {
            const Updater = plugin('QfsAppUpdate');
            if (Updater && typeof Updater.openUrl === 'function') {
                try {
                    Updater.openUrl({ url: u }).catch(() => fallback());
                    return true;
                } catch (_) { /* 老版本插件没有这个方法，走 anchor */ }
            }
        }
        return fallback();
    }

    /* ── 模板：原生存沙盒文件，浏览器存 localStorage ── */
    const tplKey = 'qfm_templates';
    function readTplMap() {
        try { return JSON.parse(localStorage.getItem(tplKey) || '{}') || {}; }
        catch (_) { return {}; }
    }
    function writeTplMap(map) { localStorage.setItem(tplKey, JSON.stringify(map)); }

    const nativeApi = {
        platform: () => platform,
        isMac: () => platform === 'ios',
        pickImages,
        pickJson,
        pickXmp,
        pickZip,
        decodeStill,
        getPickErrors,
        saveImage,
        saveToAlbum,
        checkUpdate,
        downloadUpdate,
        openExternal,
        writeCacheFile,
        removeCacheFiles,
        listCacheFiles,
        clearCacheDir,
        shareFiles,
        saveText,
        restoreStashedFiles,
        removeStashed,
        persistLocal,
        removeLocal,
        getPrefs,
        savePrefs,
        loadAllPresets: async () => window.QF_PRESETS || [],
        listPresets: async () => (window.QF_PRESETS || []).map((p) => p._fileName),
        loadPreset: async (name) => (window.QF_PRESETS || []).find((p) => p._fileName === name) || null,
        listTemplates: async () => Object.keys(readTplMap()),
        loadTemplate: async (name) => readTplMap()[name] || null,
        saveTemplate: async (name, data) => { const m = readTplMap(); m[name] = data; writeTplMap(m); return { ok: true }; },
        deleteTemplate: async (name) => { const m = readTplMap(); delete m[name]; writeTplMap(m); return { ok: true }; },
        renameTemplate: async (from, to) => {
            const m = readTplMap(); if (!m[from] || m[to]) return { ok: false };
            m[to] = m[from]; delete m[from]; writeTplMap(m); return { ok: true };
        },
        defaultTemplate: () => JSON.parse(JSON.stringify(window.QF_DEFAULT_TEMPLATE || {})),
        onExportProgress(fn) { progressListeners.add(fn); return () => progressListeners.delete(fn); }
    };

    window.qfsNative = nativeApi;
    // 兼容同步过来的桌面模块（presets.js 等）用到的子集
    window.qingframe = Object.assign(window.qingframe || {}, nativeApi);
})();
