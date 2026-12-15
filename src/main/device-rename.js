// 机型改名：只改 JSON 里的名字与派生元数据，不碰素材、屏幕洞、槽位。
//
// 为什么单独成模块：这段逻辑有两个坑都是「改一处忘一处」型的，
//   ① 名字写进 templateName，同时必须重算 model / brand / category
//      （列表标题取 model，卡片标题取 templateName，不同步就会出现「卡片写着 R6 II、列表还叫我的机型」）；
//   ② 模板里那句标题文本（bind:'device.name'）要跟着改，否则重命名之后画布上还是旧字。
// 抽出来之后 tools/test-device-meta.js 可以拿临时目录直接跑，不用启 Electron。
'use strict';

const fs = require('fs');
const { mergeDeviceMeta, normalizeDevice } = require('../shared/device-schema');

// 标题层：优先认 bind:'device.name'（左右拼的型号行在机身下方，按位置猜不到）；
// 老经典模板没有 bind，退到「上四分之一、不带 bind 的第一层文本」。
// 只改这一处——参数行 / 日期行也是 text，不能顺手动了。
function isTitleLayer(l) {
    return !!(l && l.type === 'text'
        && (l.bind === 'device.name' || (!l.bind && Number(l.y) <= .22)));
}

function applyRename(tpl, id, name) {
    const base = tpl && typeof tpl === 'object' ? tpl : {};
    const out = mergeDeviceMeta(base, name, id);
    out.templateName = name;
    const layers = Array.isArray(out.layers) ? out.layers : [];
    const ls = Math.max(.08, Math.min(.2, 3.2 / Math.max(6, name.length)));
    // 同名的上下拼 / 左右拼变体是读列表时现编译的，不用管；这里只处理经典模板本身。
    const title = layers.find(isTitleLayer) || null;
    if (title) {
        title.text = name;
        title.letterSpacing = ls;
    }
    const info = normalizeDevice(out, id);
    out.brand = info.brand;
    out.model = info.model;
    out.category = info.category;
    return { json: out, info, title };
}

// 读 → 改 → 写。file 直接给 .json 路径（主进程按 id 在安装目录 / userData 里找到的那个）。
// 返回 { ok, model, name, titleChanged } 或 { ok:false, error }。
function renameDeviceFile(file, id, name) {
    const nm = String(name || '').trim().slice(0, 40);
    if (!nm) return { ok: false, error: '名字不能为空' };
    let base;
    try {
        base = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
        return { ok: false, error: '机型文件读不出来：' + String(err && err.message || err) };
    }
    try {
        const r = applyRename(base, id, nm);
        fs.writeFileSync(file, JSON.stringify(r.json, null, 1));
        return { ok: true, name: nm, model: r.json.model, titleChanged: !!r.title };
    } catch (err) {
        return { ok: false, error: String(err && err.message || err) };
    }
}

module.exports = { applyRename, renameDeviceFile, isTitleLayer };
