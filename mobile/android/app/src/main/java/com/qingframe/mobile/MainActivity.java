package com.qingframe.mobile;

import android.webkit.ValueCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(android.os.Bundle savedInstanceState) {
        // 本地插件不在 npm 依赖里，cap sync 不会自动生成登记，必须在这里手动注册。
        registerPlugin(QfsAlbumPlugin.class);
        registerPlugin(QfsAppUpdatePlugin.class);
        super.onCreate(savedInstanceState);
    }

    // 手机端的「关弹层 → 收裁剪 → 退回上一页」都做在 Web 层（window.QF_MOBILE_BACK）。
    // 原生只把系统返回键转交给它；Web 层返回 false（已在首页）才交给系统退出。
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        bridge.getWebView().evaluateJavascript(
            "typeof window.QF_MOBILE_BACK === 'function' ? !!window.QF_MOBILE_BACK() : false",
            new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (!"true".equals(value)) {
                        MainActivity.super.onBackPressed();
                    }
                }
            });
    }
}
