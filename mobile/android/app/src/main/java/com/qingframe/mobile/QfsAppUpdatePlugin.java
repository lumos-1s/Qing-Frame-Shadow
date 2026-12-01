package com.qingframe.mobile;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * 应用内更新：下载 APK → 校验 SHA-512 → 交给系统安装器。
 * 目前 APK 用调试签名，无法做「同发布者」校验；SHA-512 保证下载文件完整、
 * 与 version.json 声明的一致。正式签名后再升级为证书比对。
 */
@CapacitorPlugin(name = "QfsAppUpdate")
public class QfsAppUpdatePlugin extends Plugin {

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        String expected = call.getString("sha512");
        String name = call.getString("name", "qingframe-update.apk");
        if (url == null || !url.startsWith("https://")) {
            call.reject("下载地址无效（仅支持 HTTPS）");
            return;
        }
        // 清单缺校验值时连流量都别浪费：先把坏清单挡在下载之前
        if (expected == null || !expected.trim().matches("[0-9a-fA-F]{128}")) {
            call.reject("版本清单未提供有效的 SHA-512，为安全起见不下载");
            return;
        }
        final String want = expected.trim();
        // 文件名来自 JS，去掉路径部分，别让调用方写到缓存目录之外
        name = new File(name == null ? "qingframe-update.apk" : name).getName();
        if (!name.toLowerCase().endsWith(".apk")) name = "qingframe-update.apk";
        final String fileName = name;

        new Thread(() -> {
            final File file = new File(getContext().getCacheDir(), fileName);
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", "QingFrameMobile-Updater");
                int code = conn.getResponseCode();
                if (code != HttpURLConnection.HTTP_OK) throw new IllegalStateException("HTTP " + code);
                long max = 200L * 1024 * 1024;
                long total = 0;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(file)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        total += n;
                        if (total > max) throw new IllegalStateException("安装包超过 200MB");
                        out.write(buf, 0, n);
                    }
                }
                String actual = sha512(file);
                if (!actual.equalsIgnoreCase(want)) {
                    final String msg = "安装包校验失败（SHA-512 不匹配）";
                    getActivity().runOnUiThread(() -> call.reject(msg));
                    return;
                }
                Uri uri = FileProvider.getUriForFile(getContext(),
                        getContext().getPackageName() + ".fileprovider", file);
                JSObject ret = new JSObject();
                ret.put("uri", uri.toString());
                ret.put("sha512", actual);
                getActivity().runOnUiThread(() -> call.resolve(ret));
            } catch (Exception e) {
                final String msg = e.getMessage() == null ? "下载失败" : e.getMessage();
                getActivity().runOnUiThread(() -> call.reject(msg));
            } finally {
                if (conn != null) conn.disconnect();
                // 校验通过的文件要留给 install() 用；其余情况一律删掉半成品
                if (file.exists() && !isVerified(file, want)) {
                    if (!file.delete()) file.deleteOnExit();
                }
            }
        }).start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        String uriText = call.getString("uri");
        if (uriText == null) {
            call.reject("缺少安装包地址");
            return;
        }
        try {
            Uri uri = Uri.parse(uriText);
            // Android 10+ 推荐 ACTION_VIEW；老机型上回退 ACTION_INSTALL_PACKAGE
            Intent intent = installerIntent(Intent.ACTION_VIEW, uri);
            try {
                getContext().startActivity(intent);
            } catch (ActivityNotFoundException e) {
                getContext().startActivity(installerIntent(Intent.ACTION_INSTALL_PACKAGE, uri));
            }
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "无法打开安装器" : e.getMessage());
        }
    }

    private Intent installerIntent(String action, Uri uri) {
        Intent intent = new Intent(action);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.setClipData(ClipData.newRawUri("apk", uri));
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return intent;
    }

    /** 让 JS 读到 APK 的真实版本，避免 build.gradle 与 JS 常量漂移。 */
    @PluginMethod
    public void getVersion(PluginCall call) {
        try {
            PackageInfo pi = getContext().getPackageManager()
                    .getPackageInfo(getContext().getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? pi.getLongVersionCode() : pi.versionCode;
            JSObject ret = new JSObject();
            ret.put("versionName", pi.versionName == null ? "" : pi.versionName);
            ret.put("versionCode", code);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法读取版本号: " + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    /** 用系统浏览器打开发布页，不依赖 WebView 的 target=_blank。 */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) {
            call.reject("链接无效（仅支持 http/https）");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "无法打开浏览器" : e.getMessage());
        }
    }

    private static boolean isVerified(File file, String expected) {
        try {
            return sha512(file).equalsIgnoreCase(expected);
        } catch (Exception e) {
            return false;
        }
    }

    private static String sha512(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-512");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        byte[] digest = md.digest();
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }
}
