// 机型改名 · 元数据回归（纯 Node，不启 Electron）
//
// 病根（用户报「自己添加机型后，名字变成了『我的机型』」）：
//   ① save-device 允许空名字，静默落成「我的机型」，写进 templateName；
//   ② normalizeDevice 的优先级是「显式字段 > 按名字推断」，一旦 model 被写成「我的机型」，
//      之后无论怎么改名都还原不回来 —— 而列表标题取的是 model（`d.model || d.name`）。
//   于是出现两张卡对不上：卡片标题（templateName）是新名字，左边列表（model）还是「我的机型」。
//
// mergeDeviceMeta 的规则：与「旧名字推断结果」一致 = 派生值 → 删掉让新名字重算；
// 不一致 = 手写的（内置机型的 model 就是手写的）→ 原样保留。
// 这里把它钉死为不变量：
//   ① 空名字存成「我的机型」后，改名能让 templateName / model / brand / category 一起跟上；
//   ② 手写的 model 不被名字改动静默覆盖；
//   ③ 名字没变时，全库 28 台机型的元数据一个字段都不许变（这条是防回归的核心）；
//   ④ 库里不允许再有「粘住的我的机型」。
'use strict';
const fs = require('fs');
const path = require('path');
const S = require('../src/shared/device-schema.js');

const fails = [];
const check = (ok, label, extra) => {
    console.log((ok ? 'PASS  ' : 'FAIL  ') + label + (extra == null ? '' : '   ' + extra));
    if (!ok) fails.push(label);
};

// main/index.js 里 save-device 的那两步（合并元数据 → 归一化 → 写回），原样照搬
function saveOnce(base, name, id) {
    const merged = S.mergeDeviceMeta(base, name, id);
    const info = S.normalizeDevice(merged, id);
    return Object.assign({}, merged, {
        templateName: name,
        brand: info.brand,
        model: info.model,
        category: info.category
    });
}

console.log('── ① 空名字 → 改名');
const blank = saveOnce({}, '我的机型', 'u1');
check(blank.model === '我的机型', '① 复现：空名字保存后 model 也是「我的机型」', `model=${blank.model}`);
const renamed = saveOnce(blank, 'CANON EOS R6 II', 'u1');
check(renamed.templateName === 'CANON EOS R6 II', '① 改名后 templateName 是用户起的名字', renamed.templateName);
check(renamed.model === 'EOS R6 II', '① 改名后 model 跟着重算（列表标题取它）', `model=${renamed.model}`);
check(renamed.brand === 'CANON', '① 改名后品牌跟着重算', `brand=${renamed.brand}`);

// 只靠名字推断不出来的品牌（自造型号）也不能退回「我的机型」
const odd = saveOnce(blank, '实验机 X-9', 'u1');
check(odd.model === '实验机 X-9', '① 非主流名字也照抄成 model，不会退回「我的机型」', `model=${odd.model}`);

console.log('\n── ② 手写字段不许被覆盖');
// 内置机型的历史包袱：templateName 是给人看的全名，model 是 EXIF / 列表用的短名
const hand = saveOnce({ templateName: 'SONY A7 IV', model: 'ILCE-7M4', category: '全画幅' }, 'SONY A7 IV', 'sony-a7m4');
check(hand.model === 'ILCE-7M4', '② 手写 model（与名字推断不同）原样保留', `model=${hand.model}`);

console.log('\n── ③ 全库：名字不变 → 元数据一个字段都不许变');
const DIR = path.join(__dirname, '..', 'src', 'renderer', 'assets', 'devices');
let total = 0;
const drifted = [];
for (const f of fs.readdirSync(DIR)) {
    if (!/\.json$/i.test(f)) continue;
    const id = f.replace(/\.json$/i, '');
    const raw = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    if (raw.variant) continue;
    total++;
    const before = S.normalizeDevice(raw, id);
    const after = S.normalizeDevice(S.mergeDeviceMeta(raw, raw.templateName, id), id);
    for (const k of ['brand', 'model', 'category', 'group', 'body']) {
        if (String(before[k]) !== String(after[k])) drifted.push(`${id}.${k}: ${before[k]} → ${after[k]}`);
    }
}
check(total >= 20, '③ 扫到足够多的内置机型', total + ' 台');
check(drifted.length === 0, '③ 直接重框（名字没改）时元数据零漂移', drifted.slice(0, 4).join(' | '));

console.log('\n── ④ 老条目自愈 + 库里不许有「粘住的我的机型」');
// 老数据：templateName 已经是真名，model 还卡在兜底词。读的时候必须显示真型号，
// 否则用户就算改对了名字，列表里还是「我的机型」。
const legacy = S.normalizeDevice({ templateName: 'SONY A6700', model: '我的机型', category: '其他' }, 'sony-a6700');
check(legacy.model === 'A6700', '④ 读到「model=我的机型」的老条目自动按名字恢复', `model=${legacy.model}`);
const sticky = [];
for (const f of fs.readdirSync(DIR)) {
    if (!/\.json$/i.test(f)) continue;
    const id = f.replace(/\.json$/i, '');
    const raw = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    if (raw.variant) continue;
    if (String(S.normalizeDevice(raw, id).model) === S.FALLBACK_NAME) sticky.push(id);
}
check(sticky.length === 0, '④ 列表里不再有显示成「我的机型」的机型', sticky.join(', '));

console.log('\n── ⑤ 真写盘：模板标题与元数据一起换');
const os = require('os');
const { renameDeviceFile } = require('../src/main/device-rename.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-device-rename-'));
const file = path.join(tmp, 'u1.json');
// 造一台「名字、标题、model 全是我的机型」的机型：这就是用户现在卡住的状态
fs.writeFileSync(file, JSON.stringify({
    templateName: '我的机型', templateTag: '机型', canvasRatio: '2:3',
    layers: [
        { type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#F7F4EC' },
        { type: 'text', x: .5, y: .07, text: '我的机型', size: .019, bind: 'device.name' },
        { type: 'photo', x: .2, y: .4, w: .4, h: .2 },
        { type: 'image', src: 'device.png', x: .1, y: .3, w: .8, h: .4 },
        { type: 'text', x: .5, y: .61, text: 'f/4.5 · 1/160 s · ISO 100', size: .014, bind: 'exif.spec' }
    ]
}, null, 1));
const rn = renameDeviceFile(file, 'u1', 'NIKON Z6 III（自有）');
const back = JSON.parse(fs.readFileSync(file, 'utf8'));
check(rn.ok, '⑤ 改名写盘成功', JSON.stringify(rn));
check(back.templateName === 'NIKON Z6 III（自有）', '⑤ templateName 已更新', back.templateName);
check(back.model === 'Z6 III（自有）' || back.model === 'Z6 III', '⑤ model 跟着重算',
    `model=${back.model}`);
check(back.brand === 'NIKON', '⑤ 品牌跟着重算', `brand=${back.brand}`);
const titleLayer = back.layers.find((l) => l.bind === 'device.name');
check(titleLayer && titleLayer.text === 'NIKON Z6 III（自有）', '⑤ 卡片标题文本一起改', titleLayer && titleLayer.text);
const specLayer = back.layers.find((l) => l.bind === 'exif.spec');
check(specLayer && specLayer.text.indexOf('f/4.5') === 0, '⑤ 参数行没被动过', specLayer && specLayer.text);
check(/^device\.png$/.test(back.layers.find((l) => l.type === 'image').src), '⑤ 素材地址没被动过');
check(!renameDeviceFile(file, 'u1', '   ').ok, '⑤ 空名字被拒（不会再写出一个「我的机型」）');
fs.rmSync(tmp, { recursive: true, force: true });

console.log(fails.length ? `\n共 ${fails.length} 项失败` : '\n全部通过');
process.exit(fails.length ? 1 : 0);
