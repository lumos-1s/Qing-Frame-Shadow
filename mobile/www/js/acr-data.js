'use strict';
/* ACR 色表 / 阴影系数：桌面端走主进程 IPC（src/main/index.js 的 load-acr-tables /
 * load-acr-shadows），手机端没有主进程，这里给 window.qingframe 补上同样的两个方法。
 *
 * 文件由 tools/sync-mobile-engine.js 从 shared/acr 复制到 www/acr：
 *   cr-tables.bin  = 'CRT4' + 3×UInt16(size/count/step) + zlib 压缩的 17³×3×763 差分表
 *   cr-shadows.bin = 原样 'CRS2' 系数表（app-acr-shadows.js 自己解）
 * 表约 1.8MB，只在调色模块 ensure() 时按需读取，不影响首页启动。 */
(function () {
    const qf = window.qingframe = window.qingframe || {};
    const cache = {};

    function fetchBuf(url) {
        if (!cache[url]) {
            cache[url] = fetch(url, { cache: 'force-cache' }).then((r) => {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.arrayBuffer();
            }).catch((e) => {
                // file:// 下 fetch 会被浏览器拦；色表有 --check 保证打包时存在，
                // 这里返回 null 让调色模块走简化公式，而不是把启动打断。
                console.warn('[acr] 读取失败', url, e && e.message);
                cache[url] = Promise.resolve(null);
                return null;
            });
        }
        return cache[url];
    }

    function inflateZlib(buf) {
        if (typeof DecompressionStream === 'undefined') {
            return Promise.reject(new Error('系统不支持 DecompressionStream'));
        }
        const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate'));
        return new Response(stream).arrayBuffer();
    }

    if (!qf.loadAcrTables) {
        qf.loadAcrTables = function loadAcrTables() {
            return fetchBuf('acr/cr-tables.bin').then((buf) => {
                if (!buf || buf.byteLength < 10) return null;
                const head = new Uint8Array(buf, 0, 4);
                if (String.fromCharCode(head[0], head[1], head[2], head[3]) !== 'CRT4') return null;
                const dv = new DataView(buf);
                const size = dv.getUint16(4, true);
                const count = dv.getUint16(6, true);
                const step = dv.getUint16(8, true);
                return inflateZlib(buf.slice(10)).then((planes) => ({
                    size, count, step, data: planes
                }));
            }).catch(() => null);
        };
    }

    if (!qf.loadAcrShadows) {
        qf.loadAcrShadows = function loadAcrShadows() {
            return fetchBuf('acr/cr-shadows.bin').then((buf) => {
                if (!buf || buf.byteLength < 34) return null;
                const head = new Uint8Array(buf, 0, 4);
                if (String.fromCharCode(head[0], head[1], head[2], head[3]) !== 'CRS2') return null;
                return buf;
            }).catch(() => null);
        };
    }
})();
