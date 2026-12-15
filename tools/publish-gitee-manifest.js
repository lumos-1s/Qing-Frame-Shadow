// 把已签名的 update-manifest.json 上传到 Gitee 公开仓库（国内检查更新源）。
//
// 用法（发版生成 dist/update-manifest.json 后执行）：
//   npm run gitee:manifest                    # 优先用 GITEE_TOKEN 走 API；没设令牌则用本机 git 凭据推送
//   $env:GITEE_TOKEN = "你的 Gitee 私人令牌"   # 令牌需勾选 projects 权限（可选）
//   node tools/publish-gitee-manifest.js --dry-run      # 只校验并打印目标地址，不上传
//
// 默认目标：
//   仓库 li-jiajun__6/qingframe-update，分支 master，路径 update-manifest.json
//   应用读取地址 https://gitee.com/li-jiajun__6/qingframe-update/raw/master/update-manifest.json
//
// 上传前会用应用内置公钥验签，并核对清单版本与 package.json 一致，避免把坏清单或旧清单
// 传到国内更新源（传入 --allow-version-mismatch 可跳过版本核对，仅用于初始化/排障）。
'use strict';
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { verifySignedManifest } = require('../src/main/update-manifest');
const { UPDATE_PUBLIC_KEY_PEM } = require('../src/main/update-key');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OWNER = 'li-jiajun__6';
const DEFAULT_REPO = 'qingframe-update';
const DEFAULT_BRANCH = 'master';
const DEFAULT_PATH = 'update-manifest.json';
const API_ORIGIN = 'https://gitee.com';

function fail(msg) {
    console.error(`[gitee-manifest] ${msg}`);
    process.exit(1);
}
function argValue(name, fallback) {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
function hasFlag(name) {
    return process.argv.includes(name);
}

function apiRequest(method, urlStr, form, timeoutMs) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(urlStr); } catch (_) { reject(new Error('地址不合法')); return; }
        const body = form ? new URLSearchParams(form).toString() : '';
        const headers = {
            'User-Agent': 'qingframe-release',
            'Accept': 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(body)
        };
        const req = https.request({
            hostname: u.hostname,
            port: u.port || 443,
            path: u.pathname + u.search,
            method,
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch (_) { /* 非 JSON */ }
                const status = res.statusCode || 0;
                if (status >= 200 && status < 300) { resolve(json || {}); return; }
                const detail = (json && (json.message || json.error)) || text.slice(0, 200) || ('HTTP ' + status);
                const err = new Error(`Gitee API ${status}: ${detail}`);
                err.status = status;
                err.json = json;
                reject(err);
            });
        });
        req.setTimeout(timeoutMs || 20000, () => req.destroy(new Error('Gitee API 请求超时')));
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

function runGit(cwd, args, timeoutMs) {
    const r = spawnSync('git', args, {
        cwd,
        encoding: 'utf8',
        timeout: timeoutMs || 90000,
        windowsHide: true
    });
    if (r.error) return { ok: false, error: r.error.message };
    return { ok: r.status === 0, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/** 无令牌时通过 git 推送公开仓库里的清单（复用本机 Gitee 凭据），返回是否成功 */
function publishViaGit(opts) {
    const remote = `https://gitee.com/${opts.owner}/${opts.repo}.git`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-gitee-manifest-'));
    try {
        const cloned = runGit(tmp, ['-c', 'core.autocrlf=false', 'clone', '--depth', '1', '--branch', opts.branch, remote, 'repo']);
        let repoDir = path.join(tmp, 'repo');
        if (!cloned.ok) {
            // 可能是空仓库（默认分支尚未创建）：本地初始化后再 push 创建分支
            repoDir = path.join(tmp, 'repo');
            fs.mkdirSync(repoDir, { recursive: true });
            const init = runGit(repoDir, ['init', '-q', '-b', opts.branch]);
            if (!init.ok) { console.error('[gitee-manifest] git init 失败：' + init.error + (init.stderr || '')); return false; }
            runGit(repoDir, ['remote', 'add', 'origin', remote]);
        }
        const target = path.join(repoDir, opts.filePath);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        let same = false;
        try { same = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n') === opts.content.replace(/\r\n/g, '\n'); } catch (_) { /* 文件不存在 */ }
        if (same) {
            console.log('[gitee-manifest] Gitee 上清单内容已一致，无需更新');
            return true;
        }
        fs.writeFileSync(target, opts.content, 'utf8');
        const add = runGit(repoDir, ['-c', 'core.autocrlf=false', 'add', '--', opts.filePath]);
        if (!add.ok) { console.error('[gitee-manifest] git add 失败：' + add.error + (add.stderr || '')); return false; }
        const commit = runGit(repoDir, [
            '-c', 'user.name=QingFrame Release', '-c', 'user.email=release@qingframe.local',
            'commit', '-q', '-m', `chore: 更新签名更新清单 v${opts.version || ''}`.trim()
        ]);
        if (!commit.ok) {
            // 没有改动（例如内容只在行尾/空白上不同）→ 视为已一致
            if (/nothing to commit|working tree clean/i.test(commit.stdout + commit.stderr)) {
                console.log('[gitee-manifest] Gitee 上清单内容已一致，无需更新');
                return true;
            }
            console.error('[gitee-manifest] git commit 失败：' + commit.error + (commit.stderr || ''));
            return false;
        }
        const push = runGit(repoDir, ['push', 'origin', `HEAD:${opts.branch}`], 120000);
        if (!push.ok) {
            console.error('[gitee-manifest] git push 失败：' + (push.error || '') + (push.stderr || push.stdout || ''));
            console.error('[gitee-manifest] 可改用 GITEE_TOKEN 方式（Gitee → 设置 → 私人令牌，勾选 projects），或在仓库页面手动上传');
            return false;
        }
        console.log(`[gitee-manifest] 已通过 git 更新 Gitee 清单 v${opts.version || ''}`);
        return true;
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
}

async function main() {
    const manifestPath = path.resolve(argValue('--file', path.join(ROOT, 'dist', 'update-manifest.json')));
    if (!fs.existsSync(manifestPath)) fail(`找不到签名清单：${manifestPath}（先运行 npm run update:manifest）`);
    let manifest;
    try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (e) {
        fail(`签名清单不是合法 JSON：${e.message}`);
    }
    const verified = verifySignedManifest(manifest, UPDATE_PUBLIC_KEY_PEM);
    if (!verified.ok) fail(`清单验签失败（${verified.error}），拒绝上传`);

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    if (String(verified.manifest.version) !== String(pkg.version) && !hasFlag('--allow-version-mismatch')) {
        fail(`清单版本 ${verified.manifest.version} 与 package.json 版本 ${pkg.version} 不一致；` +
            '请先按目标版本重新生成清单，或加 --allow-version-mismatch 仅用于初始化/排障');
    }

    const owner = String(argValue('--owner', DEFAULT_OWNER) || '').trim();
    const repo = String(argValue('--repo', DEFAULT_REPO) || '').trim();
    const branch = String(argValue('--branch', DEFAULT_BRANCH) || '').trim();
    const filePath = String(argValue('--path', DEFAULT_PATH) || '').trim().replace(/^\/+/, '');
    const rawUrl = `https://gitee.com/${owner}/${repo}/raw/${branch}/${filePath.split('/').map(encodeURIComponent).join('/')}`;
    const content = fs.readFileSync(manifestPath, 'utf8');
    const contentB64 = Buffer.from(content, 'utf8').toString('base64');
    const version = String(verified.manifest.version);
    const files = verified.manifest.files || [];

    console.log(`[gitee-manifest] 清单已验签：v${version}，${files.length} 个文件`);
    console.log(`[gitee-manifest] 目标：${owner}/${repo}@${branch}:${filePath}`);
    console.log(`[gitee-manifest] 应用读取地址：${rawUrl}`);

    if (hasFlag('--dry-run')) {
        console.log('[gitee-manifest] --dry-run：仅校验，未上传');
        return;
    }

    const token = String(argValue('--token', process.env.GITEE_TOKEN || '') || '').trim();
    if (!token) {
        // 没配令牌时退回用本机 git 凭据（Gitee 网页登录/凭据管理器已保存的账号）克隆-提交-推送
        console.log('[gitee-manifest] 未设置 GITEE_TOKEN，改用 git 凭据推送…');
        const ok = publishViaGit({ owner, repo, branch, filePath, content, version });
        if (!ok) process.exit(1);
        console.log(`[gitee-manifest] 完成；稍等缓存刷新后生效：${rawUrl}`);
        return;
    }

    const apiPath = `/api/v5/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/` +
        filePath.split('/').map(encodeURIComponent).join('/');
    const apiBase = API_ORIGIN + apiPath;
    const message = `chore: 更新签名更新清单 v${version}`;

    let existing = null;
    try {
        existing = await apiRequest(
            'GET',
            apiBase + '?ref=' + encodeURIComponent(branch) + '&access_token=' + encodeURIComponent(token),
            null
        );
    } catch (e) {
        if (e.status && e.status !== 404) fail(e.message);
        // 404：仓库为空或文件尚不存在 → 走新建
    }
    const existingSha = existing && typeof existing === 'object' && existing.sha ? String(existing.sha) : '';
    const existingContent = existing && typeof existing.content === 'string'
        ? Buffer.from(existing.content.replace(/\s+/g, ''), 'base64').toString('utf8')
        : '';
    if (existingSha && existingContent === content) {
        console.log('[gitee-manifest] Gitee 上清单内容已一致，无需更新');
        return;
    }

    const form = {
        access_token: token,
        content: contentB64,
        message,
        branch
    };
    if (existingSha) {
        form.sha = existingSha;
        await apiRequest('PUT', apiBase, form);
        console.log(`[gitee-manifest] 已更新 Gitee 清单到 v${version}`);
    } else {
        await apiRequest('POST', apiBase, form);
        console.log(`[gitee-manifest] 已创建 Gitee 清单 v${version}`);
    }
    console.log(`[gitee-manifest] 完成；稍等缓存刷新后生效：${rawUrl}`);
}

main().catch((e) => fail((e && e.message) || String(e)));
