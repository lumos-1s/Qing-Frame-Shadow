// 启动页面:填充加载进度文案,三路资源(预设/标志/纹理)就绪后淡出
window.App = Object.assign(window.App || {}, {
    // 由 init() 调用一次,注入开始文案并兜底 8 秒强制放行(避免加载异常时卡死)
    initSplash() {
        this._splashDone = false;
        this._splashEl = document.getElementById('splash');
        const st = document.getElementById('splashStatus');
        this._splashStatusEl = st;
        if (st) st.textContent = '正在启动…';
        // 版本号走 IPC 异步取，慢一拍也无所谓：它只是右下角一行小注脚，
        // 取不到就留空，绝不为它拖慢启动。
        const ver = document.getElementById('splashVer');
        const api = window.qingframe;
        if (ver && api && api.getAppInfo) {
            Promise.resolve(api.getAppInfo())
                .then((info) => { if (info && info.version) ver.textContent = 'v' + info.version; })
                .catch(() => { /* 取不到不显示 */ });
        }
        // 加载兜底:8 秒内无论如何都撤掉启动页
        this._splashFailSafe = setTimeout(() => this.teardownSplash(), 8000);
    },

    // 更新启动页状态文案(用于各加载阶段)
    splashStatus(msg) {
        if (this._splashStatusEl && msg != null) this._splashStatusEl.textContent = msg;
    },

    // 每个异步加载任务完成时调用一次(预设/标志/纹理共 3 次),全部就绪后收起启动页
    splashTick() {
        this._splashTasks = (this._splashTasks || 0) + 1;
        if (this._splashTasks >= 3) this.teardownSplash();
    },

    // 全部资源就绪后调用:淡出并移除启动页
    teardownSplash() {
        if (this._splashDone) return;
        this._splashDone = true;
        clearTimeout(this._splashFailSafe);
        const el = this._splashEl;
        this._splashEl = null;
        if (!el || !el.parentNode) return;
        el.classList.add('splash-hide');
        // 交叉溶解：启动层淡出 0.34s 的同时主界面上浮 0.48s。
        // 直接切会"啪"地跳一屏，这几百毫秒换的是第一印象的完整度。
        const appEl = document.getElementById('app');
        if (appEl) appEl.classList.add('splash-in');
        // 380ms > opacity 过渡 340ms：等它真的透明了再摘节点，否则会闪一下底板
        setTimeout(() => {
            if (el.parentNode) el.parentNode.removeChild(el);
            // 入场动画只跑一次，跑完把 class 摘掉，免得以后任何重排都被它拖住
            setTimeout(() => { if (appEl) appEl.classList.remove('splash-in'); }, 520);
        }, 380);
    }
});