'use strict';
// 把「预设 + 图层渲染器」同步到 Photoshop 插件端。
// 插件是 CEP 面板，不能像手机端那样逐文件 fetch，所以预设打包成一个 JS 字面量；
// 这里与 tools/sync-mobile-engine.js 用同一份 shared/presets 真源，保证三端预设一致。
//
// 用法：
//   node tools/sync-plugin-presets.js          同步（覆盖）
//   node tools/sync-plugin-presets.js --check  只校验，有差异退出 1（CI 用）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PRESET_DIR = path.join(ROOT, 'shared', 'presets');
const BUNDLE = path.join(ROOT, 'ps-plugin', 'js', 'presets-bundle.js');
const AI_SRC = path.join(ROOT, 'src', 'renderer', 'js', 'app-ai-layers.js');
const AI_DST = path.join(ROOT, 'ps-plugin', 'js', 'app-ai-layers.js');
const INDEX = path.join(ROOT, 'ps-plugin', 'index.html');
const CHECK = process.argv.includes('--check');

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
let bad = 0;

function report(msg) {
    if (CHECK) { console.error('[sync-plugin-presets] ' + msg); bad++; }
    else console.log('[sync-plugin-presets] ' + msg);
}

// 预设清单 → 单个 JS 字面量。_fileName 是插件侧回查与记住参数用的稳定键。
function buildBundle() {
    const names = fs.readdirSync(PRESET_DIR).filter((n) => n.endsWith('.json')).sort();
    const list = names.map((n) => {
        const p = JSON.parse(fs.readFileSync(path.join(PRESET_DIR, n), 'utf8'));
        // 照片墙是桌面/手机专属：插件端没有多图选片，也不渲染 flow 布局。
        if (p && p.puzzle && p.puzzle.layout === 'flow') return null;
        p._fileName = n.replace(/\.json$/, '');
        return p;
    }).filter(Boolean);
    return `window.QF_PRESETS = ${JSON.stringify(list)};\n`;
}

if (!fs.existsSync(PRESET_DIR)) {
    console.error('[sync-plugin-presets] 预设目录不存在: ' + PRESET_DIR);
    process.exit(1);
}

{
    const literal = buildBundle();
    const cur = fs.existsSync(BUNDLE) ? fs.readFileSync(BUNDLE, 'utf8') : '';
    if (cur !== literal) {
        if (CHECK) report('presets-bundle.js 不同步（请运行 npm run plugin:sync）');
        else { fs.writeFileSync(BUNDLE, literal, 'utf8'); console.log('[sync-plugin-presets] 写入 js/presets-bundle.js'); }
    }
}

// 图层边框的渲染器：手机端、桌面端、插件端必须是同一份，否则同一 JSON 会画出三种结果。
{
    if (!fs.existsSync(AI_SRC)) {
        console.error('[sync-plugin-presets] 找不到图层渲染器: ' + AI_SRC);
        process.exit(1);
    }
    if (!fs.existsSync(AI_DST) || md5(AI_SRC) !== md5(AI_DST)) {
        if (CHECK) report('app-ai-layers.js 不同步（请运行 npm run plugin:sync）');
        else {
            fs.copyFileSync(AI_SRC, AI_DST);
            console.log('[sync-plugin-presets] 复制 js/app-ai-layers.js');
        }
    }
}

// 清单里漏了 script 标签，文件同步了也不会生效 —— 这条只能靠读 HTML 验。
{
    const html = fs.existsSync(INDEX) ? fs.readFileSync(INDEX, 'utf8') : '';
    const wired = /<script[^>]+src=["']js\/app-ai-layers\.js["']/.test(html);
    if (!wired) {
        const msg = 'index.html 没有加载 js/app-ai-layers.js（图层边框会渲染成普通模板）';
        if (CHECK) report(msg);
        else console.error('[sync-plugin-presets] ✗ ' + msg);
    }
}

if (CHECK) {
    if (bad) {
        console.error(`[sync-plugin-presets] ${bad} 项不同步，请先运行 npm run plugin:sync`);
        process.exit(1);
    }
    console.log('[sync-plugin-presets] 校验通过：插件端预设与图层渲染器均为最新');
} else {
    console.log('[sync-plugin-presets] 同步完成');
}
