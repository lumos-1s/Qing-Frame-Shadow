// 兼容转接层：机型归类逻辑已上移到 src/shared/device-schema.js（与渲染层共用）。
// 这里保留原有 API 供既有调用方/测试使用；新代码请直接引 shared 契约或 normalizeDevice。
'use strict';

const schema = require('../shared/device-schema');

const {
    inferDeviceMeta, cleanName, findBrand, guessBrand, tidyModel,
    normalizeAliases, normalizeDevice, mergeDeviceMeta, BRANDS, MODEL_HINTS
} = schema;

module.exports = {
    inferDeviceMeta, cleanName, findBrand, guessBrand, tidyModel,
    normalizeAliases, normalizeDevice, mergeDeviceMeta, BRANDS, MODEL_HINTS
};
