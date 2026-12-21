'use strict';
/* 清框影 PS 桥接 PoC —— CEP 面板侧。
   流程：ExtendScript 导出当前图层 → 面板里用桌面同一份 Canvas 引擎渲染 →
   写回 PNG → ExtendScript 作为新图层贴回文档。
   本机没有 Photoshop 时可用 window.qfMockHost 跑同一条链路做自测。 */
(function () {
    const cs = (typeof CSInterface === 'function') ? new CSInterface() : null;
    // 面板角落显示的版本号，和 package.json 的版本保持一致；排障时先看这一行，
    // 省掉「你重启 PS 了吗 / 装的是哪版」的来回确认。
    const QF_VERSION = '0.1.40';
    const cepFs = (typeof cep !== 'undefined' && cep.fs) ? cep.fs : null;
    const logEl = document.getElementById('log');
    const presetSel = document.getElementById('preset');
    const canvas = document.getElementById('renderCanvas');
    const btnBorder = document.getElementById('btnBorder');
    const btnReset = document.getElementById('btnReset');
    const presetSearch = document.getElementById('presetSearch');

    let busy = false;
    let cancelRequested = false;
    let timingStart = 0;
    let timingLast = 0;

    function markTiming(label) {
        if (!timingStart) return;
        const now = performance.now();
        log('[计时] ' + label + ' +' + Math.round(now - timingLast) + 'ms · 总 ' + Math.round(now - timingStart) + 'ms');
        timingLast = now;
    }
    let lastDocPath = '';
    let lastExifKey = '';

    function log(s) {
        if (!logEl) return;
        const line = String(s);
        logEl.textContent += line + '\n';
        // 日志只留最近一段，避免长时间使用后越滚越大
        if (logEl.textContent.length > 24000) logEl.textContent = logEl.textContent.slice(-18000);
        const panel = document.getElementById('logPanel');
        if (/失败|ERR|错误/.test(line)) {
            if (panel) panel.open = true;
        }
        // 日志面板开着时自动跟到最新一行
        if (panel && panel.open) logEl.scrollTop = logEl.scrollHeight;
    }
    function clearLog() { if (logEl) logEl.textContent = ''; }
    let toastTimer = 0;
    function setStatus(msg, kind) {
        const el = document.getElementById('status');
        if (!el) return;
        el.textContent = msg || '';
        el.className = 'status' + (kind ? ' ' + kind : '');
        // 面板很长，成功/失败再浮一条 toast 在底部可见处，几秒后自动收起
        const toast = document.getElementById('toast');
        if (!toast) return;
        clearTimeout(toastTimer);
        if (!msg || (kind !== 'ok' && kind !== 'err')) {
            toast.hidden = true;
            return;
        }
        toast.textContent = msg;
        toast.className = 'toast' + (kind === 'err' ? ' err' : '');
        toast.hidden = false;
        toastTimer = setTimeout(() => { toast.hidden = true; }, kind === 'err' ? 4000 : 2200);
    }

    async function runSelfTest() {
        const r = String(await evalScript('qfSelfTest()'));
        const ok = r.indexOf('OK:') === 0;
        const light = document.getElementById('selfTestLight');
        const text = document.getElementById('selfTestText');
        if (light) light.className = 'dot ' + (ok ? 'ok' : 'err');
        if (text) text.textContent = ok ? '自检通过' : String(r).slice(0, 30);
        log('PS 自检：' + r);
        return r;
    }

    function evalScript(src) {
        return new Promise((resolve) => {
            let done = false;
            // CSInterface 抛异常时返回的是 E:xxx（不是 ERR:）。这里统一成 ERR:，
            // 否则调用点（getSource 等）只判 ERR 前缀，会把错误串当成成功结果继续往下走，
            // 最后报一句「读不到源图」，真正的原因被埋掉。
            const finish = (v) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                let s = (v == null) ? '' : String(v);
                if (s.indexOf('E:') === 0) s = 'ERR:' + s.slice(2);
                resolve(s);
            };
            const timer = setTimeout(() => {
                finish('ERR:PS 无响应（30 秒），可能正在处理大图，请稍后重试');
            }, 30000);
            try {
                if (window.qfMockHost) return window.qfMockHost.eval(src, finish);
                if (cs && typeof cs.evalScript === 'function') return cs.evalScript(src, finish);
            } catch (e) {
                return finish('ERR:' + ((e && e.message) || e));
            }
            finish('ERR:没有 Photoshop 宿主');
        });
    }
    function readBase64(path) {
        return new Promise((resolve, reject) => {
            if (window.qfMockHost) return window.qfMockHost.read(path, resolve);
            if (!cepFs) return reject(new Error('cep.fs 不可用：检查 manifest 的 --enable-nodejs'));
            cepFs.readFile(path, cep.encoding.Base64, (err, data) => {
                if (err) return reject(new Error('读取失败：' + (err.message || err)));
                if (!data) return reject(new Error('文件内容为空：' + path));
                resolve(data);
            });
        });
    }
    function writeBase64(path, b64) {
        return new Promise((resolve) => {
            if (window.qfMockHost) return window.qfMockHost.write(path, b64, resolve);
            // CEP 开了 --enable-nodejs/--mixed-context，优先用 Node fs 直接写二进制，
            // 比 cep.fs.writeFile(base64) 稳定；失败再退回 cep.fs。
            try {
                const nodeFs = require('fs');
                nodeFs.writeFile(path, Buffer.from(b64, 'base64'), (err) => {
                    resolve(err ? { error: err.message || String(err) } : true);
                });
                return;
            } catch (e) { /* 没有 require 时走 cep.fs */ }
            if (cepFs) cepFs.writeFile(path, b64, cep.encoding.Base64, (err) => {
                resolve(err ? { error: String(err && err.message || err) } : true);
            });
            else resolve({ error: 'cep.fs 不可用' });
        });
    }

    function bytesToBase64(bytes) {
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return btoa(bin);
    }

    // 大图不再走 toDataURL 的几十 MB base64：直接编码成 Blob，再交给 Node fs 写。
    function writeBuffer(path, bytes) {
        return new Promise((resolve) => {
            if (window.qfMockHost) return window.qfMockHost.write(path, bytesToBase64(bytes), resolve);
            try {
                const nodeFs = require('fs');
                nodeFs.writeFile(path, Buffer.from(bytes), (err) => {
                    resolve(err ? { error: err.message || String(err) } : true);
                });
                return;
            } catch (e) { /* 没有 require 时走 cep.fs */ }
            if (cepFs) cepFs.writeFile(path, bytesToBase64(bytes), cep.encoding.Base64, (err) => {
                resolve(err ? { error: String(err && err.message || err) } : true);
            });
            else resolve({ error: 'cep.fs 不可用' });
        });
    }

    function canvasToJpeg(cv, quality) {
        return new Promise((resolve, reject) => {
            if (cv.toBlob) {
                cv.toBlob((blob) => {
                    if (!blob) return reject(new Error('JPEG 编码失败'));
                    if (blob.arrayBuffer) {
                        blob.arrayBuffer()
                            .then((buf) => resolve(new Uint8Array(buf)))
                            .catch(reject);
                        return;
                    }
                    const fr = new FileReader();
                    fr.onload = () => resolve(new Uint8Array(fr.result));
                    fr.onerror = () => reject(new Error('JPEG 读取失败'));
                    fr.readAsArrayBuffer(blob);
                }, 'image/jpeg', quality);
                return;
            }
            try {
                const b64 = cv.toDataURL('image/jpeg', quality).split(',')[1] || '';
                if (!b64) return reject(new Error('JPEG 编码为空'));
                const bin = atob(b64);
                const out = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
                resolve(out);
            } catch (e) {
                reject(e);
            }
        });
    }

    function parseDocState(res) {
        const s = String(res);
        if (s.indexOf('OK:') !== 0) return null;
        const p = s.slice(3).split('\u0001');
        if (p.length < 9) return null;
        return {
            id: p[0], key: p[1], layerId: p[2], profile: p[3], mode: p[4], bits: p[5],
            w: Number(p[6]) || 0, h: Number(p[7]) || 0, saved: p[8]
        };
    }

    async function getDocState() {
        return parseDocState(await evalScript('qfGetDocState()'));
    }
    let exifInfo = null;
    // 「写入参数条」在普通预设下的选择；分层画框类预设会临时把它关掉，切走再恢复
    // 「写入参数条」默认关：成品只保留预设自己排版，不额外压一条相机参数。
    // 用户在同一会话里手动勾选后，普通预设会记住这个选择；重启回到默认关。
    let exifStripPref = false;
    // 识别成功时记下文档 key，用来判断「这批 EXIF 是不是这张照片的」
    let exifDocKey = '';
    let previewSource = null;
    let liveTemplate = null;
    let lastTemplate = null;
    // 「机型」页与「风格」页共用一份 liveTemplate，但预设编辑只记风格页的：
    // 机型卡不是 QF_PRESETS 里的一项，切走时要把进机型页之前那份模板还回去。
    let deviceMode = false;
    let styleTemplateBackup = null;
    let lastDocId = '';
    // 代理图给预览，全尺寸图给套用；两者分开缓存，打开面板时不再解码 5905px 全图。
    let sourceCache = {
        key: '',
        proxy: { loaded: null, path: '' },
        full: { loaded: null, path: '' }
    };
    let previewTimer = 0;
    let lastPreviewAt = 0;
    const PREVIEW_GAP = 90;   // 拖动滑块时最多约 11 帧/秒，避免每个 input 都重渲染
    const PREVIEW_MAX = 700;  // 面板里 #previewCanvas 的后备像素长边上限
    const PROXY_MAX = 1600;   // PS 原生导出的预览代理长边，面板再按 PREVIEW_MAX 缩
    // 机型卡片的虚化底用 ctx.filter=blur(Npx)，N 按「逻辑画布高」算、却落在「后备像素」上：
    // 直接拿 700px 的面板预览当后备画布，0.08×4500=360px 的模糊几乎把整张底糊成纯色，
    // 桌面端按 1800px 级别出图再显示，底还是能看出照片晕影。这里先用桌面端量级的离屏
    // 画布渲染，再缩到面板预览，保证「屏幕框/虚化底」与桌面端同一观感。
    const PREVIEW_RENDER_MAX = 1720;
    let previewFull = null;
    // 液态玻璃每帧要做逐像素折射，连续重绘非常贵；重风格改成停手后只渲一次
    const HEAVY_PREVIEW_STYLES = ['LIQUID_GLASS'];

    function updatePreviewMeta(pc, t) {
        const box = document.getElementById('previewBox');
        if (box) box.classList.add('has-preview');
        const meta = document.getElementById('previewMeta');
        if (!meta) return;
        meta.textContent = (t && t.templateName || '自定义风格')
            + ' · 预览 ' + pc.width + '×' + pc.height + ' · sRGB';
    }

    // 套用时已经全尺寸渲染过一遍，预览直接从成品缩小即可，
    // 不必再为预览跑一次引擎（液态玻璃这类逐像素风格省一大笔）。
    function paintPreviewFromFull(t) {
        const pc = document.getElementById('previewCanvas');
        if (!pc || !canvas.width || !canvas.height) return;
        const k = Math.min(1, PREVIEW_MAX / Math.max(canvas.width, canvas.height));
        pc.width = Math.max(1, Math.round(canvas.width * k));
        pc.height = Math.max(1, Math.round(canvas.height * k));
        const g = pc.getContext('2d');
        g.clearRect(0, 0, pc.width, pc.height);
        g.drawImage(canvas, 0, 0, pc.width, pc.height);
        updatePreviewMeta(pc, t);
    }

    // 「对比」：按住临时隐藏插件组，松开恢复。
    // 只是切图层可见性，既不复制像素也不动原图层——原图本来就没被改过。
    let comparing = false;
    async function setCompare(on) {
        if (on === comparing) return;
        const btn = document.getElementById('btnCompare');
        comparing = on;
        if (btn) {
            btn.classList.toggle('on', on);
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        const r = String(await evalScript('qfSetBorderVisible(' + (on ? 0 : 1) + ')'));
        if (r.indexOf('OK:') !== 0) {
            comparing = false;
            if (btn) {
                btn.classList.remove('on');
                btn.setAttribute('aria-pressed', 'false');
            }
            if (on) setStatus(r.replace(/^ERR:/, ''), 'err');
        }
    }
    function resetCompare() {
        if (!comparing) return;
        comparing = false;
        const btn = document.getElementById('btnCompare');
        if (btn) {
            btn.classList.remove('on');
            btn.setAttribute('aria-pressed', 'false');
        }
    }

    // 引擎里的素材（机型机身 WebP / Logo / 贴纸）是异步解码的：首帧没加载完时
    // 先等它们就绪再画，否则卡片会缺机身，得等用户再动一下才出现。
    function preloadTemplateAssets(t, cb) {
        const done = typeof cb === 'function' ? cb : () => {};
        const AL = window.AiLayers;
        const layers = t && (t.layers || t.aiLayers);
        const imgs = Array.isArray(layers) ? layers.filter((l) => l && l.type === 'image' && l.src) : [];
        if (!AL || typeof AL.preloadImages !== 'function' || !imgs.length) { done(); return; }
        let called = false;
        const finish = () => {
            if (called) return;
            called = true;
            clearTimeout(timer);
            done();
        };
        // 素材异常/缺失时最多等 4 秒，别把套用或预览卡死
        const timer = setTimeout(finish, 4000);
        try {
            AL.preloadImages(imgs, finish);
        } catch (_) {
            finish();
        }
    }
    function waitTemplateAssets(t) {
        return new Promise((resolve) => preloadTemplateAssets(t, resolve));
    }

    let previewToken = 0;
    function doPreviewRender() {
        if (!previewSource || !liveTemplate) return;
        try {
            const pc = document.getElementById('previewCanvas');
            if (!pc) return;
            const tpl = liveTemplate;
            const im = previewSource;
            const token = ++previewToken;
            const paint = () => {
                // 期间换了模板/图片，或正在套用写回：这一帧作废，避免旧图盖新图或动到导出画布
                if (busy || token !== previewToken || tpl !== liveTemplate || im !== previewSource) return;
                try {
                    const A = window.App;
                    // 离屏按桌面端后备分辨率出图：uiDprOverride=2 让 dpr 参与放大，
                    // 且保持 exportLike=false（机型基准仍按 6000 而非导出档的 8192），
                    // 这样 ctx.filter 的模糊半径与桌面端同一口径，不会在 700px 小画布上糊成一片。
                    if (!previewFull) previewFull = document.createElement('canvas');
                    A.dom = { canvas: previewFull };
                    A.image = im;
                    A.images = [im];
                    A.template = tpl;
                    A.selectedEls = [];
                    A.displayMax = PREVIEW_RENDER_MAX / 2;
                    A.uiDprOverride = 2;
                    A._gesture = false;
                    A._forceFitNext = true;
                    delete A.exportScale;
                    syncImageExif(liveTemplate, im);
                    window.__render(A, false);
                    // 缩回面板预览；与 apply 后的 paintPreviewFromFull 保持同一后备尺寸口径
                    const k = Math.min(1, PREVIEW_MAX / Math.max(previewFull.width, previewFull.height));
                    pc.width = Math.max(1, Math.round(previewFull.width * k));
                    pc.height = Math.max(1, Math.round(previewFull.height * k));
                    const g = pc.getContext('2d');
                    g.clearRect(0, 0, pc.width, pc.height);
                    g.drawImage(previewFull, 0, 0, pc.width, pc.height);
                    updatePreviewMeta(pc, liveTemplate);
                } catch (e) {
                    log('预览失败：' + ((e && e.message) || e));
                }
            };
            preloadTemplateAssets(tpl, paint);
        } catch (e) {
            log('预览失败：' + ((e && e.message) || e));
        }
    }

    // 节流而不是防抖：拖动过程中也能持续看到变化，同时不会把主线程塞满。
    function renderPreviewLive() {
        // 套用/批量/自检占用同一张导出画布，过程中不跑预览重绘
        if (busy) return;
        if (!previewSource || !liveTemplate) return;
        const style = String(liveTemplate.photoFrameStyle || '').toUpperCase();
        if (HEAVY_PREVIEW_STYLES.indexOf(style) >= 0) {
            // 重风格：拖动过程中不画，停手 140ms 后只画一次，避免逐帧折射
            clearTimeout(previewTimer);
            previewTimer = setTimeout(() => {
                previewTimer = 0;
                lastPreviewAt = performance.now();
                doPreviewRender();
            }, 140);
            return;
        }
        if (previewTimer) return;
        const wait = Math.max(0, PREVIEW_GAP - (performance.now() - lastPreviewAt));
        previewTimer = setTimeout(() => {
            previewTimer = 0;
            lastPreviewAt = performance.now();
            doPreviewRender();
        }, wait);
    }

    async function readBytes(path) {
        if (window.qfMockHost) {
            const b64 = await readBase64(path);
            if (!b64) throw new Error('读不到源文件');
            const bin = atob(b64);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
        }
        const nodeFs = require('fs');
        const buf = nodeFs.readFileSync(path);
        return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    }

    // EXIF（JPEG 的 APP1 / TIFF 头）几乎都在文件最前面，没必要为了几百字节
    // 把 60MB 的相机原图整个读进内存。
    const EXIF_HEAD = 1024 * 1024;

    // 只读头部；truncated 表示文件后面还有内容（头部没读到时需要补读）。
    async function readBytesHead(path, limit) {
        if (window.qfMockHost) {
            const all = await readBytes(path);
            return {
                bytes: all.length > limit ? all.subarray(0, limit) : all,
                truncated: all.length > limit
            };
        }
        const nodeFs = require('fs');
        const fd = nodeFs.openSync(path, 'r');
        try {
            const size = nodeFs.fstatSync(fd).size;
            const n = Math.min(limit, size);
            const buf = Buffer.alloc(n);
            let got = 0;
            while (got < n) {
                const r = nodeFs.readSync(fd, buf, got, n - got, got);
                if (!r) break;
                got += r;
            }
            return {
                bytes: new Uint8Array(buf.buffer, buf.byteOffset, got),
                truncated: size > got
            };
        } finally {
            try { nodeFs.closeSync(fd); } catch (_) { /* 关不掉不影响读取 */ }
        }
    }

    // 读一张照片的 EXIF：先读头部，读不到再全量补读；还没有就向宿主要文档 XMP，
    // PSD/PSB 的 EXIF 不在 JPEG 段里，只有 XMP 这条路过得去。
    async function readExifInfo(path) {
        const parse = (bytes) => {
            try { return window.__exifSummary(window.__parseExif(bytes.buffer)) || {}; }
            catch (_) { return {}; }
        };
        const head = await readBytesHead(path, EXIF_HEAD);
        let info = parse(head.bytes);
        // 头部没读到：可能是超大 ICC/缩略图把 APP1 推到了后面，补读全量一次
        if (!info.make && !info.model && head.truncated) {
            info = parse(await readBytes(path));
        }
        if (info.make || info.model) return info;
        const x = String(await evalScript('qfGetDocExifXmp()'));
        if (x.indexOf('OK:') === 0) {
            const fromXmp = parseXmpExif(x.slice(3));
            if (fromXmp.make || fromXmp.model) return Object.assign(info, fromXmp);
        }
        return info;
    }

    // XMP 兜底结果按「品牌\t型号\t焦距\t光圈\tISO\t快门\t等效焦距」传输
    function parseXmpExif(s) {
        const p = String(s).split('\t');
        const info = {};
        if (p[0]) info.make = p[0];
        if (p[1]) info.model = p[1];
        if (p[2]) info.focal = p[2];
        if (p[3]) info.aperture = p[3];
        if (p[4]) info.iso = p[4];
        if (p[5]) info.shutter = p[5];
        const f35 = Number(p[6]);
        if (f35 > 0) info.focal35 = f35;
        return info;
    }

    const EXIF_FIELDS = [
        ['make', '品牌'], ['model', '型号'], ['focal', '焦距'],
        ['aperture', '光圈'], ['iso', 'ISO'], ['shutter', '快门']
    ];
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }
    function renderExifFields(msg) {
        const host = document.getElementById('exifFields');
        if (!host) return;
        // 折叠状态下也能一眼看到当前机型，不用为了确认而展开面板
        const hint = document.getElementById('exifHint');
        if (hint) {
            const m = [exifInfo && exifInfo.make, exifInfo && exifInfo.model].filter(Boolean).join(' ');
            hint.textContent = m;
        }
        host.innerHTML = EXIF_FIELDS.map(([k, l]) =>
            `<div class="exif-row"><label>${l}</label>`
            + `<input type="text" data-exif="${k}" value="${esc(exifInfo && exifInfo[k] || '')}"></div>`
        ).join('') + (msg ? `<div class="exif-text">${esc(msg)}</div>` : '');
        host.querySelectorAll('[data-exif]').forEach((el) => {
            el.addEventListener('input', () => {
                if (!exifInfo) exifInfo = {};
                const k = el.dataset.exif;
                const mk = { make: 'brand' }[k] || k;
                exifInfo[k] = el.value;
                if (mk !== k) exifInfo[mk] = el.value;
                if (liveTemplate) {
                    // 手改值写进 manualExif，applyExif 就不会把它标记为自动字段
                    liveTemplate.manualExif = Object.assign({}, liveTemplate.manualExif || {});
                    liveTemplate.manualExif[mk] = el.value;
                    liveTemplate.__qfManualExifKeys = Array.from(new Set(
                        (liveTemplate.__qfManualExifKeys || []).concat([mk])
                    ));
                    applyExif(liveTemplate);
                    refreshAutoExifFlags(liveTemplate);
                    syncImageExif(liveTemplate, previewSource);
                    renderPreviewLive();
                }
            });
        });
    }

    function applyDocProfile(profile) {
        const sel = document.getElementById('selColorSpace');
        if (!sel || !profile) return;
        // 默认坚持 sRGB：只有显式开启「自动跟随文档色彩配置」才覆盖
        const follow = document.getElementById('chkDocProfile');
        if (follow && !follow.checked) return;
        const lower = String(profile).toLowerCase();
        let cs = 'srgb';
        if (/adobe/.test(lower) && /rgb/.test(lower)) cs = 'adobergb';
        else if (/p3/.test(lower)) cs = 'p3';
        sel.value = cs;
        const opt = sel.options[sel.selectedIndex];
        log('文档色彩配置：' + profile + ' → 输出 ' + (opt ? opt.text : cs));
    }

    // 按 EXIF 粗判风格：品牌/机型、焦距段、光圈、ISO 映射到风格标签/样式名。
    // 只做推荐，不改动预设本身的参数。
    function suggestPresetIndex(info) {
        const presets = window.QF_PRESETS || [];
        if (!presets.length || !info) return -1;
        const brand = String(info.make || '').toUpperCase();
        const model = String(info.model || '').toUpperCase();
        const focal = Number(String(info.focal35 || info.focal || '').replace(/[^0-9.]/g, '')) || 0;
        const aperture = Number(String(info.aperture || '').replace(/[^0-9.]/g, '')) || 0;
        const iso = Number(String(info.iso || '').replace(/[^0-9.]/g, '')) || 0;
        const scores = presets.map(() => 0);
        const textOf = (p) => [p.templateName, p.templateTag, p.photoFrameStyle, p._fileName]
            .join(' ').toUpperCase();
        const add = (pred, pts) => presets.forEach((p, i) => { if (pred(p)) scores[i] += pts; });

        // 能显示相机参数的风格优先
        add((p) => /^(PARAM_CREDIT|CAMERA_PLATE|SIGN_PARAM|CARD_APPLE|XIAOMI_LEICA|BLUR_DATE|BLUR_CLASSIC)/.test(p.photoFrameStyle || ''), 3);
        add((p) => /相机|参数|铭牌|水印|胶卷|日期/.test(textOf(p)), 2);

        if (/LEICA/.test(brand + ' ' + model)) {
            add((p) => /XIAOMI_LEICA|联名|徕卡|相机铭牌|胶卷/.test(textOf(p)), 8);
            add((p) => /XIAOMI_LEICA|联名/.test(textOf(p)), 6);
        } else if (/SONY|CANON|NIKON|FUJIFILM|OLYMPUS|PENTAX|LUMIX|HASSELBLAD/.test(brand)) {
            add((p) => /^(PARAM_CREDIT|CAMERA_PLATE|SIGN_PARAM|CARD_APPLE)/.test(p.photoFrameStyle || ''), 5);
        }
        if (focal > 0 && focal <= 24) {
            add((p) => /影院|电影|宽|全景|CINEMA/.test(textOf(p)), 5);
        } else if (focal >= 85) {
            add((p) => /质感|奢华|人像|磨砂|金箔|FROST|GOLD/.test(textOf(p)), 5);
        } else if (focal > 0) {
            add((p) => /极简|高级感|画廊|GALLERY|CAMERA_PLATE/.test(textOf(p)), 3);
        }
        if (aperture > 0 && aperture <= 2.8) {
            add((p) => /BLUR|背景模糊|磨砂|FROST/.test(textOf(p)), 4);
        }
        if (iso >= 1600) {
            add((p) => /胶片|复古|颗粒|胶卷|FILM/.test(textOf(p)), 4);
        }
        let best = -1;
        let bestScore = 0;
        scores.forEach((s, i) => { if (s > bestScore) { bestScore = s; best = i; } });
        return best;
    }

    function switchToPreset(i, reason) {
        const list = window.QF_PRESETS || [];
        if (!presetSel || i < 0 || i >= list.length) return;
        // EXIF 推荐可能发生在「机型」页：推荐的是风格，先把人带回风格页再切。
        if (deviceMode) setTab('style');
        clearTimeout(editSaveTimer);
        saveEditsNow(currentPresetIndex, liveTemplate);
        presetSel.value = String(i);
        presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        recordRecent(i);
        const p = list[i] || {};
        const name = p.templateName || p._fileName || ('风格 ' + (i + 1));
        setStatus((reason === '自动' ? '已按 EXIF 自动选风格：' : '已按 EXIF 推荐风格：') + name, 'ok');
        log('EXIF 推荐风格：' + name + '（' + reason + '）');
    }

    // 诊断日志默认关闭：面板每次交互都会调用，同步写盘会拖慢主线程。
    // 真机排查时在面板控制台执行 localStorage.setItem('qfs_debug','1') 后重开面板，
    // 日志会写到 %TEMP%\qingframe-exif-diag.log；排查完再删掉这个键即可。
    function diagOn() {
        try { return localStorage.getItem('qfs_debug') === '1'; } catch (_) { return false; }
    }
    function diag(line) {
        if (!diagOn()) return;
        const entry = new Date().toISOString() + ' ' + String(line);
        try {
            localStorage.setItem('qfs_exif_diag',
                String((String(localStorage.getItem('qfs_exif_diag') || '') + '\n' + entry).slice(-8000)));
        } catch (_) { /* localStorage 满/禁用时继续写文件 */ }
        try {
            if (typeof require !== 'function') return;
            const fs = require('fs');
            const dir = (typeof process !== 'undefined' && process.env && (process.env.TEMP || process.env.TMPDIR)) || '';
            if (!dir) return;
            fs.appendFileSync(dir + '/qingframe-exif-diag.log', entry + '\n');
        } catch (_) { /* 诊断失败不影响功能 */ }
    }
    window.QF_DIAG = diag;
    window.QF_DIAG_ON = function () {
        try { localStorage.setItem('qfs_debug', '1'); return true; } catch (_) { return false; }
    };

    function decodeDocPath(p) {
        let s = String(p || '').trim();
        if (/^file:\/\/\//i.test(s)) s = s.slice(8);
        // ExtendScript 的 File.absoluteURI 用 ~ 代表用户目录，中文是 percent 编码；
        // Node 的 fs 不认 ~，必须先展开，再 decodeURIComponent。
        if (s === '~' || s.indexOf('~/') === 0 || s.indexOf('~\\') === 0) {
            let home = '';
            try { home = require('os').homedir(); } catch (_) {}
            if (!home && typeof process !== 'undefined' && process.env) home = process.env.USERPROFILE || '';
            s = home + s.slice(1);
        }
        try { s = decodeURIComponent(s); } catch (_) {}
        return s;
    }

    async function detectExif() {
        let st = null;
        try {
            st = await getDocState();
            const r = await evalScript('qfGetDocPath()');
            // evalScript 已把 E: 归一化成 ERR:，这里只认 OK:，出错直接把原因显示出来。
            if (String(r).indexOf('OK:') !== 0) { failExif(st, r); return; }
            const parts = String(r).split('|');
            applyDocProfile(parts[1] || '');
            lastDocPath = decodeDocPath(parts[0].slice(3));
            const info = await readExifInfo(lastDocPath);
            exifInfo = info;
            diag('EXIF ok path=' + lastDocPath
                + ' make=' + (info.make || '') + ' model=' + (info.model || ''));
            // 机型推荐要在读到 EXIF 的这一刻就刷新：此时 previewSource 可能还没就绪，
            // 或自检正占着 busy —— 那两条路径里的 syncImageExif/renderPreviewLive 会被跳过，
            // 面板就一直不显示「根据 EXIF 推荐」。
            if (window.QF_DevicePanel && typeof window.QF_DevicePanel.refresh === 'function') {
                window.QF_DevicePanel.refresh(info);
            }
            exifDocKey = st ? st.key : '';
            lastExifKey = st ? st.key : ''; // 同一文档不再重复识别，避免冲掉手改参数
            if (liveTemplate) {
                applyExif(liveTemplate);
                syncImageExif(liveTemplate, previewSource);
                // 自动参数要立刻回填到面板，而不是等点套用才出现
                if (window.QF_BorderParams) window.QF_BorderParams.setTemplate(liveTemplate);
                if (window.QF_TextParams) window.QF_TextParams.setTemplate(liveTemplate);
                renderPreviewLive();
            }
            const gotAny = !!(info.make || info.model || info.focal || info.iso);
            renderExifFields(!gotAny ? '源文件里没读到相机信息（PNG/PSD 常见），可手动填写'
                : (info.focal35 ? `等效 ${info.focal35}mm · 可手动修改` : '可手动修改'));
            const autoPreset = document.getElementById('chkExifAutoPreset');
            if (autoPreset && autoPreset.checked && !busy) {
                const guess = suggestPresetIndex(info);
                if (guess >= 0 && guess !== currentPresetIndex) {
                    switchToPreset(guess, '自动');
                }
            }
        } catch (e) {
            // 换到了读不出 EXIF 的照片（PNG/PSD/未保存文档）：上一张的相机参数必须清掉，
            // 否则 applyExif 判定「没换照片」，成品照样印着别人的型号。
            failExif(st, (e && e.message) || e);
        }
    }

    // 识别失败：只有「文档确实换了」才清空，同一张照片偶发失败时保留原值，
    // 免得用户手填的参数被一次读盘失败吞掉。
    function failExif(st, msg) {
        if (!st || !exifDocKey || st.key !== exifDocKey) dropExifState();
        const text = String(msg == null ? '' : msg).replace(/^ERR:/, '');
        diag('EXIF fail=' + text + ' path=' + lastDocPath);
        renderExifFields('识别失败：' + text);
    }

    // 把「这张照片的 EXIF」整体作废：面板、内存、当前模板三处一起清，
    // 清完成品会退回预设自带的文案，而不是借用上一张的机型。
    function dropExifState() {
        exifInfo = null;
        if (window.QF_DevicePanel && typeof window.QF_DevicePanel.refresh === 'function') {
            window.QF_DevicePanel.refresh({});
        }
        exifDocKey = '';
        const tpls = [liveTemplate, lastTemplate];
        try { if (window.QF_BorderParams) tpls.push(window.QF_BorderParams.current()); } catch (_) {}
        try { if (window.QF_TextParams) tpls.push(window.QF_TextParams.current()); } catch (_) {}
        tpls.forEach((t) => {
            if (!t) return;
            t.manualExif = {};
            t.__qfManualExifKeys = [];
            t.__qfAutoExif = [];
            t.__qfExifDocKey = '';
        });
        if (liveTemplate && previewSource) {
            syncImageExif(liveTemplate, previewSource);
            renderPreviewLive();
        }
    }

    // 画框本身就是主体的预设（浮影、分层画框…）默认不写参数条。
    // 新口径：预设 JSON 顶层的 paramStripDefaultOff 是唯一真源，随三端发布链一起走；
    // 名字前缀只作为老预设 / 旧 bundle 的兼容兜底，不再需要为同族新预设改代码。
    function isNoParamStrip(t) {
        if (!t) return false;
        if (typeof t.paramStripDefaultOff === 'boolean') return t.paramStripDefaultOff;
        const caps = window.StyleCaps;
        if (!caps || typeof caps.noParamStrip !== 'function') return false;
        return caps.noParamStrip(t.templateName || t._fileName);
    }

    // 切预设时把「写入参数条」拨到该预设的默认值。
    // 用户在同一份模板里手动改过（__qfParamStripTouched）就不再干涉。
    function syncExifStripToggle(t) {
        const chk = document.getElementById('chkExifAuto');
        if (!chk || !t || t.__qfParamStripTouched) return;
        const off = isNoParamStrip(t);
        chk.checked = off ? false : exifStripPref;
        if (chk.parentElement) {
            chk.parentElement.title = off
                ? '这类画框自带边框，默认不写参数条；勾选可强制添加' : '';
        }
    }

    function applyExif(t) {
        if (!t) return;
        const decor = t.decorConfig || (t.decorConfig = {});
        // 机型卡自带参数/日期图层，不叠普通预设的「参数条」装饰，也不动风格页的开关偏好
        const devCard = !!(window.QF_DevicePanel && window.QF_DevicePanel.isDevice(t));
        if (devCard) {
            decor.exifAutoText = 0;
        } else {
            // 分层画框类预设默认不写参数条：进预设时把开关拨到它的默认值
            syncExifStripToggle(t);
        }
        const chk = document.getElementById('chkExifAuto');
        const on = !devCard && !!(chk && chk.checked);
        // 关掉时要显式写 0，否则同一份模板上一次的 1 会留在 decor 里继续画
        if (!on) decor.exifAutoText = 0;
        // 换了一张照片：上一张的 EXIF（自动填的和手改的都算）全部作废，
        // 否则上一张的型号会盖住新照片的值，成品和原图对不上。
        const newDoc = !!(t.__qfExifDocKey && exifDocKey && t.__qfExifDocKey !== exifDocKey);
        if (newDoc) {
            t.manualExif = {};
            t.__qfManualExifKeys = [];
            t.__qfAutoExif = [];
            t.__qfExifDocKey = exifDocKey;
        }
        // 「写入参数条」只决定要不要把参数画成一条装饰，不影响 EXIF 回填：
        // 默认关之后这里仍要把识别结果填进模板并标记为自动字段，
        // 否则这些值会被当成用户手改写进预设，换照片时盖住新机的型号。
        if (!exifInfo) return;
        const auto = {
            brand: exifInfo.make || '', model: exifInfo.model || '',
            focal: exifInfo.focal || '', aperture: exifInfo.aperture || '',
            iso: exifInfo.iso || '', shutter: exifInfo.shutter || ''
        };
        // 只有手改字段能盖住自动识别：旧模板里自动填过的字段先剔掉，
        // 叠的顺序是「新识别值 ← 手改值」，保证新照片的 EXIF 立刻生效。
        const autoKeys = (t.__qfAutoExif || []);
        const keep = {};
        Object.keys(t.manualExif || {}).forEach((k) => {
            if (autoKeys.indexOf(k) < 0) keep[k] = t.manualExif[k];
        });
        t.manualExif = Object.assign({}, auto, keep);
        t.__qfExifDocKey = exifDocKey;
        refreshAutoExifFlags(t);
        // 只有勾选了才真的画参数条；关掉时上面已经把 decor.exifAutoText 写成 0
        if (on) decor.exifAutoText = 1;
    }

    // 哪些字段是自动填的：存预设编辑差异时剔除，换照片时重填；手改字段不在此列。
    function refreshAutoExifFlags(t) {
        if (!t || !exifInfo) return;
        const auto = {
            brand: exifInfo.make || '', model: exifInfo.model || '',
            focal: exifInfo.focal || '', aperture: exifInfo.aperture || '',
            iso: exifInfo.iso || '', shutter: exifInfo.shutter || ''
        };
        const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
        const manualKeys = new Set(t.__qfManualExifKeys || []);
        Object.keys(auto).forEach((k) => {
            if (hasOwn(t.manualExif, k) && String(t.manualExif[k]) !== String(auto[k])) {
                manualKeys.add(k);
            }
        });
        t.__qfManualExifKeys = Array.from(manualKeys);
        // 自动标记与「写入参数条」无关：即使不画那条装饰，这些字段也不是用户编辑，
        // 存预设差异时要剔除，换照片时才能用新照片的值重填。
        t.__qfAutoExif = Object.keys(auto).filter((k) => auto[k] && !manualKeys.has(k));
    }

    // 相框引擎从 image.exif 读相机型号/参数；把 EXIF 面板和模板里的手改值都同步过去
    function syncImageExif(t, im) {
        if (!im) return;
        const m = (t && t.manualExif) || {};
        const src = exifInfo || {};
        im.exif = {
            make: m.brand || src.make || '',
            model: m.model || src.model || '',
            focal: m.focal || src.focal || '',
            aperture: m.aperture || src.aperture || '',
            iso: m.iso || src.iso || '',
            shutter: m.shutter || src.shutter || '',
            focal35: src.focal35 || 0,
            lens: src.lens || '',
            dateTime: src.dateTime || ''
        };
        // 机型卡的参数/日期行写在自己的图层里（bind: exif.spec / exif.date），
        // 和预设的参数条是两条管线；这里统一回填，预览与成品用的是同一份模板。
        if (window.QF_DevicePanel) {
            window.QF_DevicePanel.fillExif(t, im);
            if (typeof window.QF_DevicePanel.refresh === 'function') window.QF_DevicePanel.refresh(im.exif);
        }
    }

    function tempDir() {
        if (window.qfMockHost) return '';
        let dir = '';
        try { dir = cs.getSystemPath(SystemPath.USER_DATA); } catch (_) {}
        return dir ? dir.replace(/[\\/]+$/, '') + '/' : '';
    }

    function tempPath(name) {
        if (window.qfMockHost) return window.qfMockHost.tempPath(name);
        return tempDir() + name;
    }

    // 面板重开时清掉上一轮留下的源图，避免临时目录越积越多
    function cleanupSourceFiles() {
        if (window.qfMockHost) return;
        try {
            const dir = tempDir();
            if (!dir) return;
            const nodeFs = require('fs');
            nodeFs.readdirSync(dir).forEach((name) => {
                if (/^qingframe-(source|border).*\.(jpg|png)$/i.test(name)) {
                    try { nodeFs.unlinkSync(dir + name); } catch (_) { /* 可能被占用 */ }
                }
            });
        } catch (_) { /* 忽略 */ }
    }

    async function loadLayer(path, logicalW, logicalH, isProxy) {
        const img = new Image();
        await new Promise((res, rej) => {
            img.onload = res;
            img.onerror = () => rej(new Error('图层图片解码失败：' + path));
            // CEP 面板已开 --allow-file-access-from-files；直接走 file://，
            // 不再把 69MB 的 PNG 读成 93MB 的 base64（ cep.fs.readFile 会卡住不回调）
            img.src = window.qfMockHost
                ? 'data:image/jpeg;base64,' + (window.qfMockFiles ? window.qfMockFiles[path] : '')
                : 'file:///' + String(path).replace(/\\/g, '/');
        });
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        let el = img;
        let w = iw;
        let h = ih;
        if (isProxy) {
            // 代理图只提供像素，逻辑尺寸补回原图大小；引擎按原图尺寸排版，
            // drawImage 会把代理拉伸到照片矩形，预览和成品不会错位。
            let pw = iw;
            let ph = ih;
            if (Math.max(iw, ih) > PROXY_MAX) {
                const k = PROXY_MAX / Math.max(iw, ih);
                pw = Math.max(1, Math.round(iw * k));
                ph = Math.max(1, Math.round(ih * k));
            }
            const cv = document.createElement('canvas');
            cv.width = pw;
            cv.height = ph;
            cv.getContext('2d').drawImage(img, 0, 0, pw, ph);
            // Canvas 没有 naturalWidth，这里补成原图逻辑尺寸（手机端同款做法）
            cv.naturalWidth = logicalW || iw;
            cv.naturalHeight = logicalH || ih;
            cv.complete = true;
            el = cv;
            w = logicalW || iw;
            h = logicalH || ih;
        }
        return {
            el, name: 'photoshop-layer.png', w, h,
            srcW: logicalW || w, srcH: logicalH || h, grade: null
        };
    }

    let sourceSeq = 0;
    function nextSourcePath(kind) {
        sourceSeq += 1;
        return tempPath('qingframe-source-' + (kind || 'full') + '-'
            + Date.now().toString(36) + '-' + sourceSeq + '.jpg');
    }

    function sourceModeOf() {
        const el = document.getElementById('selSourceMode');
        return el && el.value === 'layer' ? 'layer' : 'doc';
    }

    // 选中图层的外框与可见性。宿主函数缺失、图层隐藏、外框为空都当作「不可用」，
    // 由 getSource 回退到整份文档，不让面板报错。
    async function getSelectionInfo() {
        try {
            const r = String(await evalScript('qfGetSelectionInfo()'));
            if (r.indexOf('OK:') !== 0) return null;
            const p = r.slice(3).split('\u0001');
            const sel = {
                layerId: p[0] || '', x: +p[1] || 0, y: +p[2] || 0,
                w: +p[3] || 0, h: +p[4] || 0, visible: p[5] === '1', name: p[6] || ''
            };
            return (sel.layerId && sel.visible && sel.w > 0 && sel.h > 0) ? sel : null;
        } catch (_) { return null; }
    }

    async function getSource(needFull, modeOverride) {
        // 文档身份 + 历史 + 色域/模式/位深一起作为 key；选中图层模式还要带层 id 与外框，
        // 否则在 PS 里换个选区，面板会继续用上一张的缓存。
        const state = await getDocState();
        if (!state) return { got: 'ERR:无法读取文档状态', loaded: null, cached: false, state: null, effective: 'doc', selection: null };
        let selection = null, effective = 'doc';
        if ((modeOverride || sourceModeOf()) === 'layer') {
            selection = await getSelectionInfo();
            if (selection) effective = 'layer';
        }
        const edge = needFull ? 0 : PROXY_MAX;
        const exportOne = (path) => evalScript((effective === 'layer' ? 'qfExportSelection(' : 'qfExportSource(')
            + JSON.stringify(path) + ',' + edge + ')');
        const cacheKeyOf = (mode, sel) => mode === 'layer'
            ? state.key + '\u0001sel:' + [sel.layerId, sel.x, sel.y, sel.w, sel.h].join(':')
            : state.key;
        let cacheKey = cacheKeyOf(effective, selection);
        if (sourceCache.key !== cacheKey) invalidateSource();
        sourceCache.key = cacheKey;

        const slot = needFull ? sourceCache.full : sourceCache.proxy;
        if (slot.loaded) {
            return { got: 'OK:' + cacheKey, loaded: slot.loaded, cached: true, state, effective, selection };
        }

        const src = nextSourcePath(needFull ? 'full' : (effective === 'layer' ? 'sel' : 'proxy'));
        let got = await exportOne(src);
        // 老版本 host.jsx 没有 qfExportSelection，或用户选中了不支持的层：按原样回退整文档
        if (String(got).indexOf('ERR') === 0 && effective === 'layer') {
            log('选中图层导出失败，已回退整文档：' + got);
            setStatus('选中图层导出失败，已回退整文档', '');
            effective = 'doc'; selection = null;
            cacheKey = cacheKeyOf(effective, selection);
            if (sourceCache.key !== cacheKey) invalidateSource();
            sourceCache.key = cacheKey;
            const fallbackSlot = needFull ? sourceCache.full : sourceCache.proxy;
            if (fallbackSlot.loaded) {
                return { got: 'OK:' + cacheKey, loaded: fallbackSlot.loaded, cached: true, state, effective, selection: null };
            }
            got = await evalScript('qfExportSource(' + JSON.stringify(src) + ',' + edge + ')');
            if (String(got).indexOf('ERR') === 0) {
                return { got, loaded: null, cached: false, state, effective, selection: null };
            }
            const loadedFull = await loadLayer(src, state.w, state.h, !needFull);
            fallbackSlot.loaded = loadedFull;
            fallbackSlot.path = src;
            return { got, loaded: loadedFull, cached: false, state, effective, selection: null };
        }
        if (String(got).indexOf('ERR') === 0) {
            return { got, loaded: null, cached: false, state, effective, selection };
        }
        const logicalW = effective === 'layer' ? selection.w : state.w;
        const logicalH = effective === 'layer' ? selection.h : state.h;
        const loaded = await loadLayer(src, logicalW, logicalH, !needFull);
        slot.loaded = loaded;
        slot.path = src;
        return { got, loaded, cached: false, state, effective, selection };
    }

    function invalidateSource() {
        [sourceCache.proxy, sourceCache.full].forEach((slot) => {
            if (slot && slot.path) removeTemp(slot.path);
            if (slot) { slot.loaded = null; slot.path = ''; }
        });
        sourceCache.key = '';
    }

    // 手动兜底：历史步数达到上限后缓存可能不失效，这里强制重新导出源图
    async function reloadSource() {
        if (busy) return;
        invalidateSource();
        await detectExif();
        await prepareSource();
        setStatus('已重新读取文档', 'ok');
    }

    function removeTemp(path) {
        try {
            if (window.qfMockHost && window.qfMockHost.unlink) window.qfMockHost.unlink(path);
            else require('fs').unlinkSync(path);
        } catch (_) { /* 临时文件删不掉不影响功能 */ }
    }

    function setupApp(image, template, targetPx) {
        const A = window.App;
        A.dom = { canvas };
        A.image = image;
        A.images = [image];
        A.template = template;
        A.selectedEls = [];
        A.displayMax = targetPx;
        A.uiDprOverride = 1;
        A._gesture = false;
        A._forceFitNext = true;
        delete A.exportScale;
        return A;
    }

    // 每个预设各自记住用户调过的参数：只存与预设默认值的差异，避免 localStorage 膨胀。
    const EDIT_KEY = 'qfs_preset_edits_v2';
    let currentPresetIndex = 0;
    let editSaveTimer = 0;

    function readPresetEdits() {
        try { return JSON.parse(localStorage.getItem(EDIT_KEY) || '{}') || {}; }
        catch (_) { return {}; }
    }
    function writePresetEdits(all) {
        try { localStorage.setItem(EDIT_KEY, JSON.stringify(all)); }
        catch (_) { /* 配额不足就先不记，不影响使用 */ }
    }

    // ── 设置持久化 / 导入导出 / 恢复默认 ──
    const OUTPUT_KEY = 'qfs_output_v1';
    // localStorage 的布局版本。和导出文件的 schema:1 是两回事，别混用。
    const SCHEMA_KEY = 'qfs_settings_schema';
    const CURRENT_SCHEMA = 1;
    const SETTINGS_KEYS = [
        'qfs_preset_edits_v2', 'qfs_preset_edits_v1', OUTPUT_KEY,
        'qfs_user_signature', 'qfs_user_avatar', 'qfs_last_preset',
        'qfs_ui_v1', 'qfs_fav_v1', 'qfs_recent_v1', SCHEMA_KEY
    ];
    const OUTPUT_DEFAULTS = {
        colorSpace: 'srgb', canvasMode: 'preset', smart: true, hideSrc: true,
        docProfile: false, autoPreset: false, sourceMode: 'doc'
    };

    function readJson(key, fallback) {
        try { return JSON.parse(localStorage.getItem(key) || '') || fallback; }
        catch (_) { return fallback; }
    }

    // 设置迁移：旧版 qfs_preset_edits_v1 存的是整份模板快照，v2 只存差异。
    // 以前启动就删 v1，用户调过的参数会静默丢掉。这里幂等回填一次：
    // 只补 v2 里没有的键、剔除 __ 内部字段和被全局键接管的字段，写成功才删 v1；
    // 配额不足/损坏 JSON 时保留旧数据，下次启动再试，绝不阻断面板。
    function migrateSettings() {
        try {
            if (Number(localStorage.getItem(SCHEMA_KEY) || 0) >= CURRENT_SCHEMA) return;
            const raw = localStorage.getItem('qfs_preset_edits_v1');
            let migrated = false;
            if (raw) {
                const old = JSON.parse(raw);
                const target = readPresetEdits();
                const indexByKey = {};
                (window.QF_PRESETS || []).forEach((p, i) => { indexByKey[presetKeyOf(i)] = i; });
                let added = 0;
                if (old && typeof old === 'object' && !Array.isArray(old)) {
                    Object.keys(old).forEach((k) => {
                        const snap = old[k], i = indexByKey[k];
                        if (i == null || !snap || typeof snap !== 'object' || Array.isArray(snap)) return;
                        const fresh = freshPreset(i);
                        const clean = {};
                        Object.keys(snap).forEach((f) => {
                            if (f.indexOf('__') === 0 || f === 'templateName'
                                || f === 'canvasRatio' || f === 'userSignature') return;
                            clean[f] = snap[f];
                        });
                        const diff = templateDiff(fresh, Object.assign({}, fresh, clean));
                        const cur = target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])
                            ? target[k] : null;
                        if (!cur) {
                            if (Object.keys(diff).length) { target[k] = diff; added += 1; }
                            return;
                        }
                        // v2 已有同一款预设：只补它没有的字段，用户后来的改动优先
                        Object.keys(diff).forEach((f) => {
                            if (Object.prototype.hasOwnProperty.call(cur, f)) return;
                            cur[f] = diff[f];
                            added += 1;
                        });
                    });
                }
                if (added) {
                    localStorage.setItem(EDIT_KEY, JSON.stringify(target));
                    migrated = true;
                }
                if (migrated) localStorage.removeItem('qfs_preset_edits_v1');
            }
            localStorage.setItem(SCHEMA_KEY, String(CURRENT_SCHEMA));
        } catch (_) { /* 迁移失败不阻断启动，旧键留到下次再试 */ }
    }

    // ── UI 状态：预览高度、参数折叠、最近使用 ──
    const UI_KEY = 'qfs_ui_v1';
    function readUiState() { return readJson(UI_KEY, {}); }
    function saveUiState() {
        const open = {};
        ['grpBorder', 'grpText', 'exifPanel', 'outputPanel', 'settingsPanel', 'logPanel']
            .forEach((id) => {
                const el = document.getElementById(id);
                if (el) open[id] = !!el.open;
            });
        const box = document.getElementById('previewBox');
        const s = Object.assign({}, readUiState(), {
            previewSmall: !!(box && box.classList.contains('small')),
            open
        });
        try { localStorage.setItem(UI_KEY, JSON.stringify(s)); } catch (_) {}
    }
    function applyUiState(s) {
        const box = document.getElementById('previewBox');
        const small = !!(s && s.previewSmall);
        if (box) box.classList.toggle('small', small);
        const btn = document.getElementById('btnPreviewSize');
        if (btn) btn.textContent = small ? '大图' : '小图';
        if (s && s.open) {
            Object.keys(s.open).forEach((id) => {
                const el = document.getElementById(id);
                if (el) el.open = !!s.open[id];
            });
        }
    }
    function togglePreviewSize() {
        const box = document.getElementById('previewBox');
        if (!box) return;
        box.classList.toggle('small');
        const btn = document.getElementById('btnPreviewSize');
        if (btn) btn.textContent = box.classList.contains('small') ? '大图' : '小图';
        saveUiState();
    }
    function renderRecent() {
        const host = document.getElementById('recentWall');
        if (!host) return;
        const list = readJson('qfs_recent_v1', []).filter((i) =>
            Number.isInteger(i) && i >= 0 && i < (window.QF_PRESETS || []).length).slice(0, 5);
        // 只有一条「最近使用」时它就是当前风格，和下面墙上的高亮重复，白占一行
        const cur = presetSel ? String(presetSel.value) : '';
        host.hidden = !list.length || (list.length === 1 && String(list[0]) === cur);
        host.innerHTML = list.map((i) => {
            const p = (window.QF_PRESETS || [])[i] || {};
            return `<button type="button" data-recent="${i}" title="${esc(p.templateName || p._fileName || '')}">${esc(p.templateName || p._fileName || ('风格 ' + (i + 1)))}</button>`;
        }).join('');
        host.querySelectorAll('[data-recent]').forEach((b) => {
            b.classList.toggle('active', b.dataset.recent === cur);
        });
    }
    function recordRecent(i) {
        try {
            const list = readJson('qfs_recent_v1', []).filter((n) => n !== i);
            list.unshift(i);
            localStorage.setItem('qfs_recent_v1', JSON.stringify(list.slice(0, 5)));
            renderRecent();
        } catch (_) {}
    }
    function updateDocBadge(state, cached) {
        const el = document.getElementById('docBadge');
        if (!el) return;
        if (!state) {
            el.textContent = cs ? '未读取到文档' : '未连接 Photoshop（本机测试）';
            return;
        }
        el.textContent = state.w + '×' + state.h + ' · ' + (state.profile || '未标记色域')
            + ' · ' + state.bits + 'bit · ' + (cached ? '源图缓存' : '已读取文档');
    }
    function currentOutputSettings() {
        const get = (id) => document.getElementById(id);
        const csEl = get('selColorSpace'), modeEl = get('selCanvasMode');
        return {
            colorSpace: csEl ? csEl.value : 'srgb',
            canvasMode: modeEl ? modeEl.value : 'preset',
            smart: !!(get('chkSmart') && get('chkSmart').checked),
            hideSrc: !!(get('chkHideSrc') && get('chkHideSrc').checked),
            docProfile: !!(get('chkDocProfile') && get('chkDocProfile').checked),
            autoPreset: !!(get('chkExifAutoPreset') && get('chkExifAutoPreset').checked),
            sourceMode: sourceModeOf()
        };
    }
    function applyOutputSettings(s) {
        const v = Object.assign({}, OUTPUT_DEFAULTS, s || {});
        const set = (id, val, chk) => {
            const el = document.getElementById(id);
            if (!el) return;
            if (chk) el.checked = !!val;
            else el.value = val;
        };
        set('selColorSpace', v.colorSpace, false);
        set('selCanvasMode', v.canvasMode, false);
        set('chkSmart', v.smart, true);
        set('chkHideSrc', v.hideSrc, true);
        set('chkDocProfile', v.docProfile, true);
        set('chkExifAutoPreset', v.autoPreset, true);
        set('selSourceMode', v.sourceMode || 'doc', false);
    }
    function saveOutputSettings() {
        try { localStorage.setItem(OUTPUT_KEY, JSON.stringify(currentOutputSettings())); }
        catch (_) { /* 忽略配额不足 */ }
    }
    function buildSettingsProfile() {
        return {
            app: 'qingframe-ps',
            schema: 1,
            exportedAt: new Date().toISOString(),
            settings: currentOutputSettings(),
            presetEdits: readPresetEdits(),
            signature: (() => { try { return localStorage.getItem('qfs_user_signature') || ''; } catch (_) { return ''; } })(),
            avatar: (() => { try { return localStorage.getItem('qfs_user_avatar') || ''; } catch (_) { return ''; } })(),
            favorites: readJson('qfs_fav_v1', [])
        };
    }
    function loadSettingsProfile(obj) {
        if (!obj || obj.app !== 'qingframe-ps' || obj.schema !== 1) {
            throw new Error('不是清框影 PS 设置文件（schema 1）');
        }
        if (obj.settings) applyOutputSettings(obj.settings);
        if (obj.presetEdits && typeof obj.presetEdits === 'object') {
            const all = readPresetEdits();
            Object.assign(all, obj.presetEdits);
            writePresetEdits(all);
        }
        try {
            if (obj.signature != null) localStorage.setItem('qfs_user_signature', String(obj.signature));
            if (obj.avatar != null) localStorage.setItem('qfs_user_avatar', String(obj.avatar));
            if (Array.isArray(obj.favorites)) localStorage.setItem('qfs_fav_v1', JSON.stringify(obj.favorites));
        } catch (_) { /* 存储不可用就跳过 */ }
        saveOutputSettings();
        const tpl = presetAt();
        if (window.QF_BorderParams) window.QF_BorderParams.setTemplate(tpl);
        if (window.QF_TextParams) window.QF_TextParams.setTemplate(tpl);
        liveTemplate = tpl;
        if (obj.avatar) {
            try {
                const im = new Image();
                im.onload = () => { window.__qfsAvatarImg = im; renderPreviewLive(); };
                im.src = obj.avatar;
            } catch (_) { /* 忽略坏头像 */ }
        }
        renderPreviewLive();
        setStatus('设置已导入', 'ok');
    }
    function exportSettings() {
        const json = JSON.stringify(buildSettingsProfile(), null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'qingframe-ps-settings.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        log('设置已导出：' + json.length + ' 字节');
        setStatus('设置已导出', 'ok');
        return json;
    }
    function resetAllSettings() {
        SETTINGS_KEYS.forEach((k) => { try { localStorage.removeItem(k); } catch (_) {} });
        window.__qfsAvatarImg = null;
        applyOutputSettings(OUTPUT_DEFAULTS);
        if (presetSel) presetSel.value = '0';
        currentPresetIndex = 0;
        const tpl = freshPreset(0);
        if (window.QF_BorderParams) window.QF_BorderParams.setTemplate(tpl);
        if (window.QF_TextParams) window.QF_TextParams.setTemplate(tpl);
        liveTemplate = tpl;
        renderPreviewLive();
        log('已恢复所有默认设置');
        setStatus('已恢复所有默认设置', 'ok');
    }
    async function copyDiagnostics() {
        const st = String(await evalScript('qfSelfTest()'));
        const ds = String(await evalScript('qfGetDocState()'));
        const text = [
            '清框影 PS 插件诊断',
            '自检：' + st,
            '文档：' + ds.replace(/\u0001/g, ' | '),
            '预设数：' + (window.QF_PRESETS || []).length,
            '日志：',
            (logEl ? logEl.textContent : '').slice(-4000)
        ].join('\n');
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
            } else {
                const ta = document.createElement('textarea');
                ta.value = text;
                document.body.appendChild(ta);
                ta.select();
                document.execCommand('copy');
                ta.remove();
            }
            setStatus('诊断信息已复制', 'ok');
        } catch (e) {
            log('诊断信息：\n' + text);
            setStatus('无法写入剪贴板，已写入日志', 'err');
        }
        return text;
    }
    function presetKeyOf(i) {
        const p = (window.QF_PRESETS || [])[i] || {};
        return (p.templateName || p._fileName || ('风格 ' + i))
            + '|' + String(p.photoFrameStyle || '');
    }
    function templateDiff(base, tpl) {
        const out = {};
        for (const k of Object.keys(tpl || {})) {
            if (k.indexOf('__') === 0) continue; // 内部字段（文档尺寸/自动标记）不存
            if (JSON.stringify(tpl[k]) !== JSON.stringify(base && base[k])) {
                out[k] = JSON.parse(JSON.stringify(tpl[k]));
            }
        }
        // 自动识别填入的参数不算用户编辑，切回预设时要用新照片的 EXIF 重新填
        const auto = (tpl && tpl.__qfAutoExif) || [];
        if (out.manualExif && auto.length) {
            const m = {};
            Object.keys(out.manualExif).forEach((k) => {
                if (auto.indexOf(k) < 0) m[k] = out.manualExif[k];
            });
            if (Object.keys(m).length) out.manualExif = m;
            else delete out.manualExif;
        }
        return out;
    }
    function saveEditsNow(i, tpl) {
        // 机型卡不属于预设墙，没有「该预设的参数记忆」可写，别污染风格页的快照。
        if (!tpl || deviceMode || (window.QF_DevicePanel && window.QF_DevicePanel.isDevice(tpl))) return;
        try {
            const all = readPresetEdits();
            // 保存时 presetSel 可能已经切到下一个索引，必须显式按 i 取原始预设
            all[presetKeyOf(i)] = templateDiff(freshPreset(i), tpl);
            writePresetEdits(all);
        } catch (_) { /* 忽略 */ }
    }
    function scheduleEditSave() {
        if (deviceMode || (window.QF_DevicePanel && window.QF_DevicePanel.isDevice(liveTemplate))) return;
        clearTimeout(editSaveTimer);
        editSaveTimer = setTimeout(() => saveEditsNow(currentPresetIndex, liveTemplate), 300);
    }

    // 风格没有参数/签名区域时，「写入参数条」这个开关也没有意义，直接收起来
    function updateExifAutoVisibility() {
        const el = document.getElementById('chkExifAuto');
        if (!el || !liveTemplate || !el.parentElement) return;
        // 机型卡的参数行由 EXIF 直接写进卡片图层，没有「额外压一条参数」的概念。
        if (window.QF_DevicePanel && window.QF_DevicePanel.isDevice(liveTemplate)) {
            el.parentElement.hidden = true;
            return;
        }
        const style = String(liveTemplate.photoFrameStyle || '').toUpperCase();
        if (!style) { el.parentElement.hidden = false; return; }
        const vis = (window.StyleCaps && window.StyleCaps.visibleRows)
            ? window.StyleCaps.visibleRows(style) : {};
        const any = ['rowParamFontSize', 'rowParamType', 'rowParamPos', 'rowBgBlur', 'rowSignText']
            .some((k) => vis[k] !== false);
        el.parentElement.hidden = !any;
    }

    function freshPreset(index) {
        const list = window.QF_PRESETS || [];
        const i = index == null ? (Number(presetSel && presetSel.value) || 0) : index;
        const p = list[i] || list[0] || {};
        const t = JSON.parse(JSON.stringify(p));
        t.templateName = p.templateName || p._fileName || '';
        // 多数预设没写 userSignature；引擎只在非空时才画签名，这里补默认值，
        // 与桌面/手机端行为一致。用户在个性签名面板里改过的值优先。
        try {
            const saved = localStorage.getItem('qfs_user_signature');
            // 注意区分「没存过」和「用户主动清空」：空字符串也要尊重
            if (saved != null) t.userSignature = saved;
            else if (!t.userSignature) {
                const style = String(t.photoFrameStyle || '').toUpperCase();
                const defaultOff = ['TICKET_VINTAGE', 'TICKET_SCRAP', 'TICKET_CONCERT',
                    'MOVIE_TICKET', 'BOARDING_PASS'].indexOf(style) >= 0;
                if (!defaultOff) t.userSignature = '清框影';
            }
        } catch (_) { /* 本地存储不可用就用空签名 */ }
        return t;
    }

    // 切回某个预设时把它的编辑快照盖回去；resetCurrent() 用 freshPreset() 绕过这一步
    function presetAt() {
        const fresh = freshPreset(currentPresetIndex);
        const t = fresh;
        try {
            const saved = readPresetEdits()[presetKeyOf(currentPresetIndex)];
            if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
                Object.assign(t, saved);
                t.templateName = fresh.templateName;
                // 旧快照里可能存着被强制写过的文档比例，恢复时一律用预设自己的
                t.canvasRatio = fresh.canvasRatio;
            }
        } catch (_) { /* 快照坏了就按预设默认值来 */ }
        return t;
    }

    // ── 成品落盘：编码 / 写临时文件 / 交给 PS 原生标色域 ──
    // apply() 和批量导出走的是同一条链路，抽出来避免改一处漏一处。
    const COLOR_NAMES = {
        adobergb: 'Adobe RGB (1998)',
        p3: 'Display P3',
        srgb: 'sRGB IEC61966-2.1'
    };
    function colorSpaceName() {
        const el = document.getElementById('selColorSpace');
        const cs = (el && el.value) || 'srgb';
        return COLOR_NAMES[cs] || COLOR_NAMES.srgb;
    }

    // canvas → JPEG 临时文件（toBlob + Node fs 直接写二进制，不生成巨大 base64）
    async function encodeToFile(outCanvas, prefix) {
        const bytes = await canvasToJpeg(outCanvas, 0.95);
        if (!bytes || bytes.length < 128) throw new Error('渲染结果为空');
        const raw = tempPath(prefix + '-' + Date.now().toString(36) + '.jpg');
        const wr = await writeBuffer(raw, bytes);
        if (wr !== true) throw new Error('写临时文件失败：' + (wr && wr.error || '未知错误'));
        return { raw };
    }

    // 给无 ICC 的 JPEG 先标 sRGB，再按需要原生转目标色域
    async function tagColor(raw, prefix) {
        const prepared = tempPath(prefix + '-' + Date.now().toString(36) + '-tagged.jpg');
        const msg = String(await evalScript('qfPrepareJpeg(' + JSON.stringify(raw) + ','
            + JSON.stringify(prepared) + ',' + JSON.stringify(colorSpaceName()) + ')'));
        const ok = msg.indexOf('OK:') === 0;
        if (ok) {
            removeTemp(raw);
            return { ok, msg, out: prepared, preparedPath: prepared };
        }
        return { ok, msg, out: raw, preparedPath: '' };
    }

    async function apply() {
        if (busy) return;
        busy = true;
        cancelRequested = false;
        clearLog();
        timingStart = performance.now();
        timingLast = timingStart;
        btnReset.disabled = true;
        btnBorder.disabled = false; // 处理中点它 = 取消
        btnBorder.textContent = '取消当前操作';
        const wrap = document.querySelector('.wrap');
        if (wrap) wrap.classList.add('busy');
        setStatus('正在读取当前文档…', 'busy');
        try {
            // 可选：先在文档副本上套用，原文档尺寸/图层完全不动
            const dupChk = document.getElementById('chkDuplicateDoc');
            if (dupChk && dupChk.checked) {
                setStatus('正在复制文档…', 'busy');
                const dup = String(await evalScript('qfDuplicateDoc()'));
                if (dup.indexOf('OK:') !== 0) {
                    setStatus('复制文档失败：' + dup.replace(/^ERR:/, ''), 'err');
                    return;
                }
                dupChk.checked = false; // 只复制一次，后续继续在当前副本上操作
                log('已复制文档，在副本上套用');
            }

            const { got, loaded, cached, state, effective, selection } = await getSource(true);
            markTiming('读取源图');
            updateDocBadge(state, cached);
            recordRecent(Number(presetSel && presetSel.value) || currentPresetIndex);
            log('导出源图：' + got + (cached ? '（缓存）' : ''));
            log('来源：' + (effective === 'layer'
                ? '选中图层 ' + (selection ? selection.w + '×' + selection.h : '')
                : '整个文档'));
            if (!loaded || !state) {
                setStatus(String(got).replace(/^ERR:/, '失败：'), 'err');
                return;
            }
            const docW = state.w || 0;
            const docH = state.h || 0;
            // 选中图层模式下，引擎排版按选中层尺寸算；适配/铺满仍按整份文档口径
            const fitW = effective === 'layer' && selection ? selection.w : docW;
            const fitH = effective === 'layer' && selection ? selection.h : docH;
            const image = loaded;
            if (!previewSource) previewSource = image; // 预览还没加载时的兜底
            log('图层尺寸：' + image.w + '×' + image.h);
            log('文档色彩：' + (state.profile || '未标记') + ' · 位深 ' + (state.bits || '?'));

            // 同一文档不再重复识别 EXIF，避免把用户在面板里手改的型号/参数冲掉
            if (!exifInfo || (lastExifKey && state.key !== lastExifKey)) {
                await detectExif();
            }
            lastDocId = state.id;

            // 用面板里当前正在编辑的那份模板，而不是重新克隆预设——
            // 否则用户刚调好的边距/模糊/签名会被默认值覆盖，预览和成品对不上。
            const template = (window.QF_BorderParams && window.QF_BorderParams.current())
                || liveTemplate || presetAt();
            applyExif(template);
            syncImageExif(template, image);
            syncImageExif(template, previewSource);
            liveTemplate = template;
            lastTemplate = template;
            // 只告诉面板文档尺寸（文字坐标用），画布比例完全交给预设自己，
            // 不再强制扩成文档比例——那会把预设的边框/留白自动撑大。
            if (fitW && fitH) {
                template.__qfDocW = fitW; template.__qfDocH = fitH;
            }
            log('套用风格：' + (template.templateName || '默认'));

            // 下面马上全尺寸渲染，预览直接从成品缩放，不再多跑一次引擎
            clearTimeout(previewTimer);
            previewTimer = 0;
            setStatus('正在渲染边框…', 'busy');
            await waitTemplateAssets(template);
            const A = setupApp(image, template, Math.max(fitW || image.w, fitH || image.h));
            window.__render(A, false);
            paintPreviewFromFull(template);
            markTiming('渲染');

            // 画布策略全部在面板侧算好，PS 端只做 1:1 置入，不再调用 layer.resize。
            let outCanvas = canvas;
            const modeSel = document.getElementById('selCanvasMode');
            const mode = (modeSel && modeSel.value) || 'preset';
            // 选中图层模式不扩整份文档画布，只把成品 1:1 贴回文档中心
            const canvasFit = mode === 'preset' && effective !== 'layer';
            if (mode === 'doc' && docW && docH && canvas.width && canvas.height) {
                const fit = Math.min(1, docW / canvas.width, docH / canvas.height);
                if (fit < 0.999) {
                    const tw = Math.max(1, Math.round(canvas.width * fit));
                    const th = Math.max(1, Math.round(canvas.height * fit));
                    const scaled = document.createElement('canvas');
                    scaled.width = tw; scaled.height = th;
                    scaled.getContext('2d').drawImage(canvas, 0, 0, tw, th);
                    outCanvas = scaled;
                    log('适配文档：成品缩到 ' + tw + '×' + th + '（PS 侧不再缩放）');
                }
            } else if (mode === 'cover' && docW && docH && canvas.width && canvas.height) {
                const tw = Math.max(1, Math.round(docW));
                const th = Math.max(1, Math.round(docH));
                const scaled = document.createElement('canvas');
                scaled.width = tw; scaled.height = th;
                const g = scaled.getContext('2d');
                g.imageSmoothingEnabled = true;
                g.imageSmoothingQuality = 'high';
                const k = Math.max(tw / canvas.width, th / canvas.height);
                const dw = canvas.width * k, dh = canvas.height * k;
                g.drawImage(canvas, Math.round((tw - dw) / 2), Math.round((th - dh) / 2),
                    Math.round(dw), Math.round(dh));
                outCanvas = scaled;
                log('铺满文档：成品裁切到 ' + tw + '×' + th + '（PS 侧不再缩放）');
            } else if (mode === 'preset') {
                log('画布按预设调整：成品 ' + canvas.width + '×' + canvas.height);
            }

            if (cancelRequested) { setStatus('已取消，未写回文档'); return; }

            const enc = await encodeToFile(outCanvas, 'qingframe-border');
            const raw = enc.raw;
            log('写出结果：' + raw);
            markTiming('编码与写盘');

            // 色彩交给 PS 原生：先标记 sRGB，需要时再转成品色域并嵌入 ICC。
            // 放回图层时 PS 会再按文档 profile 转换，避免双重/错误转换。
            const tagged = await tagColor(raw, 'qingframe-border');
            if (tagged.ok) {
                log('成品文件色域：' + tagged.msg.slice(3) + '（放回图层自动跟随文档）');
            } else {
                log('色彩标记失败，按原始 JPEG 写回：' + tagged.msg);
                log('成品文件色域：sRGB（未标记）');
            }
            const out = tagged.out;
            const preparedPath = tagged.preparedPath;
            markTiming('色彩转换');

            const hideSrc = document.getElementById('chkHideSrc');
            const hide = hideSrc && hideSrc.checked ? 'true' : 'false';
            const smartEl = document.getElementById('chkSmart');
            const smart = smartEl && smartEl.checked ? 'true' : 'false';
            if (cancelRequested) {
                removeTemp(out);
                setStatus('已取消，未写回文档');
                return;
            }

            const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
            const layerName = '清框影边框 · ' + (template.templateName || '预设') + ' ' + stamp;
            const placeArgs = JSON.stringify(out) + ',' + JSON.stringify(layerName) + ','
                + JSON.stringify(hide) + ',' + JSON.stringify(smart) + ','
                + JSON.stringify(String(canvasFit)) + ','
                + outCanvas.width + ',' + outCanvas.height + ','
                + JSON.stringify(state.id) + ',' + JSON.stringify(state.key) + ','
                + JSON.stringify(state.layerId);
            setStatus('正在写回 Photoshop…', 'busy');
            let placed = await evalScript('qfPlacePng(' + placeArgs + ')');
            // suspendHistory 在个别版本会让 EvalScript 解析失败，退回不走撤销分组的直接写回
            if (String(placed).indexOf('EvalScript error') >= 0) {
                log('撤销分组不可用，改用直接写回');
                placed = await evalScript('qfPlacePngDirect(' + placeArgs + ')');
            }
            log('放回文档：' + placed);
            markTiming('写回');
            if (String(placed).indexOf('OK') === 0) {
                setStatus('已放回文档：' + String(placed).replace(/^OK:/, ''), 'ok');
                // 刚加进去的边框图层会改变历史步数。刷新缓存 key，
                // 继续调参数再套用时仍复用同一张原始合成，不会把上一次的边框再套一层。
                try {
                    const fresh = await getDocState();
                    if (fresh) sourceCache.key = fresh.key;
                } catch (_) { /* 刷新失败就下次重新导出 */ }
                removeTemp(out); // 结果已经贴进文档，临时 JPEG 不再需要
            } else {
                setStatus('写回失败：' + placed, 'err');
                log('临时文件保留：' + out);
            }
            if (preparedPath && preparedPath !== out) removeTemp(preparedPath);
        } catch (e) {
            const msg = (e && e.message) || e;
            log('失败：' + msg);
            setStatus('失败：' + msg, 'err');
        } finally {
            timingStart = 0;
            busy = false;
            // 套用会重建插件组，对比状态跟着失效，别让按钮卡在「按住」的样子
            resetCompare();
            btnBorder.disabled = false;
            btnReset.disabled = false;
            btnBorder.textContent = '套用边框';
            const wrapDone = document.querySelector('.wrap');
            if (wrapDone) wrapDone.classList.remove('busy');
        }
    }

    async function prepareSource() {
        if (!cs && !window.qfMockHost) return; // 本地回归不在这里预加载
        const { got, loaded, state, effective, selection } = await getSource(false);
        if (!loaded || !state) {
            setStatus('请先在 Photoshop 打开文档', '');
            return;
        }
        previewSource = loaded;
        liveTemplate = window.QF_BorderParams ? window.QF_BorderParams.current() : presetAt();
        if (state.id) lastDocId = state.id;
        updateDocBadge(state, false);
        if (liveTemplate) {
            liveTemplate.__qfDocW = effective === 'layer' && selection ? selection.w : state.w;
            liveTemplate.__qfDocH = effective === 'layer' && selection ? selection.h : state.h;
        }
        renderPreviewLive();
        setStatus('就绪' + (effective === 'layer' ? ' · 来源：选中图层' : ''), 'ok');
    }

    // 风格列表用纯文字按钮：不再跑 91 次引擎出缩略图，启动更快、也不占 localStorage。
    function syncWallActive() {
        const wall = document.getElementById('presetWall');
        if (!wall || !presetSel) return;
        const cur = String(presetSel.value);
        const btns = Array.from(wall.querySelectorAll('[data-wall]'));
        btns.forEach((b) => {
            const on = b.dataset.wall === cur;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        // roving tabindex：95 个风格按钮只占一个 Tab 停靠点，方向键在墙上移动
        const visible = btns.filter((b) => !b.hidden);
        const focused = visible.find((b) => b === document.activeElement);
        const active = visible.find((b) => b.dataset.wall === cur);
        const curTab = visible.find((b) => b.tabIndex === 0);
        const pick = focused || active || curTab || visible[0];
        btns.forEach((b) => { b.tabIndex = b === pick ? 0 : -1; });
        if (!active) return;
        const wr = wall.getBoundingClientRect();
        const ar = active.getBoundingClientRect();
        if (ar.top < wr.top) wall.scrollTop -= (wr.top - ar.top);
        else if (ar.bottom > wr.bottom) wall.scrollTop += (ar.bottom - wr.bottom);
    }

    function filterWall(q) {
        const wall = document.getElementById('presetWall');
        if (!wall) return;
        const presets = window.QF_PRESETS || [];
        const term = String(q || '').trim().toLowerCase();
        let shown = 0;
        wall.querySelectorAll('[data-wall]').forEach((b) => {
            const hit = !term || (b.dataset.name || '').toLowerCase().indexOf(term) >= 0;
            b.hidden = !hit;
            if (hit) shown++;
        });
        const count = document.getElementById('presetCount');
        if (count) count.textContent = term ? `${shown} / ${presets.length}` : String(presets.length);
        const empty = document.getElementById('wallEmpty');
        if (empty) empty.hidden = shown > 0;
        syncWallActive();
    }

    function paintWall() {
        const wall = document.getElementById('presetWall');
        if (!wall) return;
        const presets = window.QF_PRESETS || [];
        wall.innerHTML = presets.map((p, i) => {
            const name = p.templateName || p._fileName || ('风格 ' + (i + 1));
            return `<button type="button" data-wall="${i}" data-name="${esc(name)}"`
                + ` title="${esc(name)}"><span>${esc(name)}</span></button>`;
        }).join('');
        if (!wall.dataset.bound) {
            wall.dataset.bound = '1';
            wall.addEventListener('click', (e) => {
                const b = e.target.closest('[data-wall]');
                if (!b || !presetSel) return;
                presetSel.value = b.dataset.wall;
                presetSel.dispatchEvent(new Event('change', { bubbles: true }));
            });
            // 键盘：方向键在风格墙移动（2 列布局），Home/End 到首尾，回车/空格套用
            wall.addEventListener('keydown', (e) => {
                if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].indexOf(e.key) < 0) return;
                const btns = Array.from(wall.querySelectorAll('[data-wall]:not([hidden])'));
                if (!btns.length) return;
                const cur = btns.indexOf(document.activeElement);
                if (cur < 0) return;
                e.preventDefault();
                let next = cur;
                if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
                else if (e.key === 'ArrowRight') next = Math.min(btns.length - 1, cur + 1);
                else if (e.key === 'ArrowUp') next = Math.max(0, cur - 2);
                else if (e.key === 'ArrowDown') next = Math.min(btns.length - 1, cur + 2);
                else if (e.key === 'Home') next = 0;
                else if (e.key === 'End') next = btns.length - 1;
                const target = btns[next];
                if (target) {
                    btns.forEach((b) => { b.tabIndex = b === target ? 0 : -1; });
                    target.focus();
                }
            });
        }
        filterWall(presetSearch ? presetSearch.value : '');
    }

    function buildPresetWall() {
        paintWall();
    }

    // 把进入机型页之前的风格模板还原回实时模板（切回风格页 / 取消机型时用）。
    function restoreStyleTemplate() {
        const back = styleTemplateBackup;
        if (!back) return false;
        if (window.QF_BorderParams) window.QF_BorderParams.setTemplate(back);
        if (window.QF_TextParams) window.QF_TextParams.setTemplate(back);
        liveTemplate = back;
        lastTemplate = back;
        if (previewSource) syncImageExif(back, previewSource);
        renderPreviewLive();
        return true;
    }

    // 风格 / 机型两个页签共用同一份 liveTemplate，但只有风格页写预设编辑快照。
    // 切到风格页时把进机型页之前那份模板还回去；机型面板自己保留选中的机型卡，
    // 下次切回机型页时由 activate() 重新接回 liveTemplate。
    function setTab(tab) {
        const wantDevice = tab === 'device';
        const tabs = document.querySelectorAll('#mainTabs [data-tab]');
        tabs.forEach((b) => {
            const on = b.dataset.tab === (wantDevice ? 'device' : 'style');
            b.classList.toggle('on', on);
            b.setAttribute('aria-selected', on ? 'true' : 'false');
            b.tabIndex = on ? 0 : -1;
        });
        const styleView = document.getElementById('styleView');
        const deviceView = document.getElementById('deviceView');
        if (styleView) styleView.hidden = wantDevice;
        if (deviceView) deviceView.hidden = !wantDevice;
        if (wantDevice) {
            if (!deviceMode) {
                styleTemplateBackup = (window.QF_BorderParams && window.QF_BorderParams.current()) || liveTemplate;
                deviceMode = true;
                if (window.QF_DevicePanel) window.QF_DevicePanel.activate();
            }
        } else if (deviceMode) {
            deviceMode = false;
            if (window.QF_DevicePanel) window.QF_DevicePanel.deactivate();
            restoreStyleTemplate();
            styleTemplateBackup = null;
        }
        updateExifAutoVisibility();
    }

    // 保留同名 API，老调用方不用改；现在没有缩略图任务，直接完成
    function ensureAllThumbs() { return Promise.resolve(true); }

    function resetCurrent() {
        if (busy) return;
        if (deviceMode && window.QF_DevicePanel && window.QF_DevicePanel.current()) {
            window.QF_DevicePanel.reset();
            return;
        }
        clearTimeout(editSaveTimer);
        const prev = liveTemplate || {};
        const t = freshPreset(currentPresetIndex);
        // 重置要连这个预设记住的参数一起清掉，否则下次切回来又变回旧值
        try {
            const all = readPresetEdits();
            delete all[presetKeyOf(currentPresetIndex)];
            writePresetEdits(all);
        } catch (_) { /* 忽略 */ }
        if (prev.__qfDocW && prev.__qfDocH) {
            t.__qfDocW = prev.__qfDocW;
            t.__qfDocH = prev.__qfDocH;
            t.canvasRatio = prev.canvasRatio;
        }
        applyExif(t);
        syncImageExif(t, previewSource);
        liveTemplate = t;
        lastTemplate = t;
        if (window.QF_BorderParams) window.QF_BorderParams.setTemplate(t);
        if (window.QF_TextParams) window.QF_TextParams.setTemplate(t);
        renderPreviewLive();
        setStatus('已重置为预设默认参数（清除该风格的记忆）', 'ok');
    }

    function parseDocList(res) {
        const s = String(res);
        if (s.indexOf('OK:') !== 0) return [];
        return s.slice(3).split('\n').filter(Boolean).map((line) => {
            const p = line.split('\t');
            return { id: p[0] || '', name: p[1] || ('文档 ' + p[0]) };
        });
    }

    function batchOutputPath(name, docPath) {
        const safe = String(name || '未命名').replace(/[\\/:*?"<>|]+/g, '_');
        if (docPath && docPath.indexOf('ERR:') !== 0) {
            const p = String(docPath).replace(/\\/g, '/');
            const slash = p.lastIndexOf('/');
            const dir = slash >= 0 ? p.slice(0, slash + 1) : '';
            const base = p.slice(slash + 1).replace(/\.[^.]+$/, '');
            return dir + base + '_清框影.jpg';
        }
        return tempPath('qingframe-batch-' + safe + '-' + Date.now().toString(36) + '.jpg');
    }

    // 批量导出成品文件：不改动原文档（不置入图层、不改画布），只逐张渲染并保存 JPEG。
    async function batchExport() {
        if (busy) { cancelRequested = true; return; }
        busy = true;
        cancelRequested = false;
        clearLog();
        setStatus('正在读取文档列表…', 'busy');
        btnBorder.disabled = false;
        btnBorder.textContent = '取消批量导出';
        const bar = document.getElementById('batchBar');
        const fill = document.getElementById('batchFill');
        if (bar) bar.hidden = false;
        if (fill) fill.style.width = '0%';
        const failed = [];
        let done = 0;
        let originalId = '';
        const docs = parseDocList(await evalScript('qfListDocs()'));
        try {
            const st0 = await getDocState();
            if (st0) originalId = st0.id;
            if (!docs.length) {
                setStatus('没有打开的文档', 'err');
                return;
            }
            for (let i = 0; i < docs.length; i++) {
                if (cancelRequested) break;
                const d = docs[i];
                try {
                    setStatus('批量导出 ' + (i + 1) + '/' + docs.length + ' · ' + d.name, 'busy');
                    const active = parseDocState(await evalScript('qfActivateDoc(' + JSON.stringify(d.id) + ')'));
                    if (!active) throw new Error('无法激活文档');
                    // 每张都重新识别 EXIF，参数条按各自照片填写
                    await detectExif();
                    invalidateSource();
                    // 批量逐张导出始终按整份文档取图，不跟随面板里的选中图层开关
                    const { got, loaded, state } = await getSource(true, 'doc');
                    if (!loaded || !state) throw new Error(String(got).replace(/^ERR:/, ''));
                    const template = (window.QF_BorderParams && window.QF_BorderParams.current())
                        || liveTemplate || presetAt();
                    applyExif(template);
                    syncImageExif(template, loaded.el);
                    if (previewSource) syncImageExif(template, previewSource);
                    template.__qfDocW = state.w;
                    template.__qfDocH = state.h;
                    await waitTemplateAssets(template);
                    const A = setupApp(loaded, template, Math.max(state.w || loaded.w, state.h || loaded.h));
                    window.__render(A, false);

                    const enc = await encodeToFile(canvas, 'qingframe-batch');
                    const tagged = await tagColor(enc.raw, 'qingframe-batch');
                    const srcFile = tagged.ok ? tagged.out : enc.raw;
                    const docPathRes = String(await evalScript('qfGetDocOutPath()'));
                    const dest = batchOutputPath(d.name,
                        docPathRes.indexOf('OK:') === 0 ? docPathRes.slice(3) : '');
                    const copy = await writeBuffer(dest, await readBytes(srcFile));
                    removeTemp(enc.raw);
                    if (tagged.preparedPath && tagged.preparedPath !== srcFile) removeTemp(tagged.preparedPath);
                    if (copy !== true) throw new Error('保存失败：' + (copy && copy.error || ''));
                    done += 1;
                    log('批量 ' + done + '/' + docs.length + ' · ' + d.name + ' → ' + dest);
                    if (fill) fill.style.width = Math.round(done / docs.length * 100) + '%';
                } catch (e) {
                    failed.push(d.name + '：' + ((e && e.message) || e));
                    log('批量失败 · ' + d.name + '：' + ((e && e.message) || e));
                }
            }
        } catch (e) {
            log('批量失败：' + ((e && e.message) || e));
        } finally {
            if (originalId) {
                try { await evalScript('qfActivateDoc(' + JSON.stringify(originalId) + ')'); } catch (_) {}
                // 回到最初的文档后要重新识别：否则面板还挂着最后一张照片的型号，
                // 用户一看「怎么还是别人的参数」，又以为没修好。
                try { await detectExif(); } catch (_) {}
            }
            invalidateSource();
            if (bar) bar.hidden = true;
            busy = false;
            btnBorder.disabled = false;
            btnBorder.textContent = '套用边框';
            const msg = '批量完成 ' + done + '/' + docs.length
                + (cancelRequested ? '（已取消）' : '') + (failed.length ? '，失败 ' + failed.length : '');
            setStatus(msg, failed.length || cancelRequested ? 'err' : 'ok');
            log(msg + (failed.length ? '\n' + failed.join('\n') : ''));
        }
    }

    // 完整自检：建测试文档 → 走一遍真实套用链路 → 校验 → 撤销 → 校验 → 关闭
    async function runIntegrationTest() {
        if (busy) { cancelRequested = true; return { ok: false, error: '已取消' }; }
        busy = true;
        cancelRequested = false;
        clearLog();
        btnBorder.disabled = false;
        btnBorder.textContent = '取消自检';
        const original = await getDocState();
        try {
            const testState = parseDocState(await evalScript('qfCreateTestDoc()'));
            if (!testState) throw new Error('创建测试文档失败');
            invalidateSource();
            // 自检创建的是新文档，固定按整份文档取图
            const { got, loaded, state } = await getSource(true, 'doc');
            if (!loaded || !state) throw new Error(String(got).replace(/^ERR:/, ''));
            const template = (window.QF_BorderParams && window.QF_BorderParams.current())
                || liveTemplate || presetAt();
            applyExif(template);
            syncImageExif(template, loaded.el);
            template.__qfDocW = state.w;
            template.__qfDocH = state.h;
            await waitTemplateAssets(template);
            const A = setupApp(loaded, template, Math.max(state.w, state.h));
            window.__render(A, false);

            const bytes = await canvasToJpeg(canvas, 0.95);
            const raw = tempPath('qingframe-selftest-' + Date.now().toString(36) + '.jpg');
            const wr = await writeBuffer(raw, bytes);
            if (wr !== true) throw new Error('写临时文件失败');
            const prepared = tempPath('qingframe-selftest-tagged-' + Date.now().toString(36) + '.jpg');
            const pr = String(await evalScript('qfPrepareJpeg(' + JSON.stringify(raw) + ','
                + JSON.stringify(prepared) + ',' + JSON.stringify('sRGB IEC61966-2.1') + ')'));
            const srcFile = pr.indexOf('OK:') === 0 ? prepared : raw;
            const placeArgs = JSON.stringify(srcFile) + ','
                + JSON.stringify('清框影边框 · 自检') + ','
                + JSON.stringify('true') + ',' + JSON.stringify('true') + ','
                + JSON.stringify('true') + ',' + canvas.width + ',' + canvas.height + ','
                + JSON.stringify(state.id) + ',' + JSON.stringify(state.key) + ','
                + JSON.stringify(state.layerId);
            const placed = String(await evalScript('qfPlacePng(' + placeArgs + ')'));
            log('自检写回：' + placed);
            const v1 = String(await evalScript('qfVerifyIntegration()'));
            const u = String(await evalScript('qfUndoLast()'));
            const v2 = String(await evalScript('qfVerifyIntegration()'));
            const ok = placed.indexOf('OK:') === 0 && /^OK:1,/.test(v1)
                && /^OK:/.test(u) && /^OK:0,/.test(v2);
            log('自检结果：' + JSON.stringify({ after: v1, undo: u, restored: v2 }));
            setStatus(ok ? '完整自检通过' : '完整自检失败', ok ? 'ok' : 'err');
            return { ok, v1, u, v2 };
        } catch (e) {
            const msg = (e && e.message) || e;
            log('完整自检失败：' + msg);
            setStatus('完整自检失败：' + msg, 'err');
            return { ok: false, error: msg };
        } finally {
            try { await evalScript('qfCloseTestDoc()'); } catch (_) {}
            if (original) {
                try { await evalScript('qfActivateDoc(' + JSON.stringify(original.id) + ')'); } catch (_) {}
            }
            invalidateSource();
            busy = false;
            btnBorder.disabled = false;
            btnBorder.textContent = '套用边框';
        }
    }

    function init() {
        // 引擎素材（机身 WebP / Logo / 纹理）加载完会通知重绘；stub 里是空函数，
        // 这里接回预览渲染，否则首帧没解码完的素材要等用户再动一下才出现。
        if (window.App) {
            window.App.scheduleRender = () => { renderPreviewLive(); };
            window.App.requestRender = () => { renderPreviewLive(); };
        }
        const list = window.QF_PRESETS || [];
        migrateSettings();
        applyOutputSettings(readJson(OUTPUT_KEY, OUTPUT_DEFAULTS));
        applyUiState(readUiState());
        if (window.QF_DevicePanel) {
            window.QF_DevicePanel.init(document.getElementById('devicePanel'));
            window.QF_DevicePanel.onMessage((m) => setStatus(m));
            // 机型面板改的是整张卡片模板；这里把它接回面板已有的预览/套用链路。
            window.QF_DevicePanel.onChange((tpl, msg) => {
                if (!deviceMode) return;
                clearTimeout(editSaveTimer);
                if (!tpl) {
                    // 「取消机型」：回到进入机型页之前的风格模板（没有备份就保持现状）
                    const back = restoreStyleTemplate();
                    updateExifAutoVisibility();
                    if (msg) setStatus(msg + (back ? '，已回到原风格' : '，请回到「风格」页选一款边框'), 'ok');
                    return;
                }
                if (window.QF_BorderParams) window.QF_BorderParams.setTemplate(tpl);
                if (window.QF_TextParams) window.QF_TextParams.setTemplate(tpl);
                liveTemplate = tpl;
                lastTemplate = tpl;
                if (previewSource) {
                    if (!tpl.__qfDocW) tpl.__qfDocW = previewSource.w;
                    if (!tpl.__qfDocH) tpl.__qfDocH = previewSource.h;
                    syncImageExif(tpl, previewSource);
                }
                updateExifAutoVisibility();
                renderPreviewLive();
                if (msg) setStatus(msg, 'ok');
            });
        }
        document.querySelectorAll('#mainTabs [data-tab]').forEach((b) => {
            b.addEventListener('click', () => setTab(b.dataset.tab));
        });
        // 页签键盘操作：左右方向键切换，Home/End 到首尾
        const tabbar = document.getElementById('mainTabs');
        if (tabbar) tabbar.addEventListener('keydown', (e) => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) < 0) return;
            const btns = Array.from(tabbar.querySelectorAll('[data-tab]'));
            const cur = btns.indexOf(document.activeElement);
            if (cur < 0) return;
            e.preventDefault();
            let next = cur;
            if (e.key === 'ArrowLeft') next = (cur + btns.length - 1) % btns.length;
            else if (e.key === 'ArrowRight') next = (cur + 1) % btns.length;
            else if (e.key === 'Home') next = 0;
            else if (e.key === 'End') next = btns.length - 1;
            btns[next].focus();
            setTab(btns[next].dataset.tab);
        });
        ['selColorSpace', 'selCanvasMode', 'selSourceMode', 'chkSmart', 'chkHideSrc', 'chkDocProfile', 'chkExifAutoPreset']
            .forEach((id) => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('change', saveOutputSettings);
            });
        const sizeBtn = document.getElementById('btnPreviewSize');
        if (sizeBtn) sizeBtn.addEventListener('click', togglePreviewSize);
        // 对比按钮：按住看原图，松开恢复；鼠标移出或窗口失焦也要复位
        const cmpBtn = document.getElementById('btnCompare');
        if (cmpBtn) {
            const cmpStart = (e) => {
                if (e && e.cancelable) e.preventDefault();
                setCompare(true).catch(() => {});
            };
            const cmpEnd = () => { setCompare(false).catch(() => {}); };
            cmpBtn.addEventListener('mousedown', cmpStart);
            cmpBtn.addEventListener('mouseup', cmpEnd);
            cmpBtn.addEventListener('mouseleave', cmpEnd);
            cmpBtn.addEventListener('touchstart', cmpStart, { passive: false });
            cmpBtn.addEventListener('touchend', cmpEnd);
            cmpBtn.addEventListener('touchcancel', cmpEnd);
            // 键盘：按住空格/回车同样看原图，松开恢复
            cmpBtn.addEventListener('keydown', (e) => {
                if (e.key !== ' ' && e.key !== 'Enter') return;
                e.preventDefault();
                if (!e.repeat) cmpStart(e);
            });
            cmpBtn.addEventListener('keyup', (e) => {
                if (e.key !== ' ' && e.key !== 'Enter') return;
                e.preventDefault();
                cmpEnd();
            });
            cmpBtn.addEventListener('blur', cmpEnd);
            window.addEventListener('blur', cmpEnd);
        }
        // 「写入参数条」：勾/取消都立刻反映到画布；在普通预设里的选择会被记住，
        // 分层画框类预设则每次进入都回到「默认关」，除非在本模板里手改过。
        const exifChk = document.getElementById('chkExifAuto');
        if (exifChk) exifChk.addEventListener('change', () => {
            const t = liveTemplate;
            if (!t) return;
            t.__qfParamStripTouched = true;
            if (!isNoParamStrip(t)) exifStripPref = exifChk.checked;
            applyExif(t);
            syncImageExif(t, previewSource);
            scheduleEditSave();
            renderPreviewLive();
        });
        ['grpBorder', 'grpText', 'exifPanel', 'outputPanel', 'settingsPanel', 'logPanel']
            .forEach((id) => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('toggle', saveUiState);
            });
        const recentWall = document.getElementById('recentWall');
        if (recentWall) recentWall.addEventListener('click', (e) => {
            const b = e.target.closest('[data-recent]');
            if (!b || !presetSel) return;
            presetSel.value = b.dataset.recent;
            presetSel.dispatchEvent(new Event('change', { bubbles: true }));
        });
        if (presetSel) {
            presetSel.innerHTML = list.map((p, i) =>
                `<option value="${i}">${String(p.templateName || p._fileName || ('风格 ' + (i + 1))).replace(/</g, '&lt;')}</option>`
            ).join('');
            // 恢复上次用的风格，省得每次重开都从头翻
            try {
                const saved = Number(localStorage.getItem('qfs_last_preset'));
                if (Number.isFinite(saved) && saved >= 0 && saved < list.length) {
                    presetSel.value = String(saved);
                }
            } catch (_) { /* 忽略 */ }
            currentPresetIndex = Number(presetSel.value) || 0;
        }
        if (btnBorder) btnBorder.addEventListener('click', () => {
            if (busy) { cancelRequested = true; return; } // 处理中点按钮即取消
            apply();
        });
        if (btnReset) btnReset.addEventListener('click', resetCurrent);
        if (presetSearch) {
            presetSearch.addEventListener('input', () => filterWall(presetSearch.value));
            // 风格搜索：Esc 清空；Enter 套用第一项可见风格
            presetSearch.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    presetSearch.value = '';
                    filterWall('');
                    return;
                }
                if (e.key === 'Enter') {
                    const first = document.querySelector('#presetWall [data-wall]:not([hidden])');
                    if (first) {
                        e.preventDefault();
                        first.click();
                    }
                }
            });
        }
        const exifBtn = document.getElementById('btnExifDetect');
        if (exifBtn) exifBtn.addEventListener('click', () => detectExif().catch(() => {}));
        const suggestBtn = document.getElementById('btnExifSuggest');
        if (suggestBtn) suggestBtn.addEventListener('click', () => {
            if (!exifInfo) { setStatus('请先识别 EXIF', 'err'); return; }
            const i = suggestPresetIndex(exifInfo);
            if (i < 0) { setStatus('没有可用预设', 'err'); return; }
            switchToPreset(i, '手动');
        });
        const reloadBtn = document.getElementById('btnReloadDoc');
        if (reloadBtn) reloadBtn.addEventListener('click', () => reloadSource().catch(() => {}));
        const expBtn = document.getElementById('btnExportSettings');
        if (expBtn) expBtn.addEventListener('click', exportSettings);
        const impBtn = document.getElementById('btnImportSettings');
        const fileImp = document.getElementById('fileImportSettings');
        if (impBtn && fileImp) {
            impBtn.addEventListener('click', () => fileImp.click());
            fileImp.addEventListener('change', async () => {
                const f = fileImp.files && fileImp.files[0];
                if (!f) return;
                try {
                    const buf = await f.arrayBuffer();
                    loadSettingsProfile(JSON.parse(new TextDecoder().decode(buf)));
                } catch (e) {
                    setStatus('导入失败：' + ((e && e.message) || e), 'err');
                }
                fileImp.value = '';
            });
        }
        const resetAllBtn = document.getElementById('btnResetAll');
        if (resetAllBtn) resetAllBtn.addEventListener('click', () => {
            if (window.confirm('确定清除所有预设编辑、签名、头像和输出设置？此操作不可撤销。')) {
                resetAllSettings();
            }
        });
        const diagBtn = document.getElementById('btnDiagnostics');
        if (diagBtn) diagBtn.addEventListener('click', () => copyDiagnostics().catch(() => {}));
        const batchBtn = document.getElementById('btnBatchExport');
        if (batchBtn) batchBtn.addEventListener('click', () => batchExport().catch(() => {}));
        const fullBtn = document.getElementById('btnFullTest');
        if (fullBtn) fullBtn.addEventListener('click', () => runIntegrationTest().catch(() => {}));
        if (presetSel) presetSel.addEventListener('change', () => {
            // 列表按钮/EXIF 推荐在机型页触发时，先回到风格页再应用选中的预设。
            if (deviceMode) setTab('style');
            // 先把当前预设的编辑存好，再切走（presetAt 会读新索引）
            // 取消尚未落盘的延迟写入，否则它会用新的索引把旧模板写错地方
            clearTimeout(editSaveTimer);
            saveEditsNow(currentPresetIndex, liveTemplate);
            currentPresetIndex = Number(presetSel.value) || 0;
            try { localStorage.setItem('qfs_last_preset', presetSel.value); } catch (_) { /* 忽略 */ }
            const tpl = presetAt();
            applyExif(tpl);
            syncImageExif(tpl, previewSource);
            if (window.QF_BorderParams) window.QF_BorderParams.setTemplate(tpl);
            if (window.QF_TextParams) window.QF_TextParams.setTemplate(tpl);
            liveTemplate = tpl;
            syncWallActive();
            updateExifAutoVisibility();
            renderPreviewLive();
        });
        const changed = () => {
            liveTemplate = window.QF_BorderParams ? window.QF_BorderParams.current()
                : (window.QF_TextParams ? window.QF_TextParams.current() : presetAt());
            refreshAutoExifFlags(liveTemplate);
            scheduleEditSave();
            updateExifAutoVisibility();
            renderPreviewLive();
        };
        if (window.QF_BorderParams) {
            window.QF_BorderParams.onChange(changed);
            window.QF_BorderParams.setTemplate(presetAt());
        }
        if (window.QF_TextParams) {
            window.QF_TextParams.onChange(changed);
            window.QF_TextParams.setTemplate(window.QF_BorderParams ? window.QF_BorderParams.current() : presetAt());
        }
        updateExifAutoVisibility();
        // 恢复上次选的个性签名头像（引擎从 window.__qfsAvatarImg 读）
        try {
            const av = localStorage.getItem('qfs_user_avatar');
            if (av) {
                const im = new Image();
                im.onload = () => { window.__qfsAvatarImg = im; renderPreviewLive(); };
                im.src = av;
            }
        } catch (_) { /* 本地存储不可用时忽略 */ }
        cleanupSourceFiles();
        log('就绪；共 ' + list.length + ' 款预设。' + (cs ? '已连接 Photoshop。' : '本机测试模式。'));
        const selfBtn = document.getElementById('btnSelfTest');
        if (selfBtn) selfBtn.addEventListener('click', () => runSelfTest().catch(() => {}));
        const restoreBtn2 = document.getElementById('btnRestoreSrc');
        if (restoreBtn2) restoreBtn2.addEventListener('click', async () => {
            const r = String(await evalScript('qfRestoreSource()'));
            const ok = r.indexOf('OK:') === 0;
            log('恢复原图层：' + r);
            setStatus(r, ok ? 'ok' : 'err');
        });
        document.addEventListener('keydown', (e) => {
            const tag = String((e.target && e.target.tagName) || '').toLowerCase();
            const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
            // 焦点在按钮/链接/折叠标题上时，回车交给控件自己的默认行为（套用风格、选机型、展开）
            const interactive = tag === 'button' || tag === 'a' || tag === 'summary';
            if (e.key === 'Escape' && busy) { cancelRequested = true; e.preventDefault(); return; }
            if (typing) return;
            if (e.key === 'Enter' && !busy && !interactive) { e.preventDefault(); apply(); return; }
            if (e.key === '/') {
                e.preventDefault();
                // 当前在哪个页签就聚焦哪个页签的搜索框
                const target = deviceMode ? document.getElementById('deviceQuery') : presetSearch;
                if (target) target.focus();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'r') {
                e.preventDefault();
                reloadSource().catch(() => {});
            }
        });
        detectExif().catch(() => {});
        prepareSource().catch(() => {});
        // 自检会临时新建并激活「未保存的测试文档」再切回来：若和启动识别同时发生，
        // qfGetDocPath 会指到那份未保存文档，EXIF 读不到且不再重试，机型推荐就永远不出现。
        // 延后启动，且不让任一等待阻塞面板。
        if (cs && !window.qfMockHost) {
            setTimeout(() => runSelfTest().catch(() => {}), 1500);
        }
        const ver = document.getElementById('appVersion');
        if (ver) ver.textContent = 'v' + QF_VERSION;
        buildPresetWall();
        renderRecent();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    window.QF_PS_POC = {
        apply, detectExif, renderPreviewLive, evalScript, readBase64, writeBase64, tempPath, loadLayer,
        selfTest: runSelfTest,
        lastTemplate: () => lastTemplate,
        buildPresetWall, paintWall, applyDocProfile,
        ensureAllThumbs, resetCurrent, filterWall, reloadSource, invalidateSource,
        exportSettings, importSettings: loadSettingsProfile, resetAllSettings,
        buildSettingsProfile, currentOutputSettings, copyDiagnostics, batchExport,
        saveOutputSettings, migrateSettings, isNoParamStrip, getSource, getSelectionInfo,
        togglePreviewSize, saveUiState, renderRecent, updateDocBadge, runIntegrationTest,
        suggestPresetIndex, switchToPreset,
        devicePanel: () => window.QF_DevicePanel,
        applyDevice: (id, layout, opts) => window.QF_DevicePanel && window.QF_DevicePanel.applyDevice(id, layout, opts),
        setTab,
        searchPresets: (q) => filterWall(q),
        isBusy: () => busy
    };
})();
