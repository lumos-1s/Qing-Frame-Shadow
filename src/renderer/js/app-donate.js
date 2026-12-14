'use strict';
// 打赏页：二维码点开放大 + 外链打开。
// 作者名、说明与两张收款码都写死在 index.html（静态内容，不走配置），
// 这里只负责交互，改文案/换图都不用碰脚本。
(function () {
    function init() {
        const panel = document.getElementById('settingsPanelDonate');
        const zoom = document.getElementById('donateZoom');
        if (!panel || !zoom) return;
        const zoomImg = document.getElementById('donateZoomImg');
        const zoomCap = document.getElementById('donateZoomCap');
        const closeBtn = document.getElementById('donateZoomClose');
        let returnFocus = null;

        function openZoom(btn) {
            const img = btn.querySelector('img');
            if (!img) return;
            returnFocus = btn;
            zoomImg.src = img.currentSrc || img.src;
            zoomImg.alt = img.alt || '收款码';
            zoomCap.textContent = (img.alt || '收款码') + ' · 截图保存或直接对着屏幕扫';
            zoom.hidden = false;
            closeBtn.focus({ preventScroll: true });
        }

        function closeZoom() {
            if (zoom.hidden) return;
            zoom.hidden = true;
            zoomImg.removeAttribute('src');
            const back = returnFocus;
            returnFocus = null;
            if (back && document.contains(back)) back.focus({ preventScroll: true });
        }

        panel.addEventListener('click', (e) => {
            const qr = e.target.closest('[data-donate-zoom]');
            if (qr) { openZoom(qr); return; }
            const ext = e.target.closest('[data-donate-ext]');
            if (ext && ext.dataset.donateExt) {
                if (window.App && typeof App.openExternal === 'function') App.openExternal(ext.dataset.donateExt);
                else if (window.qingframe && window.qingframe.openExternal) window.qingframe.openExternal(ext.dataset.donateExt);
            }
        });
        closeBtn.addEventListener('click', closeZoom);
        zoom.addEventListener('click', (e) => { if (e.target === zoom) closeZoom(); });

        // 放大层开着时先吃掉 Esc / Tab。捕获阶段拦：设置弹窗自己也在 document 上听 Esc，
        // 不拦住的话按一下会把放大层和整层设置一起关掉。
        document.addEventListener('keydown', (e) => {
            if (zoom.hidden) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeZoom();
                return;
            }
            if (e.key === 'Tab') {
                e.preventDefault();
                e.stopPropagation();
                closeBtn.focus({ preventScroll: true });
            }
        }, true);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
