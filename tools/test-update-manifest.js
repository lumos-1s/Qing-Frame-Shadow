// 签名更新清单单测（纯 node，不开窗口）：
//   node tools/test-update-manifest.js
//
// 重点：签名/验签、篡改任意字段必须拒绝、非法清单结构拒绝、多源并发取清单时
// 任一来源验签通过即可用、坏来源被忽略、全部失败/全部验签失败的错误码正确。
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const {
    canonicalJson, validateManifestShape, signManifest, verifySignedManifest,
    compareVersions, isNewerVersion, fetchSignedManifest, MANIFEST_SCHEMA
} = require('../src/main/update-manifest');
const { UPDATE_PUBLIC_KEY_PEM } = require('../src/main/update-key');

const fails = [];
let total = 0;
function check(ok, label, detail) {
    total++;
    console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label}`);
    if (!ok && detail) console.log(`       ${detail}`);
    if (!ok) fails.push(label);
}

const { publicKey: TEST_PUB, privateKey: TEST_PRIV } = crypto.generateKeyPairSync('ed25519');
const GOOD_SHA = crypto.createHash('sha512').update('installer-bytes').digest('base64');
const GOOD_SIG_PLACEHOLDER = 'A'.repeat(86) + '==';
void GOOD_SIG_PLACEHOLDER;

function baseManifest(over) {
    return Object.assign({
        schema: MANIFEST_SCHEMA,
        version: '0.1.37',
        publishedAt: '2026-12-20T00:00:00.000Z',
        notes: '- 签名更新清单',
        files: [{ name: 'Qingframe-Setup-0.1.37-x64.exe', size: 12345678, sha512: GOOD_SHA }]
    }, over || {});
}
const signed = signManifest(baseManifest(), TEST_PRIV);

(async () => {
    console.log('签名更新清单（canonical / 签名验签 / 结构校验 / 多源获取）');
    console.log('─'.repeat(84));

    // 1) canonicalJson
    check(canonicalJson({ b: 1, a: { d: 2, c: [3, 1] } }) === '{"a":{"c":[3,1],"d":2},"b":1}', 'canonicalJson 按 key 排序、保持数组顺序');
    check(canonicalJson({ a: 1, b: undefined }) === '{"a":1}', 'canonicalJson 忽略 undefined 字段');

    // 2) 签名 / 验签
    const v1 = verifySignedManifest(JSON.parse(JSON.stringify(signed)), TEST_PUB);
    check(v1.ok && v1.manifest.version === '0.1.37', '签出的清单可通过验签', v1.error);
    check(validateManifestShape(signed).ok, '合法清单能通过结构校验');
    check(signManifest(baseManifest({ notes: 'A' }), TEST_PRIV).signature !== signManifest(baseManifest({ notes: 'B' }), TEST_PRIV).signature,
        '内容不同则签名不同');

    // 3) 篡改任意字段都拒绝
    const tampers = [
        ['version', (m) => { m.version = '0.1.38'; }],
        ['notes', (m) => { m.notes = '- 被改了'; }],
        ['files.sha512', (m) => { m.files[0].sha512 = crypto.createHash('sha512').update('evil').digest('base64'); }],
        ['files.size', (m) => { m.files[0].size += 1; }],
        ['files.name', (m) => { m.files[0].name = 'Evil-Setup-0.1.37-x64.exe'; }],
        ['publishedAt', (m) => { m.publishedAt = '2026-12-21T00:00:00.000Z'; }],
        ['signature', (m) => { m.signature = 'A'.repeat(86) + '=='; }]
    ];
    for (const [field, mutate] of tampers) {
        const m = JSON.parse(JSON.stringify(signed));
        mutate(m);
        const r = verifySignedManifest(m, TEST_PUB);
        check(!r.ok && r.code === 'BAD_SIGNATURE', `篡改 ${field} 被验签拒绝`, JSON.stringify(r));
    }
    {
        const another = crypto.generateKeyPairSync('ed25519');
        const r = verifySignedManifest(signed, another.publicKey);
        check(!r.ok && r.code === 'BAD_SIGNATURE', '其它公钥无法验证本签名');
    }

    // 4) 非法清单结构
    const bads = [
        ['schema 不支持', Object.assign({}, signed, { schema: 2 }), 'INVALID_MANIFEST'],
        ['version 非语义化', Object.assign({}, signed, { version: '../0.1.37' }), 'INVALID_MANIFEST'],
        ['files 为空', Object.assign({}, signed, { files: [] }), 'INVALID_MANIFEST'],
        ['文件名带路径', Object.assign({}, signed, { files: [{ name: '../evil.exe', size: 1, sha512: GOOD_SHA }] }), 'INVALID_MANIFEST'],
        ['sha512 非法', Object.assign({}, signed, { files: [{ name: 'a.exe', size: 1, sha512: 'abc' }] }), 'INVALID_MANIFEST'],
        ['文件大小为 0', Object.assign({}, signed, { files: [{ name: 'a.exe', size: 0, sha512: GOOD_SHA }] }), 'INVALID_MANIFEST'],
        ['未知顶层字段', Object.assign({}, signed, { url: 'https://evil.example/x.exe' }), 'INVALID_MANIFEST'],
        ['缺少 signature', (() => { const x = Object.assign({}, signed); delete x.signature; return x; })(), 'INVALID_MANIFEST']
    ];
    for (const [label, m, code] of bads) {
        const r = verifySignedManifest(m, TEST_PUB);
        check(!r.ok && r.code === code, `${label} → ${code}`, JSON.stringify(r));
    }
    check(!verifySignedManifest(signed, 'not-a-key').ok, '非法公钥被拒绝');

    // 5) 版本比较
    check(compareVersions('0.1.37', '0.1.36') === 1, '0.1.37 > 0.1.36');
    check(compareVersions('0.2.0', '0.1.99') === 1, '0.2.0 > 0.1.99');
    check(compareVersions('0.1.37', '0.1.37') === 0, '同版本相等');
    check(compareVersions('0.1.37-beta.1', '0.1.37') === -1, '预发布 < 正式版');
    check(isNewerVersion('v0.1.37', '0.1.36') === true, 'isNewerVersion 容忍 v 前缀');
    check(isNewerVersion('0.1.36', '0.1.36') === false, '同版本不算更新');
    check(isNewerVersion('not-a-version', '0.1.36') === false, '非法版本不算更新');

    // 6) 多源并获取清单（本地 HTTP 服务）
    const goodText = JSON.stringify(signed);
    const tampered = JSON.parse(JSON.stringify(signed));
    tampered.version = '9.9.9';
    const tamperedText = JSON.stringify(tampered);
    const server = http.createServer((req, res) => {
        if (req.url === '/good') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(goodText); return; }
        if (req.url === '/tampered') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(tamperedText); return; }
        if (req.url === '/redirect') { res.writeHead(302, { Location: '/good' }); res.end(); return; }
        if (req.url === '/badjson') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>upstream error</html>'); return; }
        res.writeHead(404); res.end('missing');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
        const r1 = await fetchSignedManifest({ urls: [base + '/good'], publicKeyPem: TEST_PUB, timeoutMs: 1000 });
        check(r1.manifest.version === '0.1.37' && r1.source === base + '/good', '单源获取成功并返回来源');
        const r2 = await fetchSignedManifest({ urls: [base + '/redirect'], publicKeyPem: TEST_PUB, timeoutMs: 1000 });
        check(r2.manifest.version === '0.1.37', '跟随重定向获取成功');
        const r3 = await fetchSignedManifest({ urls: [base + '/tampered', base + '/good', base + '/404'], publicKeyPem: TEST_PUB, timeoutMs: 1000 });
        check(r3.manifest.version === '0.1.37' && r3.source === base + '/good', '坏来源（验签失败/404）不妨碍其它来源成功');
        let e4 = null;
        try { await fetchSignedManifest({ urls: [base + '/tampered', base + '/404'], publicKeyPem: TEST_PUB, timeoutMs: 1000 }); } catch (e) { e4 = e; }
        check(e4 && e4.code === 'BAD_SIGNATURE', '有来源返回坏签名且无可用来源 → BAD_SIGNATURE', e4 && e4.code);
        let e5 = null;
        try { await fetchSignedManifest({ urls: [base + '/404', base + '/badjson'], publicKeyPem: TEST_PUB, timeoutMs: 1000 }); } catch (e) { e5 = e; }
        check(e5 && e5.code === 'ALL_SOURCES_FAILED', '全部网络/非 JSON 失败 → ALL_SOURCES_FAILED', e5 && e5.code);
        let e6 = null;
        try { await fetchSignedManifest({ urls: [base + '/good'], publicKeyPem: UPDATE_PUBLIC_KEY_PEM, timeoutMs: 1000 }); } catch (e) { e6 = e; }
        check(e6 && e6.code === 'BAD_SIGNATURE', '测试私钥签出的清单不能通过内置公钥验签');
    } finally {
        server.close();
    }

    // 7) 内置公钥可用性；dist 里若已有签名清单则顺手验一遍
    let pubOk = false;
    try { pubOk = crypto.createPublicKey(UPDATE_PUBLIC_KEY_PEM).asymmetricKeyType === 'ed25519'; } catch (_) { pubOk = false; }
    check(pubOk, '应用内置公钥是合法的 Ed25519 公钥');
    const realManifest = path.join(__dirname, '..', 'dist', 'update-manifest.json');
    if (fs.existsSync(realManifest)) {
        let real = null;
        try { real = JSON.parse(fs.readFileSync(realManifest, 'utf8')); } catch (_) { real = null; }
        const rv = real ? verifySignedManifest(real, UPDATE_PUBLIC_KEY_PEM) : { ok: false, error: 'JSON 解析失败' };
        check(rv.ok, 'dist/update-manifest.json 可通过内置公钥验签', rv.error);
    } else {
        console.log('  SKIP dist/update-manifest.json 尚未生成（发版前用 tools/sign-update-manifest.js 生成）');
    }

    console.log('─'.repeat(84));
    console.log(fails.length ? `FAILED ${fails.length}/${total}` : `全部通过（${total} 项）`);
    process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
