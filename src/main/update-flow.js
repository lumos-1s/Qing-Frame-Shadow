'use strict';

/**
 * 自动更新的「先检查、再下载」状态机（纯逻辑，不依赖 Electron，便于单测）。
 *
 * electron-updater 的 downloadUpdate() 要求之前成功 checkForUpdates() 过（内部存了 updateInfo），
 * 否则直接抛 "Please check update first"。但渲染层的「重试」按钮在「启动检查失败/超时」时
 * 走的仍是下载通道（那时还没有任何可用新版信息）——所以下载前必须先过 ensureReady() 补一次检查：
 *   - 补检查失败（超时/网络）→ 返回 {ok:false, message}，绝不把底层英文报错甩给用户；
 *   - 补检查发现已是最新 → 返回 {ok:false, latest:true}，让 UI 收掉横幅并提示已是最新；
 *   - 只有确认有新版后才放行下载。
 *
 * 另外下载异常一律折成 {ok:false, message} 返回，不让 IPC 裸抛到渲染层弹「异步错误」。
 */

// 原始 feed 报错(JSON 解析栈)对用户不可读,推给 UI 时换成一句网络提示;日志仍保留原文
function friendlyUpdateError(msg) {
    const m = String(msg || '');
    if (/please check update first/i.test(m)) {
        // electron-updater 在没拿到 updateInfo 时调 downloadUpdate 的报错，不是给用户看的
        return '尚未获取到可用更新，请先检查更新';
    }
    if (m.includes('Cannot parse releases feed') || m.includes('Unable to find latest version') || m.includes('ERR_UPDATER_INVALID_RELEASE_FEED')) {
        return '无法连接更新源（Gitee / GitHub / 镜像均不可用）。请检查系统代理后重试，或手动下载新版';
    }
    // Chromium / Node 的网络底层错误（net::ERR_CONNECTION_REFUSED、ENOTFOUND 等）不直接展示给用户
    if (/net::ERR_|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|getaddrinfo/i.test(m)) {
        return '无法连接更新源（网络或系统代理可能不可用），请检查网络后重试';
    }
    return m || '网络异常';
}

/**
 * @param {{ check: () => Promise<any>, timeout: (p: Promise<any>, ms: number, label: string) => Promise<any>, timeoutMs: number, timeoutLabel: string }} opts
 */
function createUpdateFlow(opts) {
    const check = opts && opts.check;
    const timeout = opts && opts.timeout;
    const timeoutMs = opts && opts.timeoutMs;
    const timeoutLabel = (opts && opts.timeoutLabel) || '检查更新';
    let ready = false;   // 是否已成功检查到可用新版
    let inFlight = false; // 测速+下载+自动重试全程只允许一个在飞
    return {
        get ready() { return ready; },
        get inFlight() { return inFlight; },
        // 每次发起检查前调用：上一次的「已确认有新版」作废
        beginCheck() { ready = false; },
        markAvailable() { ready = true; },
        markNotAvailable() { ready = false; },
        // 下载前置：手上没有可下载的新版时先补一次检查
        async ensureReady() {
            if (ready) return { ok: true };
            try {
                await timeout(check(), timeoutMs, timeoutLabel);
            } catch (e) {
                return { ok: false, message: friendlyUpdateError(e && e.message) };
            }
            if (!ready) return { ok: false, latest: true, message: '当前已是最新版本，无需下载' };
            return { ok: true };
        },
        // 单飞锁：已有下载在飞时返回 false（防连点）
        tryBeginDownload() {
            if (inFlight) return false;
            inFlight = true;
            return true;
        },
        endDownload() { inFlight = false; },
        // 下载异常统一折成结果对象，并把 ready 作废（下次重试重新检查）
        fail(e) {
            ready = false;
            return { ok: false, message: friendlyUpdateError(e && e.message) };
        }
    };
}

module.exports = { friendlyUpdateError, createUpdateFlow };
