'use strict';
/* 浏览器版 EXIF 写回:导出 JPEG 时把原图的 APP1/Exif 整段移植进成品
 * —— 机型/镜头/拍摄时间随图走,GPS 默认剥离(隐私),只有显式勾选才带出。
 *
 * 算法与 src/main/exif-write.js 同源,只是把 Node Buffer 换成 Uint8Array/DataView,
 * 供手机端 WebView 在 blob 落盘前调用。三点手术:
 *   a. Orientation(0x0112) 置 1:像素已按视觉方向烘进画布,不置 1  viewer 会再转一次;
 *   b. IFD1(内嵌缩略图)指针清零:成品不该带一张没加框的旧缩略图;
 *   c. stripGps=true 时清空 GPS IFD 本体与外置值区,再从 IFD0 删掉 GPS 指针条目。
 * 原则:任何一步失败都原样返回 —— EXIF 是锦上添花,绝不让导出失败。只支持 JPEG。 */
(function () {
    function isJpeg(b) { return !!b && b.length > 3 && b[0] === 0xFF && b[1] === 0xD8; }

    function findExifSegment(bytes) {
        if (!isJpeg(bytes)) return null;
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let off = 2;
        while (off + 4 <= bytes.length) {
            if (bytes[off] !== 0xFF) { off++; continue; }
            const marker = bytes[off + 1];
            if (marker === 0xD8 || marker === 0xD9 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { off += 2; continue; }
            if (marker === 0xDA) break;
            const len = dv.getUint16(off + 2);
            if (len < 2) break;
            if (marker === 0xE1 && len >= 10) {
                let ok = true;
                for (let i = 0; i < 6; i++) if (bytes[off + 4 + i] !== 'Exif\0\0'.charCodeAt(i)) { ok = false; break; }
                if (ok) return { start: off, total: 2 + len };
            }
            off += 2 + len;
        }
        return null;
    }

    // tiff: 'Exif\0\0' 之后的字节。就地改,失败返回 false。
    function patchTiff(tiff, stripGps) {
        if (tiff.length < 8) return false;
        const be = tiff[0] === 0x4D && tiff[1] === 0x4D;
        const le = tiff[0] === 0x49 && tiff[1] === 0x49;
        if (!be && !le) return false;
        const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
        const u16 = (o) => be ? dv.getUint16(o, false) : dv.getUint16(o, true);
        const u32 = (o) => be ? dv.getUint32(o, false) : dv.getUint32(o, true);
        const w16 = (o, v) => be ? dv.setUint16(o, v, false) : dv.setUint16(o, v, true);
        const w32 = (o, v) => be ? dv.setUint32(o, v, false) : dv.setUint32(o, v, true);
        if (u16(2) !== 0x2A) return false;
        const ifd0 = u32(4);
        if (ifd0 + 2 > tiff.length) return false;
        const n = u16(ifd0), entAt = ifd0 + 2;
        if (entAt + n * 12 + 4 > tiff.length) return false;

        let oriValAt = -1, gpsEnt = -1;
        for (let i = 0; i < n; i++) {
            const eo = entAt + i * 12, tag = u16(eo);
            if (tag === 0x0112 && u16(eo + 2) === 3 && u32(eo + 4) >= 1) oriValAt = eo + 8;
            else if (tag === 0x8825 && gpsEnt < 0) gpsEnt = eo;
        }
        if (oriValAt >= 0) w16(oriValAt, 1);           // a. Orientation = 1
        w32(entAt + n * 12, 0);                        // b. IFD1 不可达

        if (stripGps && gpsEnt >= 0) {
            const gpsOff = u32(gpsEnt + 8);
            if (gpsOff > 0 && gpsOff + 2 <= tiff.length) {
                const gm = u16(gpsOff);
                if (gpsOff + 2 + gm * 12 + 4 <= tiff.length) {
                    const sizeMap = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
                    for (let i = 0; i < gm; i++) {
                        const eo = gpsOff + 2 + i * 12;
                        const usize = sizeMap[u16(eo + 2)];
                        if (!usize) continue;
                        const dataLen = usize * u32(eo + 4);
                        if (dataLen > 4) {
                            const vo = u32(eo + 8);
                            if (vo > 0 && dataLen <= tiff.length - vo) tiff.fill(0, vo, vo + dataLen);
                        }
                    }
                    tiff.fill(0, gpsOff, gpsOff + 2 + gm * 12 + 4);
                }
            }
            // c2. 删 IFD0 的 GPS 指针:计数-1,后续条目与 next 指针前移 12 字节
            w16(ifd0, n - 1);
            const from = gpsEnt + 12;
            const len = (entAt + n * 12 + 4) - from;
            if (len > 0) tiff.copyWithin(gpsEnt, from, from + len);
            tiff.fill(0, entAt + (n - 1) * 12 + 4, entAt + n * 12 + 4);
        }
        return true;
    }

    function concat() {
        let n = 0;
        for (let i = 0; i < arguments.length; i++) n += arguments[i].length;
        const out = new Uint8Array(n);
        let p = 0;
        for (let i = 0; i < arguments.length; i++) { out.set(arguments[i], p); p += arguments[i].length; }
        return out;
    }
    function stripExistingExif(bytes) {
        let out = bytes;
        for (let guard = 0; guard < 8; guard++) {
            const seg = findExifSegment(out);
            if (!seg) return out;
            out = concat(out.subarray(0, seg.start), out.subarray(seg.start + seg.total));
        }
        return out;
    }

    // 主入口:把原图 APP1 段移植进成品 jpegBytes。
    // app1 = exif.js exifApp1() 返回的 Uint8Array;stripGps 默认 true。
    // 任何失败/非 JPEG/无 APP1 → 返回原字节。
    function applyExifToJpeg(jpegBytes, app1, stripGps) {
        try {
            if (!isJpeg(jpegBytes) || !app1 || app1.length < 16) return jpegBytes;
            // 复制一份再改:tiff 手术会就地写,不能污染原图缓存里的 APP1
            const seg = new Uint8Array(app1.slice());
            const tiff = seg.subarray(10);            // 跳 FF E1 + 长度(2) + 'Exif\0\0'(6)
            if (!patchTiff(tiff, stripGps !== false)) return jpegBytes;
            const base = stripExistingExif(jpegBytes);
            return concat(base.subarray(0, 2), seg, base.subarray(2));
        } catch (_) { return jpegBytes; }
    }

    window.QfsExifWrite = { applyExifToJpeg, findExifSegment, patchTiff };
})();
