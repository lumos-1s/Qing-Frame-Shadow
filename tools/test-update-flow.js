// 自动更新「先检查、再下载」时序守卫回归（纯 Node，不需要 Electron）：
// 用法：node tools/test-update-flow.js
//
// 复现的线上问题：启动检查失败/超时后，横幅显示「检查更新失败 … 重试」；
// 用户点「重试」时渲染层走的是下载通道，主进程直接 updater.downloadUpdate()，
// electron-updater 因内部还没有 updateInfo 抛出 "Please check update first"，
// 既把横幅改成这句英文，又让 IPC 裸抛到渲染层弹「异步错误」。
'use strict';

const { friendlyUpdateError, createUpdateFlow } = require('../src/main/update-flow');

const failures = [];
let total = 0;
function check(ok, label, extra) {
    total++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) failures.push(`${label}${extra ? ': ' + extra : ''}`);
}

const withTimeout = (p, ms, label) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时`)), ms);
    Promise.resolve(p).then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

// ── A：报错文案 ──
check(/可用更新/.test(friendlyUpdateError('Please check update first')) && !/Please/.test(friendlyUpdateError('Please check update first')),
    'A1 "Please check update first" 不再原样透给用户');
check(/GitHub 更新源/.test(friendlyUpdateError('Cannot parse releases feed')), 'A2 feed 解析错误换成网络提示');
check(friendlyUpdateError('') === '网络异常' && friendlyUpdateError(null) === '网络异常', 'A3 空错误回落「网络异常」');
check(friendlyUpdateError('HTTP 500') === 'HTTP 500', 'A4 其它错误原样透传');

// ── B：模拟 electron-updater 的严格行为 ──
function makeUpdater(opts) {
    const o = opts || {};
    let hasInfo = false;
    const state = { checks: 0, downloads: 0 };
    return {
        state,
        emitAvailable(flow) { hasInfo = true; flow.markAvailable(); },
        async checkForUpdates() {
            state.checks++;
            if (o.checkHangs) return new Promise(() => {});
            if (o.checkRejects) throw new Error(o.checkError || 'Cannot parse releases feed');
            if (o.hasUpdate) hasInfo = true;
            else hasInfo = false;
        },
        async downloadUpdate() {
            state.downloads++;
            if (!hasInfo) throw new Error('Please check update first');
            if (o.downloadRejects) throw new Error(o.downloadError || 'net::ERR_CONNECTION_RESET');
        }
    };
}
function wire(up, o) {
    const opts = o || {};
    return createUpdateFlow({
        check: async () => {
            await up.checkForUpdates();
            if (opts.hasUpdate && up.state.checks > 0 && !up._notified) {
                up._notified = true;
                flow.markAvailable();
            }
        },
        timeout: withTimeout,
        timeoutMs: opts.timeoutMs || 200,
        timeoutLabel: '检查更新'
    });
}
let flow;
function make(opts) {
    const up = makeUpdater(opts);
    flow = wire(up, opts);
    return up;
}

(async () => {
    // ── C：复现线上场景：启动检查失败（ready=false、无 updateInfo），点「重试」 ──
    {
        const up = make({ hasUpdate: true });
        flow.beginCheck();
        // 启动检查失败（网络），没有任何 available 事件
        const r = await flow.ensureReady();
        check(r.ok === true && flow.ready === true, 'C1 没检查成功过时，下载前自动补一次检查并拿到新版', JSON.stringify(r));
        await up.downloadUpdate();
        check(up.state.checks === 1 && up.state.downloads === 1, 'C2 不再触发 Please check update first，下载正常开始',
            `checks=${up.state.checks} downloads=${up.state.downloads}`);
    }

    // ── D：补检查发现已是最新 → 不下载，返回 latest 让 UI 收掉横幅 ──
    {
        const up = make({ hasUpdate: false });
        const r = await flow.ensureReady();
        check(r.ok === false && r.latest === true && /已是最新/.test(r.message), 'D1 已是最新版本时返回 latest', JSON.stringify(r));
        check(up.state.downloads === 0, 'D2 已是最新版本时不会再去下载');
    }

    // ── E：补检查失败（网络）→ 折成结果对象，不抛异常 ──
    {
        const up = make({ checkRejects: true });
        let threw = false;
        let r;
        try { r = await flow.ensureReady(); } catch (_) { threw = true; }
        check(!threw && r && r.ok === false && /GitHub 更新源/.test(r.message), 'E1 检查失败折成可读提示，不裸抛', JSON.stringify(r));
        check(up.state.downloads === 0, 'E2 检查失败不进入下载');
    }

    // ── F：补检查超时 → 同上 ──
    {
        const up = make({ checkHangs: true, timeoutMs: 40 });
        const r = await flow.ensureReady();
        check(r && r.ok === false && /超时/.test(r.message), 'F1 检查超时折成可读提示', JSON.stringify(r));
        check(up.state.downloads === 0, 'F2 超时不进入下载');
    }

    // ── G：已经检查到新版时不再重复检查 ──
    {
        const up = make({ hasUpdate: true });
        flow.beginCheck();
        await up.checkForUpdates();
        flow.markAvailable();
        const r = await flow.ensureReady();
        check(r.ok === true && up.state.checks === 1, 'G1 已有可用新版时直接放行，不重复检查', `checks=${up.state.checks}`);
    }

    // ── H：单飞锁 ──
    {
        make({ hasUpdate: true });
        check(flow.tryBeginDownload() === true, 'H1 空档时允许开始下载');
        check(flow.tryBeginDownload() === false, 'H2 下载在飞时拒绝连点');
        flow.endDownload();
        check(flow.tryBeginDownload() === true, 'H3 结束后允许再次下载');
        flow.endDownload();
        check(flow.inFlight === false, 'H4 结束后 inFlight 复位');
    }

    // ── I：下载异常折成结果对象，并作废 ready（下次重试重新检查） ──
    {
        const up = make({ hasUpdate: true, downloadRejects: true });
        flow.beginCheck();
        await up.checkForUpdates();
        flow.markAvailable();
        let threw = false;
        let r;
        try {
            const ok = await flow.ensureReady();
            if (!ok.ok) throw new Error('unexpected');
            await up.downloadUpdate();
        } catch (e) {
            r = flow.fail(e);
        }
        check(!threw && r && r.ok === false && /ERR_CONNECTION_RESET/.test(r.message), 'I1 下载异常折成 {ok:false,message}', JSON.stringify(r));
        check(flow.ready === false, 'I2 下载异常后 ready 作废，下次重试会重新检查');
    }

    // ── J：beginCheck 会让旧的可用状态作废 ──
    {
        make({ hasUpdate: true });
        flow.markAvailable();
        check(flow.ready === true, 'J1 available 后 ready=true');
        flow.beginCheck();
        check(flow.ready === false, 'J2 重新发起检查时旧状态作废');
        flow.markAvailable();
        flow.markNotAvailable();
        check(flow.ready === false, 'J3 not-available 后 ready=false');
    }

    // ── K：主进程/渲染层的接线守卫 ──
    // main/index.js 不能在纯 Node 里加载（依赖 Electron app 生命周期），
    // 这几条用源码断言防止「检查→下载→完成事件」链条被改断。
    const fs = require('fs');
    const path = require('path');
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.js'), 'utf8');
    const rendererSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'js', 'app-export.js'), 'utf8');
    check(/updateFlow\.ensureReady\(\)/.test(mainSrc) && /await updater\.downloadUpdate\(\)/.test(mainSrc),
        'K1 下载前仍经过 ensureReady 守卫');
    check(/await downloadUpdatePackage\(configured\)/.test(mainSrc)
        && /await rankSources\(original, mirrors\)/.test(mainSrc)
        && /await downloadVerified\(\{/.test(mainSrc),
        'K2 多源下载分支存在（测速排序 + 校验下载 + 失败回退直连）');
    check(/pushUpdater\('downloaded'/.test(mainSrc)
        && /handleIpc\('pending-update'/.test(mainSrc)
        && /readDownloadMeta\(\)/.test(mainSrc),
        'K3 自定义下载完成会补发 downloaded 事件，且重启后能恢复已下载安装包');
    check(!/api\.startUpdateDownload\(\);/.test(rendererSrc), 'K4 渲染层不再裸调 startUpdateDownload（必须接住 Promise）');
    check(/please check update first/i.test(mainSrc) || /friendlyUpdateError/.test(mainSrc),
        'K5 主进程保留了可读错误映射');

    console.log('─'.repeat(60));
    console.log(failures.length ? `FAILED ${failures.length}/${total}` : `全部通过（${total} 项）`);
    process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
