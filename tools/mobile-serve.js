'use strict';
// 零依赖静态服务器：浏览器里按手机尺寸预览 mobile/www。
// 用法：node tools/mobile-serve.js [port]
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'mobile', 'www');
// RAW 回归样本留在 .tmp（不进 www，避免被同步脚本清掉）。
// 服务器给它一个虚拟路径，测试就不需要往 www 里拷 31MB 文件。
const RAW_SAMPLE = path.resolve(__dirname, '..', '.tmp', 'rawspike', 'sample.ARW');
const PORT = Number(process.argv[2] || 4173);
const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.wasm': 'application/wasm'
};

http.createServer((req, res) => {
    let rel = decodeURIComponent((req.url || '/').split('?')[0]);
    if (rel === '/') rel = '/index.html';
    const file = rel === '/.tmp-raw-full.ARW' && fs.existsSync(RAW_SAMPLE)
        ? RAW_SAMPLE
        : path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(ROOT) && file !== RAW_SAMPLE) { res.writeHead(403).end('forbidden'); return; }
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404).end('not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
        res.end(data);
    });
}).listen(PORT, () => console.log(`清框影手机版预览: http://localhost:${PORT}`));
