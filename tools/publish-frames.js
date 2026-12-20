'use strict';
// 边框发布：一份源文件 → 桌面 / 手机 / PS 插件三端。
//
//   桌面 = shared/presets/*.json（预设库与风格墙的唯一真源）
//   手机 = mobile/www/presets + presets-bundle.js + 封面/分类（由 sync-mobile-engine 生成）
//   插件 = ps-plugin/js/presets-bundle.js + app-ai-layers.js（由 sync-plugin-presets 生成）
//
// 用法：
//   node tools/publish-frames.js frames/a1.json          发布一个/多个边框
//   node tools/publish-frames.js frames                  发布整个目录里的 *.json
//   node tools/publish-frames.js frames/a1.json --dry-run
//   node tools/publish-frames.js --check                 只查三端是否一致（CI 用）
//   node tools/publish-frames.js --help
//
// 选项：
//   --tag <分类>     图层边框没有 templateTag 时用的分类，默认「工作室」
//   --no-cover       不生成预设墙封面（仍会同步已有封面）
//   --no-sync        只落桌面库，不同步手机/插件
//   --force          同名文件内容不同时允许覆盖（默认拒绝）
//   --dry-run        只打印将要做什么，不写任何文件
//
// 图层边框（{templateName, layers}）会补齐预设管线需要的经典字段再入库；
// 经典预设（photoFrameStyle / baseMargin / layerList）原样通过，只做校验与分发。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { spawnSync } = require('child_process');
const QFS = require('./qfs-frame.js');

const ROOT = path.resolve(__dirname, '..');
const PRESET_DIR = path.join(ROOT, 'shared', 'presets');
const MOBILE_DIR = path.join(ROOT, 'mobile', 'www');
const MOBILE_PRESET_DIR = path.join(MOBILE_DIR, 'presets');
const MOBILE_BUNDLE = path.join(MOBILE_DIR, 'js', 'presets-bundle.js');
const PLUGIN_DIR = path.join(ROOT, 'ps-plugin');
const PLUGIN_BUNDLE = path.join(PLUGIN_DIR, 'js', 'presets-bundle.js');
const AI_SRC = path.join(ROOT, 'src', 'renderer', 'js', 'app-ai-layers.js');
const WALL_DATA = path.join(ROOT, 'src', 'renderer', 'assets', 'preset-wall', 'preset-wall-data.js');
const README = path.join(ROOT, 'README.md');
const APP_INDEX = path.join(ROOT, 'src', 'renderer', 'index.html');
const DEFAULT_TAG = '工作室';

const argv = process.argv.slice(2);
const opt = {
    tag: DEFAULT_TAG,
    cover: true,
    sync: true,
    force: false,
    dry: false,
    check: false,
    help: false,
    paths: []
};
for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tag') opt.tag = String(argv[++i] || '').trim() || DEFAULT_TAG;
    else if (a === '--no-cover') opt.cover = false;
    else if (a === '--no-sync') opt.sync = false;
    else if (a === '--force') opt.force = true;
    else if (a === '--dry-run') opt.dry = true;
    else if (a === '--check') opt.check = true;
    else if (a === '--help' || a === '-h') opt.help = true;
    else if (a.startsWith('-')) fail('不认识的参数：' + a);
    else opt.paths.push(a);
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');

// 预设管线要读的经典字段：图层边框本身不读它们，但面板/校验/导出都要求形状齐全。
const CLASSIC_DEFAULTS = {
    baseMargin: {
        marginLock: 0, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
        imgScale: 1, imgOffsetX: 0, imgOffsetY: 0,
        bgBlurEnable: 0, bgBlurRadius: 30, bgBlurWhiteOverlay: 0
    },
    cornerConfig: {
        cornerLock: 1, cornerRadiusAll: 0, cornerRadiusTL: 0, cornerRadiusTR: 0,
        cornerRadiusBL: 0, cornerRadiusBR: 0
    },
    filmTearConfig: {
        filmPerforationEnable: 0, filmPerforationType: 'round',
        filmPerforationSize: 15, filmPerforationSpacing: 30
    },
    lightEffect: {
        vignetteEnable: 0, vignetteStrength: 35, vignetteFeather: 50,
        lightLeakEnable: 0, lightLeakType: 'warm', lightLeakOpacity: 20, lightLeakAngle: 45,
        filmGrainEnable: 0, filmGrainIntensity: 10
    },
    // 插件端「画框本身就是主体」的预设默认不画相机参数条。
    // 顶层字段随 shared/presets → 手机/插件 bundle 原样分发；这里给新图层边框补一个显式默认值。
    paramStripDefaultOff: false,
    layerList: [],
    decorConfig: { textLines: [], stickers: [] }
};

function fail(msg) {
    console.error('✗ ' + msg);
    process.exit(1);
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { fail(`${path.relative(ROOT, file)}：JSON 解析失败 → ${e.message}`); }
}

function isLayerDoc(doc) {
    return !!doc && (Array.isArray(doc.layers) || Array.isArray(doc.aiLayers));
}

// 年度照片墙：拼图版式 + 巨大渐变数字，是桌面/手机专属形态，插件端不收。
function isWallDoc(doc) {
    return !!doc && !!doc.puzzle && doc.puzzle.layout === 'flow';
}

function isPluginVisible(doc) {
    return !isWallDoc(doc);
}

// 文件名只留安全字符：中文可以，路径分隔符与 Windows 保留字符一律换掉。
function safeName(name) {
    return String(name || '')
        .replace(/[_\\/:*?"<>|]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+/, '')
        .slice(0, 80)
        .trim();
}

function normalizeLayerDoc(doc) {
    const out = clone(doc);
    delete out._about;
    out.templateName = String(out.templateName || '').trim();
    if (!out.templateName) fail('图层边框缺 templateName');
    out.templateTag = String(out.templateTag || opt.tag).trim() || opt.tag;
    if (Array.isArray(out.aiLayers) && !Array.isArray(out.layers)) out.layers = out.aiLayers;
    delete out.aiLayers;
    out.aiBackground = typeof out.aiBackground === 'string' && out.aiBackground.trim()
        ? out.aiBackground : '#ffffff';
    for (const [k, v] of Object.entries(CLASSIC_DEFAULTS)) {
        if (out[k] == null) out[k] = clone(v);
    }
    if (!Array.isArray(out.layerList)) out.layerList = [];
    if (!out.decorConfig || typeof out.decorConfig !== 'object') out.decorConfig = clone(CLASSIC_DEFAULTS.decorConfig);
    if (!Array.isArray(out.decorConfig.textLines)) out.decorConfig.textLines = [];
    if (!Array.isArray(out.decorConfig.stickers)) out.decorConfig.stickers = [];
    return out;
}

function normalizeClassicDoc(doc) {
    const out = clone(doc);
    delete out._about;
    out.templateName = String(out.templateName || '').trim();
    if (!out.templateName) fail('预设缺 templateName');
    if (!out.templateTag) out.templateTag = opt.tag;
    return out;
}

function normalizeWallDoc(doc) {
    const out = normalizeClassicDoc(doc);
    out.puzzle = Object.assign({}, out.puzzle, {
        enabled: 1,
        layout: 'flow',
        flowCount: Math.max(20, Math.min(120, Math.round(Number(out.puzzle.flowCount) || 72))),
        flowCols: Math.max(4, Math.min(12, Math.round(Number(out.puzzle.flowCols) || Number(out.puzzle.flowRows) || 10))),
        flowMinPhotos: Math.max(8, Math.min(120, Math.round(Number(out.puzzle.flowMinPhotos) || 20)))
    });
    const y = out.puzzle.flowYear || {};
    const digits = String(y.text || '').replace(/\D/g, '').slice(0, 4).padStart(4, '0');
    if (!digits || digits === '0000') {
        fail(`照片墙「${out.templateName}」的 puzzle.flowYear.text 必须是四位数字`);
    }
    out.puzzle.flowYear = {
        text: digits,
        width: Math.max(0.5, Math.min(0.85, Number(y.width) || 0.8)),
        from: y.from || '#ff7898',
        to: y.to || '#ffc94f'
    };
    // flowRects 由用户照片实时生成，预设里不固化；flowRows 是旧字段，迁移到 flowCols。
    delete out.puzzle.flowRects;
    delete out.puzzle.flowRows;
    return out;
}

function validateDoc(doc, where) {
    const r = isWallDoc(doc)
        ? { errors: [], warnings: [], notes: ['照片墙形态：桌面/手机专属，跳过经典必填字段体检'] }
        : (isLayerDoc(doc) ? QFS.checkLayerDoc(doc) : QFS.checkLegacyDoc(doc));
    const errors = r.errors || r.issues || [];
    const warnings = r.warnings || [];
    const notes = r.notes || [];
    if (errors.length) {
        console.error(`✗ ${where} 体检未通过：`);
        errors.forEach((e) => console.error('  - ' + e));
        process.exit(1);
    }
    if (warnings.length) {
        console.log(`  ! ${where} 有 ${warnings.length} 条提醒：`);
        warnings.forEach((w) => console.log('    - ' + w));
    }
    if (notes.length && opt.dry) notes.forEach((n) => console.log('  · ' + n));
    return r;
}

// 分类必须先登记在预设面板的 DEFAULT_ORDER 里，否则会被排到最末尾（校验也会报错）。
function assertTagRegistered(tag) {
    const file = path.join(ROOT, 'src', 'renderer', 'js', 'app-templates.js');
    const src = fs.readFileSync(file, 'utf8');
    const line = src.split(/\r?\n/).filter((l) => l.trim().startsWith('const DEFAULT_ORDER = [')).pop();
    if (!line) fail('app-templates.js 里找不到 DEFAULT_ORDER，无法校验分类');
    const a = line.indexOf('['), b = line.lastIndexOf(']');
    const list = line.slice(a + 1, b).split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    const mergeLine = src.split(/\r?\n/).filter((l) => l.trim().startsWith('const merge = {')).pop() || '';
    const merged = mergeLine.includes(tag + ':');
    if (!list.includes(tag) && !merged) {
        fail(`分类「${tag}」还没登记在 app-templates.js 的 DEFAULT_ORDER 里。\n` +
            `  新分类请先加进顺序表（并给 GROUP_ICONS 补一个图标），再发布。`);
    }
}

function wallData() {
    const sandbox = { window: {} };
    try {
        vm.runInNewContext(fs.readFileSync(WALL_DATA, 'utf8'), sandbox);
        return sandbox.window.PRESET_WALL || { items: [] };
    } catch (_) {
        return { items: [] };
    }
}

function wallHas(name) {
    const data = wallData();
    return (data.items || []).some((it) => it && it.name === name);
}

// README 与关于页的首屏兜底数字是写死的，预设数一变 check:readme 就会红。
// 只改「数量 + 固定后缀」的句式，不碰其它叙述。
function refreshCountLabels() {
    const n = fs.readdirSync(PRESET_DIR).filter((x) => x.toLowerCase().endsWith('.json')).length;
    const jobs = [
        [README, [
            /(\d+)(\s*款内置边框)/g,
            /(\d+)(\s*款边框)/g,
            /(\d+)(\s*built-in preset templates)/g,
            /(\d+)(\s*presets)/g
        ]],
        [APP_INDEX, [/(\d+)(\s*款边框)/g]]
    ];
    const changed = [];
    for (const [file, patterns] of jobs) {
        if (!fs.existsSync(file)) continue;
        const before = fs.readFileSync(file, 'utf8');
        let text = before;
        for (const re of patterns) text = text.replace(re, (m, d, tail) => n + tail);
        if (text !== before) {
            fs.writeFileSync(file, text, 'utf8');
            changed.push(path.relative(ROOT, file));
        }
    }
    return changed;
}

function collectInputs(paths) {
    const out = [];
    for (const p of paths) {
        const abs = path.resolve(ROOT, p);
        if (!fs.existsSync(abs)) fail(`找不到：${p}`);
        const st = fs.statSync(abs);
        if (st.isDirectory()) {
            for (const n of fs.readdirSync(abs).filter((x) => x.toLowerCase().endsWith('.json')).sort()) {
                out.push(path.join(abs, n));
            }
        } else {
            out.push(abs);
        }
    }
    return [...new Set(out)];
}

function runNode(script, args) {
    const r = spawnSync(process.execPath, [path.join(__dirname, script), ...args], {
        cwd: ROOT, stdio: 'inherit', windowsHide: true
    });
    if (r.error) fail(`运行 ${script} 失败：${r.error.message}`);
    if (r.status !== 0) fail(`${script} 退出码 ${r.status}`);
}

function makeCover(names) {
    console.log(`  · 生成封面：${names.join('、')}`);
    const r = spawnSync(process.execPath, [
        path.join(__dirname, 'run-electron.js'), path.join(__dirname, 'gen-preset-wall.js'),
        '--only', names.join(',')
    ], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
    if (r.error || r.status !== 0) {
        console.error(`  ! 封面生成失败（其余端已同步，可稍后单独补）：${r.error ? r.error.message : 'exit ' + r.status}`);
        return false;
    }
    return true;
}

// ── 三端一致性检查 ──
function checkAll() {
    const names = fs.readdirSync(PRESET_DIR).filter((n) => n.endsWith('.json')).sort();
    const errors = [];
    const warnings = [];
    const md5Of = (p) => (fs.existsSync(p) ? md5(p) : '');

    // 1) 手机端逐文件镜像（机身素材路径由 assets/devices/ 改写成 devices/，与 sync-mobile-engine 同口径）
    const srcSet = new Set(names);
    for (const f of names) {
        const a = path.join(PRESET_DIR, f);
        const b = path.join(MOBILE_PRESET_DIR, f);
        if (!fs.existsSync(b)) errors.push(`手机缺预设文件：${f}`);
        else {
            const want = fs.readFileSync(a, 'utf8').replace(/("src"\s*:\s*")assets\/devices\//g, '$1devices/');
            if (fs.readFileSync(b, 'utf8') !== want) errors.push(`手机预设内容不同步：${f}`);
        }
    }
    if (fs.existsSync(MOBILE_PRESET_DIR)) {
        for (const f of fs.readdirSync(MOBILE_PRESET_DIR).filter((n) => n.endsWith('.json'))) {
            if (!srcSet.has(f)) errors.push(`手机多出真源里没有的预设：${f}`);
        }
    }
    // 2) 两端 bundle 必须都能从真源重建出来；插件端排除照片墙预设
    //    机身素材跨端路径改写与 sync-mobile-engine / sync-plugin-presets 保持一致。
    const bundleOf = (list) => `window.QF_PRESETS = ${JSON.stringify(list)};\n`;
    const toEntry = (n) => {
        const p = JSON.parse(fs.readFileSync(path.join(PRESET_DIR, n), 'utf8'));
        p._fileName = n.replace(/\.json$/, '');
        return p;
    };
    const adaptMobile = (p) => {
        for (const key of ['aiLayers', 'layers']) {
            const arr = p && p[key];
            if (!Array.isArray(arr)) continue;
            for (const l of arr) {
                if (!l || l.type !== 'image' || typeof l.src !== 'string') continue;
                l.src = l.src.replace(/^assets\/devices\//, 'devices/');
            }
        }
        return p;
    };
    const adaptPlugin = (p) => {
        for (const key of ['aiLayers', 'layers']) {
            const arr = p && p[key];
            if (!Array.isArray(arr)) continue;
            for (const l of arr) {
                if (!l || l.type !== 'image' || typeof l.src !== 'string') continue;
                const m = /^assets\/devices\/(.+)\.(png|jpe?g|webp)$/i.exec(l.src);
                if (!m) continue;
                if (fs.existsSync(path.join(PLUGIN_DIR, 'devices', m[1] + '.webp'))) {
                    l.src = 'devices/' + m[1] + '.webp';
                }
            }
        }
        return p;
    };
    const entryFor = (n, adapt) => {
        const p = JSON.parse(fs.readFileSync(path.join(PRESET_DIR, n), 'utf8'));
        if (adapt) adapt(p);
        p._fileName = n.replace(/\.json$/, '');
        return p;
    };
    const expectedMobile = bundleOf(names.map((n) => entryFor(n, adaptMobile)));
    const expectedPlugin = bundleOf(names.filter((n) =>
        isPluginVisible(JSON.parse(fs.readFileSync(path.join(PRESET_DIR, n), 'utf8'))))
        .map((n) => entryFor(n, adaptPlugin)));
    for (const [label, file, want] of [
        ['手机', MOBILE_BUNDLE, expectedMobile],
        ['插件', PLUGIN_BUNDLE, expectedPlugin]
    ]) {
        const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        if (cur !== want) errors.push(`${label}端 presets-bundle.js 与 shared/presets 不一致`);
    }
    // 3) 图层渲染器三份同源
    const ai = md5Of(AI_SRC);
    for (const [label, file] of [
        ['手机', path.join(MOBILE_DIR, 'js', 'app-ai-layers.js')],
        ['插件', path.join(PLUGIN_DIR, 'js', 'app-ai-layers.js')]
    ]) {
        if (!fs.existsSync(file)) errors.push(`${label}端缺 app-ai-layers.js`);
        else if (md5(file) !== ai) errors.push(`${label}端 app-ai-layers.js 与桌面不同源`);
    }
    // 4) script 标签
    for (const [label, file] of [['手机', path.join(MOBILE_DIR, 'index.html')], ['插件', path.join(PLUGIN_DIR, 'index.html')]]) {
        const html = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        if (!/<script[^>]+src=["']js\/app-ai-layers\.js["']/.test(html)) {
            errors.push(`${label}端 index.html 没有加载 js/app-ai-layers.js`);
        }
    }
    // 5) README / 关于页的数量文案必须跟得上真源
    try {
        const r = spawnSync(process.execPath, [path.join(__dirname, 'check-readme-counts.js')],
            { cwd: ROOT, stdio: 'ignore', windowsHide: true });
        if (r.status !== 0) {
            errors.push('README / 关于页的边框数量没跟上 shared/presets（发布脚本会自动改，也可手动跑 check:readme）');
        }
    } catch (_) { /* 单文件被裁掉时不影响主流程 */ }
    // 6) 封面只是提醒：没有封面的预设仍能在侧栏以首字块出现
    for (const f of names) {
        const name = f.replace(/\.json$/, '');
        const doc = JSON.parse(fs.readFileSync(path.join(PRESET_DIR, f), 'utf8'));
        const disp = String(doc.templateName || name);
        if (!wallHas(disp)) warnings.push(`预设墙没有封面：${disp}`);
    }

    console.log('清框影 · 边框三端一致性');
    console.log('─'.repeat(56));
    console.log(`真源 shared/presets：${names.length} 个`);
    console.log(`手机 ${MOBILE_DIR}`);
    console.log(`插件 ${PLUGIN_DIR}`);
    console.log('─'.repeat(56));
    if (warnings.length) {
        console.log(`⚠ 提醒 ${warnings.length} 条：`);
        warnings.slice(0, 12).forEach((w) => console.log('  - ' + w));
        if (warnings.length > 12) console.log(`  … 还有 ${warnings.length - 12} 条`);
    }
    if (errors.length) {
        console.log(`\n✖ 错误 ${errors.length} 条：`);
        errors.forEach((e) => console.log('  - ' + e));
        console.log('\n三端不一致。先跑 npm run frames:publish 或 npm run mobile:sync + npm run plugin:sync。');
        return false;
    }
    console.log(`\n✓ 三端一致：${names.length} 个预设、${names.length ? '图层渲染器同源' : ''}、脚本接线齐全。`);
    return true;
}

function printHelp() {
    console.log(`清框影 · 边框发布

  node tools/publish-frames.js <文件|目录> [...]   发布边框
  node tools/publish-frames.js --check            检查桌面/手机/插件是否一致

选项：
  --tag <分类>   图层边框默认分类（默认「${DEFAULT_TAG}」）
  --no-cover     跳过封面生成
  --no-sync      只写桌面预设库
  --force        同名覆盖
  --dry-run      只打印计划

图层边框只需 { "templateName": "名字", "layers": [...] }；
经典预设（photoFrameStyle / baseMargin / layerList）原样支持。`);
}

function main() {
    if (opt.help) return printHelp();
    if (opt.check) {
        process.exit(checkAll() ? 0 : 1);
    }
    if (!opt.paths.length) {
        printHelp();
        fail('没有给边框文件。把 JSON 放进 frames/ 或直接把路径给我。');
    }

    const files = collectInputs(opt.paths);
    if (!files.length) fail('目录里没有 .json 边框文件');

    console.log('清框影 · 边框发布');
    console.log('─'.repeat(56));
    const prepared = [];
    for (const file of files) {
        const doc = readJson(file);
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) fail(`${file}：顶层不是对象`);
        const wall = isWallDoc(doc);
        const layered = isLayerDoc(doc);
        const norm = wall ? normalizeWallDoc(doc)
            : (layered ? normalizeLayerDoc(doc) : normalizeClassicDoc(doc));
        const where = path.relative(ROOT, file);
        console.log(`\n· ${where} → ${norm.templateName}（${wall ? '照片墙' : layered ? '图层' : '经典'}）`);
        validateDoc(norm, where);
        assertTagRegistered(norm.templateTag);
        const name = safeName(norm.templateName);
        if (!name) fail(`${where}：templateName 不能作为文件名`);
        const target = path.join(PRESET_DIR, name + '.json');
        let action = '新增';
        if (fs.existsSync(target)) {
            const old = fs.readFileSync(target, 'utf8');
            const next = JSON.stringify(norm, null, 2) + '\n';
            if (old === next) action = '无变化';
            else if (!opt.force) {
                fail(`shared/presets/${name}.json 已存在且内容不同。确认要覆盖就加 --force。`);
            } else action = '覆盖';
        }
        prepared.push({ name, target, doc: norm, action });
    }

    if (opt.dry) {
        console.log('\n（dry-run）将要写入：');
        prepared.forEach((p) => console.log(`  ${p.action}  shared/presets/${p.name}.json`));
        if (opt.sync) console.log('  然后同步 mobile/www 与 ps-plugin（照片墙不进插件包）');
        return;
    }

    for (const p of prepared) {
        if (p.action === '无变化') continue;
        fs.writeFileSync(p.target, JSON.stringify(p.doc, null, 2) + '\n', 'utf8');
        console.log(`  ✓ ${p.action} shared/presets/${p.name}.json`);
    }

    if (!opt.sync) {
        const touched = refreshCountLabels();
        if (touched.length) console.log(`  ✓ 数量文案已更新：${touched.join('、')}`);
        console.log('\n已写入桌面预设库。手机/插件未同步（--no-sync）。');
        return;
    }

    const touched = refreshCountLabels();
    if (touched.length) console.log(`  ✓ 数量文案已更新：${touched.join('、')}`);

    if (opt.cover) {
        const need = prepared.filter((p) => !wallHas(p.doc.templateName)).map((p) => p.doc.templateName);
        if (need.length) makeCover(need);
    }

    console.log('\n→ 同步手机端');
    runNode('sync-mobile-engine.js', []);
    console.log('\n→ 同步插件端');
    runNode('sync-plugin-presets.js', []);

    console.log('');
    const ok = checkAll();
    if (!ok) fail('发布后三端仍不一致，请按上面的提示修。');
    console.log('\n发布完成：桌面 / 手机已就绪；照片墙预设不下发 PS 插件。');
}

main();
