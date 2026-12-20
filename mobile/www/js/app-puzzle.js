// 拼图模块：拼图页签 + 拼图画布交互 + 拼图导出 —— 从 app.js 拆分
window.App = Object.assign(window.App || {}, {
    /* ══ 忙碌提示 ══
       拼图导出是这条链上唯一真的好慢的一步：4000px 整图合成 + JPEG 编码，
       实测 694ms。这期间界面一帧都不动，用户会以为点空了。
       做法：先把提示画上屏（两帧 rAF 保证已 paint），再干活，干完撤掉。
       返回 Promise，调用方 await 它即可；不 await 也能用（返回值丢弃）。
       注意：绝不要把「改模板」的操作包进来 —— 延迟两帧执行期间模板引用可能
       被别的路径换掉（实测 switchTab 会），写入就会落进孤儿对象、画面全空。 */
    busyRun(label, fn) {
        const prog = this.dom && this.dom.importProgress;
        const paint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        if (!prog) return Promise.resolve().then(fn);
        if (this._busyOn) return Promise.resolve().then(fn);
        this._busyOn = true;
        // 这条进度条没有真实百分比（不知道编码还剩多久），走不确定动画：
        // 会动的滑块才说明程序没死，一个钉死的 34% 反而像卡住了。
        this._hintToken = 0;
        this._hintShown = false;
        prog.classList.add('indeterminate');
        if (this.dom.importProgressText) this.dom.importProgressText.textContent = label;
        prog.style.transition = 'opacity .18s ease';
        prog.style.opacity = '0';
        prog.style.display = 'flex';
        requestAnimationFrame(() => { prog.style.opacity = '1'; });
        return paint().then(async () => {
            try { return await fn(); }
            finally {
                prog.style.opacity = '0';
                setTimeout(() => {
                    prog.style.display = 'none';
                    prog.style.opacity = '';
                    prog.classList.remove('indeterminate');
                    this._busyOn = false;
                }, 200);
            }
        });
    },

    /* ══ 拼图准备提示 ══
       进拼图页 / 换版式 / 一键铺满时，真正花时间的是「给每张照片建绘制代理」
       （createImageBitmap 走浏览器内部线程，主线程其实空闲）。问题是这期间画面
       停在旧状态，用户看到的就是"点了没反应"。

       与 busyRun 的分工：
       - busyRun：同步长任务，必须先 paint 提示再执行（延迟两帧），用于导出。
       - 本方法：调用方本身就是异步的，只负责"显示 / 撤掉"，不改变执行时序。

       防闪烁两条：
       1) 短于 delay 的活儿根本不显示 —— 4 宫格 60ms 就好的操作不该闪一下；
       2) 显示过的至少停留 minShow —— 否则一闪而过比不提示更让人分心。 */
    puzzleBusyHint(label, opts) {
        const prog = this.dom && this.dom.importProgress;
        if (!prog) return () => {};
        // 导出占着这条提示（它有自己的文案和更重要的进度）：让位，别抢
        if (this._busyOn) return () => {};
        const delay = (opts && opts.delay != null) ? opts.delay : 140;
        const minShow = (opts && opts.minShow != null) ? opts.minShow : 420;
        const token = (this._hintToken || 0) + 1;
        this._hintToken = token;
        let shownAt = 0;
        const timer = setTimeout(() => {
            if (this._hintToken !== token || this._busyOn) return;
            // 导入 / 恢复进度正占着同一条（它有真实百分比，信息更足）：让位
            if (prog.style.display !== 'none' && !this._hintShown) return;
            shownAt = performance.now();
            this._hintShown = true;
            if (this.dom.importProgressText) this.dom.importProgressText.textContent = label;
            prog.classList.add('indeterminate');
            prog.style.transition = 'opacity .18s ease';
            prog.style.opacity = '0';
            prog.style.display = 'flex';
            requestAnimationFrame(() => {
                if (this._hintToken === token) prog.style.opacity = '1';
            });
        }, delay);
        return () => {
            clearTimeout(timer);
            if (this._hintToken !== token) return;   // 已被更新的提示接管
            this._hintToken = 0;
            if (!shownAt) return;                    // 根本没显示过，不用收尾
            if (this._busyOn) { this._hintShown = false; return; }  // 导出接管了
            const wait = Math.max(0, minShow - (performance.now() - shownAt));
            setTimeout(() => {
                if (this._hintToken || this._busyOn) return;   // 期间又被接管
                prog.style.opacity = '0';
                setTimeout(() => {
                    if (this._hintToken || this._busyOn) return;
                    prog.style.display = 'none';
                    prog.style.opacity = '';
                    prog.classList.remove('indeterminate');
                    this._hintShown = false;
                }, 200);
            }, wait);
        };
    },

    // 预热提示的文案：说清"在准备哪个版式、多少格"，比一句"请稍候"有用
    puzzleWarmLabel() {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk) return '正在准备拼图…';
        const n = this.puzzleSlotCount(pk.layout || 'single');
        return `正在准备${this.puzzleLayoutLabel(pk.layout || 'single')} · ${n} 格…`;
    },

    // 「换了一批照片进格子 / 换了版式」之后的渲染入口。
    // 不能直接 scheduleRender：首帧里会给每张照片同步建 canvas 代理
    // （72 张实测 1148ms 同步块，界面整段冻住，看起来就是卡死）。
    // 改走预热：createImageBitmap 在浏览器内部线程建好，期间主线程可响应，
    // 顺便把「正在准备…」的提示画上屏。
    _renderPuzzleHeavy() {
        if (typeof this._warmPuzzleThenRender === 'function') this._warmPuzzleThenRender();
        else this.scheduleRender(true);
    },
    /* ══ 拼图页签 ══ */
    puzzleLayouts() {
        return [
            ['single', '单张'], ['h2', '2·左右'], ['v2', '2·上下'], ['as2', '一大一小'],
            ['h3', '3·横排'], ['v3', '3·竖排'], ['grid4', '4·宫格'], ['as4', '1大3小'],
            ['h4', '4·横排'], ['v4', '4·竖排'], ['grid6', '6·宫格'], ['grid9', '9·宫格'],
            ['flow', '照片墙'], ['collage', '拼贴墙（不规则）'],
        ];
    },

    layoutTypeOf(layout) {
        const map = { single: 0, h2: 1, v2: 2, as2: 3, h3: 4, v3: 5, grid4: 6, as4: 7, h4: 8, v4: 9, grid6: 10, grid9: 11, flow: 12, collage: 13 };
        return map[layout] != null ? map[layout] : 0;
    },

    layoutKeyOf(type) {
        const keys = ['single', 'h2', 'v2', 'as2', 'h3', 'v3', 'grid4', 'as4', 'h4', 'v4', 'grid6', 'grid9', 'flow', 'collage'];
        return (type >= 0 && type < keys.length) ? keys[type] : 'single';
    },

    puzzleLayoutLabel(key) {
        const hit = this.puzzleLayouts().find(([val]) => val === key);
        return hit ? hit[1] : (key || '单张');
    },

    // 布局示意图：12 等分网格，按格子比例画色块。比纯文字按钮更容易一眼选版式。
    puzzleLayoutIcon(val) {
        const areas = {
            single: ['1/1/13/13'],
            h2: ['1/1/13/7', '1/7/13/13'],
            v2: ['1/1/7/13', '7/1/13/13'],
            as2: ['1/1/13/8', '1/8/13/13'],
            h3: ['1/1/13/5', '1/5/13/9', '1/9/13/13'],
            v3: ['1/1/5/13', '5/1/9/13', '9/1/13/13'],
            grid4: ['1/1/7/7', '1/7/7/13', '7/1/13/7', '7/7/13/13'],
            as4: ['1/1/13/8', '1/8/5/13', '5/8/9/13', '9/8/13/13'],
            h4: ['1/1/13/4', '1/4/13/7', '1/7/13/10', '1/10/13/13'],
            v4: ['1/1/4/13', '4/1/7/13', '7/1/10/13', '10/1/13/13'],
            grid6: ['1/1/7/5', '1/5/7/9', '1/9/7/13', '7/1/13/5', '7/5/13/9', '7/9/13/13'],
            grid9: ['1/1/5/5', '1/5/5/9', '1/9/5/13', '5/1/9/5', '5/5/9/9', '5/9/9/13', '9/1/13/5', '9/5/13/9', '9/9/13/13'],
            flow: ['1/1/7/4', '7/1/10/4', '10/1/13/4', '1/4/5/7', '5/4/13/7', '1/7/8/13', '8/7/13/13'],
            collage: ['1/1/6/5', '6/1/10/3', '10/1/13/6', '1/5/4/9', '4/5/9/8', '1/9/7/13', '7/9/13/13'],
        };
        const cells = (areas[val] || areas.single)
            .map(a => `<i style="grid-area:${a}"></i>`)
            .join('');
        return `<span class="pz-layout-ico" aria-hidden="true">${cells}</span>`;
    },

    // 拼图风格：只改间距/圆角/底色/比例，不动每格照片、平移缩放和字幕。
    puzzleStyles() {
        return [
            ['clean', '极简白', { gap: 0, cornerRadius: 0, bgMode: 0, canvasRatio: 'auto', borderColor: 'ffffff' }],
            ['ink', '细黑边', { gap: 12, cornerRadius: 0, bgMode: 0, canvasRatio: 'auto', borderColor: '16181a' }],
            ['blur', '模糊底', { gap: 8, cornerRadius: 3, bgMode: 1, canvasRatio: 'auto', borderColor: 'ffffff' }],
            ['mag', '圆角杂志', { gap: 16, cornerRadius: 7, bgMode: 0, canvasRatio: '4:3', borderColor: 'f2efe8' }],
        ];
    },

    buildPuzzleStyleBtns() {
        const box = this.$('puzzleStyles');
        if (!box) return;
        box.innerHTML = '';
        this.puzzleStyles().forEach(([key, label, cfg]) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'mini-btn pz-style-btn';
            b.dataset.val = key;
            b.textContent = label;
            b.title = `${label}：间距 ${cfg.gap} / 圆角 ${cfg.cornerRadius}% / ${cfg.bgMode ? '模糊照片底' : '纯色底'} / ${cfg.canvasRatio === 'auto' ? '自动比例' : cfg.canvasRatio}`;
            b.setAttribute('aria-pressed', 'false');
            b.addEventListener('click', () => this.applyPuzzleStyle(key));
            box.appendChild(b);
        });
    },

    applyPuzzleStyle(key) {
        if (!this.template) return;
        const hit = this.puzzleStyles().find(s => s[0] === key);
        if (!hit) return;
        this.onSettingCommit();
        const pk = this.template.puzzle || (this.template.puzzle = this.defaultTemplate().puzzle);
        Object.assign(pk, JSON.parse(JSON.stringify(hit[2])));
        this.saveCurrentTemplate();
        this.refreshPuzzleUI();
        this.scheduleRender(true);
        this.setStatus(`已应用拼图风格「${hit[1]}」`);
    },

    // 常用底色色板：白 / 米纸 / 浅灰 / 中灰 / 深灰 / 黑。点一下直接换底色（= 格子分隔线色）
    PZ_BG_SWATCHES: ['#FFFFFF', '#F7F4EC', '#E5E7EB', '#9CA3AF', '#33383B', '#000000'],

    buildPuzzleBgSwatches() {
        const box = this.$ && this.$('puzzleBgSwatches');
        if (!box) return;
        box.textContent = '';
        (this.PZ_BG_SWATCHES || []).forEach((hex) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'canvas-swatch';
            b.dataset.pzBg = hex;
            b.style.background = hex;
            b.title = hex;
            b.setAttribute('aria-label', '底色 ' + hex);
            b.addEventListener('click', () => this.setPuzzleBorderColor(hex));
            box.appendChild(b);
        });
        this._syncPuzzleBgSwatches();
    },

    _syncPuzzleBgSwatches() {
        const pk = this.template && this.template.puzzle;
        const hex = '#' + String((pk && pk.borderColor) || 'ffffff').replace('#', '').toUpperCase();
        if (this.$ && this.$('lblPuzzleBorderHex')) this.$('lblPuzzleBorderHex').textContent = hex;
        const box = this.$ && this.$('puzzleBgSwatches');
        if (!box) return;
        Array.prototype.forEach.call(box.children, (b) => {
            b.classList.toggle('on', String(b.dataset.pzBg || '').toUpperCase() === hex);
        });
    },

    setPuzzleBorderColor(hex) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk) return;
        this.onSettingCommit();
        pk.borderColor = String(hex || '#ffffff').replace('#', '').toLowerCase();
        if (this.$ && this.$('cpPuzzleBorder')) this.$('cpPuzzleBorder').value = '#' + pk.borderColor;
        this._syncPuzzleBgSwatches();
        this.refreshPuzzleStyleHighlight();
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },

    // 画布左上角「退出拼图」：只在拼图页签且拼图真的启用时出现
    updatePuzzleExitEntry() {
        const btn = this.$('btnPuzzleExit');
        if (!btn) return;
        const active = document.querySelector('#inspTabs .tab.active');
        const onPuzzleTab = !!(active && active.dataset.tab === 'puzzle');
        const inPuzzle = !!(onPuzzleTab && this.tplPuzzle && this.tplPuzzle());
        btn.hidden = !inPuzzle;
        // 照片抽屉常驻左轨（P1）：这里不再收掉入口，只更新退出按钮与选中格子操作条
        if (this.updatePuzzleSlotBar) this.updatePuzzleSlotBar();
    },

    // 选中格子浮层：把「双击换图 / 滚轮缩放 / 右键旋转」这些隐藏手势摆到台面上
    updatePuzzleSlotBar() {
        const bar = this.$ && this.$('puzzleSlotBar');
        if (!bar) return;
        const pk = this.tplPuzzle && this.tplPuzzle();
        const active = document.querySelector('#inspTabs .tab.active');
        const onPuzzleTab = !!(active && active.dataset.tab === 'puzzle');
        const i = this._activePuzzleSlot;
        const show = !!(onPuzzleTab && pk && i != null && i >= 0 && i < this.puzzleSlotCount(pk.layout || 'single'));
        bar.hidden = !show;
        if (!show) { bar.classList.remove('is-stuck'); return; }
        const sc = pk.slots[i] || {};
        const hasImg = sc.imageIndex != null || sc.imagePath != null;
        const nm = this.slotImageName ? this.slotImageName(i) : null;
        const title = this.$('psbTitle');
        if (title) {
            const n = this.puzzleSlotCount(pk.layout || 'single');
            title.textContent = `格子 ${i + 1}/${n}` + (nm ? ` · ${nm}` : ' · 空');
            title.title = title.textContent;
        }
        ['psbRotate', 'psbReset', 'psbClear'].forEach(id => {
            const el = this.$(id);
            if (el) el.disabled = !hasImg;
        });
        // 吸顶工具条：滚出原位后加一点阴影，提示它浮在内容上方（滚动监听只绑一次）
        const scroller = bar.closest ? bar.closest('.insp-body') : null;
        if (scroller && !this._slotBarScrollBound) {
            this._slotBarScrollBound = true;
            scroller.addEventListener('scroll', () => {
                const b = this.$ && this.$('puzzleSlotBar');
                if (!b) return;
                if (b.hidden) { b.classList.remove('is-stuck'); return; }
                const sr = scroller.getBoundingClientRect();
                const br = b.getBoundingClientRect();
                const padTop = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
                b.classList.toggle('is-stuck', br.top <= sr.top + padTop + 2);
            }, { passive: true });
        }
    },

    // 照片索引 → 已放入的格子号（1 起）。胶片条角标和左侧照片库共用。
    puzzleUsedImageMap() {
        const map = new Map();
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk) return map;
        const n = this.puzzleSlotCount(pk.layout || 'single');
        for (let i = 0; i < n; i++) {
            const sc = pk.slots && pk.slots[i];
            if (!sc) continue;
            let idx = null;
            if (sc.imageIndex != null) idx = sc.imageIndex;
            else if (sc.imagePath && this.images) idx = this.images.findIndex(x => x.name === sc.imagePath);
            if (idx == null || idx < 0) continue;
            if (!map.has(idx)) map.set(idx, []);
            map.get(idx).push(i + 1);
        }
        return map;
    },

    // 照片抽屉只在「任务态」（拼图 / 设计室）有独立价值：大图点选入格 / 加照片框。
    // 普通编辑时它和底部胶片条做的是同一件事，不再占左轨入口。
    photoDrawerAvailable() {
        const puzzleOn = !!(this.template && this.template.puzzle && this.template.puzzle.enabled);
        const boardOn = typeof this.boardEnabled === 'function' && this.boardEnabled();
        return puzzleOn || boardOn;
    },

    // 同步左轨「照片」入口显隐；任务态被外部关掉（撤销 / 删光照片）时照片抽屉一并退场，
    // 退回进任务前的那个抽屉，避免停在一个已经没有入口的抽屉上。
    syncPhotoDrawerEntry() {
        const avail = this.photoDrawerAvailable();
        const tab = this.$('sideTabPhoto');
        if (tab) tab.hidden = !avail;
        if (!avail && this._sideMode === 'photo') {
            const back = this._sideModeBeforePuzzle || this._sideModeBeforeBoard || 'border';
            this._sideModeBeforePuzzle = null;
            this._sideModeBeforeBoard = null;
            if (typeof this.setSideMode === 'function') this.setSideMode(back, { activateTab: false });
        }
    },

    // 左侧「照片」抽屉：拼图 / 设计室下点照片直接放入（入格 / 加照片框）。
    // 与胶片条共用同一套交互口径：拖拽换序、右键同步 / 删除、Ctrl/Shift 多选、源标记与入格角标。
    renderPhotoLibrary() {
        const grid = this.$('photoLibGrid');
        if (!grid) return;
        const boardOn = typeof this.boardEnabled === 'function' && this.boardEnabled();
        const puzzleOn = !boardOn && !!(typeof this.tplPuzzle === 'function' && this.tplPuzzle());
        const hint = this.$('photoSideHint');
        if (hint) hint.textContent = boardOn
            ? '设计室：点照片加一个照片框；先选中照片框再点就是给它换图。拖照片到画布松手可在落点建框；拖拽换序，右键同步 / 删除。'
            : (puzzleOn
                ? '点照片放进选中格；Ctrl/Shift + 点可勾选多张，再用「一键铺满」按勾选顺序填入。拖拽换序，右键同步 / 删除。'
                : '点照片切换到画布上编辑；Ctrl/Shift + 点可勾选多张。拖拽换序，右键同步 / 删除。');
        const addBtn = this.$('btnPhotoLibAdd');
        if (addBtn) addBtn.title = boardOn ? '导入更多照片，供设计室排版取用' : '导入更多照片到胶片条';
        grid.innerHTML = '';
        // 设计室没有「格子」概念，拼图角标与「已放入第 N 格」的提示都要收掉
        const used = boardOn ? new Map() : this.puzzleUsedImageMap();
        (this.images || []).forEach((im, i) => {
            const card = document.createElement('div');
            card.className = 'photo-lib-item' + (this.image === im ? ' main' : '');
            card.dataset.idx = String(i);
            card.draggable = false;
            const img = document.createElement('img');
            const fresh = !!(im.thumb && im._thumbEl === im.el);
            img.src = fresh ? im.thumb : ((im.el && im.el.src) || '');
            img.alt = im.name || ('照片' + (i + 1));
            img.loading = 'lazy';
            img.draggable = false;
            card.appendChild(img);
            // 同步源 = 当前编辑中的照片（与胶片条同一口径）：批量为多张时标「源」
            const isSrc = this.batchSel.length > 1 && this.image === im;
            if (isSrc) {
                const tag = document.createElement('span');
                tag.className = 'photo-lib-src';
                tag.textContent = '源';
                tag.title = '同步源：当前编辑中的照片（同步时以它的边框为准）';
                card.appendChild(tag);
            }
            const slots = used.get(i) || [];
            if (slots.length) {
                const badge = document.createElement('span');
                badge.className = 'photo-lib-slot';
                badge.textContent = slots.length > 1 ? '×' + slots.length : String(slots[0]);
                card.appendChild(badge);
            }
            card.title = (im.name || ('照片' + (i + 1)))
                + (boardOn ? '（点此加入设计室；已选中照片框时改为替换框内照片）' : (puzzleOn
                    ? (slots.length ? `（已放入第 ${slots.join('、')} 格）` : '（点此放入选中格）')
                    : '（点此切到这张照片）'));
            card.addEventListener('click', e => {
                // 刚拖完一张：pointerup 后紧跟着的 click 不算选图（和胶片条同一口径）
                if (this._thumbDragMoved) { e.stopPropagation(); return; }
                if (e.shiftKey || e.ctrlKey || e.metaKey) { e.stopPropagation(); this.toggleSelect(i); return; }
                // 设计室模式：选中了照片框 = 给选中框换图（保留位置/样式）；没选中 = 在中心加新框。
                // 这里要拦住冒泡，否则 document 的「点画布外清空选择」会把刚选中/新建的框立刻取消。
                if (boardOn) {
                    e.stopPropagation();
                    const picked = (typeof this.boardSelectedFrames === 'function') ? this.boardSelectedFrames() : [];
                    if (picked.length) this.boardReplaceFrameImage(i);
                    else this.boardAddFrame(i);
                    return;
                }
                if (puzzleOn) { this.assignPuzzlePhotoFromStrip(i); return; }
                if (typeof this.selectImage === 'function') this.selectImage(i);
            });
            // 右键菜单：与胶片条同一套同步 / 删除，多选时作用于整批
            card.addEventListener('contextmenu', e => {
                if (typeof this.openPhotoCtxMenu === 'function') this.openPhotoCtxMenu(e, i);
            });
            // 拖拽换序：只改 this.images 的数组位置（reorderImages 会重映射拼图槽位与设计室照片框）
            // 设计室模式另有一条路：拖到画布上松手 = 在落点放一个照片框（带实时预览）。
            card.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                const startX = e.clientX, startY = e.clientY;
                let target = i, dragging = false, dropNorm = null;
                const clearDropPreview = () => {
                    dropNorm = null;
                    if (typeof this.boardHideDropPreview === 'function') this.boardHideDropPreview();
                };
                const onMove = (ev) => {
                    if (!dragging && Math.abs(ev.clientX - startX) < 6 && Math.abs(ev.clientY - startY) < 6) return;
                    if (!dragging) {
                        dragging = true;
                        grid.classList.add('dragging');
                        card.classList.add('dragging');
                        try { card.setPointerCapture(ev.pointerId); } catch (_) { /* 合成事件 */ }
                    }
                    ev.preventDefault();
                    // 设计室：指针进入画布 → 展示落点预览，不再参与抽屉内换序
                    if (boardOn && typeof this.boardDropNorm === 'function') {
                        const norm = this.boardDropNorm(i, ev.clientX, ev.clientY);
                        if (norm) {
                            dropNorm = norm;
                            grid.querySelectorAll('.photo-lib-item.drag-over').forEach(x => x.classList.remove('drag-over'));
                            if (typeof this.boardShowDropPreview === 'function') this.boardShowDropPreview(norm);
                            return;
                        }
                        clearDropPreview();
                    }
                    grid.querySelectorAll('.photo-lib-item.drag-over').forEach(x => x.classList.remove('drag-over'));
                    let over = null;
                    for (const it of grid.querySelectorAll('.photo-lib-item')) {
                        const r = it.getBoundingClientRect();
                        if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
                            over = it; break;
                        }
                    }
                    if (over) {
                        over.classList.add('drag-over');
                        const idx = Number(over.dataset.idx);
                        target = Number.isInteger(idx) && idx >= 0 ? idx : i;
                    } else target = i;
                };
                const onUp = (ev) => {
                    card.removeEventListener('pointermove', onMove);
                    card.removeEventListener('pointerup', onUp);
                    card.removeEventListener('pointercancel', onUp);
                    grid.classList.remove('dragging');
                    card.classList.remove('dragging');
                    grid.querySelectorAll('.photo-lib-item.drag-over').forEach(x => x.classList.remove('drag-over'));
                    // 松手仍在画布内就按最新指针位置再算一次落点；否则沿用拖动中最后的预览位置
                    let finalNorm = dropNorm;
                    if (finalNorm && ev && typeof this.boardDropNorm === 'function') {
                        const upNorm = this.boardDropNorm(i, ev.clientX, ev.clientY);
                        if (upNorm) finalNorm = upNorm;
                    }
                    clearDropPreview();
                    if (!dragging) return;
                    this._thumbDragMoved = true;
                    // click 在 pointerup 之后同步派发，setTimeout(0) 保证它已经过去才复位
                    setTimeout(() => { this._thumbDragMoved = false; }, 0);
                    if (finalNorm && typeof this.boardAddFrameNorm === 'function') {
                        this.boardAddFrameNorm(finalNorm);
                        return;
                    }
                    if (target !== i) this.reorderImages(i, target);
                };
                card.addEventListener('pointermove', onMove);
                card.addEventListener('pointerup', onUp);
                card.addEventListener('pointercancel', onUp);
            });
            grid.appendChild(card);
        });
    },

    // 进拼图页签自动切到照片库，离开时还原用户原来的素材栏模式。
    updatePuzzleSideMode(tabName) {
        const onPuzzle = tabName === 'puzzle' && !!(this.template && this.template.puzzle && this.template.puzzle.enabled);
        if (onPuzzle) {
            if (this._sideMode !== 'photo') {
                this._sideModeBeforePuzzle = this._sideMode || 'border';
                if (this.setSideMode) this.setSideMode('photo', { activateTab: false });
            }
        } else if (this._sideMode === 'photo' && this._sideModeBeforePuzzle) {
            const back = this._sideModeBeforePuzzle;
            this._sideModeBeforePuzzle = null;
            if (this.setSideMode) this.setSideMode(back, { activateTab: false });
        }
        if (this.syncPhotoDrawerEntry) this.syncPhotoDrawerEntry();
    },

    buildPuzzleLayoutBtns() {
        const box = this.$('puzzleLayouts');
        if (!box) return;
        box.innerHTML = '';
        this.puzzleLayouts().forEach(([val, label]) => {
            const b = document.createElement('button');
            b.type = 'button';
            // 照片墙 / 拼贴墙是多图版式：在 4 列网格里各占 2 列、单独收在最后一行
            b.className = 'mini-btn pz-layout-btn' + ((val === 'flow' || val === 'collage') ? ' pz-layout-wide' : '');
            b.dataset.val = val;
            b.title = label;
            b.setAttribute('aria-label', `拼图布局：${label}`);
            b.setAttribute('aria-pressed', 'false');
            b.innerHTML = this.puzzleLayoutIcon(val) + `<span class="pz-layout-name">${label}</span>`;
            b.addEventListener('click', () => {
                const t = this.layoutTypeOf(val);
                // 门槛先问一次：setPuzzleLayout 里再失败的话，撤销步已经压进去了，
                // 会留下一条「撤销了但画面不动」的空记录。
                if (this.puzzleLayoutGate && !this.puzzleLayoutGate(t)) return;
                this.onSettingCommit();
                if (this.setPuzzleLayout(t, true) === false) return;
                this.setStatus(`已启用拼图布局「${label}」`);
            });
            box.appendChild(b);
        });
    },

    // 切换布局：按阅读顺序把已放好的照片重新排进新布局，而不是让它们卡在旧槽位号上。
    // 例：4 宫格 → 9 宫格，旧 4 张应落在新布局的 1–4 格；否则会因为槽位编号/列优先
    // 看起来像"照片全堆在左边一列"。每格自己的缩放/偏移/旋转跟着照片走，字幕也跟图走。
    // 版式门槛：年度照片墙（flow）要够照片数才铺得起来。按钮 / 预设 / 恢复共用同一条规则，
    // 失败时在这里统一说明原因，调用方据此决定要不要继续（别再各自 setStatus 一遍）。
    puzzleLayoutGate(layoutType) {
        if (this.layoutKeyOf(layoutType) !== 'flow') return true;
        const pk = (this.template && this.template.puzzle) || {};
        const min = this.flowMinPhotosOf(pk);
        const have = (this.images || []).length;
        if (have < min) {
            this.setStatus(`年度照片墙至少需要 ${min} 张照片，当前 ${have} 张；先多导入一些再套用`);
            return false;
        }
        return true;
    },

    setPuzzleLayout(layoutType, gated) {
        if (!this.template) return false;
        if (!gated && this.puzzleLayoutGate && !this.puzzleLayoutGate(layoutType)) return false;
        const pk = this.template.puzzle || (this.template.puzzle = this.defaultTemplate().puzzle);
        this.migratePuzzle();
        const oldN = this.puzzleSlotCount(pk.layout || 'single');
        const carried = this.collectPuzzleSlotContent(pk, oldN);
        const oldAxes = pk.axisVals;
        pk.layout = this.layoutKeyOf(layoutType);
        pk.layoutType = layoutType;
        pk.axisVals = oldAxes || {};
        pk.enabled = 1;
        if (pk.layout === 'collage') {
            if (!pk.collageTemplate) pk.collageTemplate = 'c18_976';
            if (pk.collageGap == null) pk.collageGap = 0;
            if (pk.collageBorder == null) pk.collageBorder = 0;
            if (pk.collageCorner == null) pk.collageCorner = 0;
            if (!pk.canvasRatio || pk.canvasRatio === 'auto') pk.canvasRatio = '16:9';
            pk.slotFill = 'cover';
        }
        if (pk.layout === 'flow') {
            if (!pk.flowCount) pk.flowCount = 72;
            if (!pk.flowCols) pk.flowCols = 10;
            if (!pk.flowMinPhotos) pk.flowMinPhotos = 8;
            if (!pk.canvasRatio || pk.canvasRatio === 'auto') pk.canvasRatio = '16:9';
            if (pk.gap == null || pk.gap > 8) pk.gap = 0;
            if (pk.borderColor == null) pk.borderColor = '000000';
            if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
            this.rebuildFlowRects(pk);
        }
        this._puzzleAxisHover = null;
        this.reflowPuzzleSlots(pk, carried.carried, carried.emptyCaps);
        if (pk.layout === 'collage' && this.images && this.images.length) {
            const n = this.puzzleSlotCount('collage');
            const seen = new Set();
            const picked = [];
            (this.batchSel || []).forEach((i) => {
                if (i >= 0 && i < this.images.length && !seen.has(i)) { seen.add(i); picked.push(i); }
            });
            for (let i = 0; i < this.images.length; i++) if (!seen.has(i)) picked.push(i);
            for (let i = 0; i < n; i++) {
                pk.slots[i] = { imageIndex: picked[i % picked.length], fillMode: 'cover', zoom: 100, offsetX: 0, offsetY: 0 };
            }
        }
        this.reconcilePuzzleCaptions(pk);
        // 布局按钮只管版式：以前这里会吃掉胶片条勾选并把所有格子重填一遍，
        // 和「一键铺满 / 补满空位」语义重叠，用户分不清。填图统一走那两个显式按钮。
        this.saveCurrentTemplate();
        this.switchTab('puzzle');     // 切页签里已经走预热（会显示「正在准备…」）
        this.refreshPuzzleUI();
        this.buildThumbnails();
        this._renderPuzzleHeavy();    // 预热进行中时这里只是补一次渲染请求
        return true;
    },

    // 收集当前布局里"有图"的格子（连同该格字幕），用于换布局时按顺序重排。
    // 没图的格子如果挂了字幕，先按原下标存着；重排后那个位置仍然空着就放回去。
    collectPuzzleSlotContent(pk, oldN) {
        const carried = [];
        const emptyCaps = {};
        for (let i = 0; i < oldN; i++) {
            const sc = pk.slots && pk.slots[i];
            const cap = pk.captions && pk.captions[i];
            if (sc && (sc.imageIndex != null || sc.imagePath != null)) {
                carried.push({
                    sc: JSON.parse(JSON.stringify(sc)),
                    cap: cap ? JSON.parse(JSON.stringify(cap)) : null,
                });
            } else if (cap) {
                emptyCaps[i] = JSON.parse(JSON.stringify(cap));
            }
        }
        return { carried, emptyCaps };
    },

    // 把收集到的格子按 0..n-1 顺序写回新布局；超出新布局数量的照片仍留在胶片条。
    reflowPuzzleSlots(pk, carried, emptyCaps) {
        const n = this.puzzleSlotCount(pk.layout || 'single');
        const nextSlots = {};
        const nextCaps = {};
        const filled = new Set();
        carried.slice(0, n).forEach((entry, i) => {
            nextSlots[i] = entry.sc;
            if (entry.cap) nextCaps[i] = entry.cap;
            filled.add(i);
        });
        Object.keys(emptyCaps || {}).forEach(k => {
            const i = parseInt(k, 10);
            if (i >= 0 && i < n && !filled.has(i) && !nextCaps[i]) nextCaps[i] = emptyCaps[k];
        });
        pk.slots = nextSlots;
        pk.captions = nextCaps;
        this.ensurePuzzleSlotsCount(pk);
    },

    // 兼容旧模型:补 layoutType/axisVals/gapCaptions,并把旧 slots 数组升级为 dict
    migratePuzzle() {
        const pk = this.template.puzzle;
        if (!pk) return;
        if (pk.layoutType == null) pk.layoutType = this.layoutTypeOf(pk.layout || 'single');
        if (!pk.slots) pk.slots = {};
        if (pk.axisVals == null) pk.axisVals = {};
        if (!pk.gapCaptions) pk.gapCaptions = {};
        // 旧模板没有这个字段：0 = 自动，行为与以前一致（字幕带 = 两倍间距）
        if (pk.capBand == null) pk.capBand = 0;
        if (Array.isArray(pk.slots)) {
            const arr = pk.slots;
            pk.slots = {};
            arr.forEach((sc, i) => { if (sc) pk.slots[i] = sc; });
        }
    },

    // 确保每个槽位有配置对象
    ensurePuzzleSlotsCount(pk) {
        const n = this.puzzleSlotCount(pk.layout || 'single');
        this.migratePuzzle();
        for (const k in pk.slots) {
            const i = parseInt(k, 10);
            if (!isNaN(i) && (i < 0 || i >= n)) delete pk.slots[k];
        }
        for (let i = 0; i < n; i++) {
            if (!pk.slots[i]) pk.slots[i] = { fillMode: pk.slotFill || 'cover', zoom: pk.zoom || 100, offsetX: 0, offsetY: 0 };
        }
    },

    // 布局切换巡检字幕:绑定的分割轴在新布局不存在的间隙字幕直接删;格子字幕仅在下标越界时删
    reconcilePuzzleCaptions(pk) {
        if (!pk) return;
        const n = this.puzzleSlotCount(pk.layout || 'single');
        if (pk.captions) {
            for (const k in pk.captions) {
                const idx = parseInt(k, 10);
                if (!isNaN(idx) && idx >= n) delete pk.captions[k];
            }
        }
        const axes = window.__clampPuzzleAxes ? window.__clampPuzzleAxes(pk.layout || 'single', pk.axisVals) : { v: [], h: [] };
        if (pk.gapCaptions) {
            for (const key in pk.gapCaptions) {
                const m = /^([vh])(\d+)$/.exec(key);
                if (!m) continue;
                // h 字幕按行计数(行数 = 横轴数 + 1,含底部字幕带);v 字幕按竖轴计数
                const maxN = m[1] === 'h' ? ((axes.h || []).length + 1) : (axes.v || []).length;
                if (parseInt(m[2], 10) >= maxN) delete pk.gapCaptions[key];
            }
        }
    },

    puzzleSlotCount(layout) {
        if (layout === 'collage') {
            const pk = this.template && this.template.puzzle;
            if (window.__collageRects) return window.__collageRects(pk).length;
            return 18;
        }
        if (layout === 'flow') {
            const pk = this.template && this.template.puzzle;
            const actual = Array.isArray(pk && pk.flowRects) ? pk.flowRects.length : 0;
            const n = Math.round(Number(actual || (pk && pk.flowCount)) || 72);
            return Math.max(1, Math.min(120, n));
        }
        const n = { single: 1, as2: 2, h2: 2, v2: 2, h3: 3, v3: 3, as4: 4, grid4: 4, h4: 4, v4: 4, grid6: 6, grid9: 9 };
        return n[layout] || 1;
    },

    // 年度照片墙的年份是巨大厚笔画渐变数字，笔画镂空处透出照片。
    // width = 数字块占画布宽的比例（0.50–1.00，默认 0.90）；text 可随时改。
    defaultFlowYear() {
        return {
            text: String(new Date().getFullYear()), auto: 1, width: 0.9,
            from: '#ff7898', to: '#ffc94f', pos: 'middle', opacity: 100, outline: 0,
            // 年份样式：fill 实心渐变 / outline 只描边 / photo 镂空·照片大图 / thumb 镂空·照片小图 / clear 镂空·透明
            style: 'fill', stroke: 0.16, holeCount: 8, thumbCount: 36, holeEdge: 2
        };
    },

    // 与引擎 flowYearStyleOf 同口径（旧模板没有 style 时按 outline 回落）
    flowYearStyleOf(year) {
        const y = year || {};
        if (Number(y.enabled) === 0) return 'fill';
        const s = String(y.style || '').toLowerCase();
        if (s === 'fill' || s === 'outline' || s === 'photo' || s === 'thumb' || s === 'clear') return s;
        return Number(y.outline) === 1 ? 'outline' : 'fill';
    },

    flowMinPhotosOf(pk) {
        // 默认值与预设 JSON 保持一致（8）：版式按钮和预设墙入口不能有两套门槛
        return Math.max(8, Math.min(120, Math.round(Number(pk && pk.flowMinPhotos) || 8)));
    },

    // 按当前胶片条照片重算照片墙格子的相对坐标。
    // 只使用真实导入的照片，每张只出现一次；低于最低数量时不排版并提示。
    rebuildFlowRects(pk) {
        const p = pk || (this.template && this.template.puzzle);
        if (!p || p.layout !== 'flow' || typeof window.__buildFlowRects !== 'function') return false;
        const all = (this.images || []).map((im) => ({
            w: im.w || (im.el && im.el.naturalWidth) || 1,
            h: im.h || (im.el && im.el.naturalHeight) || 1
        }));
        const min = this.flowMinPhotosOf(p);
        if (all.length < min) {
            p.flowRects = [];
            p.slots = {};
            return false;
        }
        const target = Math.max(1, Math.min(120, Math.round(Number(p.flowCount) || 72)));
        p.flowRects = window.__buildFlowRects(p, all.slice(0, Math.min(target, all.length)));
        return true;
    },

    reflowWall() {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') { this.setStatus('请先选择照片墙布局'); return; }
        const min = this.flowMinPhotosOf(pk);
        if ((this.images || []).length < min) {
            this.setStatus(`年度照片墙至少需要 ${min} 张照片，当前 ${(this.images || []).length} 张`);
            return;
        }
        this.onSettingCommit();
        this.rebuildFlowRects(pk);
        this.rePuzzleFill();
        this.setStatus(`照片墙已重排：${this.puzzleSlotCount('flow')} 张照片，无重复`);
    },

    // 年份输入框逐字输入时保留草稿（不补零、不写回 value）：写回会重置光标，
    // 清空时补成 0000、打一位补成 2000，后面再敲全被 maxlength=4 挡掉。
    // 满 4 位才重排/保存；失焦或回车由 change 事件触发 commit 补零定稿。
    setWallYear(text, opts) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        const raw = String(text == null ? '' : text).replace(/\D/g, '').slice(0, 4);
        const commit = !!(opts && opts.commit);
        const fixed = commit ? (raw || String(new Date().getFullYear())).padStart(4, '0') : raw;
        pk.flowYear.text = fixed;
        // 用户手输年份 = 退出「跟随今年」，否则下次渲染还会被当前年覆盖。
        pk.flowYear.auto = 0;
        if (fixed.length === 4) {
            this.rebuildFlowRects(pk);
            this.saveCurrentTemplate();
            this.scheduleRender(true);
        }
        if (this.refreshPuzzleUI) this.refreshPuzzleUI();
    },

    setWallSize(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        const pct = Math.max(50, Math.min(100, Math.round(Number(value) || 90)));
        pk.flowYear.width = pct / 100;
        this.rebuildFlowRects(pk);
        this.updateLabel('lblWallSize', pct + '%');
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },

    setWallAutoYear(on) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        pk.flowYear.auto = on ? 1 : 0;
        if (pk.flowYear.auto) pk.flowYear.text = String(new Date().getFullYear());
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        if (this.refreshPuzzleUI) this.refreshPuzzleUI();
    },

    setWallColor(key, value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow' || (key !== 'from' && key !== 'to')) return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        if (!/^#[0-9a-fA-F]{6}$/.test(String(value || ''))) return;
        pk.flowYear[key] = String(value).toLowerCase();
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },

    setWallPos(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        pk.flowYear.pos = ['top', 'middle', 'bottom'].indexOf(value) >= 0 ? value : 'middle';
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },

    setWallOpacity(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        const v = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
        pk.flowYear.opacity = v;
        this.updateLabel('lblWallOpacity', v + '%');
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },

    setWallOutline(on) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        // 旧接口（只描边开关）映射到新样式：勾选=只描边，取消=回实心渐变
        pk.flowYear.outline = on ? 1 : 0;
        pk.flowYear.style = on ? 'outline' : 'fill';
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        if (this.refreshPuzzleUI) this.refreshPuzzleUI();
    },

    // 年份样式：fill 实心渐变 / outline 只描边 / photo 镂空·照片大图 / thumb 镂空·照片小图 / clear 镂空·透明。
    // 切到镂空时顺手把笔画加粗到 0.24（洞更大）；切回实心/描边时把自动加粗的收回 0.16。
    setWallStyle(style) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        const y = pk.flowYear;
        const prev = this.flowYearStyleOf(y);
        const s = ['fill', 'outline', 'photo', 'thumb', 'clear'].indexOf(style) >= 0 ? style : 'fill';
        y.style = s;
        y.outline = s === 'outline' ? 1 : 0;
        const curStroke = Number(y.stroke);
        const cut = (v) => v === 'photo' || v === 'thumb' || v === 'clear';
        if (!isFinite(curStroke) || curStroke < 0.10 || curStroke > 0.34) {
            y.stroke = cut(s) ? 0.24 : 0.16;
        } else if (cut(s) && (prev === 'fill' || prev === 'outline') && Math.abs(curStroke - 0.16) < 1e-3) {
            y.stroke = 0.24;
        } else if ((s === 'fill' || s === 'outline') && cut(prev) && Math.abs(curStroke - 0.24) < 1e-3) {
            y.stroke = 0.16;
        }
        this.rebuildFlowRects(pk);
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        if (this.refreshPuzzleUI) this.refreshPuzzleUI();
    },

    // 笔画粗细：细 0.16 / 中 0.20 / 粗 0.24（数字/孔形状都会变，要重排 flowRects）
    setWallStroke(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        const n = Number(value);
        const allowed = [0.16, 0.20, 0.24];
        let best = 0.16, bd = Infinity;
        for (const a of allowed) { const d = Math.abs(a - (isFinite(n) ? n : 0.16)); if (d < bd) { bd = d; best = a; } }
        pk.flowYear.stroke = best;
        this.rebuildFlowRects(pk);
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        if (this.refreshPuzzleUI) this.refreshPuzzleUI();
    },

    // 孔内大图张数（4 / 6 / 8 / 12）：张数变化改变孔内槽位分配，要重排
    setWallHoleCount(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        const n = Math.round(Number(value));
        pk.flowYear.holeCount = [4, 6, 8, 12].indexOf(n) >= 0 ? n : 8;
        this.rebuildFlowRects(pk);
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        if (this.refreshPuzzleUI) this.refreshPuzzleUI();
    },

    // 孔内小图张数（24 / 36 / 48 / 64）：张数越多每张越小；同样要重排孔内小格
    setWallThumbCount(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        const n = Math.round(Number(value));
        pk.flowYear.thumbCount = [24, 36, 48, 64].indexOf(n) >= 0 ? n : 36;
        this.rebuildFlowRects(pk);
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        if (this.refreshPuzzleUI) this.refreshPuzzleUI();
    },

    // 孔缘纸色细边宽度 0–4（只影响渲染，不动布局）
    setWallHoleEdge(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        if (!pk.flowYear) pk.flowYear = this.defaultFlowYear();
        const v = Math.max(0, Math.min(4, Math.round(Number(value) || 0)));
        pk.flowYear.holeEdge = v;
        this.updateLabel && this.updateLabel('lblWallHoleEdge', String(v));
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },

    setWallColsMode(on) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        pk.colsMode = on ? 'custom' : 'auto';
        this.saveCurrentTemplate();
        this.reflowWall();
    },

    // 面板显示的是「实际」列数：默认自适应时用户拖的 10 列在只有 20 张图时其实只铺 7 列。
    flowActualCols(pk) {
        const n = (Array.isArray(pk && pk.flowRects) && pk.flowRects.length)
            ? pk.flowRects.length
            : Math.min(Number(pk && pk.flowCount) || 72, (this.images || []).length);
        if (typeof window.__flowColsOf !== 'function' || n <= 0) return { cols: pk && pk.flowCols || 10, count: n };
        return { cols: window.__flowColsOf(pk, n), count: n };
    },

    setWallCount(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        pk.flowCount = Math.max(8, Math.min(120, Math.round(Number(value) || 72)));
        this.updateLabel('lblWallCount', String(pk.flowCount));
        this.saveCurrentTemplate();
        this.reflowWall();
    },

    collageTemplates() {
        return (typeof window !== 'undefined' && window.__collageTemplateList)
            ? window.__collageTemplateList() : [];
    },

    setCollageTemplate(id) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'collage') return;
        const list = this.collageTemplates();
        pk.collageTemplate = list.some((t) => t.id === id) ? id : (list[0] && list[0].id) || 'c18_976';
        this.saveCurrentTemplate();
        this.rePuzzleFill();
        this.setStatus(`已切换拼贴模板「${(list.find((t) => t.id === pk.collageTemplate) || {}).label || pk.collageTemplate}」`);
    },

    setCollageGap(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'collage') return;
        pk.collageGap = Math.max(0, Math.min(40, Math.round(Number(value) || 0)));
        this.updateLabel('lblCollageGap', String(pk.collageGap));
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },

    setCollageBorder(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'collage') return;
        pk.collageBorder = Math.max(0, Math.min(40, Math.round(Number(value) || 0)));
        this.updateLabel('lblCollageBorder', String(pk.collageBorder));
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },

    setWallCols(value) {
        const pk = this.tplPuzzle && this.tplPuzzle();
        if (!pk || pk.layout !== 'flow') return;
        pk.flowCols = Math.max(4, Math.min(12, Math.round(Number(value) || 10)));
        this.updateLabel('lblWallCols', String(pk.flowCols));
        this.saveCurrentTemplate();
        this.reflowWall();
    },

    syncPuzzleFromUI() {
        if (!this.template) return;
        const pk = this.template.puzzle || (this.template.puzzle = this.defaultTemplate().puzzle);
        const $ = this.$;
        pk.gap = $('slPuzzleGap') ? parseInt($('slPuzzleGap').value, 10) : pk.gap;
        pk.cornerRadius = $('slPuzzleCorner') ? parseInt($('slPuzzleCorner').value, 10) : (pk.cornerRadius == null ? 0 : pk.cornerRadius);
        // 字幕带高度：0 = 自动。与「格子间距」分开，想给标题留一条高带子不必加宽所有缝隙
        pk.capBand = $('slCapBand') ? parseInt($('slCapBand').value, 10) : (pk.capBand || 0);
        pk.bgMode = $('cbPuzzleBg') ? parseInt($('cbPuzzleBg').value, 10) : 0;
        pk.canvasRatio = $('cbPuzzleCanvas') ? $('cbPuzzleCanvas').value : 'auto';
        pk.borderColor = $('cpPuzzleBorder') ? $('cpPuzzleBorder').value.replace('#', '') : 'ffffff';
        this._syncPuzzleBgSwatches();
        pk.slotFill = $('cbSlotFill') ? $('cbSlotFill').value : 'cover';
        this.ensurePuzzleSlotsCount(pk);
        // 选中槽位 per-slot 写回(整体偏移/缩放滑块 = 该槽配置)
        if (typeof this._puzzleSlot === 'string' && this._puzzleSlot.charAt(0) === 's') {
            const si = parseInt(this._puzzleSlot.substring(1), 10);
            const sc = pk.slots[si] || (pk.slots[si] = {});
            sc.offsetX = $('slSlotOffsetX') ? parseInt($('slSlotOffsetX').value, 10) : (sc.offsetX || 0);
            sc.offsetY = $('slSlotOffsetY') ? parseInt($('slSlotOffsetY').value, 10) : (sc.offsetY || 0);
            sc.zoom = $('slSlotZoom') ? parseInt($('slSlotZoom').value, 10) : (sc.zoom != null ? sc.zoom : 100);
            sc.fillMode = pk.slotFill || 'cover';
        }
        // 间隙字幕捕获(v/h 键)
        if (!this._skipPuzzleCapture && this._puzzleSlot != null) this.captureCaptionToModel(this._puzzleSlot);
        this.refreshPuzzleStyleHighlight();
    },

    // 槽位/间隙下拉改变:先把当前编辑字幕写回旧项,再提交/加载新项
    onPuzzleSlotChange() {
        const $ = this.$;
        if (this._puzzleSlot != null) this.captureCaptionToModel(this._puzzleSlot);
        this._skipPuzzleCapture = true;
        try {
            this.onSettingCommit();
        } finally {
            this._skipPuzzleCapture = false;
        }
        if ($('cbPuzzleGapPick')) this._puzzleSlot = $('cbPuzzleGapPick').value;
        // 只有用户在「编辑对象」里明确选了字幕位置才展开字幕条编辑器；
        // 在画布上选格子只是同步下拉值，不该顺手把 12 行的编辑器弹出来。
        this._captionEditorOpen = this._puzzleSlot !== '';
        if (this._puzzleSlot === '') this._activePuzzleSlot = null;
        if (/^s\d+$/.test(this._puzzleSlot)) {
            const si = parseInt(this._puzzleSlot.substring(1), 10);
            if (this._activePuzzleSlot !== si) { this._activePuzzleSlot = si; this.scheduleRender(); }
        } else if (/^[vh]\d+$/.test(this._puzzleSlot) && this._activePuzzleSlot != null) {
            // 选中的是间隙字幕 = 编辑间隙,不同时保留某一格的高亮/单图控件
            this._activePuzzleSlot = null;
            this.scheduleRender();
        }
        // onSettingCommit 里的刷新发生在读取新值之前,这里再刷一次,让标签/滑块跟上新选中
        this.refreshPuzzleUI();
    },

    // 按当前参数回显风格按钮；手动拖过滑块后自然不再匹配（不高亮）
    refreshPuzzleStyleHighlight() {
        const box = this.$ && this.$('puzzleStyles');
        const pk = this.template && this.template.puzzle;
        if (!box || !pk) return;
        let anyOn = false;
        Array.prototype.forEach.call(box.querySelectorAll('button[data-val]'), (b) => {
            const hit = this.puzzleStyles().find(s => s[0] === b.dataset.val);
            const cfg = hit && hit[2];
            const on = !!cfg && cfg.gap === (pk.gap != null ? pk.gap : 0)
                && cfg.cornerRadius === (pk.cornerRadius != null ? pk.cornerRadius : 0)
                && cfg.bgMode === (pk.bgMode || 0)
                && cfg.canvasRatio === (pk.canvasRatio || 'auto')
                && cfg.borderColor.toLowerCase() === (pk.borderColor || 'ffffff').toLowerCase();
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            if (on) anyOn = true;
        });
        const custom = this.$ && this.$('puzzleStyleCustom');
        if (custom) custom.hidden = anyOn;
    },

    refreshPuzzleUI() {
        // 拼图被撤销 / 外部关掉时，照片入口与照片抽屉要跟着退场
        if (typeof this.syncPhotoDrawerEntry === 'function') this.syncPhotoDrawerEntry();
        if (!this.template) return;
        const $ = this.$;
        const pk = this.template.puzzle || (this.template.puzzle = this.defaultTemplate().puzzle);
        this.ensurePuzzleSlotsCount(pk);
        this.reconcilePuzzleCaptions(pk);
        const n = this.puzzleSlotCount(pk.layout);
        // 布局按钮高亮当前版式
        const layoutBox = $('puzzleLayouts');
        if (layoutBox) {
            Array.prototype.forEach.call(layoutBox.querySelectorAll('button[data-val]'), (b) => {
                const on = b.dataset.val === (pk.layout || 'single');
                b.classList.toggle('active', on);
                b.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
        }
        this.refreshPuzzleStyleHighlight();
        if (this.updatePuzzleExitEntry) this.updatePuzzleExitEntry();
        // 「一键铺满」：拼图启用且至少有一张照片就可用；「补满空位」只在真有空格时可用
        let emptySlots = 0;
        for (let i = 0; i < n; i++) {
            const sc = pk.slots[i] || {};
            if (sc.imageIndex == null && sc.imagePath == null) emptySlots++;
        }
        const rep = $('btnPuzzleRepuzzle');
        if (rep) rep.disabled = !(pk.enabled && this.images && this.images.length);
        const fillEmpty = $('btnPuzzleFillEmpty');
        if (fillEmpty) fillEmpty.disabled = !(pk.enabled && this.images && this.images.length && emptySlots > 0);
        if ($('slPuzzleGap')) $('slPuzzleGap').value = pk.gap != null ? pk.gap : 0;
        this.updateLabel('lblPuzzleGap', pk.gap != null ? pk.gap : 0);
        if ($('slPuzzleCorner')) $('slPuzzleCorner').value = pk.cornerRadius != null ? pk.cornerRadius : 0;
        this.updateLabel('lblPuzzleCorner', (pk.cornerRadius != null ? pk.cornerRadius : 0) + '%');
        // 字幕带高度：0 = 自动（两倍间距 与「底部那条字幕自身需要的高度」取大者）
        const bandVal = pk.capBand != null ? pk.capBand : 0;
        if ($('slCapBand')) $('slCapBand').value = bandVal;
        this.updateLabel('lblCapBand', bandVal ? bandVal : '自动');
        if ($('cbPuzzleBg')) $('cbPuzzleBg').value = String(pk.bgMode || 0);
        if ($('cbPuzzleCanvas')) $('cbPuzzleCanvas').value = pk.canvasRatio || 'auto';
        if ($('cpPuzzleBorder')) $('cpPuzzleBorder').value = '#' + (pk.borderColor || 'ffffff');
        this._syncPuzzleBgSwatches();
        if ($('cbSlotFill')) $('cbSlotFill').value = pk.slotFill || 'cover';
        // 批量填充下拉：所有格子一致时回显该模式，否则显示「多种（逐格设置）」
        if ($('cbAllSlotFill')) {
            const modes = Object.keys(pk.slots || {}).map(k => pk.slots[k] && pk.slots[k].fillMode).filter(Boolean);
            const unified = modes.length && modes.every(m => m === modes[0]) ? modes[0] : null;
            $('cbAllSlotFill').value = unified || (modes.length ? 'mixed' : (pk.slotFill || 'cover'));
        }
        // 字幕门牌下拉:列出全部分割间隙与全部格子;已绑定字幕的项带圆点标记
        const pick = $('cbPuzzleGapPick');
        if (pick) {
            // 选项内容只跟「版式 + 轴数 + 哪些位置绑了字幕」有关。拖动间隙/缩放这类
            // 滑块每帧都会走到 refreshPuzzleUI，旧实现每次都 innerHTML='' 重建七十多个
            // option，等于每帧重排一次整块下拉。签名没变就跳过重建，只同步选中值。
            const axes = window.__clampPuzzleAxes ? window.__clampPuzzleAxes(pk.layout || 'single', pk.axisVals) : { v: [], h: [] };
            const vAxes = axes.v || [], hAxes = axes.h || [];
            // 横间隙:每行图片下方一条全宽字幕带(行数 = 横轴数 + 1,最末一条为底部字幕带)
            const capRowN = hAxes.length + 1;
            const markOf = (m) => Object.keys(m || {}).sort().map(k => k + ((m || {})[k] ? '1' : '0')).join(',');
            const optSig = [pk.layout || 'single', n, capRowN, vAxes.length,
                markOf(pk.captions), markOf(pk.gapCaptions)].join('|');
            if (pick._optSig !== optSig) {
                pick._optSig = optSig;
                pick.innerHTML = '';
                const noneOpt = document.createElement('option');
                noneOpt.value = '';
                noneOpt.textContent = '不选中';
                pick.appendChild(noneOpt);
                const mark = (bound) => bound ? '● ' : '';
                for (let i = 0; i < n; i++) {
                    const o = document.createElement('option');
                    o.value = 's' + i;
                    o.textContent = mark(!!(pk.captions && pk.captions[i])) + this.captionPlaceLabel('s' + i);
                    pick.appendChild(o);
                }
                for (let i = 0; i < capRowN; i++) {
                    const o = document.createElement('option');
                    o.value = 'h' + i;
                    o.textContent = mark(!!(pk.gapCaptions && pk.gapCaptions['h' + i])) + this.captionPlaceLabel('h' + i);
                    pick.appendChild(o);
                }
                vAxes.forEach((_, i) => {
                    const o = document.createElement('option');
                    o.value = 'v' + i;
                    o.textContent = mark(!!(pk.gapCaptions && pk.gapCaptions['v' + i])) + this.captionPlaceLabel('v' + i);
                    pick.appendChild(o);
                });
            }
            const isNone = this._puzzleSlot == null || this._puzzleSlot === '';
            if (isNone) {
                pick.value = '';
            } else if (typeof this._puzzleSlot === 'string' && pick.querySelector('option[value="' + this._puzzleSlot + '"]')) {
                pick.value = this._puzzleSlot;
            } else { this._puzzleSlot = ''; pick.value = ''; }
            // 画布选中槽位是单图控件的唯一入口:没选中就禁用偏移/缩放,避免"控制整个拼图"时偷偷改某一格
            const hasSlot = this._activePuzzleSlot != null && this._activePuzzleSlot >= 0 && this._activePuzzleSlot < n;
            if (!hasSlot) this._activePuzzleSlot = null;
            if (hasSlot) {
                const sc = pk.slots[this._activePuzzleSlot] || {};
                this.setSlotOffsetSliders(sc);
                if ($('slSlotZoom')) $('slSlotZoom').value = sc.zoom != null ? sc.zoom : 100;
                this.updateLabel('lblSlotZoom', (sc.zoom != null ? sc.zoom : 100) + '%');
            } else {
                // 没选中格子时把单格控件归零，避免显示上一格的数值造成误读
                this.setSlotOffsetSliders({ offsetX: 0, offsetY: 0 });
                if ($('slSlotZoom')) $('slSlotZoom').value = 100;
                this.updateLabel('lblSlotZoom', '100%');
            }
            ['slSlotOffsetX', 'slSlotOffsetY', 'slSlotZoom'].forEach(id => {
                const el = $(id);
                if (!el) return;
                el.disabled = !hasSlot;
                if (hasSlot) el.removeAttribute('title');
                else el.title = '先在画布上点击选中一个格子';
                const row = el.closest ? el.closest('.param-row') : null;
                if (row) row.classList.toggle('is-disabled', !hasSlot);
            });
            // 「当前格子」组：选中格子才露出 偏移 X/Y · 缩放 · 裁剪 四行；没选中只留一行引导。
            // 选中信息与 替换/旋转/复位/清空 都在吸顶的 #puzzleSlotBar 里，不再另写一条状态条。
            ['rowSlotOffsetX', 'rowSlotOffsetY', 'rowSlotZoom', 'rowSlotFill'].forEach(id => {
                const row = $(id);
                if (row) row.hidden = !hasSlot;
            });
            if ($('puzzleSlotEmpty')) $('puzzleSlotEmpty').hidden = hasSlot;
        }
        // 拼贴墙参数：只有 collage 布局才露出；旧网格/照片墙面板不受影响
        const collageBox = $('collageParamGroup');
        if (collageBox) collageBox.hidden = pk.layout !== 'collage';
        if (pk.layout === 'collage') {
            const list = this.collageTemplates();
            const sel = $('cbCollageTemplate');
            if (sel) {
                const cur = pk.collageTemplate || 'c18_976';
                sel.innerHTML = list.map((t) => `<option value="${t.id}">${t.label}</option>`).join('');
                sel.value = list.some((t) => t.id === cur) ? cur : ((list[0] && list[0].id) || cur);
            }
            if ($('slCollageGap')) {
                const v = Math.max(0, Math.min(40, pk.collageGap || 0));
                $('slCollageGap').value = String(v);
                this.updateLabel('lblCollageGap', String(v));
            }
            if ($('slCollageBorder')) {
                const v = Math.max(0, Math.min(40, pk.collageBorder || 0));
                $('slCollageBorder').value = String(v);
                this.updateLabel('lblCollageBorder', String(v));
            }
        }

        // 年度照片墙参数：只有 flow 布局才露出，其他版式保持面板干净
        const wallBox = $('wallParamGroup');
        if (wallBox) wallBox.hidden = pk.layout !== 'flow';
        const wallLayoutBox = $('wallLayoutGroup');
        if (wallLayoutBox) wallLayoutBox.hidden = pk.layout !== 'flow';
        if (pk.layout === 'flow') {
            const year = pk.flowYear || (pk.flowYear = this.defaultFlowYear());
            if (year.auto === 1) year.text = String(new Date().getFullYear());
            const auto = year.auto !== 0;
            if ($('chkWallAuto')) $('chkWallAuto').checked = auto;
            if ($('tfWallYear')) {
                const el = $('tfWallYear');
                // 跟随今年时显示当前年；手动模式显示手填原文（空串也是合法草稿，别回退今年把用户输入顶掉）
                const val = auto ? String(new Date().getFullYear()) : String(year.text == null ? '' : year.text);
                // 输入框永远可编辑，只在值真的不同才写回，否则逐字输入时光标会被重置到末尾。
                if (el.value !== val) el.value = val;
                el.title = auto
                    ? '当前跟随今年；直接输入任意四位数字会自动取消跟随'
                    : '输入四位数字即可修改年份';
            }
            if ($('slWallSize')) {
                const pct = Math.max(50, Math.min(100, Math.round((year.width == null ? 90 : year.width) * 100)));
                $('slWallSize').value = String(pct);
                this.updateLabel('lblWallSize', pct + '%');
            }
            if ($('cpWallFrom')) $('cpWallFrom').value = year.from || '#ff7898';
            if ($('cpWallTo')) $('cpWallTo').value = year.to || '#ffc94f';
            if ($('selWallPos')) $('selWallPos').value = year.pos || 'middle';
            if ($('slWallOpacity')) {
                const v = Math.max(0, Math.min(100, Number(year.opacity == null ? 100 : year.opacity)));
                $('slWallOpacity').value = String(v);
                this.updateLabel('lblWallOpacity', v + '%');
            }
            const style = this.flowYearStyleOf(year);
            const isCutout = style === 'photo' || style === 'thumb' || style === 'clear';
            if ($('chkWallOutline')) $('chkWallOutline').checked = style === 'outline';
            if ($('cbWallStyle')) $('cbWallStyle').value = style;
            if ($('cbWallStroke')) {
                const sk = Number(year.stroke);
                const sv = isFinite(sk) ? (sk >= 0.22 ? '0.24' : (sk >= 0.18 ? '0.2' : '0.16'))
                    : (isCutout ? '0.24' : '0.16');
                $('cbWallStroke').value = sv;
            }
            // 孔内张数：大图档 4/6/8/12，小图档 24/36/48/64 —— 同一个下拉，按当前样式换档位
            const isThumb = style === 'thumb';
            const holeSel = $('cbWallHoleCount');
            if (holeSel) {
                const opts = isThumb ? [24, 36, 48, 64] : [4, 6, 8, 12];
                const cur = isThumb
                    ? ([24, 36, 48, 64].indexOf(Number(year.thumbCount)) >= 0 ? Number(year.thumbCount) : 36)
                    : ([4, 6, 8, 12].indexOf(Number(year.holeCount)) >= 0 ? Number(year.holeCount) : 8);
                const sig = opts.join(',');
                if (holeSel.dataset.optSig !== sig) {
                    holeSel.dataset.optSig = sig;
                    holeSel.innerHTML = opts.map((n) => '<option value="' + n + '">' + n + ' 张</option>').join('');
                }
                holeSel.value = String(cur);
                const lbl = $('lblWallHoleCount');
                if (lbl) lbl.textContent = isThumb ? '孔内小图' : '孔内照片';
            }
            if ($('slWallHoleEdge')) {
                const he = isFinite(Number(year.holeEdge)) ? Math.max(0, Math.min(4, Math.round(Number(year.holeEdge)))) : 2;
                $('slWallHoleEdge').value = String(he);
                this.updateLabel('lblWallHoleEdge', String(he));
            }
            // 镂空样式下：渐变颜色/不透明度不参与；孔内张数/孔缘细边只对「照片大图 / 照片小图」露出
            const isHolePhoto = style === 'photo' || style === 'thumb';
            const gradOn = style === 'fill' || style === 'outline';
            if ($('rowWallGrad')) $('rowWallGrad').style.display = gradOn ? '' : 'none';
            if ($('rowWallOpacity')) $('rowWallOpacity').style.display = gradOn ? '' : 'none';
            if ($('rowWallHoleCount')) $('rowWallHoleCount').hidden = !isHolePhoto;
            if ($('rowWallHoleEdge')) $('rowWallHoleEdge').hidden = !isHolePhoto;
            if ($('chkWallColsPriority')) $('chkWallColsPriority').checked = pk.colsMode === 'custom';
            const info = this.flowActualCols(pk);
            const actual = info.count;
            if ($('slWallCount')) {
                const count = Math.max(8, Math.min(120, pk.flowCount || 72));
                $('slWallCount').value = String(count);
                this.updateLabel('lblWallCount', String(actual || count));
            }
            if ($('slWallCols')) {
                const cols = Math.max(4, Math.min(12, pk.flowCols || 10));
                $('slWallCols').value = String(cols);
                this.updateLabel('lblWallCols', pk.colsMode === 'custom'
                    ? `${cols}（实际 ${info.cols}）` : `${cols}（自适应 ${info.cols}）`);
            }
            if ($('wallHint')) {
                const min = this.flowMinPhotosOf(pk);
                const total = this.images ? this.images.length : 0;
                const used = actual || 0;
                let hint;
                if (style === 'photo') {
                    const holeN = window.__flowYearHoleTarget ? window.__flowYearHoleTarget(pk, used) : 0;
                    hint = `至少导入 ${min} 张；当前 ${total} 张，铺 ${used} 张：孔内 ${holeN} 张大图（完整优先、比例不匹配才裁）· 墙外 ${Math.max(0, used - holeN)} 张（绕开数字），每张只出现一次。`;
                } else if (style === 'thumb') {
                    const holeN = window.__flowYearThumbTarget ? window.__flowYearThumbTarget(pk, used) : 0;
                    hint = `至少导入 ${min} 张；当前 ${total} 张，铺 ${used} 张：孔内 ${holeN} 张小图（零缝隙铺满 2026 笔画、尽量完整，比例不合才轻裁）· 墙外 ${Math.max(0, used - holeN)} 张（绕开数字），每张只出现一次。`;
                } else if (style === 'clear') {
                    hint = `至少导入 ${min} 张；当前 ${total} 张，铺 ${used} 张（墙外绕开数字，每张只出现一次）。年份孔内透明：PNG / WebP 保留透明，JPG 导出时垫白。`;
                } else if (style === 'outline') {
                    hint = `至少导入 ${min} 张；当前 ${total} 张，实际铺 ${used} 张（整幅铺底，数字只描边），每张只出现一次。`;
                } else {
                    hint = `至少导入 ${min} 张；当前 ${total} 张，实际铺 ${used} 张，数字先占位、照片在数字四周与字腔内排布，每张只出现一次。`;
                }
                $('wallHint').textContent = hint;
            }
        }
        this.loadCaptionFromModel();
        this.renderCaptionEditorVisibility();
    },

    // 将槽位偏移同步到滑块 + 标签(拖动/回读共用;松手 commit 从滑块回写,需先同步防止被旧值覆盖)
    setSlotOffsetSliders(sc) {
        const $ = this.$;
        if ($('slSlotOffsetX')) $('slSlotOffsetX').value = clampNum((sc && sc.offsetX) || 0, -100, 100);
        if ($('slSlotOffsetY')) $('slSlotOffsetY').value = clampNum((sc && sc.offsetY) || 0, -100, 100);
        this.updateLabel('lblSlotOffsetX', (sc && sc.offsetX) || 0);
        this.updateLabel('lblSlotOffsetY', (sc && sc.offsetY) || 0);
    },

    // 门牌号 → 人话。'H2' / 'S3' 这种内部键名不该出现在界面上：
    // 用户能对上的是「第 2 行下方」「底部标题带」「格子 3」。
    captionPlaceLabel(key) {
        const pk = this.template.puzzle || {};
        const m = /^([hvs])(\d+)$/.exec(String(key || ''));
        if (!m) return '';
        const i = parseInt(m[2], 10);
        if (m[1] === 's') return `格子 ${i + 1}`;
        if (m[1] === 'v') return `第 ${i + 1} 列右侧`;
        const axes = window.__clampPuzzleAxes ? window.__clampPuzzleAxes(pk.layout || 'single', pk.axisVals) : { h: [] };
        const rowsN = (axes.h || []).length + 1;
        return i >= rowsN - 1 ? '底部标题带' : `第 ${i + 1} 行下方`;
    },

    loadCaptionFromModel() {
        const $ = this.$;
        const pk = this.template.puzzle || {};
        const key = $('cbPuzzleGapPick') ? $('cbPuzzleGapPick').value : 's0';
        const isGap = /^[vh]\d+$/.test(key);
        let cap = null;
        if (isGap) cap = (pk.gapCaptions && pk.gapCaptions[key]) || null;
        else if (key) { const idx = parseInt(key.substring(1), 10); cap = (pk.captions && pk.captions[idx]) || null; }
        // 选中哪个位置就直接编辑哪一条：空位置也把编辑器打开，输入即新建。
        // 以前是「选下拉 → 点添加/编辑字幕 → 才出现输入框」，三步才打得开一个字。
        this._editingGap = key ? key.toUpperCase() : null;
        const lblEdit = $('lblEditingCap');
        if (lblEdit) lblEdit.textContent = this._editingGap ? `正在编辑：${this.captionPlaceLabel(key)}` : '';
        // 竖排两者都能用；「位置」只对格子字幕有意义 —— 间隙字幕本来就钉在那条缝里
        const cbV = $('cbCapVertical');
        if (cbV) { cbV.disabled = !key; cbV.checked = !!(cap && cap.direction === 'vertical'); }
        const selV = $('cbCapVAlign');
        if (selV) { selV.disabled = !key || isGap; selV.value = (cap && cap.vAlign) || 'bottom'; }
        const rowV = $('rowCapVAlign');
        if (rowV) rowV.classList.toggle('is-disabled', !key || isGap);
        const selA = $('cbCapAlign');
        if (selA) { selA.disabled = !key; selA.value = (cap && cap.align) || 'center'; }
        const set = (id, v) => { const e = $(id); if (e) e.value = v == null ? '' : v; };
        if (cap) {
            set('tfCapLine1', cap.line1); set('tfCapLine2', cap.line2);
            set('slCapSize1', cap.size1 || 28);
            set('cbCapFont1', cap.font1 || 'Microsoft YaHei');
            // 两行各自独立：副标题的字号/字体可以跟主标题完全不同
            set('slCapSize2', cap.size2 || 20);
            set('cbCapFont2', cap.font2 || cap.font1 || 'Microsoft YaHei');
            if ($('cpCapColor')) $('cpCapColor').value = '#' + (cap.color || 'ffffff');
            if ($('cbCapBgBar')) $('cbCapBgBar').checked = (cap.bgBar || 0) === 1;
            set('slCapSpacing', cap.spacing != null ? cap.spacing : 0);
            this.updateLabel('lblCapSize1', cap.size1 || 28);
            this.updateLabel('lblCapSize2', cap.size2 || 20);
            this.updateLabel('lblCapSpacing', (cap.spacing != null ? cap.spacing : 0) + '%');
        } else {
            set('tfCapLine1', ''); set('tfCapLine2', '');
            set('slCapSize1', 28);
            set('cbCapFont1', 'Microsoft YaHei');
            set('slCapSize2', 20);
            set('cbCapFont2', 'Microsoft YaHei');
            if ($('cpCapColor')) $('cpCapColor').value = '#ffffff';
            if ($('cbCapBgBar')) $('cbCapBgBar').checked = false;
            set('slCapSpacing', 0);
            this.updateLabel('lblCapSize1', 28); this.updateLabel('lblCapSize2', 20); this.updateLabel('lblCapSpacing', '0%');
        }
    },

    // 字幕样式：两行各自的字号/字体，加颜色/对齐/竖排/背景条/行距。
    // 第一行与第二行完全独立 —— 副标题常常要单独放大或换一种字体做对比。
    captionStyleFromUI() {
        const $ = this.$;
        const size1 = $('slCapSize1') ? parseInt($('slCapSize1').value, 10) : 28;
        const size2 = $('slCapSize2') ? parseInt($('slCapSize2').value, 10) : 20;
        const font1 = $('cbCapFont1') ? $('cbCapFont1').value : 'Microsoft YaHei';
        const font2 = $('cbCapFont2') ? $('cbCapFont2').value : font1;
        const vSel = $('cbCapVAlign');
        return {
            size1,
            size2: Math.max(6, size2),
            font1,
            font2,
            color: ($('cpCapColor') ? $('cpCapColor').value : '#ffffff').replace('#', ''),
            bgBar: ($('cbCapBgBar') && $('cbCapBgBar').checked) ? 1 : 0,
            spacing: $('slCapSpacing') ? parseInt($('slCapSpacing').value, 10) : 0,
            align: ($('cbCapAlign') && $('cbCapAlign').value) || 'center',
            direction: ($('cbCapVertical') && $('cbCapVertical').checked) ? 'vertical' : 'horizontal',
            vAlign: (vSel && !vSel.disabled && vSel.value) ? vSel.value : 'middle',
        };
    },

    // 字幕写入:槽位键 's0'.. → captions[数字];间隙键 'v0'/'h0'.. → gapCaptions[key]
    captureCaptionToModel(key) {
        if (!this.template || key == null) return;
        const pk = this.template.puzzle || (this.template.puzzle = this.defaultTemplate().puzzle);
        const isGap = typeof key === 'string' && /^[vh]\d+$/.test(key);
        if (isGap) return this.captureGapCaptionToModel(key);
        const idx = typeof key === 'string' ? parseInt(key.substring(1), 10) : key;
        if (isNaN(idx)) return;
        if (!pk.captions) pk.captions = {};
        const $ = this.$;
        const line1 = $('tfCapLine1') ? $('tfCapLine1').value.trim() : '';
        const line2 = $('tfCapLine2') ? $('tfCapLine2').value.trim() : '';
        // 两行都空 = 这条字幕不存在。编辑器不跟着收起：用户接着打字就能重新建回来。
        if (!line1 && !line2) { delete pk.captions[idx]; return; }
        pk.captions[idx] = Object.assign({ line1, line2, gapId: 'S' + idx }, this.captionStyleFromUI());
    },

    captureGapCaptionToModel(key) {
        if (!this.template || key == null) return;
        const pk = this.template.puzzle || (this.template.puzzle = this.defaultTemplate().puzzle);
        if (!pk.gapCaptions) pk.gapCaptions = {};
        const $ = this.$;
        const line1 = $('tfCapLine1') ? $('tfCapLine1').value.trim() : '';
        const line2 = $('tfCapLine2') ? $('tfCapLine2').value.trim() : '';
        if (!line1 && !line2) { delete pk.gapCaptions[key]; return; }
        // 间隙字幕恒定在带内垂直居中，位置由那条缝决定，没有「贴顶/贴底」可选
        pk.gapCaptions[key] = Object.assign({ line1, line2, gapId: key.toUpperCase() }, this.captionStyleFromUI(), { vAlign: 'middle' });
    },

    toggleCaptionEditor(show) {
        const editor = this.$('vbCaptionEditor');
        if (editor) editor.style.display = show ? 'block' : 'none';
    },

    renderCaptionEditorVisibility() {
        // 展开条件：用户在「编辑对象」里选过字幕位置（_captionEditorOpen）且当前有编辑目标。
        // 选中格子 / 刷新面板只更新内容，不再自动展开。
        this.toggleCaptionEditor(!!this._captionEditorOpen && this._editingGap != null);
    },

    // 样式刷：把当前这条字幕的排版（字号/字体/颜色/对齐/竖排/背景条/行距）
    // 复制到同类型的其他字幕上，文字一律不动。
    // 4 个格子各写一行字时不用把字号颜色设四遍。
    copyCaptionStyle() {
        const $ = this.$;
        const key = $('cbPuzzleGapPick') ? $('cbPuzzleGapPick').value : '';
        if (!key) { this.setStatus('先选中一条字幕，再刷样式'); return; }
        const style = this.captionStyleFromUI();   // 先读，commit 可能触发回读覆盖 UI
        const isGap = /^[vh]\d+$/.test(key);
        this.onSettingCommit();
        const pk = this.tplPuzzle();
        if (!pk) return;
        const has = isGap
            ? !!(pk.gapCaptions && pk.gapCaptions[key])
            : !!(pk.captions && pk.captions[parseInt(key.substring(1), 10)]);
        if (!has) { this.setStatus('这条还没有字幕，先写点字再刷样式'); return; }
        let n = 0;
        if (isGap) {
            for (const k in (pk.gapCaptions || {})) {
                if (k === key) continue;
                Object.assign(pk.gapCaptions[k], style, { vAlign: 'middle' });
                n++;
            }
        } else {
            for (const k in (pk.captions || {})) {
                if (String(k) === key.substring(1)) continue;
                // 位置（贴顶/贴底）不跟着刷：刷样式是把字排好看，不是把别人的构图挪走
                Object.assign(pk.captions[k], style, { vAlign: pk.captions[k].vAlign || 'bottom' });
                n++;
            }
        }
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        this.setStatus(n ? `样式已刷到另外 ${n} 条${isGap ? '间隙字幕' : '格子字幕'}` : '同类型下没有别的字幕可刷');
    },

    deleteCaption() {
        const $ = this.$;
        const key = $('cbPuzzleGapPick') ? $('cbPuzzleGapPick').value : 's0';
        if (!key) { this.setStatus('请先在上方选择要删除的一条字幕'); return; }
        this.onSettingCommit();
        const pk = this.template.puzzle || {};
        if (/^[vh]\d+$/.test(key)) { if (pk.gapCaptions) delete pk.gapCaptions[key]; }
        else if (pk.captions) delete pk.captions[parseInt(key.substring(1), 10)];
        if (this._editingGap === key.toUpperCase()) this._editingGap = null;
        // 删除也要落盘：导出取的是 getTpl() 的存档快照，不保存的话预览里字幕没了、
        // 导出成品里还在，切走再切回也会"复活"。（相邻的 rotate/clear/assign 都调了。）
        this.saveCurrentTemplate();
        this.refreshPuzzleUI();
        this.scheduleRender(true);
        this.setStatus('已删除字幕 ' + key.toUpperCase());
    },

    // 旋转当前格子图片 90°
    rotatePuzzleSlot(i) {
        const pk = this.tplPuzzle();
        if (!pk) return;
        this.onSettingCommit();
        const sc = pk.slots[i] || (pk.slots[i] = {});
        sc.rotate = ((sc.rotate || 0) + 1) % 4;
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        this.setStatus('格子旋转 90°');
    },

    // 重置单个格子的缩放/位置
    resetPuzzleSlot(i) {
        const pk = this.tplPuzzle();
        if (!pk) return;
        this.onSettingCommit();
        const sc = pk.slots[i];
        if (sc) { delete sc.zoom; delete sc.offsetX; delete sc.offsetY; }
        this.saveCurrentTemplate();
        this.setSlotOffsetSliders(sc);
        this.scheduleRender(true);
        this.setStatus('已重置格子 ' + (i + 1));
    },

    // 全部重置:所有格子的缩放/位置/旋转
    // 一次把所有格子的填充方式设为同一种(裁图/拉伸/完整显示),不必逐格设置
    applyFillToAllSlots(mode) {
        if (mode !== 'cover' && mode !== 'stretch' && mode !== 'contain') return;
        const pk = this.tplPuzzle();
        if (!pk) return;
        this.onSettingCommit();
        pk.slotFill = mode;
        Object.keys(pk.slots || {}).forEach(k => {
            const sc = pk.slots[k];
            if (sc) sc.fillMode = mode;
        });
        if (this.$('cbSlotFill')) this.$('cbSlotFill').value = mode;
        this.saveCurrentTemplate();
        this.refreshPuzzleUI();
        this.scheduleRender(true);
        this.setStatus('已将所有格子设为' + (mode === 'cover' ? '裁图' : mode === 'stretch' ? '拉伸' : '完整显示'));
    },

    resetAllSlots() {
        const pk = this.tplPuzzle();
        if (!pk) return;
        this.onSettingCommit();
        for (const k in pk.slots) {
            const sc = pk.slots[k];
            delete sc.zoom; delete sc.offsetX; delete sc.offsetY; delete sc.rotate;
        }
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        this.setStatus('已重置所有格子');
    },

    // 清空全部格子图片(保留布局/间距/缩放,便于重新放入)
    clearPuzzleSlots() {
        const pk = this.template && this.template.puzzle;
        if (!pk || Object.keys(pk.slots || {}).length === 0) { this.setStatus('格子已是空的'); return; }
        this.onSettingCommit();
        Object.keys(pk.slots).forEach(k => {
            const sc = pk.slots[k];
            if (sc) { sc.imageIndex = undefined; sc.imagePath = undefined; }
        });
        pk.offsetX = 0; pk.offsetY = 0; pk.zoom = 100;
        this.saveCurrentTemplate();
        this.refreshPuzzleUI();
        this.scheduleRender(true);
        this.setStatus('已清空全部格子图片，可重新勾选照片放图');
    },

    // 重拼:按胶片条中勾选的照片顺序填格(勾选不够用当前主图补位,无勾选用主图铺满),
    // 同时重置全部格子的平移/缩放/旋转,恢复默认填充状态。会覆盖用户所有手工编辑。
    rePuzzleFill() {
        const pk = this.template && this.template.puzzle;
        if (!pk || !pk.enabled) { this.setStatus('拼图未启用'); return; }
        if (!this.images || !this.images.length) { this.setStatus('请先导入照片'); return; }
        this.onSettingCommit();
        if (pk.layout === 'collage') {
            const n = this.puzzleSlotCount('collage');
            this.ensurePuzzleSlotsCount(pk);
            const picked = (this.batchSel && this.batchSel.length)
                ? this.batchSel.slice()
                : this.images.map((_, i) => i);
            if (!picked.length) { this.setStatus('请先导入照片'); return; }
            for (let i = 0; i < n; i++) {
                const sc = pk.slots[i] || (pk.slots[i] = {});
                sc.imageIndex = picked[i % picked.length];
                sc.imagePath = undefined;
                sc.fillMode = 'cover';
                sc.zoom = 100;
                sc.offsetX = 0;
                sc.offsetY = 0;
                delete sc.rotate;
            }
            this.batchSel = [];
            this.selectedIdx = [];
            this.saveCurrentTemplate();
            this.refreshPuzzleUI();
            this.buildThumbnails();
            this._renderPuzzleHeavy();
            this.setStatus(`拼贴墙已铺满 ${n} 块${picked.length < n ? '（照片不足，已循环填充）' : ''}`);
            return;
        }
        if (pk.layout === 'flow') {
            const ok = this.rebuildFlowRects(pk);
            if (!ok) {
                const min = this.flowMinPhotosOf(pk);
                this.setStatus(`年度照片墙至少需要 ${min} 张照片，当前 ${this.images.length} 张`);
                return;
            }
            this.ensurePuzzleSlotsCount(pk);
            const n = this.puzzleSlotCount('flow');
            const picked = [];
            const seen = new Set();
            (this.batchSel || []).forEach((i) => {
                if (i >= 0 && i < this.images.length && !seen.has(i)) { seen.add(i); picked.push(i); }
            });
            for (let i = 0; i < this.images.length && picked.length < n; i++) {
                if (!seen.has(i)) { seen.add(i); picked.push(i); }
            }
            for (let i = 0; i < n; i++) {
                const sc = pk.slots[i] || (pk.slots[i] = {});
                sc.imageIndex = picked[i];
                sc.imagePath = undefined;
                sc.zoom = 100;
                sc.offsetX = 0;
                sc.offsetY = 0;
                delete sc.rotate;
            }
            this.batchSel = [];
            this.selectedIdx = [];
            this.saveCurrentTemplate();
            this.refreshPuzzleUI();
            this.buildThumbnails();
            this._renderPuzzleHeavy();
            this.setStatus(`照片墙已铺满 ${n} 张照片，每张只出现一次`);
            return;
        }
        this.ensurePuzzleSlotsCount(pk);
        const n = this.puzzleSlotCount(pk.layout || 'single');
        const main = this.image ? this.images.indexOf(this.image) : -1;
        const order = this.batchSel.slice();
        this.batchSel = [];
        this.selectedIdx = [];
        for (let i = 0; i < n; i++) {
            const idx = i < order.length ? order[i] : main;
            const sc = pk.slots[i] || (pk.slots[i] = {});
            if (idx >= 0) { sc.imageIndex = idx; sc.imagePath = undefined; }
            else { sc.imageIndex = undefined; sc.imagePath = undefined; }
            sc.zoom = 100;
            sc.offsetX = 0;
            sc.offsetY = 0;
            delete sc.rotate;
        }
        this.saveCurrentTemplate();
        this.refreshPuzzleUI();
        this.buildThumbnails();
        this._renderPuzzleHeavy();
        this.setStatus(order.length ? `已按勾选照片顺序重新拼接 ${n} 个格子，位置/缩放/旋转已重置` : `无勾选照片，已用当前主图铺满 ${n} 个格子，位置/缩放/旋转已重置`);
    },

    // 只补空格：已放好的格子（含平移/缩放/旋转）完全不动。
    // 优先用胶片条里还没进拼图的照片，照片不够时再用当前主图补位。
    fillEmptyPuzzleSlots() {
        const pk = this.template && this.template.puzzle;
        if (!pk || !pk.enabled) { this.setStatus('拼图未启用'); return; }
        if (!this.images || !this.images.length) { this.setStatus('请先导入照片'); return; }
        this.onSettingCommit();
        this.ensurePuzzleSlotsCount(pk);
        if (pk.layout === 'flow') this.rebuildFlowRects(pk);
        const n = this.puzzleSlotCount(pk.layout || 'single');
        const used = new Set();
        for (let i = 0; i < n; i++) {
            const sc = pk.slots[i] || {};
            if (sc.imageIndex != null) used.add(sc.imageIndex);
            else if (sc.imagePath) {
                const k = this.images.findIndex(x => x.name === sc.imagePath);
                if (k >= 0) used.add(k);
            }
        }
        const order = this.batchSel.length ? this.batchSel.slice() : this.images.map((_, i) => i);
        const main = this.image ? this.images.indexOf(this.image) : -1;
        let k = 0;
        let cycle = 0;
        let filled = 0;
        for (let i = 0; i < n; i++) {
            const sc = pk.slots[i] || (pk.slots[i] = {});
            if (sc.imageIndex != null || sc.imagePath != null) continue;
            while (k < order.length && used.has(order[k])) k++;
            // 照片够：先用没进拼图的；照片不够：循环使用已有照片，避免 9 宫格后 4 格全是同一张
            const idx = k < order.length ? order[k++] : (order.length ? order[cycle++ % order.length] : main);
            if (idx < 0) continue;
            sc.imageIndex = idx;
            sc.imagePath = undefined;
            used.add(idx);
            filled++;
        }
        this.batchSel = [];
        this.selectedIdx = [];
        this.saveCurrentTemplate();
        this.refreshPuzzleUI();
        this.buildThumbnails();
        this._renderPuzzleHeavy();
        this.setStatus(filled ? `已补满 ${filled} 个空格` : '没有空格需要补');
    },

    // 只清空指定格子的图片(照片仍保留在胶片条,可再放)
    clearSlotImage(i) {
        const pk = this.tplPuzzle();
        if (!pk) return;
        this.onSettingCommit();
        this.ensurePuzzleSlotsCount(pk);
        const sc = pk.slots[i];
        if (sc) { sc.imageIndex = undefined; sc.imagePath = undefined; }
        this.saveCurrentTemplate();
        this.buildThumbnails();
        this.refreshPuzzleUI();
        this.scheduleRender(true);
        this.setStatus('已清空格子 ' + (i + 1) + '（照片仍保留在胶片条）');
    },

    // 完全退出拼图(回到单照片编辑)
    disablePuzzle() {
        if (!this.template || !this.template.puzzle) return;
        this.onSettingCommit();
        const pk = this.template.puzzle;
        pk.enabled = 0;
        this._puzzleSlot = '';
        this._activePuzzleSlot = null;
        this._puzzleAxisHover = null;
        this.saveCurrentTemplate();
        this.buildThumbnails();
        this.refreshPuzzleUI();
        this._captionEditorOpen = false;
        this.toggleCaptionEditor(false);
        if (this.updatePuzzleSideMode) this.updatePuzzleSideMode('canvas');
        if (this.updatePuzzleExitEntry) this.updatePuzzleExitEntry();
        this.scheduleRender(true);
        this.setStatus('已退出拼图');
    },

    /* ══ 拼图画布交互(Canva/PicsArt 式:格内平移,拖出格=放下即互换) ══ */
    tplPuzzle() {
        const pk = this.template && this.template.puzzle;
        return (pk && pk.enabled) ? pk : null;
    },

    // 屏幕坐标→画布像素坐标(计入 CSS zoom 与 pan)
    puzzlePx(e) {
        const canvas = this.dom.canvas;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return { x: 0, y: 0 };
        return {
            x: (e.clientX - rect.left) / rect.width * canvas.width,
            y: (e.clientY - rect.top) / rect.height * canvas.height,
        };
    },

    // 命中:分隔线 / 槽位
    puzzleHitTest(e) {
        const pk = this.tplPuzzle();
        if (!pk || !window.__buildPuzzleSlots) return null;
        const p = this.puzzlePx(e);
        // 先检测是否在分隔线附近(屏幕约 ±6px,见 puzzleAxisAtPx)
        const axisHit = this.puzzleAxisAtPx(p.x, p.y);
        if (axisHit) return { type: 'axis', dim: axisHit.dim, idx: axisHit.idx, pos: axisHit.pos, x: p.x, y: p.y };
        const hit = this.puzzleSlotAtPx(p.x, p.y);
        return hit != null ? { type: 'slot', slot: hit, x: p.x, y: p.y } : null;
    },

    // 检测鼠标是否在分隔线(轴线)附近,返回 {dim, idx, pos} 或 null。
    // 容差按屏幕 CSS 像素换算:画布后备缓冲被 DPR/显示缩放放大后,固定 10 个后备像素
    // 在屏幕上只有 2–3px,分隔线几乎点不中。
    puzzleAxisAtPx(x, y) {
        const pk = this.tplPuzzle();
        if (!pk || !pk.layout || pk.layout === 'single') return null;
        const canvas = this.dom.canvas;
        const W = canvas.width, H = canvas.height;
        const rect = canvas.getBoundingClientRect();
        const tol = rect.width > 0 ? Math.max(1, (W / rect.width) * 6) : 10;
        const axes = window.__clampPuzzleAxes ? window.__clampPuzzleAxes(pk.layout, pk.axisVals) : (pk.axisVals || {});
        // 有底部字幕带时格子整体被压到上方，轴线的屏幕位置也要乘这个比例
        const ys = this.puzzleYScale(pk);
        // 竖轴(v):垂直线,检测 x
        const vList = (axes.v || []);
        for (let i = 0; i < vList.length; i++) {
            const ax = vList[i] * W;
            if (Math.abs(x - ax) <= tol && y > 0 && y < H * ys) return { dim: 'v', idx: i, pos: vList[i] };
        }
        // 横轴(h):水平线,检测 y
        const hList = (axes.h || []);
        for (let i = 0; i < hList.length; i++) {
            const ay = hList[i] * H * ys;
            if (Math.abs(y - ay) <= tol && x > 0 && x < W) return { dim: 'h', idx: i, pos: hList[i] };
        }
        return null;
    },

    // 格子区被字幕带压缩的比例（无字幕带时恒为 1）
    puzzleYScale(pk) {
        if (!window.__puzzleGeometry || !pk) return 1;
        try {
            return window.__puzzleGeometry(pk, this.dom.canvas.width, this.dom.canvas.height).yScale || 1;
        } catch (_) { return 1; }
    },

    // 悬停/拖动分隔线时记录状态,画布上画一条淡蓝高亮线(导出不画)
    _setPuzzleAxisHover(ax) {
        const a = ax ? ax.dim + ax.idx : '';
        const b = this._puzzleAxisHover ? (this._puzzleAxisHover.dim + this._puzzleAxisHover.idx) : '';
        if (a === b) return;
        this._puzzleAxisHover = ax ? { dim: ax.dim, idx: ax.idx } : null;
        this.scheduleRender();
    },

    // 拖拽分隔线:更新轴位。按当前轴列表夹在左右邻轴之间,不跨轴、不留 <12% 的窄格;
    // 按下时记录 grabOff,拖动过程中分隔线不会跳到指针中心。
    puzzleDragAxis(pk, d, e) {
        const W = this.dom.canvas.width, H = this.dom.canvas.height;
        const p = this.puzzlePx(e);
        const axes = window.__clampPuzzleAxes ? window.__clampPuzzleAxes(pk.layout, pk.axisVals) : (pk.axisVals || {});
        const vals = axes[d.dim] || [];
        if (d.idx < 0 || d.idx >= vals.length) return;
        if (!pk.axisVals) pk.axisVals = {};
        const MIN = 0.12;
        const lo = (d.idx > 0 ? vals[d.idx - 1] : 0) + MIN;
        const hi = (d.idx < vals.length - 1 ? vals[d.idx + 1] : 1) - MIN;
        // 轴值存的是「未压缩」的版式坐标，而指针在屏幕上看到的是压缩后的y —— 反算回去再比
        const ys = d.dim === 'v' ? 1 : this.puzzleYScale(pk);
        const raw = (d.dim === 'v' ? p.x / W : p.y / H / ys) - (d.grabOff || 0);
        let v = clampNum(raw, Math.max(MIN, lo), Math.min(1 - MIN, hi));
        // 拖到接近默认分割比例时吸附,方便把某条分隔线拖回等高/等宽
        const defs = window.__clampPuzzleAxes ? window.__clampPuzzleAxes(pk.layout, {}) : null;
        const snap = defs && defs[d.dim] ? defs[d.dim][d.idx] : null;
        if (snap != null && snap >= lo && snap <= hi && Math.abs(v - snap) <= 0.015) v = snap;
        vals[d.idx] = v;
        pk.axisVals[d.dim] = vals.slice();
    },

    // 恢复某条分隔线到布局默认比例(双击分隔线 / 右键菜单)
    resetPuzzleAxis(dim, idx) {
        const pk = this.tplPuzzle();
        if (!pk || !window.__clampPuzzleAxes) return;
        const axes = window.__clampPuzzleAxes(pk.layout, pk.axisVals);
        const defs = window.__clampPuzzleAxes(pk.layout, {});
        const list = axes[dim] || [];
        const dlist = defs[dim] || [];
        if (idx < 0 || idx >= list.length || dlist[idx] == null) return;
        this.onSettingCommit();
        list[idx] = dlist[idx];
        const fixed = window.__clampPuzzleAxes(pk.layout, Object.assign({}, pk.axisVals, { [dim]: list }));
        if (!pk.axisVals) pk.axisVals = {};
        pk.axisVals[dim] = fixed[dim];
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        this.setStatus('分隔线已恢复默认比例');
    },

    // 恢复全部分隔线到布局默认比例
    resetPuzzleAxes() {
        const pk = this.tplPuzzle();
        if (!pk) return;
        this.onSettingCommit();
        pk.axisVals = {};
        this.saveCurrentTemplate();
        this.scheduleRender(true);
        this.setStatus('已恢复全部分隔线为默认比例');
    },

    // 画布像素→槽位索引(按引擎可见区域内缩 gap,间隙/边框处返回 null)
    puzzleSlotAtPx(x, y) {
        const pk = this.tplPuzzle();
        if (!pk || !window.__puzzleGeometry) return null;
        const W = this.dom.canvas.width, H = this.dom.canvas.height;
        // 与 renderPuzzle 共用同一份几何：字幕带一变高，格子会整体上移、被压扁，
        // 这里若还按原始轴位算，点选就会整体偏下（点第二行选中第一行）。
        const g = window.__puzzleGeometry(pk, W, H);
        // 年份砖夹在照片格之间但不占槽位；点它不选中照片，索引按非年份格计数。
        let photo = 0;
        for (let i = 0; i < g.rects.length; i++) {
            const r = g.rects[i];
            const hx0 = r[0] * W + g.gapPx;
            const hy0 = r[1] * H + g.gapPx;
            const hx1 = (r[0] + r[2]) * W - g.gapPx;
            const hy1 = (r[1] + r[3]) * H - g.gapPx;
            if (x >= hx0 && x <= hx1 && y >= hy0 && y <= hy1) {
                return r[4] === 'year' ? null : photo;
            }
            if (r[4] !== 'year') photo++;
        }
        return null;
    },

    puzzleSlotAt(e) {
        const p = this.puzzlePx(e);
        return this.puzzleSlotAtPx(p.x, p.y);
    },

    // 该格的图片对象(严格按槽位配置解析;空格返回 null,不再按胶片条顺序兜底)
    puzzleImageFor(pk, i) {
        const srcs = (this.images && this.images.length) ? this.images : (this.image ? [this.image] : []);
        if (!srcs.length) return null;
        const sc = pk.slots[i] || {};
        let im = null;
        if (sc.imageIndex != null && srcs[sc.imageIndex]) im = srcs[sc.imageIndex];
        else if (sc.imagePath) im = srcs.find(x => x.name === sc.imagePath) || null;
        return (im && im.el) ? im : null;
    },

    puzzleImageAt(pk, i) {
        const im = this.puzzleImageFor(pk, i);
        return im ? { iw: im.el.naturalWidth || 1, ih: im.el.naturalHeight || 1 } : { iw: 1, ih: 1 };
    },

    // 该格"可平移余量"(画布像素)
    slotSlackPx(pk, i) {
        if (!window.__puzzleFit) return { x: 0, y: 0 };
        const r = this.slotRectPx(pk, i);
        if (!r) return { x: 0, y: 0 };
        const sc = pk.slots[i] || (pk.slots[i] = {});
        const gap = (this.template && this.template.puzzle && this.template.puzzle.gap != null) ? this.template.puzzle.gap : 0;
        const W = this.dom.canvas.width, H = this.dom.canvas.height;
        const gapPx = Math.max(0, gap * (Math.min(W, H) / 1000) * 0.5);
        const cw = Math.max(1, r.w - gapPx * 2), chh = Math.max(1, r.h - gapPx * 2);
        const im = this.puzzleImageAt(pk, i);
        const fillMode = sc.fillMode || (this.template.puzzle.slotFill) || 'cover';
        const zoom = sc.zoom != null ? sc.zoom : 100;
        const fit = window.__puzzleFit({ x: 0, y: 0, w: cw, h: chh }, im.iw, im.ih, fillMode, zoom, 0, 0);
        if (!fit) return { x: 0, y: 0 };
        return { x: cw - fit.dw, y: chh - fit.dh };
    },

    slotRectPx(pk, i) {
        if (!window.__puzzleGeometry) return null;
        const W = this.dom.canvas.width, H = this.dom.canvas.height;
        // raw = 已含字幕带让位与贴边内缩、但还没减格子内边距的那一层，
        // 与 slotSlackPx 里再减 gapPx*2 的口径对得上。
        const g = window.__puzzleGeometry(pk, W, H);
        const r = g.raw[i];
        if (!r) return null;
        return { x: r[0] * W, y: r[1] * H, w: r[2] * W, h: r[3] * H };
    },

    // 拖拽:格内→图片精确跟随(anchor+余量换算);进入其他格→"放下即互换"预备态
    puzzleDragMove(pk, d, e) {
        // 拖拽分隔线
        if (d.type === 'axis') { this.puzzleDragAxis(pk, d, e); return; }
        this.ensurePuzzleSlotsCount(pk);
        const src = d.slot;
        const p = this.puzzlePx(e);
        const sc = pk.slots[src] || (pk.slots[src] = {});
        const im0 = this.puzzleImageFor(pk, src);
        // 指针在另一格:冻结平移,标记互换目标,抓取预览;但位移过小或仅是蹭过格沿时仍按"格内平移"对待,
        // 避免用户小幅拖动误触"放下即互换"(中途挪出格沿即被误判换图)
        const j = this.puzzleSlotAtPx(p.x, p.y);
        const rr0 = this.slotRectPx(pk, src);
        const travel = Math.hypot(p.x - (d.x0 != null ? d.x0 : p.x), p.y - (d.y0 != null ? d.y0 : p.y));
        const swapThresh = rr0 ? Math.min(rr0.w, rr0.h) * 0.5 : 60;
        // "落入目标中心区"判定:指针需在目标格中央 60% 范围内才视为真正想放下
        let deepIn = false;
        if (j != null && j !== src) {
            const W = this.dom.canvas.width, H = this.dom.canvas.height;
            const rj = this.slotRectPx(pk, j);
            if (rj) {
                const nx = p.x / W, ny = p.y / H;
                const jcx = rj.x / W + rj.w / W / 2, jcy = rj.y / H + rj.h / H / 2;
                const hw = rj.w / W / 2, hh = rj.h / H / 2;
                deepIn = Math.abs(nx - jcx) <= hw * 0.6 && Math.abs(ny - jcy) <= hh * 0.6;
            }
        }
        if (j != null && j !== src && travel >= swapThresh && deepIn) {
            if (d.swap !== j) { d.swap = j; this.dom.canvas.style.cursor = 'alias'; }
            if (im0) {
                const rr = this.slotRectPx(pk, src);
                this._puzzlePick = {
                    mode: 'target', target: j, el: im0.el,
                    iw: im0.el.naturalWidth || 1, ih: im0.el.naturalHeight || 1,
                    w0: rr ? Math.max(1, rr.w) : 1, h0: rr ? Math.max(1, rr.h) : 1,
                };
            }
            return;
        }
        // 间隙/外沿:图片浮空跟手,不互换
        if (j == null) {
            if (d.swap != null) { d.swap = null; this.dom.canvas.style.cursor = 'move'; }
            if (im0) {
                const rr = this.slotRectPx(pk, src);
                this._puzzlePick = {
                    mode: 'float', x: p.x, y: p.y, el: im0.el,
                    iw: im0.el.naturalWidth || 1, ih: im0.el.naturalHeight || 1,
                    w0: rr ? Math.max(1, rr.w) : 1, h0: rr ? Math.max(1, rr.h) : 1,
                };
            }
            return;
        }
        // 回源格:收起草图,重设锚点,继续平移
        if (d.swap != null) { d.swap = null; this.dom.canvas.style.cursor = 'move'; d._anchored = false; }
        this._puzzlePick = null;
        if (!d._anchored) { d._anchored = true; d._ax = p.x; d._ay = p.y; d._oaX = sc.offsetX || 0; d._oaY = sc.offsetY || 0; }
        const slack = this.slotSlackPx(pk, src);
        const mdx = p.x - d._ax, mdy = p.y - d._ay;
        if (Math.abs(slack.x) > 2) sc.offsetX = clampNum(d._oaX + (mdx / slack.x) * 100, -100, 100);
        if (Math.abs(slack.y) > 2) sc.offsetY = clampNum(d._oaY + (mdy / slack.y) * 100, -100, 100);
        // 拖动结果同步到滑块(松手 commit 时会从滑块回写,不同步则会被旧值覆盖)
        this.setSlotOffsetSliders(sc);
    },

    // 互换两格图片(imageIndex/imagePath)
    swapSlotImages(pk, a, b) {
        const sa = pk.slots[a] || (pk.slots[a] = {}), sb = pk.slots[b] || (pk.slots[b] = {});
        const tmpIdx = sa.imageIndex, tmpPath = sa.imagePath;
        sa.imageIndex = sb.imageIndex;
        sa.imagePath = sb.imagePath;
        sb.imageIndex = tmpIdx;
        sb.imagePath = tmpPath;
        // 绑在格子上的字幕跟图:交换两个格子的字幕并更新其门牌号
        if (pk.captions) {
            const ka = String(a), kb = String(b);
            const ta = pk.captions[ka], tb = pk.captions[kb];
            if (tb !== undefined) { pk.captions[ka] = tb; tb.gapId = 'S' + a; } else delete pk.captions[ka];
            if (ta !== undefined) { pk.captions[kb] = ta; ta.gapId = 'S' + b; } else delete pk.captions[kb];
        }
        // 交换淡入动画
        const cv = this.dom.canvas;
        if (cv) {
            cv.style.transition = 'opacity 0.35s ease-out, filter 0.35s ease-out';
            cv.style.opacity = '0.15';
            cv.style.filter = 'blur(3px)';
            requestAnimationFrame(() => requestAnimationFrame(() => {
                cv.style.opacity = '1';
                cv.style.filter = '';
                setTimeout(() => { cv.style.transition = ''; cv.style.opacity = ''; cv.style.filter = ''; }, 400);
            }));
        }
    },

    // 点击图片以外(背景板/格间空隙/分隔线)时取消格子选中:
    // 蓝框消失,滚轮/拖拽/单图滑块回到"整个拼图";若当前下拉选的是间隙字幕则保留,避免把字幕编辑器关掉。
    clearActivePuzzleSlot(silent) {
        const slotKey = typeof this._puzzleSlot === 'string' && /^s\d+$/.test(this._puzzleSlot);
        if (this._activePuzzleSlot == null && !slotKey) return false;
        // 先保存字幕编辑框里尚未提交的内容,再清选中(清完编辑器会收起)
        if (slotKey) this.captureCaptionToModel(this._puzzleSlot);
        this._activePuzzleSlot = null;
        if (slotKey) this._puzzleSlot = '';
        this.refreshPuzzleUI();
        this.scheduleRender();
        if (!silent) this.setStatus('已取消格子选中');
        return true;
    },

    // 点击画布选择当前编辑/渲染的槽位
    setActivePuzzleSlot(i) {
        this._activePuzzleSlot = i;
        const oldKey = this._puzzleSlot;
        if (typeof oldKey === 'string' && /^[vh]\d+$/.test(oldKey)) this.captureGapCaptionToModel(oldKey);
        this._puzzleSlot = 's' + i;
        const pick = this.$('cbPuzzleGapPick');
        if (pick) pick.value = 's' + i;
        this.refreshPuzzleUI();
        this.scheduleRender();
        this.setStatus(`已选中格子 ${i + 1}`);
    },

    // 胶片条照片 → 当前选中格；没选格时自动落到第一个空格。
    // 拼图模式下缩略图单击走这里，不再走 selectImage（否则会把拼图整个切走）。
    assignPuzzlePhotoFromStrip(imgIdx) {
        const pk = this.tplPuzzle();
        if (!pk) return false;
        let slot = this._activePuzzleSlot;
        if (slot == null) {
            const n = this.puzzleSlotCount(pk.layout || 'single');
            for (let i = 0; i < n; i++) {
                const sc = pk.slots[i] || {};
                if (sc.imageIndex == null && sc.imagePath == null) { slot = i; break; }
            }
        }
        if (slot == null) {
            this.setStatus('格子已放满：先点画布选中要替换的格子，再点照片');
            return false;
        }
        // 填完保持该格选中：连续点不同照片=替换同一格，点下一格再点照片=继续放图
        this.assignSlotImage(pk, slot, imgIdx);
        return true;
    },

    // 胶片条照片→指定格(拼图模式下的单击入口)
    assignSlotImage(pk, slotIdx, imgIdx) {
        if (!this.images || this.images[imgIdx] == null) return;
        // 先提交旧格的滑块/字幕，再切到目标格；顺序反了会把旧格数值写进新格
        this.onSettingCommit();
        this.ensurePuzzleSlotsCount(pk);
        this._activePuzzleSlot = slotIdx;
        this._puzzleSlot = 's' + slotIdx;
        const sc = pk.slots[slotIdx] || (pk.slots[slotIdx] = {});
        // 让单格滑块先跟上目标格，后续 onSettingCommit 不会把 0/100 写回去
        this.setSlotOffsetSliders(sc);
        if (this.$('slSlotZoom')) this.$('slSlotZoom').value = sc.zoom != null ? sc.zoom : 100;
        this.updateLabel('lblSlotZoom', (sc.zoom != null ? sc.zoom : 100) + '%');
        sc.imageIndex = imgIdx;
        sc.imagePath = undefined;
        this.saveCurrentTemplate();
        this.buildThumbnails();
        this.refreshPuzzleUI();
        this.scheduleRender(true);
        const im = this.images[imgIdx];
        this.setStatus(`格子 ${slotIdx + 1} 已使用「${im && im.name ? im.name : '照片' + (imgIdx + 1)}」`);
    },

    // 滚轮缩放该格图片(100%–400%,100% 即图片自然铺满格的"最小限度")
    puzzleWheelSlot(i, factor) {
        const pk = this.tplPuzzle();
        if (!pk) return;
        this.ensurePuzzleSlotsCount(pk);
        const sc = pk.slots[i] || (pk.slots[i] = {});
        const cur = sc.zoom != null ? sc.zoom : 100;
        const z = clampNum(Math.round(cur * factor), 100, 400);
        if (Math.abs(z - cur) < 1) return;
        if (!this._wheelUndo) { this._wheelUndo = setTimeout(() => this._wheelUndo = null, 600); this.pushUndo(); }
        sc.zoom = z;
        const sl = this.$('slSlotZoom');
        if (sl) { sl.value = String(z); this.updateLabel('lblSlotZoom', z + '%'); }
        this.saveCurrentTemplate();
        this.scheduleRender();
    },

    // 双击切换该格图片;Ctrl/Shift 双击与前一格交换
    puzzleSwapSlotImage(pk, i, swapWithPrev) {
        const srcs = (this.images && this.images.length) ? this.images : (this.image ? [this.image] : []);
        if (!srcs.length) { this.setStatus('拼图:尚无胶片照片'); return; }
        this.onSettingCommit();
        this.ensurePuzzleSlotsCount(pk);
        if (swapWithPrev) {
            const j = Math.max(0, i - 1);
            if (j !== i && pk.slots[j]) {
                const a = pk.slots[i], b = pk.slots[j];
                const tmp = a.imageIndex != null ? a.imageIndex : a.imagePath || null;
                a.imageIndex = b.imageIndex != null ? b.imageIndex : (b.imagePath != null ? this.images.findIndex(x => x.name === b.imagePath) : null);
                a.imagePath = undefined;
                b.imageIndex = typeof tmp === 'number' ? tmp : (typeof tmp === 'string' ? this.images.findIndex(x => x.name === tmp) : null);
                b.imagePath = undefined;
            }
        } else {
            const sc = pk.slots[i] || (pk.slots[i] = {});
            const cur = sc.imageIndex != null ? sc.imageIndex : (sc.imagePath != null ? this.images.findIndex(x => x.name === sc.imagePath) : 0);
            sc.imageIndex = ((cur == null ? 0 : cur) + 1) % srcs.length;
            sc.imagePath = undefined;
        }
        this.saveCurrentTemplate();
        this.refreshPuzzleUI();
        this.scheduleRender(true);
    },

    // 桌面右键菜单:画布槽位 / 胶片条缩略图共用
    openCtx(x, y, items) {
        this.closeCtx();
        const m = document.createElement('div');
        m.className = 'ctx-menu';
        items.forEach(it => {
            // 分隔线:第二项为 null/undefined 时渲染为不可点击的分隔条,避免 it[1]() 抛 TypeError
            if (!it || it[1] === null || it[1] === undefined) {
                const s = document.createElement('div');
                s.className = 'ctx-sep';
                m.appendChild(s);
                return;
            }
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = it[0];
            // 第三项可选：悬停说明。多数老菜单没传，保持兼容。
            if (it[2]) b.title = it[2];
            b.addEventListener('click', () => { this.closeCtx(); it[1](); });
            m.appendChild(b);
        });
        document.body.appendChild(m);
        const mw = m.offsetWidth || 0, mh = m.offsetHeight || 0;
        m.style.left = Math.min(x, Math.max(8, window.innerWidth - mw - 8)) + 'px';
        m.style.top = Math.min(y, Math.max(8, window.innerHeight - mh - 8)) + 'px';
        this._ctx = m;
    },

    closeCtx() {
        if (this._ctx) { this._ctx.remove(); this._ctx = null; }
    },

    async exportPuzzle() {
        // 拼图导出跟随导出设置(默认 JPG):此前这里硬编码 PNG,想导 JPG 只能切到别的页签走主导出。
        // 尺寸仍恒 4000(拼图版式坐标固定在 1000 单位),与主导出的「原图尺寸」档一致。
        const fmt = (this.dom.selFormat && this.dom.selFormat.value) || 'jpeg';
        const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[fmt] || 'image/jpeg';
        const ext = fmt === 'jpeg' ? 'jpg' : fmt;
        const qRaw = this.dom.slExportQuality ? parseInt(this.dom.slExportQuality.value, 10) : 92;
        const quality = fmt === 'png' ? 1 : Math.min(1, Math.max(0.6, (qRaw || 92) / 100));
        const im0 = this.images && this.images.length ? this.images[this.currentIdx != null ? this.currentIdx : 0] : null;
        const pzName = im0 ? (im0.name || 'photo').replace(/\.[^.]+$/, '') : '';
        const filename = pzName ? `${pzName}_拼图.${ext}` : `拼图.${ext}`;

        // ① 先弹保存位置。以前是「先渲 4000px + toDataURL 同步编码，再弹框」——
        //    4000px 整图合成 + base64 编码要 0.5~2 秒，这段时间保存框根本不出现，
        //    用户看到的就是「点了导出，几秒钟没反应」。顺序换过来，弹框立刻出来，
        //    等用户选完路径再干活（和主导出 exportImage 的口径一致）。
        const api = window.qingframe;
        if (!api || typeof api.pickExportLocation !== 'function' || typeof api.writeExportFiles !== 'function') {
            this.setStatus('当前环境不支持导出'); return;
        }
        let loc;
        try { loc = await api.pickExportLocation({ count: 1, hintName: filename }); }
        catch (e) { loc = null; }
        if (!loc || loc.canceled) { this.setStatus('已取消导出'); return; }

        // 槽位里如果有 RAW，先把参与合成的照片补到全尺寸：拼图成品是 4000px，
        // 用 1600px 代理画进去那几格会明显糊。
        if (this.rawPrepareOutput) await this.rawPrepareOutput([this.image], [this.template]);
        const exportPuzzleNow = async () => {
            if (!window.__renderPuzzle) { this.setStatus('拼图渲染不可用'); return false; }
            // 先把排队的预览帧落定：下面的 previewW / __lastPuzzleGeom 必须是用户当前看到的这一版。
            if (this._renderRaf || this._renderDirty) {
                try { await this.flushRender(); } catch (_) { /* 沿用当前画布 */ }
            }
            const prev = this.displayMax;
            const prevDpr = this.uiDprOverride;
            const prevScale = this.exportScale;
            const prevTpl = this.template;
            const prevExporting = this._exporting;
            // 导出期间会临时换 displayMax/exportScale/模板；期间任何自动保存都不能落盘，
            // 否则 4000 档的临时状态会被写回正在编辑的模板（和主导出同一个约定）。
            this._exporting = true;
            const previewW = Math.max(1, this.dom.canvas.width || 1);
            // 拼图导出长边固定 4000；横图宽=4000，竖图宽按版式比例换算。
            // __lastPuzzleGeom 由 renderPuzzle 写入，正是当前预览那套版式的 W/H。
            const geom = (typeof window !== 'undefined') ? window.__lastPuzzleGeom : null;
            const longSide = 4000;
            const exportW = (geom && geom.Wn > 0 && geom.Hn > 0)
                ? Math.max(1, Math.round(longSide * geom.Wn / Math.max(geom.Wn, geom.Hn)))
                : longSide;
            const k = exportW / previewW;
            try {
                // 与主导出同一口径：把 Logo / 贴纸 / 自由文字按预览→导出倍率放大。
                // 直接改 this.template 会污染正在编辑的模板，这里用深拷贝，最后 finally 还原。
                if (this._scaleElPix && this._hasScalableElements && this._hasScalableElements(this.template)) {
                    const scaled = JSON.parse(JSON.stringify(this.template));
                    if (this._scaleElPix(scaled, k)) this.template = scaled;
                }
                this.displayMax = longSide;
                this.uiDprOverride = 1;
                this.exportScale = longSide;
                await this._awaitFrameRender(true);
                let src = this.dom.canvas;
                if (fmt === 'jpeg') {
                    // JPG 不支持透明:与主导出一致,先铺白底再合成
                    const bg = document.createElement('canvas');
                    bg.width = src.width; bg.height = src.height;
                    const bgx = bg.getContext('2d');
                    bgx.fillStyle = '#ffffff';
                    bgx.fillRect(0, 0, bg.width, bg.height);
                    bgx.drawImage(src, 0, 0);
                    src = bg;
                }
                // ② 编码走 toBlob + 字节直传（和主导出同一条 _encodeExportCanvas）：
                //    toDataURL 是同步的、要占住主线程，还要把结果拼成 base64 字符串
                //    （体积 +33%），主进程再 decode 回来 —— 4000px 图上这一来一回就是几百 ms。
                return await this._encodeExportCanvas(this.applyExportColorSpace(src), mime, quality);
            } catch (e) {
                console.error('[exportPuzzle] render failed', e);
                this.setStatus('导出失败');
                return false;
            } finally {
                this.template = prevTpl;
                if (prevExporting === undefined) delete this._exporting; else this._exporting = prevExporting;
                // 临时档位必须还原:渲染/取数抛错时旧写法 res 永不执行,会把 4000 档永久钉死
                if (prev === undefined) delete this.displayMax;
                else this.displayMax = prev;
                if (prevDpr === undefined) delete this.uiDprOverride;
                else this.uiDprOverride = prevDpr;
                if (prevScale === undefined) delete this.exportScale;
                else this.exportScale = prevScale;
            }
        };
        // 4000px 整图合成 + 编码实测约 690ms，这段时间界面完全不动。
        // 先把「正在导出」画上屏再干活，否则用户以为按钮没响应。
        const enc = await this.busyRun('正在导出 4000px 拼图…', () => exportPuzzleNow());
        if (!enc || (!enc.bytes && !enc.data)) {
            // 导出档渲染的最后一帧还留在 canvas 上,重排一帧把预览画回正常档位
            if (this.image) this.scheduleRender(true);
            if (enc !== false) this.setStatus('导出失败：没有生成图像数据');
            return;
        }
        let r;
        try {
            r = await api.writeExportFiles({
                location: loc,
                files: [Object.assign({ filename, ext, colorSpace: this.exportColorSpace() }, enc)]
            }) || {};
        } catch (e) { r = { ok: 0, error: String((e && e.message) || e) }; }
        if (r.ok) {
            this.setStatus('拼图已导出');
            // 导出成功后留一个「打开位置」入口，和主导出的补救动作对齐
            const dir = loc.mode === 'dir' ? loc.dir
                : String(loc.filePath || '').replace(/[\\/][^\\/]+$/, '');
            if (dir) { this._lastExportDest = dir; this._syncExportActions(); }
        } else {
            const why = (r.failures && r.failures[0] && r.failures[0].reason) || r.error || '写入失败';
            this.setStatus('导出失败：' + why);
        }
        if (this.image) this.scheduleRender(true);
    }
});
