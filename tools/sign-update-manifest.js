// 为已构建好的安装包生成并签名 update-manifest.json（自建签名更新清单）。
//
// 用法（打包完 dist/ 之后执行）：
//   node tools/sign-update-manifest.js --notes "本次更新说明"
//   node tools/sign-update-manifest.js --notes-file notes.txt --key <私钥路径>
//
// 默认值：
//   --version     package.json 的 version（必须与 dist/latest.yml 的 version 一致）
//   --dir         dist
//   --key         $QINGFRAME_UPDATE_KEY 或 ~/.qingframe/update-signing-key.pem
//   --out         dist/update-manifest.json
//
// 脚本会先核对 dist/latest.yml 里的 size/sha512 与磁盘文件一致，再用 Ed25519 私钥签名，
// 最后用应用内置公钥自检一遍——私钥与内置公钥对不上会直接失败，避免签出没人能验证的清单。
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const { signManifest, verifySignedManifest, MANIFEST_SCHEMA } = require('../src/main/update-manifest');
const { UPDATE_PUBLIC_KEY_PEM } = require('../src/main/update-key');

const ROOT = path.resolve(__dirname, '..');

function fail(msg) {
    console.error(`[sign-update-manifest] ${msg}`);
    process.exit(1);
}
function argValue(name, fallback) {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
function hasFlag(name) {
    return process.argv.includes(name);
}
function sha512Of(file) {
    return crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
}

function main() {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const version = String(argValue('--version', pkg.version) || '').trim();
    if (/^v/i.test(version)) fail('--version 不要带 v 前缀（应为 0.1.37 这种）');
    const distDir = path.resolve(argValue('--dir', path.join(ROOT, 'dist')));
    const latestPath = path.join(distDir, 'latest.yml');
    if (!fs.existsSync(latestPath)) fail(`缺少 ${path.relative(ROOT, latestPath)}，请先 electron-builder 构建`);
    const doc = yaml.load(fs.readFileSync(latestPath, 'utf8'));
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) fail('latest.yml 内容不合法');
    if (String(doc.version) !== version) fail(`latest.yml 版本 ${doc.version} 与目标版本 ${version} 不一致`);

    const installerArg = argValue('--installer', '');
    const entries = Array.isArray(doc.files) ? doc.files : [];
    const files = [];
    const wanted = installerArg ? entries.filter((e) => e && (path.basename(String(e.url || e.path || '')) === path.basename(installerArg))) : entries;
    if (!wanted.length) fail(installerArg ? `latest.yml 里找不到安装包 ${installerArg}` : 'latest.yml 没有声明任何安装包');
    for (const entry of wanted) {
        const name = path.basename(String(entry.url || entry.path || ''));
        if (!name) fail('latest.yml 条目缺少文件名');
        const full = path.join(distDir, name);
        if (!fs.existsSync(full)) fail(`缺少安装包：${path.relative(ROOT, full)}`);
        const actualSize = fs.statSync(full).size;
        const actualSha = sha512Of(full);
        if (Number(entry.size) && actualSize !== Number(entry.size)) {
            fail(`${name} 大小 ${actualSize} ≠ latest.yml ${entry.size}（先运行 node tools/refresh-release-metadata.js）`);
        }
        if (entry.sha512 && actualSha !== String(entry.sha512)) {
            fail(`${name} sha512 与 latest.yml 不一致（先运行 node tools/refresh-release-metadata.js）`);
        }
        files.push({ name, size: actualSize, sha512: actualSha });
    }

    let notes = argValue('--notes', undefined);
    const notesFile = argValue('--notes-file', '');
    if (notesFile) {
        const nf = path.resolve(notesFile);
        if (!fs.existsSync(nf)) fail(`找不到 notes 文件：${nf}`);
        notes = fs.readFileSync(nf, 'utf8');
    }
    if (notes === undefined) notes = '';

    const keyPath = path.resolve(argValue('--key', process.env.QINGFRAME_UPDATE_KEY || path.join(os.homedir(), '.qingframe', 'update-signing-key.pem')));
    if (!fs.existsSync(keyPath)) {
        fail(`找不到签名私钥：${keyPath}\n  可用 node tools/update-keygen.js 生成，或用 --key 指定，或设置 QINGFRAME_UPDATE_KEY`);
    }
    const privateKeyPem = fs.readFileSync(keyPath, 'utf8');

    const base = {
        schema: MANIFEST_SCHEMA,
        version,
        publishedAt: argValue('--published-at', new Date().toISOString()),
        notes,
        files
    };
    let signed;
    try {
        signed = signManifest(base, privateKeyPem);
    } catch (e) {
        fail('签名失败：' + (e && e.message));
    }
    const selfCheck = verifySignedManifest(signed, UPDATE_PUBLIC_KEY_PEM);
    if (!selfCheck.ok) {
        fail('签出的清单无法通过应用内置公钥验签（' + selfCheck.error + '），请确认私钥与 src/main/update-key.js 里的公钥配对');
    }
    if (hasFlag('--check')) {
        console.log(`[sign-update-manifest] 自检通过：v${version}，${files.length} 个文件`);
        return;
    }
    const out = path.resolve(argValue('--out', path.join(distDir, 'update-manifest.json')));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(signed, null, 2) + '\n', 'utf8');
    console.log(`[sign-update-manifest] 已写入 ${out}`);
    console.log(`  version:   v${version}`);
    console.log(`  files:     ${files.map((f) => `${f.name} (${f.size} bytes, sha512 ${f.sha512.slice(0, 12)}…)`).join(', ')}`);
    console.log('  signature: Ed25519 已签名，并通过应用内置公钥自检');
}

main();
