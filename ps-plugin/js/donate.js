'use strict';
// 打赏：和桌面端同一套内容（两张收款码 + 作者 + 两个外链），
// 只是把「设置里的打赏 tab」换成面板里的弹层——面板只有 320px 宽，没有设置页签可挂。
// 作者名、文案、收款码写死在 index.html 里，这里只管交互：
//   打开/关闭弹层、点二维码放大、外链交给系统浏览器。
(function () {
    // 外链：CEP 里用 cep.util 调系统默认浏览器；测试环境走 qfMockHost.openExternal 记录。
    function openExternal(url) {
        if (!url) return false;
        try {
            if (window.qfMockHost && typeof window.qfMockHost.openExternal === 'function') {
                window.qfMockHost.openExternal(url);
                return true;
            }
            if (typeof cep !== 'undefined' && cep.util
                && typeof cep.util.openURLInDefaultBrowser === 'function') {
                cep.util.openURLInDefaultBrowser(url);
                return true;
            }
        } catch (_) { /* 落到 window.open 兜底 */ }
        try { window.open(url, '_blank', 'noopener'); return true; } catch (_) { return false; }
    }

    function init() {
        const sheet = document.getElementById('donatePanel');
        const openBtn = document.getElementById('btnDonate');
        const zoom = document.getElementById('donateZoom');
        if (!sheet || !openBtn || !zoom) return;
        const sheetClose = document.getElementById('donateClose');
        const zoomImg = document.getElementById('donateZoomImg');
        const zoomCap = document.getElementById('donateZoomCap');
        const zoomClose = document.getElementById('donateZoomClose');
        let sheetReturn = null;
        let zoomReturn = null;

        function openSheet() {
            sheetReturn = openBtn;
            sheet.hidden = false;
            if (sheetClose) sheetClose.focus({ preventScroll: true });
        }

        function closeSheet() {
            if (sheet.hidden) return;
            closeZoom(false);
            sheet.hidden = true;
            const back = sheetReturn;
            sheetReturn = null;
            if (back && document.contains(back)) back.focus({ preventScroll: true });
        }

        function openZoom(btn) {
            const img = btn.querySelector('img');
            if (!img) return;
            zoomReturn = btn;
            zoomImg.src = img.currentSrc || img.src;
            zoomImg.alt = img.alt || '收款码';
            zoomCap.textContent = (img.alt || '收款码') + ' · 截图保存或直接对着屏幕扫';
            zoom.hidden = false;
            if (zoomClose) zoomClose.focus({ preventScroll: true });
        }

        function closeZoom(restore) {
            if (zoom.hidden) return;
            zoom.hidden = true;
            zoomImg.removeAttribute('src');
            if (restore === false) return;
            const back = zoomReturn;
            zoomReturn = null;
            if (back && document.contains(back)) back.focus({ preventScroll: true });
        }

        openBtn.addEventListener('click', openSheet);
        if (sheetClose) sheetClose.addEventListener('click', closeSheet);
        sheet.addEventListener('click', (e) => {
            if (e.target === sheet) { closeSheet(); return; }
            const qr = e.target.closest('[data-donate-zoom]');
            if (qr) { openZoom(qr); return; }
            const ext = e.target.closest('[data-donate-ext]');
            if (ext && ext.dataset.donateExt) openExternal(ext.dataset.donateExt);
        });
        if (zoomClose) zoomClose.addEventListener('click', () => closeZoom());
        zoom.addEventListener('click', (e) => { if (e.target === zoom) closeZoom(); });

        // 捕获阶段先吃掉 Esc / Tab：放大层开着先关放大层，再按一次才关弹层；
        // 不拦住的话 main.js 的全局 Esc（取消套用）会跟着一起触发。
        document.addEventListener('keydown', (e) => {
            if (!zoom.hidden) {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    closeZoom();
                    return;
                }
                if (e.key === 'Tab') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (zoomClose) zoomClose.focus({ preventScroll: true });
                }
                return;
            }
            if (!sheet.hidden && e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeSheet();
            }
        }, true);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
