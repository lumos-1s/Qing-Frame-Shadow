'use strict';
// 测试用图片解码：把 PNG / WebP 解成 8-bit RGBA 像素。
// PNG 用纯 JS 解码（8-bit RGBA 非隔行，机型素材都是这个格式）；
// WebP 走 ffmpeg —— Electron nativeImage 不认 WebP，测试里用 ffmpeg 解成 rawvideo 最稳。
const fs = require('fs');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { imageSize } = require('../../src/main/image-size.js');

const FFMPEG = process.env.FFMPEG || 'ffmpeg';

function decodePngBuffer(buf, file) {
    if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not png: ' + file);
    let off = 8, w = 0, h = 0, bd = 0, ct = 0, interlace = 0;
    const idat = [];
    while (off < buf.length) {
        const len = buf.readUInt32BE(off);
        const type = buf.toString('ascii', off + 4, off + 8);
        const data = buf.subarray(off + 8, off + 8 + len);
        if (type === 'IHDR') {
            w = data.readUInt32BE(0);
            h = data.readUInt32BE(4);
            bd = data[8];
            ct = data[9];
            interlace = data[12];
        } else if (type === 'IDAT') {
            idat.push(data);
        } else if (type === 'IEND') break;
        off += 12 + len;
    }
    if (bd !== 8 || ct !== 6 || interlace !== 0) throw new Error('unsupported png layout: ' + file);
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const bpp = 4, stride = w * bpp;
    const out = Buffer.alloc(w * h * bpp);
    let pos = 0;
    for (let y = 0; y < h; y++) {
        const f = raw[pos++];
        const row = raw.subarray(pos, pos + stride);
        pos += stride;
        const cur = out.subarray(y * stride, (y + 1) * stride);
        const prev = y ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? cur[x - bpp] : 0;
            const b = prev[x];
            const c = x >= bpp ? prev[x - bpp] : 0;
            let v = row[x];
            if (f === 1) v = (v + a) & 255;
            else if (f === 2) v = (v + b) & 255;
            else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
            else if (f === 4) {
                const p = a + b - c;
                const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
                v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
            }
            cur[x] = v;
        }
    }
    return { w, h, data: out };
}

function decodeImage(file) {
    const buf = fs.readFileSync(file);
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return decodePngBuffer(buf, file);
    if (buf.length >= 12 && buf.toString('ascii', 8, 12) === 'WEBP') {
        const dim = imageSize(file);
        if (!dim || !dim.width || !dim.height) throw new Error('cannot read webp size: ' + file);
        const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
            { maxBuffer: 256 * 1024 * 1024 });
        if (r.error || r.status !== 0) {
            throw new Error('webp decode failed: ' + file + ' ' + ((r.error && r.error.message) || String(r.stderr || '')).trim());
        }
        const expect = dim.width * dim.height * 4;
        if (r.stdout.length !== expect) throw new Error('webp raw size mismatch: ' + file + ' ' + r.stdout.length + '/' + expect);
        return { w: dim.width, h: dim.height, data: r.stdout };
    }
    throw new Error('unsupported image format: ' + file);
}

module.exports = { decodeImage, decodePngBuffer };
