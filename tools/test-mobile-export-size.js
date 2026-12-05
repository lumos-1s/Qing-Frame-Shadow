'use strict';
// 手机版「导出目标体积」专项：档位写入偏好 / chip 高亮 / 提示文案 /
// 真实 JPEG 二分后体积下降且质量档回写。
// 用法：node tools/run-electron.js tools/test-mobile-export-size.js
const path = require('path');
const { app, BrowserWindow } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const INDEX = path.join(__dirname, '..', 'mobile', 'www', 'index.html');
const fails = [];
const check = (ok, label, extra) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
};

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 390, height: 844, show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
        if (level === 2 || /Uncaught|is not defined|Cannot read/i.test(message)) errors.push(message);
    });
    await win.loadFile(INDEX);
    const exec = (x) => win.webContents.executeJavaScript(x, true);
    for (let i = 0; i < 100; i++) { if (await exec('!!window.QF_MOBILE_READY')) break; await new Promise((r) => setTimeout(r, 100)); }
    // 测试隔离：导出偏好存在 file:// origin，会跨 suite 残留到「我的页」等用例。
    // 跑完还原原值，避免整套测试互相污染（闭包 exportOpts 是本进程独立的，不受影响）。
    const savedExportPref = await exec("localStorage.getItem('qfm_export')");

    const r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        const openSheet = async () => {
            const ex = document.getElementById('btnExport');
            ex.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            await wait(520);
            ex.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
            await wait(220);
        };
        const closeSheet = () => document.querySelector('[data-export-close]').click();
        try {
            // 放一张有细节的图，保证 JPEG 体积随质量明显变化
            const W = 1400;
            const c = document.createElement('canvas'); c.width = W; c.height = W;
            const g = c.getContext('2d');
            // 像素级随机噪声：JPEG 高画质体积远超 500KB，才能验证二分真的压下去
            const img = g.createImageData(W, W);
            for (let i = 0; i < img.data.length; i += 4) {
                img.data[i] = (i * 37) % 256;
                img.data[i + 1] = (i * 91) % 256;
                img.data[i + 2] = (i * 173) % 256;
                img.data[i + 3] = 255;
            }
            g.putImageData(img, 0, 0);
            c.naturalWidth = W; c.naturalHeight = W; c.complete = true;
            window.qfsNative.pickImages = async () => [{ el: c, name: 'size.jpg', w: W, h: W, grade: null }];
            document.getElementById('btnPick').click();
            await wait(380);

            await openSheet();
            out.chips = Array.from(document.querySelectorAll('#optTargetKb .chip')).map(b => b.dataset.targetkb);
            const b1 = document.querySelector('[data-targetkb="500"]');
            if (b1) b1.click();
            await wait(140);
            out.active = (document.querySelector('#optTargetKb .chip.active') || {}).dataset?.targetkb;
            out.stored = JSON.parse(localStorage.getItem('qfm_export') || '{}').targetKb;
            out.hint = document.getElementById('exportHint').textContent || '';
            closeSheet();
            await wait(100);

            // 真实导出一次，抓取 deliver 的 blob 体积
            const full = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92));
            out.fullSize = full.size;
            // 短按走「存相册」链路，stub saveToAlbum 抓字节数
            let caught = 0;
            const origAlbum = window.qfsNative.saveToAlbum;
            window.qfsNative.saveToAlbum = async (data) => {
                try {
                    if (data && typeof data.arrayBuffer === 'function') caught = (await data.arrayBuffer()).byteLength;
                    else {
                        const b64 = String(data).split(',').pop() || '';
                        caught = atob(b64).length;
                    }
                } catch (_) {}
                return { ok: true, mode: 'album' };
            };
            const go = document.getElementById('btnExport');
            // 先清掉长按残留标志，再模拟一次真正的短按
            // hook toBlob 看二分是否真的发生
            const origToBlob = HTMLCanvasElement.prototype.toBlob;
            let blobCalls = [];
            HTMLCanvasElement.prototype.toBlob = function (cb, mime, q) {
                return origToBlob.call(this, (b) => { blobCalls.push([q, b && b.size]); cb(b); }, mime, q);
            };
            out.beforeClick = { exporting: window.__qfExporting ? window.__qfExporting() : null,
                targetKb: window.__qfExportOpts && window.__qfExportOpts.targetKb,
                format: window.__qfExportOpts && window.__qfExportOpts.format };
            go.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            go.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            go.click();
            for (let i = 0; i < 120 && !caught; i++) await wait(100);
            out.afterClick = { toast: (document.getElementById('toast') || {}).textContent || '',
                exporting: window.__qfExporting ? window.__qfExporting() : null };
            out.blobCalls = blobCalls;
            HTMLCanvasElement.prototype.toBlob = origToBlob;
            window.qfsNative.saveToAlbum = origAlbum;
            out.exported = caught;
            out.qualityAfter = JSON.parse(localStorage.getItem('qfm_export') || '{}').quality;
            return out;
        } catch (e) { out.err = String(e && e.stack || e); return out; }
    })()`);
    check(!r.err, '脚本无异常', r.err);
    if (r.err) { console.log(r.err); win.destroy(); app.exit(1); return; }

    check(r.chips.length === 5 && r.chips[0] === '0', '目标体积有 5 档', String(r.chips));
    check(r.active === '500' && r.stored === 500, '选 500KB 写入偏好并高亮', `active=${r.active} stored=${r.stored}`);
    check(/≤500KB/.test(r.hint), '提示显示目标体积', r.hint);
    check(r.exported > 0 && r.exported < r.fullSize, '导出体积确实小于不限档', `full=${r.fullSize} out=${r.exported}`);
    check(r.exported <= 500 * 1024 * 1.05, '导出命中 500KB 目标(≤5% 误差)', `out=${r.exported}`);
    check(r.qualityAfter < 0.92, '命中后质量档已回写', String(r.qualityAfter));

    const realErrors = errors.filter((x) => !/GL Driver Message|GPU stall|WebGL/i.test(x));
    check(realErrors.length === 0, '无脚本异常', realErrors.slice(0, 3).join(' / '));
    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    // 还原偏好，别把本用例的 500KB/0.57 画质留给后续 suite
    await exec(`(() => { const v = ${JSON.stringify(savedExportPref)};
        if (v === null) localStorage.removeItem('qfm_export'); else localStorage.setItem('qfm_export', v); })()`);
    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
