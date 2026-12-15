// 更新镜像：清单仍来自 GitHub（sha512 可信），只有**二进制下载地址**换成镜像。
//
// 为什么这样拆分是安全的：electron-updater 的 latest.yml 由 GitHub 提供，里面有每个产物的
// sha512；改走镜像只是替换下载 URL，下载完仍按 GitHub 的 sha512 校验。镜像能做的坏事只剩
// "给一个对不上的文件"，而那种情况下校验会失败、文件被丢弃。
// 反过来，如果清单也从镜像取（旧版把整个 github.com 改写到 ghproxy），镜像就能同时伪造清单和
// 二进制，校验形同虚设 —— 那是这次去掉镜像的原因。
//
// 多源下载：国内直连 GitHub 下载 100MB+ 的安装包经常只有几十 KB/s。downloadVerified 支持
// 传入多个候选地址（镜像 + 直连）：按顺序尝试，失败的源保留已落盘的 .part 供下一个源
// HTTP Range 续传；任何一个源下完，最终都按 GitHub 清单里的 sha512 校验，对不上就删掉该源
// 的产物并换下一个源。rankSources 负责在下载前并发测速，把快的源排前面。
//
// 本模块刻意不依赖 electron，便于用 node 直接单测（tools/test-update-mirror.js）。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');

const MAX_MIRROR_LEN = 2048;
const MAX_REDIRECTS = 5;
const IDLE_TIMEOUT_MS = 30000;

// 内置候选镜像（与设置页下拉的预设保持一致）。只在下载安装包时使用；清单和 sha512 永远来自
// GitHub。顺序不代表优先级——下载前会并发测速排序，失败自动换下一个，最后兜底 GitHub 直连。
const MIRROR_PRESETS = [
    'https://gh-proxy.org/{url}',
    'https://gh-proxy.com/{url}',
    'https://ghproxy.net/{url}',
    'https://ghfast.top/{url}'
];

/** 镜像地址是否指向本机（测试用；只有本机才允许 http） */
function isLoopbackHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

/**
 * 校验并规范化镜像串。
 * - 空串 → { ok: true, value: '' }（表示自动选源：内置镜像测速 + GitHub 兜底）
 * - 必须是 http(s)；http 只允许回环地址（避免明文传输中间人替换）
 * - 允许两处占位：{url}（整条原始地址，原样替换）、{urlEnc}（编码后的整条地址）、
 *   或纯前缀（末尾斜杠拼接原始地址）
 * @returns {{ok: boolean, value: string, error?: string}}
 */
function normalizeMirror(raw) {
    if (raw == null) return { ok: true, value: '' };
    if (typeof raw !== 'string') return { ok: false, value: '', error: '镜像地址必须是字符串' };
    const s = raw.trim();
    if (!s) return { ok: true, value: '' };
    if (s.length > MAX_MIRROR_LEN) return { ok: false, value: '', error: '镜像地址过长' };
    if (/\s/.test(s)) return { ok: false, value: '', error: '镜像地址不能包含空格' };
    const probe = s.replace('{url}', encodeURIComponent('https://github.com/x/y'));
    let u;
    try { u = new URL(probe); } catch (_) { return { ok: false, value: '', error: '镜像地址不是合法 URL' }; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, value: '', error: '镜像地址必须以 http(s):// 开头' };
    if (u.protocol === 'http:' && !isLoopbackHost(u.hostname)) return { ok: false, value: '', error: '出于安全，只有本机地址可以用 http' };
    return { ok: true, value: s };
}

/**
 * 把 GitHub 产物地址换成镜像地址。
 * 三种写法（按顺序匹配）：
 *   https://ghproxy.net/{url}     → {url} 原样替换（ghproxy 类要求原始地址，不能编码）
 *   https://x/{urlEnc}            → 编码后的整条地址（少数反代要求）
 *   https://cdn.example.com/      → 直接拼后缀（自建反代常见）
 */
function mirrorUrlFor(originalUrl, mirror) {
    const m = String(mirror || '').trim();
    if (!m) return originalUrl;
    if (m.includes('{urlEnc}')) return m.replace('{urlEnc}', encodeURIComponent(originalUrl));
    if (m.includes('{url}')) return m.replace('{url}', originalUrl);
    return m.replace(/\/+$/, '') + '/' + originalUrl;
}

function sha512Base64(file) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha512');
        const rs = fs.createReadStream(file);
        rs.on('data', (c) => hash.update(c));
        rs.on('error', reject);
        rs.on('end', () => resolve(hash.digest('base64')));
    });
}

/** 跟随重定向拿到最终响应（Node 的 http/https 不会自动跟）。headers 透传给每一跳。 */
function requestStream(url, headers, redirectsLeft) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(url); } catch (_) { reject(new Error('下载地址不合法')); return; }
        const mod = u.protocol === 'https:' ? https : (u.protocol === 'http:' ? http : null);
        if (!mod) { reject(new Error('只支持 http(s) 下载')); return; }
        const h = Object.assign({ 'User-Agent': 'qingframe-updater' }, headers || {});
        const req = mod.get(u, { headers: h }, (res) => {
            const status = res.statusCode || 0;
            if (status >= 300 && status < 400 && res.headers.location) {
                res.resume();
                if (redirectsLeft <= 0) { reject(new Error('重定向次数过多')); return; }
                requestStream(new URL(res.headers.location, u).toString(), headers, redirectsLeft - 1).then(resolve, reject);
                return;
            }
            resolve({ req, res, url: u.toString() });
        });
        req.setTimeout(IDLE_TIMEOUT_MS, () => { req.destroy(new Error('下载超时（' + Math.round(IDLE_TIMEOUT_MS / 1000) + 's 无数据）')); });
        req.on('error', reject);
    });
}

function statSize(file) {
    try { return fs.statSync(file).size; } catch (_) { return -1; }
}

/**
 * 探测单个源的可用性与速度（Range 取前 bytes 字节）。
 * 任何失败（DNS/超时/非 2xx/空响应）都折成 ok:false，不抛异常。
 */
function probeSource(url, bytes, timeoutMs) {
    return new Promise((resolve) => {
        const startedAt = Date.now();
        let done = false;
        let req = null;
        let got = 0;
        const finish = (ok, error) => {
            if (done) return;
            done = true;
            try { if (req) req.destroy(); } catch (_) { /* ignore */ }
            resolve({ url, ok, ms: Math.max(1, Date.now() - startedAt), bytes: got, error: error || '' });
        };
        const go = (target, left) => {
            let u;
            try { u = new URL(target); } catch (_) { finish(false, '下载地址不合法'); return; }
            const mod = u.protocol === 'https:' ? https : (u.protocol === 'http:' ? http : null);
            if (!mod) { finish(false, '只支持 http(s)'); return; }
            req = mod.get(u, { headers: { 'User-Agent': 'qingframe-updater', Range: 'bytes=0-' + (bytes - 1) } }, (res) => {
                const status = res.statusCode || 0;
                if (status >= 300 && status < 400 && res.headers.location && left > 0) {
                    res.resume();
                    go(new URL(res.headers.location, target).toString(), left - 1);
                    return;
                }
                if (status < 200 || status >= 300) {
                    res.resume();
                    finish(false, 'HTTP ' + status);
                    return;
                }
                res.on('data', (chunk) => {
                    got += chunk.length;
                    if (got >= bytes) finish(true);
                });
                res.on('end', () => finish(got > 0, got > 0 ? '' : '空响应'));
                res.on('error', (e) => finish(false, e && e.message));
            });
            req.setTimeout(timeoutMs, () => finish(false, '测速超时'));
            req.on('error', (e) => finish(false, e && e.message));
        };
        go(url, MAX_REDIRECTS);
    });
}

/**
 * 把候选下载地址按实测速度排序：可用的按速度从快到慢，失败的按原顺序排在最后兜底。
 * @param {string} originalUrl   GitHub 原始产物地址
 * @param {string[]} [mirrorTemplates] 镜像模板串（可含用户自选）
 * @param {{bytes?:number, timeoutMs?:number}} [opts]
 * @returns {Promise<string[]>}
 */
async function rankSources(originalUrl, mirrorTemplates, opts) {
    const o = opts || {};
    const bytes = Math.max(1024, Number(o.bytes) || 32768);
    const timeoutMs = Math.max(200, Number(o.timeoutMs) || 5000);
    const list = [];
    const seen = new Set();
    const push = (u) => { if (u && !seen.has(u)) { seen.add(u); list.push(u); } };
    for (const m of (mirrorTemplates || [])) push(mirrorUrlFor(originalUrl, m));
    push(originalUrl);
    if (list.length <= 1) return list;
    const results = await Promise.all(list.map((u) => probeSource(u, bytes, timeoutMs)));
    const ranked = results.slice().sort((a, b) => {
        if (a.ok !== b.ok) return a.ok ? -1 : 1;
        if (!a.ok) {
            // 都失败/超时时：GitHub 直连优先于失效镜像——直连可能只是慢但能下，
            // 而失效镜像会白等一个 30s 空闲超时。
            const ad = a.url === originalUrl, bd = b.url === originalUrl;
            if (ad !== bd) return ad ? -1 : 1;
            return 0; // 其余保持原顺序（V8 稳定排序）
        }
        return (b.bytes / b.ms) - (a.bytes / a.ms);
    });
    return ranked.map((r) => r.url);
}

/**
 * 从一个源把数据追加/写入 .part。支持断点续传：
 *   - .part 已有内容 → 带 Range 请求；206 追加、200（源不支持 Range）从头覆盖
 *   - 网络中断时保留 .part，下一个源可以接着下
 * 返回最终 .part 大小；完整的校验在 downloadVerified 里统一做。
 */
async function fetchToPart(source, part, totalWanted, onProgress, startedAt, baseBytes) {
    let have = statSize(part);
    if (have < 0) have = 0;
    if (totalWanted > 0 && have >= totalWanted) return have; // 可能已经下完，交给校验

    const headers = { 'User-Agent': 'qingframe-updater' };
    if (have > 0) headers.Range = 'bytes=' + have + '-';
    const { res } = await requestStream(source, headers, MAX_REDIRECTS);
    let status = res.statusCode || 0;
    let declaredTotal = totalWanted > 0 ? totalWanted : 0;
    let append = have > 0;

    if (status === 416) {
        res.resume();
        if (totalWanted > 0 && have >= totalWanted) return have;
        try { fs.unlinkSync(part); } catch (_) { /* ignore */ }
        throw new Error('下载源不支持断点续传（HTTP 416）');
    }
    if (status === 206) {
        const cr = String(res.headers['content-range'] || '');
        const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
        if (!m || Number(m[1]) !== have) {
            res.resume();
            try { fs.unlinkSync(part); } catch (_) { /* ignore */ }
            throw new Error('断点位置不匹配，已重置');
        }
        if (!declaredTotal && m[3] !== '*') declaredTotal = Number(m[3]);
    } else if (status === 200) {
        // 源忽略了 Range：只能从头覆盖写
        if (have > 0) { have = 0; append = false; }
        if (!declaredTotal) declaredTotal = Number(res.headers['content-length']) || 0;
    } else {
        res.resume();
        throw new Error('下载失败（HTTP ' + status + '）');
    }

    const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
    let transferred = have;
    let lastTick = 0;
    const report = (final) => {
        if (typeof onProgress !== 'function') return;
        const secs = Math.max(0.05, (Date.now() - startedAt) / 1000);
        const moved = Math.max(0, transferred - baseBytes);
        onProgress({
            transferred,
            total: declaredTotal || transferred,
            percent: declaredTotal ? Math.min(100, (transferred / declaredTotal) * 100) : (final ? 100 : 0),
            bytesPerSecond: moved / secs,
            resumedFrom: baseBytes
        });
    };

    await new Promise((resolve, reject) => {
        let settled = false;
        const fail = (e) => {
            if (settled) return;
            settled = true;
            try { res.destroy(); } catch (_) { /* ignore */ }
            const err = e instanceof Error ? e : new Error(String(e || '下载中断'));
            // 先把已收到的字节落盘再 reject：下一个源靠 .part 做 Range 续传
            const done = () => reject(err);
            try {
                if (out.writableEnded || out.destroyed) { done(); return; }
                out.once('close', done);
                out.once('error', done);
                out.end();
            } catch (_) { done(); }
        };
        res.on('data', (chunk) => {
            transferred += chunk.length;
            const now = Date.now();
            if (now - lastTick > 250) { lastTick = now; report(false); }
        });
        res.on('error', fail);
        res.on('close', () => { if (!res.complete) fail(new Error('连接中断')); });
        out.on('error', fail);
        out.on('finish', () => { if (settled) return; settled = true; resolve(); });
        res.pipe(out);
    });

    report(true);
    return transferred;
}

/**
 * 下载到 dest（先写 .part，全部下完后统一校验 sha512，通过再 rename）。
 * @param {object} opts
 * @param {string} [opts.url]      单个下载地址（兼容旧调用）
 * @param {string[]} [opts.urls]   多个候选下载地址（多源/回退；与 url 二选一）
 * @param {string} opts.sha512     GitHub 清单里的 sha512（base64）
 * @param {string} opts.dest       落盘路径
 * @param {number} [opts.total]    期望大小（用于进度百分比与完整性）
 * @param {(p:{transferred:number,total:number,percent:number,bytesPerSecond:number})=>void} [opts.onProgress]
 * @param {number} [opts.bytes]    测速字节数（仅传 urls 数组且未排序时不用，排序用 rankSources）
 * @returns {Promise<{file:string, bytes:number, source:string}>}
 */
async function downloadVerified(opts) {
    const o = opts || {};
    const { sha512, dest, total } = o;
    const sourceList = [];
    const raw = Array.isArray(o.urls) && o.urls.length ? o.urls : [o.url];
    for (const s of raw) { if (s && sourceList.indexOf(s) < 0) sourceList.push(String(s)); }
    if (!sourceList.length) throw new Error('缺少下载地址');
    if (!sha512) throw new Error('缺少校验值（清单不完整）');
    if (!dest) throw new Error('缺少落盘路径');

    const part = dest + '.part';
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });

    // 之前已下好且校验通过：直接复用
    if (fs.existsSync(dest)) {
        try {
            if (await sha512Base64(dest) === String(sha512)) {
                const sz = fs.statSync(dest).size;
                return { file: dest, bytes: sz, source: 'cache' };
            }
        } catch (_) { /* 读不了就重下 */ }
        try { await fs.promises.unlink(dest); } catch (_) { /* ignore */ }
    }

    const startedAt = Date.now();
    const totalBytes = Number(total) || 0;
    let lastErr = null;
    // 两轮：第一轮按顺序试所有源（网络错误保留 .part 给下个源续传）；若全部失败且 .part 已下了一半，
    // 第二轮再给这些源一次机会把剩下的补完。
    for (let round = 0; round < 2; round++) {
        for (const source of sourceList) {
            try {
                const baseBefore = Math.max(0, statSize(part));
                await fetchToPart(source, part, totalBytes, o.onProgress, startedAt, baseBefore);
                const got = statSize(part);
                if (totalBytes && got !== totalBytes) {
                    throw new Error('下载不完整（已下 ' + got + ' / ' + totalBytes + ' 字节）');
                }
                const hash = await sha512Base64(part);
                if (hash !== String(sha512)) {
                    try { await fs.promises.unlink(part); } catch (_) { /* ignore */ }
                    throw new Error('校验失败：文件与 GitHub 清单不符（镜像可能被替换），已丢弃');
                }
                await fs.promises.rename(part, dest);
                if (typeof o.onProgress === 'function') {
                    const secs = Math.max(0.05, (Date.now() - startedAt) / 1000);
                    o.onProgress({ transferred: got, total: got, percent: 100, bytesPerSecond: got / secs });
                }
                return { file: dest, bytes: got, source };
            } catch (e) {
                lastErr = e;
            }
        }
    }
    throw lastErr || new Error('下载失败');
}

/** GitHub Releases 里某个产物的原始地址 */
function releaseAssetUrl({ owner, repo, version, file }) {
    const tag = String(version || '').startsWith('v') ? version : 'v' + version;
    return 'https://github.com/' + owner + '/' + repo + '/releases/download/' + tag + '/' + encodeURIComponent(file);
}

module.exports = { normalizeMirror, mirrorUrlFor, downloadVerified, releaseAssetUrl, sha512Base64, rankSources, probeSource, MIRROR_PRESETS };
