// 生成更新清单签名用的 Ed25519 密钥对。
//
// 用法：
//   node tools/update-keygen.js                 # 写到 ~/.qingframe/update-signing-key.pem
//   node tools/update-keygen.js --out <path>    # 写到指定路径
//
// 私钥只留在本机（不要提交到仓库、不要打进应用）；公钥替换到
// src/main/update-key.js 的 UPDATE_PUBLIC_KEY_PEM 并随应用分发。
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function argValue(name, fallback) {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const out = path.resolve(argValue('--out', path.join(os.homedir(), '.qingframe', 'update-signing-key.pem')));
const force = process.argv.includes('--force');
if (fs.existsSync(out) && !force) {
    console.error(`[update-keygen] 已存在：${out}（如确认覆盖请加 --force；覆盖后旧公钥签发的清单将无法被旧版本验证）`);
    process.exit(1);
}
fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).trim();
fs.writeFileSync(out, privPem, { mode: 0o600, encoding: 'utf8' });
console.log(`[update-keygen] 私钥已写入：${out}`);
console.log('[update-keygen] 请妥善备份，私钥丢失后将无法再签发可被已发布版本信任的更新清单。');
console.log('[update-keygen] 把下面这段公钥填进 src/main/update-key.js 的 UPDATE_PUBLIC_KEY_PEM：');
console.log(pubPem);
