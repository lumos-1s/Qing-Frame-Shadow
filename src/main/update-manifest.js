// 自建签名更新清单：发布者用 Ed25519 私钥给清单签名，应用内置公钥验签。
//
// 为什么需要它：
//   - electron-updater 的 GitHub 检查更新固定直连 github.com（releases.atom / latest.yml），
//     国内网络或失效的系统代理会直接连不上；
//   - 如果只是把清单改走第三方镜像，镜像可同时伪造 latest.yml 与安装包，sha512 校验形同虚设；
//   - 签名清单允许清单从任意渠道（GitHub / 镜像 / 对象存储 / CDN）获取：内容被改一个字节，
//     验签即失败。通过验签后，再按清单里的 sha512 校验安装包（见 update-mirror.js）。
//
// 清单字段（signature 之外的内容按 canonicalJson 排序序列化后签名）：
//   schema      固定 1
//   version     语义化版本号，如 "0.1.37"
//   publishedAt 可选 ISO 时间
//   notes       可选更新说明
//   files       [{ name, size, sha512(base64) }]，安装包文件名（禁止路径分隔符）
//   signature   Ed25519 签名（base64，64 字节）
//
// 本模块刻意不依赖 electron，便于直接 node 单测（tools/test-update-manifest.js）。
'use strict';
const crypto = require('crypto');
const http = require('http');
const https = require('https');

const MANIFEST_SCHEMA = 1;
const MAX_MANIFEST_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 9000;
const MAX_REDIRECTS = 5;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// SHA-512 与 Ed25519 签名都是 64 字节 → base64 固定 86 字符 + "=="
const B64_64_RE = /^[A-Za-z0-9+/]{86}==$/;

function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) {
        return '[' + value.map((v) => canonicalJson(v === undefined ? null : v)).join(',') + ']';
    }
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function validateManifestShape(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, code: 'INVALID_MANIFEST', error: '清单不是 JSON 对象' };
    }
    const allowed = ['schema', 'version', 'publishedAt', 'notes', 'files', 'signature'];
    for (const k of Object.keys(raw)) {
        if (allowed.indexOf(k) < 0) return { ok: false, code: 'INVALID_MANIFEST', error: '清单包含未知字段：' + k };
    }
    if (raw.schema !== MANIFEST_SCHEMA) {
        return { ok: false, code: 'INVALID_MANIFEST', error: '清单 schema 版本不支持' };
    }
    if (typeof raw.version !== 'string' || !VERSION_RE.test(raw.version)) {
        return { ok: false, code: 'INVALID_MANIFEST', error: '清单 version 不合法' };
    }
    if (raw.publishedAt !== undefined && (typeof raw.publishedAt !== 'string' || raw.publishedAt.length > 64)) {
        return { ok: false, code: 'INVALID_MANIFEST', error: '清单 publishedAt 不合法' };
    }
    if (raw.notes !== undefined && (typeof raw.notes !== 'string' || raw.notes.length > 40000)) {
        return { ok: false, code: 'INVALID_MANIFEST', error: '清单 notes 不合法' };
    }
    if (!Array.isArray(raw.files) || raw.files.length === 0 || raw.files.length > 16) {
        return { ok: false, code: 'INVALID_MANIFEST', error: '清单 files 必须是非空数组' };
    }
    const files = [];
    for (const f of raw.files) {
        if (!f || typeof f !== 'object' || Array.isArray(f)) {
            return { ok: false, code: 'INVALID_MANIFEST', error: '清单文件条目格式错误' };
        }
        for (const k of Object.keys(f)) {
            if (['name', 'size', 'sha512'].indexOf(k) < 0) {
                return { ok: false, code: 'INVALID_MANIFEST', error: '清单文件条目包含未知字段：' + k };
            }
        }
        if (typeof f.name !== 'string' || !FILE_NAME_RE.test(f.name) || f.name.indexOf('..') >= 0) {
            return { ok: false, code: 'INVALID_MANIFEST', error: '清单文件名不合法' };
        }
        if (!Number.isSafeInteger(f.size) || f.size <= 0) {
            return { ok: false, code: 'INVALID_MANIFEST', error: '清单文件大小不合法' };
        }
        if (typeof f.sha512 !== 'string' || !B64_64_RE.test(f.sha512)) {
            return { ok: false, code: 'INVALID_MANIFEST', error: '清单文件 sha512 不合法' };
        }
        files.push({ name: f.name, size: f.size, sha512: f.sha512 });
    }
    if (typeof raw.signature !== 'string' || !B64_64_RE.test(raw.signature)) {
        return { ok: false, code: 'INVALID_MANIFEST', error: '清单缺少合法的 signature' };
    }
    const clean = { schema: raw.schema, version: raw.version };
    if (raw.publishedAt !== undefined) clean.publishedAt = raw.publishedAt;
    if (raw.notes !== undefined) clean.notes = raw.notes;
    clean.files = files;
    clean.signature = raw.signature;
    return { ok: true, manifest: clean };
}

/** 取出待签名内容（去掉 signature，按 canonicalJson 排序） */
function manifestPayload(manifest) {
    const { signature, ...unsigned } = manifest || {};
    void signature;
    return canonicalJson(unsigned);
}

/** 用 Ed25519 私钥签名（工具脚本与测试用；应用内只有公钥） */
function signManifest(manifest, privateKey) {
    const m = Object.assign({}, manifest || {}, { signature: 'A'.repeat(86) + '==' });
    const shape = validateManifestShape(m);
    if (!shape.ok) throw new Error(shape.error);
    const { signature, ...unsigned } = shape.manifest;
    void signature;
    const sig = crypto.sign(null, Buffer.from(canonicalJson(unsigned), 'utf8'), privateKey);
    return Object.assign(unsigned, { signature: sig.toString('base64') });
}

/** 验签并校验清单结构：只有通过才返回清理后的 manifest */
function verifySignedManifest(raw, publicKey) {
    const shape = validateManifestShape(raw);
    if (!shape.ok) return { ok: false, code: shape.code, error: shape.error };
    const m = shape.manifest;
    let key;
    try {
        key = publicKey && typeof publicKey === 'object' && publicKey.type === 'public'
            ? publicKey
            : crypto.createPublicKey(publicKey);
    } catch (_) {
        return { ok: false, code: 'BAD_KEY', error: '验签公钥无效' };
    }
    let good = false;
    try {
        good = crypto.verify(
            null,
            Buffer.from(manifestPayload(m), 'utf8'),
            key,
            Buffer.from(m.signature, 'base64')
        );
    } catch (_) { good = false; }
    if (!good) return { ok: false, code: 'BAD_SIGNATURE', error: '更新清单签名校验失败' };
    return { ok: true, manifest: m };
}

function parseVersion(v) {
    const s = String(v == null ? '' : v).trim().replace(/^v/i, '');
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(s);
    if (!m) return null;
    return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/** 语义化版本比较：a>b 返回 1，a<b 返回 -1，相等 0；非法版本返回 0 */
function compareVersions(a, b) {
    const A = parseVersion(a);
    const B = parseVersion(b);
    if (!A || !B) return 0;
    for (let i = 0; i < 3; i++) {
        if (A.nums[i] !== B.nums[i]) return A.nums[i] > B.nums[i] ? 1 : -1;
    }
    if (!A.pre.length && !B.pre.length) return 0;
    if (!A.pre.length) return 1;
    if (!B.pre.length) return -1;
    const n = Math.max(A.pre.length, B.pre.length);
    for (let i = 0; i < n; i++) {
        const x = A.pre[i];
        const y = B.pre[i];
        if (x === undefined) return -1;
        if (y === undefined) return 1;
        const xn = /^\d+$/.test(x);
        const yn = /^\d+$/.test(y);
        if (xn && yn) {
            const d = Number(x) - Number(y);
            if (d) return d > 0 ? 1 : -1;
        } else if (xn !== yn) {
            return xn ? -1 : 1;
        } else if (x !== y) {
            return x > y ? 1 : -1;
        }
    }
    return 0;
}

function isNewerVersion(candidate, current) {
    if (!parseVersion(candidate) || !parseVersion(current)) return false;
    return compareVersions(candidate, current) > 0;
}

/** GET 文本（跟随重定向、限制体积与单次超时） */
function httpGetText(targetUrl, opts) {
    const o = opts || {};
    const timeoutMs = Math.max(200, Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS);
    const maxBytes = Math.max(1024, Number(o.maxBytes) || MAX_MANIFEST_BYTES);
    const headers = Object.assign({
        'User-Agent': 'qingframe-updater',
        'Accept': 'application/json, text/plain, */*',
        'Cache-Control': 'no-cache'
    }, o.headers || {});
    return new Promise((resolve, reject) => {
        const go = (urlStr, left) => {
            let u;
            try { u = new URL(urlStr); } catch (_) { reject(new Error('清单地址不合法')); return; }
            const mod = u.protocol === 'https:' ? https : (u.protocol === 'http:' ? http : null);
            if (!mod) { reject(new Error('清单地址只支持 http(s)')); return; }
            const req = mod.get(u, { headers }, (res) => {
                const status = res.statusCode || 0;
                if ((status === 301 || status === 302 || status === 303 || status === 307 || status === 308) && res.headers.location) {
                    res.resume();
                    if (left <= 0) { reject(new Error('重定向次数过多')); return; }
                    let next;
                    try { next = new URL(res.headers.location, u).toString(); } catch (_) { reject(new Error('重定向地址不合法')); return; }
                    go(next, left - 1);
                    return;
                }
                if (status !== 200) {
                    res.resume();
                    reject(new Error('HTTP ' + status));
                    return;
                }
                const chunks = [];
                let size = 0;
                res.on('data', (chunk) => {
                    size += chunk.length;
                    if (size > maxBytes) {
                        req.destroy();
                        reject(new Error('清单文件过大'));
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
                res.on('error', (e) => reject(e));
            });
            req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
            req.on('error', (e) => reject(e));
        };
        go(targetUrl, MAX_REDIRECTS);
    });
}

/**
 * 从多个候选地址并发获取更新清单，任意一个来源通过验签即成功返回；
 * 验签失败的来源会被丢弃（不会中断其它来源的尝试）。
 * @param {{urls: string[], publicKeyPem: string, timeoutMs?: number, maxBytes?: number, headers?: object}} opts
 * @returns {Promise<{manifest: object, source: string, attempts: Array<object>}>}
 */
function fetchSignedManifest(opts) {
    const o = opts || {};
    const urls = [];
    for (const raw of Array.isArray(o.urls) ? o.urls : []) {
        const s = String(raw || '').trim();
        if (s && urls.indexOf(s) < 0) urls.push(s);
    }
    if (!urls.length) {
        const err = new Error('没有可用的更新清单地址');
        err.code = 'NO_SOURCES';
        return Promise.reject(err);
    }
    const timeoutMs = Math.max(200, Number(o.timeoutMs) || DEFAULT_TIMEOUT_MS);
    const maxBytes = Math.max(1024, Number(o.maxBytes) || MAX_MANIFEST_BYTES);
    return new Promise((resolve, reject) => {
        const attempts = [];
        let left = urls.length;
        let settled = false;
        const finish = () => {
            if (settled || left > 0) return;
            settled = true;
            const bad = attempts.filter((a) => a.code === 'BAD_SIGNATURE' || a.code === 'INVALID_MANIFEST');
            const err = new Error(bad.length
                ? '更新清单验签失败：来源内容被篡改或签名不匹配，已拒绝使用'
                : '无法获取更新清单：Gitee / GitHub 与镜像均不可用，请检查网络或系统代理后重试');
            err.code = bad.length ? 'BAD_SIGNATURE' : 'ALL_SOURCES_FAILED';
            err.attempts = attempts.slice();
            reject(err);
        };
        const one = (url) => {
            httpGetText(url, { timeoutMs, maxBytes, headers: o.headers }).then((text) => {
                let raw;
                try { raw = JSON.parse(text); } catch (_) {
                    attempts.push({ url, ok: false, code: 'BAD_JSON', error: '返回内容不是 JSON' });
                    left--;
                    finish();
                    return;
                }
                const v = verifySignedManifest(raw, o.publicKeyPem);
                if (v.ok) {
                    attempts.push({ url, ok: true });
                    if (!settled) {
                        settled = true;
                        resolve({ manifest: v.manifest, source: url, attempts });
                    }
                    return;
                }
                attempts.push({ url, ok: false, code: v.code, error: v.error });
                left--;
                finish();
            }).catch((e) => {
                attempts.push({ url, ok: false, code: 'NETWORK', error: (e && e.message) || '请求失败' });
                left--;
                finish();
            });
        };
        urls.forEach(one);
    });
}

module.exports = {
    MANIFEST_SCHEMA,
    canonicalJson,
    validateManifestShape,
    manifestPayload,
    signManifest,
    verifySignedManifest,
    parseVersion,
    compareVersions,
    isNewerVersion,
    fetchSignedManifest
};
