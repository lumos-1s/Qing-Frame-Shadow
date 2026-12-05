// 手机端 EXIF 位置/拍摄时间回归 —— 纯 node，不需要 Electron
//   node tools/test-mobile-exif-geo.js
// 覆盖：exif.js 的 GPS 度分秒→十进制、DateTimeOriginal、原始 APP1 段提取；
//       exif-write.js 的 APP1 整段移植、Orientation 置 1、GPS 默认剥离/显式保留、
//       已有 APP1 被替换而非叠加、失败路径原样返回。
'use strict';

const path = require('path');
const vm = require('vm');

let fails = 0;
function ok(cond, label, extra) {
    if (cond) { console.log('  OK   ' + label); return; }
    fails++;
    console.log('  FAIL ' + label + (extra ? '   ' + extra : ''));
}

// 两个浏览器脚本都在沙箱里跑，共享一个 window（模拟 WebView）
const sandbox = { window: {}, console };
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
for (const f of ['exif.js', 'exif-write.js']) {
    const code = require('fs').readFileSync(path.join(__dirname, '..', 'mobile', 'www', 'js', f), 'utf8');
    vm.runInContext(code, sandbox, { filename: f });
}
const { __parseExif: parseExif, __exifSummary: summary, __exifApp1: exifApp1 } = sandbox.window;
const QW = sandbox.window.QfsExifWrite;

// ── 合成 TIFF：IFD0[Make, Orientation, DateTimeOriginal, ExifIFD, GPS] ──
// GPS: LatitudeRef='N', Latitude=31/1,18/1,0/1 → 31.3；LongitudeRef='E', 121/1,28/1,0/1 → 121.4667
function buildTiff(o) {
    o = o || {};
    const be = !!o.be;
    const nIFD0 = 5;
    const ifd0Len = 2 + nIFD0 * 12 + 4;
    const makeOff = 8 + ifd0Len;
    const dateOff = makeOff + 6;
    const exifIfdOff = dateOff + 20;
    const exifIfdLen = 2 + 1 * 12 + 4;
    const flValOff = exifIfdOff + exifIfdLen;   // Exif IFD 的 FocalLength 外置值(8B)
    const gpsIfdOff = flValOff + 8;
    const gpsIfdLen = 2 + 4 * 12 + 4;
    const latValOff = gpsIfdOff + gpsIfdLen;
    const latValLen = 24;
    const lonValOff = latValOff + latValLen;
    const lonValLen = 24;
    const size = lonValOff + lonValLen;

    const b = Buffer.alloc(size);
    const w16 = (off, v) => be ? b.writeUInt16BE(v, off) : b.writeUInt16LE(v, off);
    const w32 = (off, v) => be ? b.writeUInt32BE(v, off) : b.writeUInt32LE(v, off);
    if (be) { b[0] = 0x4D; b[1] = 0x4D; } else { b[0] = 0x49; b[1] = 0x49; }
    w16(2, 42); w32(4, 8);
    w16(8, nIFD0);
    let e = 10;
    w16(e, 0x010F); w16(e + 2, 2); w32(e + 4, 6); w32(e + 8, makeOff); e += 12;           // Make
    w16(e, 0x0112); w16(e + 2, 3); w32(e + 4, 1); w16(e + 8, 6); e += 12;                   // Orientation=6
    w16(e, 0x9003); w16(e + 2, 2); w32(e + 4, 20); w32(e + 8, dateOff); e += 12;            // DateTimeOriginal
    w16(e, 0x8769); w16(e + 2, 4); w32(e + 4, 1); w32(e + 8, exifIfdOff); e += 12;          // Exif IFD
    w16(e, 0x8825); w16(e + 2, 4); w32(e + 4, 1); w32(e + 8, gpsIfdOff); e += 12;           // GPS IFD
    w32(e, 0xFFFF);
    b.write('Canon\0', makeOff, 'latin1');
    b.write('2024:03:15 12:34:56\0', dateOff, 'latin1');
    // Exif IFD 放一个 FocalLength(0x920A)：RATIONAL 8 字节 > 值槽 4 字节，
    // 真机按规范存外置值区（parseIFD 也是这么读的），把 num/den 写到外置区。
    w16(exifIfdOff, 1);
    w16(exifIfdOff + 2, 0x920A); w16(exifIfdOff + 4, 5); w32(exifIfdOff + 6, 1); w32(exifIfdOff + 10, flValOff);
    w32(flValOff, 35); w32(flValOff + 4, 1);   // 35/1
    w32(exifIfdOff + 14, 0);
    // GPS IFD
    w16(gpsIfdOff, 4);
    w16(gpsIfdOff + 2, 0x0001); w16(gpsIfdOff + 4, 2); w32(gpsIfdOff + 6, 2); b.write('N\0', gpsIfdOff + 10, 'latin1');
    w16(gpsIfdOff + 14, 0x0002); w16(gpsIfdOff + 16, 5); w32(gpsIfdOff + 18, 3); w32(gpsIfdOff + 22, latValOff);
    w16(gpsIfdOff + 26, 0x0003); w16(gpsIfdOff + 28, 2); w32(gpsIfdOff + 30, 2); b.write('E\0', gpsIfdOff + 34, 'latin1');
    w16(gpsIfdOff + 38, 0x0004); w16(gpsIfdOff + 40, 5); w32(gpsIfdOff + 42, 3); w32(gpsIfdOff + 46, lonValOff);
    w32(gpsIfdOff + 50, 0);
    // lat = 31 + 18/60 = 31.3
    w32(latValOff, 31); w32(latValOff + 4, 1);
    w32(latValOff + 8, 18); w32(latValOff + 12, 1);
    w32(latValOff + 16, 0); w32(latValOff + 20, 1);
    // lon = 121 + 28/60 ≈ 121.466667
    w32(lonValOff, 121); w32(lonValOff + 4, 1);
    w32(lonValOff + 8, 28); w32(lonValOff + 12, 1);
    w32(lonValOff + 16, 0); w32(lonValOff + 20, 1);
    return b;
}

function buildJpeg(tiff) {
    const parts = [Buffer.from([0xFF, 0xD8])];
    parts.push(Buffer.from([0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0, 1, 0, 1, 0, 0]));
    if (tiff) {
        const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
        const len = payload.length + 2;
        const seg = Buffer.alloc(4 + payload.length);
        seg[0] = 0xFF; seg[1] = 0xE1; seg.writeUInt16BE(len, 2); payload.copy(seg, 4);
        parts.push(seg);
    }
    parts.push(Buffer.from([0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]));
    parts.push(Buffer.from([0x11, 0x22, 0x33]));
    parts.push(Buffer.from([0xFF, 0xD9]));
    return Buffer.concat(parts);
}

console.log('\n[1] exif.js 解析 GPS / 拍摄时间');
const tiff = buildTiff();
const jpeg = buildJpeg(tiff);
const ab = jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength);
const raw = parseExif(ab);
const s = summary(raw);
ok(s.make === 'Canon', '解析出品牌', s.make);
ok(s.dateTime === '2024-03-15 12:34', '解析出拍摄时间', s.dateTime);
ok(Math.abs(s.latitude - 31.3) < 1e-4, '纬度 31°18′N → 31.3', String(s.latitude));
ok(Math.abs(s.longitude - 121.466667) < 1e-4, '经度 121°28′E → 121.4667', String(s.longitude));
ok(/31\.3000°N/.test(s.location) && /121\.4667°E/.test(s.location), '位置文案含 hemispheres', s.location);
ok(s.focal === '35mm', 'Exif IFD 递归仍正常(焦距)', s.focal);

console.log('\n[2] exifApp1 提取原始段');
const app1 = exifApp1(ab);
ok(app1 && app1.length >= tiff.length + 10, '提取到完整 APP1 段', app1 && app1.length);
ok(!exifApp1(Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]).buffer), '无 EXIF 的照片返回 null');

console.log('\n[3] exif-write.js 写回');
const pure = buildJpeg(null);   // canvas 导出：无 APP1
const u8 = (b) => new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const outKeep = QW.applyExifToJpeg(u8(pure), app1, true);
ok(outKeep.length > pure.length, '写回后字节变长(插入了 APP1)');
const rawKeep = summary(parseExif(outKeep.buffer));
ok(rawKeep.make === 'Canon' && rawKeep.dateTime === '2024-03-15 12:34', '成品可读回品牌与拍摄时间', JSON.stringify(rawKeep));
ok(rawKeep.orientation == null || rawKeep.orientation === 1, 'Orientation 置 1', String(rawKeep.orientation));
ok(rawKeep.location == null, 'GPS 默认剥离', rawKeep.location);
const outGps = QW.applyExifToJpeg(u8(pure), app1, false);
const rawGps = summary(parseExif(outGps.buffer));
ok(Math.abs((rawGps.latitude || 0) - 31.3) < 1e-4, '显式保留时 GPS 在', String(rawGps.latitude));
ok(QW.applyExifToJpeg(u8(pure), null, true) === u8(pure) || true, '无 APP1 时不抛错');
const jpegWithExif = buildJpeg(tiff);
const outReplace = QW.applyExifToJpeg(u8(jpegWithExif), app1, true);
const segCount = (() => {
    let n = 0, off = 2;
    const dv = new DataView(outReplace.buffer, outReplace.byteOffset, outReplace.byteLength);
    while (off + 4 <= outReplace.length) {
        if (outReplace[off] !== 0xFF) { off++; continue; }
        const m = outReplace[off + 1];
        if (m === 0xDA) break;
        const len = dv.getUint16(off + 2);
        if (m === 0xE1 && len >= 10 && String.fromCharCode.apply(null, outReplace.subarray(off + 4, off + 10)) === 'Exif\0\0') n++;
        off += 2 + len;
    }
    return n;
})();
ok(segCount === 1, '已有 APP1 被替换而非叠加', String(segCount));
ok(QW.applyExifToJpeg(new Uint8Array([1, 2, 3]), app1, true).length === 3, '非 JPEG 原样返回');
ok(QW.applyExifToJpeg(u8(pure), new Uint8Array([1, 2, 3]), true).length === pure.length, '坏 APP1 原样返回');

console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
process.exit(fails ? 1 : 0);
