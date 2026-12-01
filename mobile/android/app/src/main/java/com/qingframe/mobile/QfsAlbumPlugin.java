package com.qingframe.mobile;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * 一键存相册：直接接收图片字节，写入系统 MediaStore。
 * 不依赖前端先写缓存再用 file:// URI 读取——那条路在部分机型上读不到私有文件。
 */
@CapacitorPlugin(name = "QfsAlbum")
public class QfsAlbumPlugin extends Plugin {

    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("name", "qingframe.jpg");
        String mime = call.getString("mime", "");
        if (mime == null || mime.isEmpty()) mime = mimeOf(name);

        byte[] bytes;
        String data = call.getString("data");
        if (data != null && !data.isEmpty()) {
            try {
                // 兼容带 data URI 前缀与纯 base64 两种写法
                String pure = data.contains(",") ? data.substring(data.indexOf(',') + 1) : data;
                bytes = Base64.decode(pure, Base64.DEFAULT);
            } catch (Exception e) {
                call.reject("图片数据解码失败: " + safeMsg(e));
                return;
            }
        } else {
            String uriText = call.getString("uri");
            if (uriText == null) {
                call.reject("缺少导出文件数据");
                return;
            }
            try {
                ContentResolver cr0 = getContext().getContentResolver();
                InputStream in0 = cr0.openInputStream(Uri.parse(uriText));
                if (in0 == null) {
                    call.reject("导出文件不可读: " + uriText);
                    return;
                }
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf0 = new byte[64 * 1024];
                int n0;
                while ((n0 = in0.read(buf0)) > 0) bos.write(buf0, 0, n0);
                in0.close();
                bytes = bos.toByteArray();
            } catch (Exception e) {
                call.reject("读取导出文件失败: " + safeMsg(e));
                return;
            }
        }
        if (bytes.length == 0) {
            call.reject("导出文件为空");
            return;
        }

        ContentResolver cr = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
        values.put(MediaStore.Images.Media.MIME_TYPE, mime);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            values.put(MediaStore.Images.Media.RELATIVE_PATH,
                    Environment.DIRECTORY_PICTURES + "/清框影");
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
        }

        Uri dest = null;
        try {
            dest = cr.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (dest == null) {
                call.reject("相册不可写（系统未返回插入地址）");
                return;
            }
            try (InputStream in = new ByteArrayInputStream(bytes);
                 OutputStream out = cr.openOutputStream(dest)) {
                if (out == null) throw new IllegalStateException("系统无法打开相册输出流");
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                out.flush();
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Images.Media.IS_PENDING, 0);
                int updated = cr.update(dest, done, null, null);
                if (updated == 0) {
                    // 清不掉 pending 的条目在相册里不可见，必须当失败处理
                    throw new IllegalStateException("无法完成相册条目（IS_PENDING 清除失败）");
                }
            }
            JSObject ret = new JSObject();
            ret.put("uri", dest.toString());
            ret.put("bytes", bytes.length);
            call.resolve(ret);
        } catch (Exception e) {
            // 写入中途失败：删掉刚插入的半成品，避免相册里出现 0 字节坏图
            if (dest != null) {
                try { cr.delete(dest, null, null); } catch (Exception ignored) {}
            }
            call.reject("保存到相册失败: " + safeMsg(e));
        }
    }

    private static String mimeOf(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".webp")) return "image/webp";
        return "image/jpeg";
    }

    private static String safeMsg(Exception e) {
        String m = e.getMessage();
        return (m == null || m.isEmpty()) ? e.getClass().getSimpleName() : m;
    }
}
